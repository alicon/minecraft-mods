"""Exercise the exact public NARwhal test pack with three private Bedrock clients."""

import argparse
from contextlib import ExitStack
import json
import math
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory

from bedrock_smoke import (
    PINNED_BDS_SHA256, PINNED_BDS_VERSION, SmokeWorld, expect_line, install_addon, install_companion_addons,
    install_probe, loaded_behavior_pack, prepare_server,
)

SCRIPTS = Path(__file__).resolve().parent
WORLD = SmokeWorld("Headless NARwhal Cycle", "narwhal_together",
                   "fac0460c-6bbc-430a-b6e2-bcbfefda65bf", "7c6dcf44-a52a-45b2-a97e-3299f0d4e3d8")
PACK_MARKER = "(id: 346db46b-3734-44f5-83e2-11d0d98f339c, version: 0.1.1) @ behavior_packs/narwhal_together"
EXPECTED = {
    "archive": PINNED_BDS_SHA256,
    "narwhal": "7815589ac603eb5c1767b993b825e8aa652878e3954a937f42f507bc8a81bec5",
    "cops": "5e72e97782909ab0b93947d18a86ff34d2ac5ad25642bf4243d49e66437ff2fe",
    "mushroom": "b8a98a2aa1c5fc5bc31c3a0b9b85bc9af8732f97dd0a4465e029654b11c23798",
}
UUIDS = {
    "NarwhalGuest": "0dd4a253-0aee-4549-9b0c-84e450f9849e",
    "NarwhalHost": "9a8cff66-c805-4b8c-bf80-976ecc3c6901",
    "NarwhalPeer": "287608f6-4ec7-475e-b3a0-e5698257d831",
}


def digest(path):
    from hashlib import file_digest

    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def xyz(row):
    values = [row["position"][axis] for axis in "xyz"]
    if not all(type(value) in (int, float) and math.isfinite(value) for value in values):
        raise RuntimeError("Expected a finite server position")
    return values


def feedback(client):
    return [(part["key"], part.get("name")) for part in client["feedback"]]


def transfers(row, player, target, dimensions):
    start, end, destination = (row[k] for k in ("start", "end", "target"))
    before, after, to = xyz(start), xyz(end), xyz(destination)
    if (start["id"] != player or end["id"] != player or destination["id"] != target
            or start["charms"] != 1 or end["charms"] != 1
            or (start["dimension"], end["dimension"]) != dimensions or end["dimension"] != destination["dimension"]
            or not 0.85 <= math.dist(after, to) <= 5
            or dimensions[0] == dimensions[1] and math.dist(before, after) <= 5
            or not 0 < row["endTick"] - row["tick"] < 120):
        raise RuntimeError(f"Invalid dimension or native landing for {row['stage']}")


def verify(proof):
    if (any(proof["sha256"].get(role) != expected for role, expected in EXPECTED.items())
            or " INFO] Pack Stack - [" not in proof["packStack"] or not proof["packStack"].endswith(PACK_MARKER)):
        raise RuntimeError("Expected the exact public artifacts and pinned BDS")
    server, clients = proof["server"], proof["clients"]
    names = ["NarwhalGuest", "NarwhalHost", "NarwhalPeer"]
    clients_in_order = [clients[k] for k in ("guest", "host", "peer", "returning-peer")]
    rows = server["members"]
    if [row["name"] for row in rows] != names or len({row["id"] for row in rows}) != 3:
        raise RuntimeError("Expected three distinct authoritative members")
    ids = {row["name"]: row["id"] for row in rows}
    for name, role, client in zip([*names, names[-1]], ("guest", "host", "peer", "peer"), clients_in_order):
        if (client["role"] != role or client["name"] != name or client["playerID"] != ids[name] or client["uuid"] != UUIDS[name]
                or client["world"] != WORLD.name or client["member"] is not True
                or client["actions"] and client["retainedCharm"] is not True
                or client["route"] != "loopback NetherNet" or client["gameVersion"] != PINNED_BDS_VERSION.rsplit(".", 1)[0]):
            raise RuntimeError("A client receipt does not match the authoritative member or build")
    if any(row["survival"] is not True or row["charms"] != 1 for row in rows):
        raise RuntimeError("A member left Survival or lost or duplicated their charm")
    guest, host, peer, returned = clients_in_order
    for client in clients_in_order:
        for row in client["players"]:
            if row["id"] != ids[row["name"]] or row["uuid"] != UUIDS[row["name"]]:
                raise RuntimeError("A client observed a different target identity")
    for name in names[1:]:
        roster = [row["added"] for row in guest["players"] if row["name"] == name]
        expected = [True] if name == names[1] else [True, False, True]
        if roster != expected:
            raise RuntimeError("Guest player list did not witness target joins and peer rejoin")
    if (guest["actions"] != ["solo", "host", "cooldown", "peer", "after-leave", "rejoined-peer"]
            or host["actions"] != ["concurrent-host"] or peer["actions"] or returned["actions"] != ["concurrent-peer"]
            or [client["startDimension"] for client in clients_in_order] != [0, 0, 0, 1]
            or guest["dimensions"] != [1, 0, 1] or host["dimensions"] or peer["dimensions"] != [1]
            or returned["dimensions"] != [0, 1]):
        raise RuntimeError("Protocol inputs or dimension acknowledgements were incomplete")
    guest_messages = feedback(guest)
    expected = [("no_players", None), ("teleported", names[1]), ("teleport_cooldown", None),
                ("teleported", names[2]), ("teleported", names[1])]
    if (guest_messages[:5] != expected or set(guest_messages[5:7]) != {("arrived", names[1]), ("arrived", names[2])}
            or guest_messages[7:] != [("teleported", names[2])]
            or feedback(host) != [("arrived", names[0]), ("arrived", names[0]), ("teleported", names[0])]
            or feedback(peer) != [("arrived", names[0])]
            or feedback(returned) != [("teleported", names[0]), ("arrived", names[0])]):
        raise RuntimeError(f"Addressed feedback disagreed with actual clients: {[feedback(c) for c in clients_in_order]}")
    overworld, nether = "minecraft:overworld", "minecraft:nether"
    solo, cooldown = server["solo"], server["cooldown"]
    if (solo["members"] != [names[0]] or math.dist(xyz(solo["start"]), xyz(solo["end"])) >= 0.5
            or cooldown["start"]["dimension"] != cooldown["end"]["dimension"]
            or math.dist(xyz(cooldown["start"]), xyz(cooldown["end"])) >= 0.5
            or not 0 <= cooldown["tick"] - server["first"]["endTick"] < 4
            or not 0 < cooldown["endTick"] - server["first"]["tick"] < 40):
        raise RuntimeError("Solo or cooldown use moved the guest or missed the cooldown window")
    if (set(server["withoutPeer"]["members"]) != set(names[:2]) or server["rejoined"]["id"] != ids[names[2]]
            or server["outbound"]["target"]["charms"] != 1 or server["rejoined"]["charms"] != 1
            or server["rejoined"]["dimension"] != nether):
        raise RuntimeError("The absent or rejoining target did not match the original peer")
    transfers(server["first"], ids[names[0]], ids[names[1]], (overworld, overworld))
    transfers(server["outbound"], ids[names[0]], ids[names[2]], (overworld, nether))
    transfers(server["withoutPeer"]["transfer"], ids[names[0]], ids[names[1]], (nether, overworld))
    transfers(server["afterRejoin"], ids[names[0]], ids[names[2]], (overworld, nether))
    concurrent = server["concurrent"]
    if (concurrent["target"]["id"] != ids[names[0]] or not 0 < concurrent["endTick"] - concurrent["tick"] < 80
            or [row["id"] for row in concurrent["end"]] != [ids[names[1]], ids[names[2]]]
            or any(row["dimension"] != overworld or not 0.85 <= math.dist(xyz(row), xyz(concurrent["target"])) <= 5
                   for row in concurrent["end"])
            or math.dist(*(xyz(row) for row in concurrent["end"])) < 0.8):
        raise RuntimeError("The concurrent uses did not land separately beside the original guest")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("archive", "narwhal", "cops", "mushroom", "client", "artifacts"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    private = runpy.run_path(str(SCRIPTS / "run-bedrock-teammate.py"))
    private["require_loopback_network"]()
    assets = {name: digest(getattr(args, name)) for name in (*EXPECTED, "client")}
    if any(assets[name] != expected for name, expected in EXPECTED.items()):
        raise RuntimeError("Use the pinned BDS and exact project pack archives")
    args.artifacts.mkdir(exist_ok=False)
    print("NARWHAL_CYCLE_ASSETS " + json.dumps(assets), flush=True)
    with TemporaryDirectory(prefix="narwhal-regroup-cycle-") as directory:
        server_dir = Path(directory)
        prepare_server(args.archive, server_dir, WORLD, transport="nethernet")
        install_probe(server_dir, WORLD, SCRIPTS / "fixtures/narwhal-bedrock-regroup-cycle.js")
        install_addon(args.narwhal, server_dir, WORLD)
        install_companion_addons((args.cops, args.mushroom), server_dir, WORLD)
        settings = (server_dir / "server.properties").read_text().replace("allow-list=true", "allow-list=false")
        settings += ("online-mode=false\nserver-ip=127.0.0.1\nserver-public-ip=198.18.0.44\n"
                     "default-player-permission-level=member\nlevel-type=FLAT\n")
        port = private["configure_loopback_port"](server_dir, settings)
        startup = []
        with private["running_server"](server_dir, startup_log=startup) as lines, ExitStack() as stack:
            pack_stack = loaded_behavior_pack(startup, PACK_MARKER)
            print("NARWHAL_CYCLE_BOOT " + pack_stack, flush=True)
            expect_line(lines, "NARWHAL_CYCLE_READY", startup_timeout=35)

            def launch(role, label=None):
                log = stack.enter_context((args.artifacts / f"{label or role}.log").open("w"))
                client = private["start_client"](stack, [str(args.client.resolve()), "-bds-port", str(port),
                                                       "-regroup-role", role, "-regroup-cycle"], log)
                expect_line(lines, "NARWHAL_CYCLE_PLAYER Narwhal" + role.title(), startup_timeout=60)
                return client

            clients = {"guest": launch("guest")}
            expect_line(lines, "NARWHAL_CYCLE_JOIN_TARGETS", startup_timeout=30)
            clients["host"], clients["peer"] = launch("host"), launch("peer")
            expect_line(lines, "NARWHAL_CYCLE_REJOIN_PEER", startup_timeout=60)
            clients["returning-peer"] = launch("peer", "returning-peer")
            marker = "NARWHAL_CYCLE_SCENARIO "
            proof = {"sha256": assets, "packStack": pack_stack,
                     "server": json.loads(expect_line(lines, marker, startup_timeout=60).partition(marker)[2]),
                     "clients": {}}
            for role, client in clients.items():
                result, _ = client.communicate(timeout=20)
                if client.returncode:
                    raise RuntimeError(f"Regroup {role} exited with code {client.returncode}")
                proof["clients"][role] = json.loads(result)
            print("NARWHAL_CYCLE_RECEIPT " + json.dumps(proof), flush=True)
        (args.artifacts / "regroup-cycle.json").write_text(json.dumps(proof, indent=2) + "\n")
    verify(proof)
    print("NARWHAL_CYCLE_PASS", flush=True)


if __name__ == "__main__":
    main()
