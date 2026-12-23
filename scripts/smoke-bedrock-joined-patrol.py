"""Verify an independent driver and passenger finish a patrol on private loopback Bedrock."""

import argparse
from contextlib import ExitStack
import json
import math
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory

from bedrock_smoke import (
    PINNED_BDS_SHA256, PINNED_BDS_VERSION, SmokeWorld, expect_line, install_addon, install_companion_addons,
    install_probe, prepare_server,
)

SCRIPTS = Path(__file__).resolve().parent
WORLD = SmokeWorld("Headless Cops Patrol", "cops_robbers",
                   "f17a2661-15f0-4ad0-95b4-48f02647ace7", "410058a1-c48a-49ef-9b6f-dbfa9218e882")
COPS_DRAFT_SHA256 = "5e72e97782909ab0b93947d18a86ff34d2ac5ad25642bf4243d49e66437ff2fe"
PLAYERS = {"driver": "PatrolDriver", "passenger": "PatrolPassenger"}


def digest(path):
    from hashlib import file_digest

    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def validate_steering(sample, ticks):
    for key in ("driverInput", "passengerInput"):
        if type(sample[key]) is not int or not 0 <= sample[key] <= ticks:
            raise RuntimeError("Steering input count is outside the sampling window")
    for key in ("maxTravel", "maxTurn"):
        if not finite(sample[key]) or sample[key] < 0:
            raise RuntimeError("Invalid patrol travel or turn measurement")


def verify(visits):
    if not isinstance(visits, list) or len(visits) != 2:
        raise RuntimeError("Expected two patrol visits separated by a save and restart")
    first, second = (row["server"] for row in visits)
    if (first["visit"], second["visit"]) != (1, 2):
        raise RuntimeError("Patrol proof is missing the original run or the rejoin")
    for visit in visits:
        server = visit["server"]
        for role, name in PLAYERS.items():
            client = visit[role]
            actor = server["entry"][name]
            if any(type(client[t]) is not int or client[t] < 0 for t in ("driverTicks", "passengerTicks")):
                raise RuntimeError("Invalid client driving or passenger tick count")
            if (actor["name"] != name or not actor["id"] or actor["survival"] is not True
                    or client["role"] != role or client["member"] is not True or client["car"] != server["car"]
                    or client["world"] != WORLD.name or client["route"] != "loopback NetherNet"
                    or client["gameVersion"] != PINNED_BDS_VERSION.rsplit(".", 1)[0]):
                raise RuntimeError("Patrol lacks verified native member and cruiser identity")
    if (first["entry"][PLAYERS["driver"]]["id"] == first["entry"][PLAYERS["passenger"]]["id"]
            or any(first["entry"][name]["id"] != second["entry"][name]["id"] or not second["entry"][name]["controls"]
                   for name in PLAYERS.values())):
        raise RuntimeError("Both original players must rejoin with their own controls")
    for role, name in PLAYERS.items():
        identity = first["entry"][name]["id"]
        exit_record = first["afterExit"][role]
        if (first["dualRiders"][role]["id"] != identity or first["dualRiders"][role]["aboard"] is not True
                or exit_record["id"] != identity or second["jailed"][role]["id"] != identity):
            raise RuntimeError("The actor driving or riding is different from the joined member")
        exit_position = [exit_record["position"][axis] for axis in "xyz"]
        rejoin_position = [second["entry"][name]["position"][axis] for axis in "xyz"]
        if not all(map(finite, exit_position + rejoin_position)) or math.dist(exit_position, rejoin_position) >= 1:
            raise RuntimeError("An original crew member did not return at their saved position")
    steering = first["steering"]
    idle, attempt = steering["idle"], steering["attempt"]
    validate_steering(idle, 16)
    validate_steering(attempt, 32)
    if idle["driverInput"] or idle["passengerInput"] or idle["maxTravel"] > 0.2 or idle["maxTurn"] > 3:
        raise RuntimeError(f"Cruiser did not settle with both riders idle: {idle}")
    if (attempt["passengerInput"] < 3 or attempt["driverInput"] or attempt["maxTravel"] > 0.4
            or attempt["maxTurn"] > 10 or visits[0]["passenger"]["passengerTicks"] < 12):
        raise RuntimeError(f"Passenger movement was missing or moved/turned the cruiser: {attempt}")
    if (steering["signal"] != 0 or steering["seats"] != list(PLAYERS.values())
            or "cops_robbers.signals.driver" not in visits[0]["passenger"]["feedback"]
            or not {"cops_robbers.signals.lights", "cops_robbers.signals.siren"} <= set(visits[0]["driver"]["feedback"])):
        raise RuntimeError("Passenger signals were accepted or the driver's signals were not observed")
    captured, resumed, jailed = first["captured"], second["resumed"], second["jailed"]
    if (any(row["driver"]["driverTicks"] <= 0 or row["passenger"]["driverTicks"] != 0 for row in visits)
            or first["robbery"]["initialGold"] != 8 or first["robbery"]["vaultAfter"] != 0
            or captured["concealed"] is not True or not finite(captured["driven"]) or captured["driven"] <= 2
            or first["afterExit"]["passenger"]["aboard"] is not False
            or first["afterExit"]["driver"]["aboard"] is not True or first["afterExit"]["vaultGold"] != 0
            or "passenger-exit" not in visits[0]["passenger"]["actions"]):
        raise RuntimeError("The first visit must drive, capture and dismount the guest with gold in escrow")
    if (first["car"] != captured["cruiser"] or first["car"] != resumed["car"] or first["car"] != second["car"]
            or first["robbery"]["id"] != captured["id"] or captured["id"] != resumed["robber"] or captured["id"] != jailed["id"]
            or resumed["signal"] != 2 or resumed["concealed"] is not True or resumed["vaultGold"] != 0
            or jailed["concealed"] is not False or jailed["vaultGold"] != 0 or second["goldReturned"] != 8
            or "return-gold" not in visits[1]["passenger"]["actions"]):
        raise RuntimeError("The original cruiser and robber must survive restart and complete the gold return")
    for visit, expected in zip(visits, ("caught", "jailed")):
        marker = "cops_robbers.patrol." + expected
        if any(marker not in visit[role]["feedback"] for role in PLAYERS):
            raise RuntimeError("Both native riders must receive the patrol result")
    if "cops_robbers.patrol.complete" not in visits[1]["passenger"]["feedback"]:
        raise RuntimeError("The passenger did not receive the bank's gold-return confirmation")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("cops", type=Path)
    parser.add_argument("narwhal", type=Path)
    parser.add_argument("mushroom", type=Path)
    parser.add_argument("client", type=Path)
    parser.add_argument("artifacts", type=Path)
    args = parser.parse_args()

    private = runpy.run_path(str(SCRIPTS / "run-bedrock-teammate.py"))
    private["require_loopback_network"]()
    assets = {role: digest(getattr(args, role)) for role in ("archive", "cops", "narwhal", "mushroom", "client")}
    if assets["archive"] != PINNED_BDS_SHA256 or assets["cops"] != COPS_DRAFT_SHA256:
        raise RuntimeError("Use the pinned Bedrock server and the checksum-verified Cops playtest draft")

    args.artifacts.mkdir(exist_ok=False)
    proof = {"sha256": assets, "visits": []}
    print("COPS_LOOPBACK_ASSETS " + json.dumps(assets), flush=True)
    with TemporaryDirectory(prefix="cops-joined-patrol-") as directory:
        server_dir = Path(directory)
        prepare_server(args.archive, server_dir, WORLD, transport="nethernet")
        install_probe(server_dir, WORLD, SCRIPTS / "fixtures/cops-bedrock-joined-patrol.js")
        install_addon(args.cops, server_dir, WORLD)
        install_companion_addons((args.narwhal, args.mushroom), server_dir, WORLD)
        settings = (server_dir / "server.properties").read_text().replace("allow-list=true", "allow-list=false")
        settings += ("online-mode=false\nserver-ip=127.0.0.1\nserver-public-ip=198.18.0.44\n"
                     "default-player-permission-level=member\nlevel-type=FLAT\n")
        client = str(args.client.resolve())
        for visit in (1, 2):
            port = private["configure_loopback_port"](server_dir, settings)
            with private["running_server"](server_dir) as lines, ExitStack() as stack:
                expect_line(lines, "COPS_JOINED_READY", startup_timeout=40)
                players = {}
                for role, name in PLAYERS.items():
                    log = stack.enter_context((args.artifacts / f"{visit}-{role}.log").open("w"))
                    players[role] = private["start_client"](stack, [client, "-bds-port", str(port), "-patrol-role", role], log)
                    expect_line(lines, "COPS_JOINED_PLAYER " + name, startup_timeout=65)
                marker = "COPS_JOINED_VISIT "
                line = expect_line(lines, marker, startup_timeout=100)
                result = {"server": json.loads(line.split(marker, 1)[1])}
                for role, process in players.items():
                    output, _ = process.communicate(timeout=20)
                    if process.returncode:
                        error = (args.artifacts / f"{visit}-{role}.log").read_text().strip()
                        raise RuntimeError(f"Patrol {role} exited with code {process.returncode}: {error}")
                    result[role] = json.loads(output)
                proof["visits"].append(result)
                sys.stdout.write("COPS_JOINED_CLIENT_VISIT " + json.dumps(result) + "\n")
                sys.stdout.flush()
            (args.artifacts / "joined-patrol.json").write_text(json.dumps(proof, indent=2) + "\n")
    verify(proof["visits"])
    print("COPS_JOINED_PASS", flush=True)


if __name__ == "__main__":
    main()
