"""Check two real Survival adoptions, shared lead handling and save/rejoin inside private BDS."""

import argparse
from contextlib import ExitStack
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
    if (refused["attempted"] is not True or refused["guest"]["harnesses"] != 1
            or refused["ownerDog"]["id"] != first["adopted"]["owner"]["id"] or refused["ownerDog"]["harnessed"] is not False):
        raise RuntimeError("The guest must try and fail to equip the owner's dog with a harness")
    for index, visit in enumerate(visits):
        for role in PLAYERS:
            client = visit[role]
            if (client["member"] is not True or client["role"] != role or client["dogs"] != dog_ids
                    or client["gameVersion"] != PINNED_BDS_VERSION.rsplit(".", 1)[0]
                    or client["world"] != WORLD.name or client["route"] != "loopback NetherNet"):
                raise RuntimeError("Both joined Survival clients must observe the same two dogs")
            if index == 0 and ("duplicate-adoption" not in client["actions"]
                               or "mushroom.owner.already_adopted" not in client["feedback"]):
                raise RuntimeError("Both original members must receive the native duplicate-adoption refusal")
            if index == 1 and f"{role}-orders-own-dog-after-rejoin" not in client["actions"]:
                raise RuntimeError("Both owners must send the native sit/follow input again after rejoin")
    for role, name in PLAYERS.items():
        dog_key = role + "Dog"
        before = first["before"][role]
        adopted = first["adopted"][role]
        at_save = first["atSave"][role]
        saved_dog = first["atSave"][dog_key]
        reopened = second["entry"][role]
        reopened_dog = second["entry"][dog_key]
        if (any(row["name"] != name or row["id"] != before["id"] or row["survival"] is not True
                for row in (before, at_save, reopened, second["after"][role]))
                or any(row["owner"] != before["id"] or row["id"] != adopted["id"] or not math.isfinite(row["health"])
                       or row["health"] <= 0 for row in (adopted, saved_dog, reopened_dog, second["after"][dog_key]))
                or before["inventory"]["eggs"] != 2 or first["duplicates"][role]["eggs"] != 1
                or not first["harnesses"][role]["harnessed"] or at_save["inventory"] != reopened["inventory"]
                or at_save["inventory"]["eggs"] != 1 or at_save["inventory"]["harnesses"] != 0
                or reopened_dog["harnessed"] is not True or reopened_dog["holder"] is not None
                or reopened_dog["health"] != saved_dog["health"]
                or reopened_dog["seated"] == second["after"][dog_key]["seated"]):
            raise RuntimeError(f"The original {role}, inventory and living dog must survive restart and respond to their owner")
    if first["before"]["owner"]["id"] == first["before"]["guest"]["id"]:
        raise RuntimeError("The owner and guest must have separate identities")
    lead = first["lead"]
    lead_movement = math.dist(*(tuple(lead[point]["position"][axis] for axis in "xz") for point in ("start", "end")))
    if (any(row["holder"] != first["before"]["guest"]["id"] or row["owner"] != first["before"]["owner"]["id"]
            or row["id"] != first["adopted"]["owner"]["id"] for row in (lead["start"], lead["end"]))
            or not math.isfinite(lead_movement) or lead_movement < 3
            or not math.isfinite(lead["guestMoved"]) or lead["guestMoved"] < 5 or not 0 <= lead["ownerMoved"] <= 0.5
            or first["atSave"]["ownerDog"]["holder"] is not None
            or not {"guest-harness-refused", "guest-attaches-lead", "guest-releases-lead"} <= set(visits[0]["guest"]["actions"])):
        raise RuntimeError("The guest must guide and release the original dog without gaining its ownership")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("mushroom", type=Path)
    parser.add_argument("client", type=Path)
    parser.add_argument("artifacts", type=Path)
    parser.add_argument("--mushroom-sha256", default=PUBLIC_MUSHROOM_SHA256)
    args = parser.parse_args()

    private = runpy.run_path(str(SCRIPTS / "run-bedrock-teammate.py"))
    private["require_loopback_network"]()
    assets = {role: digest(getattr(args, role)) for role in ("archive", "mushroom", "client")}
    if assets["archive"] != PINNED_BDS_SHA256 or assets["mushroom"] != args.mushroom_sha256:
        raise RuntimeError("Use the pinned dedicated server and the nominated exact Mushroom add-on")

    args.artifacts.mkdir(exist_ok=False)
    proof = {"sha256": assets, "visits": []}
    print("MEADOW_LOOPBACK_ASSETS " + json.dumps(assets), flush=True)
    with TemporaryDirectory(prefix="mushroom-joined-ownership-") as directory:
        server_dir = Path(directory)
        prepare_server(args.archive, server_dir, WORLD, transport="nethernet")
        install_probe(server_dir, WORLD, SCRIPTS / "fixtures/mushroom-bedrock-joined-ownership.js")
        install_addon(args.mushroom, server_dir, WORLD)
        settings = (server_dir / "server.properties").read_text().replace("allow-list=true", "allow-list=false")
        settings += ("online-mode=false\nserver-ip=127.0.0.1\nserver-public-ip=198.18.0.44\n"
                     "default-player-permission-level=member\nlevel-type=FLAT\n")
        client = str(args.client.resolve())
        for index in (1, 2):
            port = private["configure_loopback_port"](server_dir, settings)
            with private["running_server"](server_dir) as lines, ExitStack() as stack:
                expect_line(lines, "MEADOW_JOINED_READY", startup_timeout=45)
                players = {}
                for role, name in PLAYERS.items():
                    log = stack.enter_context((args.artifacts / f"{index}-{role}.log").open("w"))
                    players[role] = private["start_client"](stack, [client, "-bds-port", str(port), "-pet-ownership-role", role], log)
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
    verify(proof["visits"])
    print("MEADOW_JOINED_PASS", flush=True)


if __name__ == "__main__":
    main()
