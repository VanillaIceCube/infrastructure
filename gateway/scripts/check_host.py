"""Read-only preflight; fails on topology drift. Does not provision or repair."""

import argparse
import json
import subprocess

PROXY_ADDRESSES = {
    "notoli_backend_private": "172.30.88.2",
    "macromapper-ingress": "172.20.0.3",
    "mera-mera-no-mi-chest-ingress": "172.31.240.2",
}
NETWORKS = {
    "notoli_backend_private": (True, "172.30.88.0/29", {"notoli-backend"}),
    "notoli_default": (False, "172.18.0.0/16", {"notoli-frontend"}),
    "macromapper-ingress": (
        False,
        "172.20.0.0/16",
        {"macromapper-backend", "macromapper-frontend"},
    ),
    "mera-mera-no-mi-chest-ingress": (
        False,
        "172.31.240.0/24",
        {"mera-mera-no-mi-chest-backend", "mera-mera-no-mi-chest-frontend"},
    ),
}


def inspect(kind, name):
    result = subprocess.run(
        ["docker", kind, "inspect", name],
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    return json.loads(result.stdout)[0]


def verify(allow_missing_proxy=False, allow_missing_apps=False):
    proxy = "host-ingress-proxy"
    attached = set()
    for name, (internal, subnet, apps) in NETWORKS.items():
        network = inspect("network", name)
        expected = apps | {proxy}
        if network["Internal"] != internal:
            raise ValueError("Network internal flag changed")
        if [p["Subnet"] for p in network["IPAM"]["Config"]] != [subnet]:
            raise ValueError("IPAM changed")
        members = {v["Name"]: v for v in network["Containers"].values()}
        attached.update(members)
        required = (set() if allow_missing_apps else apps) | (
            set() if allow_missing_proxy else {proxy}
        )
        if not required <= members.keys() <= expected:
            raise ValueError("Unexpected/missing route-network member")
        if name == "notoli_backend_private" and "notoli-backend" in members:
            if members["notoli-backend"]["IPv4Address"].split("/")[0] != "172.30.88.3":
                raise ValueError("Notoli backend address changed")
        if name in PROXY_ADDRESSES and proxy in members:
            if members[proxy]["IPv4Address"].split("/")[0] != PROXY_ADDRESSES[name]:
                raise ValueError(f"Proxy trust address changed on {name}")
        for container in apps & members.keys():
            if not container.endswith("-backend"):
                continue
            backend = inspect("container", container)
            if backend["HostConfig"]["PortBindings"]:
                raise ValueError("Backend unexpectedly exposes a host port")
            if (
                f"DJANGO_TRUSTED_PROXY_IPS={PROXY_ADDRESSES[name]}"
                not in backend["Config"]["Env"]
            ):
                raise ValueError("Proxy trust changed")
    if not allow_missing_proxy:
        ingress = inspect("container", proxy)
        if not ingress["State"]["Running"]:
            raise ValueError("Ingress is not running")
        if set(ingress["NetworkSettings"]["Networks"]) != set(NETWORKS):
            raise ValueError("Unexpected ingress network")
    return attached


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    try:
        verify()
        print("Gateway and application network boundaries verified")
    except (
        ValueError,
        KeyError,
        subprocess.CalledProcessError,
        subprocess.TimeoutExpired,
    ):
        raise SystemExit(
            "Preflight failed; inspect drift privately before any mutation."
        ) from None
