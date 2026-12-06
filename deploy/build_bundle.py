"""Build private release bundles or verify/sync shared tooling from Infrastructure main."""

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import urllib.request
from pathlib import Path

# Only the copy installed in an application has a production policy.
CONFIG_PATH = Path(__file__).resolve().parent / "app.json"
CONFIG = (
    json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    if CONFIG_PATH.exists()
    else None
)
if CONFIG is not None and CONFIG["contract_version"] != 1:
    raise ValueError("Unsupported release contract version")
APP = CONFIG["app"] if CONFIG is not None else None
REQUIRED = CONFIG["environment"]["required"] if CONFIG is not None else ()
DEFAULTS = CONFIG["environment"]["defaults"] if CONFIG is not None else {}
FIXED = CONFIG["environment"]["fixed"] if CONFIG is not None else {}


def build(target, env):
    if CONFIG is None:
        raise ValueError("App configuration is required to build a release bundle")
    revision = env["GITHUB_SHA"]
    attempt = env["GITHUB_RUN_ID"] + "-" + env["GITHUB_RUN_ATTEMPT"]
    if not re.fullmatch(r"[0-9a-f]{40}", revision) or not re.fullmatch(
        r"[0-9]+-[0-9]+", attempt
    ):
        raise ValueError("Invalid source/run identity")
    identity = revision + "-" + attempt
    values = {key: env.get(key) or default for key, default in DEFAULTS.items()}
    if "CLERK_KENT_PRIVATE_KEY_JSON" in values:
        # The backend reads one line per setting. Encode only the named signing key.
        signing_key = env.get("CLERK_KENT_PRIVATE_KEY", "")
        values["CLERK_KENT_PRIVATE_KEY_JSON"] = (
            json.dumps(signing_key) if signing_key else ""
        )
    for key, fixed in FIXED.items():
        if env.get(key, fixed) != fixed:
            raise ValueError("Production setting mismatch: " + key)
        values[key] = fixed
    for key in REQUIRED:
        if not env.get(key, "").strip():
            raise ValueError("Missing setting: " + key)
        values[key] = env[key]
    if any(any(c in value for c in "\r\n\0") for value in values.values()):
        raise ValueError("Environment values must be single line")
    if values["DJANGO_EMAIL_BACKEND"] not in (
        "django.core.mail.backends.smtp.EmailBackend",
        "anymail.backends.resend.EmailBackend",
    ):
        raise ValueError("Configure a production email backend")
    release = {"app": APP, "id": identity, "revision": revision}
    owner = env["GITHUB_REPOSITORY_OWNER"].lower()
    if not re.fullmatch(r"[a-z0-9-]+", owner):
        raise ValueError("Invalid image owner")
    for service in ("backend", "frontend"):
        ref = env[service.upper() + "_IMAGE"]
        if not re.fullmatch(
            r"ghcr\.io/" + owner + "/" + APP + "-" + service + r"@sha256:[0-9a-f]{64}",
            ref,
        ):
            raise ValueError("Immutable image digest required")
        release[service] = ref
    target.mkdir(mode=0o700)  # no overwrite or reuse of an attempt
    bundle = target / identity
    bundle.mkdir(mode=0o700)
    sources = (
        "compose.yml",
        "release.py",
        "workers/__init__.py",
        "workers/feedback_worker.py",
        "app.json",
    )
    (bundle / "workers").mkdir(mode=0o700)
    for name in sources:
        shutil.copyfile(Path(__file__).parent / name, bundle / name)
    (bundle / ".backend.env").write_text(
        "".join(f"{k}={v}\n" for k, v in values.items()), encoding="utf-8", newline="\n"
    )
    (bundle / "release.json").write_text(json.dumps(release), encoding="utf-8")
    manifest = {}
    for name in (*sources, ".backend.env", "release.json"):
        path = bundle / name
        path.chmod(0o600)
        manifest[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    (bundle / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    (bundle / "manifest.json").chmod(0o600)
    return identity


# The host launches from the bundle. Only CI and developers fetch shared source.
REPOSITORY = "VanillaIceCube/infrastructure"
SOURCE = "deploy"
FILES = {
    "deploy/production/release.py": "release.py",
    "deploy/production/workers/__init__.py": "workers/__init__.py",
    "deploy/production/workers/feedback_worker.py": "workers/feedback_worker.py",
    "deploy/production/build_bundle.py": "build_bundle.py",
    **{
        f"deploy/tests/{name}": f"tests/{name}"
        for name in (
            "unit/__init__.py",
            "unit/test_guards.py",
            "integration/__init__.py",
            "integration/test_contract.py",
            "integration/test_launch_docker.py",
            "integration/test_preflight.py",
            "integration/test_production.py",
            "integration/test_feedback_worker.py",
        )
    },
}


def render_workflow(template, config):
    before, evidence = template.split("__BEGIN_DEPLOYMENT_EVIDENCE__\n")
    evidence, after = evidence.split("__END_DEPLOYMENT_EVIDENCE__\n")
    condition = "github.ref == 'refs/heads/env-prod'"
    if config["workflow"].get("deployment_records", False):
        condition += (
            " && github.actor == github.repository_owner"
            " && github.triggering_actor == github.repository_owner"
        )
    else:
        evidence = ""
    extras = "".join(
        f"          {key}: {value}\n"
        for key, value in config["workflow"]["extra_env"].items()
    )
    return (
        (before + evidence + after)
        .replace("__DEPLOY_CONDITION__", condition)
        .replace("__APP__", config["app"])
        .replace("__EXTRA_ENV__\n", extras)
    )


def download(url):
    with urllib.request.urlopen(url, timeout=30) as response:
        data = response.read(1024 * 1024 + 1)
    if len(data) > 1024 * 1024:
        raise ValueError("Shared source exceeds the download limit: " + url)
    return data


def main_commit():
    # Resolve once so a merge during the check cannot mix two releases.
    url = f"https://api.github.com/repos/{REPOSITORY}/git/ref/heads/main"
    ref = json.loads(download(url))
    commit = ref["object"]["sha"]
    if ref["ref"] != "refs/heads/main" or not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("Invalid Infrastructure main revision")
    return commit


def check_parity(root, source_root=None, sync=False):
    config = json.loads(
        (root / "deploy/production/app.json").read_text(encoding="utf-8")
    )
    if config["contract_version"] != 1:
        raise ValueError("Unsupported release contract version")

    if sync and (root / "deploy").resolve() != root.resolve() / "deploy":
        raise ValueError("Release source directory must not be a symlink")

    commit = main_commit() if source_root is None else None

    def read_source(name):
        if source_root is not None:
            data = (source_root / SOURCE / name).read_bytes()
        else:
            url = f"https://raw.githubusercontent.com/{REPOSITORY}/{commit}/{SOURCE}/{name}"
            data = download(url)
        return data.replace(b"\r\n", b"\n")

    # Read every source before writing so a failed download leaves the checkout intact.
    expected = {target: read_source(source) for target, source in FILES.items()}
    template = read_source("workflow.yml").decode("utf-8")
    expected[".github/workflows/ci-deploy.yml"] = render_workflow(
        template, config
    ).encode("utf-8")
    if sync:
        for name in expected:
            if (root / name).resolve() != root.resolve() / name:
                raise ValueError("Release source target must not be a symlink: " + name)
    for name, contents in expected.items():
        path = root / name
        if sync:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(contents)
        elif path.read_bytes().replace(b"\r\n", b"\n") != contents:
            raise ValueError("Shared release drift: " + name)
    return commit


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "target", nargs="?", type=Path, help="New private bundle output directory"
    )
    parser.add_argument(
        "--check-parity",
        action="store_true",
        help="Verify shared code, tests and workflow against Infrastructure main",
    )
    parser.add_argument(
        "--source-root",
        type=Path,
        help="Offline Infrastructure checkout for local parity development",
    )
    parser.add_argument(
        "--sync",
        action="store_true",
        help="Synchronize verified shared files and render the app workflow",
    )
    args = parser.parse_args(argv)
    if args.check_parity:
        if args.target is not None:
            parser.error("--check-parity cannot create a bundle")
        commit = check_parity(
            Path(__file__).resolve().parents[2], args.source_root, args.sync
        )
        if commit is None:
            print(f"Shared release files match the local source at {args.source_root}")
        else:
            print(f"Shared release files match {REPOSITORY} main at {commit}")
    else:
        if args.target is None or args.sync or args.source_root is not None:
            parser.error(
                "Provide a bundle target, or use --check-parity with verification options"
            )
        identity = build(args.target, os.environ)
        if output := os.getenv("GITHUB_OUTPUT"):
            with open(output, "a", encoding="utf-8") as stream:
                stream.write(f"release_id={identity}\n")
        else:
            print(identity)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError) as error:
        sys.exit(
            str(error) if isinstance(error, ValueError) else "Release tooling failed"
        )
