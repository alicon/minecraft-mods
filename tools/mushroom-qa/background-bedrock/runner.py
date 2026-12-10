"""Run one scheduled background Bedrock case on a fleet worker."""

from contextlib import closing
from datetime import datetime, timezone
import fcntl
import json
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
MIXED_PLAY_SECONDS = 150
MIXED_TITLE = "Survival companion expedition circuit"
MIXED_CASES = {"survival-feed", "owner-walk", "guest-walk", "fetch", "sleep-flight"}


def read_json(path):
    return json.loads(path.read_text()) if path.is_file() else {}


def write_json(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as output:
        json.dump(data, output, indent=2)
        output.write("\n")
    Path(output.name).replace(path)


def verified_play(log, case, seed):
    build = next((json.loads(line.removeprefix("MUSHROOM_PLAY_BUILD ")) for line in log.splitlines()
                  if line.startswith("MUSHROOM_PLAY_BUILD ")), {})
    elapsed = re.search(r"^MUSHROOM_PLAY_OBSERVED_SECONDS (\d+(?:\.\d+)?)$", log, re.M)
    results = set(re.findall(r'MUSHROOM_PLAY_RESULT .*"case"\s*:\s*"([^"]+)"', log))
    minimum = MIXED_PLAY_SECONDS if case == MIXED else SECONDS
    logged_case = None if case == MIXED else case
    goals = MIXED_CASES if case == MIXED else {case}
    return (build.get("case") == logged_case and build.get("seed") == seed
            and elapsed is not None and float(elapsed[1]) >= minimum
            and goals.issubset(results)
            and "MUSHROOM_PLAY_PASS " in log and "Quit correctly" in log)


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


def tick_rejoin(home, revision, rotation_path, rotation, now, publish):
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
    publish("running", "Checking two visits to a fresh disposable Bedrock server.", **details)
    try:
        passed = rejoin.run(home, revision, directory)
        reason = ("Both visits loaded terrain and the server confirmed both spawns and disconnects."
                  if passed else "The rejoin smoke lacked complete client and server evidence.")
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        passed = False
        reason = f"The rejoin worker could not finish ({type(error).__name__})."
    if passed:
        rotation["rejoin_next_at"] = now + rejoin.CADENCE
        write_json(rotation_path, rotation)
    result = publish("passed" if passed else "blocked", reason,
                     next_at=datetime.fromtimestamp(rotation["rejoin_next_at"], timezone.utc).isoformat(),
                     **details)
    write_json(directory / "result.json", result)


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
        tick_rejoin(home, revision, rotation_path, rotation, now, publish)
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
    passes = rotation.get("passes", {}) if rotation.get("bundle_sha256") == bundle else {}
    cases = [item for item in CASES if passes.get(item[0], 0) < 5]
    case, title = (cases[index % len(cases)] if cases and index % 3 != 2 else (MIXED, MIXED_TITLE))
    request_path, request = pending_incident(home, bundle)
    reference = {"incident_id": request_path.stem} if request_path else {}
    if request_path is None:
        request_path, request = pending_scenario(home, bundle)
        if request_path:
            reference = {"assignment_id": request_path.stem, "scenario_id": request["scenario_id"]}
    if request_path:
        case, seed = request["case"], request["seed"]
        title = MIXED_TITLE if case == MIXED else dict(CASES)[case]
    run = datetime.now(timezone.utc).strftime("bedrock-server-%Y%m%dT%H%M%S%fZ")
    directory = home / "evidence" / run
    directory.mkdir(parents=True)
    if request_path:
        write_json(request_path, dict(request, run=run))
    log = directory / "server.log"
    receipt = dict(run=run, scenario=title, platform=LABEL, case=case, seed=seed,
                   bundle_sha256=bundle, **execution, **reference)
    publish("running", "Simulated players are exercising a disposable Bedrock Dedicated Server world.",
            **receipt)
    minimum = MIXED_PLAY_SECONDS if case == MIXED else SECONDS
    try:
        if linux:
            code = gameplay.run_linux(home, linux, bundle, case, seed, minimum, log)
        else:
            code = run_remote(home, bundle, case, seed, log)
        if code == gameplay.WORKER_UNAVAILABLE:
            raise gameplay.WorkerUnavailable(f"The {execution['worker']} SSH connection is unavailable")
        output = log.read_text(errors="replace")
        passed = not code and verified_play(output, case, seed)
        reason = (f"{title} passed with {minimum}+ seconds of simulated play and clean shutdown."
                  if passed else f"{title} did not verify a complete server run. See {run}/server.log.")
        status = "passed" if passed else "blocked"
        failure = re.search(r"MUSHROOM_TEST_FAIL (.+)$", output, re.M)
        if not passed and failure:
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
        retry_at = time.time() + gameplay.RETRY_SECONDS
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
    if status == "passed" and case != MIXED:
        passes[case] = passes.get(case, 0) + 1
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
        tick(home)


if __name__ == "__main__":
    main()
