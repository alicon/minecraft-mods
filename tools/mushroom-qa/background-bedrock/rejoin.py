"""Run the scheduled headless BDS check on the existing Linux QA worker."""

import json
import math
import re
import shlex
import subprocess
import sys

CASE = "bedrock-rejoin"
TITLE = "Headless player join and rejoin"
CADENCE = 6 * 3600
RETRY = 3600
WORKER = "dads-beast-linux"
ARCHIVE = "bedrock-server-1.26.70.3.zip"
ARCHIVE_SHA256 = "495b0440c31fe2eb721fe9a3c57144456dda202e70c464fac96dc501670560fb"

# Forward the smoke report separately so the controller can retain the exact server evidence.
RUN = """
set -eu
cd "$1"
evidence=$(mktemp -d)
trap 'rm -rf -- "$evidence"' EXIT
printf 'Bedrock QA worker: %s\n' "$(hostname)" >&2
printf '%s  %s\n' "$2" "$3" | sha256sum --check --status
mode="$4"
set -- "$3" --artifacts-dir "$evidence"
if [ "$mode" = avatar ]; then
    set -- "$@" --avatar-walk
fi
status=0
env -u MUSHROOM_BEDROCK_SERVER_PREFIX BEDROCK_VISIT_BIN="$PWD/bedrock-visit" \
    timeout --kill-after=15s 410s python3 -u scripts/smoke-bedrock-headless.py "$@" >&2 || status=$?
if [ "$mode" = avatar ]; then
    set -- "$evidence/avatar-report.json"
else
    set -- "$evidence"/bedrock-rejoin-*/report.json
fi
for report in "$@"; do
    if [ -f "$report" ]; then cat "$report"; fi
done
exit "$status"
"""


def linux_worker(home):
    pool = home.parent / "dads-beast"
    sys.path.insert(0, str(pool))
    from linux_benchmark import LinuxBenchmark
    return LinuxBenchmark(json.loads((pool / "pool-config.json").read_text())["linux_benchmark"])


def verified_avatar_walk(value):
    try:
        client, server = value["client"], value["server"]
        start, end = server["start"], server["end"]
        coordinates = [point[axis] for point in (start, end) for axis in ("x", "y", "z")]
        if (client["route"] != "loopback NetherNet" or server["player"] != "PicklesBot"
                or not all(type(number) in (int, float) and math.isfinite(number) for number in coordinates)):
            return False
        x, y, z, next_x, next_y, next_z = coordinates
        return abs(next_x - x) < 0.25 and abs(next_y - y) < 0.25 and next_z - z >= 2
    except (KeyError, TypeError, OverflowError):
        return False


def run(home, revision, directory, *, avatar_walk=False):
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("Expected an exact Bedrock rejoin source revision")
    worker = linux_worker(home)
    root = worker.root / CASE
    mode = "avatar" if avatar_walk else "rejoin"
    arguments = ("bash", "-c", RUN, CASE, root / revision, ARCHIVE_SHA256, root / ARCHIVE, mode)
    prefix = "avatar-" if avatar_walk else ""
    staged = directory / f".{prefix}report"
    with (directory / f"{prefix}server.log").open("wb") as log, staged.open("wb") as report:
        result = subprocess.run([*worker.ssh, shlex.join(map(str, arguments))],
                                stdout=report, stderr=log, timeout=440, check=False)
    if staged.stat().st_size:
        # Parse before publishing so the scheduler cannot attest to a truncated transfer.
        value = json.loads(staged.read_text())
        staged.replace(directory / f"{prefix}report.json")
    else:
        staged.unlink()
        value = {}
    if avatar_walk:
        return result.returncode == 0 and verified_avatar_walk(value)
    target = value.get("target", {})
    return (result.returncode == 0 and value.get("ok") is True and value.get("complete") is True
            and value.get("scenario") == CASE and value.get("platform") == "linux"
            and isinstance(target.get("bdsPort"), str) and set(target) == {"bdsPort"}
            and [(case.get("name"), case.get("status")) for case in value.get("cases", [])]
            == [("join", "passed"), ("rejoin", "passed")])
