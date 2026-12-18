#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  echo "Usage: sh scripts/run-mushroom-java-survival.sh PATH_TO_MC_AGENT_JAR" >&2
  exit 2
fi

case "$1" in
  /*) expedition_jar=$1 ;;
  *) expedition_jar="$PWD/$1" ;;
esac
if [ ! -f "$expedition_jar" ]; then
  echo "Minecraft agent JAR was not found: $expedition_jar" >&2
  exit 2
fi
expedition_node=${MUSHROOM_EXPEDITION_NODE:-node}
command -v "$expedition_node" >/dev/null
export MUSHROOM_EXPEDITION_LIVE_VIEW="${MUSHROOM_EXPEDITION_LIVE_VIEW:-1}"
export MUSHROOM_EXPEDITION_STAGE="${MUSHROOM_EXPEDITION_STAGE:-adoption}"
export MUSHROOM_EXPEDITION_SMOOTH_LOOK="${MUSHROOM_EXPEDITION_SMOOTH_LOOK:-1}"
case "$MUSHROOM_EXPEDITION_STAGE" in
  assisted|adoption|stone|iron|nether|nether-powder|stronghold|expedition|reunion|end-kit|defense|feeding|noelle-play|ridge-tunnel|ridge-detour|portal|portal-cast|nether-supplies|nether-distant-supplies|ender-supplies|shelter|dugout-night|field-sleep|camp-return|scouted-trail|equipment|end-entry|generated-end-entry|end-camp|end-camp-route|end-crystal|generated-end-crystals|end-return|eye-route|stronghold-approach|quarry-tools|quarry-iron|quarry-care|quarry-wake|dojo|strip-mining|cave-expedition|forest-fire|deep-dive|prepared-smelt|prepared-craft|prepared-nether-portal|prepared-iron-vein|prepared-iron-field|prepared-adoption|prepared-starter-gather|prepared-portal-bank|prepared-fortress|prepared-end-kit|prepared-stronghold|prepared-end-portal|prepared-end-camp|prepared-end-arena) ;;
  *) echo "Unknown MUSHROOM_EXPEDITION_STAGE: $MUSHROOM_EXPEDITION_STAGE" >&2; exit 2 ;;
esac

cd "$(dirname "$0")/.."
expedition_bench_tools=tools/mushroom-bench
if [ -n "${MUSHROOM_LINUX_MANIFEST:-}" ]; then
  # The Linux workspace uses the tools in its own exact runtime snapshot.
  expedition_bench_tools="${MUSHROOM_LINUX_MANIFEST%/*}/source/tools/mushroom-bench"
fi
if [ "$(uname -s)" = Darwin ]; then
  expedition_background="$HOME/Library/Application Support/MushroomQA/mac-runtime/mushroom-background.jar"
  case "${JAVA_TOOL_OPTIONS:-}" in
    *mushroom-background.jar*) ;;
    *)
      if [ -r "$expedition_background" ]; then
        export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:+$JAVA_TOOL_OPTIONS }--add-exports=java.base/jdk.internal.org.objectweb.asm=ALL-UNNAMED -javaagent:\"$expedition_background\""
      fi
      ;;
  esac
fi
if [ "$MUSHROOM_EXPEDITION_STAGE" = assisted ]; then
  case "${MUSHROOM_EXPEDITION_ASSISTED_DRIVER:-}" in
    /*) [ -f "$MUSHROOM_EXPEDITION_ASSISTED_DRIVER" ] || exit 2 ;;
    *) echo "Set MUSHROOM_EXPEDITION_ASSISTED_DRIVER to an absolute job script path" >&2; exit 2 ;;
  esac
  if [ ! -f "${MUSHROOM_EXPEDITION_RESTORE_MANIFEST:-}" ]; then
    echo "An assisted job requires a closed save manifest." >&2
    exit 2
  fi
  export MUSHROOM_EXPEDITION_CHECKPOINTS=0
fi
if [ -z "${MUSHROOM_EXPEDITION_RECOVER_OWNER:-}" ] && [ "${MUSHROOM_EXPEDITION_SIDE_TRIP:-0}" = 1 ]; then
  export MUSHROOM_EXPEDITION_RECOVER_OWNER=1
elif [ -z "${MUSHROOM_EXPEDITION_RECOVER_OWNER:-}" ] && [ "${MUSHROOM_EXPEDITION_CHECKPOINTS:-0}" = 1 ] \
  && [ "$MUSHROOM_EXPEDITION_STAGE" = expedition ] \
  && [ -z "${MUSHROOM_EXPEDITION_RECOVERY_DRILL:-${MUSHROOM_EXPEDITION_CHECKPOINT_DRILL:-}}" ]; then
  export MUSHROOM_EXPEDITION_RECOVER_OWNER=1
fi
if [ "${MUSHROOM_EXPEDITION_CHECKPOINTS:-0}" = 1 ] && [ "${MUSHROOM_EXPEDITION_CHECKPOINT_CHILD:-0}" != 1 ]; then
  case "$MUSHROOM_EXPEDITION_STAGE" in
    stone|iron|nether|nether-powder|stronghold|expedition) ;;
    *) echo "Campaign checkpoints require a stage that continues after adoption" >&2; exit 2 ;;
  esac
  exec "$expedition_node" tools/playtest-harness/src/expedition-recovery.mjs "$expedition_jar"
fi
mkdir -p build/playtest-reports
expedition_reports=$(pwd -P)/build/playtest-reports
expedition_qa_home="$HOME/Library/Application Support/MushroomQA"
if [ "$(uname -s)" = Darwin ] && [ -d "$expedition_qa_home/meta-supervisor" ] \
  && [ "${MUSHROOM_EXPEDITION_SURVIVAL_PILOT:-0}" != 1 ]; then
  export MUSHROOM_EXPEDITION_RECOVERY_INBOX="${MUSHROOM_EXPEDITION_RECOVERY_INBOX:-$expedition_qa_home/meta-supervisor/survival-repairs}"
fi
if [ -n "${MUSHROOM_EXPEDITION_REPORT_ROOT:-}" ]; then
  case "$MUSHROOM_EXPEDITION_REPORT_ROOT" in
    /*) expedition_reports="$MUSHROOM_EXPEDITION_REPORT_ROOT" ;;
    *) echo "The expedition report root must be an absolute path." >&2; exit 2 ;;
  esac
  mkdir -p "$expedition_reports"
  expedition_report=$(mktemp -d "$expedition_reports/expedition-survival.XXXXXX")
  if [ "$expedition_reports" != "$(pwd -P)/build/playtest-reports" ]; then
    pwd -P > "$expedition_report/source-root"
    ln -s "$expedition_report" "$(pwd -P)/build/playtest-reports/${expedition_report##*/}"
  fi
elif [ "$(uname -s)" = Darwin ] && [ "${MUSHROOM_EXPEDITION_CHECKPOINTS:-0}" != 1 ] &&
  [ -d "$expedition_qa_home/multiverse" ]; then
  # A background sampler may be unable to traverse a checkout in Documents.
  mkdir -p "$expedition_qa_home/mac-java-reports"
  expedition_report=$(mktemp -d "$expedition_qa_home/mac-java-reports/expedition-survival.XXXXXX")
  pwd -P > "$expedition_report/source-root"
  ln -s "$expedition_report" "$expedition_reports/${expedition_report##*/}"
else
  expedition_report=$(mktemp -d "$expedition_reports/expedition-survival.XXXXXX")
fi
echo "$expedition_report"
touch "$expedition_report/start"
expedition_archive_revision='$Format:%H$'
case "$expedition_archive_revision" in
  ''|*[!0-9a-f]*) ;; # Git leaves the marker literal in a checkout.
  *) printf 'Revision %s\n' "$expedition_archive_revision" > "$expedition_report/source-build.txt" ;;
esac
if [ ! -f "$expedition_report/source-build.txt" ] && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  {
    git log -1 --format='Revision %H'
    git status --short --untracked-files=all -- mods/mushroom-the-yorkie/src mods/mushroom-the-yorkie/build.gradle \
      tools/playtest-harness/src scripts/run-mushroom-java-survival.sh
    if [ -n "${MUSHROOM_EXPEDITION_BARITONE_JAR:-}" ]; then
      git status --short --untracked-files=all -- mods/playtest-bridge
    fi
  } > "$expedition_report/source-build.txt"
fi
set --
if [ "$MUSHROOM_EXPEDITION_STAGE" = feeding ]; then
  if [ -f tools/playtest-harness/fixtures/java-feeding-isolation.json ]; then
    set -- --init-script scripts/mushroom-feeding-config.init.gradle
  fi
  feeding_fixture=mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest/java/dev/alicon/mushroomyorkie/entity/ExpeditionFeedingClientScenario.java
  feeding_revision=
  case "$expedition_archive_revision" in
    ''|*[!0-9a-f]*) ;;
    *) feeding_revision=$expedition_archive_revision ;;
  esac
  if [ -z "$feeding_revision" ] && git rev-parse --is-inside-work-tree >/dev/null 2>&1 \
    && [ -z "$(git status --porcelain -- "$feeding_fixture")" ]; then
    feeding_revision=$(git rev-parse HEAD)
  fi
  if [ -n "$feeding_revision" ]; then
    feeding_digest=$(shasum -a 256 "$feeding_fixture")
    printf '%s %s\n' "$feeding_revision" "${feeding_digest%% *}" > "$expedition_report/feeding-fixture-build"
  fi
fi
if [ -n "${MUSHROOM_EXPEDITION_BARITONE_JAR:-}${MUSHROOM_EXPEDITION_BARITONE_PORT:-}" ]; then
  case "${MUSHROOM_EXPEDITION_BARITONE_JAR:-}" in
    /*) [ -r "$MUSHROOM_EXPEDITION_BARITONE_JAR" ] || exit 2 ;;
    *) echo "Set MUSHROOM_EXPEDITION_BARITONE_JAR to the absolute path of the pinned Fabric JAR." >&2; exit 2 ;;
  esac
  case "${MUSHROOM_EXPEDITION_BARITONE_PORT:-}" in
    ''|*[!0-9]*) echo "Set MUSHROOM_EXPEDITION_BARITONE_PORT to a dedicated loopback port." >&2; exit 2 ;;
  esac
  case "${MUSHROOM_EXPEDITION_BRIDGE_PORT:-}" in
    ''|*[!0-9]*) echo "Set MUSHROOM_EXPEDITION_BRIDGE_PORT for mc-agent when enabling Baritone." >&2; exit 2 ;;
  esac
  if [ "$MUSHROOM_EXPEDITION_BARITONE_PORT" -eq "$MUSHROOM_EXPEDITION_BRIDGE_PORT" ]; then
    echo "The Baritone bridge needs a different port from mc-agent." >&2
    exit 2
  fi
  set -- "$@" "-Pyorkie_expedition_baritone_jar=$MUSHROOM_EXPEDITION_BARITONE_JAR" \
    "-Pyorkie_expedition_baritone_bridge_port=$MUSHROOM_EXPEDITION_BARITONE_PORT"
fi
export MUSHROOM_EXPEDITION_STATUS="$expedition_report/status"
export MUSHROOM_EXPEDITION_SEED="${MUSHROOM_EXPEDITION_SEED:-1}"
export MUSHROOM_EXPEDITION_SPAWN_RADIUS="${MUSHROOM_EXPEDITION_SPAWN_RADIUS:-0}"
if [ "$MUSHROOM_EXPEDITION_STAGE" = assisted ]; then
  expedition_mode=assisted
  printf 'mode=assisted\nstage=assisted\n' > "$expedition_report/campaign-launch"
else
  expedition_mode=fresh
  if [ -n "${MUSHROOM_EXPEDITION_RESTORE_MANIFEST:-}" ]; then
    expedition_mode=restore
  elif [ "$MUSHROOM_EXPEDITION_STAGE" = feeding ] || [ "$MUSHROOM_EXPEDITION_STAGE" = scouted-trail ]; then
    expedition_mode=staged
  fi
  printf 'mode=%s\nstage=%s\nreason=%s\ndrill=%s\n' "$expedition_mode" "$MUSHROOM_EXPEDITION_STAGE" \
    "${MUSHROOM_EXPEDITION_RECOVERY_REASON:-}" "${MUSHROOM_EXPEDITION_RECOVERY_DRILL:-${MUSHROOM_EXPEDITION_CHECKPOINT_DRILL:-}}" \
    > "$expedition_report/campaign-launch"
fi

expedition_chat_debug="${MUSHROOM_EXPEDITION_CHAT_DEBUG:-1}"
printf 'chat_debug=%s\n' "$expedition_chat_debug" >> "$expedition_report/campaign-launch"
if [ "${MUSHROOM_EXPEDITION_WALK_DRIVER:-}" = baritone ]; then
  printf 'walk_driver=baritone\n' >> "$expedition_report/campaign-launch"
fi

expedition_owner="launcher-$$"
expedition_owner_file="$expedition_report/controller-owner"
printf '%s' "$expedition_owner" > "$expedition_owner_file"
./gradlew :mushroom-the-yorkie:runClientGameTest -Pclient_game_tests -Pyorkie_expedition_survival \
  "-Pyorkie_expedition_agent_jar=$expedition_jar" "$@" > "$expedition_report/game.log" 2>&1 &
expedition_client=$!
trap 'kill -TERM "$expedition_client" 2>/dev/null || true' INT TERM

while [ ! -f "$MUSHROOM_EXPEDITION_STATUS" ] && kill -0 "$expedition_client" 2>/dev/null; do
  sleep 1
done
expedition_controller=0
expedition_debug_view=
expedition_deep_record=
expedition_chat=
# The hazard probe verifies the client reflex without sending any controller actions.
if [ -f "$MUSHROOM_EXPEDITION_STATUS" ] && [ "${MUSHROOM_EXPEDITION_HAZARD_PROBE:-0}" != 1 ]; then
  "$expedition_node" tools/playtest-harness/src/expedition-debug-view.mjs "$expedition_report" \
    > "$expedition_report/debug-view.log" 2>&1 &
  expedition_debug_view=$!
  # Deep-dive mode: frames every 1.5 s for the postmortem's contact sheet (MUSHROOM_DEEP_DIVE=0 turns it off).
  if [ "${MUSHROOM_DEEP_DIVE:-1}" != 0 ] && [ "$MUSHROOM_EXPEDITION_LIVE_VIEW" = 1 ] &&
    [ "${MUSHROOM_EXPEDITION_PRIVATE_RUN:-0}" != 1 ] &&
    [ -f "$expedition_bench_tools/deep_record.py" ] &&
    command -v python3 >/dev/null 2>&1; then
    python3 -I "$expedition_bench_tools/deep_record.py" "$expedition_report" > "$expedition_report/deep-record.log" 2>&1 &
    expedition_deep_record=$!
  fi
  if [ "$expedition_chat_debug" != 0 ]; then
    "$expedition_node" tools/playtest-harness/src/expedition-chat-debug.mjs "$expedition_report" \
      > "$expedition_report/chat-debug.log" 2>&1 &
    expedition_chat=$!
  fi
  if [ "$MUSHROOM_EXPEDITION_STAGE" = dojo ]; then
    "$expedition_node" tools/playtest-harness/src/dojo.mjs \
      > "$expedition_report/actions.jsonl" 2> "$expedition_report/controller.log" || expedition_controller=$?
  elif [ "$MUSHROOM_EXPEDITION_STAGE" = assisted ] || [ "${MUSHROOM_EXPEDITION_LIVE:-0}" = 1 ] \
    || [ "${MUSHROOM_EXPEDITION_RECOVER_OWNER:-0}" = 1 ]; then
    MUSHROOM_EXPEDITION_CONTROLLER_OWNER="$expedition_owner" \
      "$expedition_node" tools/playtest-harness/src/expedition-live-controller.mjs || expedition_controller=$?
  else
    # The watcher can append actions while the Survival controller yields the wheel.
    MUSHROOM_EXPEDITION_CONTROLLER_OWNER="$expedition_owner" \
      "$expedition_node" tools/playtest-harness/src/expedition-supplies.mjs \
      >> "$expedition_report/actions.jsonl" 2> "$expedition_report/controller.log" || expedition_controller=$?
  fi
  if [ "$expedition_controller" -ne 0 ] && [ "$(cat "$MUSHROOM_EXPEDITION_STATUS")" = ready ] \
    && [ "$(cat "$expedition_owner_file")" = "$expedition_owner" ]; then
    # A startup error can happen before the controller begins reporting results.
    printf 'failed' > "$expedition_report/controller-failed"
    mv "$expedition_report/controller-failed" "$MUSHROOM_EXPEDITION_STATUS"
  fi
fi
expedition_result=0
wait "$expedition_client" || expedition_result=$?
for child in "$expedition_debug_view" "$expedition_deep_record" "$expedition_chat"; do
  if [ -n "$child" ]; then
    kill "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
done
trap - INT TERM

expedition_screens=mods/mushroom-the-yorkie/build/run/clientGameTest/screenshots
if [ -d "$expedition_screens" ]; then
  mkdir "$expedition_report/screenshots"
  find "$expedition_screens" -type f -name '*expedition-survival-*' -newer "$expedition_report/start" \
    -exec cp {} "$expedition_report/screenshots" \;
fi
expedition_native_status=
if [ -f "$MUSHROOM_EXPEDITION_STATUS" ]; then
  expedition_native_status=$(cat "$MUSHROOM_EXPEDITION_STATUS")
fi
if [ "${MUSHROOM_POSTMORTEM_BENCH:-0}" != 1 ] && [ -s "$expedition_report/actions.jsonl" ] &&
  [ -f "$expedition_bench_tools/postmortem.py" ] && command -v python3 >/dev/null 2>&1; then
  python3 "$expedition_bench_tools/postmortem.py" "$expedition_report" --write \
    > "$expedition_report/postmortem.log" 2>&1 || true
fi
expedition_controller_failed=0
if [ "$expedition_controller" -ne 0 ] && [ "${MUSHROOM_EXPEDITION_LIVE:-0}" != 1 ] \
  && [ "$(cat "$expedition_owner_file")" = "$expedition_owner" ]; then
  expedition_controller_failed=1
fi
if [ "$MUSHROOM_EXPEDITION_STAGE" = assisted ]; then
  if [ ! -f "$expedition_report/assisted-save-closed" ] || [ ! -f "$expedition_report/saved-world/level.dat" ]; then
    echo "The native client did not confirm a closed assisted save. See $expedition_report." >&2
    exit 1
  fi
  printf '[%s] Archive | Preserved the closed Survival save in saved-world.\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$expedition_report/playtest.log"
elif [ "$expedition_result" -ne 0 ] || [ "$expedition_controller_failed" = 1 ] \
  || [ "$expedition_native_status" != finished ]; then
  if [ -f "$expedition_report/contact-sheet.png" ]; then
    printf '[%s] Archive | Failure contact sheet: contact-sheet.png\n' \
      "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$expedition_report/playtest.log"
  fi
  expedition_save='mods/mushroom-the-yorkie/build/run/clientGameTest/saves/Codex Expedition Survival'
  if [ -f "$expedition_save/level.dat" ] &&
    [ -n "$(find "$expedition_save/level.dat" -newer "$expedition_report/start" -print)" ]; then
    if cp -R "$expedition_save" "$expedition_report/saved-world-copy" &&
        cmp -s "$expedition_save/level.dat" "$expedition_report/saved-world-copy/level.dat" &&
        mv "$expedition_report/saved-world-copy" "$expedition_report/saved-world"; then
      printf '[%s] Archive | Preserved the closed Survival save in saved-world.\n' \
        "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$expedition_report/playtest.log"
    else
      printf '[%s] Archive | Could not verify the copy of the closed Survival save.\n' \
        "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$expedition_report/playtest.log"
    fi
  fi
fi
if [ "$expedition_result" -ne 0 ]; then
  if [ "$MUSHROOM_EXPEDITION_STAGE" != assisted ]; then
    printf '[%s] Verification | The native game test exited with code %s. See game.log.\n' \
      "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$expedition_result" >> "$expedition_report/playtest.log"
  fi
  exit "$expedition_result"
fi
if [ "$expedition_controller_failed" = 1 ]; then
  exit "$expedition_controller"
fi
if [ "$expedition_native_status" != finished ]; then
  echo "The client exited before finishing the expedition. See $expedition_report/game.log" >&2
  exit 1
fi
printf '[%s] Verification | The native game test passed.\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$expedition_report/playtest.log"
