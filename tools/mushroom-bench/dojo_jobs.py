"""Submit short curriculum batches through the existing Java benchmark admission."""
from argparse import ArgumentParser, Namespace
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

from file_violations import filing_lock
from fixtures import read_json, write_json
from world_variety import seed_case

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/mushroom-dojo'))
from curriculum import DRILLS, MINIMUM, board, matching, recommend, rows_in  # noqa: E402


def installed(revision):
    return subprocess.run(['git', 'cat-file', '-e', f'{revision}:tools/mushroom-dojo/curriculum.json'],
                          cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def batch(qa, revision, lane, drill, level, seed, count, directory, *, priority=False, bridge_source=None):
    from bench import run
    from gate_runtime import prepare_linux_revisions

    directory.mkdir(parents=True, exist_ok=True)
    output = directory / 'results.jsonl'
    if output.is_file():
        return output
    if not installed(revision):
        raise ValueError('The revision does not contain the curriculum runtime')
    if lane == 'linux':
        prepare_linux_revisions(qa, bridge_source or revision, [revision])
    segment_id = f'dojo-{drill}'
    marker = f'Dojo {drill} finished '
    segment = {'id': segment_id, 'stage': 'dojo', 'start': {'kind': 'fresh', 'origin': 'assisted'},
               'max_ticks': count * 1_500 + 400,
               'pass': {'status': 'finished', 'native_markers': [marker], 'log_markers': ['Benchmark native | ' + marker]},
               'environment': {'MUSHROOM_DOJO_DRILL': drill, 'MUSHROOM_DOJO_LEVEL': str(level),
                               'MUSHROOM_DOJO_TRIES': str(count), 'MUSHROOM_DOJO_SEED': str(seed)}}
    result = run(Namespace(revision=revision, segments=[segment_id], k=1, host=lane, baseline=False,
                           tick_rate=20, slot_wait=3600 if priority else 300, hud_debug=None, chat_debug=False,
                           baritone_jar=None, gate_preview=True, gate_priority=priority,
                           world_roster={segment_id: [seed_case(seed)]}, world_pool={'purpose': 'Dojo curriculum'},
                           resume=[], reattach=[], reattach_mac=[]), qa, {segment_id: segment})
    run_row, = result['segments'][segment_id]['runs']
    if run_row['outcome'] != 'pass':
        raise RuntimeError(f"Dojo {drill} batch has no complete native receipt ({run_row['outcome']})")
    report = Path(run_row['report'])
    rows = list(rows_in(report / 'dojo-results.jsonl'))
    if len(rows) != count or any(row.get('drill') != drill or row.get('level') != level
                                 or not row.get('committed_profile') for row in rows):
        raise RuntimeError('Incomplete or non-production Dojo tries')
    fps = run_row.get('fps_cap', 120)
    for row in rows:
        row.update(source_revision=revision, platform=lane, fps_cap=fps, tick_rate=20,
                   bridge_sha256=result['bridge_sha256'], hud_debug=result['hud_debug'],
                   session_seed=seed, origin='assisted', report=str(report))
    staging = output.with_suffix('.tmp')
    staging.write_text(''.join(json.dumps(row) + '\n' for row in rows), encoding='utf-8')
    staging.replace(output)
    return output


def matched_drills(qa, row, candidate, directory):
    """Give each matching category a cheap preflight before claiming the full natural gate."""
    if not installed(row['base']):
        return []
    if not installed(candidate):
        raise ValueError('The candidate removed the production curriculum runtime')
    lane = row['lane']
    grades = {grade['drill']: grade for grade in board(qa / 'dojo', {lane: row['base']})}
    matches = matching(row.get('category') or row['target'])
    ranked = sorted(matches, key=lambda drill: (grades.get(drill, {}).get('rate') is not None,
                                               grades.get(drill, {}).get('rate') or 0, drill))
    primary = ranked[0] if ranked else 'survive'
    group = DRILLS[primary]['group']
    related = [drill for drill in ranked[1:] if DRILLS[drill]['group'] == group]
    selected = [primary, *related[:1]]
    changed = subprocess.check_output(['git', 'diff', '--name-only', row['base'], candidate], cwd=ROOT, text=True)
    if 'expedition-agility' in changed and 'parkour' not in selected:
        selected.append('parkour')
    seed = int(sha256(f"{row['issue']}:{candidate}:{lane}".encode()).hexdigest()[:10], 16)
    path = directory / 'dojo-transfer.json'
    if path.is_file():
        cached = read_json(path)
        if cached['base'] != row['base'] or cached['candidate'] != candidate or cached['host'] != lane:
            raise ValueError('The Dojo transfer plan belongs to a different revision or host')
        profiles = cached['drills']
    else:
        profiles = {drill: grades.get(drill, {}).get('level', 1) for drill in selected}
        write_json(path, {'base': row['base'], 'candidate': candidate, 'host': lane, 'drills': profiles})
    args = []
    for drill, level in profiles.items():
        pair = [batch(qa, sha, lane, drill, level, seed, MINIMUM + 3, directory / 'dojo' / drill / role,
                      priority=True, bridge_source=row['base'])
                for role, sha in (('base', row['base']), ('candidate', candidate))]
        args.extend(['--dojo-evidence', *map(str, pair)])
    return args


def queue_practice(qa, pins, busy, db, as_of):
    for lane, revision in pins.items():
        if lane in busy or not installed(revision):
            continue
        ratings = board(qa / 'dojo', {lane: revision})
        known = {row['drill']: row for row in ratings}
        hour = int(as_of.timestamp() // 3600)
        focus = recommend(db, as_of, ratings=ratings, pins=(revision,))
        available = [item['drill'] for item in focus
                     if known.get(item['drill'], {}).get('mastered', 0) < DRILLS[item['drill']]['max_level']
                     and not (known.get(item['drill'], {}).get('n', 0) >= MINIMUM
                              and known[item['drill']]['rate'] == 0)]
        if not available:
            available = [skill for skill in DRILLS if skill not in known]
        if not available and hour % 4 == 0 and focus:
            available = [focus[0]['drill']]
        if not available:
            continue
        drill = available[0]
        level = known.get(drill, {}).get('level', 1)
        job = qa / 'dojo' / '.queue' / lane / str(hour)
        job.mkdir(parents=True, exist_ok=True)
        scheduled = job / 'scheduled.json'
        with filing_lock(job / 'dispatch.lock'):
            if scheduled.exists():
                continue
            write_json(scheduled, {'revision': revision, 'drill': drill, 'level': level})
        # An hourly burst is bounded and competes for an ordinary slot behind queued gates.
        with (job / 'job.log').open('ab') as log:
            subprocess.Popen([sys.executable, '-B', str(Path(__file__)), str(qa), str(job), lane, revision, drill,
                              str(level), str(hour * 100 + int(sha256(lane.encode()).hexdigest()[:2], 16))],
                             cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)


def practice(qa, directory, lane, revision, drill, level, seed):
    from bench import production_pin

    with filing_lock(qa / 'dojo' / '.queue' / lane / 'lane.lock'):
        done = directory / 'imported.json'
        if done.exists() or production_pin(qa, lane) != revision:
            return
        report = batch(qa, revision, lane, drill, level, seed, 8, directory)
        target = qa / 'dojo' / drill / 'results.jsonl'
        target.parent.mkdir(parents=True, exist_ok=True)
        with filing_lock(target.with_suffix('.lock')):
            counted = {(r.get('source_revision'), r.get('platform'), r.get('session_seed'), r.get('arena'))
                       for r in rows_in(target)}
            with target.open('a', encoding='utf-8') as output:
                for row in rows_in(report):
                    key = (row['source_revision'], row['platform'], row['session_seed'], row['arena'])
                    if key not in counted:
                        output.write(json.dumps(row) + '\n')
        write_json(done, {'drill': drill, 'level': level, 'seed': seed})


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('qa', type=Path)
    parser.add_argument('directory', type=Path)
    parser.add_argument('lane', choices=('mac', 'linux'))
    parser.add_argument('revision')
    parser.add_argument('drill', choices=tuple(DRILLS))
    parser.add_argument('level', type=int)
    parser.add_argument('seed', type=int)
    args = parser.parse_args()
    practice(**vars(args))
