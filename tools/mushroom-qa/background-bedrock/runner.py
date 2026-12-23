"""Run one scheduled background Bedrock case on a fleet worker."""

from contextlib import closing
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
import time

import gameplay
import rejoin

CASES = (
    ("owner-walk", "Survival companion follow"),
    ("guest-walk", "Guest interference and owner follow"),
    ("survival-feed", "Survival feeding and inventory consumption"),
    ("fetch", "Fetch and return"),
)
LABEL = "Windows · Bedrock server"
SECONDS = 45
MIXED = "mixed"
PASSES_PER_CASE = 5
MIXED_PLAY_SECONDS = 150
MIXED_TITLE = "Mixed Survival and Creative companion expedition circuit"
PLAY_TITLES = {**dict(CASES), "creative-feed": "Creative feeding", "sleep-flight": "Sleep and dawn flight"}
MIXED_CASES = set(PLAY_TITLES)
PLAY_RECORD = re.compile(r"(?:^|\] )MUSHROOM_PLAY_(BUILD|ACTION|RESULT|PASS) (.+)$", re.M)
FEED_RESULT = "health {healthBefore:g} to {healthAfter:g}, treats {treatsBefore:g} to {treatsAfter:g}"
FEED_CASES = {"survival-feed", "creative-feed"}
WALK_RESULT = ("dog advanced {dogAdvance:.1f} blocks on {walkerRole} lead, ownership retained, lead recovered, "
               "then followed the owner unleashed to within {ownerFollow[ownerDistance]:.1f} blocks")
PLAY_SUMMARIES = {
    "survival-feed": FEED_RESULT,
    "creative-feed": FEED_RESULT,
    "owner-walk": WALK_RESULT,
    "guest-walk": WALK_RESULT,
    "fetch": "tagged toy left hand, {returned:g} original returned with no loose copy",
    "sleep-flight": "used a controlled clock, slept across {sleepSamples:g} samples, flew at dawn and landed",
}


def read_json(path):
    return json.loads(path.read_text()) if path.is_file() else {}


def write_json(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as output:
        json.dump(data, output, indent=2)
        output.write("\n")
    Path(output.name).replace(path)


def verified_observation(case, evidence):
    if not isinstance(evidence, dict):
        return False

    def number(name, fields=evidence):
        value = fields.get(name)
        return value if type(value) in (int, float) else float('nan')

    if case in FEED_CASES:
        before, after, maximum = (number(key) for key in ("healthBefore", "healthAfter", "maxHealth"))
        remaining = 1 if case == "survival-feed" else 2
        if (evidence.get("interactionAccepted") is not True
                or evidence.get("startedFullHealth") is not (before == maximum)
                or type(evidence.get("startTick")) is not int or type(evidence.get("endTick")) is not int
                or evidence["endTick"] <= evidence["startTick"]):
            return False
        return (0 < before <= maximum and after == min(before + 3, maximum)
                and number("treatsBefore") == 2 and number("treatsAfter") == remaining
                and evidence.get("orderedSit") is False)
    if case in {"owner-walk", "guest-walk"}:
        role = "owner" if case == "owner-walk" else "guest"
        follow = evidence.get("ownerFollow")
        if (not isinstance(follow, dict) or follow.get("unleashed") is not True
                or not (number("ownerAdvance", follow) >= 8 and number("dogAdvance", follow) >= 4.5
                        and 0 <= number("ownerDistance", follow) <= 3)
                or (role == "guest" and not number("guestDistance", follow) >= 4)):
            return False
        bystander = evidence.get("bystander")
        if bystander is not None and (role != "guest" or not isinstance(bystander, dict)
                                     or type(bystander.get("healthBefore")) not in (int, float)
                                     or bystander["healthBefore"] != bystander.get("healthAfter")
                                     or bystander.get("orderedSit") is not True):
            return False
        return (evidence.get("walkerRole") == role and number("walkerAdvance") >= 8
                and number("dogAdvance") > 0.8 and number("leadsAfterAttach") == 0
                and number("healthBefore") + 3 == number("healthAfter") == number("maxHealth")
                and number("treatsAfter") == 0 and number("leadsRecovered") == 1
                and all(evidence.get(key) is True for key in (
                    "walkerHeldLead", "ownerRetained", "harnessRetained", "leadReleased")))
    if case == "fetch":
        return (evidence.get("item") in ("mushroom_yorkie:yorkie_ball", "mushroom_yorkie:yorkie_chew_toy")
                and isinstance(evidence.get("label"), str) and evidence["label"].startswith("Autoplay toy ")
                and number("afterThrow") == 0 and number("returned") == 1
                and evidence.get("dogHasToy") is False and evidence.get("loose") is False)
    if case == "sleep-flight":
        return (number("sleepSamples") >= 12 and evidence.get("dawnFlight") == "flying"
                and evidence.get("landed") is True)
    return False


def verified_play(log, case, seed):
    elapsed = re.search(r"^MUSHROOM_PLAY_OBSERVED_SECONDS (\d+(?:\.\d+)?)$", log, re.M)
    minimum = MIXED_PLAY_SECONDS if case == MIXED else SECONDS
    if (elapsed is None or float(elapsed[1]) < minimum or "MUSHROOM_TEST_FAIL " in log
            or not re.search(r"^Quit correctly\s*$", log, re.M)):
        return None
    try:
        records = [(kind, json.loads(line)) for kind, line in PLAY_RECORD.findall(log)]
    except ValueError:
        return None
    if (len(records) < 3 or records[0][0] != "BUILD" or records[-1][0] != "PASS"
            or any(not isinstance(record, dict) for _, record in records)):
        return None
    build, finished = records[0][1], records[-1][1]
    if ("case" not in build or build["case"] != (None if case == MIXED else case)
            or build.get("seed") != seed or finished.get("seed") != seed):
        return None

    goals = MIXED_CASES if case == MIXED else {case}
    summaries = {}
    last_tick = -1
    gap_ticks = 0
    # Count distinct setup/result pairs. A monotonically numbered series of observations
    # alone cannot prove the fixture reset the pair and accepted a fresh interaction.
    events = records[1:-1]
    if len(events) % 2:
        return None
    for round_number, (action, result) in enumerate(zip(events[::2], events[1::2]), 1):
        action_kind, setup = action
        kind, record = result
        name, tick, observation = record.get("case"), record.get("tick"), record.get("observation")
        begin = setup.get("tick")
        if (action_kind != "ACTION" or setup.get("phase") != "setup" or kind != "RESULT"
                or type(setup.get("round")) is not int or type(record.get("round")) is not int
                or setup["round"] != round_number or record["round"] != round_number
                or type(begin) is not int or type(tick) is not int or not 0 <= begin < tick or begin < last_tick
                or not isinstance(name, str) or name not in goals or name != setup.get("case")
                or not verified_observation(name, observation)):
            return None
        if last_tick >= 0:
            gap_ticks += begin - last_tick
        last_tick = tick
        summary = summaries.setdefault(name, {"rounds": 0})
        summary["rounds"] += 1
        if name in FEED_CASES:
            start = observation["startTick"]
            if (not begin < start < tick or observation["endTick"] != tick
                    or type(setup.get("variant")) is not bool
                    or setup["variant"] == observation["startedFullHealth"]):
                return None
            summary["setup_ticks"] = summary.get("setup_ticks", 0) + start - begin
            summary["interaction_ticks"] = summary.get("interaction_ticks", 0) + tick - start
        previous = summary.get("sample", {}).get("observation")
        healed = name in FEED_CASES and observation["healthAfter"] > observation["healthBefore"]
        if name in FEED_CASES:
            summary["healed_rounds"] = summary.get("healed_rounds", 0) + int(healed)
        if previous is None or "bystander" in observation or healed:
            summary["sample"] = {"round": round_number, "tick": tick, "observation": observation}
    counts = {name: summary["rounds"] for name, summary in summaries.items()}
    rounds = len(events) // 2
    if goals != counts.keys() or finished.get("counts") != counts or finished.get("rounds") != rounds:
        return None
    if any(summaries[name]["healed_rounds"] == 0 for name in FEED_CASES & goals):
        return None
    if case == MIXED and "bystander" not in summaries["guest-walk"]["sample"]["observation"]:
        return None
    timing = {"first_setup_tick": events[0][1]["tick"], "last_result_tick": last_tick, "gap_ticks": gap_ticks}
    return {"observed_seconds": float(elapsed[1]), "rounds": rounds, "cases": summaries, "timing": timing}


def play_reason(proof):
    summaries = []
    for name, details in proof["cases"].items():
        sample = details["sample"]
        observation = sample["observation"]
        rounds = details["rounds"]
        outcome = PLAY_SUMMARIES[name].format(**observation)
        if name in FEED_CASES:
            inventory = ("one treat was consumed each time" if name == "survival-feed"
                         else "the treat count stayed unchanged each time")
            healed_rounds = details["healed_rounds"]
            full_health_rounds = rounds - healed_rounds
            full_health = (f"The dog started at full health in {full_health_rounds} of {rounds} rounds. "
                           if full_health_rounds else "")
            summaries.append(f"{PLAY_TITLES[name]} verified {rounds} feeding actions by simulated players. "
                             f"Matched each reset to an accepted action across {details['setup_ticks']} setup ticks "
                             f"and {details['interaction_ticks']} interaction ticks total. "
                             f"Health increased in {healed_rounds} of {rounds} rounds and {inventory}. "
                             f"{full_health}Round {sample['round']} showed {outcome}")
            continue
        if "bystander" in observation:
            outcome += ", bystander stayed seated and unhurt"
        summaries.append(f"{PLAY_TITLES[name]} ({rounds}) showed {outcome}")
    timing = proof["timing"]
    first, last = timing["first_setup_tick"], timing["last_result_tick"]
    clock = f"Server play spanned {last - first} ticks from {first} to {last}"
    if proof["rounds"] > 1:
        gap = timing["gap_ticks"]
        clock += f" with {gap} ticks between rounds" if gap else " and each new setup began on the preceding result tick"
    return (f"Verified {proof['rounds']} gameplay rounds over {proof['observed_seconds']:g}s. "
            f"{clock}. Startup and shutdown are outside the play timer. " + ". ".join(summaries) + ".")


def run_remote(home, bundle, case, seed, log):
    if not re.fullmatch(r"[a-f0-9]{64}", bundle):
        raise ValueError("The Bedrock runner needs a pinned bundle digest.")
    remote = rf"""
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:USERPROFILE 'MushroomQA\background-bedrock'
$wslRoot = (wsl.exe --exec wslpath -a $root).Trim()
wsl.exe --exec bash "$wslRoot/worker.sh" "{case}" "{seed}" "{bundle}"
exit $LASTEXITCODE
"""
    ssh = home.parent / "dads-beast/windows-qa-ssh.py"
    with log.open("w") as stream:
        return subprocess.run([sys.executable, str(ssh)], input=remote, text=True, stdout=stream,
                              stderr=subprocess.STDOUT, timeout=305, check=False).returncode


def pending_incident(home, bundle):
    cases = dict(CASES)
    for path in sorted((home / "incident-requests").glob("*.json"), key=lambda item:item.stat().st_mtime):
        try:
            request = read_json(path)
        except (OSError, ValueError):
            continue
        if not isinstance(request, dict):
            continue
        case, seed = request.get("case"), request.get("seed")
        if (not re.fullmatch(r"[a-f0-9]{16}", path.stem) or request.get("finished")
                or request.get("bundle_sha256") != bundle or not isinstance(case, str)
                or case not in cases or type(seed) is not int or not 0 <= seed < 1_000_000_000):
            continue
        run = request.get("run")
        if (isinstance(run, str) and re.fullmatch(r"bedrock-server-[\dTZ]+", run)
                and (home / "evidence" / run / "result.json").is_file()):
            write_json(path, dict(request, finished=True))
            continue
        return path, request
    return None, {}


def pending_scenario(home, bundle):
    db_path = home.parent / "multiverse" / "audit.sqlite3"
    try:
        with closing(sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
            rows = db.execute("SELECT id,meta FROM records WHERE kind='qa-assignment' "
                              "AND platform=? ORDER BY at,id", (LABEL,)).fetchall()
    except sqlite3.Error:
        return None, {}

    requests = home / "scenario-runs"
    for key, metadata in rows:
        if not re.fullmatch(r"[a-f0-9]{24}", key):
            continue
        selection = json.loads(metadata).get("selection", {})
        adapter = selection.get("launch")
        if not isinstance(adapter, str) or not adapter.startswith("background-bedrock:"):
            continue
        case = adapter.removeprefix("background-bedrock:")
        seed = selection.get("seed")
        if case not in {*dict(CASES), MIXED} or type(seed) is not int or not 0 <= seed < 1_000_000_000:
            continue
        path = requests / (key + ".json")
        request = read_json(path)
        if request.get("finished"):
            continue
        run = request.get("run")
        if (isinstance(run, str) and re.fullmatch(r"bedrock-server-[\dTZ]+", run)
                and (home / "evidence" / run / "result.json").is_file()):
            write_json(path, dict(request, finished=True))
            continue
        requests.mkdir(exist_ok=True)
        return path, {"scenario_id": selection["scenario"], "case": case, "seed": seed, "bundle_sha256": bundle}
    return None, {}


def tick_rejoin(home, revision, rotation_path, rotation, now, publish, *, companion_bundle=None):
    run = datetime.now(timezone.utc).strftime("bedrock-server-%Y%m%dT%H%M%S%fZ")
    directory = home / "evidence" / run
    directory.mkdir(parents=True)
    details = dict(run=run, scenario=rejoin.TITLE, case=rejoin.CASE,
                   trigger="rotation", worker=rejoin.WORKER, cadence_seconds=rejoin.CADENCE,
                   revision=revision, server_archive=rejoin.ARCHIVE, server_sha256=rejoin.ARCHIVE_SHA256,
                   started_utc=datetime.fromtimestamp(now, timezone.utc).isoformat())
    # Claim the slot before contacting the worker. A crash leaves a bounded retry.
    rotation["rejoin_next_at"] = now + rejoin.RETRY
    write_json(rotation_path, rotation)
    publish("running", "Checking movement and rejoining on disposable Bedrock servers.", **details)
    joined = walked = portal = paired = False
    try:
        joined = rejoin.run(home, revision, directory)
        if joined:
            walked = rejoin.run(home, revision, directory, avatar_walk=True)
            reason = ("Both visits loaded terrain and the server recorded PicklesBot walking."
                      if walked else "Both visits passed. The avatar walk lacked server movement evidence.")
            if walked and companion_bundle is not None:
                portal = rejoin.run(home, revision, directory, companion_bundle=companion_bundle)
                reason = ("Both visits, avatar movement and the same dog after a Nether portal and server restart passed."
                          if portal else "Both visits and the avatar walk passed. The portal rejoin lacked verified evidence.")
                if portal:
                    paired = rejoin.run(home, revision, directory, companion_bundle=companion_bundle, paired=True)
                    reason = ("Owner and guest walked, disconnected, rejoined after restart and walked again. "
                              "Mushroom returned from the portal. After the carry disconnect, the guest tried to lift "
                              "the same dog again. Only the owner could lift him, set him down and resume follow." if paired
                              else "Portal passed. The guest walk or carry check lacked verified restart evidence.")
        else:
            reason = "The rejoin smoke lacked complete client and server evidence."
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        reason = f"The headless Bedrock worker could not finish ({type(error).__name__})."
    passed = joined and walked and (companion_bundle is None or (portal and paired))
    if passed:
        rotation["rejoin_next_at"] = now + rejoin.CADENCE
        write_json(rotation_path, rotation)
    if companion_bundle is not None:
        details.update(portal_rejoin_passed=portal, portal_addon_sha256=companion_bundle[1],
                       paired_rejoin_passed=paired, route="loopback NetherNet", input="walk, select, crouch, use",
                       clients="two independent headless clients", retail=False)
    result = publish("passed" if passed else "blocked", reason,
                     next_at=datetime.fromtimestamp(rotation["rejoin_next_at"], timezone.utc).isoformat(),
                     rejoin_passed=joined, avatar_walk_passed=walked, **details)
    write_json(directory / "result.json", result)


def recorded_mixed_passes(home, bundle):
    seeds = set()
    for path in (home / "evidence").glob("*/result.json"):
        result = read_json(path)
        if (result.get("bundle_sha256") != bundle or result.get("case") != MIXED
                or result.get("status") != "passed" or not result.get("gameplay_evidence")
                or not isinstance(result.get("seed"), int)
                or "incident_id" in result or "assignment_id" in result):
            continue
        seeds.add(result["seed"])
        if len(seeds) == PASSES_PER_CASE:
            break
    return len(seeds)


def routine_history(rotation, bundle, execution, now):
    # No assignments, rejoin probes, incident replays or admission failures.
    key = [bundle, execution["revision"], execution["addon_sha256"], execution["server_sha256"]]
    previous = rotation.get("novelty", {})
    samples = previous["samples"] if previous.get("key") == key else []
    return {"key": key, "samples": [row for row in samples if now - 6 * 3600 <= row["at"] <= now]}


def rank_cases(settings, samples, cases, seed):
    if not samples:
        return {case: 1.0 for case in cases}
    # The same pinned helper tree supplies Linux admission and Java practice scoring.
    sys.path.insert(0, str(Path(settings["source_root"]) / "tools/mushroom-bench"))
    try:
        from information_value import information_yield, IDENTICAL_LIMIT
    finally:
        sys.path.pop(0)
    gains = {}
    for case in cases:
        history = [(row["seed"], row["outcome"], row["category"]) for row in samples if row["case"] == case]
        # A new seed cannot make a repeated server assertion a new failure.
        recent = [(outcome, category) for _, outcome, category in history[-IDENTICAL_LIMIT:]]
        repeated = len(recent) == IDENTICAL_LIMIT and len(set(recent)) == 1 and recent[-1][0] == "fail"
        gains[case] = 0.0 if repeated else information_yield(history, seed)
    return gains


def failure_signature(reason):
    # Match the fleet steward's treatment of changing run IDs, coordinates and paths.
    reason = re.sub(r"(?:~|/)(?:[\w.\- ]+/)+[\w.\-]*", "<path>", reason)
    return " ".join(re.sub(r"[\w.-]*\d[\w.-]*", "#", reason).split())[:160]


def tick(home):
    state_path = home / "status.json"
    rotation_path = home / "rotation.json"

    def publish(status, reason, **details):
        data = dict(status=status, reason=reason, observed_at=datetime.now(timezone.utc).isoformat(), **details)
        write_json(state_path, data)
        return data

    try:
        pause = (home / "paused").read_text().partition("\n")[0]
    except FileNotFoundError:
        pause = None
    held_by_steward = pause == "mushroom-qa-steward"
    if (pause is not None and not held_by_steward) or (home.parent / "meta-supervisor/application-paused").exists():
        publish("paused", "The background Bedrock gameplay runner is paused.")
        return
    config = read_json(home / "config.json")
    rotation = read_json(rotation_path)
    now = time.time()
    revision = config.get("rejoin_revision")
    # The steward holds repetitive gameplay. The low-frequency rejoin probe has its own budget.
    if revision and now >= rotation.get("rejoin_next_at", 0):
        companion_bundle = None
        if config.get("rejoin_portal") is True:
            companion_bundle = (config.get("bundle_sha256"), (config.get("linux_gameplay") or {}).get("addon_sha256"))
        tick_rejoin(home, revision, rotation_path, rotation, now, publish, companion_bundle=companion_bundle)
        return
    if held_by_steward:
        publish("paused", "The steward paused the background Bedrock gameplay cases.")
        return
    if now < rotation.get("retry_at", 0):
        publish("cooldown", rotation["reason"], retry_at=rotation["retry_at"])
        return
    index = rotation.get("next", 0)
    seed = (119 + index) % 1_000_000_000
    bundle = config["bundle_sha256"]
    linux = config.get("linux_gameplay")
    execution = (dict(worker=rejoin.WORKER, execution_platform="linux",
                      revision=linux["revision"], addon_sha256=linux["addon_sha256"],
                      server_archive=rejoin.ARCHIVE, server_sha256=rejoin.ARCHIVE_SHA256)
                 if linux else dict(worker="dads-beast-wsl", execution_platform="wsl"))
    previous_bundle = rotation.get("bundle_sha256") == bundle
    passes = rotation.get("passes", {}) if previous_bundle else {}
    if MIXED not in passes:
        passes = {**passes, MIXED: recorded_mixed_passes(home, bundle) if previous_bundle else 0}
        if previous_bundle:
            rotation = dict(rotation, passes=passes)
            write_json(rotation_path, rotation)
    request_path, request = pending_incident(home, bundle)
    reference = {"incident_id": request_path.stem} if request_path else {}
    if request_path is None:
        request_path, request = pending_scenario(home, bundle)
        if request_path:
            reference = {"assignment_id": request_path.stem, "scenario_id": request["scenario_id"]}
    history = None
    if request_path:
        case, seed = request["case"], request["seed"]
        title = MIXED_TITLE if case == MIXED else dict(CASES)[case]
    else:
        cases = [item for item in CASES if passes.get(item[0], 0) < PASSES_PER_CASE]
        mixed_due = passes[MIXED] < PASSES_PER_CASE
        if not cases and not mixed_due:
            publish("coverage_complete", f"The regular scenarios each passed {PASSES_PER_CASE} times on this build.",
                    bundle_sha256=bundle, passes=passes, rejoin_next_at=rotation.get("rejoin_next_at"), **execution)
            return
        if mixed_due and (not cases or index % 3 == 2):
            case, title = MIXED, MIXED_TITLE
        else:
            case, title = cases[index % len(cases)]
        if linux:
            history = routine_history(rotation, bundle, execution, now)
            # Preserve the regular mixed cadence and rotating tie-break when scores agree.
            candidates = {case: title, **dict(cases)}
            if mixed_due:
                candidates[MIXED] = MIXED_TITLE
            try:
                gains = rank_cases(linux, history["samples"], candidates, seed)
            except ImportError:
                publish("cooldown", "The installed Linux benchmark helpers cannot rank the server cases.",
                        bundle_sha256=bundle, passes=passes, **execution)
                return
            case = max(candidates, key=gains.get)
            title = candidates[case]
            reference = dict(expected_novelty=gains, draw=dict(axis="case", index=index, seed=seed))
            if not gains[case]:
                publish("cooldown", "All eligible server cases have repeated their recent results.",
                        bundle_sha256=bundle, passes=passes, **execution, **reference)
                return
    run = datetime.now(timezone.utc).strftime("bedrock-server-%Y%m%dT%H%M%S%fZ")
    directory = home / "evidence" / run
    directory.mkdir(parents=True)
    if request_path:
        write_json(request_path, dict(request, run=run))
    log = directory / "server.log"
    receipt = dict(run=run, scenario=title, platform=LABEL, case=case, seed=seed,
                   bundle_sha256=bundle, **execution, **reference)

    def report_running():
        publish("running", "Simulated players are exercising a disposable Bedrock Dedicated Server world.", **receipt)

    minimum = MIXED_PLAY_SECONDS if case == MIXED else SECONDS
    try:
        if linux:
            publish("starting", "Waiting for a shared Linux benchmark slot.", **receipt)
            code = gameplay.run_linux(home, linux, bundle, case, seed, minimum, log, on_admitted=report_running)
        else:
            report_running()
            code = run_remote(home, bundle, case, seed, log)
        if code == gameplay.WORKER_UNAVAILABLE:
            raise gameplay.WorkerUnavailable(f"The {execution['worker']} SSH connection is unavailable")
        output = log.read_text(errors="replace")
        proof = verified_play(output, case, seed) if not code else None
        if proof:
            reason = play_reason(proof)
            receipt["gameplay_evidence"] = proof
            status = "passed"
        else:
            reason = f"{title} did not verify all gameplay outcomes and a clean shutdown. See {run}/server.log."
            status = "blocked"
        failure = re.search(r"MUSHROOM_TEST_FAIL (.+)$", output, re.M)
        if failure:
            try:
                details = json.loads(failure[1])
            except ValueError:
                assertion = failure[1].removeprefix("Error: ").partition(" {")[0].rstrip(".")
                reason = f"{title} blocked during server preflight. {assertion}."
            else:
                if isinstance(details, dict):
                    status = "failed"
                    first_error = str(details.get("error", "")).partition(" {")[0].rstrip(".")
                    if first_error:
                        reason = f"{title} failed during {details.get('phase', 'play')}. {first_error}."
    except gameplay.WorkerUnavailable as error:
        # No server ran. Leave a directed request and the regular rotation eligible for retry.
        retry_at = time.time() + error.retry_seconds
        write_json(rotation_path, dict(rotation, retry_at=retry_at, reason=str(error)))
        deferred = publish("cooldown", str(error), retry_at=retry_at, **receipt)
        write_json(directory / "deferred.json", deferred)
        return
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        status, reason = "blocked", f"Background Bedrock worker could not finish ({type(error).__name__})."
    result = publish(status, reason, **receipt)
    write_json(directory / "result.json", result)
    if request_path:
        write_json(request_path, dict(request, run=run, finished=True))
    if status == "passed" and request_path is None:
        passes[case] = passes.get(case, 0) + 1
    if history is not None:
        if status in ("passed", "failed"):
            history["samples"].append(dict(at=now, case=case, seed=seed,
                                           outcome="pass" if status == "passed" else "fail",
                                           category=failure_signature(reason) if status == "failed" else None))
        rotation["novelty"] = history
    write_json(rotation_path, dict(rotation, next=index + int(request_path is None), reason=reason,
                                  bundle_sha256=bundle, passes=passes,
                                  retry_at=time.time() + 60 if status == "blocked" else 0))


def main():
    home = Path(__file__).resolve().parent
    with (home / "runner.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        if sys.platform == "darwin":
            # An idle Mac sleeps mid-check and drops the worker's SSH session.
            # The assertion ends with this process.
            subprocess.Popen(["/usr/bin/caffeinate", "-is", "-w", str(os.getpid())])
        tick(home)


if __name__ == "__main__":
    main()
