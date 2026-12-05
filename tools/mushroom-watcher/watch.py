#!/usr/bin/env python3
"""Live watcher (#311): looks at a running Java client like a person would and says what it notices.

  watch.py [--report DIR] [--every 12] [--frames 4] [--model gpt-5-mini]

Every couple of seconds it grabs a frame through the in-game frame inbox. Every --every seconds, or
right away when the action log shows the bot bumping the same block again, it sends the latest frames
and recent actions to a fast vision model. Observations go to REPORT/watcher.jsonl. Spoken thoughts
go to REPORT/watcher-narration.jsonl for the HUD and live views.

The OpenAI key comes from OPENAI_API_KEY, or else the macOS keychain item "mushroom-watcher".
"""
import argparse
import base64
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from collections import Counter, deque
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-multiverse'))
import live_views  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-bench'))
import postmortem  # noqa: E402

QA_HOME = Path.home() / 'Library' / 'Application Support' / 'MushroomQA'
BLOCK_AT = re.compile(r'blocked by (minecraft:[a-z0-9_]+) at (-?\d+,-?\d+,-?\d+)')

PROMPT = """You are watching a Minecraft bot play, live, like a friend on the couch. The bot is the player;
Mushroom is its Yorkie companion. You get the last few frames (oldest first) and its recent actions.

Notice what it is ACTUALLY doing, especially anything dumb or stuck (players rarely stand still; standing
around doing nothing is itself worth calling out, sarcastically): walking into the same block or log,
staring at a wall, pacing, walking sideways, ignoring a mob, standing in the dark, losing Mushroom,
digging itself into a hole. Also notice genuinely good moves.

Think out loud as the player. Say what you're trying now, what you're considering next, or how
the last move went. A quick aside or a joke to Mushroom is welcome. Use the visible situation and
actions for context. Vary the wording, and never repeat one of the recent thoughts.

Reply with JSON only:
{"noticed": [{"kind": "short_snake_case", "evidence": "what in the frames or actions shows it", "stuck": true|false}],
 "line": "one first-person thought about what's happening, aim for 8 words or fewer",
 "suggestion": "one concrete thing it should do instead, or empty"}"""


def api_key():
    if os.environ.get('OPENAI_API_KEY'):
        return os.environ['OPENAI_API_KEY']
    if sys.platform != 'darwin':
        sys.exit('Set OPENAI_API_KEY to run the Linux watcher')
    found = subprocess.run(['security', 'find-generic-password', '-s', 'mushroom-watcher', '-w'],
                           capture_output=True, text=True)
    if found.returncode == 0 and found.stdout.strip():
        return found.stdout.strip()
    sys.exit('No OpenAI key: set OPENAI_API_KEY or add a keychain item named mushroom-watcher')


def latest_report():
    candidates = []
    for status in QA_HOME.glob('**/reports/*/status'):
        try:
            if status.read_text().strip() == 'ready':
                candidates.append(status.parent)
        except OSError:
            pass
    return max(candidates, key=lambda p: (p / 'status').stat().st_mtime) if candidates else None


NUDGE = 'watcher-stuck.json'
NUDGE_LOOKS = 2  # stuck on this many looks in a row before telling the controller
NUDGE_GAP = 180  # seconds between nudges, so a rewind gets a fair chance


def log_agrees(report, recent=30, tail_bytes=3_000_000):
    """The action log also shows a dumb stretch (idle, cycle, repeat arrivals) running into the last `recent` seconds.

    The watcher calls nearly every look stuck; acting on that alone would rewind constantly. A person acts when
    what they see and the sense of getting nowhere agree, so the post-mortem rules must agree too."""
    try:
        with open(report / 'actions.jsonl', 'rb') as handle:
            handle.seek(max(0, handle.seek(0, 2) - tail_bytes))
            data = handle.read()
    except OSError:
        return False
    with tempfile.TemporaryDirectory() as folder:
        tail = Path(folder) / 'actions.jsonl'
        tail.write_bytes(data.split(b'\n', 1)[-1] if len(data) == tail_bytes else data)
        rows = postmortem.read_rows(tail)
    if not rows:
        return False
    found = [f for f in postmortem.idle_stretches(rows) + postmortem.cycles(rows) + list(postmortem.hollow_arrivals(rows))
             if f['kind'] == 'idle' or f['seconds'] >= postmortem.MIN_SECONDS]
    latest = rows[-1]['t']
    return any(postmortem.instant(f['end']).timestamp() >= latest - recent for f in found)


def nudge(report, verdict):
    """Tell the controller what it noticed; the controller drops the step and retries from its last save."""
    path = report / NUDGE
    if path.exists():
        return False
    stuck = next((n for n in verdict.get('noticed', []) if n.get('stuck')), {})
    temporary = report / f'.{NUDGE}.watcher'
    temporary.write_text(json.dumps({'at': datetime.now(timezone.utc).isoformat(), 'kind': stuck.get('kind', ''),
                                     'evidence': stuck.get('evidence', ''),
                                     'suggestion': verdict.get('suggestion', '')}))
    temporary.replace(path)
    return True


def model_frame(png):
    """Use native PNG when the platform has no bundled image converter."""
    if sys.platform != 'darwin':
        return 'image/png', png
    with tempfile.TemporaryDirectory() as folder:
        source = Path(folder) / 'f.png'
        target = Path(folder) / 'f.jpg'
        source.write_bytes(png)
        subprocess.run(['sips', '-Z', '768', '-s', 'format', 'jpeg', '-s', 'formatOptions', '60',
                        str(source), '--out', str(target)], capture_output=True)
        return ('image/jpeg', target.read_bytes()) if target.exists() else ('image/png', png)


def recent_actions(report, limit=25):
    lines = deque(maxlen=limit)
    try:
        with open(report / 'actions.jsonl') as handle:
            for line in handle:
                lines.append(line)
    except OSError:
        return []
    out = []
    for line in lines:
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        obs = row.get('observation') if isinstance(row.get('observation'), dict) else {}
        brief = {'action': row.get('action'), 'reason': obs.get('reason'), 'arrived': obs.get('arrived'),
                 'text': row.get('text')}
        pos = obs.get('position')
        if isinstance(pos, dict):
            brief['pos'] = [round(pos.get(k, 0), 1) for k in ('x', 'y', 'z')]
        out.append({k: v for k, v in brief.items() if v is not None})
    return out


def bumping(actions):
    """The same block named as an obstacle three or more times in the recent actions."""
    hits = Counter(m.group(2) for a in actions for m in [BLOCK_AT.search(str(a.get('reason', '')))] if m)
    return [spot for spot, count in hits.items() if count >= 3]


def ask(model, key, frames, actions, recent_thoughts):
    context = '\n\nRecent thoughts: ' + json.dumps(list(recent_thoughts))
    context += '\nRecent actions (oldest first; dojo_try is routine bookkeeping):\n' + json.dumps(actions)[:6000]
    content = [{'type': 'text', 'text': PROMPT + context}]
    for mime, pixels in frames:
        content.append({'type': 'image_url', 'image_url': {
            'url': f'data:{mime};base64,' + base64.b64encode(pixels).decode(), 'detail': 'low'}})
    body = json.dumps({'model': model, 'messages': [{'role': 'user', 'content': content}],
                       'response_format': {'type': 'json_object'},
                       # Real time matters more than deep thought here.
                       **({'reasoning_effort': 'minimal'} if model.startswith('gpt-5') else {})}).encode()
    request = urllib.request.Request('https://api.openai.com/v1/chat/completions', data=body, headers={
        'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
    started = time.monotonic()
    with urllib.request.urlopen(request, timeout=60) as response:
        reply = json.load(response)
    text = reply['choices'][0]['message']['content']
    return json.loads(text), round(time.monotonic() - started, 1)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--every', type=float, default=12)
    parser.add_argument('--frames', type=int, default=4)
    parser.add_argument('--model', default=os.environ.get('MUSHROOM_WATCHER_MODEL', 'gpt-5-mini'))
    parser.add_argument('--once', action='store_true', help='one look, then exit')
    parser.add_argument('--min-gap', type=float, default=12, help='seconds between spoken lines')
    parser.add_argument('--reminder', type=float, default=26, help='speak again about the same trouble after this long')
    args = parser.parse_args()
    key = api_key()
    report = args.report or latest_report()
    if not report:
        sys.exit('No running report found')
    print(f'watching {report}', flush=True)
    frames = deque(maxlen=args.frames)
    capture = live_views.LiveCapture(timeout=2.5)
    last_look = 0.0
    seen_bumps = set()
    spoke_at = -1e9
    spoke_kinds = frozenset()
    recent_thoughts = deque(maxlen=3)
    stuck_looks, nudged_at = 0, -1e9
    while (report / 'status').exists() and (report / 'status').read_text().strip() in ('ready', 'starting'):
        png = live_views.capture_native_frame(report, capture.timeout)
        if png:
            frames.append(model_frame(png))
        actions = recent_actions(report)
        new_bumps = [spot for spot in bumping(actions) if spot not in seen_bumps]
        due = time.monotonic() - last_look >= args.every
        if frames and (due or new_bumps):
            seen_bumps.update(new_bumps)
            last_look = time.monotonic()
            try:
                verdict, seconds = ask(args.model, key, list(frames), actions, recent_thoughts)
            except urllib.error.HTTPError as error:
                if error.code in (401, 403):
                    sys.exit(f'OpenAI rejected the key ({error.code}); fix the mushroom-watcher keychain item')
                print(f'watcher error: {error}', file=sys.stderr, flush=True)
                time.sleep(5)
                continue
            except Exception as error:  # keep watching through a bad reply or a network blip
                print(f'watcher error: {error}', file=sys.stderr, flush=True)
                time.sleep(2)
                continue
            row = {'at': datetime.now(timezone.utc).isoformat(), 'model': args.model, 'seconds': seconds,
                   'frames': len(frames), 'trigger': 'bumping' if new_bumps else 'periodic', **verdict}
            with open(report / 'watcher.jsonl', 'a') as out:
                out.write(json.dumps(row) + '\n')
            line = verdict.get('line')
            line = ' '.join(line.split())[:160] if isinstance(line, str) else ''
            kinds = frozenset(str(n.get('kind', '')) for n in verdict.get('noticed', []) if n.get('stuck'))
            now = time.monotonic()
            gap = args.reminder if kinds & spoke_kinds else args.min_gap
            if line and now - spoke_at >= gap and line.casefold() not in {s.casefold() for s in recent_thoughts}:
                spoke_at, spoke_kinds = now, kinds
                recent_thoughts.append(line)
                with open(report / 'watcher-narration.jsonl', 'a') as log:
                    log.write(json.dumps({'at': row['at'], 'source': 'Avatar', 'line': line}) + '\n')
            stuck_looks = stuck_looks + 1 if any(n.get('stuck') for n in verdict.get('noticed', [])) else 0
            if (stuck_looks >= NUDGE_LOOKS and time.monotonic() - nudged_at >= NUDGE_GAP and log_agrees(report)
                    and nudge(report, verdict)):
                nudged_at, stuck_looks = time.monotonic(), 0
                print('    → nudged the controller', flush=True)
            stuck = ' [STUCK]' if any(n.get('stuck') for n in verdict.get('noticed', [])) else ''
            print(f"{row['at'][11:19]} ({seconds}s){stuck} {verdict.get('line', '')}", flush=True)
            for noticing in verdict.get('noticed', []):
                print(f"    · {noticing.get('kind')}: {noticing.get('evidence')}", flush=True)
            if args.once:
                return 0
        time.sleep(1.5)
    print('report finished', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
