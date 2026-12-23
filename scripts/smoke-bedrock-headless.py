"""Run headless Bedrock client smoke tests on a fresh NetherNet BDS world on Linux."""
import argparse
from contextlib import ExitStack, contextmanager
import json
import math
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
def running_server(server_dir, *, startup_log=None):
    prefix = shlex.split(os.environ.get("MUSHROOM_BEDROCK_SERVER_PREFIX", ""))
    with subprocess.Popen([*prefix, str(server_dir / "bedrock_server")], cwd=server_dir,
                          env={**os.environ, "LD_LIBRARY_PATH": str(server_dir)}, text=True,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as server:
        lines = queue.Queue()
        reader = threading.Thread(target=collect_output, args=(server.stdout, lines), daemon=True)
        reader.start()
        try:
            expect_line(lines, "Server started.", startup_timeout=90, observed=startup_log)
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


def verify_pair(server_dir, settings, artifacts):
    visits = []
    for visit in range(2):
        port = configure_loopback_port(server_dir, settings)
        client = [os.environ["BEDROCK_VISIT_BIN"], "-bds-port", str(port), "-walk-forward"]
        with running_server(server_dir) as lines:
            expect_line(lines, "PAIR_READY", startup_timeout=45)
            with subprocess.Popen([*client, "-hold-open", "16s"], stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True) as owner:
                try:
                    first = json.loads(expect_line(lines, "PAIR_OWNER ", startup_timeout=35).split("PAIR_OWNER ", 1)[1])
                    guest = subprocess.run([*client, "-guest", "-hold-open", "3s"], text=True,
                                           capture_output=True, timeout=35, check=True)
                    second = json.loads(expect_line(lines, "PAIR_GUEST ", startup_timeout=10).split("PAIR_GUEST ", 1)[1])
                    output, error = owner.communicate(timeout=40)
                    if owner.returncode:
                        raise RuntimeError("Bedrock owner exited: " + error[:250])
                finally:
                    if owner.poll() is None:
                        owner.kill()
                        owner.wait()
            observation = dict(owner=json.loads(output), guest=json.loads(guest.stdout),
                               owner_walk=first, guest_walk=second)
            visits.append(observation)
            (artifacts / "paired-rejoin.json").write_text(json.dumps(visits, indent=2) + "\n")
            if (first["owner"] == second["guest"] or second["players"] != 2
                    or any(first[key] != second[key] for key in ("owner", "dog"))
                    or any(walk["end"]["z"] - walk["start"]["z"] < 2 or walk["health"] <= 0
                           or walk["rejoined"] != bool(visit) for walk in (first, second))):
                raise RuntimeError("Missing distinct walks with the original dog")
    if any(visits[0]["guest_walk"][k] != visits[1]["guest_walk"][k] for k in ("owner", "dog", "guest")):
        raise RuntimeError("Changed shared identity after dedicated server restart")
    return visits


def verify_carry(server_dir, settings, artifacts):
    visits = []
    for visit in (1, 2):
        port = configure_loopback_port(server_dir, settings)
        command = [os.environ["BEDROCK_VISIT_BIN"], "-bds-port", str(port), "-carry-visit", str(visit)]
        with running_server(server_dir) as lines:
            expect_line(lines, "CARRY_READY", startup_timeout=45)
            with subprocess.Popen(command, stdout=subprocess.PIPE, text=True) as owner, \
                    subprocess.Popen([*command, "-guest"], stdout=subprocess.PIPE, text=True) as guest:
                try:
                    line = expect_line(lines, "CARRY_VISIT ", startup_timeout=45)
                    server = json.loads(line.split("CARRY_VISIT ", 1)[1])
                    clients = []
                    for player in (owner, guest):
                        output, _ = player.communicate(timeout=20)
                        if player.returncode:
                            raise RuntimeError(f"Carry client exited with code {player.returncode}")
                        client = json.loads(output)
                        if client["dog"] != server["dog"]:
                            raise RuntimeError("Clients did not see the same carried dog as the server")
                        clients.append(client)
                finally:
                    for player in (owner, guest):
                        if player.poll() is None:
                            player.kill()
            visits.append(dict(server=server, owner=clients[0], guest=clients[1]))
            (artifacts / "carry-rejoin.json").write_text(json.dumps(visits, indent=2) + "\n")
    before, after = [visit["server"] for visit in visits]
    if (any(before[key] != after[key] for key in ("dog", "owner", "guest", "health"))
            or any(row.get("guestTried") is not True for row in (before, after))
            or before["walked"] < 2 or not after["followed"]):
        raise RuntimeError("Carry, restart or release did not preserve the original family")
    return visits


def teammate_movement(samples):
    def window(start, end):
        points = [sample for sample in samples if start <= sample["tick"] <= end]
        if len(points) < 3:
            raise RuntimeError(f"Missing server samples for teammate ticks {start}–{end}")
        return points

    def distance(first, second):
        start, end = ([point[axis] for axis in "xyz"] for point in (first, second))
        if not all(math.isfinite(value) for value in (*start, *end)):
            raise RuntimeError("Teammate movement samples must have finite positions")
        return math.dist(start, end)

    def spread(points):
        return max(distance(points[0]["helper"], row["helper"]) for row in points)

    moving = window(33, 60)
    displacement = {role: distance(moving[0][role], moving[-1][role]) for role in ("owner", "helper")}
    simultaneous = sum(all(distance(before[role], after[role]) >= 0.15 for role in ("owner", "helper"))
                       for before, after in zip(moving, moving[1:]))
    separation = [distance(row["owner"], row["helper"]) for row in moving]
    walkedBeforeTimeout = spread(window(95, 150))
    resumed = spread(window(184, 207))
    owner_exit = next((row["tick"] for row in samples if row["owner"] is None), None)
    if owner_exit is None or any(row["owner"] is not None for row in samples if row["tick"] >= owner_exit):
        raise RuntimeError("The original owner did not exit while the helper stayed connected")
    idle = {
        "unauthorized": spread(window(3, 27)),
        "stopped": spread(window(72, 86)),
        "expired": spread(window(165, 180)),
        "ownerDeparted": spread(window(owner_exit + 3, 243)),
    }
    if min(displacement.values()) < 2 or simultaneous < 3 or min(separation) >= 4 or min(walkedBeforeTimeout, resumed) < 1:
        raise RuntimeError(f"Expected the owner and helper to move together: {displacement}, {simultaneous=}, "
                           f"{walkedBeforeTimeout=}, {resumed=}")
    if max(idle.values()) > 0.35:
        raise RuntimeError(f"Helper moved without permission: {idle}")
    return {"walked": displacement, "sameTickWindows": simultaneous, "closestGap": min(separation),
            "walkedBeforeTimeout": walkedBeforeTimeout, "resumedBeforeOwnerLeft": resumed,
            "ownerExitTick": owner_exit, "idleDisplacement": idle}


def verify_gather_receipt(report):
    server, clients = report["server"], report["clients"]
    helper_messages = [line["message"] for line in clients["owner"]["transcript"] if line["sender"] == "PicklesBot"]
    if helper_messages != ["I'll gather one oak log.", "I'll stop gathering.", "I'll gather one oak log.",
                           "I collected one oak log."]:
        raise RuntimeError(f"Owner did not receive the expected gathering chat: {helper_messages}")
    requests = [(line["sender"], line["message"]) for line in clients["helper"]["transcript"]
                if line["sender"] in ("PoppyGuest", "CloverVisitor")]
    if requests != [("CloverVisitor", "Pickles, gather a log"), ("PoppyGuest", "Pickles, gather a log"),
                    ("PoppyGuest", "Pickles, stop"), ("PoppyGuest", "Pickles, gather a log"),
                    ("CloverVisitor", "Pickles, stop")]:
        raise RuntimeError(f"Helper did not receive the actual owner and bystander requests: {requests}")
    breaks = server["breaks"]
    if (len(breaks) != 1 or breaks[0]["at"] != server["target"] or breaks[0]["player"] != server["identities"]["helper"]
            or breaks[0]["type"] != "minecraft:oak_log" or breaks[0]["tick"] < 145
            or server["protectedType"] != "minecraft:oak_log" or server["targetMarker"] != "Mushroom QA gather target"):
        raise RuntimeError(f"Expected one native Survival break, on the tagged log after resume: {breaks}")
    final = server["samples"][-1]
    helper = clients["helper"]
    if (final["target"] != "minecraft:air" or final["logs"] != 1
            or not helper["gatherSight"]["ownPickup"]
            or helper["gatherInputs"]["start"] != 2 or helper["gatherInputs"]["abort"] != 1
            or server["ownerLogs"] != 0 or server["bystanderLogs"] != 0 or max(row["logs"] for row in server["samples"]) != 1
            or any(row["logs"] != 0 or row["target"] != "minecraft:oak_log"
                   for row in server["samples"] if row["tick"] < 95)):
        raise RuntimeError("Inventory did not record a single real pickup after resume")
    report["gathering"] = {"breakTick": breaks[0]["tick"],
                           "pickupTick": next(row["tick"] for row in server["samples"] if row["logs"] == 1),
                           "count": final["logs"], "protectedLog": server["protectedType"]}


def verify_delivery_receipt(report, scenario):
    server, clients = report["server"], report["clients"]
    helper = clients["helper"]
    replies = [line["message"] for line in clients["owner"]["transcript"] if line["sender"] == "PicklesBot"]
    expected = ["I'll gather one oak log.", "I'll stop gathering.", "I'll gather one oak log.",
                "I gathered a log. Ask me to bring it when you're ready.", "I'll bring the log to you."]
    if scenario == "handoff":
        expected += ["I'll keep the log for now.", "I'll bring the log to you.", "You picked up the oak log."]
    if replies != expected:
        raise RuntimeError(f"Missing owner delivery acknowledgements: {replies}")
    requests = [(line["sender"], line["message"]) for line in helper["transcript"]
                if line["message"] == "Pickles, bring me the log"]
    expected_requests = [("CloverVisitor", "Pickles, bring me the log"), ("PoppyGuest", "Pickles, bring me the log")]
    if scenario == "handoff":
        expected_requests += [("PoppyGuest", "Pickles, bring me the log")]
    if requests != expected_requests:
        raise RuntimeError(f"Missing or misattributed delivery request: {requests}")
    breaks = server["breaks"]
    if (len(breaks) != 1 or breaks[0]["at"] != server["target"] or breaks[0]["player"] != server["identities"]["helper"]
            or breaks[0]["type"] != "minecraft:oak_log" or not helper["gatherSight"]["ownPickup"]
            or server["protectedType"] != "minecraft:oak_log" or server["targetMarker"] != "Mushroom QA gather target"):
        raise RuntimeError("Delivery must originate from the helper's tagged Survival harvest")
    samples = server["samples"]
    held = [row for row in samples if 180 <= row["tick"] <= 280]
    if not held or any(row["logs"] != 1 or row["ownerLogs"] not in (0, None) for row in held):
        raise RuntimeError("Helper released the log before the owner cleared and renewed the request")
    if any(row["bystanderLogs"] != 0 or row["logs"] not in (0, 1) or row["ownerLogs"] not in (0, 1, None)
           for row in samples):
        raise RuntimeError("The bystander received the log or inventory counts were inconsistent")
    delivery = helper["delivery"]

    def gap(first, second):
        return math.hypot(first["x"] - second["x"], first["z"] - second["z"])

    close_bystander = any(row["owner"] is not None and gap(row["owner"], row["helper"]) <= 1.3
                          and gap(row["owner"], row["bystander"]) < 3
                          for row in samples if 195 <= row["tick"] <= 230)
    if delivery["blockedTicks"] < 2 or not close_bystander:
        raise RuntimeError("The nearby bystander did not block the actual release gate")
    if not any(gap(row["helper"], row["bystander"]) >= 3 and row["logs"] == 1
               for row in samples if 271 <= row["tick"] <= 280):
        raise RuntimeError("The bystander did not clear the handoff area while the stopped helper held the log")
    final = samples[-1]
    if scenario == "handoff":
        if (not delivery["dropRequested"] or delivery["dropResponse"] != 0 or not delivery["ownerPickup"]
                or not clients["owner"]["delivery"]["ownerPickup"]
                or final["logs"] != 0 or final["ownerLogs"] != 1 or len(server["drops"]) != 2
                or server["drops"][1]["tick"] < 280):
            raise RuntimeError(f"Failed the one-log native handoff: {delivery}, final {final}, drops {server['drops']}")
        pickup = next(row["tick"] for row in samples if row["ownerLogs"] == 1)
    else:
        if (delivery["dropRequested"] or delivery["ownerPickup"] or final["logs"] != 1 or final["ownerLogs"] is not None
                or len(server["drops"]) != 1 or not any(row["ownerLogs"] is None for row in samples if row["tick"] >= 230)):
            raise RuntimeError(f"Helper released the log after the owner left: {delivery}, final {final}")
        pickup = None
    report["handoff"] = {"scenario": scenario, "breakTick": breaks[0]["tick"], "ownerPickupTick": pickup,
                         "helperLogs": final["logs"], "ownerLogs": final["ownerLogs"],
                         "blockedTicks": delivery["blockedTicks"]}


def verify_teammate(server_dir, settings, artifacts, *, gather=False, delivery=None):
    port = configure_loopback_port(server_dir, settings)
    command = [os.environ["BEDROCK_VISIT_BIN"], "-bds-port", str(port), "-teammate-role"]
    names = {"owner": "PoppyGuest", "helper": "PicklesBot", "bystander": "CloverVisitor"}
    output = artifacts / (f"delivery-{delivery}.json" if delivery else "gather-log.json" if gather else "teammate.json")
    with running_server(server_dir) as lines, ExitStack() as processes:
        expect_line(lines, "TEAMMATE_READY", startup_timeout=45)
        flags = ["-teammate-gather"] if gather else []
        if delivery:
            flags += ["-teammate-delivery", delivery]
        clients = {role: processes.enter_context(subprocess.Popen([*command, role, *flags], stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE, text=True)) for role in names}
        receipts = {}
        try:
            for role, client in clients.items():
                stdout, errors = client.communicate(timeout=45)
                if client.returncode:
                    raise RuntimeError(f"Bedrock teammate {role} exited: {errors.strip()}")
                receipts[role] = json.loads(stdout)
                output.write_text(json.dumps({"clients": receipts}, indent=2) + "\n")
            marker = "TEAMMATE_VISIT "
            server = json.loads(expect_line(lines, marker, startup_timeout=15).split(marker, 1)[1])
        finally:
            for client in clients.values():
                if client.poll() is None:
                    client.kill()
    report = {"clients": receipts, "server": server}
    output.write_text(json.dumps(report, indent=2) + "\n")
    if any(receipt["role"] != role or receipt["route"] != "loopback NetherNet" or receipt["dog"] != server["dog"]
           or receipt["world"] != receipts["owner"]["world"] for role, receipt in receipts.items()):
        raise RuntimeError("Clients did not report the same disposable BDS world and original dog")
    identities = server["identities"]
    if set(identities) != set(names) or len(set(identities.values()) | {server["dog"]}) != 4 or server["dogOwner"] != identities["owner"]:
        raise RuntimeError("Expected three distinct players and the original dog belonging to the owner")
    if delivery:
        verify_delivery_receipt(report, delivery)
        output.write_text(json.dumps(report, indent=2) + "\n")
        return
    if gather:
        verify_gather_receipt(report)
        output.write_text(json.dumps(report, indent=2) + "\n")
        return
    helper_messages = [line["message"] for line in receipts["owner"]["transcript"] if line["sender"] == names["helper"]]
    if helper_messages != ["I'll follow you.", "I'll wait here.", "I'll follow you.",
                           "I'll stay here until you ask again.", "I'll follow you."]:
        raise RuntimeError(f"Owner did not receive the expected helper chat: {helper_messages}")
    requests = [(line["sender"], line["message"]) for line in receipts["helper"]["transcript"]
                if line["sender"] in (names["owner"], names["bystander"])]
    if requests != [(names["bystander"], "Pickles, follow me"), (names["owner"], "Pickles, follow me"),
                    (names["owner"], "Pickles, stop"), (names["owner"], "Pickles, follow me"),
                    (names["owner"], "Pickles, follow me")]:
        raise RuntimeError(f"Helper did not receive owner and bystander chat as native player messages: {requests}")
    report["movement"] = teammate_movement(server["samples"])
    output.write_text(json.dumps(report, indent=2) + "\n")


def smoke(archive, artifacts, *, walk=False, companion_travel_addon=None, paired=False, carry=False, teammate=False,
          gather=False, delivery=None):
    root = Path(__file__).resolve().parents[1]
    artifacts.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="bedrock-rejoin-") as temporary:
        server_dir = Path(temporary)
        world = SmokeWorld("Headless teammate delivery" if delivery else "Headless teammate logging" if gather else "Headless harness pasture",
                           "mushroom_the_yorkie" if companion_travel_addon else "",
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
            if teammate or gather:
                fixture = ("mushroom-bedrock-deliver-log.js" if delivery else "mushroom-bedrock-gather-log.js"
                           if gather else "mushroom-bedrock-teammate.js")
                fixtures = Path(__file__).with_name("fixtures")
                support = (fixtures / "mushroom-bedrock-log-layout.js",) if gather else ()
                install_probe(server_dir, world, fixtures / fixture, support_scripts=support)
                return verify_teammate(server_dir, settings + "level-type=FLAT\ndefault-player-permission-level=member\n",
                                       artifacts, gather=gather, delivery=delivery)
            if carry:
                install_probe(server_dir, world, Path(__file__).with_name("fixtures") / "mushroom-bedrock-carry-rejoin.js")
                return verify_carry(server_dir, settings + "level-type=FLAT\n", artifacts)
            if paired:
                install_probe(server_dir, world, Path(__file__).with_name("fixtures") / "mushroom-bedrock-guest-rejoin.js")
                return verify_pair(server_dir, settings + "level-type=FLAT\n", artifacts)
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
    modes.add_argument("--paired-addon", type=Path, help="two independent local clients rejoin the original dog")
    modes.add_argument("--teammate-addon", type=Path, help="exercise native teammate chat and follow on a disposable loopback BDS")
    modes.add_argument("--teammate-gather-addon", type=Path, help="gather a tagged oak log on a disposable loopback BDS")
    modes.add_argument("--teammate-delivery-addon", type=Path, help="deliver a gathered log on a disposable loopback BDS")
    args = parser.parse_args()
    artifacts = args.artifacts_dir.resolve()
    if args.teammate_delivery_addon:
        for scenario in ("handoff", "absent"):
            smoke(args.archive, artifacts, companion_travel_addon=args.teammate_delivery_addon,
                  gather=True, delivery=scenario)
        raise SystemExit(0)
    visits = smoke(args.archive, artifacts, walk=args.avatar_walk,
                   companion_travel_addon=(args.companion_travel_addon or args.paired_addon or args.teammate_addon
                                           or args.teammate_gather_addon),
                   paired=bool(args.paired_addon), teammate=bool(args.teammate_addon), gather=bool(args.teammate_gather_addon))
    if args.paired_addon:
        # Keep the existing guest walks and Follow checks. Give carry its own fresh world.
        carries = smoke(args.archive, artifacts, companion_travel_addon=args.paired_addon, carry=True)
        for visit, carry in zip(visits, carries):
            visit["carry"] = carry
        (artifacts / "paired-rejoin.json").write_text(json.dumps(visits, indent=2) + "\n")
