"""Skill dojo (#301) summary for Multiverse: belts, levels, annealing temperature and recent tries."""
import json
import re
import sqlite3
import sys
from collections import deque
from contextlib import closing
from pathlib import Path
from datetime import datetime, timezone

from dojo_highlights import DAY, KINDS, highlight, read_clip, reel

BELTS = [('white', 0), ('yellow', 50), ('orange', 60), ('green', 70), ('blue', 80), ('brown', 88), ('black', 95)]
MIN_SAMPLES = 12
RECENT = 12
START_AXES = ('offset', 'facing', 'time', 'weather', 'extra_food', 'health', 'hunger', 'difficulty', 'mob_density', 'nearby')


def belt(score):
    return [name for name, floor in BELTS if (score or 0) >= floor][-1] if score is not None else None


def _tail(path, limit):
    rows = deque(maxlen=limit)
    try:
        with open(path) as handle:
            for line in handle:
                if line.strip():
                    rows.append(line)
    except FileNotFoundError:
        return []
    out = []
    for line in rows:
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return out


def _try_row(row):
    public = {key: row.get(key) for key in (
        'at', 'try', 'arm', 'score', 'reached', 'collected', 'survived', 'completed', 'cleared', 'total', 'falls', 'ticks', 'dogVariant', 'dog_cleared', 'dog_falls', 'dog_regrouped', 'biome', 'level',
        'facingError', 'mobs', 'reason') if row.get(key) is not None}
    if conditions := row.get('start_conditions'):
        public['start_conditions'] = {key: conditions[key] for key in START_AXES if key in conditions}
    return public


def portfolio_summary(state):
    best = state.get('best') or {}
    if best.get('score') is None and state.get('elites'):
        best = max(state['elites'].values(), key=lambda elite: elite['level'])
    crowned = best.get('score') is not None and (best.get('samples') or 0) >= MIN_SAMPLES
    chains = []
    for chain in state.get('chains', []):
        rounds = chain['rounds']
        chains.append({
            'name': chain['name'], 'temperature': round(chain['temperature'], 3),
            'rounds': rounds, 'accepted': chain['accepted'], 'improvements': chain['improvements'],
            'accept_rate': round(chain['accepted'] / rounds, 3) if rounds else None,
            'pairs': chain.get('pairs'), 'score': chain.get('incumbentScore'),
        })
    return {
        'level': state.get('level', 1), 'rounds': state.get('round', 0),
        'best_score': round(best['score'], 1) if crowned else None,
        'best_samples': best.get('samples') if crowned else None,
        'best_level': best.get('level') if crowned else None,
        'belt': belt(best['score']) if crowned else 'white',
        'best_params': best.get('params') if crowned else None,
        'provisional_score': (state.get('provisional') or {}).get('score'),
        'chains': chains,
        'last_rounds': [{key: entry.get(key) for key in ('round', 'chain', 'delta', 'accepted', 'temperatureAfter', 'mutation')}
                        for entry in state.get('history', [])[-8:]][::-1],
    }


def fleet_portfolios(folder):
    portfolios = []
    for lane in ('mac', 'linux'):
        states = []
        for path in (folder / 'tuning' / lane).glob('*.json'):
            if path.is_symlink() or not re.fullmatch(r'[0-9a-f]{40}', path.stem):
                continue
            try:
                state = json.loads(path.read_text())
            except (OSError, ValueError):
                continue
            if state.get('optimizer') == 'portfolio' and state.get('drill') == folder.name:
                states.append(state)
        if states:
            state = max(states, key=lambda item: item.get('updated_at', ''))
            portfolios.append({**portfolio_summary(state), 'platform': lane,
                               'source_revision': state.get('source_revision'), 'preview': state.get('preview'),
                               'updated_at': state.get('updated_at')})
    return portfolios


def verified_trial_tags(qa_home):
    """Count public trial evidence once per drill and report over the past week."""
    database = (Path(qa_home) / 'knowledge/knowledge.sqlite3').resolve()
    if not database.is_file():
        return []
    try:
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True, timeout=0.25)) as db:
            return [{'drill': drill, 'tag': tag, 'count': count}
                    for drill, tag, count in db.execute("""
                        SELECT segment, tag, COUNT(*) FROM run_postmortem JOIN verified_trial_tag USING(report)
                        WHERE finished_at >= date('now', '-7 days')
                          AND julianday(finished_at) >= julianday('now', '-7 days')
                        GROUP BY segment, tag ORDER BY segment, tag""")]
    except sqlite3.Error:  # Older QA installations may not have collected any tags yet.
        return []


def system_thermostat(qa_home):
    database = (Path(qa_home) / 'knowledge/knowledge.sqlite3').resolve()
    if not database.is_file():
        return None
    try:
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True, timeout=0.25)) as db:
            row = db.execute('SELECT snapshot FROM improvement_cycle ORDER BY hour DESC LIMIT 1').fetchone()
        if row:
            state = json.loads(row[0])
            return {key: state.get(key) for key in ('temperature', 'entropy', 'measured_at')}
    except (ValueError, sqlite3.Error):
        pass
    return None


def robustness(folder):
    """Most recent complete comparison per stress condition. Never mix with belt scores."""
    path = folder / 'robustness' / 'results.jsonl'
    if path.is_symlink() or path.parent.is_symlink():
        return []
    latest = {}
    for row in reversed(_tail(path, 100)):
        if not isinstance(row, dict) or row.get('axis') not in (
                'low-fps', 'distance', 'tick-spike', 'input-jitter', 'chunk-load'):
            continue
        if (type(row.get('pairs')) is not int or not 1 <= row['pairs'] <= 20
                or type(row.get('level')) is not int or type(row.get('seed')) is not int
                or row.get('lane') not in ('mac', 'linux') or not re.fullmatch('[a-f0-9]{40}', str(row.get('revision')))
                or any(type(row.get(k)) not in (int, float) or not 0 <= row[k] <= 100
                       for k in ('clean', 'perturbed', 'restored'))):
            continue
        latest.setdefault(row['axis'], {k: row.get(k) for k in ('axis', 'seed', 'level', 'lane', 'at', 'revision',
                                                               'clean', 'perturbed', 'restored', 'pairs')})
    return list(latest.values())


def drill_summary(folder):
    folder = Path(folder)
    state = None
    try:
        state = json.loads((folder / 'state.json').read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        pass
    recent = _tail(folder / 'results.jsonl', 400)
    # The live session writes to its report folder first; show those tries too.
    reports = sorted((folder / 'reports').glob('*/dojo-results.jsonl'), key=lambda p: p.stat().st_mtime) \
        if (folder / 'reports').is_dir() else []
    if reports:
        live = _tail(reports[-1], 400)
        seen = {(row.get('at'), row.get('try')) for row in recent}
        recent += [row for row in live if (row.get('at'), row.get('try')) not in seen]
    summary = {'drill': folder.name, 'tries': len(recent), 'clip': clip(folder),
               'recent': [_try_row(row) for row in recent[-RECENT:]][::-1]}
    if recent:
        summary['biomes'] = len({row.get('biome') for row in recent if row.get('biome')})
        summary['mean_score'] = round(sum(row.get('score', 0) for row in recent) / len(recent), 1)
    if comparisons := robustness(folder):
        summary['robustness'] = comparisons
    fleets = fleet_portfolios(folder)
    if fleets:
        summary['portfolios'] = fleets
    if state:
        summary.update(portfolio_summary(state))
        summary['confirmations'] = [
            {key: entry.get(key) for key in ('at', 'level', 'n', 'minPairs', 'complete', 'ablation',
                                             'baseMean', 'candidateMean', 'meanDiff', 'ci95', 'p')}
            for entry in state.get('confirmations', [])[-3:]][::-1]
    return summary


DRILL_NAME = re.compile(r'[a-z][a-z0-9_-]{0,31}')
FRAME_NAME = re.compile(r'frame-[0-9]{3}\.png')
MAX_FRAME = 4 * 1024 * 1024


def clip(folder):
    """The drill's best-try highlight clip, if one was kept."""
    return read_clip(Path(folder) / 'best-clip')


def clip_frame(qa_home, drill, frame, day=None, kind=None):
    """One PNG of a drill's best-try clip; names are validated so no other file can be read."""
    if not DRILL_NAME.fullmatch(drill or '') or not FRAME_NAME.fullmatch(frame or ''):
        return None
    root = (Path(qa_home) / 'dojo').resolve()
    if day or kind:
        if not DAY.fullmatch(day or '') or kind not in KINDS:
            return None
        folder = root / drill / 'highlights' / day / kind
    else:
        folder = root / drill / 'best-clip'
    path = folder / frame
    if folder.resolve() != folder or path.is_symlink() or not path.is_file():
        return None
    try:
        with path.open('rb') as source:
            pixels = source.read(MAX_FRAME + 1)
    except OSError:
        return None
    return pixels if len(pixels) <= MAX_FRAME and pixels.startswith(b'\x89PNG\r\n\x1a\n') else None


def summary(qa_home, live=(), highlight_key=None):
    root = Path(qa_home) / 'dojo'
    known = {folder.name: drill_summary(folder) for folder in sorted(root.glob('*'))
             if folder.is_dir() and not folder.is_symlink() and DRILL_NAME.fullmatch(folder.name)}
    for view in live:
        if drill := (view.get('dojo') or {}).get('drill'):
            row = known.setdefault(drill, {'drill': drill, 'tries': 0, 'recent': []})
            row.setdefault('live', []).append(view)
    result = {'drills': list(known.values()), 'belts': [name for name, _ in BELTS],
              'highlights': reel(root, datetime.now(timezone.utc).date())}
    if picked := highlight(root.resolve(), highlight_key):
        if not any((row['drill'], row['day'], row['kind']) == (picked['drill'], picked['day'], picked['kind'])
                   for row in result['highlights']):
            result['highlights'].insert(0, picked)
    result['verified_tags'] = verified_trial_tags(qa_home)
    thermostat = system_thermostat(qa_home)
    if thermostat:
        result['thermostat'] = thermostat
    if Path(__file__).with_name('dojo_curriculum.py').is_file():
        from dojo_curriculum import DRILLS, board
    else:
        module = Path(__file__).resolve().parents[1] / 'mushroom-dojo'
        if str(module) not in sys.path:
            sys.path.insert(0, str(module))
        from curriculum import DRILLS, board

    latest = {}
    for grade in sorted(board(root), key=lambda row: row['last_at']):
        latest[grade['drill'], grade['platform']] = grade
    result['curriculum'] = [
        {'drill': key, 'title': lesson['title'], 'group': lesson['group'], 'max_level': lesson['max_level'],
         'lanes': [grade for (name, _), grade in latest.items() if name == key]}
        for key, lesson in DRILLS.items()
    ]
    return result
