#!/bin/zsh
# Stage the public trial judgment phase. The QA application owns its schedule.
set -e
src="${0:A:h}"
app="$HOME/Library/Application Support/MushroomQA/tight-loop/app"
mkdir -p "$app"
rm -f "$app/phase-ready"
# First install: everything already finished counts as seen, so the service starts with new trials only.
seen="$app/../seen.txt"
[ -f "$seen" ] || find "$HOME/Library/Application Support/MushroomQA/bench/runs" -mindepth 5 -maxdepth 5 \
  -type d -name 'expedition-survival.*' > "$seen"
cp "$src/../mushroom-qa/agy_harness.py" "$src/../mushroom-qa/live_telemetry.py" "$src/../mushroom-qa/visual_review.py" "$src/tight_loop.py" "$src/review_trial.sh" "$src/sweep.py" "$src/brain_search.py" "$src/digest.py" "$app/"
cp "$src/backlog.py" "$src/verdict.py" "$src/replay_receipts.py" "$src/../mushroom-bench/ladders-v3.json" "$app/"
cp "$src/../mushroom-bench/results.py" "$src/../mushroom-bench/idle_score.py" "$app/"
cp "$src/../mushroom-watcher/budget.py" "$src/../mushroom-multiverse/watch_spend.py" "$app/"
mkdir -p "$app/bench"
cp "$src/../mushroom-bench/"{postmortem,fixtures,contact_sheet,skill_chunks}.py "$app/bench/"
/usr/bin/swiftc -O "$src/contact_sheet.swift" -o "$app/contact_sheet"
touch "$app/phase-ready"
echo "Staged trial judgment from $src. The Mushroom QA application schedules reviews."
