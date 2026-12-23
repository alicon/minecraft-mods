"""Own one disposable, loopback-only Bedrock teammate session."""

import argparse
from contextlib import ExitStack
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import queue
import re
import runpy
import signal
import socket
import subprocess
import sys
import tempfile
import time
import uuid

from bedrock_smoke import SmokeWorld, install_addon, install_probe, prepare_server


SCRIPTS = Path(__file__).resolve().parent
smoke = runpy.run_path(str(SCRIPTS / "smoke-bedrock-headless.py"))
running_server = smoke["running_server"]
configure_loopback_port = smoke["configure_loopback_port"]
WORLD = "Headless teammate session"
LUMBER_WORLD = "Headless teammate lumber session"
QA_OWNER = "PoppyGuest"
QA_OWNER_ID = uuid.UUID("47a9ed12-565a-47d7-8750-11d7c8283936")
ICE_ADDRESS = "198.18.0.44"


class StopSession(Exception):
    pass


def request_stop(*_):
    raise StopSession


def require_loopback_network():
    error = "the disposable session needs a private Linux network with a loopback-routed ICE address"
    if sys.platform != "linux" or {name for _, name in socket.if_nameindex()} != {"lo", "qaice"}:
        raise RuntimeError(error)
    link, = json.loads(subprocess.check_output(["ip", "-j", "-d", "link", "show", "qaice"], text=True))
    route, = json.loads(subprocess.check_output(["ip", "-j", "route", "get", ICE_ADDRESS], text=True))
    if (link.get("linkinfo", {}).get("info_kind") != "dummy" or route.get("type") != "local" or route.get("dev") != "lo"
            or any(subprocess.check_output(["ip", family, "route", "show", "default"]).strip() for family in ("-4", "-6"))):
        raise RuntimeError(error)


def write_status(path, basis, state, **details):
    payload = {**basis, "status": state, "observed_at": datetime.now(timezone.utc).isoformat(), **details}
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(payload, indent=2) + "\n")
    temporary.replace(path)


def wait_line(lines, observed, predicate, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            line = lines.get(timeout=min(0.5, max(0, deadline - time.monotonic())))
        except queue.Empty:
            continue
        if "MUSHROOM_TEST_FAIL" in line:
            raise RuntimeError(line.strip())
        if "TEAM_SESSION_SAMPLE " in line:
            observed.append(json.loads(line.split("TEAM_SESSION_SAMPLE ", 1)[1]))
        if predicate(line):
            return
    raise RuntimeError("the Bedrock teammate session did not reach its next native checkpoint")


def finish_client(client):
    output, errors = client.communicate(timeout=25)
    if client.returncode:
        raise RuntimeError(f"the independent Bedrock client exited: {errors.strip()}")
    return json.loads(output)


def start_client(stack, argv, log=None):
    client = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=log if log is not None else subprocess.PIPE,
                              stdin=subprocess.DEVNULL, text=True)
    stack.callback(stop_child, client)
    return client


def stop_child(client):
    if client.poll() is None:
        client.terminate()
        try:
            client.wait(timeout=4)
        except subprocess.TimeoutExpired:
            client.kill()
            client.wait()
    for stream in (client.stdout, client.stderr):
        if stream is not None:
            stream.close()


def path_distance(positions, phase):
    if len(positions) < 3:
        raise RuntimeError(f"not enough server positions for {phase}")
    def distance(a, b):
        return math.dist([a[axis] for axis in "xyz"], [b[axis] for axis in "xyz"])
    return max(distance(positions[0], observed) for observed in positions)


def messages(client, sender):
    return [row["message"] for row in client["transcript"] if row["sender"] == sender]


def verify_owner_rejoin(proof, dismiss_tick):
    first, second = (proof[role] for role in ("owner-first", "owner-return"))
    if proof["helper"]["reason"] != "owner dismissed helper":
        raise RuntimeError("the named owner did not dismiss the live helper")
    samples = proof["samples"]
    owners = {s["ownerId"] for s in samples if s["ownerId"]}
    dogs = {s["dog"] for s in samples}
    if (len(owners) != 1 or len(dogs) != 1 or first["dog"] not in dogs or second["dog"] not in dogs
            or any(s["dogHealth"] <= 0 or (s["ownerId"] and s["visit"] >= 1 and s["elapsed"] >= 0
                    and s["dogOwner"] != s["ownerId"]) for s in samples)):
        raise RuntimeError("the original dog or owner changed during native rejoin")
    if not any(s["visit"] == 2 and s["owner"] is not None and s["helper"] is None and s["elapsed"] > dismiss_tick for s in samples):
        raise RuntimeError("the owner did not remain connected after dismissing the helper")


def verify_interactive(proof):
    verify_owner_rejoin(proof, 70)
    first, second, guest = (proof[role] for role in ("owner-first", "owner-return", "bystander"))
    if messages(first, "PicklesBot") != ["I'll follow you.", "I'll wait here.", "I'll follow you."] or messages(second, "PicklesBot") != ["I'll follow you.", "I'll head out."]:
        raise RuntimeError("the owner did not receive only its expected native helper acknowledgements")
    if messages(guest, "CloverVisitor") != ["Pickles, follow me", "Pickles, dismiss", "Pickles, dismiss"]:
        raise RuntimeError("the independent bystander did not send the expected follow and dismissal requests")
    samples = proof["samples"]
    phases = {
        "bystanderOnly": (1, 10, 22, "helper"),
        "firstFollow": (1, 31, 59, "helper"),
        "afterStop": (1, 72, 85, "helper"),
        "beforeDisconnect": (1, 96, 114, "helper"),
        "ownerAfterRejoin": (2, 6, 29, "owner"),
        "helperAfterRejoin": (2, 6, 29, "helper"),
        "renewedFollow": (2, 42, 63, "helper"),
    }
    movement = {phase: path_distance([s[role] for s in samples if s["visit"] == visit
                                      and start <= s["elapsed"] <= end and s[role] is not None], phase)
                for phase, (visit, start, end, role) in phases.items()}
    absent = [s["helper"] for s in samples if s["visit"] == 1 and s["owner"] is None and s["helper"] is not None]
    movement["helperWhileOwnerAbsent"] = path_distance(absent[2:], "owner absent")
    if max(movement[key] for key in ("bystanderOnly", "afterStop", "helperWhileOwnerAbsent", "helperAfterRejoin")) > 0.35:
        raise RuntimeError(f"helper moved without a live request: {movement}")
    if min(movement[key] for key in ("firstFollow", "beforeDisconnect", "ownerAfterRejoin", "renewedFollow")) < 1:
        raise RuntimeError(f"owner or helper did not move in the planned phases: {movement}")
    return movement


def verify_lumber(proof):
    verify_owner_rejoin(proof, 123)
    first, second, guest, helper = (proof[role] for role in ("owner-first", "owner-return", "bystander", "helper"))
    wait = "I'll wait until there's room to hand over the oak log."
    first_replies = ["I'll gather one oak log.", "I'll stop gathering.", "I'll gather one oak log.",
                     "I gathered a log. Ask me to bring it when you're ready.", "I'll bring the log to you.", wait,
                     "I'll keep the log for now.", "I'll bring the log to you.", wait]
    if (messages(first, "PicklesBot") != first_replies
            or messages(second, "PicklesBot") != ["I'll bring the log to you.", "You picked up the oak log.",
                                                  "I already dropped the gathered oak log.", "I'll head out."]
            or messages(guest, "CloverVisitor") != ["Pickles, gather a log", "Pickles, bring me the log", "Pickles, stop"]):
        raise RuntimeError("the native lumber transcript did not match authorized gather, stop, and delivery")
    samples = proof["samples"]
    last = samples[-1]
    oak = "minecraft:oak_log"
    breaks, drops = last["breaks"], last["drops"]
    if (len(breaks) != 1 or breaks[0]["type"] != oak or breaks[0]["at"] != {"x": 64, "y": 101, "z": 60}
            or breaks[0]["player"] != next(s["helperId"] for s in samples if s["helperId"])
            or len(drops) != 2 or any(drop["count"] != 1 for drop in drops) or drops[0]["id"] == drops[1]["id"]
            or any(s["protected"] != oak or not s["tagged"] or s["guestLogs"] not in (None, 0) for s in samples)
            or helper["startBreak"] != 2 or helper["abortBreak"] < 1):
        raise RuntimeError("the server did not observe one authorized break, one handoff, and an intact protected log")
    stopped = [s for s in samples if s["visit"] == 1 and 53 <= s["elapsed"] <= 75]
    absent = [s for s in samples if s["visit"] == 1 and s["owner"] is None and s["helper"] is not None]
    quiet = [s for s in samples if s["visit"] == 2 and 6 <= s["elapsed"] <= 39]
    if (len(stopped) < 3 or any(s["target"] != oak or s["helperLogs"] != 0 for s in stopped)
            or len(absent) < 5 or any(s["helperLogs"] != 1 or len(s["drops"]) != 1 for s in absent)
            or len(quiet) < 3 or any(s["helperLogs"] != 1 or s["ownerLogs"] != 0 or len(s["drops"]) != 1 for s in quiet)
            or helper["delivery"]["blockedTicks"] <= 0):
        raise RuntimeError("the helper did not keep the tagged log through stop, bystander blocking, absence, and quiet rejoin")
    quiet_movement = path_distance([s["helper"] for s in quiet], "quiet lumber rejoin")
    if quiet_movement > 0.35:
        raise RuntimeError("the old delivery resumed movement after the owner rejoined")
    if (not helper["delivery"]["ownerPickup"] or not second["delivery"]["ownerPickup"] or helper["delivery"]["dropResponse"] != 0
            or not any(s["visit"] == 2 and s["helperLogs"] == 0 and s["ownerLogs"] == 1 and s["guestLogs"] == 0 for s in samples)
            or last["ownerLogs"] != 1):
        raise RuntimeError("native actor and inventory evidence did not prove exactly one owner pickup")
    return {"break": breaks[0], "handoff": drops[-1], "owner": last["ownerId"], "dog": last["dog"],
            "ownerLogs": 1, "helperLogs": 0, "guestLogs": 0, "quietRejoinSamples": len(quiet),
            "quietRejoinMovement": quiet_movement, "absenceSamples": len(absent)}


def run_proof(stack, argv, helper, lines, artifacts, lumber=False):
    samples = []
    guest = start_client(stack, [*argv, "-session-probe", "bystander"])
    first = start_client(stack, [*argv, "-session-probe", "owner-first"])
    wait_line(lines, samples, lambda line: "Player disconnected: PoppyGuest" in line, 25)
    wait_line(lines, samples, lambda line: sum(s["owner"] is None for s in samples) >= 5, 6)
    second = start_client(stack, [*argv, "-session-probe", "owner-return"])
    wait_line(lines, samples, lambda line: "Player disconnected: PicklesBot" in line, 25)
    wait_line(lines, samples, lambda line: bool(samples and samples[-1]["helper"] is None and samples[-1]["owner"] is not None), 6)
    helper_output, _ = helper.communicate(timeout=6)
    proof = {"owner-first": finish_client(first), "owner-return": finish_client(second), "bystander": finish_client(guest),
             "helper": json.loads(helper_output), "samples": samples}
    destination = artifacts / ("interactive-lumber-proof.json" if lumber else "interactive-proof.json")
    destination.write_text(json.dumps(proof, indent=2) + "\n")
    if lumber:
        proof["lumber"] = verify_lumber(proof)
    else:
        proof["movement"] = verify_interactive(proof)
    destination.write_text(json.dumps(proof, indent=2) + "\n")


def run(args):
    started = time.monotonic()
    args.artifacts_dir.mkdir(parents=True, exist_ok=True)
    if any(args.artifacts_dir.iterdir()):
        raise ValueError("choose a fresh artifact directory for the disposable session")
    status = args.artifacts_dir / "status.json"
    world_name = LUMBER_WORLD if args.lumber else WORLD
    basis = {"owner": args.owner, "owner_uuid": str(args.owner_id), "world": world_name, "address": "127.0.0.1",
             "transport": "NetherNet", "ice_address": ICE_ADDRESS,
             "pid": os.getpid(), "mode": "disposable Bedrock teammate",
             "watcher_actions": args.watcher_actions,
             "supervised": args.supervised,
             "input": "independent protocol clients" if args.prove_rejoin else "PicklesBot protocol client at launch"}
    write_status(status, basis, "starting", reason="Preparing a fresh Bedrock world")
    try:
        require_loopback_network()
        with tempfile.TemporaryDirectory(prefix="bedrock-teammate-session-") as directory:
            server_dir = Path(directory)
            world = SmokeWorld(world_name, "mushroom_the_yorkie", "5c79af3e-09b6-4ab0-833c-c7386e85736c", "10908d07-7115-4e18-a238-162c263992b9")
            prepare_server(args.archive, server_dir, world, transport="nethernet")
            install_addon(args.addon, server_dir, world)
            profile = server_dir / "teammate-profile.js"
            profile.write_text(f"export const ownerName = {json.dumps(args.owner)};\nexport const proof = {json.dumps(args.prove_rejoin)};\n"
                               f"export const lumber = {json.dumps(args.lumber)};\n"
                               f"export const watcherActions = {json.dumps(args.watcher_actions)};\n")
            install_probe(server_dir, world, SCRIPTS / "fixtures/mushroom-bedrock-interactive-teammate.js", support_scripts=(profile,))
            settings = (server_dir / "server.properties").read_text().replace("allow-list=true", "allow-list=false")
            settings += f"online-mode=false\nserver-ip=127.0.0.1\nserver-public-ip={ICE_ADDRESS}\n"
            settings += "default-player-permission-level=member\nlevel-type=FLAT\n"
            port = configure_loopback_port(server_dir, settings)
            basis["port"] = port
            argv = [str(args.helper_bin), "-bds-port", str(port), "-session-owner", args.owner, "-session-owner-id", str(args.owner_id),
                    "-session-seconds", str(args.seconds)]
            if args.lumber:
                argv.append("-session-lumber")
            with running_server(server_dir) as lines, ExitStack() as stack:
                wait_line(lines, [], lambda line: "TEAM_SESSION_SETUP" in line, 35)
                log_path = args.artifacts_dir / "helper.log"
                log = stack.enter_context(log_path.open("w"))
                helper_argv = argv + ["-session-observation", str(args.artifacts_dir / "observation.json")] if args.observe else argv
                if args.watcher_actions:
                    helper_argv += ["-session-actions", str(args.artifacts_dir / "watcher.sock")]
                if args.supervised:
                    helper_argv.append("-session-supervised")
                helper = start_client(stack, helper_argv, log)
                deadline = time.monotonic() + 25
                while "PICKLES_SESSION_READY" not in log_path.read_text():
                    if time.monotonic() >= deadline or helper.poll() is not None:
                        raise RuntimeError("the loopback Bedrock helper did not become ready")
                    time.sleep(0.1)
                write_status(status, basis, "ready", reason="PicklesBot joined the disposable world")
                if args.prove_rejoin:
                    run_proof(stack, argv, helper, lines, args.artifacts_dir, args.lumber)
                else:
                    if helper.wait() != 0:
                        raise RuntimeError("the interactive helper exited unexpectedly")
                    receipt = json.loads(helper.stdout.read())
                    if args.watcher_actions:
                        (args.artifacts_dir / "helper-receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
                    write_status(status, basis, "helper finished", reason=receipt["reason"])
                    # Dismissing the helper keeps the owner's game open until the session ends.
                    deadline = time.monotonic() + max(0, args.seconds - (time.monotonic() - started))
                    while time.monotonic() < deadline:
                        time.sleep(min(1, deadline - time.monotonic()))
    except (StopSession, KeyboardInterrupt):
        write_status(status, basis, "stopped", reason="Operator stopped the disposable session")
    except Exception as error:
        write_status(status, basis, "failed", reason=str(error))
        raise
    else:
        if args.prove_rejoin:
            reason = "Tagged harvest, owner rejoin, and single-log handoff verified" if args.lumber else "Owner rejoin, follow, stop, and dismissal verified"
            write_status(status, basis, "verified", reason=reason)
        else:
            write_status(status, basis, "stopped", reason="Disposable session reached its time limit")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("addon", type=Path)
    parser.add_argument("--helper-bin", type=lambda value: Path(value).resolve(), required=True)
    parser.add_argument("--owner", required=True)
    parser.add_argument("--owner-id", type=uuid.UUID, required=True)
    parser.add_argument("--artifacts-dir", type=Path, required=True)
    parser.add_argument("--seconds", type=int, default=900)
    parser.add_argument("--lumber", action="store_true", help="prepare one marked oak log for opt-in Survival gathering and handoff")
    parser.add_argument("--observe", action="store_true", help="record read-only player and teammate state in this private job")
    parser.add_argument("--watcher-actions", action="store_true", help="accept owner-authorized watcher chat in the private job")
    parser.add_argument("--supervised", action="store_true", help="require an explicit native request for watcher gathering")
    parser.add_argument("--prove-rejoin", action="store_true", help="drive the two independent disposable QA profiles")
    options = parser.parse_args()
    if (not re.fullmatch(r"[A-Za-z0-9_](?:[A-Za-z0-9_ ]{0,18}[A-Za-z0-9_])?", options.owner)
            or options.owner.casefold() == "picklesbot" or options.owner_id.int == 0 or not 30 <= options.seconds <= 1200
            or (options.prove_rejoin and (options.owner != QA_OWNER or options.owner_id != QA_OWNER_ID))):
        parser.error("supply a distinct owner and valid login UUID, with 30–1200 seconds")
    if options.watcher_actions and (not options.observe or options.owner != QA_OWNER or options.owner_id != QA_OWNER_ID):
        parser.error("watcher actions require observation and the dedicated QA owner profile")
    if options.supervised and (not options.watcher_actions or not options.lumber or options.prove_rejoin):
        parser.error("supervised watching requires a private interactive lumber session")
    signal.signal(signal.SIGTERM, request_stop)
    run(options)
