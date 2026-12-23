"""Exercise shared Yorkie walks and ownership through one live client interruption."""

import argparse
from contextlib import ExitStack
import json
import math
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory

from bedrock_smoke import (
    PINNED_BDS_SHA256, PINNED_BDS_VERSION, SmokeWorld, expect_line, install_addon, install_probe,
    loaded_behavior_pack, prepare_server,
)

SCRIPTS = Path(__file__).resolve().parent
WORLD = SmokeWorld("Headless Mushroom Reciprocal Walk", "mushroom_yorkie",
                   "52ada9d2-de71-4756-b6a5-e822c8976b14", "6df1d857-57d8-4260-a462-46df76e1fcc9")
MUSHROOM_SHA256 = "b8a98a2aa1c5fc5bc31c3a0b9b85bc9af8732f97dd0a4465e029654b11c23798"
PACK_MARKER = "(id: 39cd5d27-46ff-4535-8858-c031b7eee2f7, version: 0.1.29) @ behavior_packs/mushroom_yorkie"
PLAYERS = {"owner": ("MeadowOwner", "384ecc93-ce5b-49d8-9bce-e2347fbd6494"),
           "guest": ("MeadowGuest", "d1ffd32f-c08b-477e-8c1c-c6a53209c281")}


def digest(path):
    from hashlib import file_digest

    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def xyz(at):
    result = [at[axis] for axis in "xyz"]
    if not all(type(value) in (int, float) and math.isfinite(value) for value in result):
        raise RuntimeError("Encountered a nonfinite gameplay position")
    return result


def verify(proof):
    assets, script = proof["sha256"], proof["server"]
    if (assets["archive"] != PINNED_BDS_SHA256 or assets["mushroom"] != MUSHROOM_SHA256
            or " INFO] Pack Stack - [" not in proof["packStack"] or not proof["packStack"].endswith(PACK_MARKER)):
        raise RuntimeError("The server did not load the exact public Mushroom archive")
    ids = {role: script["adopted"][role]["owner"] for role in PLAYERS}
    dogs = {role: script["adopted"][role]["id"] for role in PLAYERS}
    if (not all((*ids.values(), *dogs.values())) or len(set(ids.values())) != 2 or len(set(dogs.values())) != 2
            or script["final"]["dogs"] != sorted(dogs.values())):
        raise RuntimeError("Expected the original two dogs belonging to distinct members")

    def actual_dog(row, role, *, owner_unavailable=False):
        expected_health = script["adopted"][role]["health"]
        owner = row.get("owner")
        if (row["id"] != dogs[role] or (owner != ids[role] and not (owner_unavailable and owner is None))
                or row["harnessed"] is not True
                or not math.isfinite(expected_health) or expected_health <= 0 or row["health"] != expected_health):
            raise RuntimeError(f"The {role}'s same healthy harnessed dog did not survive the exchange")

    for visit, role, actions in (
        ("owner", "owner", {"adopt", "owner-harness", "owner-leashes-other-dog"}),
        ("guest", "guest", {"adopt", "guest-harness", "guest-leashes-other-dog", "guest-releases-offline-owner-dog",
                            "guest-tries-sit-while-owner-away", "guest-tries-sit-after-owner-return",
                            "guest-tries-lift-after-owner-return", "guest-tries-lift-after-owner-death"}),
        ("returning-owner", "owner", {"returning-owner-sit", "returning-owner-lifts-own-dog",
                                      "owner-lifts-before-death", "respawned-owner-orders-original-dog"}),
    ):
        client = proof["clients"][visit]
        if (client["role"] != role or client["playerID"] != ids[role] or client["uuid"] != PLAYERS[role][1]
                or client["member"] is not True or client["dogs"] != sorted(dogs.values())
                or client["world"] != WORLD.name or client["route"] != "loopback NetherNet"
                or client["gameVersion"] != PINNED_BDS_VERSION.rsplit(".", 1)[0]
                or not actions <= set(client["actions"])):
            raise RuntimeError(f"Missing genuine independent {visit} native inputs or identity")
    if "mushroom.carry.up" not in proof["clients"]["returning-owner"]["feedback"]:
        raise RuntimeError("The returning owner did not receive native carry feedback")

    exchanged = script["walkExchange"]
    for walker, owner in (("owner", "guest"), ("guest", "owner")):
        before, after = exchanged["before"][walker], exchanged["after"][walker]
        for row in (before, after):
            actual_dog(row["dog"], owner)
            if (row["dog"]["holder"] != ids[walker] or row["player"]["id"] != ids[walker]
                    or row["player"]["survival"] is not True or row["player"]["inventory"]["leads"] != 0):
                raise RuntimeError("Reciprocal lead handling changed pet ownership or inventory")
        dog_move = math.dist(xyz(before["dog"]["position"]), xyz(after["dog"]["position"]))
        member_move = math.dist(xyz(before["player"]["position"]), xyz(after["player"]["position"]))
        if dog_move < 3 or member_move < 5:
            raise RuntimeError("Both real handlers and both original dogs must walk")

    absent, continued, released = (script[key] for key in ("absent", "continued", "released"))
    if ([row["id"] for row in absent["online"]] != [ids["guest"]]
            or absent["ownerDog"]["holder"] != ids["guest"] or continued["end"]["holder"] != ids["guest"]
            or math.dist(xyz(continued["origin"]), xyz(continued["end"]["position"])) < 3
            or not math.isfinite(continued["guestMoved"]) or continued["guestMoved"] < 5
            or released["dog"]["holder"] is not None or released["guest"]["inventory"]["leads"] != 1):
        raise RuntimeError("The guest did not continue, release, and recover their lead while the owner was away")
    for state in (absent, script["rejoined"], script["final"]):
        actual_dog(state["ownerDog"], "owner", owner_unavailable=state is absent)
        actual_dog(state["guestDog"], "guest")
    actual_dog(continued["end"], "owner", owner_unavailable=True)
    actual_dog(released["dog"], "owner", owner_unavailable=True)
    if script["rejoined"]["owner"]["id"] != ids["owner"] or script["rejoined"]["owner"]["survival"] is not True:
        raise RuntimeError("The original owner did not rejoin in Survival")

    recovered = script["recovered"]
    if (absent["guestDog"]["holder"] is not None or len(absent["loose"]) != 1
            or absent["loose"][0]["id"] != recovered["id"] or absent["loose"][0]["count"] != 1
            or recovered["loose"] or any(recovered[role]["inventory"]["leads"] != 1 for role in PLAYERS)):
        raise RuntimeError("Each handler must recover exactly their original lead after the interruption")
    death = script["death"]
    for row, crouched, owner_unavailable in ((script["whileAway"], False, True), (script["afterRejoin"], False, False),
                                             (script["foreignLift"], True, False), (death["refused"], True, False)):
        hit = row["attempt"]
        for state in (row["before"], row["after"]):
            actual_dog(state, "owner", owner_unavailable=owner_unavailable)
        if (hit["player"] != ids["guest"] or hit["dog"] != dogs["owner"] or hit["item"] is not None
                or hit["sneak"] is not crouched or not 0 <= hit["distance"] <= 4
                or crouched and row["before"]["seated"] is not True
                or row["before"]["seated"] is not row["after"]["seated"]
                or xyz(row["after"]["position"])[1] - xyz(row["before"]["position"])[1] > 0.4):
            raise RuntimeError("Expected a genuine foreign input and an unchanged original pet")
    actual_dog(script["ownCue"]["dog"], "owner")
    actual_dog(script["lifted"]["dog"], "owner")
    actual_dog(script["putDown"], "owner")
    ground = xyz(script["lifted"]["ground"])[1]
    if (script["ownCue"]["wasSeated"] is script["ownCue"]["dog"]["seated"]
            or script["foreignLift"]["before"]["seated"] is not True
            or xyz(script["lifted"]["dog"]["position"])[1] - ground < 0.45
            or abs(xyz(script["putDown"]["position"])[1] - ground) >= 0.1):
        raise RuntimeError("The true owner did not command, carry, and put down the original dog after rejoin")
    actual_dog(death["lifted"], "owner")
    actual_dog(death["lowered"], "owner", owner_unavailable=True)
    actual_dog(death["ownerCue"]["dog"], "owner")
    dead_at, lowered_at, respawned_at = death["died"]["tick"], death["lowered"]["tick"], death["respawned"]["tick"]
    floor = xyz(death["floor"])
    lowered = xyz(death["lowered"]["position"])
    if (death["died"]["id"] != ids["owner"] or death["died"]["cause"] != "fall"
            or death["respawned"]["player"]["id"] != ids["owner"] or not dead_at <= lowered_at <= respawned_at
            or xyz(death["lifted"]["position"])[1] - floor[1] < 0.45
            or abs(lowered[1] - floor[1]) >= 0.1 or math.dist(lowered, floor) >= 1.5
            or death["ownerCue"]["wasSeated"] is death["ownerCue"]["dog"]["seated"]
            or not all(proof["clients"]["returning-owner"][key] is True
                       for key in ("deathReported", "respawnRequested", "respawnReady"))
            or any(script["final"][role]["inventory"]["leads"] != 1 for role in PLAYERS)):
        raise RuntimeError("Native death and respawn did not preserve the original dog and owner controls")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("archive", "mushroom", "client", "artifacts"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    private = runpy.run_path(str(SCRIPTS / "run-bedrock-teammate.py"))
    private["require_loopback_network"]()
    assets = {name: digest(getattr(args, name)) for name in ("archive", "mushroom", "client")}
    if assets["archive"] != PINNED_BDS_SHA256 or assets["mushroom"] != MUSHROOM_SHA256:
        raise RuntimeError("Use the exact public Mushroom archive and pinned BDS")
    args.artifacts.mkdir(exist_ok=False)
    print("MEADOW_WALK_ASSETS " + json.dumps(assets), flush=True)
    with TemporaryDirectory(prefix="mushroom-reciprocal-walk-") as temp:
        directory = Path(temp)
        prepare_server(args.archive, directory, WORLD, transport="nethernet")
        profile = directory / "meadow-profile.js"
        profile.write_text("export const daycare = false, frozenDaycareClock = false, walkInterruption = true;\n")
        install_probe(directory, WORLD, SCRIPTS / "fixtures/mushroom-bedrock-reciprocal-walk.js", support_scripts=(
            profile, SCRIPTS / "fixtures/mushroom-bedrock-joined-ownership.js"))
        install_addon(args.mushroom, directory, WORLD)
        settings = (directory / "server.properties").read_text().replace("allow-list=true", "allow-list=false")
        settings += ("online-mode=false\nserver-ip=127.0.0.1\nserver-public-ip=198.18.0.44\n"
                     "default-player-permission-level=member\nlevel-type=FLAT\nlevel-seed=15029\n")
        port = private["configure_loopback_port"](directory, settings)
        startup = []
        with private["running_server"](directory, startup_log=startup) as lines, ExitStack() as stack:
            boot = loaded_behavior_pack(startup, PACK_MARKER)
            print("MEADOW_WALK_BOOT " + boot, flush=True)
            expect_line(lines, "MEADOW_WALK_READY", startup_timeout=45)

            def launch(role, label=None):
                log = stack.enter_context((args.artifacts / f"{label or role}.log").open("w"))
                client = private["start_client"](stack, [str(args.client.resolve()), "-bds-port", str(port),
                                                       "-pet-ownership-role", role], log)
                expect_line(lines, "MEADOW_WALK_PLAYER " + PLAYERS[role][0], startup_timeout=60)
                return client

            clients = {role: launch(role) for role in PLAYERS}
            expect_line(lines, "MEADOW_WALK_REJOIN_READY", startup_timeout=65)
            clients["returning-owner"] = launch("owner", "returning-owner")
            marker = "MEADOW_WALK_SCENARIO "
            proof = {"sha256": assets, "packStack": boot,
                     "server": json.loads(expect_line(lines, marker, startup_timeout=50).partition(marker)[2]), "clients": {}}
            for role, client in clients.items():
                output, _ = client.communicate(timeout=20)
                if client.returncode:
                    raise RuntimeError(f"Meadow {role} exited with code {client.returncode}")
                proof["clients"][role] = json.loads(output)
            print("MEADOW_WALK_RECEIPT " + json.dumps(proof), flush=True)
        (args.artifacts / "reciprocal-walk.json").write_text(json.dumps(proof, indent=2) + "\n")
    verify(proof)
    print("MEADOW_WALK_PASS", flush=True)


if __name__ == "__main__":
    main()
