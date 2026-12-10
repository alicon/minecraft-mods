"""Run a pinned Bedrock companion circuit in an ordinary Linux QA seat."""

from contextlib import nullcontext
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys
from threading import Event
import time

import rejoin

WORKER_UNAVAILABLE = 255  # SSH returned without starting the remote command.
RETRY_SECONDS = 15 * 60
CAPACITY_WAIT_SECONDS = 75
CAPACITY_RETRY_SECONDS = 60


class WorkerUnavailable(Exception):
    """The companion circuit could not start on the worker."""

    retry_seconds = RETRY_SECONDS


class CapacityUnavailable(WorkerUnavailable):
    """No shared benchmark seat admitted the circuit."""

    retry_seconds = CAPACITY_RETRY_SECONDS


RUN = """
set -eu
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
archive="$scratch/bundle.zip"
cat > "$archive"
server="$2"
printf '%s  %s\\n' "$1" "$archive" "$3" "$server" | sha256sum --check
python3 -m zipfile -e "$archive" "$scratch"
shift 3
env -u MUSHROOM_BEDROCK_SERVER_PREFIX timeout --kill-after=15s 270s \
  python3 -u "$scratch/scripts/smoke-mushroom-bedrock.py" "$server" "$scratch/mushroom.mcaddon" "$@"
"""


def run_linux(home, settings, bundle, case, seed, seconds, log, *, on_admitted=None):
    if not re.fullmatch(r"[a-f0-9]{64}", bundle):
        raise ValueError("The Bedrock runner needs a pinned bundle digest.")
    source = Path(settings["source_root"])
    sys.path.insert(0, str(source / "tools/mushroom-bench"))
    try:
        from bench_mix import mix, waiting
        from worker import admit_workers, queue_gate_trials
    except ImportError as error:
        raise WorkerUnavailable("The launchd runner cannot load its installed Linux benchmark helpers") from error

    pool = home.parent / "dads-beast"
    worker = rejoin.linux_worker(home)
    server = worker.root / rejoin.CASE / rejoin.ARCHIVE
    archive = home / f"bundle-{bundle}.zip"
    args = ["--play-seed", seed, "--play-seconds", seconds]
    if case != "mixed":
        args.extend(("--play-case", case))
    command = shlex.join(map(str, ["bash", "-c", RUN, "bedrock-gameplay", bundle, server,
                                   rejoin.ARCHIVE_SHA256, *args]))
    config = json.loads((pool / "pool-config.json").read_text())
    deadline = time.monotonic() + CAPACITY_WAIT_SECONDS
    # On a mixed pool, prevent exploration from borrowing exam seats during admission.
    # The legacy pool's global queue is still checked by admit_workers.
    demand = queue_gate_trials(pool, "linux", 15, Event()) if mix(config, "linux") else nullcontext()
    try:
        with demand:
            while True:
                try:
                    (_, lock), = admit_workers(pool, 1, min(15, max(0, deadline - time.monotonic())),
                                               "linux", defer_to_gate=True, work_type="exam")
                except TimeoutError:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0 or waiting(pool, "linux", "release"):
                        raise
                    time.sleep(min(5, remaining))
                else:
                    break
    except TimeoutError as error:
        raise CapacityUnavailable(str(error)) from error
    with lock:
        if on_admitted is not None:
            on_admitted()
        with archive.open("rb") as payload, log.open("wb") as stream:
            return subprocess.run([*worker.ssh, command], stdin=payload, stdout=stream,
                                  stderr=subprocess.STDOUT, timeout=305, check=False).returncode
