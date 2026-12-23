"""Run a Survival Regroup Charm test with independent clients inside a disposable network."""

import argparse
from contextlib import ExitStack
import json
import math
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory

from bedrock_smoke import (
    PINNED_BDS_SHA256, PINNED_BDS_VERSION, SmokeWorld, expect_line, install_addon,
    install_companion_addons, install_probe, prepare_server,
)

SCRIPTS = Path(__file__).resolve().parent
WORLD = SmokeWorld("Headless NARwhal Regroup", "narwhal_together",
                   "ed6ff4be-927f-4d23-bdc7-5c0de0bbdfa3", "84cdef19-488e-424e-9ef1-819cee3bf52c")
PLAYERS = {"host": "NarwhalHost", "guest": "NarwhalGuest"}


def sha256(path):
    from hashlib import file_digest

    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def confirms_feedback(client, role):
    key, peer = ("arrived", PLAYERS["guest"]) if role == "host" else ("teleported", PLAYERS["host"])
    try:
        message = json.loads(client.get("actionBar"))
    except (ValueError, TypeError):
        return False
    return message == {"rawtext": [{"translate": f"message.narwhal_together.{key}",
                                    "with": {"rawtext": [{"text": peer}]}}]}


def separation(players):
    return math.dist(*(tuple(players[role]["position"][axis] for axis in "xyz") for role in PLAYERS))


def verify_visits(visits):
    if not isinstance(visits, list) or len(visits) != 2:
        raise RuntimeError("Expected two Regroup visits in the same world before and after server restart")
    client_version = PINNED_BDS_VERSION.rsplit(".", 1)[0]
    for index, visit in enumerate(visits):
        server = visit["server"]
        if (server["online"] != sorted(PLAYERS.values()) or separation(server["before"]) <= 10
                or not 0.85 <= separation(server["after"]) <= 5
                or any(not math.isclose(separation(server[stage]), server[stage + "Distance"])
                       for stage in ("before", "after"))):
            raise RuntimeError("The real guest did not close the gap to the sole online host")
        for role, name in PLAYERS.items():
            before, after, entry = (server[point][role] for point in ("before", "after", "entry"))
            client = visit[role]
            if (not entry["id"] or any(row["name"] != name or row["id"] != entry["id"] or row["survival"] is not True
                    or row["dimension"] != "minecraft:overworld" for row in (before, after, entry))
                    or server["saved"][role] is not bool(index) or (index == 0 and entry["charms"] != 0)
                    or client["member"] is not True or client["role"] != role or client["dimension"] != 0
                    or client["gameVersion"] != client_version
                    or client["world"] != WORLD.name or client["route"] != "loopback NetherNet"
                    or any(abs(client["position"][axis] - after["position"][key]) > 0.75
                           for axis, key in ((0, "x"), (2, "z")))):
                raise RuntimeError("The same non-operator Survival client must supply both server and client evidence")
            if not confirms_feedback(client, role):
                raise RuntimeError(f"Missing native Regroup feedback addressed to the {role}")
        if (server["before"]["host"]["id"] == server["before"]["guest"]["id"]
                or server["before"]["guest"]["charms"] != 1 or server["after"]["guest"]["charms"] != 1
                or visit["host"]["usedCharm"] is not False or visit["guest"]["usedCharm"] is not True
                or visit["guest"]["retainedCharm"] is not True):
            raise RuntimeError("The distinct guest must use and retain a single real charm")
        if index:
            for role in PLAYERS:
                saved = visits[0]["server"]["after"][role]
                entry = server["entry"][role]
                if saved["id"] != entry["id"] or saved["charms"] != entry["charms"] or any(
                    abs(saved["position"][axis] - entry["position"][axis]) > 0.6 for axis in "xyz"
                ):
                    raise RuntimeError("Original player, position or inventory changed after save and rejoin")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("narwhal", type=Path)
    parser.add_argument("cops", type=Path)
    parser.add_argument("mushroom", type=Path)
    parser.add_argument("client", type=Path)
    parser.add_argument("artifacts", type=Path)
    args = parser.parse_args()

    # The same per-job isolation and subprocess cleanup as the private teammate session.
    private = runpy.run_path(str(SCRIPTS / "run-bedrock-teammate.py"))
    private["require_loopback_network"]()
    assets = {role: sha256(getattr(args, role)) for role in ("archive", "narwhal", "cops", "mushroom", "client")}
    if assets["archive"] != PINNED_BDS_SHA256:
        raise RuntimeError("The dedicated server archive differs from the Bedrock CI pin")

    args.artifacts.mkdir(exist_ok=False)
    proof = {"sha256": assets, "visits": []}
    print("NARWHAL_LOOPBACK_ASSETS " + json.dumps(assets), flush=True)
    with TemporaryDirectory(prefix="narwhal-regroup-native-") as directory:
        server_dir = Path(directory)
        prepare_server(args.archive, server_dir, WORLD, transport="nethernet")
        install_probe(server_dir, WORLD, SCRIPTS / "fixtures/narwhal-bedrock-joined-regroup.js")
        install_addon(args.narwhal, server_dir, WORLD)
        install_companion_addons((args.cops, args.mushroom), server_dir, WORLD)
        settings = (server_dir / "server.properties").read_text().replace("allow-list=true", "allow-list=false")
        settings += ("online-mode=false\nserver-ip=127.0.0.1\nserver-public-ip=198.18.0.44\n"
                     "default-player-permission-level=member\nlevel-type=FLAT\n")
        client = str(args.client.resolve())
        for visit in (1, 2):
            port = private["configure_loopback_port"](server_dir, settings)
            with private["running_server"](server_dir) as lines, ExitStack() as stack:
                expect_line(lines, "NARWHAL_JOINED_READY", startup_timeout=35)
                players = {}
                for role, name in PLAYERS.items():
                    log = stack.enter_context((args.artifacts / f"{visit}-{role}.log").open("w"))
                    players[role] = private["start_client"](stack, [client, "-bds-port", str(port), "-regroup-role", role], log)
                    expect_line(lines, f"NARWHAL_JOINED_PLAYER {name}", startup_timeout=75)
                marker = "NARWHAL_JOINED_REGROUP "
                line = expect_line(lines, marker, startup_timeout=30)
                result = {"server": json.loads(line.split(marker, 1)[1])}
                for role, process in players.items():
                    output, _ = process.communicate(timeout=25)
                    if process.returncode:
                        error_log = args.artifacts / f"{visit}-{role}.log"
                        raise RuntimeError(f"Regroup {role} exited with code {process.returncode}: {error_log.read_text().strip()}")
                    result[role] = json.loads(output)
                proof["visits"].append(result)
                print("NARWHAL_JOINED_VISIT " + json.dumps(result), flush=True)
            (args.artifacts / "joined-regroup.json").write_text(json.dumps(proof, indent=2) + "\n")
    verify_visits(proof["visits"])
    print("NARWHAL_JOINED_PASS", flush=True)


if __name__ == "__main__":
    main()
