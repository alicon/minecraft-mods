"""Verify interrupted teammate gathering with two protocol clients on private BDS."""

import argparse
from contextlib import ExitStack
import json
from pathlib import Path
import runpy
import socket
import tempfile
import time

from bedrock_smoke import SmokeWorld, install_addon, install_probe, prepare_server


SCRIPTS = Path(__file__).resolve().parent
teammate = runpy.run_path(str(SCRIPTS / "run-bedrock-teammate.py"))
OAK = "minecraft:oak_log"


def wait_for(check, label, timeout=15, required=True):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if result := check():
            return result
        time.sleep(0.05)
    if required:
        raise RuntimeError(f"timed out waiting for {label}")
    return None


def action(path, **request):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.settimeout(4)
        connection.connect(str(path))
        connection.sendall(json.dumps(request).encode() + b"\n")
        connection.shutdown(socket.SHUT_WR)
        with connection.makefile() as receipt:
            return json.loads(receipt.readline())


def verify(proof):
    samples = proof["samples"]
    before, down, respawn = (proof[key] for key in ("requested", "down", "respawn"))
    dead = [s for s in samples if down["tick"] <= s["tick"] < respawn["tick"]]
    if len(dead) < 25 or dead[-1]["tick"] - dead[0]["tick"] < 85:
        raise RuntimeError("the owner did not stay on the death screen for the full interruption")
    tps = 1000 * (dead[-1]["tick"] - dead[0]["tick"]) / (dead[-1]["wallTime"] - dead[0]["wallTime"])
    if not 19.5 <= tps <= 20.5:
        raise RuntimeError(f"the death-screen window ran at {tps:.2f} TPS")
    owner = down["ownerId"]
    dog = samples[0]["dog"]
    if (respawn["ownerId"] != owner or not dog
            or any(s["dog"] != dog or s["dogOwner"] != owner or s["dogHealth"] != 20
                   or s["protected"] != OAK or not s["tagged"] for s in samples)
            or not any(s["ownerHealth"] == 0 for s in dead)
            or not any(s["ownerHealth"] == 20 and s["ownerId"] == owner and s["tick"] >= respawn["tick"] for s in samples)):
        raise RuntimeError("native death, respawn, protected oak or original dog evidence changed")
    if (proof["midDeath"]["owner"]["present"] or proof["midDeath"].get("wood_request") is not None
            or proof["midDeath"]["task"] != "idle" or proof["deadChat"].get("sent")
            or any(s["target"] != OAK or s["helperLogs"] != 0 or s["breaks"] or s["drops"] for s in dead)):
        raise RuntimeError("Pickles kept the old owner grant or harvested while the owner was dead")
    fresh = proof["renewed"]
    if (proof["cached"].get("started") or proof["quietChat"].get("sent") or not fresh
            or fresh["wood_request"]["id"] <= before["wood_request"]["id"]
            or not proof["freshAction"].get("started") or proof["helper"]["reason"] != "owner dismissed helper"
            or proof["helper"]["abortBreak"] < 1 or proof["helper"]["startBreak"] != 2):
        raise RuntimeError("the owner could not renew and dismiss safely after pressing Respawn")
    last = samples[-1]
    breaks, drops = last["breaks"], last["drops"]
    if (len(breaks) != 1 or breaks[0]["at"] != {"x": 64, "y": 101, "z": 60} or breaks[0]["type"] != OAK
            or breaks[0]["tick"] <= respawn["tick"] or not any(s["helperId"] == breaks[0]["player"] for s in samples)
            or len(drops) != 1 or drops[0]["count"] != 1 or not any(s["helperLogs"] == 1 for s in samples)
            or teammate["messages"](proof["owner"], "PicklesBot") != [
                "I'll gather one oak log.", "I'll gather one oak log.",
                "I gathered a log. Ask me to bring it when you're ready.", "I'll head out.",
            ]):
        raise RuntimeError("exactly one renewed native gather and its owner chat were not confirmed")
    return {"owner": owner, "dog": dog, "deadTicks": respawn["tick"] - down["tick"],
            "deathTPS": round(tps, 3), "break": breaks[0], "drop": drops[0],
            "transcript": teammate["messages"](proof["owner"], "PicklesBot")}


def exercise(archive, addon, helper_bin, artifacts):
    teammate["require_loopback_network"]()
    artifacts.mkdir()
    with tempfile.TemporaryDirectory(prefix="teammate-death-") as directory, ExitStack() as stack:
        server = Path(directory)
        world = SmokeWorld(teammate["LUMBER_WORLD"], "mushroom_the_yorkie",
                           "5c79af3e-09b6-4ab0-833c-c7386e85736c", "10908d07-7115-4e18-a238-162c263992b9")
        prepare_server(archive, server, world, transport="nethernet")
        install_addon(addon, server, world)
        profile = server / "teammate-profile.js"
        profile.write_text('export const ownerName = "PoppyGuest";\n'
                           'export const proof = true, lumber = true, watcherActions = true, ownerDeath = true;\n')
        install_probe(server, world, SCRIPTS / "fixtures/mushroom-bedrock-interactive-teammate.js", support_scripts=(profile,))
        settings = (server / "server.properties").read_text().replace("allow-list=true", "allow-list=false")
        settings += "online-mode=false\nserver-ip=127.0.0.1\nserver-public-ip=198.18.0.44\n"
        settings += "default-player-permission-level=member\nlevel-type=FLAT\n"
        port = teammate["configure_loopback_port"](server, settings)
        argv = [str(helper_bin.resolve()), "-bds-port", str(port), "-session-owner", teammate["QA_OWNER"],
                "-session-owner-id", str(teammate["QA_OWNER_ID"]), "-session-seconds", "55", "-session-lumber"]
        lines = stack.enter_context(teammate["running_server"](server))
        evidence = {"samples": []}
        raw = stack.enter_context((artifacts / "checkpoints.log").open("w", buffering=1))

        def until(check, timeout):
            def record(line):
                raw.write(line)
                if "Player disconnected: PoppyGuest" in line:
                    raise RuntimeError("the owner disconnected instead of staying for native Respawn")
                return check(line)
            teammate["wait_line"](lines, evidence["samples"], record, timeout)

        def event(label, timeout=15):
            def mark(line):
                if label + " " in line:
                    evidence[label.removeprefix("TEAM_OWNER_").lower()] = json.loads(line.split(label + " ", 1)[1])
                    return True
                return False
            until(mark, timeout)

        def from_observation(predicate):
            if observations.exists():
                data = json.loads(observations.read_text())
                if predicate(data):
                    return data
            return None

        try:
            until(lambda line: "TEAM_SESSION_SETUP" in line, 35)
            observations, actions = artifacts / "observation.json", artifacts / "watcher.sock"
            logs = artifacts / "helper.log"
            helper = teammate["start_client"](stack, [*argv, "-session-supervised",
                                              "-session-observation", str(observations.resolve()),
                                              "-session-actions", str(actions.resolve())], stack.enter_context(logs.open("w")))
            wait_for(lambda: "PICKLES_SESSION_READY" in logs.read_text(), "PicklesBot in the disposable world", 30)
            owner = teammate["start_client"](stack, [*argv, "-session-probe", "watcher-death-owner"],
                                             stack.enter_context((artifacts / "owner.log").open("w")))
            evidence["requested"] = wait_for(lambda: from_observation(lambda row: row.get("gather_log")), "native owner chat", 30)
            old = evidence["requested"]["wood_request"]["id"]
            evidence["firstAction"] = action(actions, gather_log=True, intent=old)
            if not evidence["firstAction"].get("started"):
                raise RuntimeError("the first authorized gather never started")
            event("TEAM_OWNER_DOWN")
            until(lambda _: evidence["samples"] and evidence["samples"][-1]["tick"] >= evidence["down"]["tick"] + 70, 8)
            evidence["midDeath"] = json.loads(observations.read_text())
            evidence["deadChat"] = action(actions, message="I'm ready to help.")
            event("TEAM_OWNER_RESPAWN")
            evidence["cached"] = action(actions, gather_log=True, intent=old)
            evidence["quietChat"] = action(actions, message="I'm ready to help.")
            evidence["renewed"] = wait_for(
                lambda: from_observation(lambda row: row.get("gather_log") and row["wood_request"]["id"] > old),
                "fresh owner wood request after Respawn", 6, required=False)
            if evidence["renewed"]:
                evidence["freshAction"] = action(actions, gather_log=True, intent=evidence["renewed"]["wood_request"]["id"])
            until(lambda line: "Player disconnected: PicklesBot" in line, 18)
            evidence["helper"] = teammate["finish_client"](helper)
            evidence["owner"] = teammate["finish_client"](owner)
        finally:
            (artifacts / "proof.json").write_text(json.dumps(evidence, indent=2) + "\n")
            print("TEAMMATE_OWNER_DEATH_RAW " + json.dumps(evidence), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("addon", type=Path)
    parser.add_argument("client", type=Path)
    parser.add_argument("artifacts", type=Path)
    args = parser.parse_args()
    exercise(args.archive, args.addon, args.client, args.artifacts)
    proof = json.loads((args.artifacts / "proof.json").read_text())
    print("TEAMMATE_OWNER_DEATH_VERIFIED " + json.dumps(verify(proof)), flush=True)
