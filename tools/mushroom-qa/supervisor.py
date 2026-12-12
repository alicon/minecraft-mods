#!/usr/bin/env python3
"""Reconcile Minecraft QA adapters with the capacity and state they report."""

import argparse
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time

from assisted_watchdog import watchdog
from bedrock_results import bench_receipts
from incidents import finished_bedrock_reports, incident_summary, update_incidents

try:
    from control import APPLICATION_PAUSE, process_commands
except ModuleNotFoundError:
    # In a checkout the API contract lives beside the HTTP and MCP adapters.
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-multiverse'))
    from control import APPLICATION_PAUSE, process_commands

QA_HOME = Path.home() / 'Library/Application Support/MushroomQA'
JAVA_JOB = 'com.alicon.mushroom-qa-pool'
SWITCH_JOB = 'com.alicon.mushroom-switch-supervisor'
SERVER_JOB = 'com.alicon.mushroom-background-bedrock'
RETAIL_JOB = 'com.alicon.mushroom-mac-bedrock'
NOELLE_JOB = 'com.alicon.mushroom-noelle-lane'
WATCHER_JOB = 'com.alicon.mushroom-watch-all'
WATCHER_SCRIPT = 'release-autopilot/source/tools/mushroom-watcher/watch_all.py'
EXPERIMENT_JOBS = {
    'watcher_experiment': (WATCHER_JOB, WATCHER_SCRIPT, 'meta-supervisor/standalone-watch-all.plist'),
    'noelle_experiment': (NOELLE_JOB, 'noelle-lane/source/tools/mushroom-bench/noelle_lane.py',
                          'releases/production-mac-java.json'),
    'switch_experiment': (SWITCH_JOB, 'switch-supervisor/source/lane_supervisor.py', 'switch-supervisor/config.json'),
    'java_experiment': (JAVA_JOB, 'dads-beast/pool_supervisor.py', 'dads-beast/pool-config.json'),
    'retail_experiment': (RETAIL_JOB, 'mac-bedrock/runner.py', 'mac-bedrock/config.json'),
    'server_experiment': (SERVER_JOB, 'background-bedrock/runner.py', 'background-bedrock/config.json'),
}
EXPERIMENT_LABELS = {job for job, _, _ in EXPERIMENT_JOBS.values()}
POOL_STALE = 180
RETRY_SECONDS = 60


def read_json(path):
    try:
        value = json.loads(path.read_text())
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def write_json(path, value):
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as pending:
        json.dump(value, pending, indent=2)
        pending.write('\n')
    os.replace(pending.name, path)


def epoch(value):
    try:
        return datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp()
    except (AttributeError, TypeError, ValueError):
        return 0


def launchctl(*arguments):
    try:
        return subprocess.run(['/bin/launchctl', *arguments], capture_output=True, text=True, timeout=8)
    except (OSError, subprocess.TimeoutExpired):
        return None


def job_target(label):
    return f'gui/{os.getuid()}/{label}'


def inspect_job(label):
    observed = launchctl('print', job_target(label))
    if observed is None or observed.returncode:
        return None
    return any(line.strip() == 'state = running' for line in observed.stdout.splitlines())


def start_job(label):
    result = launchctl('kickstart', job_target(label))
    return result is not None and result.returncode == 0


def java_status(host, sample, config, age):
    target = config.get(f'{host}_target_active', 2 if host == 'mac' else 7)
    target = None if host == 'mac' and target is None else int(target)
    active = int(sample.get('active_count', 0))
    starting = int(sample.get('starting_count', 0))
    lane = {'target': target, 'active': active, 'starting': starting,
            'held': int(sample.get('held_count', 0)), 'next_revision': sample.get('latest_revision')}
    if target is not None and target <= 0:
        return dict(lane, state='paused', reason='Configured Java worker target is zero')
    if age > POOL_STALE or sample.get('inspection_error'):
        return dict(lane, state='stale', reason='Java pool observation unavailable or stale')
    if target is not None and active + starting >= target:
        return dict(lane, state='at_capacity', reason='Target workers playing or starting')
    if not sample.get('latest_revision'):
        return dict(lane, state='blocked', reason='No verified worker snapshot available')
    if starting >= int(config.get(f'{host}_max_starting', 2)):
        return dict(lane, state='starting', reason='Concurrent startup limit reached')
    if host == 'mac':
        available = sample.get('avail_gib', 0)
        reserve = float(config.get('mac_min_avail_gib', 5.5)) + 2.5 * starting
        headroom = available - reserve
        required = 2.5
        if sample.get('memory_pressure', 1) > 1:
            return dict(lane, state='capacity_limited',
                        reason='Waiting for normal Mac memory pressure before starting Java')
        if headroom < required:
            return dict(lane, state='capacity_limited',
                        reason=f'Waiting for {reserve + required:g} GiB available on the Mac ({available:g} GiB now)')
    else:
        available = sample.get('available_gib', sample.get('free_gib', 0))
        headroom = min(available - float(config.get('windows_min_free_gib', 6.5)),
                       sample.get('commit_headroom_gib', 0) - float(config.get('windows_min_commit_headroom_gib', 3.2)))
        required = 2.2
    if headroom < required:
        return dict(lane, state='capacity_limited', reason='Available memory is below the next worker allowance')
    return dict(lane, state='refilling', reason='A worker slot is available')


def bedrock_observations(path, now):
    result = {}
    try:
        with sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=2) as db:
            rows = db.execute('''
                SELECT platform, state, reason, run_id, seen FROM activity a
                WHERE platform IN ('Mac · Bedrock', 'Switch · Bedrock')
                AND seen BETWEEN ? AND ?
                AND state != 'ended'
                AND seen = (SELECT max(b.seen) FROM activity b
                            WHERE b.platform=a.platform AND b.run_id=a.run_id)
                ORDER BY seen DESC
            ''', (now - 150, now))
            for platform, state, reason, run, seen in rows:
                result.setdefault(platform, {'state': state, 'reason': reason, 'run': run, 'seen': seen})
    except (OSError, sqlite3.Error):
        pass
    return result


def request_job(label, dispatch, now):
    prior = dispatch.get(label, {})
    if now - prior.get('at', 0) < RETRY_SECONDS:
        return
    target = job_target(label)
    running = inspect_job(label)
    if running is None:
        dispatch[label] = {'at': now, 'result': 'job_unavailable'}
        return
    if running:
        return
    result = launchctl('kickstart', target)
    ok = result is not None and not result.returncode
    dispatch[label] = {'at': now, 'result': 'requested' if ok else 'request_failed'}


def adapter_status(base, adapter, dispatch, now, *, act):
    heartbeat = read_json(base / adapter['status_file']) if adapter.get('status_file') else {}
    paused = adapter.get('pause_file')
    if paused and (base / paused).exists():
        return {'state': 'paused', 'reason': 'Test device reserved for the operator'}
    managed = adapter.get('job') or adapter.get('phase')
    if managed and now - epoch(heartbeat.get('observed_at')) > adapter.get('stale_seconds', 120):
        # A managed experiment's clock belongs to the app. Keep its label for explicit Runner Control requests.
        if act and adapter.get('job') and adapter['job'] not in EXPERIMENT_LABELS:
            request_job(adapter['job'], dispatch, now)
        if heartbeat:
            return {'state': 'stale', 'reason': 'Waiting for a fresh runner observation',
                    'previous_state': heartbeat.get('status'),
                    **{key: heartbeat[key] for key in ('run', 'scenario', 'observed_at', 'verified_progress_at')
                       if key in heartbeat}}
    if heartbeat:
        return {'state': heartbeat.get('status', 'unknown'), 'reason': heartbeat.get('reason', ''),
                **{k: heartbeat[k] for k in ('run', 'scenario', 'observed_at', 'verified_progress_at', 'retry_at',
                                             'failure_scope', 'attempts', 'retry_guard', 'waiting_for')
                   if k in heartbeat}}
    if managed:
        return {'state': 'awaiting_driver', 'reason': 'Waiting for the test runner to report'}
    return {'state': 'unmanaged', 'reason': 'No unattended native test runner is configured'}


def first_recent_frontier(path, milestone, now):
    if not milestone:
        return now
    try:
        with path.open('rb') as stream:
            stream.seek(max(0, path.stat().st_size - 262_144))
            rows = stream.read().splitlines()
    except OSError:
        return now
    since = now
    for line in reversed(rows):
        try:
            item = json.loads(line)
            observed = epoch(item.get('at_utc'))
            checkpoint = item.get('frontier_checkpoint') or {}
        except (AttributeError, ValueError):
            continue
        if not 0 < observed <= since or not checkpoint.get('milestone'):
            continue
        if checkpoint['milestone'] != milestone:
            break
        since = observed
    return since


def reconcile(base, previous, config, now, *, act):
    pool_home = base / 'dads-beast'
    pool = read_json(pool_home / 'pool-state.json')
    pool_config = read_json(pool_home / 'pool-config.json')
    age = now - epoch(pool.get('at_utc'))
    dispatch = previous.get('dispatch', {}).copy()
    lanes = {}
    java_paused = (pool_home / 'paused').exists()
    for host, label in (('mac', 'Mac · Java'), ('windows', 'Windows · Java')):
        lanes[label] = java_status(host, pool.get(host, {}), pool_config, age)
        if java_paused:
            lanes[label].update(state='paused', reason='Automatic Java dispatch is paused')

    live = bedrock_observations(base / 'multiverse/audit.sqlite3', int(now))
    configured = config.get('adapters')
    adapters = {
        'Switch · Bedrock': {'phase': 'switch_experiment', 'status_file': 'switch-supervisor/status.json',
                             'pause_file': 'switch-supervisor/paused'},
        'Mac · Bedrock': {},
        **(configured if isinstance(configured, dict) else {}),
    }
    for label, adapter in adapters.items():
        if label in lanes or not isinstance(adapter, dict):
            continue
        observed = live.get(label)
        playing = observed and observed['state'] in ('active', 'in_game', 'stationary')
        managed_mac = label == 'Mac · Bedrock' and bool(adapter.get('job'))
        if playing and not managed_mac:
            owned = adapter_status(base, adapter, dispatch, now, act=False)
            details = {key: owned[key] for key in ('scenario', 'observed_at')
                       if owned.get('run') == observed['run'] and key in owned}
            lanes[label] = dict(state='playing', reason=observed['reason'], run=observed['run'], **details)
        else:
            lanes[label] = adapter_status(base, adapter, dispatch, now, act=act)
        if observed and (not managed_mac or observed['run'] == lanes[label].get('run')):
            lanes[label]['gameplay'] = observed
        if (label == 'Switch · Bedrock' and lanes[label]['state'] == 'cooldown'
                and lanes[label].get('failure_scope') != 'rig'):
            rotation = read_json(base / 'switch-supervisor/rotation.json')
            outcomes = rotation.get('outcomes')
            pending = [(name, result) for name, result in (outcomes.items() if isinstance(outcomes, dict) else ())
                       if isinstance(result, dict) and result.get('reason')
                       and isinstance(result.get('retry_at'), (int, float)) and result['retry_at'] >= now]
            if pending:
                name, result = min(pending, key=lambda item: item[1]['retry_at'])
                lanes[label].update(retry_at=result['retry_at'], last_problem=result['reason'], retry_scenario=name)

    milestone = (pool.get('frontier_checkpoint') or {}).get('milestone')
    prior_frontier = previous.get('java_frontier', {})
    since = prior_frontier.get('since', now) if milestone == prior_frontier.get('milestone') else now
    if milestone:
        since = min(since, first_recent_frontier(pool_home / 'pool-supervisor.log', milestone, now))
    return {'observed_at': datetime.fromtimestamp(now, timezone.utc).isoformat(), 'paused': not act,
            'lanes': lanes, 'dispatch': dispatch, 'java_frontier': {
                'milestone': milestone, 'since': since, 'unchanged_seconds': round(max(0, now - since)),
            }}


def publish_bedrock_results(home, reports):
    for lane, path, source, at in reports:
        for receipt in bench_receipts(lane, path, source, at):
            root = home / 'bench/results' / receipt['revision']
            result = root / f"bedrock-{receipt['platform']}-{receipt['run_id']}.json"
            if not result.exists():
                root.mkdir(parents=True, exist_ok=True)
                write_json(result, receipt)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    parser.add_argument('--preview', action='store_true', help='Show the current state without dispatching or writing')
    args = parser.parse_args()
    state_home = args.qa_home / 'meta-supervisor'
    state_home.mkdir(parents=True, exist_ok=True)
    with (state_home / 'supervisor.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        state_file = state_home / 'status.json'
        if not args.preview:
            process_commands(args.qa_home, time.time(), inspect_job=inspect_job, start_job=start_job)
        act = not (args.preview or (state_home / 'paused').exists()
                   or (args.qa_home / APPLICATION_PAUSE).exists())
        retirement = []
        if act:
            try:
                retirement = watchdog(args.qa_home, time.time())
            except (OSError, ValueError, sqlite3.Error, subprocess.SubprocessError) as error:
                retirement = [{'status': 'inspection_error', 'reason': type(error).__name__}]
        now = time.time()
        result = reconcile(args.qa_home, read_json(state_file), read_json(state_home / 'config.json'), now, act=act)
        incidents_file = state_home / 'incidents.json'
        incidents = read_json(incidents_file)
        if act:
            bedrock = list(finished_bedrock_reports(args.qa_home, now))
            try:
                publish_bedrock_results(args.qa_home, bedrock)
            except OSError as error:
                result['bedrock_results_error'] = str(error)
            incidents = update_incidents(args.qa_home, incidents, result['lanes'], now, bedrock=bedrock)
            write_json(incidents_file, incidents)
        if incidents:
            result['incidents'] = incident_summary(incidents, state_home / 'incident-receipts')
        if retirement:
            result['assisted_java_retirement'] = retirement
        if args.preview:
            print(json.dumps(result, indent=2))
        else:
            write_json(state_file, result)


if __name__ == '__main__':
    main()
