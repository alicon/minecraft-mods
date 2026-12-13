#!/usr/bin/env python3
"""Run paired base-vs-candidate Bedrock Dedicated Server comparisons on Linux."""

import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
import time

from bedrock_results import bench_receipts
from supervisor import APPLICATION_PAUSE, QA_HOME, read_json, write_json

REVISION = re.compile(r'[0-9a-f]{40}')
DEFAULT_CASES = ('owner-walk', 'guest-walk', 'survival-feed', 'fetch')
PAIRS_PER_CASE = 4
PLAY_SECONDS = 45
BASE_SEED = 5000
SEED_STRIDE = 997
LABEL = 'Windows · Bedrock server'
TICK_RATE = 20


def release_repo(home):
    for candidate in (home / 'release-autopilot/source', Path(__file__).resolve().parents[2]):
        if (candidate / 'tools/mushroom-release/bedrock_autopilot.py').is_file():
            return candidate
    return home / 'release-autopilot/source'


def load_module(name, path):
    folder = str(path.parent)
    if folder not in sys.path:
        sys.path.insert(0, folder)
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_background_modules(home):
    folder = home / 'background-bedrock'
    if not all((folder / f'{name}.py').is_file() for name in ('rejoin', 'gameplay', 'runner')):
        folder = release_repo(home) / 'tools/mushroom-qa/background-bedrock'
    modules = {}
    for name in ('rejoin', 'gameplay', 'runner'):
        modules[name] = load_module(f'_bedrock_compare_{name}', folder / f'{name}.py')
    return modules['rejoin'], modules['gameplay'], modules['runner']


def comparison_dir(home, base, candidate, cases):
    key = f"{base}:{candidate}:{','.join(sorted(cases))}"
    digest = hashlib.sha256(key.encode()).hexdigest()
    return home / 'releases/bedrock-comparisons' / digest


def summarize_pairs(pairs, needed=PAIRS_PER_CASE):
    scored = [pair for pair in pairs if pair.get('base') in ('pass', 'fail') and pair.get('candidate') in ('pass', 'fail')]
    base_passes = sum(pair['base'] == 'pass' for pair in scored)
    candidate_passes = sum(pair['candidate'] == 'pass' for pair in scored)
    complete = len(scored) >= needed
    # Clear regression when candidate drops at least 2 passes behind base on matched seeds.
    clear_drop = complete and (base_passes - candidate_passes) >= 2
    return {
        'pairs': len(scored),
        'needed': needed,
        'base_passes': base_passes,
        'candidate_passes': candidate_passes,
        'complete': complete,
        'clear_drop': clear_drop,
    }


def ensure_bundle(home, revision, scratch, autopilot=None):
    lane = home / 'background-bedrock'
    for candidate in (
        read_json(home / 'releases/production-background-bedrock.json'),
        read_json(home / f'releases/background-bedrock-{revision}/release.json'),
    ):
        if candidate.get('revision') == revision:
            digest = candidate.get('bundle_sha256', '')
            cached = lane / f'bundle-{digest}.zip'
            if re.fullmatch(r'[a-f0-9]{64}', digest) and cached.is_file():
                return cached, digest, candidate.get('addon_sha256', '')
    config = read_json(lane / 'config.json')
    linux = config.get('linux_gameplay') or {}
    if linux.get('revision') == revision:
        digest = config.get('bundle_sha256', '')
        cached = lane / f'bundle-{digest}.zip'
        if re.fullmatch(r'[a-f0-9]{64}', digest) and cached.is_file():
            return cached, digest, linux.get('addon_sha256', '')
    evidence_dir = lane / 'evidence'
    if evidence_dir.is_dir():
        for path in sorted(evidence_dir.glob('bedrock-server-*/result.json'), reverse=True):
            rec = read_json(path)
            if rec.get('revision') == revision:
                digest = rec.get('bundle_sha256', '')
                cached = lane / f'bundle-{digest}.zip'
                if re.fullmatch(r'[a-f0-9]{64}', digest) and cached.is_file():
                    return cached, digest, rec.get('addon_sha256', '')
    if autopilot is None:
        autopilot = load_module(
            '_bedrock_compare_autopilot', release_repo(home) / 'tools/mushroom-release/bedrock_autopilot.py',
        )
    bundle, digest, addon_sha = autopilot.build_bundle_from_revision(revision, scratch / f'build-{revision[:12]}')
    return bundle, digest, addon_sha


def publish_bench_result(home, revision, run_id, receipt_path, receipt, at):
    out_dir = home / 'bench/results' / revision
    out_dir.mkdir(parents=True, exist_ok=True)
    written = []
    for packet in bench_receipts(LABEL, receipt_path, receipt, at):
        packet['tick_rate'] = TICK_RATE
        destination = out_dir / f"bedrock-{packet['platform']}-{run_id}.json"
        write_json(destination, packet)
        written.append((destination, packet))
    ingest_knowledge(home, written)
    return [path for path, _ in written]


def ingest_knowledge(home, packets):
    db_path = home / 'knowledge/knowledge.sqlite3'
    if not db_path.is_file() or not packets:
        return
    try:
        with sqlite3.connect(db_path, timeout=5) as db:
            for _, packet in packets:
                revision = packet['revision']
                platform = packet['platform']
                finished = packet['finished_at']
                for segment, summary in (packet.get('segments') or {}).items():
                    for trial in summary.get('runs') or []:
                        run_id = f"{platform}:{revision}:{packet['run_id']}:{segment}:{trial.get('seed', '')}"
                        db.execute(
                            """INSERT INTO run (id, revision, segment, fixture, source, outcome,
                                                category, report, tick_rate, finished_at)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                               ON CONFLICT(id) DO NOTHING""",
                            (
                                run_id, revision, segment, str(trial.get('seed', '')),
                                platform, trial['outcome'], trial.get('category'),
                                trial.get('report', ''), TICK_RATE, finished,
                            ),
                        )
    except sqlite3.Error:
        pass


def run_arm(home, work, key, revision, bundle_path, bundle_sha, addon_sha, case, seed, *, gameplay, runner, rejoin):
    arm_dir = work / key
    receipt_path = arm_dir / 'result.json'
    if receipt_path.is_file():
        return read_json(receipt_path)
    arm_dir.mkdir(parents=True, exist_ok=True)
    lane = home / 'background-bedrock'
    config = read_json(lane / 'config.json')
    source_root = (config.get('linux_gameplay') or {}).get('source_root') or str(release_repo(home))
    settings = {'revision': revision, 'source_root': source_root, 'addon_sha256': addon_sha}
    log_path = arm_dir / 'server.log'
    deferred = arm_dir / 'deferred.json'
    try:
        code = gameplay.run_linux(
            lane, settings, bundle_sha, case, seed, PLAY_SECONDS, log_path,
            archive_path=bundle_path, work_type='exam',
        )
    except gameplay.CapacityUnavailable as error:
        # No server started. Leave the pair unscored so the next visit resumes this arm.
        write_json(deferred, dict(case=case, seed=seed, revision=revision, reason=str(error),
                                  at=datetime.now(timezone.utc).isoformat()))
        return None
    deferred.unlink(missing_ok=True)
    if code == gameplay.WORKER_UNAVAILABLE:
        raise gameplay.WorkerUnavailable(f'The {rejoin.WORKER} SSH connection is unavailable')
    output = log_path.read_text(errors='replace')
    proof = runner.verified_play(output, case, seed) if code == 0 else None
    if proof:
        status = 'passed'
        reason = runner.play_reason(proof)
    else:
        status = 'failed' if 'MUSHROOM_TEST_FAIL ' in output else 'blocked'
        reason = f'Paired {case} arm failed (exit {code}). See {log_path.name}.'
    now = time.time()
    receipt = {
        'run': arm_dir.name,
        'status': status,
        'reason': reason,
        'case': case,
        'seed': seed,
        'revision': revision,
        'bundle_sha256': bundle_sha,
        'addon_sha256': addon_sha,
        'worker': rejoin.WORKER,
        'execution_platform': 'linux',
        'server_archive': rejoin.ARCHIVE,
        'server_sha256': rejoin.ARCHIVE_SHA256,
        'returncode': code,
        'observed_at': datetime.fromtimestamp(now, timezone.utc).isoformat(),
    }
    if proof:
        receipt['gameplay_evidence'] = proof
    write_json(receipt_path, receipt)
    publish_bench_result(home, revision, f'{work.name[:12]}-{key}', receipt_path, receipt, now)
    return receipt


def compare_step(home, base, candidate, *, cases=DEFAULT_CASES, pairs_per_case=PAIRS_PER_CASE,
                 run_arm_fn=None, ensure_bundle_fn=None):
    if not (REVISION.fullmatch(base) and REVISION.fullmatch(candidate)) or base == candidate:
        raise ValueError('Paired Bedrock comparison requires two distinct 40-char commit revisions')
    work = comparison_dir(home, base, candidate, cases)
    work.mkdir(parents=True, exist_ok=True)
    plan_path = work / 'plan.json'
    if not plan_path.is_file():
        write_json(plan_path, {
            'base': base, 'candidate': candidate, 'cases': list(cases),
            'pairs_per_case': pairs_per_case, 'platform': 'linux-bedrock',
            'started_at': datetime.now(timezone.utc).isoformat(),
        })
    summary = read_json(work / 'summary.json')

    rejoin = gameplay = runner = None
    if run_arm_fn is None:
        rejoin, gameplay, runner = load_background_modules(home)

    for case in cases:
        if summary.get(case, {}).get('complete'):
            continue
        pairs_path = work / f'{case}-pairs.json'
        pairs = json.loads(pairs_path.read_text()) if pairs_path.is_file() else []
        idx = len(pairs)
        if idx >= 2 * pairs_per_case:
            summary[case] = summarize_pairs(pairs, needed=pairs_per_case)
            summary[case]['complete'] = True
            write_json(work / 'summary.json', summary)
            continue
        seed = (BASE_SEED + idx * SEED_STRIDE + sum(ord(ch) for ch in case)) % 1_000_000_000
        arms = [('base', base), ('candidate', candidate)]
        if idx % 2 == 1:
            arms.reverse()
        pair = {'index': idx, 'case': case, 'seed': seed}
        with tempfile.TemporaryDirectory(prefix='bedrock-compare-') as scratch:
            bundles = {}
            for label, rev in arms:
                if ensure_bundle_fn is not None:
                    bundles[label] = ensure_bundle_fn(home, rev, Path(scratch))
                else:
                    bundles[label] = ensure_bundle(home, rev, Path(scratch))
            for label, rev in arms:
                b_path, b_sha, a_sha = bundles[label]
                key = f'{case}-p{idx:02d}-{label}'
                if run_arm_fn is not None:
                    receipt = run_arm_fn(home, work, key, rev, b_path, b_sha, a_sha, case, seed)
                else:
                    receipt = run_arm(
                        home, work, key, rev, b_path, b_sha, a_sha, case, seed,
                        gameplay=gameplay, runner=runner, rejoin=rejoin,
                    )
                if receipt is None:
                    return summary
                status = receipt.get('status')
                pair[label] = 'pass' if status == 'passed' else 'fail' if status == 'failed' else 'blocked'
        pairs.append(pair)
        write_json(pairs_path, pairs)
        summary[case] = summarize_pairs(pairs, needed=pairs_per_case)
        write_json(work / 'summary.json', summary)
        break

    all_complete = all(summary.get(case, {}).get('complete') for case in cases)
    if all_complete:
        follow_up = [case for case in cases if summary[case].get('clear_drop')]
        post_release = home / 'releases' / f'background-bedrock-{candidate}' / 'post-release.json'
        post_release.parent.mkdir(parents=True, exist_ok=True)
        write_json(post_release, {
            'base': base,
            'candidate': candidate,
            'platform': 'linux-bedrock',
            'comparison': str(work),
            'results': summary,
            'fix_forward': follow_up,
            'at': datetime.now(timezone.utc).isoformat(),
        })
    return summary


def tick(home):
    if (home / APPLICATION_PAUSE).exists() or (home / 'background-bedrock/paused').exists():
        return None
    prod = read_json(home / 'releases/production-background-bedrock.json')
    candidate = prod.get('revision', '')
    base = prod.get('previous_pin', '')
    if not (REVISION.fullmatch(base) and REVISION.fullmatch(candidate)) or base == candidate:
        return None
    post_release = home / 'releases' / f'background-bedrock-{candidate}' / 'post-release.json'
    if post_release.is_file():
        return None
    lock_path = home / 'releases/bedrock-compare.lock'
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open('a') as lease:
        try:
            fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return None
        return compare_step(home, base, candidate)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    parser.add_argument('--base', help='Base 40-char Git revision')
    parser.add_argument('--candidate', help='Candidate 40-char Git revision')
    parser.add_argument('--cases', default=','.join(DEFAULT_CASES))
    parser.add_argument('--pairs', type=int, default=PAIRS_PER_CASE)
    args = parser.parse_args(argv)
    if args.base and args.candidate:
        cases = tuple(c.strip() for c in args.cases.split(',') if c.strip())
        result = compare_step(args.qa_home, args.base, args.candidate, cases=cases, pairs_per_case=args.pairs)
        print(json.dumps(result, indent=2))
    else:
        tick(args.qa_home)


if __name__ == '__main__':
    main()
