#!/bin/zsh
# Install or update the tight loop service: copy it out of the repo, build the contact sheet tool, (re)load launchd.
set -e
src="${0:A:h}"
app="$HOME/Library/Application Support/MushroomQA/tight-loop/app"
label=com.alicon.mushroom-tight-loop
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$app"
# First install: everything already finished counts as seen, so the service starts with new trials only.
seen="$app/../seen.txt"
[ -f "$seen" ] || find "$HOME/Library/Application Support/MushroomQA/bench/runs" -mindepth 5 -maxdepth 5 \
  -type d -name 'expedition-survival.*' > "$seen"
cp "$src/../mushroom-qa/agy_harness.py" "$src/../mushroom-qa/live_telemetry.py" "$src/../mushroom-qa/visual_review.py" "$src/tight_loop.py" "$src/review_trial.sh" "$src/sweep.py" "$src/brain_search.py" "$src/digest.py" "$app/"
cp "$src/backlog.py" "$src/verdict.py" "$src/replay_receipts.py" "$src/../mushroom-bench/ladders-v3.json" "$app/"
cp "$src/../mushroom-bench/results.py" "$src/../mushroom-bench/idle_score.py" "$app/"
/usr/bin/swiftc -O "$src/contact_sheet.swift" -o "$app/contact_sheet"
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/python3</string><string>-I</string><string>$app/tight_loop.py</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Standard</string>
  <key>StandardOutPath</key><string>$app/../service.out</string>
  <key>StandardErrorPath</key><string>$app/../service.err</string>
</dict></plist>
PLIST
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$plist"
echo "installed $label from $src"
