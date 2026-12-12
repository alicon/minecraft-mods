#!/usr/bin/env bash
set -euo pipefail

run=${SSH_ORIGINAL_COMMAND:-${1:-}}
discovery_available() {
    local listeners
    listeners=$(ss -Hlun 'sport = :7551') || return 2
    [[ -z $listeners ]]
}

if [[ $run == probe-discovery ]]; then
    if discovery_available; then
        echo SWITCH_DISCOVERY_AVAILABLE
    elif [[ $? == 1 ]]; then
        echo SWITCH_DISCOVERY_OCCUPIED
    else
        exit 2
    fi
    exit
fi
# Older launchers request the reviewed template without a payload.
# A pinned launch must finish installing its exact pack before BDS starts.
addon=""
if [[ $run =~ ^([^@]+)@([0-9a-f]{64})@([1-9][0-9]{0,7})$ ]]; then
    run=${BASH_REMATCH[1]}
    addon=${BASH_REMATCH[2]}
    length=${BASH_REMATCH[3]}
fi
run_pattern='^supervised-(causeway(-candidate)?|companion-(feed|stay|rescue))-[0-9]{8}T[0-9]{12}Z(-s[0-9]{1,9})?$'
if [[ ! $run =~ $run_pattern ]]; then
    echo 'Expected a generated disposable causeway run ID.' >&2
    exit 2
fi
root="$HOME/.local/share/MushroomQA/switch-lane"
template="$root/causeway-template"
case_id=""
if [[ $run == supervised-companion-* ]]; then
    case_id=${run#supervised-companion-}
    case_id=${case_id%%-*}
    template="$root/causeway-candidate-template"
elif [[ $run == supervised-causeway-candidate-* ]]; then
    template="$root/causeway-candidate-template"
fi
if [[ ! -e "$template/worlds" ]]; then
    echo "Missing the reviewed causeway template at $template." >&2
    exit 2
fi
mkdir -p "$root/runs" "$root/reclaim"
exec 9>"$root/server.lock"
if ! flock -n 9; then
    echo 'Another owner is running the disposable causeway server.' >&2
    exit 2
fi
if ! discovery_available; then
    echo 'The guest NetherNet discovery socket on UDP 7551 is unavailable.' >&2
    exit 2
fi

# Retain the newest eight world copies. The Mac keeps the physical evidence
# and server log for every dispatch, even after these scratch copies expire.
mapfile -t old_runs < <(
    find "$root/runs" -mindepth 2 -maxdepth 2 -type f -name .lane-copy -printf '%T@ %P\n' |
        while IFS=' ' read -r copied_at marker; do
            previous=${marker%/.lane-copy}
            if [[ $previous =~ $run_pattern ]]; then
                printf '%s %s\n' "$copied_at" "$previous"
            fi
        done | sort -k1,1nr | cut -d' ' -f2-
)
for previous in "${old_runs[@]:7}"; do
    if [[ $previous =~ $run_pattern && -f "$root/runs/$previous/.lane-copy" ]]; then
        mv "$root/runs/$previous" "$root/reclaim/$previous"
        rm -rf -- "$root/reclaim/$previous"
    fi
done

directory="$root/runs/$run"
mkdir "$directory"
touch "$directory/.lane-copy"
cp -a "$template/." "$directory/"
cd "$directory"
if [[ -n $addon ]]; then
    timeout 20s python3 -I "$root/lane_addon.py" "$addon" "$length"
fi
if [[ -n $case_id ]]; then
    if [[ $run =~ -s([0-9]{1,9})$ ]]; then
        seed=${BASH_REMATCH[1]}
    else
        seed=${run: -5:4}
    fi
    probe="$directory/.companion-probe.js"
    cp "$root/companion-probe.js" "$probe"
    probe_sha=$(sha256sum "$probe")
    printf 'MUSHROOM_SWITCH_COMPANION_PROBE_SHA256 %s\n' "${probe_sha%% *}"
    {
        printf 'const SWITCH_COMPANION_CASE = "%s";\nconst SWITCH_COMPANION_SEED = %d;\n' "$case_id" "$((10#$seed))"
        cat "$probe"
    } > behavior_packs/bedrock_smoke_test/scripts/probe.js
fi
exec timeout --signal=TERM --kill-after=12s 275s python3 "$root/lane_media.py" /usr/bin/qemu-x86_64-static \
    /usr/x86_64-linux-gnu/lib/ld-linux-x86-64.so.2 \
    --library-path /usr/x86_64-linux-gnu/lib ./bedrock_server
