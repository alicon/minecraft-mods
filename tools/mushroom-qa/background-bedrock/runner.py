"""Run one background Bedrock gameplay case on Dad's Beast WSL."""

from datetime import datetime, timezone
import fcntl
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

CASES = (
    ("owner-walk", "Survival companion follow"),
    ("guest-walk", "Guest interference and owner follow"),
    ("survival-feed", "Survival feeding and inventory consumption"),
    ("fetch", "Fetch and return"),
)
LABEL = "Windows · Bedrock server"
SECONDS = 45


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
    return (build.get("case") == case and build.get("seed") == seed
            and elapsed is not None and float(elapsed[1]) >= SECONDS
            and bool(re.search(r"MUSHROOM_PLAY_RESULT .*[\"']case[\"']\s*:\s*[\"']" + re.escape(case) + r"[\"']", log))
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


def tick(home):
    state_path = home / "status.json"
    rotation_path = home / "rotation.json"

    def publish(status, reason, **details):
        data = dict(status=status, reason=reason, observed_at=datetime.now(timezone.utc).isoformat(), **details)
        write_json(state_path, data)
        return data

    if (home / "paused").exists():
        publish("paused", "The background Bedrock gameplay runner is paused.")
        return
    rotation = read_json(rotation_path)
    if time.time() < rotation.get("retry_at", 0):
        publish("cooldown", rotation["reason"], retry_at=rotation["retry_at"])
        return
    index = rotation.get("next", 0)
    case, title = CASES[index % len(CASES)]
    seed = (119 + index) % 1_000_000_000
    run = datetime.now(timezone.utc).strftime("bedrock-server-%Y%m%dT%H%M%S%fZ")
    directory = home / "evidence" / run
    directory.mkdir(parents=True)
    bundle = read_json(home / "config.json")["bundle_sha256"]
    log = directory / "server.log"
    publish("running", "Simulated players are exercising a disposable Bedrock Dedicated Server world.",
            run=run, scenario=title)
    try:
        code = run_remote(home, bundle, case, seed, log)
        output = log.read_text(errors="replace")
        passed = not code and verified_play(output, case, seed)
        reason = (f"{title} passed with {SECONDS}+ seconds of simulated play and clean shutdown."
                  if passed else f"{title} did not verify a complete server run. See {run}/server.log.")
        status = "passed" if passed else "blocked"
        failure = re.search(r"MUSHROOM_TEST_FAIL (\{.*\})$", output, re.M)
        if not passed and failure:
            status = "failed"
            details = json.loads(failure[1])
            first_error = str(details.get("error", "")).partition(" {")[0].rstrip(".")
            if first_error:
                reason = f"{title} failed during {details.get('phase', 'play')}. {first_error}."
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        status, reason = "blocked", f"Background Bedrock worker could not finish ({type(error).__name__})."
    result = publish(status, reason, run=run, scenario=title,
                     platform=LABEL, case=case, seed=seed, bundle_sha256=bundle)
    write_json(directory / "result.json", result)
    write_json(rotation_path, {"next":index + 1, "reason":reason,
                               "retry_at":time.time() + 60 if status == "blocked" else 0})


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
