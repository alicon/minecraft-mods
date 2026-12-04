"""Collect shadow observer evidence from one disposable Mac Java run."""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
import time
from uuid import uuid4

from kb import DEFAULT_QA_HOME, REVISION
from observer import TASTE, instant, prompt_digest, record_frame, score_frame, state_card
from observer_triggers import ObserverTriggers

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


def watch(qa_home, report, revision, *, probe=False):
    taste = TASTE.read_text(encoding='utf-8')
    prompt_hash = prompt_digest(taste)
    attached_at = datetime.now(timezone.utc)
    triggers = ObserverTriggers(attached_at)
    actions, violations = (report / name for name in ('actions.jsonl', 'mushroom-violations.jsonl'))
    action_offset, prior_actions = appended_rows(actions, None)
    violation_offset = violations.stat().st_size if violations.is_file() else 0
    for row in prior_actions:
        sample(triggers, row)
    archive = qa_home / 'knowledge' / 'observer-frames' / report.name
    pending = {'probe'} if probe else set()
    deadline = time.monotonic() + 30 if probe else float('inf')
    while time.monotonic() < deadline and (report / 'status').read_text().strip() == 'ready':
        action_offset, events = appended_rows(actions, action_offset)
        violation_offset, findings = appended_rows(violations, violation_offset)
        for row in events:
            pending.update(sample(triggers, row))
        for event in findings:
            pending.update(triggers.violation(event))
        if pending:
            pixels = capture_native_frame(report, timeout=6)
            if pixels is not None:
                captured_at = datetime.now(timezone.utc)
                tick, card = state_card(report, captured_at)
                archive.mkdir(parents=True, exist_ok=True)
                frame = archive / f'{tick}-{uuid4().hex}.png'
                frame.write_bytes(pixels)
                provider, verdict = score_frame(qa_home, frame, card, taste)
                record = record_frame(qa_home, report, frame, revision, tick, card, provider, verdict,
                                      'shadow', prompt_hash)
                print(json.dumps({'id': record, 'tick': tick, 'triggers': sorted(pending), **verdict}), flush=True)
                if probe:
                    return
                pending.clear()
        time.sleep(1)
    if probe:
        raise RuntimeError('The verified client ended or did not return a native frame')


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    parser.add_argument('--probe', action='store_true', help='collect one immediate shadow frame and exit')
    args = parser.parse_args()
    report = args.report.resolve()
    if (not report.is_dir() or not RUN.fullmatch(report.name) or not REVISION.fullmatch(args.revision)
            or not (report / 'campaign-launch').is_file() or not (report / 'actions.jsonl').is_file()):
        parser.error('Use a native disposable campaign report and its exact revision')
    source = report / 'source-build.txt'
    if not source.is_file() or f'Revision {args.revision}' not in source.read_text().splitlines():
        parser.error('The run report does not verify the requested source revision')
    if not ((report / 'live-view-enabled').is_file() or (report / 'restored-checkpoint.json').is_file()):
        parser.error('The native client has not advertised its viewport capture inbox')
    watch(args.qa_home, report, args.revision, probe=args.probe)


if __name__ == '__main__':
    main()
