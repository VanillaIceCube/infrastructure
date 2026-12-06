"""Run the release's Django feedback worker as a host systemd user service."""

import os
from pathlib import Path


class WorkerSetupError(RuntimeError):
    pass


class HostWorker:
    def __init__(self, root, app, run):
        self.active = root / "feedback-worker"
        self.armed = root / "feedback-worker.enabled"
        self.unit = root / f"jude-{app}-feedback.service"
        self.run = run

    def systemctl(self, *args):
        # Non-interactive SSH sessions may lack the user manager's address.
        return self.run(
            [
                "env",
                f"XDG_RUNTIME_DIR=/run/user/{os.getuid()}",
                "systemctl",
                "--user",
                *map(str, args),
            ]
        )

    def prepare(self, bundle, image, database, environment):
        if (
            self.run(
                ["loginctl", "show-user", str(os.getuid()), "-p", "Linger", "--value"]
            ).strip()
            != "yes"
        ):
            raise WorkerSetupError("Enable login linger for the deployment identity")
        self.systemctl("show", "--property=Version", "--value")

        backend = bundle / "worker"
        self._install_backend(backend, image)
        self._configure_backend(backend, database, environment)
        self._install_service(bundle, database)

    def _install_backend(self, backend, image):
        backend.mkdir(mode=0o700)
        # Copy only runtime source and the reviewed installer from the pinned image.
        # This container is never started. The venv is built for the host's Python.
        container = self.run(["docker", "create", image]).strip()
        try:
            for name in ("apps", "config", "manage.py", "pyproject.toml", "uv.lock"):
                self.run(
                    [
                        "docker",
                        "cp",
                        f"{container}:/backend/{name}",
                        str(backend / name),
                    ]
                )
            self.run(
                [
                    "docker",
                    "cp",
                    "-L",
                    f"{container}:/usr/local/bin/uv",
                    str(backend / "uv"),
                ]
            )
        finally:
            self.run(["docker", "rm", container])
        self.run(
            [
                "env",
                f"UV_PROJECT_ENVIRONMENT={backend}/.venv",
                str(backend / "uv"),
                "sync",
                "--project",
                str(backend),
                "--locked",
                "--no-dev",
            ]
        )

    def _configure_backend(self, backend, database, environment):
        values = {
            k: v
            for k, v in environment.items()
            if k.startswith(("CLERK_KENT_", "FEEDBACK_", "DJANGO_FEEDBACK_"))
            or k in {"DJANGO_DEBUG", "DJANGO_SECRET_KEY", "DJANGO_ALLOWED_HOSTS"}
        }
        values["DJANGO_SQLITE_PATH"] = str(database)
        # Validate the worker's actual production settings before interrupting
        # any existing services. Keep credentials out of process arguments.
        self.run(
            [
                str(backend / ".venv/bin/python"),
                str(backend / "manage.py"),
                "db_worker",
                "--help",
            ],
            env={**os.environ, **values},
        )
        # Compose reads raw values but systemd expects quoted values in EnvironmentFile.
        with (backend / "worker.env").open(
            "x", encoding="utf-8", newline="\n"
        ) as stream:
            for key, value in values.items():
                escaped = value.replace("\\", "\\\\").replace('"', '\\"')
                stream.write(f'{key}="{escaped}"\n')
        (backend / "worker.env").chmod(0o600)

    def _install_service(self, bundle, database):
        python = self.active / ".venv/bin/python"
        content = f"""[Unit]
Description=Django feedback worker for {self.unit.stem}
ConditionPathExists={self.armed}

[Service]
Type=exec
WorkingDirectory={self.active}
EnvironmentFile={self.active}/worker.env
Environment=PYTHONDONTWRITEBYTECODE=1
ExecStartPre={python} manage.py shell -c "from apps.feedback.tasks import recover_worker; recover_worker('feedback')"
ExecStart={python} manage.py db_worker --queue-name feedback --worker-id feedback --no-reload
Restart=on-failure
RestartSec=5
TimeoutStopSec=90
NoNewPrivileges=true
CapabilityBoundingSet=
ProtectSystem=strict
ReadWritePaths={database.parent}
InaccessiblePaths=-/run/docker.sock -%t/docker.sock
PrivateTmp=true
UMask=0077

[Install]
WantedBy=default.target
"""
        candidate = bundle / self.unit.name
        candidate.write_text(content, encoding="utf-8", newline="\n")
        candidate.chmod(0o600)
        candidate.replace(self.unit)
        self.systemctl("enable", self.unit)
        self.systemctl("daemon-reload")
        fragment = self.systemctl(
            "show", self.unit.name, "-p", "FragmentPath", "--value"
        ).strip()
        if Path(fragment).resolve() != self.unit:
            raise WorkerSetupError("Feedback service belongs to another deployment")

    def stop(self):
        if self.armed.exists() or self.active.is_symlink():
            # Disarm boot/restart before waiting for the running writer to exit.
            self.armed.unlink(missing_ok=True)
            self.systemctl("stop", self.unit.name)
            self.active.unlink(missing_ok=True)

    def start(self, bundle):
        self.active.symlink_to(bundle / "worker", target_is_directory=True)
        self.armed.touch(mode=0o600, exist_ok=False)
        self.systemctl("start", self.unit.name)
        self.systemctl("is-active", "--quiet", self.unit.name)
