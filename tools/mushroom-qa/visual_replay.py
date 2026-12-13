"""Fill a missing public start on a reserved Mac seat during native replay."""
from concurrent.futures import CancelledError
from datetime import datetime, timezone
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
from threading import Event
import time

from class_outcomes import SAMPLE, cohort
from incidents import read_packet
from supervisor import epoch, write_json
from control import APPLICATION_PAUSE
from visual_review import MARKERS, SHA, SLUG, opportunity


def enabled(home, now):
    # The ordinary pool must have yielded the benchmark seats, as for standing trials.
    lane = read_packet(home / 'noelle-lane/status.json')
    return (not (home / APPLICATION_PAUSE).exists() and (home / 'dads-beast/paused').is_file()
            and lane.get('standing_pid') and not lane.get('draining')
            and 0 <= now - epoch(lane.get('observed_at')) < 180)


def practice(home, anchor):
    """Only the public Mac practice catalog may supply a restored start."""
    from bench import DEFINITIONS
    from fixtures import practice_cases, read_json
    from ladders import load_practice_catalog

    definitions = {row['id']: row for row in read_json(DEFINITIONS)}
    catalog = load_practice_catalog(home, 'mac', 3, definitions)
    segment = catalog.definitions.get(anchor['rung'])
    root = catalog.root / 'practice'
    if (not segment or segment['stage'] != anchor['context']['stage']
            or root.resolve() != home.resolve() / 'bench/ladders/mac/v3/practice'):
        return
    for start in practice_cases(root, segment):
        name, _, path = start
        if (path.resolve() != root.resolve() / anchor['rung'] / name
                or any((folder / flag).exists() for folder in (path, path.parent, root) for flag in MARKERS)
                or any((path / part).is_symlink() for part in ('world', 'fixture.json', 'restore.json'))
                or read_packet(path / 'fixture.json').get('cohort') in {'held-out', 'sealed'}):
            continue
        yield segment, start


def missing(home, path, now):
    case = read_packet(path)
    request = case.get('replay')
    if (not request or path.is_symlink() or not re.fullmatch(SLUG, path.stem) or case.get('slug') != path.stem
            or not 0 <= now - request['requested'] < 3600 or not re.fullmatch(SHA, request['revision'])):
        return
    anchor = case['anchor']
    context = anchor['context']
    runs = home / 'bench/runs'
    if (context['walk_driver'] != 'baritone' or context['drill']
            or (context['mode'], context['policy']) not in {('fresh', 'rules'), ('restore', 'rules'), ('restore', 'hybrid')}
            or opportunity(runs, Path(anchor['trial'])) != anchor):
        return
    revision = request['revision']
    if request['side'] == 'before':
        if revision != anchor['revision'] or case.get('baseline'):
            return
    elif request['side'] != 'after' or not any(
            row['pin']['revision'] == revision and row['pin']['fix'] == case['verified_pin']['fix']
            for row in case.get('collecting', {}).values()):
        return
    # Check again near admission. Another experiment can fill the gap between incident worker visits.
    seen = {row['seed'] for row in cohort(home, anchor, revision, lower=request['since'])}
    if len(seen) >= SAMPLE:
        return
    # A baseline also needs an entire post-fix cohort.
    job = dict(revision=revision, side=request['side'], anchor=anchor, slug=path.stem,
               remaining=SAMPLE - len(seen) + (SAMPLE if request['side'] == 'before' else 0))
    if context['mode'] == 'restore':
        # A seed can have several checkpoints. Reuse the actual baseline archive.
        archives = {Path(row['trial']).relative_to(runs).parts[2] for row in case.get('baseline', ())
                    if row['seed'] in request['seeds']}
        for _, (name, seed, _path) in practice(home, anchor):
            if str(seed) not in seen and (request['side'] == 'before' or name in archives):
                return dict(job, seed=str(seed), archive=name)
    else:
        for seed in request['seeds']:
            if seed not in seen and str(int(seed)) == seed and -(2**63) <= int(seed) < 2**63:
                return dict(job, seed=seed)


def next_job(home, records, now):
    pending = []
    for path in (home / 'meta-supervisor/visual-classes').glob('*.json'):
        last = read_packet(records / path.name)
        if last.get('retry_at', 0) > now:
            continue
        try:
            job = missing(home, path, now)
        except (OSError, KeyError, ValueError) as error:
            # A bad fixture must not prevent unrelated cases from running.
            records.mkdir(mode=0o700, exist_ok=True)
            write_json(records / path.name, dict(last, error=str(error)[:256], retry_at=now + 1800))
            continue
        if job:
            pending.append((job['remaining'], last.get('started', 0), path, job))
    return min(pending)[-2:] if pending else None


def run(home, job, slot, lease, stop, receipt, state):
    from bench import DEFINITIONS, installed_walk_profile, native_bridge
    from fixtures import read_json, sha256
    from worker import REPO, clean_source_build, launch_trial, snapshot, unpack
    from world_variety import seed_case

    revision = job['revision']
    subprocess.run(['git', 'merge-base', '--is-ancestor', revision, 'origin/main'], cwd=REPO, check=True)
    anchor = job['anchor']
    if anchor['context']['mode'] == 'restore':
        from fixtures import verify_prepared_manifest
        segment, case = next(((spec, start) for spec, start in practice(home, anchor)
                              if start[:2] == (job['archive'], int(job['seed']))), (None, None))
        if not case:
            raise ValueError('Missing matching public practice archive')
        verify_prepared_manifest(case[2] / 'restore.json', segment, case[1])
    else:
        segment = next((s for s in read_json(DEFINITIONS) if s['id'] == anchor['rung']
                        and s['stage'] == anchor['context']['stage'] and s['start']['kind'] == 'fresh'), None)
        case = seed_case(int(job['seed']))
    profile = installed_walk_profile(home, 'mac')
    runtime = home / 'mac-runtime'
    digest = profile.get('baritone_sha256')
    bridge = native_bridge(home, profile.get('bridge_sha256'))
    if (not segment or not digest or not bridge or sha256(bridge) != profile.get('bridge_sha256')
            or not clean_source_build(Path(anchor['trial']), anchor['revision'], digest)):
        raise ValueError('Missing matching public launch profile')
    jar = runtime / f'baritone-{digest}.jar'
    if sha256(jar) != digest:
        raise ValueError('Mac walking artifact differs from its pin')
    segment['baritone_sha256'] = digest
    segment.setdefault('environment', {}).update(
        MUSHROOM_EXPEDITION_WATCHER='1', MUSHROOM_EXPEDITION_LIVE_VIEW='1', MUSHROOM_EXPEDITION_POLICY=anchor['context']['policy'],
        MUSHROOM_EXPEDITION_WALK_DRIVER='baritone', MUSHROOM_EXPEDITION_BARITONE_JAR=str(jar))
    archive, checksum = snapshot(revision, home / 'bench/snapshots')
    with tempfile.TemporaryDirectory(prefix='mushroom-visual-', dir='/private/tmp') as td:
        source = Path(td)
        unpack(archive, checksum, source, revision)
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
        out = home / 'bench/runs' / revision / anchor['rung'] / case[0] / (stamp + '-visual-' + job['slug'])
        state.update(output=str(out), snapshot_sha256=checksum, bridge_sha256=sha256(bridge), baritone_sha256=digest)
        write_json(receipt, state)
        if stop.is_set() or not enabled(home, time.time()):
            raise CancelledError()
        result = launch_trial(runtime, bridge, revision, source, out, segment, case, slot, lease, 20, stop)
    row = opportunity(home / 'bench/runs', Path(result['report']))
    if (not row or row['context'] != anchor['context'] or row['revision'] != revision
            or row['rung'] != anchor['rung'] or row['seed'] != job['seed']
            or ('archive' in job and Path(row['trial']).relative_to(home / 'bench/runs').parts[2] != job['archive'])):
        raise ValueError('No comparable public trial')
    return row


def tick(home, records, now):
    if not enabled(home, now):
        return
    tools = home / 'release-autopilot/source/tools'
    sys.path.insert(0, str(tools / 'mushroom-bench'))
    selected = next_job(home, records, now)
    if not selected:
        return
    path, job = selected
    from bench_mix import request_work
    from review_backpressure import ReviewBackpressure
    from worker import admit_workers

    if not ReviewBackpressure(home, 'mac').allows_admission():
        return
    stop = Event()
    previous = signal.signal(signal.SIGTERM, lambda *_: stop.set())
    pool = home / 'dads-beast'
    try:
        def cancelled():
            return stop.is_set() or not enabled(home, time.time())

        with request_work(pool, 'mac', 'exploration'):
            try:
                (slot, lease), = admit_workers(pool, 1, 25, 'mac', defer_to_gate=True, cancelled=cancelled)
            except TimeoutError:
                return
        with lease:
            if cancelled() or missing(home, path, time.time()) != job:
                return
            records.mkdir(mode=0o700, exist_ok=True)
            receipt = records / path.name
            started = time.time()
            state = dict(job, slot=slot, started=started, retry_at=started + 1800)
            write_json(receipt, state)
            try:
                row = run(home, job, slot, lease, stop, receipt, state)
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                state.update(error=str(error)[:256], retry_at=time.time() + 1800)
            else:
                state.update(trial=row['trial'], retry_at=0)
            write_json(receipt, dict(state, finished=time.time()))
    except CancelledError:
        return
    finally:
        signal.signal(signal.SIGTERM, previous)
