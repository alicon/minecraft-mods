"""Run the scheduled headless BDS check on the existing Linux QA worker."""

import hashlib
from io import BytesIO
import json
import math
import re
import shlex
import subprocess
import sys
from zipfile import BadZipFile, ZipFile

CASE = "bedrock-rejoin"
TITLE = "Headless player join and rejoin"
CADENCE = 6 * 3600
RETRY = 3600
# Mushroom starts following at four blocks in the Bedrock behavior pack.
FOLLOW_START_DISTANCE = 4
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
addon_sha="$5"
set -- "$3" --artifacts-dir "$evidence"
if [ "$mode" = avatar ]; then
    set -- "$@" --avatar-walk
elif [ "$mode" = portal ] || [ "$mode" = pair ]; then
    addon="$evidence/mushroom.mcaddon"
    cat > "$addon"
    printf '%s  %s\n' "$addon_sha" "$addon" | sha256sum --check --status
    if [ "$mode" = pair ]; then
        set -- "$@" --paired-addon "$addon"
    else
        set -- "$@" --companion-travel-addon "$addon"
    fi
fi
status=0
env -u MUSHROOM_BEDROCK_SERVER_PREFIX BEDROCK_VISIT_BIN="$PWD/bedrock-visit" \
    timeout --kill-after=15s 410s python3 -u scripts/smoke-bedrock-headless.py "$@" >&2 || status=$?
if [ "$mode" = avatar ]; then
    set -- "$evidence/avatar-report.json"
elif [ "$mode" = portal ]; then
    set -- "$evidence/portal-owner-rejoin.json"
elif [ "$mode" = pair ]; then
    set -- "$evidence/paired-rejoin.json"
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


def verified_portal_rejoin(visits):
    if not isinstance(visits, list) or len(visits) != 2:
        return False
    identities = []
    for visit in visits:
        try:
            client, server = visit["client"], visit["server"]
            owner, dog = server["ownerId"], server["dogId"]
            distance = server["distance"]
            if (client["route"] != "loopback NetherNet" or not isinstance(owner, str) or not owner
                    or not isinstance(dog, str) or not dog or owner == dog
                    or server["ownerDimension"] != "minecraft:nether"
                    or server["dogDimension"] != "minecraft:nether" or server["sitting"] is not False
                    or server["health"] != 20 or type(distance) not in (int, float) or not 0 <= distance <= FOLLOW_START_DISTANCE):
                return False
        except (KeyError, TypeError):
            return False
        identities.append((owner, dog))
    return identities[0] == identities[1]


def pinned_companion_addon(home, bundle, addon_digest):
    if any(not isinstance(value, str) or not re.fullmatch(r"[a-f0-9]{64}", value)
           for value in (bundle, addon_digest)):
        raise ValueError("Expected pinned Bedrock gameplay bundle and add-on digests")
    contents = (home / f"bundle-{bundle}.zip").read_bytes()
    if hashlib.sha256(contents).hexdigest() != bundle:
        raise ValueError("The installed Bedrock gameplay bundle does not match its pin")
    try:
        with ZipFile(BytesIO(contents)) as archive:
            addon = archive.read("mushroom.mcaddon")
    except (BadZipFile, KeyError) as error:
        raise ValueError("The installed Bedrock gameplay bundle has no usable add-on") from error
    if hashlib.sha256(addon).hexdigest() != addon_digest:
        raise ValueError("The installed Bedrock add-on does not match its pin")
    return addon


def verified_carry(visits):
    """The carry world is independent of the guest walk. Check both clients against its server."""
    first, second = [visit["carry"]["server"] for visit in visits]
    ids = ("owner", "guest", "dog")
    if (not all(isinstance(first[k], str) and first[k] for k in ids)
            or len({first[k] for k in ids}) != 3 or not 0 < first["health"] <= 20
            or any(first[k] != second[k] for k in (*ids, "health"))
            or any(row.get("guestTried") is not True for row in (first, second))
            or not math.isfinite(first["walked"]) or first["walked"] < 2
            or not all(type(row["ticks"]) is int for row in (first, second))
            or first["ticks"] < 20 or second["ticks"] <= 0 or second["followed"] is not True):
        return False
    for visit in visits:
        for role in ("owner", "guest"):
            witness = visit["carry"][role]
            if (witness["dog"] != first["dog"] or len(witness["chunk"]) != 2
                    or any(witness[k] != visit[role][k] for k in ("route", "gameVersion", "protocol", "dimension", "world"))):
                return False
    return True


def verified_pair(visits):
    """Both clients received terrain and moved while the server retained the same family."""
    if not isinstance(visits, list) or len(visits) != 2:
        return False
    try:
        baseline = visits[0]["guest_walk"]
        identities = tuple(baseline[k] for k in ("owner", "guest", "dog"))
        if not all(isinstance(v, str) and v for v in identities) or len(set(identities)) != 3:
            return False
        for i, visit in enumerate(visits):
            for role in ("owner", "guest"):
                client, walk = visit[role], visit[role + "_walk"]
                if (client["route"] != "loopback NetherNet" or not client["gameVersion"]
                        or len(client["chunk"]) != 2 or client["world"] != visits[0]["owner"]["world"]
                        or client["protocol"] != visits[0]["owner"]["protocol"] or client["dimension"] != 0):
                    return False
                if (walk["owner"] != identities[0] or walk["dog"] != identities[2]
                        or walk["rejoined"] is not bool(i) or not 0 < walk["health"] <= 20
                        or (role == "guest" and (walk["guest"] != identities[1] or walk["players"] != 2))):
                    return False
                start, end = walk["start"], walk["end"]
                if not all(math.isfinite(p[axis]) for p in (start, end) for axis in "xyz"):
                    return False
                if end["z"] - start["z"] < 2 or any(abs(end[k] - start[k]) > 0.25 for k in "xy"):
                    return False
        return verified_carry(visits)
    except (KeyError, TypeError, ValueError, OverflowError):
        return False


def run(home, revision, directory, *, avatar_walk=False, companion_bundle=None, paired=False):
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("Expected an exact Bedrock rejoin source revision")
    worker = linux_worker(home)
    root = worker.root / CASE
    if (avatar_walk and companion_bundle is not None) or (paired and companion_bundle is None):
        raise ValueError("Choose one Bedrock smoke mode")
    mode, prefix, addon, addon_digest = "rejoin", "", None, ""
    if avatar_walk:
        mode, prefix = "avatar", "avatar-"
    if companion_bundle is not None:
        mode, prefix = "portal", "portal-"
        if paired:
            mode, prefix = "pair", "pair-"
        addon = pinned_companion_addon(home, *companion_bundle)
        addon_digest = companion_bundle[1]
    arguments = ("bash", "-c", RUN, CASE, root / revision, ARCHIVE_SHA256, root / ARCHIVE, mode, addon_digest)
    staged = directory / f".{prefix}report"
    with (directory / f"{prefix}server.log").open("wb") as log, staged.open("wb") as report:
        result = subprocess.run([*worker.ssh, shlex.join(map(str, arguments))],
                                input=addon, stdout=report, stderr=log, timeout=440, check=False)
    if staged.stat().st_size:
        # Parse before publishing so the scheduler cannot attest to a truncated transfer.
        value = json.loads(staged.read_text())
        staged.replace(directory / f"{prefix}report.json")
    else:
        staged.unlink()
        value = {}
    if paired:
        return result.returncode == 0 and verified_pair(value)
    if avatar_walk:
        return result.returncode == 0 and verified_avatar_walk(value)
    if companion_bundle is not None:
        return result.returncode == 0 and verified_portal_rejoin(value)
    target = value.get("target", {})
    return (result.returncode == 0 and value.get("ok") is True and value.get("complete") is True
            and value.get("scenario") == CASE and value.get("platform") == "linux"
            and isinstance(target.get("bdsPort"), str) and set(target) == {"bdsPort"}
            and [(case.get("name"), case.get("status")) for case in value.get("cases", [])]
            == [("join", "passed"), ("rejoin", "passed")])
