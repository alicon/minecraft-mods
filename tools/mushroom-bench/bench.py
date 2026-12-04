#!/usr/bin/env python3
"""Run and compare the fixed Mushroom Survival segment benchmark."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import fcntl
import hashlib
import json
from itertools import zip_longest
from pathlib import Path
from queue import Empty, Queue
import re
import signal
import subprocess
import sys
import tempfile
from threading import Event, Lock

from fixtures import K, cases, freeze_segment, now, read_json, sha256, write_json
from results import WALL_TIMEOUT, classify, compare, headline, summarize, violation_counts
from worker import REPO, admit_workers, collect_mac_trial, launch_trial, pool_lock, snapshot, unpack
from windows_worker import collect_windows_trial, launch_windows_trial


DEFAULT_QA_HOME = Path.home() / 'Library/Application Support/MushroomQA'
DEFINITIONS = Path(__file__).resolve().with_name('segments.json')
HUD_SOURCE = ('mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest/java/'
              'dev/alicon/mushroomyorkie/entity/ExpeditionDebugHud.java')


def git(*args):
    return subprocess.check_output(['git', *args], cwd=REPO, text=True).strip()


def import_trials(paths, expected, roster, definitions):
    """Resume only settled cases with the same source, bridge, rate and fixture."""
    collected = {}
    key_fields = ('revision', 'tick_rate', 'bridge_sha256', 'suite_sha256', 'snapshot_sha256')
    for path in paths:
        previous = read_json(path)
        if (any(previous.get(key) != expected.get(key) for key in key_fields)
                or previous.get('hud_debug', False) != expected.get('hud_debug', False)):
            raise ValueError(f'Prior attempt does not match this revision, runtime and suite: {path}')
        for name, segment in previous['segments'].items():
            by_fixture = {case[0]: case for case in roster.get(name, ())}
            for trial in segment['runs']:
                match = by_fixture.get(trial['fixture'])
                if match is None:
                    continue
                fixture_id, seed, fixture = match
                timed_out = trial.get('timed_out')
                if timed_out is None:
                    # Older results saved the classification but no wall-clock flag.
                    timed_out = trial['outcome'] == 'timeout' and (
                        trial.get('returncode') is None or trial.get('category') == WALL_TIMEOUT)
                if trial.get('returncode') is None and not timed_out:
                    # A canceled or interrupted process produced no final outcome.
                    continue
                if trial.get('host') == 'windows':
                    receipt_path = trial.get('ready_receipt')
                    if not receipt_path:
                        continue
                    receipt = read_json(Path(receipt_path))
                    if (receipt.get('status') != 'ready' or receipt.get('seed') != str(seed)
                            or receipt.get('fixture') != fixture_id or receipt.get('revision') != expected['revision']
                            or receipt.get('stage') != definitions[name]['stage']
                            or receipt.get('fixture_sha256') != trial.get('fixture_sha256')):
                        raise ValueError(f'Invalid Windows readiness receipt: {receipt_path}')
                digest = read_json(fixture / 'fixture.json')['sha256_of_tar'] if fixture else None
                if trial['seed'] != seed or trial.get('fixture_sha256') != digest:
                    raise ValueError(f'Prior attempt has a different start for {name}/{fixture_id}')
                report = Path(trial['report'])
                if not report.is_dir():
                    raise ValueError(f'Prior attempt is missing its report: {report}')
                outcome, category = classify(report, definitions[name]['pass'], trial['returncode'], timed_out)
                key = name, fixture_id
                item = {**trial, 'outcome': outcome, 'category': category, 'host': trial.get('host', 'mac'),
                        'mushroom_violations': violation_counts(report), 'timed_out': timed_out,
                        'imported_from': str(path), 'reclassified': True}
                if key in collected and collected[key]['report'] != trial['report']:
                    raise ValueError(f'Both prior attempts counted {name}/{fixture_id}')
                collected[key] = item
    return collected


def reattach_requests(paths, bench, output, roster, definitions, collected):
    requests = {}
    for path in paths:
        path = path.resolve()
        if path.name != 'launch.json' or not path.is_relative_to(bench / 'runs' / output['revision']):
            raise ValueError(f'Use a Windows launch receipt under this revision: {path}')
        root = path.parent
        name = root.parent.parent.name
        request = read_json(path)
        case = next((case for case in roster.get(name, ()) if case[0] == root.parent.name), None)
        if case is None or (name, case[0]) in collected:
            raise ValueError(f'Unexpected pending benchmark fixture: {root}')
        fixture_id, seed, fixture = case
        digest = read_json(fixture / 'fixture.json')['sha256_of_tar'] if fixture else None
        if (not re.fullmatch(r'[a-f0-9]{24}', request.get('windows_job', ''))
                or request.get('stage') != definitions[name]['stage']
                or request.get('fixture') != fixture_id or request.get('seed') != str(seed)
                or request.get('fixture_sha256') != digest
                or (request.get('environment', {}).get('MUSHROOM_EXPEDITION_HUD_DEBUG') == '1')
                != output.get('hud_debug', False)
                or any(request.get(key) != output[key] for key in ('revision', 'tick_rate', 'bridge_sha256', 'snapshot_sha256'))):
            raise ValueError(f'Incompatible Windows launch receipt: {path}')
        key = name, fixture_id
        if key in requests:
            raise ValueError(f'Both live tasks claim {name}/{fixture_id}')
        requests[key] = (root, request, case)
    return requests


def mac_reattach_requests(paths, bench, output, roster, definitions, collected, resumed):
    bench = bench.resolve()
    revision = output['revision']
    resumed = {path.resolve() for path in resumed}
    source = bench / 'runs' / revision
    results = bench / 'results' / revision
    requests = {}
    for path in paths:
        path = path.resolve()
        if not path.is_relative_to(source) or len(path.relative_to(source).parts) != 4 or path.name != 'launch.json':
            raise ValueError(f'Use a Mac launch receipt under this revision: {path}')
        name, fixture_id, attempt, _ = path.relative_to(source).parts
        if results / f"{attempt.removesuffix('-mac-recovery')}.json" not in resumed:
            raise ValueError(f'Mac launch receipt must belong to a resumed attempt: {path}')
        request = read_json(path)
        case = next((entry for entry in roster.get(name, ()) if entry[0] == fixture_id), None)
        identity = name, fixture_id
        if (case is None or identity in collected or identity in requests or 'windows_job' in request
                or request.get('revision') != revision or request.get('seed') != case[1]
                or request.get('stage') != definitions[name]['stage'] or type(request.get('pid')) is not int
                or request.get('hud_debug', False) != output.get('hud_debug', False)
                or request['pid'] < 2 or output['tick_rate'] != 20):
            raise ValueError(f'Incompatible Mac launch receipt: {path}')
        if case[2]:
            restore = read_json(path.parent / 'restore.json')
            original = read_json(case[2] / 'restore.json')
            restore.pop('source', None)
            original.pop('source', None)
            if restore != original:
                raise ValueError(f'Archived Mac start differs from the frozen fixture: {path}')
        requests[identity] = (path.parent, request, case)
    return requests


def run(args, qa_home, definitions, *, replay_case=None):
    if args.slot_wait <= 0:
        raise ValueError('--slot-wait must be positive')
    unknown = (set(args.segments) if args.segments else set()) - definitions.keys()
    if unknown:
        raise ValueError(f'Unknown segments: {", ".join(sorted(unknown))}')
    hud_debug = getattr(args, 'hud_debug', False)
    selected = {name: {**item, 'environment': {**item.get('environment', {}),
                                               'MUSHROOM_EXPEDITION_HUD_DEBUG': '1' if hud_debug else '0'}}
                for name, item in definitions.items() if args.segments is None or name in args.segments}
    if args.baseline and (args.segments is not None or args.k != K or args.tick_rate != 20 or hud_debug):
        raise ValueError('A production baseline requires the full fixed suite at 20 TPS with the HUD off')
    if not re.fullmatch(r'[0-9a-fA-F]{7,40}', args.revision):
        raise ValueError('--revision must identify an immutable commit by SHA')
    revision = git('rev-parse', '--verify', args.revision + '^{commit}')
    if hud_debug and not git('ls-tree', '-r', '--name-only', revision, '--', HUD_SOURCE):
        raise ValueError('The pinned revision has no expedition HUD support')
    status = git('status', '--short', '--untracked-files=all')
    bench = qa_home / 'bench'
    pool = qa_home / 'dads-beast'
    fixtures = bench / 'fixtures'
    runtime = qa_home / 'mac-runtime'
    replay = replay_case is not None
    if replay and (args.baseline or len(selected) != 1):
        raise ValueError('A category replay needs exactly one start outside the frozen suite')
    evidence = qa_home / 'knowledge/replays' if replay else bench
    if args.baseline:
        config = read_json(pool / 'pool-config.json')
        mac_pin = config.get('fleet_campaign_rollout', {}).get('mac', {})
        pin = mac_pin.get('revision') if mac_pin.get('enabled') else None
        pin = pin or read_json(pool / 'pool-state.json')['mac']['latest_revision']
        if git('rev-parse', '--verify', pin + '^{commit}') != revision:
            raise ValueError(f'{revision} is not the Mac production pin {pin}')
    roster = {name: [replay_case] if replay else cases(fixtures, segment, args.k)
              for name, segment in selected.items()}
    archive, digest = snapshot(revision, bench / 'snapshots')
    jars = sorted(runtime.glob('mc-agent-mcp-*.jar'), key=lambda p: p.stat().st_mtime_ns)
    if not jars:
        raise ValueError(f'Missing native bridge jar in {runtime}')
    jar = jars[-1]
    run_id = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    results = evidence / 'results'
    attempt = results / revision / f'{run_id}.json'
    output = {
        'revision': revision,
        'run_id': run_id,
        'tick_rate': args.tick_rate,
        'hud_debug': hud_debug,
        'started_at': now(),
        'finished_at': None,
        'launcher_policy': 'rules',
        'snapshot_sha256': digest,
        'bridge_sha256': sha256(jar),
        'hosts': ['mac', 'windows'] if args.host == 'mixed' else [args.host],
        'suite_sha256': None if replay else hashlib.sha256(DEFINITIONS.read_bytes()).hexdigest(),
        'git_status_short': status.splitlines(),
    }
    if replay:
        output['scope'] = 'category-replay'
    collected = import_trials(args.resume, output, roster, definitions)
    reattach = reattach_requests(args.reattach, bench, output, roster, definitions, collected)
    if reattach and 'windows' not in output['hosts']:
        raise ValueError('Windows reattachment requires a Windows or mixed run')
    mac_reattach = mac_reattach_requests(args.reattach_mac, bench, output, roster, definitions, collected, args.resume)
    if mac_reattach and 'mac' not in output['hosts']:
        raise ValueError('Mac reattachment requires a Mac or mixed run')
    if reattach.keys() & mac_reattach.keys():
        raise ValueError('A Mac and Windows reattachment claim the same fixture')
    pending = []
    pending_lock = Lock()
    completed = Queue()
    omitted = []
    # Sample short stages and exercise every active restore route early.
    names = sorted(roster, key=lambda name: selected[name]['max_ticks'])
    for wave in zip_longest(*(roster[name] for name in names)):
        for name, case in zip(names, wave):
            if case is None:
                continue
            identity = (name, case[0])
            if identity not in collected and identity not in reattach and identity not in mac_reattach:
                requires_mac = args.host == 'mixed' and name == 'S6-end-entry'
                pending.append((name, case, run_id, requires_mac))

    def checkpoint(finished=False):
        if finished:
            output['finished_at'] = now()
        output['segments'] = {
            name: summarize([collected[(name, case[0])] for case in roster[name]
                             if (name, case[0]) in collected], segment['start'].get('reason'))
            for name, segment in selected.items()
        }
        output['headline'] = {'product_of_pass_rates': (
            headline(output['segments'].values()) if not replay and finished and len(selected) == len(definitions) else None)}
        if omitted:
            output['unmeasured_starts'] = omitted
        write_json(attempt, output)

    stop = Event()

    def work(host, slot, handle):
        with tempfile.TemporaryDirectory(prefix='mushroom-bench-', dir='/private/tmp') as scratch:
            source = Path(scratch)
            if host == 'mac' or args.tick_rate != 20:
                unpack(archive, digest, source, revision)
            if args.tick_rate != 20:
                client_source = source / 'mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest'
                if not any('MUSHROOM_EXPEDITION_TICK_RATE' in path.read_text(encoding='utf-8')
                           for path in client_source.rglob('*.java')):
                    raise ValueError('The pinned launcher has no native tick-rate support')
            while not stop.is_set():
                with pending_lock:
                    index = next((i for i, item in enumerate(pending) if host == 'mac' or not item[3]), None)
                    if index is None:
                        return
                    name, case, trial_id, _ = pending.pop(index)
                case_root = evidence / 'runs' / revision / name / case[0] / trial_id
                if host == 'windows':
                    result = launch_windows_trial(archive, digest, jar, output['bridge_sha256'],
                                                  revision, case_root, selected[name], case, slot,
                                                  args.tick_rate, stop)
                else:
                    result = launch_trial(runtime, jar, revision, source, case_root, selected[name],
                                          case, slot, handle, args.tick_rate, stop)
                finish_case(host, name, case, trial_id, result)
                if host == 'windows':
                    # A lease admits one Windows startup. The next trial needs
                    # a new memory check because the host can change during play.
                    return

    def finish_case(host, name, case, trial_id, result):
        if host == 'windows' and args.host == 'mixed' and not result['ready_receipt']:
            with pending_lock:
                pending.insert(0, (name, case, trial_id + '-mac-recovery', True))
            completed.put((name, {**result, 'unmeasured': True}))
        else:
            completed.put((name, result))

    def recover(name, root, request, case):
        item = collect_windows_trial(root, selected[name], case, request, stop)
        finish_case('windows', name, case, run_id, item)

    def recover_mac(name, root, request, case):
        item = collect_mac_trial(root, request, selected[name], case, stop)
        if item is not None:
            finish_case('mac', name, case, run_id, item)
        elif not stop.is_set():
            print(f'Retry Mac fixture {name}/{case[0]} after missing its native exit marker: {root}', flush=True)
            with pending_lock:
                pending.insert(0, (name, case, run_id, True))

    def drain():
        while True:
            try:
                name, item = completed.get_nowait()
            except Empty:
                break
            if item.get('unmeasured'):
                omitted.append(item)
            else:
                collected[(name, item['fixture'])] = item
            print(f'{name} {item["fixture"]} {item["outcome"]} {item["report"]}', flush=True)
            checkpoint()

    checkpoint()
    print(f'Attempt {attempt}', flush=True)
    planned = sum(map(len, roster.values()))
    if len(collected) < planned:
        prior = signal.signal(signal.SIGTERM, lambda *_: stop.set())
        jobs = {}
        mac_recovery_jobs = set()
        admission_started = datetime.now(timezone.utc)
        try:
            with ThreadPoolExecutor() as executor:
                try:
                    if reattach:
                        with pool_lock(pool):
                            slots = read_json(pool / 'pool-config.json')['bench_slots']['windows']
                            for (name, _), (root, request, case) in reattach.items():
                                slot = request.get('slot')
                                if type(slot) is not int or not 0 <= slot < slots:
                                    raise ValueError(f'Windows task has no reserved slot: {root}')
                                handle = (pool / f'bench-windows-{slot}.lock').open('a')
                                try:
                                    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                                    jobs[executor.submit(recover, name, root, request, case)] = handle
                                except BaseException:
                                    handle.close()
                                    raise
                    for (name, _), (root, request, case) in mac_reattach.items():
                        mac_recovery_jobs.add(executor.submit(recover_mac, name, root, request, case))
                    while len(collected) < planned and not stop.is_set():
                        drain()
                        for job in tuple(jobs):
                            if job.done():
                                handle = jobs.pop(job)
                                handle.close()
                                job.result()
                                admission_started = datetime.now(timezone.utc)
                        for recovery in tuple(mac_recovery_jobs):
                            if recovery.done():
                                mac_recovery_jobs.remove(recovery)
                                recovery.result()
                                admission_started = datetime.now(timezone.utc)
                        if len(collected) == planned:
                            break
                        for host in output['hosts']:
                            if host == 'mac' and mac_recovery_jobs:
                                continue
                            with pending_lock:
                                waiting = sum(host == 'mac' or not item[3] for item in pending)
                            if not waiting:
                                continue
                            try:
                                claims = admit_workers(pool, waiting, 0, host)
                            except TimeoutError:
                                continue
                            for slot, handle in claims:
                                jobs[executor.submit(work, host, slot, handle)] = handle
                                admission_started = datetime.now(timezone.utc)
                        if not (jobs or mac_recovery_jobs) and (datetime.now(timezone.utc) - admission_started).total_seconds() > args.slot_wait:
                            raise TimeoutError('No reserved benchmark slot could admit the outstanding trials')
                        stop.wait(2)
                except BaseException:
                    stop.set()
                    raise
                finally:
                    for job, handle in jobs.items():
                        try:
                            job.result()
                        finally:
                            handle.close()
        finally:
            signal.signal(signal.SIGTERM, prior)
            drain()
    if stop.is_set() or len(collected) != planned:
        raise RuntimeError(f'Benchmark interrupted, partial results are in {attempt}')
    checkpoint(finished=True)
    if replay:
        return output
    canonical = results / f'{revision}.json'
    # The full result stays the revision's default after a segment rerun.
    existing = read_json(canonical) if canonical.exists() else None
    if not hud_debug and (args.baseline or args.segments is None and args.k == K or not existing):
        write_json(canonical, output)
    if args.baseline:
        write_json(results / f'baseline-{revision}.json', output)
    print(json.dumps(output['headline']), flush=True)


def result_path(results, value):
    if Path(value).is_file():
        return Path(value)
    if re.fullmatch(r'(?:baseline-)?[0-9a-f]{7,40}', value):
        prefix, sha = ('baseline-', value[9:]) if value.startswith('baseline-') else ('', value)
        revision = git('rev-parse', '--verify', sha + '^{commit}')
        return results / f'{prefix}{revision}.json'
    raise ValueError(f'Provide a revision SHA or result file: {value}')


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    cmds = parser.add_subparsers(dest='command', required=True)
    execute = cmds.add_parser('run')
    execute.add_argument('--revision', required=True)
    execute.add_argument('--segments', type=lambda value: value.split(','))
    execute.add_argument('--k', type=int, default=K, choices=range(1, K + 1))
    execute.add_argument('--tick-rate', type=int, default=20, choices=range(1, 1001),
                         metavar='TPS')
    execute.add_argument('--slot-wait', type=int, default=240, metavar='SECONDS')
    execute.add_argument('--baseline', action='store_true')
    execute.add_argument('--hud-debug', action='store_true')
    execute.add_argument('--host', choices=('mac', 'windows', 'mixed'), default='mac')
    execute.add_argument('--resume', action='append', default=[], type=Path, metavar='ATTEMPT_JSON')
    execute.add_argument('--reattach', action='append', default=[], type=Path, metavar='WINDOWS_LAUNCH_JSON')
    execute.add_argument('--reattach-mac', action='append', default=[], type=Path, metavar='MAC_LAUNCH_JSON')
    report = cmds.add_parser('report')
    report.add_argument('before')
    report.add_argument('after')
    freeze = cmds.add_parser('freeze')
    freeze.add_argument('segment')
    freeze.add_argument('manifests', type=Path, nargs='+')
    freeze.add_argument('--provenance', type=Path)
    return parser.parse_args()


def main():
    args = parse_args()
    qa_home = args.qa_home.resolve()
    definitions = {item['id']: item for item in read_json(DEFINITIONS)}
    bench = qa_home / 'bench'
    try:
        if args.command == 'run':
            run(args, qa_home, definitions)
        elif args.command == 'report':
            before, after = (read_json(result_path(bench / 'results', value))
                             for value in (args.before, args.after))
            print(compare(before, after))
        else:
            provenance = read_json(args.provenance) if args.provenance else None
            print(freeze_segment(bench / 'fixtures', definitions[args.segment], args.manifests, provenance))
    except (KeyError, OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        print(f'Benchmark: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
