"""Verify that a Cops upgrade preserves existing kits and fixes newly placed doors."""

import argparse
from contextlib import ExitStack
import json
import math
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory

from bedrock_smoke import (
    PINNED_BDS_SHA256, PINNED_BDS_VERSION, SmokeWorld, expect_line, install_addon,
    install_probe, loaded_behavior_pack, prepare_server,
)

SCRIPTS = Path(__file__).resolve().parent
WORLD = SmokeWorld("Headless Cops Kit Upgrade", "cops_robbers",
                   "5f00d93c-fc49-495c-9415-3ca4fab4c8a7", "04fa0ae8-4b36-444c-b664-05f77b82dd5b")
COPS_BEHAVIOR_ID = "4da49bba-bf03-4104-be22-002c8de79336"
VERSIONS = {
    "768266886f7db4e3d9212f3477260feea45a756f8a7c415b6017f3ca31a8a76f": "0.1.3",
    "5e72e97782909ab0b93947d18a86ff34d2ac5ad25642bf4243d49e66437ff2fe": "0.1.4",
    "13be175b18643f5da6a7c5d34615f8c73b148709ac4c82fa196c0985f531c6ad": "0.1.5",
}
PLAYERS = {"driver": "PatrolDriver", "passenger": "PatrolPassenger"}


def digest(path):
    from hashlib import file_digest

    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def expected_packs(assets):
    paths = [assets["previous"], assets["current"]]
    versions = [VERSIONS.get(pack) for pack in paths]
    if assets["archive"] != PINNED_BDS_SHA256 or versions[0] not in ("0.1.3", "0.1.4") or versions[1] != "0.1.5":
        raise RuntimeError("Use the pinned BDS and exact Cops 0.1.3 or 0.1.4 and 0.1.5 archives")
    return [(sha, f"(id: {COPS_BEHAVIOR_ID}, version: {version}) @ behavior_packs/{WORLD.addon_folder}")
            for sha, version in zip(paths, versions)]


def xyz(location):
    values = [location[axis] for axis in "xyz"]
    if not all(type(value) in (int, float) and math.isfinite(value) for value in values):
        raise RuntimeError("Missing finite member or door coordinates")
    return values


def verify_door(halves, facing, opened):
    if len(halves) != 2 or any(half["type"] != "minecraft:wooden_door"
            or half["states"]["minecraft:cardinal_direction"] != facing
            or half["states"]["upper_block_bit"] is not bool(height)
            or half["states"]["open_bit"] is not opened for height, half in enumerate(halves)):
        raise RuntimeError("Missing exact upper and lower door states")


def verify_placement(receipt, player, client, stage, item, x):
    if (receipt["id"] != player or receipt["consumed"] is not True
            or receipt["preview"] != {"item": item, "untouched": True}
            or xyz(receipt["target"]) != [x, 210, 6]
            or client["actions"] != [stage + "-preview", stage + "-build"]
            or client["feedback"] != ["cops_robbers.kit.preview", "cops_robbers.kit.built"]):
        raise RuntimeError("Missing member preview, build, consumption or feedback")


def verify(proof):
    boots = proof["copsBoots"]
    if len(boots) != 2 or any(boot["sha256"] != package or " INFO] Pack Stack - [" not in boot["packStack"]
            or not boot["packStack"].endswith(marker)
            for boot, (package, marker) in zip(boots, expected_packs(proof["sha256"]))):
        raise RuntimeError("BDS must load the original and upgraded Cops packs in order")
    visits = proof["visits"]
    if len(visits) != 2 or [row["server"]["visit"] for row in visits] != [1, 2]:
        raise RuntimeError("Expected an old visit and a rejoin from the new server boot")
    first, second = (row["server"] for row in visits)
    for row, server in zip(visits, (first, second)):
        if len(server["members"]) != 2 or len({member["id"] for member in server["members"]}) != 2:
            raise RuntimeError("A visit lacks two independent server members")
        for (role, name), member in zip(PLAYERS.items(), server["members"]):
            client = row[role]
            if (member["name"] != name or not member["id"] or member["survival"] is not True
                    or member["marker"] != "Saved kit crew: " + name or client["member"] is not True
                    or client["role"] != role or client["world"] != WORLD.name or client["route"] != "loopback NetherNet"
                    or client["gameVersion"] != PINNED_BDS_VERSION.rsplit(".", 1)[0]):
                raise RuntimeError("Member, route or server version evidence is incomplete")
    for old, current in zip(first["members"], second["members"]):
        if old["id"] != current["id"] or math.dist(xyz(old["position"]), xyz(current["position"])) >= 1:
            raise RuntimeError("An original member or saved position did not survive the restart")
    old_driver, old_passenger = [player["id"] for player in first["members"]]
    verify_placement(first["placements"]["bank"], old_driver, visits[0]["driver"], "old-bank", "cops_robbers:bank_kit", 8)
    verify_placement(first["placements"]["station"], old_passenger, visits[0]["passenger"],
                     "old-station", "cops_robbers:police_station_kit", 32)
    verify_placement(second["placement"], old_driver, visits[1]["driver"], "new-bank", "cops_robbers:bank_kit", 52)
    bank, station = first["kits"]["bank"], first["kits"]["station"]
    new = second["newBank"]
    crew_ids = bank["crew"] + station["crew"] + new["crew"]
    if (first["kits"] != second["kits"] or [len(kit["crew"]) for kit in (bank, station, new)] != [3, 1, 3]
            or len(set(crew_ids)) != 7 or not all(crew_ids) or bank["journal"] != "Original bank journal"
            or new["journal"] is not None or bank["gold"] != {"item": "minecraft:gold_ingot", "count": 8}
            or bank["gold"] != new["gold"]):
        raise RuntimeError("Saved or newly placed kit evidence is incomplete")
    verify_door(bank["door"], "north", False)
    verify_door(station["door"], "north", False)
    verify_door(new["door"], "west", False)
    door = second["doorway"]
    verify_door(door["closed"], "west", False)
    verify_door(door["opened"], "west", True)
    start, end = xyz(door["start"]), xyz(door["end"])
    hit = door["input"]
    if (door["id"] != old_passenger or hit["id"] != old_passenger or hit["item"] is not None
            or hit["face"] != "North" or xyz(hit["location"]) != [52, 212, 6]
            or visits[1]["passenger"]["actions"] != ["open-new-bank"]
            or door["closedRays"] != ["minecraft:wooden_door"] * 6 or door["openRays"] != [None] * 6
            or not 52.35 <= start[0] <= 52.65 or not 52.35 <= end[0] <= 52.65
            or start[2] >= 6 or end[2] < 7.45 or end[1] < 211.9
            or type(door["moveTicks"]) is not int or door["moveTicks"] < 1):
        raise RuntimeError("The original guest did not cross the new bank doorway in Survival")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("archive", "previous", "current", "client", "artifacts"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    private = runpy.run_path(str(SCRIPTS / "run-bedrock-teammate.py"))
    private["require_loopback_network"]()
    assets = {name: digest(getattr(args, name)) for name in ("archive", "previous", "current", "client")}
    packs = expected_packs(assets)
    proof = {"sha256": assets, "copsBoots": [], "visits": []}
    args.artifacts.mkdir(exist_ok=False)
    print("COPS_KIT_UPGRADE_ASSETS " + json.dumps(assets), flush=True)
    with TemporaryDirectory(prefix="cops-kit-upgrade-") as temporary:
        server_dir = Path(temporary)
        prepare_server(args.archive, server_dir, WORLD, transport="nethernet")
        install_probe(server_dir, WORLD, SCRIPTS / "fixtures/cops-bedrock-joined-kit-upgrade.js")
        settings = (server_dir / "server.properties").read_text().replace("allow-list=true", "allow-list=false")
        settings += ("online-mode=false\nserver-ip=127.0.0.1\nserver-public-ip=198.18.0.44\n"
                     "default-player-permission-level=member\nlevel-type=FLAT\n")
        for index, addon in enumerate((args.previous, args.current), 1):
            install_addon(addon, server_dir, WORLD)
            port = private["configure_loopback_port"](server_dir, settings)
            startup = []
            with private["running_server"](server_dir, startup_log=startup) as lines, ExitStack() as stack:
                package_sha, marker = packs[index - 1]
                boot = {"sha256": package_sha, "packStack": loaded_behavior_pack(startup, marker)}
                proof["copsBoots"].append(boot)
                print("COPS_KIT_UPGRADE_BOOT " + json.dumps(boot), flush=True)
                expect_line(lines, "COPS_KIT_UPGRADE_READY", startup_timeout=40)
                clients = {}
                for role, name in PLAYERS.items():
                    log = stack.enter_context((args.artifacts / f"{index}-{role}.log").open("w"))
                    command = [str(args.client.resolve()), "-bds-port", str(port), "-patrol-role", role]
                    clients[role] = private["start_client"](stack, command, log)
                    expect_line(lines, "COPS_KIT_UPGRADE_PLAYER " + name, startup_timeout=65)
                marker = "COPS_KIT_UPGRADE_VISIT "
                line = expect_line(lines, marker, startup_timeout=80)
                receipt = {"server": json.loads(line.partition(marker)[2])}
                for role, client in clients.items():
                    output, _ = client.communicate(timeout=20)
                    if client.returncode:
                        raise RuntimeError(f"Independent Cops {role} exited with code {client.returncode}")
                    receipt[role] = json.loads(output)
                proof["visits"].append(receipt)
                print("COPS_KIT_UPGRADE_RECEIPT " + json.dumps(receipt), flush=True)
            (args.artifacts / "kit-upgrade.json").write_text(json.dumps(proof, indent=2) + "\n")
    verify(proof)
    print("COPS_KIT_UPGRADE_PASS", flush=True)


if __name__ == "__main__":
    main()
