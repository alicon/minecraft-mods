"""Run headless Bedrock client smoke tests on a fresh NetherNet BDS world on Linux."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import queue
import shlex
import socket
import subprocess
import tempfile
import threading

from bedrock_smoke import SmokeWorld, collect_output, expect_line, install_addon, install_probe, prepare_server


def install_walk_observer(server_dir, world):
    install_probe(server_dir, world, Path(__file__).with_name("fixtures") / "pickles-bedrock-walk.js")
    world_dir = server_dir / "worlds" / world.name
    world_dir.mkdir(parents=True, exist_ok=True)
    (world_dir / "world_behavior_packs.json").write_text(json.dumps([
        {"pack_id": world.probe_id, "version": [1, 0, 0]},
    ]))


def verify_walk(port, artifacts, lines):
    client = subprocess.run([os.environ["BEDROCK_VISIT_BIN"], "-bds-port", str(port), "-walk-forward"],
                            capture_output=True, text=True, timeout=110)
    if client.returncode:
        raise RuntimeError(f"PicklesBot forward input failed: {client.stderr.strip()}")
    expect_line(lines, "Player Spawned: PicklesBot", startup_timeout=10)
    marker = "PICKLES_FORWARD_WALK "
    observation = json.loads(expect_line(lines, marker, startup_timeout=10).split(marker, 1)[1])
    expect_line(lines, "Player disconnected: PicklesBot", startup_timeout=10)
    (artifacts / "avatar-report.json").write_text(json.dumps(
        {"client": json.loads(client.stdout), "server": observation}, indent=2) + "\n")


@contextmanager
def running_server(server_dir):
    prefix = shlex.split(os.environ.get("MUSHROOM_BEDROCK_SERVER_PREFIX", ""))
    with subprocess.Popen([*prefix, str(server_dir / "bedrock_server")], cwd=server_dir,
                          env={**os.environ, "LD_LIBRARY_PATH": str(server_dir)}, text=True,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as server:
        lines = queue.Queue()
        reader = threading.Thread(target=collect_output, args=(server.stdout, lines), daemon=True)
        reader.start()
        try:
            expect_line(lines, "Server started.", startup_timeout=90)
            yield lines
        finally:
            if server.poll() is None:
                try:
                    server.stdin.write("stop\n")
                    server.stdin.flush()
                    server.wait(timeout=30)
                except (BrokenPipeError, subprocess.TimeoutExpired):
                    server.kill()
                    server.wait()
            reader.join(timeout=5)
        if server.returncode:
            raise RuntimeError(f"Bedrock server exited with code {server.returncode}")


def configure_loopback_port(server_dir, settings):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        (server_dir / "server.properties").write_text(settings + f"server-port={port}\n")
    return port


def verify_portal_owner(server_dir, settings, artifacts):
    observations = []
    visits = (
        ("MUSHROOM_OWNER_PORTAL ", ["-walk-forward", "-forward-ticks", "17", "-hold-open", "18s"]),
        ("MUSHROOM_OWNER_REJOIN ", ["-hold-open", "10s"]),
    )
    for marker, actions in visits:
        # Open a fresh transport socket after each process restart. The saved
        # world and owner identity are independent of the loopback port.
        port = configure_loopback_port(server_dir, settings)
        with running_server(server_dir) as lines:
            expect_line(lines, "MUSHROOM_OWNER_READY", startup_timeout=45)
            client = subprocess.run([os.environ["BEDROCK_VISIT_BIN"], "-bds-port", str(port), *actions],
                                    capture_output=True, text=True, timeout=110)
            if client.returncode:
                raise RuntimeError(f"PicklesBot connection failed: {client.stderr.strip()}")
            expect_line(lines, "Player Spawned: PicklesBot", startup_timeout=10)
            server = json.loads(expect_line(lines, marker, startup_timeout=10).split(marker, 1)[1])
            expect_line(lines, "Player disconnected: PicklesBot", startup_timeout=10)
            observations.append({"client": json.loads(client.stdout), "server": server})
    first, second = (observation["server"] for observation in observations)
    if (first["ownerId"], first["dogId"]) != (second["ownerId"], second["dogId"]):
        raise RuntimeError("The portal crossing and restart did not retain both original identities")
    (artifacts / "portal-owner-rejoin.json").write_text(json.dumps(observations, indent=2) + "\n")


def smoke(archive, artifacts, *, walk=False, companion_travel_addon=None):
    root = Path(__file__).resolve().parents[1]
    artifacts.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="bedrock-rejoin-") as temporary:
        server_dir = Path(temporary)
        world = SmokeWorld("Headless harness pasture", "mushroom_the_yorkie" if companion_travel_addon else "",
                           "e5efd5b7-91a1-443a-aceb-4fc1b2cedb46",
                           "564c2253-ab3e-4d8f-9eb6-86b4758906b4")
        prepare_server(archive, server_dir, world, transport="nethernet")
        settings = (server_dir / "server.properties").read_text().replace("allow-list=true", "allow-list=false")
        settings += "online-mode=false\nserver-ip=127.0.0.1\n"
        if walk:
            install_walk_observer(server_dir, world)
            settings += "level-type=FLAT\n"
        if companion_travel_addon:
            install_addon(companion_travel_addon, server_dir, world)
            install_probe(server_dir, world, Path(__file__).with_name("fixtures") / "mushroom-bedrock-owner-portal-rejoin.js")
            verify_portal_owner(server_dir, settings, artifacts)
            return
        port = configure_loopback_port(server_dir, settings)
        with running_server(server_dir) as lines:
            if walk:
                verify_walk(port, artifacts, lines)
            else:
                subprocess.run(["node", "tools/playtest-harness/src/cli.js", "--scenario", "bedrock-rejoin",
                                "--bds-port", str(port), "--artifacts-dir", str(artifacts)], cwd=root,
                               env={**os.environ, "BEDROCK_TEST_REALM_ID": ""}, timeout=215, check=True)
                for _ in range(2):
                    expect_line(lines, "Player Spawned: PicklesBot", startup_timeout=10)
                    expect_line(lines, "Player disconnected: PicklesBot", startup_timeout=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--artifacts-dir", type=Path, required=True)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--avatar-walk", action="store_true")
    modes.add_argument("--companion-travel-addon", type=Path, help="cross a native portal and rejoin with the same dog")
    args = parser.parse_args()
    smoke(args.archive, args.artifacts_dir.resolve(), walk=args.avatar_walk,
          companion_travel_addon=args.companion_travel_addon)
