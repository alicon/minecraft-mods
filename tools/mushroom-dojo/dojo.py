#!/usr/bin/env python3
"""Skill dojo (#301) session runner and summary.

  dojo.py run --state DIR [--mode anneal|fixed] [--tries 44] [--sessions 1] [--port 47301] [--params JSON]
  dojo.py summary --state DIR

On the Linux bench, build a runtime for the revision with linux_prepare.py (from a `git archive --format=zip`
of it), then run `linux-dojo.sh REVISION DRILL TRIES [dojo.py args]`; it stages the job like linux_job.py.

A session is one client launch of the `dojo` stage. In anneal mode the optimizer state lives in
DIR/state.json, so later sessions (on any host that can read it) continue the same search.
Every try is appended to DIR/results.jsonl.
"""
import argparse
from contextlib import closing
from hashlib import sha256
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile

from curriculum import BELTS, DRILLS
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
QA_HOME = Path.home() / 'Library' / 'Application Support' / 'MushroomQA'
DEFAULT_JAR = QA_HOME / 'mac-runtime' / 'mc-agent-mcp-combat-response-dev.jar'
BARITONE_JAR = QA_HOME / 'feature-evidence' / 'epic-191-190' / 'baritone-fabric-pin-20261204T174014Z' / 'baritone-api-fabric-1.17.0.jar'


def belt(score):
    return [name for name, floor in BELTS if (score or 0) >= floor][-1]


def current_focus(qa_home):
    database = (qa_home / 'knowledge/knowledge.sqlite3').resolve()
    try:
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True, timeout=0.25)) as db:
            row = db.execute('SELECT snapshot FROM improvement_cycle ORDER BY hour DESC LIMIT 1').fetchone()
        drill = json.loads(row[0]).get('dojo_focus') if row else None
        if isinstance(drill, list):
            drill = next((item.get('drill') for item in drill if isinstance(item, dict)), None)
        if isinstance(drill, str) and drill in DRILLS:
            return drill
    except (sqlite3.Error, TypeError, ValueError):
        pass
    return 'walk'


def run(args):
    args.drill = args.drill or ('walk' if args.state else current_focus(QA_HOME))
    state_dir = Path(args.state or QA_HOME / 'dojo' / args.drill).resolve()
    state_dir.mkdir(parents=True, exist_ok=True)
    reports = state_dir / 'reports'
    reports.mkdir(exist_ok=True)
    inbox = Path(tempfile.mkdtemp(prefix='dojo-inbox-'))
    env = {
        **os.environ,
        'MUSHROOM_EXPEDITION_STAGE': 'dojo',
        'MUSHROOM_EXPEDITION_BRIDGE_PORT': str(args.port),
        'MUSHROOM_EXPEDITION_REPORT_ROOT': str(reports),
        # Keep dojo sessions away from the live repair inbox.
        'MUSHROOM_EXPEDITION_RECOVERY_INBOX': str(inbox),
        'MUSHROOM_EXPEDITION_CLIENT_FPS': str(args.fps),
        'MUSHROOM_EXPEDITION_HUD_DEBUG': os.environ.get('MUSHROOM_EXPEDITION_HUD_DEBUG', '1'),
        'MUSHROOM_DOJO_DRILL': args.drill,
        **({'MUSHROOM_DOJO_CAMERA': 'follow'} if getattr(args, 'follow_cam', False) else {}),
        **({'MUSHROOM_DOJO_VARIETY': '1'} if args.mode == 'anneal' else {}),
        'MUSHROOM_DOJO_MODE': args.mode,
        'MUSHROOM_DOJO_TRIES': str(args.tries),
        'MUSHROOM_DOJO_STATE': str(state_dir / 'state.json'),
        'MUSHROOM_DOJO_BATCH': str(args.batch),
        'MUSHROOM_DOJO_PARKOUR_DOG': '1' if args.dog else '0',
        **({'MUSHROOM_DOJO_LEVEL': str(args.level)} if args.level else {}),
    }
    if args.params:
        env['MUSHROOM_DOJO_PARAMS'] = args.params
    if args.label:
        env['MUSHROOM_DOJO_LABEL'] = args.label
    if args.champion:
        env['MUSHROOM_DOJO_CHAMPION'] = args.champion
    if args.baritone:
        # Loads the pinned Baritone into the client and opens its path bridge next to mc-agent.
        env['MUSHROOM_EXPEDITION_BARITONE_JAR'] = str(args.baritone_jar)
        env['MUSHROOM_EXPEDITION_BARITONE_PORT'] = str(args.port + 10)
    revision = os.environ.get('MUSHROOM_EXPEDITION_REVISION')
    if (ROOT / '.git').exists():
        revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
        if subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=all'], cwd=ROOT, text=True):
            revision = None
    bridge_digest = sha256(args.jar.read_bytes()).hexdigest()
    failures = 0
    for session in range(args.sessions):
        # A fresh world seed per session keeps terrain variety high; arenas are keyed within it.
        seed = args.seed + session if args.seed else int.from_bytes(os.urandom(3), 'big')
        env['MUSHROOM_EXPEDITION_SEED'] = str(seed)
        env['MUSHROOM_DOJO_SEED'] = str(seed)
        print(f'dojo session {session + 1}/{args.sessions} seed={seed} mode={args.mode}', flush=True)
        before = set(reports.iterdir())
        code = subprocess.call(['/bin/sh', 'scripts/run-mushroom-java-survival.sh', str(args.jar)], cwd=ROOT, env=env)
        hud_debug = env.get('MUSHROOM_EXPEDITION_HUD_DEBUG', '1') != '0'
        for report in sorted(set(reports.iterdir()) - before):
            results = report / 'dojo-results.jsonl'
            if results.exists():
                with open(state_dir / 'results.jsonl', 'a') as out:
                    for line in results.read_text().splitlines():
                        row = json.loads(line)
                        row.update(session_seed=seed, report=report.name, hud_debug=hud_debug,
                                   source_revision=revision, fps_cap=args.fps, bridge_sha256=bridge_digest,
                                   tick_rate=int(env.get('MUSHROOM_EXPEDITION_TICK_RATE', 20)),
                                   platform={'darwin': 'mac'}.get(sys.platform, sys.platform))
                        out.write(json.dumps(row) + '\n')
        if code != 0:
            failures += 1
            print(f'dojo session exited {code}', file=sys.stderr, flush=True)
            if failures >= 3:
                break
        summary(argparse.Namespace(state=str(state_dir)))
    shutil.rmtree(inbox, ignore_errors=True)
    return 1 if failures else 0


def summary(args):
    state_dir = Path(args.state)
    rows = []
    results = state_dir / 'results.jsonl'
    if results.exists():
        rows = [json.loads(line) for line in results.read_text().splitlines() if line.strip()]
    out = {'tries': len(rows)}
    if rows:
        # Each drill reports its own success field; facing error only exists for walking.
        for field in ('reached', 'collected', 'survived', 'completed'):
            scored = [row for row in rows if field in row]
            if scored:
                out[field] = f'{sum(bool(row[field]) for row in scored)}/{len(scored)}'
        out['mean_score'] = round(sum(row.get('score', 0) for row in rows) / len(rows), 1)
        facing = [row['facingError'] for row in rows if 'facingError' in row]
        if facing:
            out['mean_facing_error'] = round(sum(facing) / len(facing), 1)
        out['biomes'] = len({row.get('biome') for row in rows})
    state_path = state_dir / 'state.json'
    if state_path.exists():
        state = json.loads(state_path.read_text())
        best = state['best']
        out.update(rounds=state['round'], best_score=best['score'], belt=belt(best['score']),
                   best_params=best['params'],
                   chains=[{'name': c['name'], 'T': round(c['temperature'], 2), 'rounds': c['rounds'],
                            'accepted': c['accepted'], 'improvements': c['improvements'],
                            'incumbent_score': c['incumbentScore']} for c in state['chains']])
    print(json.dumps(out, indent=2))
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest='command', required=True)
    r = sub.add_parser('run')
    r.add_argument('--state', help='state directory, defaulting to the selected drill under MushroomQA/dojo')
    r.add_argument('--drill', choices=tuple(DRILLS), help='drill name, defaulting to the thermostat focus for the standard state directory')
    r.add_argument('--level', type=int, choices=range(1, 11), help='fixed or confirmation arena level')
    r.add_argument('--follow-cam', action='store_true', help='show a third-person follow camera on Mac')
    r.add_argument('--dog', action='store_true', help='parkour with an owned Mushroom')
    r.add_argument('--mode', choices=['anneal', 'fixed', 'confirm'], default='anneal')
    r.add_argument('--tries', type=int, default=44)
    r.add_argument('--batch', type=int, default=6)
    r.add_argument('--sessions', type=int, default=1)
    r.add_argument('--port', type=int, default=47301)
    r.add_argument('--fps', type=int, default=60)
    r.add_argument('--seed', type=int, default=0)
    r.add_argument('--params')
    r.add_argument('--label')
    r.add_argument('--champion', help='confirm mode: JSON knobs over production to test instead of the annealed best')
    r.add_argument('--jar', type=Path, default=DEFAULT_JAR)
    r.add_argument('--baritone', action='store_true', help='load Baritone so params can use pathfinder=baritone')
    r.add_argument('--baritone-jar', type=Path, default=BARITONE_JAR)
    s = sub.add_parser('summary')
    s.add_argument('--state', required=True)
    args = parser.parse_args()
    if args.command == 'run' and args.dog and args.drill != 'parkour':
        parser.error('--dog requires the parkour drill')
    return run(args) if args.command == 'run' else summary(args)


if __name__ == '__main__':
    sys.exit(main())
