"""Configuration, offline launch packaging and shared-source drift regressions."""

import hashlib
from io import BytesIO
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from deploy.production import build_bundle as builder
from deploy.production import release
from deploy.tests.integration.test_production import environment

ROOT = Path(builder.__file__).resolve().parents[2]


class ContractTests(unittest.TestCase):
    def test_upload_restores_worker_directory_owner_before_launch(self):
        workflow = (ROOT / ".github/workflows/ci-deploy.yml").read_text(
            encoding="utf-8"
        )
        activation = workflow.split("      - name: Activate only ", 1)[1]
        before_launch, launcher, _ = activation.partition(
            'python3 "$bundle/release.py"'
        )
        self.assertTrue(launcher)
        self.assertIn('bundle="$DEPLOY_PATH/incoming/$RELEASE_ID"', before_launch)
        self.assertIn(
            'chown --no-dereference --reference="$bundle" "$bundle/workers"',
            before_launch,
        )

    def test_signing_key_is_scoped_to_the_bundle_step(self):
        workflow = (ROOT / ".github/workflows/ci-deploy.yml").read_text(
            encoding="utf-8"
        )
        before, bundle = workflow.split("        id: bundle\n")
        step, after = bundle.split("      - name:", 1)
        self.assertNotIn("CLERK_KENT_PRIVATE_KEY", before + after)
        self.assertEqual(step.count("secrets.CLERK_KENT_PRIVATE_KEY"), 1)
        self.assertNotIn("toJSON(secrets", step)
        self.assertIn("vars.DJANGO_FEEDBACK_PUBLIC_ENABLED == '1'", step)
        self.assertIn("vars.FEEDBACK_TRIAGE_ENABLED == '1'", step)
        self.assertIn(
            "exec python3 deploy/production/build_bundle.py release_bundle", step
        )

    def test_bundle_preserves_multiline_key_and_outputs_only_release_id(self):
        key = "synthetic-first-line\r\nsecond-line\n"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "output"
            target = root / "incoming"
            env = environment() | {
                "GITHUB_OUTPUT": str(output),
                "CLERK_KENT_PRIVATE_KEY": key,
                "DJANGO_FEEDBACK_PUBLIC_ENABLED": "1",
            }
            with (
                patch.dict(os.environ, env, clear=True),
                patch.dict(builder.DEFAULTS, CLERK_KENT_PRIVATE_KEY_JSON=""),
            ):
                builder.main([str(target)])
            identity = f"{env['GITHUB_SHA']}-{env['GITHUB_RUN_ID']}-{env['GITHUB_RUN_ATTEMPT']}"
            self.assertEqual(output.read_text(), f"release_id={identity}\n")
            lines = (target / identity / ".backend.env").read_text().splitlines()
            settings = dict(line.split("=", 1) for line in lines)
            self.assertNotIn("CLERK_KENT_PRIVATE_KEY", settings)
            self.assertEqual(json.loads(settings["CLERK_KENT_PRIVATE_KEY_JSON"]), key)

    def test_builder_requires_app_policy_before_creating_output(self):
        with (
            tempfile.TemporaryDirectory() as directory,
            patch.object(builder, "CONFIG", None),
        ):
            target = Path(directory) / "incoming"
            with self.assertRaisesRegex(ValueError, "App configuration is required"):
                builder.build(target, environment())
            self.assertFalse(target.exists())

    def test_bundle_remains_executable_offline_with_its_exact_app_configuration(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.object(
                builder.urllib.request,
                "urlopen",
                side_effect=AssertionError("Bundle must stay offline"),
            ):
                identity = builder.build(root / "incoming", environment())
            bundle = root / "incoming" / identity
            self.assertEqual(
                json.loads((bundle / "app.json").read_text()), release.CONFIG
            )
            manifest = json.loads((bundle / "manifest.json").read_text())
            self.assertEqual(set(manifest), release.PAYLOAD)
            self.assertEqual(
                manifest["app.json"],
                hashlib.sha256((bundle / "app.json").read_bytes()).hexdigest(),
            )
            # Only the bundle is available in this cwd; no imports or fetches from
            # a neighboring checkout/shared repository are needed to launch.
            result = subprocess.run(
                [sys.executable, str(bundle / "release.py"), "--help"],
                cwd=root,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("--bundle", result.stdout)
            subprocess.run(
                [
                    sys.executable,
                    "-B",
                    "-c",
                    "from workers.feedback_worker import HostWorker",
                ],
                cwd=bundle,
                check=True,
            )
            self.assertNotIn("rollback", result.stdout)
            self.assertNotIn("shared-source", manifest)

    def test_gateway_and_own_app_routes_are_required_without_companion_topology(self):
        policy = release.CONFIG["gateway"]
        own = set(release.CONFIG["containers"].values())
        for network in policy["networks"].values():
            expected = set(network["allowed"]) & (own | {policy["container"]})
            self.assertEqual(set(network["required"]), expected)
        self.assertLessEqual(set(policy["addresses"]), set(policy["networks"]))
        allowed = set(policy.get("allowed_networks", policy["networks"]))
        self.assertLessEqual(set(policy["networks"]), allowed)
        if release.APP in {"notoli", "macromapper", "mera-mera-no-mi-chest"}:
            self.assertEqual(
                allowed,
                {
                    "notoli_backend_private",
                    "notoli_default",
                    "macromapper-ingress",
                    "mera-mera-no-mi-chest-ingress",
                },
            )
        self.assertEqual(release.DB_TARGET, builder.FIXED["DJANGO_SQLITE_PATH"])
        if release.SHARED_DATABASE:
            self.assertEqual(release.DB_TARGET, "/data/db.sqlite3")
        self.assertEqual(release.DB_FILE, "db.sqlite3")
        if release.APP == "notoli":
            self.assertEqual(
                set(policy["networks"]), {"notoli_backend_private", "notoli_default"}
            )
            self.assertEqual(
                policy["addresses"], {"notoli_backend_private": "172.30.88.2"}
            )
            self.assertEqual(
                release.CONFIG["backend_addresses"],
                {"notoli_backend_private": "172.30.88.3"},
            )
            self.assertEqual(
                release.CONFIG["backend_required_env"],
                ["DJANGO_TRUSTED_PROXY_IPS=172.30.88.2"],
            )
            self.assertEqual(release.CONFIG["frontend_port_bindings"], [[]])
            self.assertNotIn("MACROMAPPER_OPENAI_API_KEY", builder.REQUIRED)
        elif release.APP == "mera-mera-no-mi-chest":
            self.assertEqual(release.CONFIG["domain"], "sabo.judeandrewalaba.com")
            self.assertEqual(
                policy["addresses"], {"mera-mera-no-mi-chest-ingress": "172.31.240.2"}
            )
            self.assertEqual(builder.FIXED["DJANGO_TRUSTED_PROXY_IPS"], "172.31.240.2")
            self.assertEqual(
                release.CONFIG["backend_required_env"],
                ["DJANGO_TRUSTED_PROXY_IPS=172.31.240.2"],
            )
        elif release.APP == "macromapper":
            self.assertEqual(set(policy["networks"]), {"macromapper-ingress"})
            addresses = {}
            if builder.FIXED.get("DJANGO_MCP_ENABLED") == "1":
                addresses["macromapper-ingress"] = "172.20.0.3"
                self.assertEqual(
                    builder.FIXED["DJANGO_MCP_BASE_URL"],
                    "https://" + release.CONFIG["domain"],
                )
                self.assertEqual(
                    builder.FIXED["DJANGO_TRUSTED_PROXY_IPS"], "172.20.0.3"
                )
            else:
                self.assertIn(builder.FIXED.get("DJANGO_MCP_ENABLED"), (None, "0"))
                self.assertNotIn("DJANGO_MCP_BASE_URL", builder.FIXED)
            self.assertEqual(policy["addresses"], addresses)
            self.assertEqual(release.CONFIG["frontend_port_bindings"], [[]])
            self.assertIn("MACROMAPPER_OPENAI_API_KEY", builder.REQUIRED)

    def test_app_readiness_rejects_wrong_origin_content_and_missing_challenge(self):
        rules = {rule["path"]: rule for rule in release.CONFIG["readiness"]["public"]}
        expected = {"/", "/api/notifications/"}
        mcp_enabled = (
            release.APP == "notoli" or builder.FIXED.get("DJANGO_MCP_ENABLED") == "1"
        )
        if mcp_enabled:
            expected |= {
                "/.well-known/oauth-authorization-server",
                "/.well-known/oauth-protected-resource/mcp",
                "/mcp",
            }
        self.assertEqual(set(rules), expected)
        if mcp_enabled:
            origin = "https://" + release.CONFIG["domain"]
            self.assertEqual(
                rules["/.well-known/oauth-authorization-server"]["json_equals"],
                {"issuer": origin},
            )
            self.assertEqual(
                rules["/.well-known/oauth-protected-resource/mcp"]["json_equals"],
                {"resource": origin + "/mcp"},
            )
            if release.APP == "macromapper":
                for path in (
                    "/.well-known/oauth-authorization-server",
                    "/.well-known/oauth-protected-resource/mcp",
                ):
                    self.assertEqual(rules[path]["content_type"], "application/json")
                self.assertEqual(
                    rules["/mcp"]["header_contains"]["WWW-Authenticate"],
                    'resource_metadata="'
                    + origin
                    + '/.well-known/oauth-protected-resource/mcp"',
                )
        self.assertTrue(release.response_matches(rules["/"], {}, b"<HTML>app</HTML>"))
        self.assertFalse(release.response_matches(rules["/"], {}, b"upstream error"))
        self.assertFalse(
            release.response_matches(
                rules["/api/notifications/"], {"Content-Type": "text/html"}, b"detail"
            )
        )
        for rule in rules.values():
            if "json_equals" in rule:
                headers = {"Content-Type": rule.get("content_type", "application/json")}
                self.assertTrue(
                    release.response_matches(
                        rule, headers, json.dumps(rule["json_equals"]).encode()
                    )
                )
                wrong = {key: "https://wrong.invalid" for key in rule["json_equals"]}
                self.assertFalse(
                    release.response_matches(rule, headers, json.dumps(wrong).encode())
                )
                if "content_type" in rule:
                    self.assertFalse(
                        release.response_matches(
                            rule,
                            {"Content-Type": "text/html"},
                            json.dumps(rule["json_equals"]).encode(),
                        )
                    )
            if "header_contains" in rule:
                self.assertTrue(
                    release.response_matches(rule, rule["header_contains"], b"")
                )
                self.assertFalse(release.response_matches(rule, {}, b""))

    def test_parity_rejects_changed_code_tests_and_workflow(self):
        with tempfile.TemporaryDirectory() as directory:
            root, source_root = self.parity_fixture(directory)
            for name in (*builder.FILES, ".github/workflows/ci-deploy.yml"):
                with self.subTest(name=name):
                    path = root / name
                    original = path.read_bytes()
                    path.write_bytes(original + b"\n# unintended edit\n")
                    with self.assertRaisesRegex(ValueError, re.escape(name)):
                        builder.check_parity(root, source_root)
                    path.write_bytes(original)

    def test_action_upgrade_requires_the_approved_shared_template(self):
        with tempfile.TemporaryDirectory() as directory:
            root, source_root = self.parity_fixture(directory)
            path = root / ".github/workflows/ci-deploy.yml"
            previous = path.read_text(encoding="utf-8")
            # This fixture models a reviewed source upgrade, not an allowlist
            # for arbitrary workflow edits or mutable Action tags.
            references = re.findall(r"docker/login-action@[0-9a-f]{40}\b", previous)
            self.assertEqual(len(references), 1)
            old = references[0]
            approved = previous.replace(old, "docker/login-action@" + "a" * 40)
            path.write_text(approved, encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "ci-deploy.yml"):
                builder.check_parity(root, source_root)
            template = source_root / builder.SOURCE / "workflow.yml"
            new = "docker/login-action@" + "a" * 40
            template.write_text(
                template.read_text(encoding="utf-8").replace(old, new), encoding="utf-8"
            )
            builder.check_parity(root, source_root)

    def parity_fixture(self, directory):
        root = Path(directory) / "consumer"
        source_root = Path(directory) / "infrastructure"
        source = source_root / builder.SOURCE
        for target, name in builder.FILES.items():
            canonical = source / name
            canonical.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / target, canonical)
        config = root / "deploy/production/app.json"
        config.parent.mkdir(parents=True)
        shutil.copyfile(ROOT / "deploy/production/app.json", config)
        deployed_workflow = (ROOT / ".github/workflows/ci-deploy.yml").read_text(
            encoding="utf-8"
        )
        workflow_header, _, _ = deployed_workflow.partition("    steps:\n")
        (source / "workflow.yml").write_text(
            f"{workflow_header}    steps:\n"
            f"      - uses: docker/login-action@{'b' * 40}\n"
            "__BEGIN_DEPLOYMENT_EVIDENCE__\n"
            "      - name: Upload release image evidence\n"
            "__END_DEPLOYMENT_EVIDENCE__\n",
            encoding="utf-8",
        )
        builder.check_parity(root, source_root, sync=True)
        return root, source_root

    def test_deployment_reporting_only_controls_evidence_upload(self):
        with tempfile.TemporaryDirectory() as directory:
            root, source_root = self.parity_fixture(directory)
            app_path = root / "deploy/production/app.json"
            config = json.loads(app_path.read_text(encoding="utf-8"))
            config["workflow"].pop("deployment_records", None)
            workflow_path = root / ".github/workflows/ci-deploy.yml"
            for reporting in (
                {},
                {"deployment_records": False},
                {"deployment_records": True},
            ):
                with self.subTest(reporting=reporting):
                    app = config | {"workflow": config["workflow"] | reporting}
                    app_path.write_text(json.dumps(app), encoding="utf-8")
                    builder.check_parity(root, source_root, sync=True)
                    workflow = workflow_path.read_text(encoding="utf-8")
                    self.assertIn(
                        "    if: github.ref == 'refs/heads/env-prod'"
                        " && github.actor == github.repository_owner"
                        " && github.triggering_actor == github.repository_owner\n",
                        workflow,
                    )
                    self.assertEqual(
                        "Upload release image evidence" in workflow,
                        reporting.get("deployment_records", False),
                    )

    def test_sync_leaves_the_app_reporting_caller_owned_by_the_app(self):
        with tempfile.TemporaryDirectory() as directory:
            root, source_root = self.parity_fixture(directory)
            caller = root / ".github/workflows/ci-record-deployment.yml"
            caller.write_text("name: App deployment reporting\n", encoding="utf-8")
            builder.check_parity(root, source_root, sync=True)
            builder.check_parity(root, source_root)
            self.assertEqual(
                caller.read_text(encoding="utf-8"), "name: App deployment reporting\n"
            )

    def test_offline_sync_restores_drift_without_fetching_main(self):
        with tempfile.TemporaryDirectory() as directory:
            root, source_root = self.parity_fixture(directory)
            unrelated = root / "deploy/local-helper.py"
            unrelated.write_text("local helper", encoding="utf-8")
            with patch.object(
                builder.urllib.request,
                "urlopen",
                side_effect=AssertionError("Offline check fetched source"),
            ):
                self.assertIsNone(builder.check_parity(root, source_root))
                (root / "deploy/production/release.py").write_text(
                    "drift", encoding="utf-8"
                )
                (root / ".github/workflows/ci-deploy.yml").write_text(
                    "drift", encoding="utf-8"
                )
                with self.assertRaisesRegex(ValueError, "Shared release drift"):
                    builder.check_parity(root, source_root)
                builder.check_parity(root, source_root, sync=True)
                self.assertEqual(unrelated.read_text(encoding="utf-8"), "local helper")
                builder.check_parity(root, source_root, sync=True)
                builder.check_parity(root, source_root)

    @unittest.skipUnless(os.name == "posix", "Symlink boundary requires POSIX")
    def test_sync_rejects_linked_deploy_directory_before_writing(self):
        with tempfile.TemporaryDirectory() as directory:
            root, source_root = self.parity_fixture(directory)
            external = Path(directory) / "external"
            (root / "deploy").rename(external)
            (root / "deploy").symlink_to(external, target_is_directory=True)
            target = external / "production/release.py"
            target.write_text("consumer drift", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "must not be a symlink"):
                builder.check_parity(root, source_root, sync=True)
            self.assertEqual(target.read_text(encoding="utf-8"), "consumer drift")

    def test_parity_rejects_unknown_contract_before_fetching(self):
        with tempfile.TemporaryDirectory() as directory:
            root, _ = self.parity_fixture(directory)
            path = root / "deploy/production/app.json"
            config = json.loads(path.read_text(encoding="utf-8"))
            config["contract_version"] = 2
            path.write_text(json.dumps(config), encoding="utf-8")
            with patch.object(builder.urllib.request, "urlopen") as fetch:
                with self.assertRaisesRegex(ValueError, "Unsupported release contract"):
                    builder.check_parity(root)
                fetch.assert_not_called()

    def test_failed_shared_download_never_partially_syncs_consumer(self):
        with tempfile.TemporaryDirectory() as directory:
            root, source_root = self.parity_fixture(directory)
            source = source_root / builder.SOURCE
            target = root / "deploy/production/release.py"
            target.write_text("consumer drift", encoding="utf-8")
            (source / "tests/integration/test_contract.py").unlink()
            with self.assertRaises(FileNotFoundError):
                builder.check_parity(root, source_root, sync=True)
            self.assertEqual(target.read_text(encoding="utf-8"), "consumer drift")

    def test_parity_accepts_windows_and_unix_line_endings(self):
        with tempfile.TemporaryDirectory() as directory:
            root, source_root = self.parity_fixture(directory)
            target = root / "deploy/production/release.py"
            source = source_root / builder.SOURCE / "release.py"
            unix = source.read_bytes().replace(b"\r\n", b"\n")
            windows = unix.replace(b"\n", b"\r\n")
            for local, canonical in ((windows, unix), (unix, windows)):
                target.write_bytes(local)
                source.write_bytes(canonical)
                builder.check_parity(root, source_root)

    def test_remote_parity_resolves_main_once_per_run_and_detects_drift(self):
        with tempfile.TemporaryDirectory() as directory:
            root, source_root = self.parity_fixture(directory)
            main_url = "https://api.github.com/repos/VanillaIceCube/infrastructure/git/ref/heads/main"
            commit = "a" * 40
            resolutions = []

            def response(url, timeout):
                self.assertEqual(timeout, 30)
                if url == main_url:
                    resolutions.append(commit)
                    ref = {"ref": "refs/heads/main", "object": {"sha": commit}}
                    return BytesIO(json.dumps(ref).encode())
                prefix = f"https://raw.githubusercontent.com/{builder.REPOSITORY}/{commit}/{builder.SOURCE}/"
                self.assertTrue(url.startswith(prefix))

                return BytesIO(
                    (
                        source_root / builder.SOURCE / url.removeprefix(prefix)
                    ).read_bytes()
                )

            with patch.object(builder.urllib.request, "urlopen", side_effect=response):
                self.assertEqual(builder.check_parity(root), commit)
                commit = "b" * 40
                (source_root / builder.SOURCE / "release.py").write_bytes(b"changed")
                with self.assertRaisesRegex(ValueError, "deploy/production/release.py"):
                    builder.check_parity(root)
                self.assertEqual(resolutions, ["a" * 40, "b" * 40])

    def test_remote_parity_rejects_invalid_main_and_failed_downloads(self):
        with tempfile.TemporaryDirectory() as directory:
            root, _ = self.parity_fixture(directory)
            for branch, sha in (("other", "a" * 40), ("main", "bad")):
                ref = {"ref": f"refs/heads/{branch}", "object": {"sha": sha}}
                with (
                    patch.object(
                        builder.urllib.request,
                        "urlopen",
                        return_value=BytesIO(json.dumps(ref).encode()),
                    ) as fetch,
                    self.assertRaisesRegex(ValueError, "Invalid Infrastructure main"),
                ):
                    builder.check_parity(root)
                fetch.assert_called_once()
            with (
                patch.object(
                    builder.urllib.request,
                    "urlopen",
                    side_effect=OSError("unavailable"),
                ),
                self.assertRaises(OSError),
            ):
                builder.check_parity(root)
            with (
                patch.object(
                    builder.urllib.request,
                    "urlopen",
                    return_value=BytesIO(b"x" * (1024 * 1024 + 1)),
                ),
                self.assertRaisesRegex(ValueError, "download limit"),
            ):
                builder.check_parity(root)
