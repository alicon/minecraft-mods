#!/bin/zsh
# review_trial.sh <trial dir>: one line of trace stats plus a 12-frame contact sheet, so every finished trial gets looked at.
d="$1"; here="${0:A:h}"; out="${TIGHT_LOOP_HOME:-$HOME/Library/Application Support/MushroomQA}/tight-loop/sheets"; mkdir -p "$out"
id="${d##*.}"
stats=$(python3 -I "$here/sweep.py" "$d" 2>/dev/null)
# JXa7Ao: a disconnected controller can be the consequence of a native timeout.
err=""
if [[ -f "$d:h:h/scored.json" && ! -L "$d:h:h/scored.json" ]]; then
  err=$(python3 -I - "$d" <<'SCORE'
import json, sys
from pathlib import Path
trial = Path(sys.argv[1])
job = trial.parent.parent
try:
    row = json.loads((job / 'scored.json').read_bytes())
    if (isinstance(row, dict) and row.get('report') == str(trial.relative_to(job))
            and row.get('outcome') != 'pass' and isinstance(row.get('category'), str)):
        print(' '.join(row['category'].split()).replace('|', '/').replace('sheet:', 'sheet')[:140])
except (OSError, ValueError):
    pass
SCORE
)
fi
if [[ -z "$err" ]]; then
  err=$(grep -m1 -h -E "^[A-Za-z]*Error|AssertionError" "$d/controller.log" 2>/dev/null | cut -c1-140)
fi
if [[ -z "$err" ]]; then
  err=$(sed -n 's/^.* Result | //p' "$d/playtest.log" 2>/dev/null | tail -n 1 | sed -n 's/^Run stopped\. //p' | cut -c1-140)
fi
bench="$here/../mushroom-bench"
[[ -f "$here/bench/postmortem.py" ]] && bench="$here/bench"
if [[ -f "$d/actions.jsonl" && ! -L "$d/actions.jsonl" && -f "$bench/postmortem.py" ]]; then
  tags=$(python3 -I - "$bench" "$d" <<'TAGS'
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import json
from postmortem import read_rows, verified_tags, trace_card
trial = Path(sys.argv[2])
rows = read_rows(trial / 'actions.jsonl')
tags = verified_tags(trial, rows)
if tags:
    print('verified ' + ', '.join(tags), end='  ')
card = trace_card(rows)
if card:
    print('trace ' + json.dumps(card, separators=(',', ':')))
TAGS
)
  [[ -n "$tags" ]] && stats="$tags  $stats"
fi
frames=()
if [[ ! -L "$d/progress-screenshots" ]]; then
  frames=("$d"/progress-screenshots/95-deep-*.png(N.))
  if (( ! ${#frames} )); then
    frames=("$d"/progress-screenshots/90-timeline-gameplay-*.png(N.))
  fi
fi
# The native client can finish between recorder frames.
if [[ ! -L "$d/screenshots" ]]; then
  native=("$d"/screenshots/[0-9]*_expedition-survival-*.png(N.))
  if (( ! ${#frames} )); then
    frames=("${native[@]}")
  elif (( ${#native} )); then
    frames+=("${native[-1]}")
  fi
fi
n=${#frames}; sheet=""
if (( n > 0 )); then
  picks=(); for k in {0..11}; do i=$(( 1 + k * (n - 1) / 11 )); picks+=("${frames[$i]}"); done
  sheet="$out/$id.png"; "$here/contact_sheet" "$sheet" 4 420 "${(@u)picks}" >/dev/null 2>&1 || sheet=""
fi
echo "REVIEW $stats | ${err:-no error} | sheet: ${sheet:-none}"
