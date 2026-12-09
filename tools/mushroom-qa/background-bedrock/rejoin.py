"""Run the scheduled headless BDS check on the existing Linux QA worker."""

import json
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

# The smoke runner checks the two spawn/disconnect pairs and server shutdown.
# Forward the CLI report separately so the controller can persist it verbatim.
RUN = """
set -eu
cd "$1"
evidence=$(mktemp -d)
trap 'rm -rf -- "$evidence"' EXIT
printf 'Bedrock QA worker: %s\n' "$(hostname)" >&2
printf '%s  %s\n' "$2" "$3" | sha256sum --check --status
status=0
env -u MUSHROOM_BEDROCK_SERVER_PREFIX BEDROCK_VISIT_BIN="$PWD/bedrock-visit" \
    timeout --kill-after=15s 410s python3 -u scripts/smoke-bedrock-headless.py \
    "$3" --artifacts-dir "$evidence" >&2 || status=$?
for report in "$evidence"/bedrock-rejoin-*/report.json; do
    if [ -f "$report" ]; then cat "$report"; fi
done
exit "$status"
"""


def linux_worker(home):
    pool = home.parent / "dads-beast"
    sys.path.insert(0, str(pool))
    from linux_benchmark import LinuxBenchmark
    return LinuxBenchmark(json.loads((pool / "pool-config.json").read_text())["linux_benchmark"])


def run(home, revision, directory):
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("Expected an exact Bedrock rejoin source revision")
    worker = linux_worker(home)
    root = worker.root / CASE
    arguments = ("bash", "-c", RUN, CASE, root / revision, ARCHIVE_SHA256, root / ARCHIVE)
    with (directory / "server.log").open("wb") as log, (directory / ".report").open("wb") as report:
        result = subprocess.run([*worker.ssh, shlex.join(map(str, arguments))],
                                stdout=report, stderr=log, timeout=440, check=False)
    staged = directory / ".report"
    if staged.stat().st_size:
        # Parse before publishing so the scheduler cannot attest to a truncated transfer.
        value = json.loads(staged.read_text())
        staged.replace(directory / "report.json")
    else:
        staged.unlink()
        value = {}
    target = value.get("target", {})
    return (result.returncode == 0 and value.get("ok") is True and value.get("complete") is True
            and value.get("scenario") == CASE and value.get("platform") == "linux"
            and isinstance(target.get("bdsPort"), str) and set(target) == {"bdsPort"}
            and [(case.get("name"), case.get("status")) for case in value.get("cases", [])]
            == [("join", "passed"), ("rejoin", "passed")])
