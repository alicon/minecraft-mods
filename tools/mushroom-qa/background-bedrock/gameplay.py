"""Run a pinned Bedrock companion circuit in an ordinary Linux QA seat."""

from contextlib import ExitStack
from pathlib import Path
import re
import shlex
import subprocess
import sys
import time

import rejoin

WORKER_UNAVAILABLE = 255  # SSH returned without starting the remote command.
RETRY_SECONDS = 15 * 60
CAPACITY_WAIT_SECONDS = 75
CAPACITY_RETRY_SECONDS = 60


class WorkerUnavailable(RuntimeError):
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


def run_linux(home, settings, bundle, case, seed, seconds, log, *, on_admitted=None,
              archive_path=None, work_type="exploration", gate_priority=False):
    if not re.fullmatch(r"[a-f0-9]{64}", bundle):
        raise ValueError("The Bedrock runner needs a pinned bundle digest.")
    source = Path(settings["source_root"])
    sys.path.insert(0, str(source / "tools/mushroom-bench"))
    try:
        from bench_mix import request_work
        from worker import admit_workers
    except ImportError as error:
        raise WorkerUnavailable("The launchd runner cannot load its installed Linux benchmark helpers") from error

    pool = home.parent / "dads-beast"
    worker = rejoin.linux_worker(home)
    server = worker.root / rejoin.CASE / rejoin.ARCHIVE
    archive = Path(archive_path) if archive_path is not None else home / f"bundle-{bundle}.zip"
    args = ["--play-seed", seed, "--play-seconds", seconds]
    if case != "mixed":
        args.extend(("--play-case", case))
    command = shlex.join(map(str, ["bash", "-c", RUN, "bedrock-gameplay", bundle, server,
                                   rejoin.ARCHIVE_SHA256, *args]))
    admit_kwargs = {"defer_to_gate": not gate_priority, "work_type": work_type}
    if gate_priority:
        admit_kwargs.update(gate_priority=True, release_smoke=True)
    # A release canary has first claim on a free seat only until admitted.
    with request_work(pool, "linux", "release" if gate_priority else work_type), ExitStack() as pending:
        deadline = time.monotonic() + CAPACITY_WAIT_SECONDS
        while True:
            try:
                (_, lock), = admit_workers(pool, 1, min(15, max(0, deadline - time.monotonic())),
                                           "linux", **admit_kwargs)
            except TimeoutError as error:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise CapacityUnavailable(str(error)) from error
                if work_type == "exploration" and not gate_priority and "bedrock_waiter" not in admit_kwargs:
                    pending.enter_context(request_work(pool, "linux", "bedrock"))
                    admit_kwargs["bedrock_waiter"] = True
                time.sleep(min(5, remaining))
            else:
                break
    with lock:
        if on_admitted is not None:
            on_admitted()
        with archive.open("rb") as payload, log.open("wb") as stream:
            return subprocess.run([*worker.ssh, command], stdin=payload, stdout=stream,
                                  stderr=subprocess.STDOUT, timeout=305, check=False).returncode
