#!/bin/sh
# Run a skill dojo session on the Linux bench, staged like a Linux benchmark job (#301).
# usage: linux-dojo.sh REVISION DRILL TRIES [extra dojo.py args...]
set -eu
REV=$1; DRILL=$2; TRIES=$3; shift 3
case "$REV" in ''|*[!0-9a-f]*) exit 2 ;; esac
[ "$(printf '%s' "$REV" | wc -c)" -eq 40 ] || exit 2
case "$DRILL" in ''|*[!a-z-]*) exit 2 ;; esac
case "$TRIES" in ''|*[!0-9]*) exit 2 ;; esac
[ "$TRIES" -gt 0 ] || exit 2
Q="${MUSHROOM_QA_HOME:-$HOME/.local/share/MushroomQA}"
B=$Q/bench
SRC=$B/runtime/$REV/source
MANIFEST=$B/runtime/$REV/runtime.json
python3 -c 'import json,sys; assert sys.argv[2] in json.load(open(sys.argv[1]))["drills"]'   "$SRC/tools/playtest-harness/src/dojo-curriculum.json" "$DRILL"
mkdir -p "$Q/dojo-work"
WORK=$(mktemp -d "$Q/dojo-work/$DRILL.XXXXXXXX")
mkdir -p "$WORK/scripts" "$WORK/tools" "$WORK/run" "$Q/dojo/$DRILL"
cp "$SRC/scripts/run-mushroom-java-survival.sh" "$WORK/scripts/"
cp -a "$SRC/tools/playtest-harness" "$WORK/tools/"
cp -a "$SRC/tools/mushroom-dojo" "$WORK/tools/"
if [ -f "$SRC/tools/mushroom-bench/postmortem.py" ]; then
  mkdir -p "$WORK/tools/mushroom-bench"
  for module in postmortem fixtures contact_sheet skill_chunks; do
    # Older exact revisions predate the contact sheet and skill sequence modules.
    file="$SRC/tools/mushroom-bench/$module.py"
    if [ -f "$file" ]; then cp "$file" "$WORK/tools/mushroom-bench/"; fi
  done
fi
printf '#!/bin/sh\nexec /usr/bin/python3 "$MUSHROOM_LINUX_RUNNER" "$MUSHROOM_LINUX_MANIFEST" "$@"\n' > "$WORK/gradlew"
chmod 700 "$WORK/gradlew"
RUNDIR=$(python3 -c 'import sys; sys.path.insert(0, sys.argv[1]); import linux_job; print(linux_job.RUN_DIRECTORY)' \
  "$B/runner/tools/mushroom-bench")
mkdir -p "$WORK/$RUNDIR"
cp "$SRC/$RUNDIR/eula.txt" "$WORK/$RUNDIR/"
export MUSHROOM_LINUX_MANIFEST=$MANIFEST
export MUSHROOM_LINUX_RUNNER=$B/runner/tools/mushroom-bench/linux_client.py
export MUSHROOM_LINUX_HEAP_MIB=2048
MUSHROOM_EXPEDITION_NODE=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["node"])' "$MANIFEST")
BRIDGE=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["bridge"])' "$MANIFEST")
export MUSHROOM_EXPEDITION_NODE
export MUSHROOM_EXPEDITION_REVISION=$REV MUSHROOM_EXPEDITION_LANE=Linux MUSHROOM_EXPEDITION_POLICY=rules
export MUSHROOM_EXPEDITION_CHAT_DEBUG="${MUSHROOM_EXPEDITION_CHAT_DEBUG:-1}" MUSHROOM_EXPEDITION_SPAWN_RADIUS=0
export PATH=$(dirname "$MUSHROOM_EXPEDITION_NODE"):$PATH
cd "$WORK"
exec /usr/bin/xvfb-run -a -s '-screen 0 1280x720x24 -nolisten tcp' \
  python3 -u tools/mushroom-dojo/dojo.py run --state "$Q/dojo/$DRILL" --drill "$DRILL" --tries "$TRIES" \
  --sessions 1 --port 47401 --jar "$BRIDGE" "$@"
