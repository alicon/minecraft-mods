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


def verify_interactive(proof):
    first, second, guest = (proof[role] for role in ("owner-first", "owner-return", "bystander"))
    def helper_replies(client):
        return [row["message"] for row in client["transcript"] if row["sender"] == "PicklesBot"]
    if helper_replies(first) != ["I'll follow you.", "I'll wait here.", "I'll follow you."] or helper_replies(second) != ["I'll follow you.", "I'll head out."]:
        raise RuntimeError("the owner did not receive only its expected native helper acknowledgements")
    guest_requests = [row["message"] for row in guest["transcript"] if row["sender"] == "CloverVisitor"]
    if guest_requests != ["Pickles, follow me", "Pickles, dismiss", "Pickles, dismiss"]:
        raise RuntimeError("the independent bystander did not send the expected follow and dismissal requests")
    if proof["helper"]["reason"] != "owner dismissed helper":
        raise RuntimeError("the named owner did not dismiss the live helper")
    samples = proof["samples"]
    owners = {s["ownerId"] for s in samples if s["ownerId"]}
    dogs = {s["dog"] for s in samples}
    if (len(owners) != 1 or len(dogs) != 1 or first["dog"] not in dogs or second["dog"] not in dogs
            or any(s["dogHealth"] <= 0 or (s["ownerId"] and s["visit"] >= 1 and s["elapsed"] >= 0
                    and s["dogOwner"] != s["ownerId"]) for s in samples)):
        raise RuntimeError("the original dog or owner changed during native rejoin")
    if not any(s["visit"] == 2 and s["owner"] is not None and s["helper"] is None and s["elapsed"] > 70 for s in samples):
        raise RuntimeError("the owner did not remain connected after dismissing the helper")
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


def run_proof(stack, argv, helper, lines, artifacts):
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
    destination = artifacts / "interactive-proof.json"
    destination.write_text(json.dumps(proof, indent=2) + "\n")
    proof["movement"] = verify_interactive(proof)
    destination.write_text(json.dumps(proof, indent=2) + "\n")


def run(args):
    started = time.monotonic()
    args.artifacts_dir.mkdir(parents=True, exist_ok=True)
    if any(args.artifacts_dir.iterdir()):
        raise ValueError("choose a fresh artifact directory for the disposable session")
    status = args.artifacts_dir / "status.json"
    basis = {"owner": args.owner, "owner_uuid": str(args.owner_id), "world": WORLD, "address": "127.0.0.1",
             "transport": "NetherNet", "ice_address": ICE_ADDRESS,
             "pid": os.getpid(), "mode": "disposable Bedrock teammate",
             "input": "independent protocol clients" if args.prove_rejoin else "PicklesBot protocol client only"}
    write_status(status, basis, "starting", reason="Preparing a fresh Bedrock world")
    try:
        require_loopback_network()
        with tempfile.TemporaryDirectory(prefix="bedrock-teammate-session-") as directory:
            server_dir = Path(directory)
            world = SmokeWorld(WORLD, "mushroom_the_yorkie", "5c79af3e-09b6-4ab0-833c-c7386e85736c", "10908d07-7115-4e18-a238-162c263992b9")
            prepare_server(args.archive, server_dir, world, transport="nethernet")
            install_addon(args.addon, server_dir, world)
            profile = server_dir / "teammate-profile.js"
            profile.write_text(f"export const ownerName = {json.dumps(args.owner)};\nexport const proof = {json.dumps(args.prove_rejoin)};\n")
            install_probe(server_dir, world, SCRIPTS / "fixtures/mushroom-bedrock-interactive-teammate.js", support_scripts=(profile,))
            settings = (server_dir / "server.properties").read_text().replace("allow-list=true", "allow-list=false")
            settings += f"online-mode=false\nserver-ip=127.0.0.1\nserver-public-ip={ICE_ADDRESS}\n"
            settings += "default-player-permission-level=member\nlevel-type=FLAT\n"
            port = configure_loopback_port(server_dir, settings)
            basis["port"] = port
            argv = [str(args.helper_bin), "-bds-port", str(port), "-session-owner", args.owner, "-session-owner-id", str(args.owner_id),
                    "-session-seconds", str(args.seconds)]
            with running_server(server_dir) as lines, ExitStack() as stack:
                wait_line(lines, [], lambda line: "TEAM_SESSION_SETUP" in line, 35)
                log_path = args.artifacts_dir / "helper.log"
                log = stack.enter_context(log_path.open("w"))
                helper = start_client(stack, argv, log)
                deadline = time.monotonic() + 25
                while "PICKLES_SESSION_READY" not in log_path.read_text():
                    if time.monotonic() >= deadline or helper.poll() is not None:
                        raise RuntimeError("the loopback Bedrock helper did not become ready")
                    time.sleep(0.1)
                write_status(status, basis, "ready", reason="PicklesBot joined the disposable world")
                if args.prove_rejoin:
                    run_proof(stack, argv, helper, lines, args.artifacts_dir)
                else:
                    if helper.wait() != 0:
                        raise RuntimeError("the interactive helper exited unexpectedly")
                    receipt = json.loads(helper.stdout.read())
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
            write_status(status, basis, "verified", reason="Owner rejoin, follow, stop, and dismissal verified")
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
    parser.add_argument("--prove-rejoin", action="store_true", help="drive the two independent disposable QA profiles")
    options = parser.parse_args()
    if (not re.fullmatch(r"[A-Za-z0-9_](?:[A-Za-z0-9_ ]{0,18}[A-Za-z0-9_])?", options.owner)
            or options.owner.casefold() == "picklesbot" or options.owner_id.int == 0 or not 30 <= options.seconds <= 1200
            or (options.prove_rejoin and (options.owner != QA_OWNER or options.owner_id != QA_OWNER_ID))):
        parser.error("supply a distinct owner and valid login UUID, with 30–1200 seconds")
    signal.signal(signal.SIGTERM, request_stop)
    run(options)
