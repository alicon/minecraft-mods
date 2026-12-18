#!/usr/bin/env python3
"""Sleep: consolidate finished games into long-term lessons, like memory consolidation during sleep.

  sleep.py [--every 1800] [--model MODEL]

Each cycle it gathers the games that finished since the last sleep. From each it takes the rung, the outcome,
how he died, the post-mortem's findings, what the fast brain kept noticing, the slow brain's diagnoses and the
bumps it felt. One slow-brain call turns those, plus the lessons it already has, into a short list of general
lessons. They're heuristics, not rules, each with the situation it applies to and how often games backed it up.
The watcher's brains read the relevant lessons in the next game (see recall()).

Lessons live in QA_HOME/brain/lessons.json; games already slept on in QA_HOME/brain/slept.json.
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.request
from collections import Counter
from pathlib import Path

def qa_home():
    if override := os.environ.get('MUSHROOM_QA_HOME'):
        return Path(override).expanduser()
    if sys.platform == 'linux':
        return Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share') / 'MushroomQA'
    return Path.home() / 'Library/Application Support/MushroomQA'


QA_HOME = qa_home()
BRAIN = QA_HOME / 'brain'
LESSONS = BRAIN / 'lessons.json'
PEER_LESSONS = BRAIN / 'peer-lessons.json'
SLEPT = BRAIN / 'slept.json'
MAX_LESSONS = 40
DEATH = re.compile(r'\] Player0 (.+)$')

PROMPT = """You are consolidating a Minecraft player's memories while it sleeps. The player is a bot that practises
stages ("rungs") of beating the game with Mushroom, its Yorkie companion. Below are the lessons it already holds and
digests of the games it played since it last slept: the rung, the outcome, how it died, what a post-mortem found
(idle time, loops), what its fast brain kept noticing, what its slow brain diagnosed, and bumps it felt against
things it couldn't see.

Update the lessons:
- Make them general heuristics a player can apply in the moment ("Before swimming up, check for a ceiling; if
  there is one, swim sideways to open water first"), not rules for one exact spot or seed.
- Each lesson needs a short "when": the situation it applies to (e.g. "underwater", "near lava", "fighting",
  "stronghold", "portal building", "any"). Add a rung name only if it truly only applies there.
- Merge duplicates. Raise "seen" when new games back a lesson up. Lower it or drop the lesson when games contradict
  it. Keep at most %d, the most useful first.
- Only learn what the games show. If nothing new, return the lessons unchanged.

Reply with JSON only: {"lessons": [{"when": "...", "lesson": "...", "because": "what in the games shows it",
"seen": 1}]}""" % MAX_LESSONS


def api_key(required=True):
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import watch  # noqa: E402  (same key lookup as the watcher)
    return watch.api_key(required=required)


def load(path, default):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return default


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name('.' + path.name + '.tmp')
    temporary.write_text(json.dumps(value, indent=1))
    temporary.replace(path)


def rung_of(report):
    parts = report.parts
    if report.parent.name == 'reports' and report.parents[2].name == 'jobs':
        return load(report.parents[1] / 'request.json', {}).get('segment') or '?'
    for receipt_name in ('report.json', 'result.json'):
        receipt = load(report / receipt_name, {})
        if receipt.get('rung_id') or receipt.get('scenario_id'):
            return receipt.get('rung_id') or receipt.get('scenario_id')
    return parts[-4] if len(parts) >= 4 else '?'


def rows(path):
    try:
        with open(path, errors='ignore') as handle:
            return [json.loads(line) for line in handle if line.strip().startswith('{')]
    except (OSError, ValueError):
        return []


def digest(report):
    """A compact summary of one finished game."""
    status_file = report / 'status'
    if status_file.is_file():
        outcome = status_file.read_text().strip()
        receipt = {}
    else:
        receipt = load(report / 'report.json', {}) or load(report / 'result.json', {})
        outcome = str(receipt.get('status') or 'unknown')
    out = {'rung': rung_of(report), 'outcome': outcome}
    if receipt.get('platform'):
        out['platform'] = receipt['platform']
    if receipt.get('reason'):
        out['reason'] = str(receipt['reason'])[:200]
    try:
        deaths = [m.group(1) for line in (report / 'game.log').read_text(errors='ignore').splitlines()
                  if 'Server thread' in line for m in [DEATH.search(line)] if m]
        if deaths:
            out['died'] = deaths[-3:]
    except OSError:
        pass
    post = load(report / 'postmortem.json', {})
    if post.get('findings'):
        out['postmortem'] = [f"{f.get('kind')} {round(f.get('seconds', 0))}s: {f.get('detail')}"
                             for f in sorted(post['findings'], key=lambda f: -f.get('seconds', 0))[:3]]
        out['dumb_share'] = round(post.get('dumb_seconds', 0) / max(post.get('span_seconds', 1), 1), 2)
    looks = rows(report / 'watcher.jsonl')
    noticed = Counter(n.get('kind') for look in looks for n in look.get('noticed', []) or []
                      if isinstance(n, dict) and n.get('stuck'))
    if noticed:
        out['kept_noticing'] = [kind for kind, _ in noticed.most_common(5)]
    plans = rows(report / 'avatar-plan.jsonl')
    if plans:
        out['slow_brain'] = [p.get('diagnosis', '') for p in plans[-3:]]
    actions = rows(report / 'actions.jsonl')
    misses = Counter(r['name'] for r in actions if r.get('action') == 'prediction_error'
                     and r.get('mismatch') is True and isinstance(r.get('name'), str))
    if misses:
        out['skill_misses'] = dict(misses.most_common(5))
    felt = Counter(r['felt'] for r in actions if r.get('felt'))
    if felt:
        out['felt'] = [f'{what} (x{count})' for what, count in felt.most_common(3)]
    handbacks = [r.get('reason') for r in actions if r.get('action') == 'watcher_hand_back' and r.get('reason')]
    if handbacks:
        out['handed_back'] = handbacks[-3:]
    return out


def finished_games(slept):
    layouts = (
        'bench/runs/*/*/*/*/expedition-survival.*/status',
        'bench/jobs/*/reports/expedition-survival.*/status',
    )
    for status in (status for layout in layouts for status in QA_HOME.glob(layout)):
        report = status.parent
        try:
            state = status.read_text().strip()
        except OSError:
            continue
        # An actual watcher trace is the training-lane opt-in. Gate receipts keep their watcher off.
        if (state not in ('ready', 'starting') and str(report) not in slept
                and (report / 'actions.jsonl').is_file() and (report / 'watcher.jsonl').is_file()
                and not (report / 'watcher-disabled').exists()):
            yield report
    bedrock_layouts = (
        'switch-evidence/*/report.json',
        'mac-bedrock/evidence/*/result.json',
        'background-bedrock/evidence/*/result.json',
    )
    for receipt_path in (p for layout in bedrock_layouts for p in QA_HOME.glob(layout)):
        report = receipt_path.parent
        if (str(report) in slept or not (report / 'watcher.jsonl').is_file()
                or (report / 'watcher-disabled').exists()):
            continue
        receipt = load(receipt_path, {})
        state = str(receipt.get('status') or '')
        if state in ('passed', 'failed', 'blocked'):
            yield report


def consolidate(model, key, lessons, digests):
    body = {'model': model, 'response_format': {'type': 'json_object'}, 'messages': [{'role': 'user', 'content':
            PROMPT + '\n\nLessons now:\n' + json.dumps(lessons) + '\n\nGames since the last sleep:\n'
            + json.dumps(digests)[:60000]}]}
    if model.startswith('gpt-5'):
        body['reasoning_effort'] = 'medium'
    import budget  # noqa: E402  (same folder)
    reply = json.loads(budget.call(body, key, 300, 'sleep')['choices'][0]['message']['content'])
    kept = [l for l in reply.get('lessons', []) if isinstance(l, dict) and l.get('lesson')]
    return kept[:MAX_LESSONS]


def _report_mtime(report):
    for candidate in ('status', 'report.json', 'result.json', 'watcher.jsonl'):
        path = report / candidate
        if path.is_file():
            return path.stat().st_mtime
    return 0.0


def sleep_once(model, key, batch=40):
    slept = set(load(SLEPT, []))
    games = sorted(finished_games(slept), key=_report_mtime)[-batch:]
    if not games:
        return 0
    digests = [digest(report) for report in games]
    lessons = consolidate(model, key, load(LESSONS, []), digests)
    save(LESSONS, lessons)
    save(SLEPT, sorted(slept | {str(report) for report in games}))
    with open(BRAIN / 'sleep.log', 'a') as log:
        log.write(json.dumps({'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'games': len(games),
                              'lessons': len(lessons)}) + '\n')
    return len(games)


WORD = re.compile(r'[a-z]+')


def recall(rung='', situation='', limit=6):
    """The lessons that fit this game: general ones plus any whose situation shares words with the rung or
    what's happening now. Most-backed first."""
    lessons = load(LESSONS, []) + load(PEER_LESSONS, [])
    context = set(WORD.findall(f'{rung} {situation}'.lower().replace('-', ' ')))
    def fits(lesson):
        when = set(WORD.findall(str(lesson.get('when', '')).lower()))
        return 'any' in when or bool(when & context)
    ranked = sorted((l for l in lessons if fits(l)), key=lambda l: -(l.get('seen') or 0))
    distinct = {}
    for lesson in ranked:
        distinct.setdefault(' '.join(WORD.findall(lesson['lesson'].lower())), lesson)
    chosen = list(distinct.values())[:limit]
    return '\n'.join(f"- ({l.get('when')}) {l.get('lesson')}" for l in chosen)


def main():
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import budget  # noqa: E402

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--every', type=float, default=0, help='sleep again every N seconds (0: once)')
    parser.add_argument('--model', default=budget.SLOW_MODEL)
    args = parser.parse_args()
    key = api_key(required=not (budget.via_agy('sleep') or budget.via_codex('sleep')))
    while True:
        try:
            count = sleep_once(args.model, key)
            print(f"{time.strftime('%H:%M:%S')} slept on {count} games; {len(load(LESSONS, []))} lessons", flush=True)
        except Exception as error:  # a bad night's sleep shouldn't stop the next one
            print(f'sleep error: {error}', file=sys.stderr, flush=True)
            if not args.every:
                return 1
        if not args.every:
            return 0
        time.sleep(args.every)


if __name__ == '__main__':
    sys.exit(main())
