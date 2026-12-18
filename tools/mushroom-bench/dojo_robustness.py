"""Opt-in practice probes, outside curriculum, transfer sessions and release gates."""
from argparse import ArgumentParser
from datetime import datetime, timezone
from pathlib import Path
from random import Random
from statistics import mean
import json
import re

from dojo_jobs import DRILLS, native_rows, run_sessions
from file_violations import filing_lock
from fixtures import write_json

AXES = ('low-fps', 'distance', 'tick-spike', 'input-jitter', 'chunk-load')
IDENTITY = ('drill', 'level', 'session_seed', 'arena', 'fingerprint', 'platform', 'source_revision',
            'bridge_sha256', 'tick_rate')


def draw(seed, drill='walk'):
    axes = AXES if drill in ('walk', 'log', 'survive') else AXES[:-1]
    return Random(f'dojo-stress:{seed}').choice(axes)


def compare(base, stressed, restored, axis):
    if axis not in AXES or not base or not len(base) == len(stressed) == len(restored):
        raise ValueError('Incomplete practice triplet')
    for rows in zip(base, stressed, restored):
        if not rows[0].get('fingerprint') or any(len({row[k] for row in rows}) != 1 for k in IDENTITY):
            raise ValueError('Mismatched builds or arenas')
        for row, expected in zip(rows, ('clean', axis, 'clean')):
            data = row.get('stress') or {}
            if (data.get('axis') != expected or data.get('seed') != row['session_seed'] + row['arena']
                    or not 0 <= row['score'] <= 100):
                raise ValueError('Invalid perturbation receipt')
            if expected == 'input-jitter':
                if not data['inputs'] or not 40 * data['inputs'] <= data['requested_ms'] <= 120 * data['inputs'] \
                        or data['elapsed_ms'] < data['requested_ms'] * .9:
                    raise ValueError('Input delay not measured')
            elif data.get('requested_ms') != 0:
                raise ValueError('Input delay leaked across arms')
    return dict(axis=axis, pairs=len(base), clean=round(mean(r['score'] for r in base), 1),
                perturbed=round(mean(r['score'] for r in stressed), 1),
                restored=round(mean(r['score'] for r in restored), 1))


def measurements(report, axis):
    options = None
    stalls = []
    with (report / 'game.log').open(errors='replace') as log:
        for line in log:
            if match := re.search(r'Dojo practice axis=([\w-]+) fps=(\d+) render=(\d+) simulation=(\d+)', line):
                if match[1] == axis:
                    options = list(map(int, match.groups()[1:]))
            if match := re.search(r'Dojo practice ([\w-]+) elapsed_ms=(\d+)', line):
                if match[1] != axis:
                    raise ValueError('Unexpected stall on the control')
                stalls.append(int(match[2]))
    if not options or (axis == 'low-fps' and options[0] != 20) or (axis == 'distance' and options[1:] != [4, 5]):
        raise ValueError('Missing native settings confirmation')
    if axis in ('chunk-load', 'tick-spike') and (not stalls or min(stalls) < (95 if axis == 'chunk-load' else 150)):
        raise ValueError('No measured native delay')
    return dict(options=options, stalls_ms=stalls)


def retry_restore(base, stress, restored):
    """Retry only terrain drift on the restoration, never a score or failed intervention."""
    if base['options'] != restored['options'] or restored.get('stalls_ms'):
        return False
    if not len(base['rows']) == len(stress['rows']) == len(restored['rows']):
        return False
    mismatch = False
    for first, trial, last in zip(base['rows'], stress['rows'], restored['rows']):
        if (not first.get('fingerprint') or not last.get('fingerprint')
                or any(first[k] != trial[k] for k in IDENTITY)
                or any(first[k] != last[k] for k in IDENTITY if k != 'fingerprint')):
            return False
        mismatch |= first['fingerprint'] != last['fingerprint']
    return mismatch


def practice(qa, lane, revision, drill, level, seed, count, axis):
    if not re.fullmatch('[a-f0-9]{40}', revision) or not 1 <= level <= DRILLS[drill]['max_level']:
        raise ValueError('Supply an exact revision and supported level')
    axis = axis or draw(seed, drill)
    if axis == 'chunk-load' and drill not in ('walk', 'log', 'survive'):
        raise ValueError('Chunk loading needs a natural terrain drill')
    if not 0 <= seed <= 2**53 - count - 1:
        raise ValueError('Use a nonnegative, exactly representable practice seed')
    def run_arm(which, condition):
        name = f'dojo-{drill}-{which}'
        profile = dict(drill=drill, level=level, seeds=[seed], practice_stress=condition, watch=False)
        result = run_sessions(qa, revision, lane, {name: profile}, count)
        item, = result['segments'][name]['runs']
        rows = native_rows(result, item, drill, level, count)
        return dict(rows=rows, **measurements(Path(item['report']), condition))

    arms = [run_arm('before', 'clean'), run_arm('stress', axis), run_arm('after', 'clean')]
    rejected = None
    if retry_restore(*arms):
        rejected = arms[-1]
        arms[-1] = run_arm('after', 'clean')
    publish_comparison(qa, lane, revision, drill, level, seed, axis, arms, rejected)


def publish_comparison(qa, lane, revision, drill, level, seed, axis, arms, rejected=None):
    if rejected and not retry_restore(*arms[:2], rejected):
        raise ValueError('Only terrain drift can replace a restoration')
    before, trial, after = [arm['options'] for arm in arms]
    expected = list(before)
    if axis == 'low-fps':
        expected[0] = 20
    elif axis == 'distance':
        expected[1:] = [4, 5]
    if before != after or trial != expected or (axis in ('low-fps', 'distance') and trial == before):
        raise ValueError('Client settings did not change and recover')
    score = compare(*(arm['rows'] for arm in arms), axis)
    receipt = dict(**score, at=datetime.now(timezone.utc).isoformat(), drill=drill, level=level,
                   seed=seed, revision=revision, lane=lane)
    first = arms[0]['rows'][0]
    if (lane, revision, drill, level, seed) != tuple(first[k] for k in
            ('platform', 'source_revision', 'drill', 'level', 'session_seed')):
        raise ValueError('Practice inputs differ from receipts')
    if rejected:
        receipt['restore_retry'] = 'terrain fingerprint mismatch'
    folder = qa / 'dojo' / drill / 'robustness'
    folder.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    write_json(folder / f'{stamp}.json', dict(**receipt, arms=arms, rejected_restore=rejected))
    with filing_lock(folder / 'results.lock', blocking=True):
        with (folder / 'results.jsonl').open('a') as handle:
            handle.write(json.dumps(receipt) + '\n')
    print(json.dumps(receipt))


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('qa', type=Path)
    parser.add_argument('lane', choices=['mac', 'linux'])
    parser.add_argument('revision')
    parser.add_argument('drill', choices=tuple(DRILLS))
    parser.add_argument('seed', type=int)
    parser.add_argument('--axis', choices=AXES)
    parser.add_argument('--level', type=int, default=1)
    parser.add_argument('--count', type=int, choices=range(1, 21), default=4)
    practice(**vars(parser.parse_args()))
