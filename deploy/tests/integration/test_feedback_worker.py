"""Worker preparation, release ordering and recovery on an isolated app root."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from deploy.production import release
from deploy.production.workers.feedback_worker import HostWorker, WorkerSetupError


@unittest.skipUnless(os.name == "posix", "Linux host service")
class HostWorkerTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.bundle = self.root / "incoming" / "candidate"
        self.bundle.mkdir(parents=True)
        self.database = self.root / "sqlite/db.sqlite3"
        self.environment = {
            "FEEDBACK_TRIAGE_ENABLED": "1",
            "DJANGO_ALLOWED_HOSTS": "fixture.example",
            "DJANGO_FEEDBACK_REPOSITORY": "owner/app",
            "CLERK_KENT_APP_ID": "12",
            "CLERK_KENT_PRIVATE_KEY_JSON": '"fake\\nkey"',
            "CLERK_KENT_OPENAI_API_KEY": "synthetic",
            "DJANGO_EMAIL_HOST_KEY": "other-secret",
            "MACROMAPPER_OPENAI_API_KEY": "other-secret",
        }
        self.run = Mock(side_effect=self.command)
        self.worker = HostWorker(self.root, "fixture", self.run)

    def command(self, argv, **kwargs):
        if argv[0] == "loginctl":
            return "yes"
        if argv[:2] == ["docker", "create"]:
            return "fixture-id\n"
        if "FragmentPath" in argv:
            return str(self.worker.unit) + "\n"
        return ""

    def test_worker_uses_reviewed_code_host_database_and_scoped_settings(self):
        self.worker.prepare(
            self.bundle, "immutable-image", self.database, self.environment
        )
        self.assertFalse(self.worker.armed.exists())
        self.run.assert_any_call(["docker", "create", "immutable-image"])
        self.run.assert_any_call(["docker", "rm", "fixture-id"])
        self.assertNotIn(
            "run",
            [c.args[0][1] for c in self.run.call_args_list if c.args[0][0] == "docker"],
        )
        env_file = self.bundle / "worker/worker.env"
        self.assertEqual(env_file.stat().st_mode & 0o777, 0o600)
        env = env_file.read_text()
        self.assertIn(f'DJANGO_SQLITE_PATH="{self.database}"', env)
        self.assertNotIn("other-secret", env)
        self.assertIn('DJANGO_ALLOWED_HOSTS="fixture.example"', env)
        preflight = next(
            call for call in self.run.call_args_list if "db_worker" in call.args[0]
        )
        self.assertEqual(
            preflight.kwargs["env"]["DJANGO_ALLOWED_HOSTS"], "fixture.example"
        )
        self.assertNotIn("synthetic", preflight.args[0])
        self.assertNotIn("synthetic", self.worker.unit.read_text())
        self.assertIn(
            "manage.py db_worker --queue-name feedback", self.worker.unit.read_text()
        )
        self.worker.start(self.bundle)
        self.assertEqual(self.worker.active.resolve(), self.bundle / "worker")
        self.assertTrue(self.worker.armed.is_file())

        def stop(argv):
            self.assertIn("stop", argv)
            self.assertFalse(self.worker.armed.exists())
            self.assertTrue(self.worker.active.exists())
            return ""

        self.run.side_effect = stop
        self.worker.stop()
        self.assertFalse(self.worker.active.is_symlink())

    def test_missing_host_prerequisite_fails_before_replacing_active_worker(self):
        self.run.side_effect = lambda argv: "no"
        with self.assertRaisesRegex(WorkerSetupError, "linger"):
            self.worker.prepare(self.bundle, "image", self.database, self.environment)
        self.assertFalse(self.worker.unit.exists())
        self.assertFalse((self.bundle / "worker").exists())

    def test_cleanup_discards_only_the_unstarted_container_on_prepare_failure(self):
        def fail_copy(argv):
            if argv[:2] == ["docker", "cp"]:
                raise release.ReleaseError("copy failed")
            return self.command(argv)

        self.run.side_effect = fail_copy
        with self.assertRaisesRegex(release.ReleaseError, "copy failed"):
            self.worker.prepare(self.bundle, "image", self.database, self.environment)
        self.run.assert_any_call(["docker", "rm", "fixture-id"])
        self.assertFalse(self.worker.unit.exists())


class ReleaseWorkerTests(unittest.TestCase):
    def test_publication_and_triage_check_only_the_credentials_they_need(self):
        bundle = Path(self.enterContext(tempfile.TemporaryDirectory()))
        settings = bundle / ".backend.env"
        settings.write_text("DJANGO_FEEDBACK_PUBLIC_ENABLED=0\n")
        self.assertIsNone(release.worker_environment(bundle))
        public = (
            "DJANGO_FEEDBACK_PUBLIC_ENABLED=1\n"
            "DJANGO_FEEDBACK_REPOSITORY=owner/app\n"
            "CLERK_KENT_APP_ID=12\n"
        )
        for key in ('""', "null", "invalid-secret"):
            with self.subTest(key=key):
                settings.write_text(public + f"CLERK_KENT_PRIVATE_KEY_JSON={key}\n")
                with self.assertRaisesRegex(
                    release.ReleaseError, "CLERK_KENT_PRIVATE_KEY"
                ) as error:
                    release.worker_environment(bundle)
                self.assertNotIn(key, str(error.exception))
        settings.write_text(public + 'CLERK_KENT_PRIVATE_KEY_JSON="synthetic"\n')
        self.assertIsNone(release.worker_environment(bundle))
        with settings.open("a") as stream:
            stream.write("FEEDBACK_TRIAGE_ENABLED=1\n")
        with self.assertRaisesRegex(release.ReleaseError, "CLERK_KENT_OPENAI_API_KEY"):
            release.worker_environment(bundle)

    def test_candidate_requires_the_same_writable_directory_as_the_host_worker(self):
        bundle = Path("/fixture/incoming/candidate")
        volume = {"type": "bind", "source": "/fixture/sqlite", "target": "/data"}
        backend = {
            "volumes": [volume],
            "environment": {"DJANGO_SQLITE_PATH": "/data/db.sqlite3"},
        }
        services = {release.BACKEND: backend, release.FRONTEND: {}}
        with (
            patch.object(release, "SHARED_DATABASE", "sqlite"),
            patch.object(release, "DB_TARGET", "/data/db.sqlite3"),
            patch.dict(release.CONFIG, {"frontend_port_bindings": [[]]}),
            patch.object(
                release,
                "compose",
                side_effect=lambda *args: json.dumps({"services": services}),
            ),
        ):
            release.validate_candidate(bundle)
            for change in (
                {"source": "/fixture"},
                {"target": "/backend/db.sqlite3"},
                {"read_only": True},
                {"bind": {"create_host_path": True}},
            ):
                with (
                    self.subTest(change=change),
                    patch.dict(volume, change),
                    self.assertRaises(release.ReleaseError),
                ):
                    release.validate_candidate(bundle)

    def test_worker_stops_before_backup_and_starts_only_after_web_is_ready(self):
        for failure in (None, "migrate", "readiness", "start"):
            with (
                self.subTest(failure=failure),
                tempfile.TemporaryDirectory() as directory,
            ):
                root = Path(directory)
                bundle = root / "incoming" / "candidate"
                bundle.mkdir(parents=True)
                (root / release.DB_FILE).write_bytes(b"existing")
                (bundle / ".backend.env").write_text(
                    "FEEDBACK_TRIAGE_ENABLED=1\n"
                    "DJANGO_FEEDBACK_REPOSITORY=owner/app\n"
                    "CLERK_KENT_APP_ID=12\n"
                    'CLERK_KENT_PRIVATE_KEY_JSON="synthetic"\n'
                    "CLERK_KENT_OPENAI_API_KEY=synthetic\n"
                )
                calls = []

                def record(name, calls=calls, failure=failure):
                    def operation(*args, **kwargs):
                        calls.append(name)
                        if name == failure:
                            raise release.ReleaseError(name)

                    return operation

                worker = Mock()
                for method in ("prepare", "stop", "start"):
                    getattr(worker, method).side_effect = record(method)
                with (
                    patch.object(release, "private_dir"),
                    patch.object(
                        release,
                        "validate_bundle",
                        return_value={"backend": "image", "frontend": "web"},
                    ),
                    patch.object(release, "check_host"),
                    patch.object(release, "validate_candidate"),
                    patch.object(release, "SHARED_DATABASE", "sqlite"),
                    patch(
                        "deploy.production.workers.feedback_worker.HostWorker",
                        return_value=worker,
                    ),
                    patch.object(release, "migrate", side_effect=record("migrate")),
                    patch.object(
                        release,
                        "compose",
                        side_effect=lambda path, op, *args: record("compose " + op)(),
                    ),
                    patch.object(release, "readiness", side_effect=record("readiness")),
                ):
                    if failure:
                        with self.assertRaises(release.ReleaseError):
                            release.deploy(root, bundle)
                    else:
                        release.deploy(root, bundle)
                order = [
                    "compose pull",
                    "prepare",
                    "stop",
                    "migrate",
                    "compose up",
                    "readiness",
                    "start",
                ]
                if failure:
                    order = order[: order.index(failure) + 1]
                    if failure != "migrate":
                        order += ["stop", "compose stop"]
                self.assertEqual(calls, order)

    def test_ambiguous_databases_are_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            shared = root / "sqlite"
            shared.mkdir(mode=0o700)
            for folder in (root, shared):
                (folder / release.DB_FILE).write_bytes(b"existing")
            with (
                patch.object(release, "private_dir"),
                patch.object(release, "SHARED_DATABASE", "sqlite"),
                self.assertRaisesRegex(release.ReleaseError, "Both legacy and shared"),
            ):
                release.current_database(root)
