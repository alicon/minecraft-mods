"""Run a Survival Regroup Charm test with independent clients inside a disposable network."""

import argparse
from contextlib import ExitStack
from dataclasses import replace
import json
import math
from pathlib import Path
import runpy
import sys
from tempfile import TemporaryDirectory

from bedrock_smoke import (
    PINNED_BDS_SHA256, PINNED_BDS_VERSION, SmokeWorld, expect_line, install_addon,
    install_companion_addons, install_probe, loaded_behavior_pack, prepare_server,
)

SCRIPTS = Path(__file__).resolve().parent
WORLD = SmokeWorld("Headless NARwhal Regroup", "narwhal_together",
                   "ed6ff4be-927f-4d23-bdc7-5c0de0bbdfa3", "84cdef19-488e-424e-9ef1-819cee3bf52c")
CRAFT_WORLD = replace(WORLD, name="Headless NARwhal Craft")
RIDE_WORLD = replace(WORLD, name="Headless NARwhal Ride")
PLAYERS = {"host": "NarwhalHost", "guest": "NarwhalGuest"}
NARWHAL_BEHAVIOR_ID = "346db46b-3734-44f5-83e2-11d0d98f339c"
NARWHAL_PREVIOUS_SHA256 = "3c3b893cbe47393bac8f449729acc18ce2b71ff1db98e419e30f7769abb9cfbd"
RELEASE_PACKS = {
    "mushroom": "b8a98a2aa1c5fc5bc31c3a0b9b85bc9af8732f97dd0a4465e029654b11c23798",
    "cops": "5e72e97782909ab0b93947d18a86ff34d2ac5ad25642bf4243d49e66437ff2fe",
    "narwhal": "7815589ac603eb5c1767b993b825e8aa652878e3954a937f42f507bc8a81bec5",
}

# The two Mushroom 0.1.29 builds have different bytes. The ordinary --ride
# control above remains pinned to the download. Only the upgrade uses QA.
COMPANION_UPGRADE = {
    "priorCops": RELEASE_PACKS["cops"],
    "priorMushroom": "408d7f38461abfc5ed41ec7d7897536972e2637a869a8c6fe7c4bfa48f022852",
    "cops": "13be175b18643f5da6a7c5d34615f8c73b148709ac4c82fa196c0985f531c6ad",
    "mushroom": "1afe9aa7e63235b2625d2c76b3fb5ec70569a2f6763fbd3b890cced53049bb13",
}
COMPANION_PACKS = (
    ("4da49bba-bf03-4104-be22-002c8de79336", ("0.1.4", "0.1.5")),
    ("39cd5d27-46ff-4535-8858-c031b7eee2f7", ("0.1.19", "0.1.29")),
)


def emit_receipt(tag, value):
    # A server reader writes to stdout concurrently. Keep the newline in the same write.
    sys.stdout.write(f"{tag} {json.dumps(value)}\n")
    sys.stdout.flush()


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


def distance(first, second):
    return math.dist(*(tuple(actor["position"][axis] for axis in "xyz") for actor in (first, second)))


def separation(players):
    return distance(players["host"], players["guest"])


def upgrade_steps(assets):
    if assets.get("upgradeFrom") != NARWHAL_PREVIOUS_SHA256 or assets.get("narwhal") != RELEASE_PACKS["narwhal"]:
        raise RuntimeError("The upgrade requires the exact NARwhal 0.1.0 and 0.1.1 archives")
    return ((assets["upgradeFrom"], "0.1.0"), (assets["narwhal"], "0.1.1"))


def loaded_pack_marker(version):
    return f"(id: {NARWHAL_BEHAVIOR_ID}, version: {version}) @ behavior_packs/{WORLD.addon_folder}"


def verify_upgrade_boots(proof):
    steps = upgrade_steps(proof["sha256"])
    boots = proof.get("narwhalBoots") or []
    if len(boots) != len(steps) or any(
        boot.get("sha256") != digest or " INFO] Pack Stack - [" not in boot.get("packStack", "")
        or not boot["packStack"].endswith(loaded_pack_marker(version))
        for boot, (digest, version) in zip(boots, steps)
    ):
        raise RuntimeError("BDS must load the original and upgraded NARwhal packs in order")


def verify_stack_archives(assets):
    upgrade_steps(assets)
    for key, digest in COMPANION_UPGRADE.items():
        if assets.get(key) != digest:
            raise RuntimeError(f"Combined upgrade requires the exact {key} archive")


def companion_entries(startup, index):
    entries = []
    for slot, (uuid, versions) in enumerate(COMPANION_PACKS, start=1):
        folder = f"@ behavior_packs/{WORLD.addon_folder}_companion_{slot}"
        matches = [line for line in startup if " INFO] Pack Stack - [" in line
                   and (f"(id: {uuid}," in line or line.strip().endswith(folder))]
        if len(matches) != 1:
            raise RuntimeError(f"Expected one active companion pack in {folder}")
        entries.append(loaded_behavior_pack(matches, f"(id: {uuid}, version: {versions[index]}) {folder}"))
    return entries


def verify_companion_boots(boots):
    if len(boots) != 2:
        raise RuntimeError("Expected a companion pack stack for each of two BDS boots")
    for index, lines in enumerate(boots):
        companion_entries(lines, index)


def verify_ride(visits):
    original = visits[0]["server"]["mixed"]["before"]
    for visit in visits:
        server = visit["server"]
        before, after = (server["mixed"][stage] for stage in ("before", "after"))
        guest = visit["guest"]
        if (before["car"]["riders"] != [server["before"]["guest"]["id"]] or after["car"]["riders"] != []
                or guest.get("boardedCruiser") is not True or guest.get("dismountedCruiser") is not True
                or guest.get("cruiser") != original["car"]["id"]
                or any(phase["car"]["id"] != original["car"]["id"]
                       or not 0 <= distance(phase["car"], original["car"]) <= 0.75 for phase in (before, after))):
            raise RuntimeError("The guest must board and leave the same cruiser without relocating it")
        if (not 0 < original["dog"]["health"] <= 20 or not original["dog"]["id"]
                or not 0 <= distance(server["before"]["host"], server["after"]["host"]) <= 0.75
                or any(phase["dog"]["id"] != original["dog"]["id"]
                       or phase["dog"]["health"] != original["dog"]["health"]
                       or phase["dog"]["owner"] != server[stage]["host"]["id"]
                       or not 0 <= distance(phase["dog"], server[stage]["host"]) <= 4
                       for stage, phase in (("before", before), ("after", after)))):
            raise RuntimeError("The same healthy Mushroom must remain with its original host")


def verify_visits(visits, *, crafting=False, riding=False):
    if not isinstance(visits, list) or len(visits) != 2:
        raise RuntimeError("Expected two Regroup visits in the same world before and after server restart")
    client_version = PINNED_BDS_VERSION.rsplit(".", 1)[0]
    world = RIDE_WORLD if riding else CRAFT_WORLD if crafting else WORLD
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
                    or client["world"] != world.name or client["route"] != "loopback NetherNet"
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
        if crafting:
            guest = server["before"]["guest"]
            ingredients = server.get("beforeCraft")
            if index == 0 and (not ingredients or ingredients["id"] != guest["id"] or ingredients["charms"] != 0
                               or (ingredients["paper"], ingredients["copper"]) != (1, 1)):
                raise RuntimeError("The guest must start with one paper, one copper ingot and no charm")
            if (visit["guest"].get("craftedCharm") is not (index == 0) or (index and ingredients is not None)
                    or any(server[stage]["guest"][item] for stage in ("before", "after") for item in ("paper", "copper"))):
                raise RuntimeError("The first guest craft must consume both ingredients and rejoin without crafting again")
        if index:
            for role in PLAYERS:
                saved = visits[0]["server"]["after"][role]
                entry = server["entry"][role]
                if saved["id"] != entry["id"] or saved["charms"] != entry["charms"] or any(
                    abs(saved["position"][axis] - entry["position"][axis]) > 0.6 for axis in "xyz"
                ):
                    raise RuntimeError("Original player, position or inventory changed after save and rejoin")
    if riding:
        verify_ride(visits)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("narwhal", type=Path)
    parser.add_argument("cops", type=Path)
    parser.add_argument("mushroom", type=Path)
    parser.add_argument("client", type=Path)
    parser.add_argument("artifacts", type=Path)
    parser.add_argument("--upgrade-from", type=Path, help="start the disposable world on the exact NARwhal 0.1.0 archive")
    parser.add_argument("--upgrade-companions-from", type=Path, nargs=2, metavar=("OLD_COPS", "OLD_MUSHROOM"),
                        help="with --ride and --upgrade-from, upgrade all three pinned packs on the same save")
    profiles = parser.add_mutually_exclusive_group()
    profiles.add_argument("--craft", action="store_true", help="craft in Survival from two normally picked-up ingredients")
    profiles.add_argument("--ride", action="store_true", help="regroup from a Cops cruiser with the exact three release packs")
    args = parser.parse_args()
    previous = args.upgrade_companions_from
    if previous and not (args.ride and args.upgrade_from):
        parser.error("--upgrade-companions-from requires both --ride and --upgrade-from")
    companions = (args.cops, args.mushroom)

    # The same per-job isolation and subprocess cleanup as the private teammate session.
    private = runpy.run_path(str(SCRIPTS / "run-bedrock-teammate.py"))
    private["require_loopback_network"]()
    assets = {role: sha256(getattr(args, role)) for role in ("archive", "narwhal", "cops", "mushroom", "client")}
    if assets["archive"] != PINNED_BDS_SHA256:
        raise RuntimeError("The dedicated server archive differs from the Bedrock CI pin")
    if args.ride and not previous and any(assets[role] != digest for role, digest in RELEASE_PACKS.items()):
        raise RuntimeError("The mixed ride requires the exact versioned Mushroom, Cops and NARwhal archives")
    if args.upgrade_from:
        assets["upgradeFrom"] = sha256(args.upgrade_from)
        steps = upgrade_steps(assets)
    if previous:
        assets.update(priorCops=sha256(previous[0]), priorMushroom=sha256(previous[1]))
        verify_stack_archives(assets)

    args.artifacts.mkdir(exist_ok=False)
    proof = {"sha256": assets, "visits": []}
    if args.upgrade_from:
        proof["narwhalBoots"] = []
    if previous:
        proof["companionBoots"] = []
    emit_receipt("NARWHAL_LOOPBACK_ASSETS", assets)
    with TemporaryDirectory(prefix="narwhal-regroup-native-") as directory:
        server_dir = Path(directory)
        world = RIDE_WORLD if args.ride else CRAFT_WORLD if args.craft else WORLD
        prepare_server(args.archive, server_dir, world, transport="nethernet")
        profile = server_dir / "regroup-profile.js"
        profile.write_text(f"export const crafting = {json.dumps(args.craft)};\n"
                           f"export const riding = {json.dumps(args.ride)};\n")
        install_probe(server_dir, world, SCRIPTS / "fixtures/narwhal-bedrock-joined-regroup.js", support_scripts=(profile,))
        install_addon(args.upgrade_from or args.narwhal, server_dir, world)
        install_companion_addons(previous or companions, server_dir, world)
        settings = (server_dir / "server.properties").read_text().replace("allow-list=true", "allow-list=false")
        settings += ("online-mode=false\nserver-ip=127.0.0.1\nserver-public-ip=198.18.0.44\n"
                     "default-player-permission-level=member\nlevel-type=FLAT\n")
        client = str(args.client.resolve())
        for visit in (1, 2):
            if visit == 2 and args.upgrade_from:
                install_addon(args.narwhal, server_dir, world)
                if previous:
                    install_companion_addons(companions, server_dir, world)
            port = private["configure_loopback_port"](server_dir, settings)
            startup = [] if args.upgrade_from else None
            with private["running_server"](server_dir, startup_log=startup) as lines, ExitStack() as stack:
                if args.upgrade_from:
                    digest, version = steps[visit - 1]
                    loaded = loaded_behavior_pack(startup, loaded_pack_marker(version))
                    boot = {"sha256": digest, "packStack": loaded}
                    proof["narwhalBoots"].append(boot)
                    emit_receipt("NARWHAL_UPGRADE_BOOT", boot)
                if previous:
                    entries = companion_entries(startup, visit - 1)
                    proof["companionBoots"].append(entries)
                    emit_receipt("NARWHAL_COMPANION_BOOT", entries)
                expect_line(lines, "NARWHAL_JOINED_READY", startup_timeout=35)
                players = {}
                for role, name in PLAYERS.items():
                    log = stack.enter_context((args.artifacts / f"{visit}-{role}.log").open("w"))
                    argv = [client, "-bds-port", str(port), "-regroup-role", role]
                    if args.craft:
                        argv.append("-regroup-craft")
                    if args.ride:
                        argv.append("-regroup-ride")
                    players[role] = private["start_client"](stack, argv, log)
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
                emit_receipt("NARWHAL_JOINED_VISIT", result)
            (args.artifacts / "joined-regroup.json").write_text(json.dumps(proof, indent=2) + "\n")
    verify_visits(proof["visits"], crafting=args.craft, riding=args.ride)
    if args.upgrade_from:
        verify_upgrade_boots(proof)
    if previous:
        verify_companion_boots(proof["companionBoots"])
    print("NARWHAL_JOINED_PASS", flush=True)


if __name__ == "__main__":
    main()
