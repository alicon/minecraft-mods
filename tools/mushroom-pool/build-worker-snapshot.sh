#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
    echo 'Usage: sh tools/mushroom-pool/build-worker-snapshot.sh REVISION OUTPUT_DIRECTORY' >&2
    exit 2
fi

commit=$(git rev-parse --verify "$1^{commit}")
revision=$(git rev-parse --short "$commit")
destination=$(cd "$2" && pwd -P)
target="$destination/expedition-$revision.zip"
pending=$(mktemp "$destination/.expedition-$revision.XXXXXXXX")
trap 'rm -f "$pending"' EXIT

git archive --format=zip --output="$pending" "$commit"
python3 - "$pending" <<'PY'
import sys
import zipfile

required = {
    'gradlew', 'gradlew.bat', 'scripts/run-mushroom-java-survival.sh',
    'tools/playtest-harness/src/expedition-recovery.mjs',
}
with zipfile.ZipFile(sys.argv[1]) as archive:
    missing = sorted(required - set(archive.namelist()))
    if missing:
        raise SystemExit('Worker archive is missing repo-root entries: ' + ', '.join(missing))
    corruption = archive.testzip()
    if corruption:
        raise SystemExit('Worker archive failed its integrity check: ' + corruption)
PY

if ! ln "$pending" "$target" 2>/dev/null && ! cmp -s "$pending" "$target"; then
    echo "Cannot publish worker archive at $target" >&2
    exit 1
fi
printf '%s\n' "$target"
