"""Native Mac side trips use the same generated queue and a Mac timing history."""

from contextlib import suppress
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess


def plan(config, runtime):
    value = config.get("mac_adaptive_trips")
    if not isinstance(value, dict):
        return None
    revision = value.get("revision")
    digest = value.get("sha256")
    if not isinstance(revision, str) or not re.fullmatch(r"[a-f0-9]{40}", revision):
        return None
    if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
        return None
    archive = runtime / f"side-trip-expedition-{revision}.zip"
    module = runtime / f"side-quest-queue-{revision}.mjs"
    if not archive.is_file() or not module.is_file():
        return None
    with archive.open("rb") as stream:
        hashed = hashlib.sha256()
        for data in iter(lambda: stream.read(1024 * 1024), b""):
            hashed.update(data)
    if hashed.hexdigest() != digest:
        return None
    return revision


def transact(runtime, revision, action, *args):
    state = runtime / f"mac-side-quest-queue-{revision}.json"
    if not state.is_file():
        state.write_text(json.dumps({"serial": 0, "cases": {}, "active": {},
                                    "tuning": {"scope": 2, "samples": {}}}))
    output = subprocess.check_output([
        str(runtime / "bin/node"), str(runtime / f"side-quest-queue-{revision}.mjs"),
        str(state), action, *(str(arg) for arg in args),
    ], timeout=8, text=True)
    return json.loads(output)


def claim(runtime, revision):
    return transact(runtime, revision, "claim", revision, "-", "1", "adaptive")


def evidence(work):
    for report in sorted(work.glob("build/playtest-reports/expedition-survival.*"), reverse=True):
        with suppress(OSError, ValueError):
            status = (report / "status").read_text().strip()
            timing = json.loads((report / "side-quest-timing.json").read_text())
            log = (report / "playtest.log").read_text()
            if status == "finished" and "Verification | The native game test passed." in log:
                outcome = "passed"
            elif "Result | Run stopped." in log and status == "failed":
                outcome = "failed"
            else:
                continue
            return dict(run=report.name, outcome=outcome, **{
                key: timing[key] for key in ("active_seconds", "elapsed_seconds") if key in timing
            })
    return {"outcome": "unknown"}


def reconcile(runtime, root, ledger):
    running = ledger.get("mac_side_trip")
    if not running:
        return
    try:
        os.kill(running["pid"], 0)
        return
    except ProcessLookupError:
        pass
    rev = running["revision"]
    work = root / f"mushroom-pool-{rev}-client-{running['port']}"
    receipt = evidence(work)
    transact(runtime, rev, "finish", running["token"], receipt["outcome"],
             receipt.get("active_seconds", 0), receipt.get("elapsed_seconds", 0))
    ledger["last_mac_side_trip"] = {**running, **receipt}
    del ledger["mac_side_trip"]
