"""Observe one disposable Mac Java expedition through the native viewport inbox."""

import argparse
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import sqlite3
import sys
import time
from uuid import UUID, uuid4

from fixtures import read_json
from kb import DEFAULT_QA_HOME, REVISION
from mac_retention import mac_launcher_alive
from observer import TASTE, instant, prompt_digest, queue_frame, record_queued_frame, score_frame, state_card
from observer_control import relay_completed, stop_request
from observer_triggers import ObserverTriggers
from route_observer import ALERT_SCORE, calibrated, publish_active
from results import read_log

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-multiverse'))
from live_views import RUN, capture_native_frame  # noqa: E402


TRACE_HISTORY = 2 * 1024 * 1024


def appended_rows(path, offset):
    try:
        with path.open('rb') as log:
            if offset is None:
                size = log.seek(0, os.SEEK_END)
                log.seek(max(0, size - TRACE_HISTORY))
                offset = log.tell()
                if offset:
                    log.readline()
                    offset = log.tell()
            else:
                log.seek(offset)
            data = log.read()
    except FileNotFoundError:
        return offset or 0, []
    end = data.rfind(b'\n') + 1
    rows = []
    for line in data[:end].splitlines():
        try:
            row = json.loads(line)
        except (UnicodeDecodeError, ValueError):
            continue
        if isinstance(row, dict):
            rows.append(row)
    return offset + end, rows


def sample(triggers, row):
    player = row.get('observation')
    if (row.get('action') == 'observe' and row.get('ok') and isinstance(player, dict)
            and player.get('inWorld') and isinstance(row.get('at'), str)):
        try:
            at = instant(row['at'])
        except ValueError:
            return ()
        if at.tzinfo is not None:
            return triggers.sample(at, player.get('gameTime'), player.get('health'))
    return ()


def observe_queued(qa_home, report, queued, implementer):
    try:
        data = record_queued_frame(qa_home, queued, retain=True)
        if not data:
            return None
        route = implementer is not None and data['purpose'] == 'live' and calibrated(qa_home)
        verdict = data['verdict']
        if route and verdict['score'] == 3 and (report / 'status').read_text().strip() == 'ready':
            stop_request(report, data['id'], data['tick'], verdict['kind'])
        queued.unlink(missing_ok=True)
    except (OSError, sqlite3.OperationalError) as error:
        print(f'Observer verdict queued for retry. {type(error).__name__}', file=sys.stderr, flush=True)
        return None
    if route and verdict['score'] >= ALERT_SCORE:
        try:
            for action, issue in publish_active(qa_home):
                print(f'Observer {action} issue #{issue}', flush=True)
        except (OSError, ValueError, sqlite3.Error) as error:
            print(f'Observer issue reconciliation pending. {error}', file=sys.stderr, flush=True)
    return data


def watch(qa_home, report, revision, *, probe=False, implementer=None, launcher_pid=None):
    taste = TASTE.read_text(encoding='utf-8')
    prompt_hash = prompt_digest(taste)
    attached_at = datetime.now(timezone.utc)
    triggers = ObserverTriggers(attached_at)
    actions, violations = (report / name for name in ('actions.jsonl', 'mushroom-violations.jsonl'))
    action_offset, prior_actions = appended_rows(actions, None)
    if launcher_pid is not None:
        violation_offset, initial_violations = appended_rows(violations, None)
    else:
        violation_offset = violations.stat().st_size if violations.is_file() else 0
        initial_violations = []
    for row in prior_actions:
        sample(triggers, row)
    archive = qa_home / 'knowledge' / 'observer-frames' / report.name
    pending = {'probe'} if probe else set()
    for row in initial_violations:
        pending.update(triggers.violation(row))
    deadline = time.monotonic() + 30 if probe else float('inf')
    while time.monotonic() < deadline and (launcher_pid is None or mac_launcher_alive(launcher_pid)):
        status = read_log(report, 'status').strip()
        if status != 'ready':
            if status not in {'resuming', 'held'}:
                break
            time.sleep(1)
            continue
        for queued in archive.glob('*.pending-verdict.json'):
            observe_queued(qa_home, report, queued, implementer)
        action_offset, events = appended_rows(actions, action_offset)
        violation_offset, findings = appended_rows(violations, violation_offset)
        for row in events:
            pending.update(sample(triggers, row))
        for event in findings:
            pending.update(triggers.violation(event))
        pending.update(triggers.periodic(datetime.now(timezone.utc)))
        if pending:
            pixels = capture_native_frame(report, timeout=6)
            if pixels is not None:
                captured_at = datetime.now(timezone.utc)
                tick, card = state_card(report, captured_at)
                archive.mkdir(parents=True, exist_ok=True)
                frame = archive / f'{tick}-{uuid4().hex}.png'
                frame.write_bytes(pixels)
                provider, verdict = score_frame(qa_home, frame, card, taste)
                route = implementer is not None and calibrated(qa_home)
                queued = queue_frame(report, frame, revision, tick, card, provider, verdict,
                                     'live' if route else 'shadow', prompt_hash, captured_at.isoformat())
                record = observe_queued(qa_home, report, queued, implementer)
                print(json.dumps({'id': record['id'] if record else None, 'tick': tick,
                                  'triggers': sorted(pending), **verdict}), flush=True)
                if probe:
                    return
                pending.clear()
        time.sleep(1)
    if implementer:
        relay_completed(report, implementer)
    if probe:
        raise RuntimeError('The verified client ended or did not return a native frame')


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    parser.add_argument('--launcher-pid', type=int, help='watch only while this verified Mac benchmark launcher is alive')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--probe', action='store_true', help='collect one immediate shadow frame and exit')
    mode.add_argument('--implementer-thread', type=UUID, help='enable calibrated routing for this disposable client')
    args = parser.parse_args()
    report = args.report.resolve()
    if (not report.is_dir() or not RUN.fullmatch(report.name) or not REVISION.fullmatch(args.revision)
            or not (report / 'campaign-launch').is_file() or not (report / 'actions.jsonl').is_file()):
        parser.error('Use a native disposable campaign report and its exact revision')
    source = report / 'source-build.txt'
    if not source.is_file() or f'Revision {args.revision}' not in source.read_text().splitlines():
        parser.error('The run report does not verify the requested source revision')
    if args.launcher_pid is not None:
        launch = report.parent / 'launch.json'
        request = read_json(launch) if launch.is_file() else {}
        if (args.launcher_pid <= 1 or request.get('pid') != args.launcher_pid
                or request.get('revision') != args.revision or not mac_launcher_alive(args.launcher_pid)):
            parser.error('The requested Mac benchmark launcher is unavailable or does not own this report')
    if not ((report / 'live-view-enabled').is_file() or (report / 'restored-checkpoint.json').is_file()):
        parser.error('The native client has not advertised its viewport capture inbox')
    if 'held-out' in report.parts or any((report.parent / marker).is_file() for marker in
                                        ('.mushroom-private-benchmark', '.mushroom-text-only')):
        parser.error('Private benchmarks do not publish observer frames')
    if args.implementer_thread and not calibrated(args.qa_home):
        parser.error('Live routing requires a current passing calibration and a non-held-out disposable client')
    with (report / 'observer-watch.lock').open('a') as lease:
        try:
            fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            parser.error('This native report already has a live observer')
        watch(args.qa_home, report, args.revision, probe=args.probe, launcher_pid=args.launcher_pid,
              implementer=str(args.implementer_thread) if args.implementer_thread else None)


if __name__ == '__main__':
    main()
