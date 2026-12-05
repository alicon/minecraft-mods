"""Skill dojo (#301) summary for Multiverse: belts, levels, annealing temperature and recent tries."""
import json
from collections import deque
from pathlib import Path

BELTS = [('white', 0), ('yellow', 50), ('orange', 60), ('green', 70), ('blue', 80), ('brown', 88), ('black', 95)]
MIN_SAMPLES = 12
RECENT = 12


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
    return {key: row.get(key) for key in (
        'at', 'try', 'arm', 'score', 'reached', 'collected', 'survived', 'biome', 'level', 'ticks',
        'facingError', 'mobs', 'reason') if row.get(key) is not None}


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
    summary = {'drill': folder.name, 'tries': len(recent),
               'recent': [_try_row(row) for row in recent[-RECENT:]][::-1]}
    if recent:
        summary['biomes'] = len({row.get('biome') for row in recent if row.get('biome')})
        summary['mean_score'] = round(sum(row.get('score', 0) for row in recent) / len(recent), 1)
    if state:
        best = state.get('best') or {}
        crowned = best.get('score') is not None and (best.get('samples') or 0) >= MIN_SAMPLES
        summary.update(
            level=state.get('level', 1), rounds=state.get('round', 0),
            best_score=round(best['score'], 1) if crowned else None,
            best_samples=best.get('samples') if crowned else None,
            belt=belt(best['score']) if crowned else 'white',
            best_params=best.get('params') if crowned else None,
            chains=[{'name': chain['name'], 'temperature': round(chain['temperature'], 3),
                     'rounds': chain['rounds'], 'accepted': chain['accepted'],
                     'improvements': chain['improvements']} for chain in state.get('chains', [])],
            last_rounds=[{key: entry.get(key) for key in ('round', 'chain', 'delta', 'accepted', 'temperatureAfter')}
                         for entry in state.get('history', [])[-8:]][::-1],
            confirmations=[{key: entry.get(key) for key in ('at', 'level', 'n', 'minPairs', 'complete', 'ablation', 'baseMean', 'candidateMean', 'meanDiff', 'ci95', 'p')}
                           for entry in state.get('confirmations', [])[-3:]][::-1],
        )
    return summary


def summary(qa_home):
    root = Path(qa_home) / 'dojo'
    drills = [drill_summary(folder) for folder in sorted(root.iterdir()) if folder.is_dir()] if root.is_dir() else []
    return {'drills': drills, 'belts': [name for name, _ in BELTS]}
