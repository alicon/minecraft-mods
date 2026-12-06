#!/usr/bin/env python3
"""Reconcile qualified Java releases and collect their fresh-start checks."""

import argparse
import fcntl
import hashlib
import os
from pathlib import Path
from secrets import randbelow
import shutil
import signal
import subprocess
import sys
import tempfile
from threading import Event

import release
from java_policy import OUTCOMES, PAIR_COUNT, matched_stage, qualified

sys.path.insert(0, str(release.REPO / 'tools/mushroom-bench'))
from bench import DEFINITIONS
from fixtures import add_practice_fixtures, practice_cases, unpack
from ladders import load_practice_catalog
from linux_benchmark import LinuxBenchmark, launch_budget
from linux_worker import collect_linux_trial, launch_linux_trial
from worker import mac_trial_disk_has_room, pool_lock, snapshot
from gate_runtime import prepare_linux_revisions


def production_path(home, candidate):
    return home / 'releases' / f"production-{candidate['target']}.json"


def register(home, candidate_id, path):
    if not release.QUEUE_ID.fullmatch(candidate_id):
        raise ValueError('Use the candidate ID returned by submit')
    queue = home / 'releases'
    work = queue / candidate_id
    candidate = release.load(work / 'release.json')
    if not candidate or candidate['target'] not in ('mac-java', 'linux-java'):
        raise ValueError('Register evidence for a submitted Mac or Linux Java release')
    evidence = release.load(path)
    qualified(candidate, evidence, release.sha)
    with release.lock(queue / 'release.lock'):
        release.save(work / 'qualification.json', evidence)


def promote(home, candidate, work, evidence):
    path = production_path(home, candidate)
    production = release.load(path, {})
    if production.get('revision') == candidate['revision']:
        return
    qualified(candidate, evidence, release.sha)
    release.require_main_ancestry(candidate['revision'])
    if candidate['status'] != 'awaiting-native-canary':
        release.stage_candidate(candidate, work, home, production)
        release.save(work / 'release.json', candidate)
    if production.get('revision') != candidate['based_on']:
        raise ValueError('The qualified release must be based on the current runtime')
    release.save(work / 'production-before.json', production)
    baritone = home / 'mac-runtime' / f"baritone-{evidence['baritone_sha256']}.jar"
    bridge = home / 'mac-runtime' / f"mc-agent-mcp-{evidence['bridge_sha256']}.jar"
    lane = release.java_lane(candidate['target'])
    release.promote_java(candidate, work, home, path, Path(evidence['smoke']['log']).parent,
                         lane, baritone_jar=baritone, native_bridge_jar=bridge if lane == 'mac' else None,
                         qualification=evidence)


def restore_previous(home, candidate, work, results):
    if not any(row['clear_drop'] for row in results.values()):
        return False
    lane = release.java_lane(candidate['target'])
    path = production_path(home, candidate)
    config = release.pool_config(home)
    with release.lock(config.with_name('pool-supervisor.lock')):
        live = release.load(path)
        state = release.load(config)
        pins = state['fleet_campaign_rollout']
        if live['revision'] != candidate['revision'] or pins.get(lane) != live['pin']:
            return False
        previous = release.load(work / 'production-before.json')
        if previous['pin'] != live['previous_pin']:
            raise ValueError('The rollback target differs from the saved production pin')
        pin = previous['pin']
        revision = previous['revision']
        if lane == 'linux':
            runtime = LinuxBenchmark(state['linux_benchmark']).worker('runtime', revision)
            profile = pin['walking_profile']
            if (not runtime or runtime['bridge_sha256'] != profile['bridge_sha256']
                    or runtime['baritone_sha256'] != profile['baritone_sha256']):
                raise ValueError('The previous Linux runtime could not be verified')
        else:
            record = release.load(home / 'releases' / previous['candidate'] / 'release.json')
            archive = home / 'mac-runtime' / record['artifact']
            if release.sha(archive) != record['sha256']:
                raise ValueError('The previous Mac archive could not be verified')
            profile = pin['walking_profile']
            for artifact in (f"baritone-{profile['baritone_sha256']}.jar",
                             f"mc-agent-mcp-{profile['bridge_sha256']}.jar"):
                if release.sha(home / 'mac-runtime' / artifact) not in profile.values():
                    raise ValueError('The previous Mac artifacts could not be verified')
        pins[lane] = pin
        release.save(config, state)
        try:
            release.save(path, {**previous, 'automatic_rollback_from': candidate['revision'],
                                'at': release.timestamp()})
        except BaseException:
            pins[lane] = live['pin']
            release.save(config, state)
            raise
        release.save(work / 'automatic-rollback.json', {'from': live, 'to': previous,
                     'stages': results, 'at': release.timestamp()})
        return True


def catalog(home):
    return load_practice_catalog(home, 'mac', 3,
                                 {row['id']: row for row in release.load(DEFINITIONS)})


def comparison_work(home, candidate, evidence):
    scopes = ','.join(sorted(evidence['stages']))
    sha = hashlib.sha256(f"{candidate['based_on']}:{candidate['revision']}:{scopes}".encode()).hexdigest()
    return home / 'releases' / 'java-comparisons' / sha


def fresh_cases(stage, work, home, revision, count):
    """Build named public starts on new seeds and preserve the exact paired archives."""
    directory = work / 'fixtures' / stage['id']
    directory.mkdir(parents=True, exist_ok=True)
    pick_path = directory / 'builder-seeds.json'
    batches = release.load(pick_path, [])
    cases = {case[1]: case for case in practice_cases(work / 'fixtures', stage)}
    if len(cases) >= count:
        return list(cases.values())
    seed_count = min(4, count - len(cases))
    seeds = {randbelow(1 << 62) for _ in range(seed_count)}
    if len(seeds) != seed_count:
        return list(cases.values())
    release.save(pick_path, [*batches, sorted(seeds)])
    runtime = home / 'mac-runtime'
    archive, digest = snapshot(revision, home / 'bench/snapshots')
    batch = directory / f"batch-{len(batches):04d}"
    batch.mkdir()
    output = batch / 'generated'
    env = {**os.environ, 'JAVA_HOME': str(runtime / 'jdk21/Contents/Home'),
           'GRADLE_USER_HOME': str(runtime / 'gradle'), 'MUSHROOM_BENCH_FIXTURE_SEEDS': ','.join(map(str, sorted(seeds))),
           'MUSHROOM_BENCH_FIXTURE_START': stage['id'], 'MUSHROOM_BENCH_FIXTURE_OUTPUT': str(output),
           'MUSHROOM_BENCH_FIXTURE_PRACTICE': '1', 'MUSHROOM_BENCH_FIXTURE_CONTINUE': '1',
           'MUSHROOM_BENCH_FIXTURE_PACK_BED': '1'}
    with (home / 'dads-beast' / 'bench-mac-0.lock').open('a') as seat, \
            tempfile.TemporaryDirectory(prefix='mushroom-release-fixture-') as source, (batch / 'native.log').open('wb') as log:
        fcntl.flock(seat, fcntl.LOCK_EX)
        if not mac_trial_disk_has_room(home):
            return list(cases.values())
        unpack(archive, digest, Path(source), revision)
        subprocess.run(['./gradlew', '--max-workers=2', '-Ptarget_minecraft_version=1.21.11',
                        '-Pclient_game_tests', '-Pyorkie_benchmark_fixtures', ':mushroom-the-yorkie:runClientGameTest'],
                       cwd=source, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, timeout=900)
        restore = sorted((output / stage['id']).glob('seed-*/restore.json'))
        installed = add_practice_fixtures(home, work / 'fixtures', stage, restore)
    if installed:
        shutil.rmtree(output)
    if not installed:
        raise RuntimeError(f'No fresh starts for {stage["id"]}. See {batch / "native.log"}')
    return list(practice_cases(work / 'fixtures', stage))


def launch_match_arm(home, work, key, segment, case, revision, settings, worker):
    receipt = work / f'{key}.json'
    if receipt.exists():
        return release.load(receipt)
    runtime = worker.worker('runtime', revision)
    if not runtime:
        raise RuntimeError(f'Exact Linux comparison runtime missing for {revision}')
    pool = home / 'dads-beast'
    with (pool / 'bench-linux-10.lock').open('a') as lease:
        with pool_lock(pool):
            if not launch_budget(worker.worker('capacity'), 10, 0, settings):
                return None
            try:
                fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return None
        root = work / key
        launched = release.load(root / 'linux-job.json')
        if launched:
            result = collect_linux_trial(worker, launched['job'], launched['request'], root, Event(),
                                         home / 'bench/linux-live')
        else:
            result = launch_linux_trial(pool, runtime['archive_sha256'], runtime['bridge_sha256'], revision,
                                        root, segment, case, 10, 20, Event(), settings=settings)
        release.save(receipt, result)
        return result


def compare(home, work, candidate, evidence):
    work.mkdir(parents=True, exist_ok=True)
    previous, current = candidate['based_on'], candidate['revision']
    plan = work / 'plan.json'
    if not plan.exists():
        release.save(plan, {'base': previous, 'candidate': current, 'stages': evidence['stages'],
                            'needed_per_stage': PAIR_COUNT, 'host': 'linux', 'started_at': release.timestamp()})
        print(f'Fresh-start comparison: {previous[:8]} -> {current[:8]}', flush=True)
    scope = catalog(home)
    settings = release.load(release.pool_config(home))['linux_benchmark']
    # Leave the paused standing pool alone. This scoped post-release check uses one admitted extra seat.
    settings = {**settings, 'reserve_gib': 6.5 if settings.get('reserve_gib', 0) >= 1024 else settings.get('reserve_gib', 6.5)}
    worker = LinuxBenchmark(settings)
    base_runtime = worker.worker('runtime', previous)
    if not base_runtime:
        raise RuntimeError('The saved Linux comparison runtime is unavailable')
    if not worker.worker('runtime', current):
        if (base_runtime['bridge_sha256'], base_runtime.get('baritone_sha256')) != (
                evidence['bridge_sha256'], evidence['baritone_sha256']):
            raise RuntimeError('The exact changed bridge runtime must be staged on Linux')
        prepare_linux_revisions(home, previous, [current])
    results = release.load(work / 'summary.json', {})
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
        cases = fresh_cases(definition, work, home, current, count)
        used = {p['fixture_sha256'] for p in pairs}
        next_case = next((c for c in cases if release.load(c[2] / 'fixture.json')['sha256_of_tar'] not in used), None)
        if next_case is None:
            return results
        fixture, seed, archive = next_case
        fixture_digest = release.load(archive / 'fixture.json')['sha256_of_tar']
        pair = {'fixture': fixture, 'fixture_sha256': fixture_digest, 'seed': seed}
        arms = [('base', previous), ('candidate', current)]
        if len(pairs) % 2:
            arms.reverse()
        for label, revision in arms:
            trial = launch_match_arm(home, work, f'{name}-{fixture}-{label}', segment, next_case,
                                     revision, settings, worker)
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
    """Drain the existing serial Mac runner before picking up the new pin."""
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
    if str(script) in args:
        if recorded.get('revision') != production.get('revision'):
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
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


def reconcile(home, mode):
    queue = home / 'releases'
    qualified_jobs = []
    with release.lock(queue / 'release.lock'):
        for candidate in release.read_queue(queue):
            work = queue / candidate['id']
            evidence = release.load(work / 'qualification.json')
            if not evidence or candidate['status'] in ('canceled', 'blocked', 'rolled-back'):
                continue
            try:
                if candidate['status'] != 'live' and mode == 'compare':
                    continue
                if candidate['status'] != 'live':
                    promote(home, candidate, work, evidence)
                    candidate.update(status='live', updated_at=release.timestamp())
                    release.save(work / 'release.json', candidate)
                    print(f"{candidate['id']} live", flush=True)
                qualified_jobs.append((candidate, work, evidence))
            except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
                release.save(work / 'automation-error.json', {'error': str(error), 'at': release.timestamp()})
                print(f"{candidate['id']}: {error}", file=sys.stderr)
    if mode == 'promote':
        if any(candidate['target'] == 'mac-java' for candidate, _, _ in qualified_jobs):
            sync_serial_mac(home)
        return
    compared = {}
    for candidate, work, evidence in qualified_jobs:
        receipt = work / 'post-release.json'
        if receipt.exists():
            continue
        check = comparison_work(home, candidate, evidence)
        check.mkdir(parents=True, exist_ok=True)
        try:
            if check not in compared:
                with release.lock(check / 'comparison.lock'):
                    compared[check] = compare(home, check, candidate, evidence)
            results = compared[check]
            if any(row['clear_drop'] for row in results.values()) or all(
                    results.get(stage, {}).get('complete') for stage in evidence['stages']):
                with release.lock(queue / 'release.lock'):
                    if restore_previous(home, candidate, work, results):
                        candidate.update(status='rolled-back', updated_at=release.timestamp())
                        release.save(work / 'release.json', candidate)
                    release.save(receipt, {'comparison': str(check), 'results': results,
                                          'status': candidate['status'], 'at': release.timestamp()})
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
            release.save(work / 'comparison-error.json', {'error': str(error), 'at': release.timestamp()})
            print(f"{candidate['id']} comparison: {error}", file=sys.stderr)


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
    with release.lock(args.qa_home / 'releases' / f'java-{args.mode}.lock'):
        reconcile(args.qa_home, args.mode)


if __name__ == '__main__':
    main()
