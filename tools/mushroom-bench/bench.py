#!/usr/bin/env python3
"""Run and compare the fixed Mushroom Survival segment benchmark."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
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
from threading import Event

from fixtures import K, cases, freeze_segment, now, read_json, sha256, write_json
from results import compare, headline, summarize
from worker import REPO, admit_workers, launch_trial, snapshot, unpack


DEFAULT_QA_HOME = Path.home() / 'Library/Application Support/MushroomQA'
DEFINITIONS = Path(__file__).resolve().with_name('segments.json')


def git(*args):
    return subprocess.check_output(['git', *args], cwd=REPO, text=True).strip()


def run(args, qa_home, definitions):
    if args.slot_wait <= 0:
        raise ValueError('--slot-wait must be positive')
    unknown = (set(args.segments) if args.segments else set()) - definitions.keys()
    if unknown:
        raise ValueError(f'Unknown segments: {", ".join(sorted(unknown))}')
    selected = {name: item for name, item in definitions.items()
                if args.segments is None or name in args.segments}
    if args.baseline and (args.segments is not None or args.k != K or args.tick_rate != 20):
        raise ValueError('A production baseline requires the full fixed suite at 20 TPS')
    if not re.fullmatch(r'[0-9a-fA-F]{7,40}', args.revision):
        raise ValueError('--revision must identify an immutable commit by SHA')
    revision = git('rev-parse', '--verify', args.revision + '^{commit}')
    status = git('status', '--short', '--untracked-files=all')
    bench = qa_home / 'bench'
    pool = qa_home / 'dads-beast'
    fixtures = bench / 'fixtures'
    runtime = qa_home / 'mac-runtime'
    if args.baseline:
        config = read_json(pool / 'pool-config.json')
        mac_pin = config.get('fleet_campaign_rollout', {}).get('mac', {})
        pin = mac_pin.get('revision') if mac_pin.get('enabled') else None
        pin = pin or read_json(pool / 'pool-state.json')['mac']['latest_revision']
        if git('rev-parse', '--verify', pin + '^{commit}') != revision:
            raise ValueError(f'{revision} is not the Mac production pin {pin}')
    roster = {name: cases(fixtures, segment, args.k) for name, segment in selected.items()}
    archive, digest = snapshot(revision, bench / 'snapshots')
    jars = sorted(runtime.glob('mc-agent-mcp-*.jar'), key=lambda p: p.stat().st_mtime_ns)
    if not jars:
        raise ValueError(f'Missing native bridge jar in {runtime}')
    jar = jars[-1]
    run_id = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    results = bench / 'results'
    attempt = results / revision / f'{run_id}.json'
    output = {
        'revision': revision,
        'run_id': run_id,
        'tick_rate': args.tick_rate,
        'started_at': now(),
        'finished_at': None,
        'launcher_policy': 'rules',
        'snapshot_sha256': digest,
        'bridge_sha256': sha256(jar),
        'suite_sha256': hashlib.sha256(DEFINITIONS.read_bytes()).hexdigest(),
        'git_status_short': status.splitlines(),
    }
    tasks = Queue()
    completed = Queue()
    # Sample short stages and exercise every active restore route early.
    names = sorted(roster, key=lambda name: selected[name]['max_ticks'])
    for wave in zip_longest(*(roster[name] for name in names)):
        for name, case in zip(names, wave):
            if case is not None:
                tasks.put((name, case))

    def checkpoint(finished=False):
        if finished:
            output['finished_at'] = now()
        output['segments'] = {
            name: summarize([collected[(name, case[0])] for case in roster[name]
                             if (name, case[0]) in collected], segment['start'].get('reason'))
            for name, segment in selected.items()
        }
        output['headline'] = {'product_of_pass_rates': (
            headline(output['segments'].values()) if finished and len(selected) == len(definitions) else None)}
        write_json(attempt, output)

    stop = Event()

    def work(slot, handle):
        with tempfile.TemporaryDirectory(prefix='mushroom-bench-', dir='/private/tmp') as scratch:
            source = Path(scratch)
            unpack(archive, digest, source, revision)
            if args.tick_rate != 20:
                client_source = source / 'mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest'
                if not any('MUSHROOM_EXPEDITION_TICK_RATE' in path.read_text(encoding='utf-8')
                           for path in client_source.rglob('*.java')):
                    raise ValueError('The pinned launcher has no native tick-rate support')
            while not stop.is_set():
                try:
                    name, case = tasks.get_nowait()
                except Empty:
                    break
                case_root = bench / 'runs' / revision / name / case[0] / run_id
                result = launch_trial(runtime, jar, revision, source, case_root, selected[name],
                                      case, slot, handle, args.tick_rate, stop)
                completed.put((name, result))

    def drain():
        while True:
            try:
                name, item = completed.get_nowait()
            except Empty:
                break
            collected[(name, item['fixture'])] = item
            print(f'{name} {item["fixture"]} {item["outcome"]} {item["report"]}', flush=True)
            checkpoint()

    collected = {}
    checkpoint()
    print(f'Attempt {attempt}', flush=True)
    planned = tasks.qsize()
    if planned:
        claims = admit_workers(pool, planned, args.slot_wait)
        prior = signal.signal(signal.SIGTERM, lambda *_: stop.set())
        try:
            with ThreadPoolExecutor(max_workers=len(claims)) as executor:
                jobs = [executor.submit(work, slot, handle) for slot, handle in claims]
                try:
                    while not all(job.done() for job in jobs):
                        drain()
                        stop.wait(1)
                        if stop.is_set():
                            break
                except BaseException:
                    stop.set()
                    raise
                finally:
                    for job in jobs:
                        try:
                            job.result()
                        finally:
                            drain()
        finally:
            signal.signal(signal.SIGTERM, prior)
            for _, handle in claims:
                handle.close()
    if stop.is_set() or len(collected) != planned:
        raise RuntimeError(f'Benchmark interrupted, partial results are in {attempt}')
    checkpoint(finished=True)
    canonical = results / f'{revision}.json'
    # The full result stays the revision's default after a segment rerun.
    existing = read_json(canonical) if canonical.exists() else None
    if args.baseline or args.segments is None and args.k == K or not existing:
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
