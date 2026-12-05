#!/usr/bin/env python3
"""Live watcher (#311): looks at a running Java client like a person would and says what it notices.

  watch.py [--report DIR] [--every 8] [--frames 4] [--model gpt-5-mini]

It grabs frames through the in-game frame inbox. Every --every seconds, with a fresh frame in hand,
it sends the last few frames and recent actions to a fast vision model. The reply (what it noticed, plus a one-liner in the bot's
voice) is appended to REPORT/watcher.jsonl and printed.

The OpenAI key comes from OPENAI_API_KEY, or else the macOS keychain item "mushroom-watcher".
"""
import argparse
import base64
import json
import os
import re
import sqlite3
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
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-bench'))
import live_views  # noqa: E402
from kb import KNOWLEDGE_DATABASE, writer  # noqa: E402
from thermostat import record_watcher_boredom  # noqa: E402

QA_HOME = Path.home() / 'Library' / 'Application Support' / 'MushroomQA'
BLOCK_AT = re.compile(r'blocked by (minecraft:[a-z0-9_]+) at (-?\d+,-?\d+,-?\d+)')
NOTICE_KIND = re.compile(r'[a-z][a-z0-9_-]{0,63}')

PROMPT = """You are watching a Minecraft bot play, live, like a friend on the couch. The bot is the player;
Mushroom is its Yorkie companion. You get the last few frames (oldest first) and its recent actions.

Notice what it is ACTUALLY doing, especially anything dumb or stuck (players rarely stand still; standing
around doing nothing is itself worth calling out, sarcastically): walking into the same block or log,
staring at a wall, pacing, walking sideways, ignoring a mob, standing in the dark, losing Mushroom,
digging itself into a hole. Also notice genuinely good moves.

Use kind "idle" if the player is standing around doing nothing. Use "repeated_block" for bumping an
obstacle, even if the material changes. Use "wall_stare", "oscillation", "crab_walk", "repeated_action",
or "other_stuck" for other recurring problems. Keep the kind stable between frames. Sleeping, crafting, eating and
waiting for an active action to finish are not idle. For other stalls set stuck=true. Use consistent
names for the same trouble across looks. Vary the wording of each line.

Reply with JSON only:
{"noticed": [{"kind": "short_snake_case", "evidence": "what in the frames or actions shows it", "stuck": true|false}],
 "line": "one short funny line in the bot's own first-person voice about what's happening (max 20 words)",
 "suggestion": "one concrete thing it should do instead, or empty"}"""


def api_key():
    if os.environ.get('OPENAI_API_KEY'):
        return os.environ['OPENAI_API_KEY']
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


def small_jpeg(png):
    """Shrink a frame to 768 px wide JPEG so a burst stays fast and cheap."""
    with tempfile.TemporaryDirectory() as folder:
        source = Path(folder) / 'f.png'
        target = Path(folder) / 'f.jpg'
        source.write_bytes(png)
        subprocess.run(['sips', '-Z', '768', '-s', 'format', 'jpeg', '-s', 'formatOptions', '60',
                        str(source), '--out', str(target)], capture_output=True)
        return target.read_bytes() if target.exists() else None


def recent_actions(report, limit=25):
    lines = deque(maxlen=limit)
    try:
        with (report / 'actions.jsonl').open('rb') as handle:
            offset = max(0, handle.seek(0, os.SEEK_END) - 65_536)
            handle.seek(offset)
            if offset:
                handle.readline()
            for line in handle:
                if line.endswith(b'\n'):
                    lines.append(line)
    except OSError:
        return []
    out = []
    for line in lines:
        try:
            row = json.loads(line)
        except (UnicodeError, ValueError):
            continue
        if not isinstance(row, dict) or row.get('action') == 'noticed':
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


def noticed_actions(verdict, actions, at):
    notices = verdict.get('noticed')
    if not isinstance(notices, list):
        return []
    position = next((row['pos'] for row in reversed(actions)
                     if row.get('action') == 'observe' and 'pos' in row), None)
    seen = set()
    results = []
    for notice in notices[:8]:
        if not isinstance(notice, dict):
            continue
        kind = notice.get('kind')
        if not isinstance(kind, str) or not NOTICE_KIND.fullmatch(kind) or kind in seen:
            continue
        seen.add(kind)
        results.append({'at': at, 'action': 'noticed', 'kind': kind, 'count': 1,
                        'source': 'vision', 'stuck': notice.get('stuck') is True,
                        **({'position': dict(zip(('x', 'y', 'z'), position))} if position else {})})
    return results


class Boredom:
    def __init__(self):
        self.reset()

    def reset(self):
        self.start = None
        self.last = None
        self.count = 0

    def observe(self, events, at):
        finding = next((event for event in events if event['kind'] == 'idle' or event['stuck']), None)
        if not finding:
            self.reset()
            return None
        moment = datetime.fromisoformat(at)
        if self.last:
            elapsed = (moment - self.last).total_seconds()
            if elapsed <= 0:
                return None
            if elapsed > 40:
                self.reset()
        self.last = moment
        self.start = self.start or at
        self.count += 1
        if self.count >= 3:
            return {'episode': self.start, 'count': self.count, 'kind': finding['kind'],
                    'position': finding.get('position')}


def speech_kinds(events):
    canonical = {'idle', 'repeated_block', 'wall_stare', 'oscillation', 'crab_walk', 'repeated_action', 'other_stuck'}
    used = set()
    for event in events:
        label = event['kind'].replace('-', '_')
        if not event['stuck'] and label not in {'idle', 'long_idle'}:
            continue
        if label in canonical:
            used.add(label)
        elif re.search(r'idle|stationary|standing_still', label):
            used.add('idle')
        elif re.search(r'bump|headbutt|blocked|collision', label):
            used.add('repeated_block')
        else:
            used.add('other_stuck')
    return frozenset(used)


def caption_due(kinds, previous, elapsed, min_gap=30, reminder=90):
    return bool(kinds and elapsed >= (reminder if kinds & previous else min_gap))


def publish_caption(report, line):
    pending = report / f'.watcher-hud-{os.getpid()}.tmp'
    pending.write_text(line, encoding='utf-8')
    pending.replace(report / 'watcher-hud.txt')


def ask(model, key, frames, actions):
    content = [{'type': 'text', 'text': PROMPT + '\n\nRecent actions (oldest first; dojo_try rows are normal drill bookkeeping, not a loop):\n' + json.dumps(actions)[:6000]}]
    for jpeg in frames:
        content.append({'type': 'image_url', 'image_url': {
            'url': 'data:image/jpeg;base64,' + base64.b64encode(jpeg).decode(), 'detail': 'low'}})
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
    verdict = json.loads(text)
    if not isinstance(verdict, dict):
        raise ValueError('Watcher verdict must be a JSON object')
    return verdict, round(time.monotonic() - started, 1)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--every', type=float, default=8)
    parser.add_argument('--frames', type=int, default=4)
    parser.add_argument('--model', default=os.environ.get('MUSHROOM_WATCHER_MODEL', 'gpt-5-mini'))
    parser.add_argument('--knowledge-db', type=Path, default=QA_HOME / KNOWLEDGE_DATABASE)
    parser.add_argument('--once', action='store_true', help='one look, then exit')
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
    delivered_lines = set()
    boredom = Boredom()
    recorded_episode = None
    spoke_at, last_by_kind = float('-inf'), {}
    while (report / 'status').exists() and (report / 'status').read_text().strip() in ('ready', 'starting'):
        png = live_views.capture_native_frame(report, capture.timeout)
        jpeg = None
        if png:
            jpeg = small_jpeg(png)
            if jpeg:
                frames.append(jpeg)
        actions = recent_actions(report)
        new_bumps = [spot for spot in bumping(actions) if spot not in seen_bumps]
        due = time.monotonic() - last_look >= args.every
        if jpeg and due:
            seen_bumps.update(new_bumps)
            last_look = time.monotonic()
            observed_at = datetime.now(timezone.utc).isoformat()
            try:
                verdict, seconds = ask(args.model, key, list(frames), actions)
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
            row = {**verdict, 'at': datetime.now(timezone.utc).isoformat(), 'model': args.model,
                   'observed_at': observed_at, 'seconds': seconds, 'frames': len(frames), 'trigger': 'bumping' if new_bumps else 'periodic'}
            events = noticed_actions(verdict, actions, row['at'])
            signal = boredom.observe(events, observed_at)
            if signal:
                row['boredom'] = signal
            with (report / 'watcher.jsonl').open('a') as out:
                out.write(json.dumps(row) + '\n')
            if signal and signal['episode'] != recorded_episode:
                try:
                    with writer(args.knowledge_db, timeout=0.5) as db:
                        record_watcher_boredom(db, report, row['at'], signal)
                    recorded_episode = signal['episode']
                except (OSError, sqlite3.Error) as error:
                    print(f'watcher could not record boredom: {error}', file=sys.stderr, flush=True)
            if events:
                # The native controller also opens this trace in append mode.
                entries = ''.join(json.dumps(event) + '\n' for event in events)
                with (report / 'actions.jsonl').open('ab', buffering=0) as trace:
                    trace.write(entries.encode())
            raw_line = verdict.get('line')
            line = ' '.join(raw_line.split())[:160] if isinstance(raw_line, str) else ''
            line_key = line.casefold()
            kinds = speech_kinds(events)
            now = time.monotonic()
            recent_kinds = {kind for kind, at in last_by_kind.items() if now - at < 90}
            if line and line_key not in delivered_lines and caption_due(kinds, recent_kinds, now - spoke_at):
                publish_caption(report, line)
                delivered_lines.add(line_key)
                spoke_at = now
                last_by_kind.update({kind: now for kind in kinds})
            stuck = ' [STUCK]' if any(event['stuck'] for event in events) else ''
            print(f"{row['at'][11:19]} ({seconds}s){stuck} {verdict.get('line', '')}", flush=True)
            notices = verdict.get('noticed')
            if isinstance(notices, list):
                for notice in notices[:8]:
                    if isinstance(notice, dict):
                        print(f"    · {notice.get('kind')}: {notice.get('evidence')}", flush=True)
            if args.once:
                return 0
        time.sleep(1.5)
    print('report finished', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
