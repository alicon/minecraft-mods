#!/usr/bin/env bash
set -euo pipefail
root=$(dirname -- "$0")
case_name=$1
seed=$2
bundle_hash=$3
case "$case_name" in
    owner-walk|guest-walk|survival-feed|fetch) play_args=(--play-seconds 45 --play-case "$case_name") ;;
    mixed) play_args=(--play-seconds 150) ;;
    *) exit 64 ;;
esac
[[ "$seed" =~ ^[0-9]{1,9}$ && "$bundle_hash" =~ ^[a-f0-9]{64}$ ]]
exec 9>"$root/worker.lock"
flock -n 9
server="$HOME/.cache/mushroomqa/bedrock-server-1.26.70.3.zip"
bundle="$root/bundle-$bundle_hash.zip"
printf '%s  %s\n' 495b0440c31fe2eb721fe9a3c57144456dda202e70c464fac96dc501670560fb "$server" | sha256sum --check --status
printf '%s  %s\n' "$bundle_hash" "$bundle" | sha256sum --check --status
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
python3 -m zipfile -e "$bundle" "$scratch"
timeout --kill-after=15s 270s python3 -u "$scratch/scripts/smoke-mushroom-bedrock.py" \
    "$server" "$scratch/mushroom.mcaddon" --play-seed "$seed" "${play_args[@]}"
