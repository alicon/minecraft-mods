#!/usr/bin/env python3
"""Reconcile qualified Java releases and collect their fresh-start checks."""

import argparse
from contextlib import ExitStack, contextmanager
from datetime import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
from secrets import randbelow
import shutil
import signal
import subprocess
import sys
import tempfile
from threading import Event
from time import monotonic, sleep, time

import release
from fixture_runner import FixtureDrainError, run_builder
from java_policy import OUTCOMES, PAIR_COUNT, matched_stage, qualified
from main_qualification import END_PRACTICE, MAC_STOP, REVISION, application_paused, qualify_main

sys.path.insert(0, str(release.REPO / 'tools/mushroom-bench'))
from bench import DEFINITIONS, native_bridge
from bench_mix import mix, waiting
from fixtures import add_practice_fixtures, practice_cases, sha256, tar_digest, unpack, world_entries
from ladders import load_practice_catalog
from linux_benchmark import LinuxBenchmark
from linux_storage import RUNTIME_IDLE_SECONDS
from linux_worker import collect_linux_trial, inspect_linux_trial, launch_linux_trial
from mac_retention import make_room_for_mac_trial
from mac_disk import MAC_DISK_CEILING_PERCENT, volume_has_room
from worker import admit_workers, mac_trial_disk_has_room, queue_gate_trials, snapshot
from gate_runtime import prepare_linux_revisions

_QA_TOOLS = release.REPO / 'tools/mushroom-qa'
if _QA_TOOLS.is_dir() and str(_QA_TOOLS) not in sys.path:
    sys.path.insert(0, str(_QA_TOOLS))
try:
    import live_telemetry
except ImportError:
    live_telemetry = None


def publish_stage(home, mode, phase, *, revision=None, target=None, step=None, started_at=None):
    """Atomically publish release autopilot progress to $QA_HOME/release-autopilot/{mode}-status.json."""
    try:
        now_iso = live_telemetry.utc_now() if live_telemetry is not None else release.timestamp()
        payload = {
            'pid': os.getpid(),
            'mode': str(mode),
            'phase': str(phase),
            'revision': revision,
            'target': target,
            'step': step,
            'started_at': started_at or now_iso,
            'updated_at': now_iso,
        }
        status_file = Path(home) / 'release-autopilot' / f'{mode}-status.json'
        if live_telemetry is not None:
            return live_telemetry.write_json_atomic(status_file, payload)
        status_file.parent.mkdir(parents=True, exist_ok=True)
        release.save(status_file, payload)
        return True
    except Exception:
        return False


CURRENT_FIXTURE_SEAT_WAIT_SECONDS = 20 * 60
CURRENT_ARM_SEAT_WAIT_SECONDS = 60


def production_path(home, candidate):
    return home / 'releases' / f"production-{candidate['target']}.json"


def register(home, candidate_id, path):
    if not release.QUEUE_ID.fullmatch(candidate_id):
        raise ValueError('Use the candidate ID returned by submit')
    queue = home / 'releases'
    work = queue / candidate_id
    with release.lock(queue / 'release.lock'):
        candidate = release.load(work / 'release.json')
        if not candidate or candidate['target'] not in ('mac-java', 'linux-java'):
            raise ValueError('Register evidence for a submitted Mac or Linux Java release')
        evidence = release.load(path)
        qualified(candidate, evidence, release.sha)
        production = release.load(production_path(home, candidate), {})
        if candidate['status'] in ('live', 'rolled-back') or production.get('candidate') == candidate_id:
            return
        release.save(work / 'qualification.json', evidence)


def promote(home, candidate, work, evidence):
    path = production_path(home, candidate)
    production = release.load(path, {})
    if production.get('revision') == candidate['revision']:
        return
    qualified(candidate, evidence, release.sha)
    forward = evidence.get('forwarded_gate')
    if forward and forward['live_base'] != production.get('revision'):
        raise ValueError('The live pin advanced. Forward-port the measured change onto the new pin.')
    release.require_main_ancestry(candidate['revision'])
    if candidate['status'] != 'awaiting-native-canary':
        release.stage_candidate(candidate, work, home, production)
        release.save(work / 'release.json', candidate)
    if production.get('revision') != candidate['based_on']:
        raise ValueError('The qualified release must be based on the current runtime')
    digest = evidence['baritone_sha256']
    baritone = home / 'mac-runtime' / f'baritone-{digest}.jar' if digest else None
    lane = release.java_lane(candidate['target'])
    bridge = native_bridge(home, evidence['bridge_sha256']) if lane == 'mac' else None
    if lane == 'mac' and not bridge:
        raise ValueError('The qualified native bridge is no longer available')
    release.promote_java(candidate, work, home, path, Path(evidence['smoke']['log']).parent,
                         lane, baritone_jar=baritone, native_bridge_jar=bridge,
                         qualification=evidence)


def catalog(home):
    return load_practice_catalog(home, 'mac', 3,
                                 {row['id']: row for row in release.load(DEFINITIONS)})


def comparison_work(home, candidate, evidence):
    scopes = ','.join(sorted(evidence['stages']))
    sha = hashlib.sha256(f"{candidate['based_on']}:{candidate['revision']}:{scopes}".encode()).hexdigest()
    return home / 'releases' / 'java-comparisons' / sha


def collect_batch(home, root, stage, batch, seeds, cases):
    """Publish each atomically renamed native start through the normal freeze validator."""
    output = batch / 'generated' / stage['id']
    for seed in seeds:
        if seed in cases:
            continue
        source = output / f'seed-{seed}' / 'restore.json'
        if source.parent.is_symlink() or not source.is_file():
            continue
        try:
            if str(release.load(source)['seed']) != str(seed):
                raise ValueError('manifest seed differs from the requested seed')
            archive, = add_practice_fixtures(home, root, stage, [source])
        except (FileNotFoundError, AttributeError, KeyError, TypeError, ValueError) as error:
            print(f'Skipped fixture {source}: {error}', file=sys.stderr, flush=True)
            continue
        cases[seed] = (archive.name, seed, archive)
    if output.exists():
        if all(seed in cases for seed in seeds):
            shutil.rmtree(batch / 'generated')
        else:
            # Keep rejected and unfinished sources with their log. A frozen
            # world already has its own verified copy, even after a restart.
            for seed in cases.keys() & set(seeds):
                closed = output / f'seed-{seed}'
                if closed.is_dir() and not closed.is_symlink():
                    shutil.rmtree(closed)


def unpaired_case(cases, paired):
    return next((case for case in cases if release.load(case[2] / 'fixture.json')['sha256_of_tar'] not in paired), None)


@contextmanager
def fixture_seat(home, *, priority):
    """Current releases can queue for the next Mac seat; backfill uses an idle seat."""
    pool = home / 'dads-beast'
    with ExitStack() as leases:
        if priority:
            try:
                leases.enter_context(queue_gate_trials(pool, 'mac', 0, Event()))
            except TimeoutError:
                yield None
                return
        seat = leases.enter_context((pool / 'bench-mac-0.lock').open('a'))
        seat_path = pool / 'bench-mac-0.lock'
        deadline = monotonic() + (CURRENT_FIXTURE_SEAT_WAIT_SECONDS if priority else 0)
        while not (home / MAC_STOP).exists():
            if not mac_trial_disk_has_room(home) and not (priority and make_room_for_mac_trial(home)):
                break
            try:
                fcntl.flock(seat, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                remaining = deadline - monotonic()
                if remaining <= 0:
                    break
                sleep(min(1, remaining))
            else:
                if live_telemetry is not None:
                    live_telemetry.write_slot_owner(
                        seat_path,
                        owner_script='java_autopilot.py',
                        role='fixture-builder',
                        target='fresh-cases',
                        host='mac',
                        slot=0,
                    )
                try:
                    yield seat
                finally:
                    if live_telemetry is not None:
                        live_telemetry.clear_slot_owner(seat_path, pid=os.getpid())
                return
        yield None


def fresh_cases(stage, work, home, revision, count, *, paired=None, priority=False):
    """Build named public starts on new seeds and preserve the exact paired archives."""
    root = work / 'fixtures'
    directory = root / stage['id']
    directory.mkdir(parents=True, exist_ok=True)
    pick_path = directory / 'builder-seeds.json'
    cases = {case[1]: case for case in practice_cases(root, stage)}
    if len(cases) >= count or (paired is not None and unpaired_case(cases.values(), paired)):
        return list(cases.values())
    # Leave the Mac free for release smoke while a Linux gate owns the exam queue.
    # Already playable starts and comparisons with scored pairs can still make progress.
    if not paired and waiting(home / 'dads-beast', 'linux', 'exam'):
        return list(cases.values())
    with fixture_seat(home, priority=priority) as seat:
        if seat is None or (home / MAC_STOP).exists():
            return list(cases.values())
        batches = release.load(pick_path, [])
        previous = len(cases)
        cases = {case[1]: case for case in practice_cases(root, stage)}
        for index, requested in enumerate(batches):
            collect_batch(home, root, stage, directory / f'batch-{index:04d}', requested, cases)
        if len(cases) > previous or len(cases) >= count or (home / MAC_STOP).exists():
            return sorted(cases.values())
        # A live pin can change before four worlds finish. Release the Mac
        # for smoke tests and score the first pair as soon as one start is ready.
        seed_count = 1 if priority and not cases else min(4, count - len(cases))
        used = set(cases).union(*batches)
        seeds = {randbelow(1 << 62) for _ in range(seed_count)}
        if len(seeds) != seed_count or seeds & used:
            return list(cases.values())
        runtime = home / 'mac-runtime'
        configured = release.load(home / 'fixture-builder.json', {})
        builder = configured['revision'] if stage['id'] in configured.get('stages', ()) else revision
        archive, digest = snapshot(builder, home / 'bench/snapshots')
        batch = directory / f"batch-{len(batches):04d}"
        release.save(pick_path, [*batches, sorted(seeds)])
        batch.mkdir()
        output = batch / 'generated'
        env = {**os.environ, 'JAVA_HOME': str(runtime / 'jdk21/Contents/Home'),
               'GRADLE_USER_HOME': str(runtime / 'gradle'), 'MUSHROOM_BENCH_FIXTURE_SEEDS': ','.join(map(str, sorted(seeds))),
               'MUSHROOM_BENCH_FIXTURE_START': stage['id'], 'MUSHROOM_BENCH_FIXTURE_OUTPUT': str(output),
               'MUSHROOM_BENCH_FIXTURE_PRACTICE': '1', 'MUSHROOM_BENCH_FIXTURE_CONTINUE': '1',
               'MUSHROOM_BENCH_FIXTURE_PACK_BED': '1'}
        with (batch / 'native.log').open('wb') as log:
            source = Path(tempfile.mkdtemp(prefix='mushroom-release-fixture-'))
            try:
                unpack(archive, digest, source, builder)
                outcome = run_builder(source, env, log, seat)
                log.write(f'\nComparison fixture builder: {outcome}\n'.encode())
            except FixtureDrainError:
                raise  # Preserve the source for any surviving writer.
            except BaseException:
                shutil.rmtree(source)
                raise
            shutil.rmtree(source)
        collect_batch(home, root, stage, batch, sorted(seeds), cases)
        if len(cases) == previous:
            raise RuntimeError(f'No fresh starts for {stage["id"]} ({outcome}). See {batch / "native.log"}')
        return sorted(cases.values())


def launch_match_arm(home, work, key, segment, case, revision, settings, worker, *, priority=False):
    receipt = work / f'{key}.json'
    if receipt.exists():
        return release.load(receipt)
    runtime = worker.worker('runtime', revision)
    if not runtime:
        raise RuntimeError(f'Exact Linux comparison runtime missing for {revision}')
    pool = home / 'dads-beast'
    root = work / key
    launched = release.load(root / 'linux-job.json')
    if launched and inspect_linux_trial(worker, launched['job'])['state'] == 'missing':
        # Preserve a missing job's local evidence before retrying the same frozen start.
        recovery = work / 'recovery'
        recovery.mkdir(exist_ok=True)
        archive = Path(tempfile.mkdtemp(prefix=f'{key}-', dir=recovery))
        root.rename(archive / root.name)
        print(f"Retrying missing Linux comparison job {launched['job']} for {key}", flush=True)
        launched = None
    if launched:
        # Reclaim the original slot for a job already submitted to the worker.
        slot_lock = pool / f"bench-linux-{launched['slot']}.lock"
        with slot_lock.open('a') as lease:
            try:
                fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return None
            if live_telemetry is not None:
                live_telemetry.write_slot_owner(
                    slot_lock,
                    owner_script='java_autopilot.py',
                    role='release-compare',
                    target=key,
                    revision=revision,
                    host='linux',
                    slot=launched['slot'],
                )
            try:
                result = collect_linux_trial(worker, launched['job'], launched['request'], root, Event(),
                                             home / 'bench/linux-live')
            finally:
                if live_telemetry is not None:
                    live_telemetry.clear_slot_owner(slot_lock, pid=os.getpid())
    else:
        try:
            with ExitStack() as pending:
                # Ask for the next exam seat only while waiting. Release the queue before playing.
                if priority and mix(release.load(release.pool_config(home), {}), 'linux'):
                    pending.enter_context(queue_gate_trials(pool, 'linux', 0, Event()))
                timeout = CURRENT_ARM_SEAT_WAIT_SECONDS if priority else 0
                (slot, lease), = admit_workers(pool, 1, timeout, 'linux', defer_to_gate=True,
                                              work_type='exam', gate_priority=True)
        except TimeoutError:
            return None
        slot_lock = pool / f'bench-linux-{slot}.lock'
        with lease:
            if live_telemetry is not None:
                live_telemetry.write_slot_owner(
                    slot_lock,
                    owner_script='java_autopilot.py',
                    role='release-compare',
                    target=key,
                    revision=revision,
                    host='linux',
                    slot=slot,
                )
            try:
                result = launch_linux_trial(pool, runtime['archive_sha256'], runtime['bridge_sha256'], revision,
                                            root, segment, case, slot, 20, Event(), settings=settings)
            finally:
                if live_telemetry is not None:
                    live_telemetry.clear_slot_owner(slot_lock, pid=os.getpid())
    release.save(receipt, result)
    return result


def recent_arm(work):
    """A pressure eviction need not end a pair still inside Linux's normal idle window."""
    now = time()
    for path in work.glob('*-seed-*.json'):
        if not path.name.endswith(('-base.json', '-candidate.json')):
            continue
        try:
            stamp = datetime.fromisoformat(release.load(path)['finished_at'].replace('Z', '+00:00'))
            if stamp.tzinfo and 0 <= now - stamp.timestamp() < RUNTIME_IDLE_SECONDS:
                return True
        except (AttributeError, KeyError, OSError, TypeError, ValueError, OverflowError):
            continue
    return False


def compare(home, work, candidate, evidence, *, priority=False, resume=False):
    work.mkdir(parents=True, exist_ok=True)
    previous, current = candidate['based_on'], candidate['revision']
    results = release.load(work / 'summary.json', {})
    plan = work / 'plan.json'
    if not plan.exists():
        practice = {stage for stages in END_PRACTICE.values() for stage in stages}
        arenas = [name for name in evidence['stages'] if name in practice]
        release.save(plan, {'base': previous, 'candidate': current, 'stages': evidence['stages'],
                            'prepared_end_practice': arenas, 'needed_per_stage': PAIR_COUNT,
                            'host': 'linux', 'started_at': release.timestamp()})
        if arenas:
            print(f"Prepared End practice only: {', '.join(arenas)}. Track campaign victory under #699.", flush=True)
        print(f'Fresh-start comparison: {previous[:8]} -> {current[:8]}', flush=True)
    scope = catalog(home)
    settings = release.load(release.pool_config(home))['linux_benchmark']
    worker = LinuxBenchmark(settings)
    # One recently active cohort can outlive a pin cutover and cache pressure.
    # Its recovery uses the same exact inputs as a live comparison.
    runtimes = {rev: worker.worker('runtime', rev) for rev in (previous, current)}
    missing = [revision for revision, runtime in runtimes.items() if not runtime]
    if missing:
        if not priority and not (resume and recent_arm(work)):
            return results
        inputs = ('bridge_sha256', 'baritone_sha256')
        if previous in missing:
            pin = candidate.get('before_pin') or {}
            profile = pin.get('walking_profile') or {}
            if pin.get('exact_revision') != previous or any(profile.get(k) != evidence[k] for k in inputs):
                raise RuntimeError('Cannot reconstruct the exact previous comparison inputs')
        # Reuse the surviving arm, or the Linux production runtime if both
        # were evicted. Only the toolchain is shared. Git supplies each SHA.
        source = next((rev for rev, runtime in runtimes.items() if runtime), None)
        if not source:
            source = release.load(home / 'releases/production-linux-java.json', {}).get('revision')
            if source and source not in runtimes:
                runtimes[source] = worker.worker('runtime', source)
        donor = runtimes.get(source)
        if not donor or donor.get('baritone_sha256') != evidence['baritone_sha256']:
            raise RuntimeError('The exact comparison walking runtime must be staged on Linux')
        if donor.get('bridge_sha256') != evidence['bridge_sha256']:
            # After a bridge cutover the live build can still supply the toolchain.
            # Never substitute a different bridge for a surviving arm.
            bridge = evidence['bridge_sha256']
            if len(missing) != 2 or not re.fullmatch('[0-9a-f]{64}', bridge or ''):
                raise RuntimeError('The exact changed bridge runtime must be staged on Linux')
            prepare_linux_revisions(home, source, missing, bridge_sha256=bridge)
        else:
            prepare_linux_revisions(home, source, missing)
    # A rebuilt cache must agree with every existing score, including on retries.
    for path in work.glob('*-seed-*.json'):
        if not path.name.endswith(('-base.json', '-candidate.json')):
            continue
        arm = release.load(path)
        if 'runtime_sha256' not in arm:
            continue
        revision = previous if path.name.endswith('-base.json') else current
        if not runtimes[revision]:
            runtimes[revision] = worker.worker('runtime', revision)
        runtime = runtimes[revision] or {}
        if (arm.get('revision') != revision or not arm['runtime_sha256']
                or arm['runtime_sha256'] != runtime.get('runtime_sha256')):
            raise RuntimeError(f'Linux comparison no longer matches the scored runtime for {revision}')
    for name in evidence['stages']:
        if results.get(name, {}).get('complete'):
            continue
        definition = scope.definitions[name]
        segment = {**definition, 'environment': {**definition.get('environment', {}),
                   'MUSHROOM_EXPEDITION_LIVE_VIEW': '0', 'MUSHROOM_EXPEDITION_WATCHER': '0',
                   'MUSHROOM_EXPEDITION_POLICY': 'rules', 'MUSHROOM_EXPEDITION_CHAT_DEBUG': '1',
                   'MUSHROOM_EXPEDITION_HUD_DEBUG': '1'}}
        pairs_path = work / f'{name}-pairs.json'
        pairs = release.load(pairs_path, [])
        count = PAIR_COUNT + sum(p['base'] not in OUTCOMES or p['candidate'] not in OUTCOMES for p in pairs)
        # Keep a bounded comparison if the harness itself is broken.
        if count > 2 * PAIR_COUNT:
            raise RuntimeError(f'Too many unscored {name} trials')
        used = {p['fixture_sha256'] for p in pairs}
        cases = fresh_cases(definition, work, home, current, count, paired=used, priority=priority)
        next_case = unpaired_case(cases, used)
        if next_case is None:
            return results
        fixture, seed, archive = next_case
        fixture_digest = release.load(archive / 'fixture.json')['sha256_of_tar']
        pair = {'fixture': fixture, 'fixture_sha256': fixture_digest, 'seed': seed}
        arms = [('base', previous), ('candidate', current)]
        if len(pairs) % 2:
            arms.reverse()
        # Mac fixture priority stays with live pins. Always let the second arm finish a pair.
        for index, (label, revision) in enumerate(arms):
            trial = launch_match_arm(home, work, f'{name}-{fixture}-{label}', segment, next_case,
                                     revision, settings, worker, priority=priority or resume or index == 1)
            if trial is None:
                return results
            if trial['fixture_sha256'] != fixture_digest:
                raise ValueError('Native comparison did not use the documented start')
            pair[label] = trial['outcome']
        pairs.append(pair)
        release.save(pairs_path, pairs)
        results[name] = matched_stage(pairs)
        release.save(work / 'summary.json', results)
        print(f"Checked {name}: {results[name]['pairs']}/{PAIR_COUNT} pairs", flush=True)
        return results
    return results


def sync_serial_mac(home):
    """Drain the serial Mac runner for a new pin or a waiting benchmark exam."""
    deep = home / 'feature-evidence/deep-dive-mode-191'
    script, pid_file = deep / 'run.py', deep / 'pid'
    if not (script.is_file() and pid_file.exists()) or (deep / 'stop').exists():
        return
    config = release.load(release.pool_config(home))
    if config['mac_target_active'] or config['linux_benchmark']['reserve_gib'] < 1024:
        return
    production = release.load(home / 'releases/production-mac-java.json', {})
    recorded = release.load(deep / 'queue.json', {})
    pid = int(pid_file.read_text())
    args = subprocess.run(['/bin/ps', '-p', str(pid), '-o', 'command='],
                          capture_output=True, text=True, check=False).stdout
    exam_waiting = waiting(home / 'dads-beast', 'mac', 'exam')
    if str(script) in args:
        if exam_waiting or recorded.get('revision') != production.get('revision'):
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        return
    if exam_waiting:
        return
    with (deep / 'sequence.lock').open('a') as serial:
        try:
            fcntl.flock(serial, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
    env = {**os.environ, 'PYTHONPATH': os.pathsep.join(str(release.REPO / 'tools' / name)
                           for name in ('mushroom-bench', 'mushroom-pool'))}
    with (deep / 'deep-dive.log').open('a') as output:
        proc = subprocess.Popen([sys.executable, '-uB', str(script), str(home)], env=env,
                                stdin=subprocess.DEVNULL, stdout=output, stderr=output, start_new_session=True)
    release.atomic(pid_file, f'{proc.pid}\n'.encode())


def finish_comparison(receipt, check, stages, results):
    if not all(results.get(stage, {}).get('complete') for stage in stages):
        return
    follow_up = [stage for stage in stages if results[stage]['clear_drop']]
    release.save(receipt, {'comparison': str(check), 'results': results, 'fix_forward': follow_up,
                           'at': release.timestamp()})
    if follow_up:
        print(f"Fix forward: {', '.join(follow_up)}. See {receipt}", flush=True)


def cached_comparison_revisions(home):
    """A scheduling hint only. Each admitted arm still checks its exact runtime receipt."""
    settings = release.load(release.pool_config(home), {}).get('linux_benchmark')
    if not settings:
        return None
    worker = LinuxBenchmark(settings)
    names = worker.command('find', worker.root / 'runtime', '-mindepth', '1', '-maxdepth', '1',
                           '-type', 'd', '-printf', '%f\\n')
    return {name for name in names.decode().splitlines() if REVISION.fullmatch(name)}


def reconcile(home, mode):
    started_at = live_telemetry.utc_now() if live_telemetry is not None else release.timestamp()
    publish_stage(home, mode, 'reconciling', step='scanning-queue', started_at=started_at)
    queue = home / 'releases'
    qualified_jobs = []
    with release.lock(queue / 'release.lock'):
        for candidate in release.read_queue(queue):
            work = queue / candidate['id']
            evidence = release.load(work / 'qualification.json')
            if not evidence or candidate['status'] in ('canceled', 'blocked', 'rolled-back'):
                continue
            try:
                if candidate['status'] != 'live' and (mode == 'compare'
                        or evidence.get('source') == 'main' and application_paused(home)):
                    continue
                if candidate['status'] != 'live':
                    publish_stage(home, mode, 'promoting', revision=candidate['revision'],
                                  target=candidate['target'], step=candidate['id'], started_at=started_at)
                    promote(home, candidate, work, evidence)
                    candidate.update(status='live', updated_at=release.timestamp())
                    release.save(work / 'release.json', candidate)
                    if live_telemetry is not None:
                        live_telemetry.record_handoff(
                            home,
                            entity_type='release_pin',
                            entity_id=candidate['id'],
                            from_node='release-pipeline',
                            to_node='execution-fleet',
                            status='live',
                            lane=candidate['target'],
                            revision=candidate['revision'],
                            summary=f"Promoted {candidate['target']} to {candidate['revision'][:12]}",
                        )
                    print(f"{candidate['id']} live", flush=True)
                qualified_jobs.append((candidate, work, evidence))
            except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
                release.save(work / 'automation-error.json', {'error': str(error), 'at': release.timestamp()})
                print(f"{candidate['id']}: {error}", file=sys.stderr)
    if mode == 'promote':
        try:
            publish_stage(home, mode, 'syncing-scorer', step='follow_linux_scorer', started_at=started_at)
            follow_linux_scorer(home)
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
            print(f'Linux scorer sync: {error}', file=sys.stderr)
        if any(candidate['target'] == 'mac-java' for candidate, _, _ in qualified_jobs):
            sync_serial_mac(home)
        return
    def live_pins():
        return {target: release.load(queue / f'production-{target}.json', {}).get('revision')
                for target in ('mac-java', 'linux-java')}

    live_revisions = live_pins()
    pending = [(candidate, work, evidence, comparison_work(home, candidate, evidence))
               for candidate, work, evidence in qualified_jobs
               if not (work / 'post-release.json').exists() and not evidence.get('forwarded_gate')]

    def scored_arms(check):
        try:
            progress = release.load(check / 'summary.json', {})
        except (OSError, ValueError):
            progress = {}  # Let compare record the error against this release.
        # A cutover can leave the first arm waiting for its partner before
        # summary.json exists. Receipts count only for scheduling, never scoring.
        receipts = sum(1 for path in check.glob('*-seed-*.json')
                       if path.name.endswith(('-base.json', '-candidate.json')) and path.is_file())
        return max(receipts, 2 * sum(stage['pairs'] for stage in progress.values()))

    # Finish cohorts with scored evidence before opening new ones. A new pin
    # can still go live while its predecessors' comparisons are running.
    scores = {check: scored_arms(check) for _, _, _, check in pending}

    def comparison_order(job):
        candidate, _, _, check = job
        return -scores[check], live_revisions.get(candidate['target']) != candidate['revision']

    pending.sort(key=comparison_order)
    # Take one inventory for the whole pass instead of probing each evicted build over SSH.
    # The live pins and the leading recent comparison can recover their exact inputs.
    available = None
    if any(live_revisions.get(c['target']) != c['revision'] for c, _, _, _ in pending):
        try:
            available = cached_comparison_revisions(home)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            print(f'Linux inventory unavailable, deferring backfill: {error}', file=sys.stderr)
            available = set()
    compared = {}
    failed = {}
    for candidate, work, evidence, check in pending:
        if live_pins() != live_revisions:
            # The current pair is already durable. Rebuild priority from the
            # new live pins on the next tick before admitting more backfill.
            return
        receipt = work / 'post-release.json'
        try:
            priority = live_revisions.get(candidate['target']) == candidate['revision']
            resume = not priority and not compared and not failed and scores[check] > 0
            if (not priority and available is not None and check not in compared
                    and not {candidate['based_on'], candidate['revision']} <= available
                    and not (available and resume and recent_arm(check))):
                # A crash after the final pair must not strand a completed local verdict.
                finish_comparison(receipt, check, evidence['stages'], release.load(check / 'summary.json', {}))
                continue
            check.mkdir(parents=True, exist_ok=True)
            if check in failed:
                raise RuntimeError(failed[check])
            if check not in compared:
                with release.lock(check / 'comparison.lock'):
                    publish_stage(home, mode, 'comparing', revision=candidate['revision'],
                                  target=candidate['target'], step=f"pairs:{','.join(evidence['stages'])}",
                                  started_at=started_at)
                    compared[check] = compare(home, check, candidate, evidence, priority=priority, resume=resume)
            results = compared[check]
            finish_comparison(receipt, check, evidence['stages'], results)
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
            if check not in compared:
                failed[check] = str(error)
            release.save(work / 'comparison-error.json', {'error': str(error), 'at': release.timestamp()})
            print(f"{candidate['id']} comparison: {error}", file=sys.stderr)
    publish_stage(home, mode, 'idle', step='compare-complete', started_at=started_at)


def follow_live_pin(home):
    """Advance the checkout to the newest production pin already included on both hosts."""
    pins = [release.load(home / 'releases' / f'production-{lane}-java.json', {}).get('revision')
            for lane in ('mac', 'linux')]
    if not all(pins):
        return False
    run = lambda *argv: subprocess.run(['git', '-C', str(release.REPO), *argv], capture_output=True, text=True, check=False)
    if run('status', '--porcelain').stdout.strip():
        return False
    if any(run('cat-file', '-e', f'{pin}^{{commit}}').returncode for pin in set(pins)):
        with release.fetch_lock():
            run('fetch', '-q', 'origin')
    revision = run('merge-base', *pins).stdout.strip()
    # The shared revision must itself be a qualified pin. Diverged lanes can share an unqualified merge base.
    if revision not in pins or run('rev-parse', 'HEAD').stdout.strip() == revision:
        return False
    if run('merge-base', '--is-ancestor', 'HEAD', revision).returncode:
        return False
    if run('checkout', '-q', '--detach', revision).returncode:
        return False
    print(f'release-autopilot source now follows the shared live revision {revision[:12]}', flush=True)
    return True


def follow_linux_scorer(home):
    """Keep the shared Linux launcher and scorer on the verified Linux production revision."""
    if application_paused(home):
        return
    queue = home / 'releases'
    pin = release.load(queue / 'production-linux-java.json', {})
    revision = pin.get('revision', '')
    if not REVISION.fullmatch(revision) or (pin.get('native') or {}).get('verified') is not True:
        return
    fleet = release.load(release.pool_config(home), {})
    if fleet.get('fleet_campaign_rollout', {}).get('linux', {}).get('exact_revision') != revision:
        return
    receipt = queue / 'linux-scorer.json'
    installed = release.load(receipt, {})
    if installed.get('revision') == revision and installed.get('runner_sha256'):
        return
    worker = LinuxBenchmark(fleet['linux_benchmark'])
    installer = """import hashlib, os, pathlib, sys, tempfile
target = pathlib.Path(sys.argv[1])
source = sys.stdin.buffer.read()
compile(source, str(target), 'exec')
if target.read_bytes() != source:
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as pending:
        staged = pathlib.Path(pending.name)
        try:
            os.fchmod(pending.fileno(), target.stat().st_mode & 0o777)
            pending.write(source)
            pending.flush()
            os.fsync(pending.fileno())
            staged.replace(target)
        finally:
            staged.unlink(missing_ok=True)
print(hashlib.sha256(target.read_bytes()).hexdigest())
"""
    checked = {'revision': revision}
    for name, key in [('results.py', 'sha256'), ('linux_job.py', 'runner_sha256')]:
        source = release.git('show', f'{revision}:tools/mushroom-bench/{name}', timeout=15)
        target = worker.runner.with_name(name)
        actual = worker.command('/usr/bin/python3', '-B', '-c', installer, target,
                                payload=source, timeout=20).decode().strip()
        if actual != hashlib.sha256(source).hexdigest():
            raise RuntimeError(f'Linux {name} did not match the live Git source')
        checked[key] = actual
    release.save(receipt, checked)


def idle_mac_install(home, path, revision):
    """The Mac installs its own copy. Retire it only behind a newer configured install."""
    if (path.parent.is_symlink() or path.is_symlink() or not path.is_file()
            or path.stat().st_mtime > time() - 4 * 3600):
        return False
    config = release.load(home / 'dads-beast/pool-config.json', {})
    live = release.load(home / 'releases/production-mac-java.json', {}).get('revision')
    fleet = config.get('fleet_campaign_rollout') if isinstance(config, dict) else None
    rollout = fleet.get('mac') if isinstance(fleet, dict) else None
    if not live or not isinstance(rollout, dict) or rollout.get('exact_revision') != live:
        return False
    activity = release.load(home / 'noelle-lane/status.json', {})
    if revision[:7] in json.dumps([config, activity]):
        return False
    current = path.with_name(f'expedition-{live[:8]}.zip')
    return current.is_file() and not current.is_symlink() and current.stat().st_mtime > path.stat().st_mtime


def reclaim_public_frames(home, limit=32):
    def stop():
        return application_paused(home) or volume_has_room(home, MAC_DISK_CEILING_PERCENT - 1)

    bench = home / 'bench'
    lock = bench / 'public-frame-retention.lock'
    if (stop() or bench.is_symlink() or lock.is_symlink() or not (bench / 'linux-collected.jsonl').is_file()
            or not (home / 'tight-loop/ledger.jsonl').is_file()):
        return
    from frame_retention import trim_cleared_passes
    with lock.open('a') as lease:
        try:
            fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        trim_cleared_passes(home, limit, stop)


def reclaim_superseded_archives(home, limit=4):
    """Trim cold source ZIPs before disk pressure stops Mac native tests."""
    queue = home / 'releases'
    target = MAC_DISK_CEILING_PERCENT - 1
    if volume_has_room(home, target) or application_paused(home):
        return

    def protected():
        keep = set()
        for lane in ('mac', 'linux'):
            pin = release.load(queue / f'production-{lane}-java.json', {})
            if not REVISION.fullmatch(pin.get('revision', '')):
                return None
            keep.update((pin['revision'], (pin.get('previous_pin') or {}).get('exact_revision')))
        return keep

    if queue.is_symlink():
        return
    keep = protected()
    if not keep:
        return
    for row in release.read_queue(queue):
        revision = row.get('revision', '')
        lane = row.get('target')
        if (lane not in ('mac-java', 'linux-java') or row.get('status') != 'live'
                or row.get('owner') != 'Main release' or revision in keep or not REVISION.fullmatch(revision)
                or row['id'] != f'{lane}-{revision}' or row.get('artifact') != f'expedition-{revision[:8]}.zip'):
            continue
        folder = queue / row['id']
        path = folder / row['artifact']
        if folder.is_symlink() or path.is_symlink():
            continue
        installed = not path.is_file()
        if installed:
            path = home / 'mac-runtime' / row['artifact']
            if lane != 'mac-java' or not idle_mac_install(home, path, revision):
                continue
        if limit <= 0 or volume_has_room(home, target):
            break
        if release.sha(path) != row.get('sha256'):
            continue
        limit -= 1
        # Prove an exact rebuild outside the lock. Never hold up another promotion to run Git.
        try:
            pin = release.load(queue / f'production-{lane}.json')
            release.git('merge-base', '--is-ancestor', revision, pin['revision'], timeout=10)
            data = release.git('archive', '--format=zip', revision, timeout=30)
        except subprocess.SubprocessError:
            continue
        if hashlib.sha256(data).hexdigest() != row.get('sha256'):
            continue
        with release.lock(queue / 'release.lock'):
            current = protected()
            if (current and revision not in current and not folder.is_symlink()
                    and release.load(folder / 'release.json') == row
                    and (not installed or idle_mac_install(home, path, revision))
                    and not path.is_symlink() and path.is_file() and release.sha(path) == row['sha256']):
                path.unlink()
                print(f'Reclaimed rebuildable release archive {path} ({row["sha256"]})', flush=True)


def cold_comparison_worlds(root, cutoff):
    """Only the failed bot's played copy. Keep both paired scores and a verified replay start."""
    arm = re.compile(r'([a-z0-9-]+)-(seed--?[0-9]+-[a-f0-9]{16})-(base|candidate)')
    for world in root.glob('*/*-seed-*/reports/expedition-survival.*/saved-world'):
        report, _, job, work = list(world.parents)[:4]
        match = arm.fullmatch(job.name)
        if not match or not re.fullmatch('[a-f0-9]{64}', work.name):
            continue
        stage, fixture, side = match.groups()
        archive = work / 'fixtures' / stage / fixture
        marker = job / 'scored.json'
        pairs = work / (stage + '-pairs.json')
        try:
            if (world.resolve() != world or archive.resolve() != archive or not world.is_dir()
                    or world.stat().st_mtime >= cutoff or (report / 'saved-world.restore.json').exists()
                    or (world / 'restore.json').exists() or (world / 'session.lock').exists()
                    or any(p.is_symlink() or not p.is_file() for p in
                           (marker, pairs, report / 'status', report / 'actions.jsonl', report / 'contact-sheet.png',
                            archive / 'fixture.json', archive / 'restore.json'))
                    or max(marker.stat().st_mtime, (report / 'status').stat().st_mtime) >= cutoff
                    or (report / 'status').read_text().strip() != 'failed'):
                continue
            score = release.load(marker)
            saved = release.load(archive / 'fixture.json')
            if (not isinstance(score, dict) or not isinstance(saved, dict) or score.get('host') != 'linux'
                    or not score.get('finished_at') or score.get('report') != str(report.relative_to(job))
                    or score.get('outcome') != 'fail-bot' or score.get('segment') != stage
                    or score.get('fixture') != fixture or score.get('seed') != saved.get('seed')
                    or saved.get('origin') != 'assisted' or saved.get('sha256_of_tar') != score.get('fixture_sha256')
                    or saved.get('restore_sha256') != score.get('restore_sha256')):
                continue
            rows = release.load(pairs)
            if not isinstance(rows, list) or not any(
                    isinstance(row, dict) and row.get('fixture') == fixture and row.get(side) == 'fail-bot'
                    and all(isinstance(row.get(k), str) and row[k] in OUTCOMES for k in ('base', 'candidate'))
                    and row.get('fixture_sha256') == score.get('fixture_sha256') for row in rows):
                continue
            # Compression can update region directory times without changing the played files.
            if (any(p.is_file() and p.stat().st_mtime >= cutoff for p in world_entries(world))
                    or (archive / 'world').is_symlink()
                    or sha256(archive / 'restore.json') != score.get('restore_sha256')
                    or tar_digest(archive / 'world') != score.get('fixture_sha256')):
                continue
            yield world
        except (OSError, ValueError, RuntimeError):
            continue


def reclaim_comparison_worlds(home, limit=16):
    """Use the standing lane's two-day retention for disposable comparison outputs under pressure."""
    root = home.resolve() / 'releases/java-comparisons'
    ceiling = MAC_DISK_CEILING_PERCENT - 0.25
    if limit <= 0 or volume_has_room(home, ceiling) or application_paused(home) or root.resolve() != root:
        return
    cutoff = time() - 2 * 86400
    for world in cold_comparison_worlds(root, cutoff):
        if volume_has_room(home, ceiling) or application_paused(home):
            return
        if world.resolve() != world or world.stat().st_mtime >= cutoff:
            continue
        stamp = world.parent.stat()
        shutil.rmtree(world)
        os.utime(world.parent, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        print(f'Reclaimed disposable paired trial output {world}', flush=True)
        limit -= 1
        if not limit:
            break


def register_and_promote(home, candidate, proof):
    register(home, candidate, proof)
    with release.lock(home / 'releases/java-promote.lock'):
        reconcile(home, 'promote')
        # This callback finishes one host. Only the enclosing pass knows when both are done.
        publish_stage(home, 'promote', 'qualifying-main', step='qualify_main')


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=release.QA_HOME)
    parser.add_argument('--qualify', nargs=2, metavar=('CANDIDATE', 'RECEIPT'))
    parser.add_argument('--mode', choices=('promote', 'compare'), default='promote')
    args = parser.parse_args()
    (args.qa_home / 'releases').mkdir(parents=True, exist_ok=True)
    if args.qualify:
        candidate, path = args.qualify
        register(args.qa_home, candidate, Path(path))
    queue = args.qa_home / 'releases'
    with release.lock(queue / f'java-{args.mode}.lock'):
        reconcile(args.qa_home, args.mode)
        if args.mode == 'promote' and args.qualify:
            publish_stage(args.qa_home, 'promote', 'idle', step='reconcile-complete')
    if args.mode == 'promote' and not args.qualify:
        try:
            with release.lock(queue / 'java-main.lock'):
                publish_stage(args.qa_home, 'promote', 'qualifying-main', step='qualify_main')
                qualify_main(args.qa_home, register_and_promote)
        finally:
            with release.lock(queue / 'java-promote.lock'):
                reconcile(args.qa_home, 'promote')
            try:
                reclaim_superseded_archives(args.qa_home)
                reclaim_comparison_worlds(args.qa_home)
            except (OSError, ValueError) as error:
                print(f'Java archive retention: {error}', file=sys.stderr)
            try:
                reclaim_public_frames(args.qa_home)
            except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
                print(f'Public frame retention: {error}', file=sys.stderr)
            follow_live_pin(args.qa_home)
            publish_stage(args.qa_home, 'promote', 'idle', step='tick-complete')


if __name__ == '__main__':
    main()
