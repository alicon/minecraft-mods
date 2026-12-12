#!/usr/bin/env python3
"""Run multi-stage headless Bedrock Survival rungs on Linux BDS and publish shared receipts."""

import argparse
from datetime import datetime, timezone
import importlib.util
import json
from pathlib import Path
import random
import re
import shlex
import sqlite3
import subprocess
import sys
import tempfile
import time

REPO = Path(__file__).resolve().parents[2]
LADDER_PATH = Path(__file__).resolve().with_name('ladders-bedrock.json')
SWITCH_LADDER_PATH = Path(__file__).resolve().with_name('ladders-switch.json')
LADDER_BY_PLATFORM = {
    'linux-bedrock': LADDER_PATH,
    'switch': SWITCH_LADDER_PATH,
}
QA_HOME = Path.home() / 'Library/Application Support/MushroomQA'
PLATFORM = 'linux-bedrock'
LANE = 'Windows · Bedrock server'
TICK_RATE = 20
PARK_WINDOW = 10
PARK_MIN_PASSES = 8
UNPARK_MAX_PASSES = 5
DEFAULT_BIOMES = ('plains', 'meadow', 'taiga', 'birch_forest', 'snowy_slopes', 'river_bank')
DEFAULT_TIMES = ('dawn', 'day', 'afternoon', 'dusk', 'night')
DEFAULT_WEATHERS = ('clear', 'rain', 'thunder')

RUN_SMOKE = """
set -eu
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
archive="$scratch/bundle.zip"
cat > "$archive"
server="$2"
timeout_s="$4"
printf '%s  %s\\n' "$1" "$archive" "$3" "$server" | sha256sum --check
python3 -m zipfile -e "$archive" "$scratch"
shift 4
env -u MUSHROOM_BEDROCK_SERVER_PREFIX timeout --kill-after=15s "${timeout_s}s" \
  python3 -u "$scratch/scripts/smoke-mushroom-bedrock.py" "$server" "$scratch/mushroom.mcaddon" "$@"
"""


def load_ladder(path=None, *, platform=PLATFORM):
    target = Path(path) if path is not None else LADDER_BY_PLATFORM.get(platform)
    if target is None:
        raise ValueError(f'Unknown Bedrock ladder platform: {platform!r}')
    data = json.loads(target.read_text(encoding='utf-8'))
    expected = data.get('platform')
    if expected not in LADDER_BY_PLATFORM or (path is None and expected != platform) or not data.get('rungs'):
        raise ValueError(f'Invalid Bedrock ladder catalog: {target}')
    return data


def generate_variation(rung, seed):
    """Deterministically pick TV-friendly biome/time/weather variation for a rung seed."""
    rng = random.Random(f"bedrock-variation:{rung['id']}:{int(seed)}")
    biomes = tuple(rung.get('biomes') or DEFAULT_BIOMES)
    times = tuple(rung.get('times_of_day') or DEFAULT_TIMES)
    weathers = tuple(rung.get('weathers') or DEFAULT_WEATHERS)
    return {
        'seed': int(seed),
        'biome': rng.choice(biomes),
        'time_of_day': rng.choice(times),
        'weather': rng.choice(weathers),
    }


def _parked_state(rows, *, window=PARK_WINDOW, park_min=PARK_MIN_PASSES, unpark_max=UNPARK_MAX_PASSES):
    """Hysteresis parking: park at >=8/10 passes, stay parked until <6/10."""
    parked = False
    for end in range(window, len(rows) + 1):
        passes = sum(row['outcome'] == 'pass' for row in rows[end - window:end])
        if not parked and passes >= park_min:
            parked = True
        elif parked and passes <= unpark_max:
            parked = False
    return parked


def _load_helper(name, path):
    folder = str(path.parent)
    if folder not in sys.path:
        sys.path.insert(0, folder)
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def rung_history(home, revision, ladder):
    """Read terminal Bedrock rung results for the exact revision from bench/results."""
    platform = ladder.get('platform', PLATFORM)
    results_dir = home / 'bench/results' / revision
    by_rung = {rung['id']: [] for rung in ladder['rungs']}
    alias = {}
    for rung in ladder['rungs']:
        alias[rung['id']] = rung['id']
        if rung.get('scenario_id'):
            alias[rung['scenario_id']] = rung['id']
    if not results_dir.is_dir():
        return by_rung
    for path in sorted(results_dir.glob(f'bedrock-{platform}-*.json')):
        try:
            packet = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            continue
        if packet.get('scope') != 'bedrock' or packet.get('platform') != platform:
            continue
        for segment, summary in (packet.get('segments') or {}).items():
            target = alias.get(segment)
            if target is None:
                continue
            for run in summary.get('runs') or []:
                outcome = run.get('outcome')
                if outcome in ('pass', 'fail-mushroom', 'fail-bot', 'fail-harness', 'timeout'):
                    by_rung[target].append({
                        'outcome': outcome,
                        'finished_at': packet.get('finished_at', ''),
                        'category': run.get('category'),
                    })
    for rows in by_rung.values():
        rows.sort(key=lambda row: row['finished_at'])
    return by_rung


def scoreboard(home, revision, ladder=None):
    ladder = ladder or load_ladder()
    history = rung_history(home, revision, ladder)
    window = int(ladder.get('park_window', PARK_WINDOW))
    park_min = int(ladder.get('park_min_passes', PARK_MIN_PASSES))
    unpark_max = int(ladder.get('unpark_max_passes', UNPARK_MAX_PASSES))
    board = []
    for rung in ladder['rungs']:
        rows = history[rung['id']]
        recent = rows[-window:]
        passes = sum(row['outcome'] == 'pass' for row in recent)
        total = len(recent)
        rate = (passes / total) if total else 0.0
        parked = _parked_state(rows, window=window, park_min=park_min, unpark_max=unpark_max)
        weight = 0.05 if parked else max(0.1, 1.0 - rate)
        board.append({
            'id': rung['id'],
            'scenario_id': rung.get('scenario_id', rung['id']),
            'parent': rung['parent'],
            'level': rung['level'],
            'label': rung['label'],
            'driver': rung['driver'],
            'samples': len(rows),
            'recent_passes': passes,
            'recent_total': total,
            'win_rate': round(rate, 3),
            'parked': parked,
            'weight': round(weight, 3),
        })
    return board


def select_next_rung(home, revision, ladder=None, *, rng=None, allowed_scenarios=None):
    ladder = ladder or load_ladder()
    board = scoreboard(home, revision, ladder)
    by_id = {rung['id']: rung for rung in ladder['rungs']}
    if allowed_scenarios is not None:
        allowed = set(allowed_scenarios)
        board = [row for row in board if row['id'] in allowed or row['scenario_id'] in allowed]
        if not board:
            return None
    active = [row for row in board if not row['parked']]
    candidates = active or board
    untested = [row for row in candidates if row['recent_total'] == 0]
    if untested:
        return by_id[untested[0]['id']]
    weights = [row['weight'] for row in candidates]
    chooser = rng or random.Random()
    picked = chooser.choices(candidates, weights=weights, k=1)[0]
    return by_id[picked['id']]


def _publish_receipt(home, revision, rung, run_id, run_dir, status, reason, seed, *,
                     bundle_sha='', addon_sha='', server_archive='', server_sha='', returncode=0):
    now = time.time()
    receipt_path = run_dir / 'result.json'
    receipt = {
        'run': run_id,
        'scenario_id': rung['id'],
        'scenario': rung['label'],
        'status': status,
        'reason': reason,
        'seed': seed,
        'revision': revision,
        'bundle_sha256': bundle_sha,
        'addon_sha256': addon_sha,
        'worker': 'dads-beast-linux',
        'execution_platform': 'linux',
        'server_archive': server_archive,
        'server_sha256': server_sha,
        'returncode': returncode,
        'observed_at': datetime.fromtimestamp(now, timezone.utc).isoformat(),
    }
    receipt_path.write_text(json.dumps(receipt, indent=2) + '\n', encoding='utf-8')
    qa_results = _load_helper('_bedrock_rungs_results', REPO / 'tools/mushroom-qa/bedrock_results.py')
    out_dir = home / 'bench/results' / revision
    out_dir.mkdir(parents=True, exist_ok=True)
    written = []
    for packet in qa_results.bench_receipts(LANE, receipt_path, receipt, now):
        packet['tick_rate'] = TICK_RATE
        destination = out_dir / f"bedrock-{packet['platform']}-{run_id}.json"
        destination.write_text(json.dumps(packet, indent=2) + '\n', encoding='utf-8')
        written.append((destination, packet))
    db_path = home / 'knowledge/knowledge.sqlite3'
    if db_path.is_file() and written:
        try:
            with sqlite3.connect(db_path, timeout=5) as db:
                for _, packet in written:
                    for segment, summary in (packet.get('segments') or {}).items():
                        for trial in summary.get('runs') or []:
                            tid = f"{PLATFORM}:{revision}:{run_id}:{segment}:{seed}"
                            db.execute(
                                """INSERT INTO run (id, revision, segment, fixture, source, outcome,
                                                    category, report, tick_rate, finished_at)
                                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                   ON CONFLICT(id) DO NOTHING""",
                                (
                                    tid, revision, segment, str(seed), PLATFORM,
                                    trial['outcome'], trial.get('category'),
                                    trial.get('report', ''), TICK_RATE, packet['finished_at'],
                                ),
                            )
        except sqlite3.Error:
            pass
    return receipt, [path for path, _ in written]


def run_rung(home, rung, *, revision=None, seed=None, execute_fn=None):
    lane = home / 'background-bedrock'
    config = json.loads((lane / 'config.json').read_text(encoding='utf-8')) if (lane / 'config.json').is_file() else {}
    linux = config.get('linux_gameplay') or {}
    revision = revision or linux.get('revision') or subprocess.check_output(
        ['git', '-C', str(REPO), 'rev-parse', 'HEAD'], text=True, timeout=15
    ).strip()
    if not re.fullmatch(r'[0-9a-f]{40}', revision):
        raise ValueError(f'Expected 40-char revision, got {revision!r}')
    seed = seed if seed is not None else (int(time.time_ns()) % 900_000_000 + 1000)
    run_id = datetime.now(timezone.utc).strftime(f"bedrock-rung-{rung['id']}-%Y%m%dT%H%M%S%fZ")
    run_dir = lane / 'evidence' / run_id
    run_dir.mkdir(parents=True, exist_ok=True)
    bundle_sha = config.get('bundle_sha256', '')
    addon_sha = linux.get('addon_sha256', '')

    if execute_fn is not None:
        status, reason, code = execute_fn(home, rung, revision, seed, run_dir)
        return _publish_receipt(
            home, revision, rung, run_id, run_dir, status, reason, seed,
            bundle_sha=bundle_sha, addon_sha=addon_sha, returncode=code,
        )

    rejoin = _load_helper('_bedrock_rungs_rejoin', REPO / 'tools/mushroom-qa/background-bedrock/rejoin.py')
    if rung['driver'] == 'bedrock-visit':
        rejoin_rev = config.get('rejoin_revision') or revision
        passed = rejoin.run(lane, rejoin_rev, run_dir, companion_bundle=(bundle_sha, addon_sha))
        status = 'passed' if passed else 'failed'
        reason = ('Headless NetherNet portal and restart rejoin verified.' if passed
                  else 'Headless NetherNet portal rejoin did not verify same-dog identity.')
        return _publish_receipt(
            home, revision, rung, run_id, run_dir, status, reason, seed,
            bundle_sha=bundle_sha, addon_sha=addon_sha,
            server_archive=rejoin.ARCHIVE, server_sha=rejoin.ARCHIVE_SHA256,
            returncode=0 if passed else 1,
        )

    worker = rejoin.linux_worker(lane)
    server = worker.root / rejoin.CASE / rejoin.ARCHIVE
    archive = lane / f'bundle-{bundle_sha}.zip'
    if not archive.is_file():
        raise FileNotFoundError(f'Missing pinned Bedrock bundle {archive}')
    timeout_s = int(rung.get('timeout_seconds', 240))
    flags = [*rung.get('flags', ()), '--play-seed', str(seed)]
    command = shlex.join(map(str, [
        'bash', '-c', RUN_SMOKE, 'bedrock-rung', bundle_sha, server,
        rejoin.ARCHIVE_SHA256, timeout_s, *flags,
    ]))
    pool = home / 'dads-beast'
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from bench_mix import request_work
    from worker import admit_workers
    with request_work(pool, 'linux', 'exploration'):
        (_, lease), = admit_workers(pool, 1, 75, 'linux', defer_to_gate=True)
    log_path = run_dir / 'server.log'
    with lease:
        with archive.open('rb') as payload, log_path.open('wb') as stream:
            proc = subprocess.run(
                [*worker.ssh, command], stdin=payload, stdout=stream, stderr=subprocess.STDOUT,
                timeout=timeout_s + 60, check=False,
            )
    output = log_path.read_text(errors='replace')
    marker = rung['native_marker']
    if proc.returncode == 0 and marker in output and 'MUSHROOM_TEST_FAIL ' not in output:
        status = 'passed'
        reason = f"Bedrock rung {rung['id']} verified ({marker})."
    elif 'MUSHROOM_TEST_FAIL ' in output:
        status = 'failed'
        reason = f"Bedrock rung {rung['id']} failed assertion. See {run_id}/server.log."
    else:
        status = 'blocked' if proc.returncode == 255 else 'failed'
        reason = f"Bedrock rung {rung['id']} exited {proc.returncode} without {marker}. See {run_id}/server.log."
    return _publish_receipt(
        home, revision, rung, run_id, run_dir, status, reason, seed,
        bundle_sha=bundle_sha, addon_sha=addon_sha,
        server_archive=rejoin.ARCHIVE, server_sha=rejoin.ARCHIVE_SHA256,
        returncode=proc.returncode,
    )


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    parser.add_argument('--platform', choices=tuple(LADDER_BY_PLATFORM), default=PLATFORM)
    parser.add_argument('--revision', help='Target 40-char revision (defaults to live pin)')
    parser.add_argument('--rung', help='Specific Bedrock rung id to run (defaults to weighted selection)')
    parser.add_argument('--seed', type=int, help='Explicit gameplay seed')
    parser.add_argument('--scoreboard', action='store_true', help='Print current per-rung scoreboard and exit')
    parser.add_argument('--select', action='store_true', help='Print the next weighted rung and variation as JSON')
    args = parser.parse_args(argv)

    ladder = load_ladder(platform=args.platform)
    if args.platform == 'switch':
        manifest = args.qa_home / 'switch-supervisor/source/bench-source.json'
        switch_meta = json.loads(manifest.read_text(encoding='utf-8')) if manifest.is_file() else {}
        revision = args.revision or switch_meta.get('revision', '')
    else:
        lane = args.qa_home / 'background-bedrock'
        config = json.loads((lane / 'config.json').read_text(encoding='utf-8')) if (lane / 'config.json').is_file() else {}
        revision = args.revision or (config.get('linux_gameplay') or {}).get('revision', '')
    if args.scoreboard:
        print(json.dumps(scoreboard(args.qa_home, revision, ladder), indent=2))
        return
    if args.rung:
        rung = next((r for r in ladder['rungs'] if r['id'] == args.rung), None)
        if rung is None:
            parser.error(f"Unknown Bedrock rung: {args.rung}")
    else:
        rung = select_next_rung(args.qa_home, revision, ladder)
    if args.select or args.platform == 'switch':
        seed = args.seed if args.seed is not None else (int(time.time_ns()) % 900_000_000 + 1000)
        print(json.dumps({'platform': args.platform, 'revision': revision,
                          'rung': rung, 'variation': generate_variation(rung, seed)}, indent=2))
        return
    receipt, files = run_rung(args.qa_home, rung, revision=revision, seed=args.seed)
    print(json.dumps({'receipt': receipt, 'published': [str(p) for p in files]}, indent=2))


if __name__ == '__main__':
    main()
