"""Check two real Survival adoptions, shared lead handling and save/rejoin inside private BDS."""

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
    PINNED_BDS_SHA256, PINNED_BDS_VERSION, SmokeWorld, expect_line, install_addon, install_probe, prepare_server,
)

SCRIPTS = Path(__file__).resolve().parent
WORLD = SmokeWorld("Headless Mushroom Meadow", "mushroom_yorkie",
                   "4471186b-3ffc-4813-a970-1d78d687b3b1", "780de24e-8afc-4a8c-b459-e4129c288981")
DAYCARE_WORLD = replace(WORLD, name="Headless Mushroom Daycare")
PRIOR_MUSHROOM_SHA256 = "408d7f38461abfc5ed41ec7d7897536972e2637a869a8c6fe7c4bfa48f022852"
PUBLIC_MUSHROOM_SHA256 = "b8a98a2aa1c5fc5bc31c3a0b9b85bc9af8732f97dd0a4465e029654b11c23798"
PLAYERS = {"owner": "MeadowOwner", "guest": "MeadowGuest"}


def digest(path):
    from hashlib import file_digest

    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def verify(visits):
    if not isinstance(visits, list) or len(visits) != 2:
        raise RuntimeError("The ownership receipt requires exactly two visits")
    first, second = (visit["server"] for visit in visits)
    if (first["visit"], second["visit"]) != (1, 2) or first["before"]["dogs"] != 0:
        raise RuntimeError("The meadow must start without dogs and reopen the same world")
    dog_ids = sorted(first["adopted"][role]["id"] for role in PLAYERS)
    if not all(dog_ids) or dog_ids[0] == dog_ids[1] or first["duplicates"]["pets"] != dog_ids:
        raise RuntimeError("The two players must adopt distinct dogs without creating a duplicate")
    refused = first["refused"]
    if (refused["attempted"] is not True or refused["guest"] != first["duplicates"]["guest"]
            or refused["ownerDog"]["id"] != first["adopted"]["owner"]["id"]
            or refused["ownerDog"]["owner"] != first["before"]["owner"]["id"] or refused["ownerDog"]["harnessed"] is not False):
        raise RuntimeError("The guest must try and fail to equip the owner's dog with a harness")
    for index, visit in enumerate(visits):
        for role in PLAYERS:
            client = visit[role]
            if (client["member"] is not True or client["role"] != role or client["dogs"] != dog_ids
                    or client["gameVersion"] != PINNED_BDS_VERSION.rsplit(".", 1)[0]
                    or client["world"] != WORLD.name or client["route"] != "loopback NetherNet"):
                raise RuntimeError("Both joined Survival clients must observe the same two dogs")
            equip_action = "owner-equips-harness" if role == "owner" else "guest-equips-own-harness"
            if index == 0 and (not {"adopt", "duplicate-adoption", equip_action} <= set(client["actions"])
                               or "mushroom.owner.already_adopted" not in client["feedback"]):
                raise RuntimeError("Both members must adopt, receive the duplicate refusal and equip their dog")
            if index == 1 and f"{role}-orders-own-dog-after-rejoin" not in client["actions"]:
                raise RuntimeError("Both owners must send the native sit/follow input again after rejoin")
    for role, name in PLAYERS.items():
        dog_key = role + "Dog"
        before = first["before"][role]
        adopted = first["adopted"][role]
        equipped = first["harnesses"][role]
        at_save = first["atSave"][role]
        saved_dog = first["atSave"][dog_key]
        reopened = second["entry"][role]
        reopened_dog = second["entry"][dog_key]
        saved_position, return_position = ([row["position"][axis] for axis in "xyz"] for row in (at_save, reopened))
        after_dog = second["after"][dog_key]
        leads = 2 if role == "guest" else 0
        if (before["inventory"] != dict(eggs=2, harnesses=1, guides=0, leads=leads)
                or adopted["harnessed"] is not False
                or first["duplicates"][role] != dict(eggs=1, harnesses=1, guides=1, leads=leads)):
            raise RuntimeError(f"The {role} must keep the spare egg, guide and original equipment after adoption")
        if (not before["id"] or any(row["name"] != name or row["id"] != before["id"] or row["survival"] is not True
                for row in (before, at_save, reopened, second["after"][role]))
                or not 0 <= math.dist(saved_position, return_position) < 0.8
                or any(row["owner"] != before["id"] or row["id"] != adopted["id"] or not math.isfinite(row["health"])
                       or row["health"] <= 0 for row in (adopted, equipped, saved_dog, reopened_dog, after_dog))
                or equipped["harnessed"] is not True or at_save["inventory"] != reopened["inventory"]
                or at_save["inventory"]["eggs"] != 1 or at_save["inventory"]["harnesses"] != 0
                or at_save["inventory"]["guides"] != 1
                or any(row["harnessed"] is not True or row["holder"] is not None
                       for row in (saved_dog, reopened_dog, after_dog))
                or reopened_dog["health"] != saved_dog["health"]
                or saved_dog["seated"] is not reopened_dog["seated"]
                or any(type(row["seated"]) is not bool for row in (reopened_dog, after_dog))
                or reopened_dog["seated"] is after_dog["seated"]):
            raise RuntimeError(f"The original {role}, inventory and living dog must survive restart and respond to their owner")
    if first["before"]["owner"]["id"] == first["before"]["guest"]["id"]:
        raise RuntimeError("The owner and guest must have separate identities")
    lead = first["lead"]
    lead_movement = math.dist(*(tuple(lead[point]["position"][axis] for axis in "xz") for point in ("start", "end")))
    if (any(row["holder"] != first["before"]["guest"]["id"] or row["owner"] != first["before"]["owner"]["id"]
            or row["id"] != first["adopted"]["owner"]["id"] for row in (lead["start"], lead["end"]))
            or not math.isfinite(lead_movement) or lead_movement < 3
            or not math.isfinite(lead["guestMoved"]) or lead["guestMoved"] < 5 or not 0 <= lead["ownerMoved"] <= 0.5
            or not {"guest-harness-refused", "guest-attaches-lead", "guest-releases-lead"} <= set(visits[0]["guest"]["actions"])):
        raise RuntimeError("The guest must guide and release the original dog without gaining its ownership")
    if not (
        first["before"]["guest"]["inventory"]["leads"] == lead.get("recovered")
        == first["atSave"]["guest"]["inventory"]["leads"] == second["entry"]["guest"]["inventory"]["leads"]
    ):
        raise RuntimeError("The guest must pick up their released lead before saving and retain it after rejoin")


def verify_daycare(visits, *, daylight=True):
    if not isinstance(visits, list) or len(visits) != 2:
        raise RuntimeError("Daycare requires two native visits separated by a server restart")
    initial = visits[0]["server"]["before"]
    dog_ids = sorted(initial[role]["dog"]["id"] for role in PLAYERS)
    if not all(dog_ids) or len(set(dog_ids)) != 2 or len({initial[role]["player"]["id"] for role in PLAYERS}) != 2:
        raise RuntimeError("Daycare requires two distinct owners and their original dogs")
    for index, visit in enumerate(visits, 1):
        server = visit["server"]
        clock = server["clock"]
        simulation_ticks = clock["latest"]["tick"] - clock["started"]["tick"]
        absolute_ticks = clock["latest"]["absolute"] - clock["started"]["absolute"]
        if (clock["daylight"] is not daylight or simulation_ticks < 12
                or absolute_ticks != (simulation_ticks if daylight else 0)):
            raise RuntimeError("Each daycare visit must confirm the requested daylight setting during fetch")
        overlap = server["overlap"]
        throws = overlap["throws"]
        if (server["visit"] != index or not all(throws[role]["id"] for role in PLAYERS)
                or len({throws[role]["id"] for role in PLAYERS}) != 2
                or any(not 0 <= overlap[key] <= 12 for key in ("ownerToGuestBall", "guestToOwnerBall"))):
            raise RuntimeError("Both balls must be present together within reach of the other owner's dog")
        for role, player_name in PLAYERS.items():
            name = f"Meadow {role.title()} Ball"
            player_id = initial[role]["player"]["id"]
            dog_id = initial[role]["dog"]["id"]
            health = initial[role]["dog"]["health"]
            client = visit[role]
            if (not player_id or not math.isfinite(health) or health <= 0
                    or client["member"] is not True or client["role"] != role or client["dogs"] != dog_ids
                    or client["gameVersion"] != PINNED_BDS_VERSION.rsplit(".", 1)[0]
                    or client["world"] != DAYCARE_WORLD.name or client["route"] != "loopback NetherNet"
                    or "daycare-throw" not in client["actions"]
                    or not {"mushroom.fetch.found", "mushroom.fetch.returned"} <= set(client["feedback"])):
                raise RuntimeError("Both independent owners must use a real ball and receive native fetch feedback")
            for stage in ("before", "after"):
                witness = server[stage][role]
                player, dog, balls = witness["player"], witness["dog"], witness["balls"]
                if (player["name"] != player_name or player["id"] != player_id or player["survival"] is not True
                        or dog["id"] != dog_id or dog["owner"] != player_id or dog["health"] != health
                        or len(balls) != 1 or balls[0]["name"] != name or balls[0]["amount"] != 1):
                    raise RuntimeError("Each member must retain their original healthy dog and own single ball")
            carried = server["carried"][role]
            if (throws[role]["name"] != name
                    or throws[role]["credited"] not in (None, player_id)
                    or carried["dog"] != dog_id or carried["ball"] != name or carried["tick"] < overlap["tick"]):
                raise RuntimeError("Only the correct dog may fetch each owner's own thrown ball")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("mushroom", type=Path)
    parser.add_argument("client", type=Path)
    parser.add_argument("artifacts", type=Path)
    parser.add_argument("--mushroom-sha256", default=PUBLIC_MUSHROOM_SHA256)
    parser.add_argument("--upgrade-from", type=Path, help="start the disposable save on this prior Mushroom archive")
    parser.add_argument("--prior-sha256", default=PRIOR_MUSHROOM_SHA256)
    parser.add_argument("--daycare", action="store_true", help="play two-owner fetch on the validated Mushroom package")
    parser.add_argument("--daycare-frozen-clock", action="store_true", help="compare fetch with the daylight cycle disabled")
    args = parser.parse_args()
    if args.daycare and args.upgrade_from:
        parser.error("Daycare requires a fresh disposable world")
    if args.daycare_frozen_clock and not args.daycare:
        parser.error("The frozen-clock comparison requires the daycare fixture")

    private = runpy.run_path(str(SCRIPTS / "run-bedrock-teammate.py"))
    private["require_loopback_network"]()
    assets = {role: digest(getattr(args, role)) for role in ("archive", "mushroom", "client")}
    if assets["archive"] != PINNED_BDS_SHA256 or assets["mushroom"] != args.mushroom_sha256:
        raise RuntimeError("Use the pinned dedicated server and the nominated exact Mushroom add-on")

    if args.upgrade_from:
        assets["upgradeFrom"] = digest(args.upgrade_from)
        if assets["upgradeFrom"] != args.prior_sha256:
            raise RuntimeError("The prior Mushroom archive does not match its nominated SHA-256")

    args.artifacts.mkdir(exist_ok=False)
    proof = {"sha256": assets, "visits": []}
    print("MEADOW_LOOPBACK_ASSETS " + json.dumps(assets), flush=True)
    with TemporaryDirectory(prefix="mushroom-joined-ownership-") as directory:
        server_dir = Path(directory)
        world = DAYCARE_WORLD if args.daycare else WORLD
        prepare_server(args.archive, server_dir, world, transport="nethernet")
        profile = server_dir / "meadow-profile.js"
        profile.write_text(f"export const daycare = {json.dumps(args.daycare)};\n"
                           f"export const frozenDaycareClock = {json.dumps(args.daycare_frozen_clock)};\n")
        install_probe(server_dir, world, SCRIPTS / "fixtures/mushroom-bedrock-joined-ownership.js", support_scripts=(profile,))
        install_addon(args.upgrade_from or args.mushroom, server_dir, world)
        settings = (server_dir / "server.properties").read_text().replace("allow-list=true", "allow-list=false")
        settings += ("online-mode=false\nserver-ip=127.0.0.1\nserver-public-ip=198.18.0.44\n"
                     "default-player-permission-level=member\nlevel-type=FLAT\n")
        if args.daycare:
            settings += "level-seed=15029\n"
        client = str(args.client.resolve())
        for index in (1, 2):
            if index == 2 and args.upgrade_from:
                install_addon(args.mushroom, server_dir, world)
            pack_sha = assets.get("upgradeFrom", assets["mushroom"]) if index == 1 else assets["mushroom"]
            print(f"MEADOW_BOOT_ASSET {index} {pack_sha}", flush=True)
            port = private["configure_loopback_port"](server_dir, settings)
            with private["running_server"](server_dir) as lines, ExitStack() as stack:
                expect_line(lines, "MEADOW_JOINED_READY", startup_timeout=45)
                players = {}
                for role, name in PLAYERS.items():
                    log = stack.enter_context((args.artifacts / f"{index}-{role}.log").open("w"))
                    argv = [client, "-bds-port", str(port), "-pet-ownership-role", role]
                    if args.daycare:
                        argv.append("-pet-daycare")
                    players[role] = private["start_client"](stack, argv, log)
                    expect_line(lines, f"MEADOW_JOINED_PLAYER {name}", startup_timeout=65)
                marker = "MEADOW_JOINED_VISIT "
                line = expect_line(lines, marker, startup_timeout=100)
                result = {"server": json.loads(line.split(marker, 1)[1])}
                for role, process in players.items():
                    output, _ = process.communicate(timeout=20)
                    if process.returncode:
                        error = (args.artifacts / f"{index}-{role}.log").read_text().strip()
                        raise RuntimeError(f"Meadow {role} exited with code {process.returncode}: {error}")
                    result[role] = json.loads(output)
                proof["visits"].append(result)
                sys.stdout.write("MEADOW_JOINED_CLIENT_VISIT " + json.dumps(result) + "\n")
                sys.stdout.flush()
            (args.artifacts / "joined-ownership.json").write_text(json.dumps(proof, indent=2) + "\n")
    if args.daycare:
        verify_daycare(proof["visits"], daylight=not args.daycare_frozen_clock)
    else:
        verify(proof["visits"])
    print("MEADOW_JOINED_PASS", flush=True)


if __name__ == "__main__":
    main()
