#!/usr/bin/env python3
"""Read-only, public seven-day harness health and feature coverage (#699)."""
import argparse
from collections import Counter
from contextlib import closing
from datetime import datetime, timedelta, timezone
from fnmatch import fnmatchcase
import json
from pathlib import Path
import re
import sqlite3
import subprocess

from tight_loop import QA, completed_time, public_bedrock_evidence, public_trial
from visual_review import MARKERS

REPO = Path(__file__).resolve().parents[2]
MOD = 'mods/mushroom-the-yorkie'
RESULT = re.compile(r'^RESULT:\s*(merged|issue|nothing|timeout|pr)\b', re.M)
SETUP = re.compile(r'launcher failure|fixture|bridge (?:startup|connection|port|setup)|path bridge port', re.I)


def records(path):
    """A concurrent writer may still be appending the last line."""
    with path.open(encoding='utf-8') as stream:
        for line in stream:
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                if line.endswith('\n'):
                    raise
                break
            if isinstance(row, dict):
                yield row


def public(home, value):
    if not isinstance(value, str) or not value:
        return None
    path = Path(value)
    if '..' in path.parts or 'held-out' in path.parts or not path.is_dir() or path.resolve() != path:
        return None
    if any(public_trial(home / 'bench' / name, path) for name in ('runs', 'creative')):
        return path
    if public_bedrock_evidence(path, home):
        return path
    return None


def worker_answer(state, row):
    claim = row.get('claim', '')
    result = row.get('result') or ''
    cause = None
    if isinstance(claim, str) and re.fullmatch(r'[a-f0-9]{24}', claim):
        answer = state / 'workers' / claim / 'answer.txt'
        if answer.is_file() and answer.resolve() == answer and not any(
                (answer.parent / marker).exists() for marker in MARKERS):
            text = answer.read_text(encoding='utf-8').strip()
            if text.startswith('{'):
                try:
                    response = json.loads(text)
                except json.JSONDecodeError:
                    return 'unknown', None
                text = response.get('disposition') or ''
                detail = response.get('failure_cause')
                if isinstance(detail, dict):
                    cause = detail.get('class')
            result = text
    match = RESULT.search(result)
    if match:
        status = {'pr': 'fix-did-not-land', 'issue': 'issue-filed'}.get(match[1], match[1])
    elif (row.get('rung_fix') or {}).get('revision'):
        status = 'merged'
    elif re.match(r'^(native (?:java |bedrock )?)?pass\b', result, re.I):
        status = 'nothing'
    elif re.match(r'^(timeout|timed out)\b', result, re.I):
        status = 'timeout'
    else:
        # A published review link alone says nothing about the worker's decision.
        status = 'unknown'
    return status, cause


def workers(state, rows, escalations):
    counts = dict.fromkeys(('merged', 'issue-filed', 'nothing', 'timeout', 'fix-did-not-land', 'unknown'), 0)
    stalled = Counter()
    for row in rows:
        status, cause = worker_answer(state, row)
        counts[status] += 1
        if status in ('timeout', 'fix-did-not-land', 'unknown'):
            label = cause or row.get('rung') or 'unclassified'
            if re.fullmatch('[a-zA-Z0-9:_-]{1,80}', label):
                stalled[label] += 1
    modes = sorted(stalled.items(), key=lambda item: (-item[1], item[0]))
    return {'counts': counts, 'escalations_in_window': escalations,
            'recurring': [{'mode': name, 'count': n} for name, n in modes[:5] if n > 1]}


def play_kind(row):
    match = re.search(r'\bspan\s*(\d+)\b', (row.get('review') or '').split('|', 1)[0])
    seconds = int(match[1]) if match else None
    passed = row.get('outcome') == 'pass' or (not row.get('outcome') and row.get('status') == 'finished')
    if passed:
        return 'short_passes' if seconds is not None and seconds < 15 else 'passes'
    reason = ' '.join(str(row.get(key) or '') for key in ('reason', 'why', 'review'))
    if (seconds is not None and seconds < 15) or SETUP.search(reason.split('sheet:', 1)[0]):
        return 'setup_failures'
    return 'unknown_failures' if seconds is None else 'gameplay_failures'


def play_summary(kinds):
    counts = Counter(kinds)
    total = sum(counts.values())
    return dict({key: counts[key] for key in ('passes', 'short_passes', 'setup_failures', 'gameplay_failures',
                                               'unknown_failures')}, trials=total,
                setup_share=round(counts['setup_failures'] / total, 4) if total else None)


def watch_status(path):
    if not path.is_file() or path.is_symlink():
        return 'absent'
    sampled = False
    try:
        for row in records(path):
            if row.get('purpose', 'live') != 'live':
                continue
            sampled = True
            for event in [row, *(row.get('noticed') or [])]:
                if not isinstance(event, dict):
                    continue
                kind = event.get('kind') or event.get('event')
                score = event.get('score', 0)
                if kind in ('wtf', 'dog-mistake', 'dog_mistake') and type(score) in (float, int) and score >= 2:
                    return 'severe'
    except (OSError, ValueError, TypeError):
        return 'unreadable'
    return 'sampled' if sampled else 'absent'


def detector_state(report):
    violations = report / 'mushroom-violations.jsonl'
    postmortem = report / 'postmortem.json'
    if any(p.is_symlink() or not p.is_file() for p in (violations, postmortem)):
        return 'unverified'
    try:
        findings = json.loads(postmortem.read_text(encoding='utf-8'))['findings']
        if not isinstance(findings, list):
            return 'unverified'
        if findings:
            return 'detected'
        for line in violations.read_text(encoding='utf-8').splitlines():
            if line.strip():
                return 'detected' if isinstance(json.loads(line), dict) else 'unverified'
    except (OSError, ValueError, TypeError, KeyError):
        return 'unverified'
    return 'gaps'


def detectors(reports, observed):
    watchers = {path: watch_status(path / 'watcher.jsonl') for path in reports | observed.keys()}
    counts = Counter(watchers.values())
    severe = {path for path, score in observed.items() if score >= 2}
    severe.update(path for path, status in watchers.items() if status == 'severe')
    states = {path: detector_state(path) for path in severe}
    return {'observer_trials': len(observed), 'watcher_trials': counts['sampled'] + counts['severe'],
            'unreadable_watchers': counts['unreadable'], 'severe_trials': len(severe),
            'gaps': list(states.values()).count('gaps'), 'unverified': list(states.values()).count('unverified'),
            'examples': sorted(p.name for p, state in states.items() if state == 'gaps'
                               and p.name.startswith('expedition-survival.'))[:3]}


def knowledge(home, start, end):
    database = home / 'knowledge/knowledge.sqlite3'
    interval = (start.isoformat(), end.isoformat())
    with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as db:
        db.execute('BEGIN')
        runs = {}
        for path, scenario, outcome in db.execute('''
            SELECT run.report, COALESCE(creative_evidence.scenario, run.segment), run.outcome
            FROM run LEFT JOIN creative_evidence ON creative_evidence.run_id = run.id
            WHERE julianday(finished_at) BETWEEN julianday(?) AND julianday(?)''', interval):
            report = public(home, path)
            if report and outcome != 'fail-harness':
                runs[report] = scenario
        observed = {report: score for value, score in db.execute('''
            SELECT run, MAX(score) FROM wtf WHERE purpose = 'live'
            AND julianday(observed_at) BETWEEN julianday(?) AND julianday(?) GROUP BY run''', interval)
                  if (report := public(home, value))}
    return runs, observed


def coverage(features, changes, kb, ledger):
    summary = {}
    mapped = set()
    untested = set()
    for name, feature in features.items():
        scenarios = set(feature['scenarios'])
        database = {path for path, scenario in kb.items() if scenario in scenarios}
        observed = {path for path, scenario in ledger.items() if scenario in scenarios}
        summary[name] = {'kb_runs': len(database), 'ledger_runs': len(observed), 'runs': len(database | observed),
                         'monitors': feature['monitors']}
        files = {f for f in changes if any(fnmatchcase(f, pattern) for pattern in feature['files'])}
        mapped.update(files)
        if not database and not observed:
            untested.update(files)
    return {'features': summary, 'zero_runs': sorted(k for k, v in summary.items() if not v['runs']),
            'kb_zero': sorted(k for k, v in summary.items() if not v['kb_runs']),
            'changed_without_runs': sorted(untested), 'unmapped_changes': sorted(set(changes) - mapped)}


def collect(home, end, features, changes):
    start = end - timedelta(days=7)
    state = home / 'tight-loop'
    trials, work, escalations = {}, [], 0
    for row in records(state / 'ledger.jsonl'):
        stamp = completed_time(row)
        if not stamp or stamp > end.timestamp():
            continue
        if row.get('event') == 'worker':
            work.append(row)
        elif row.get('event') == 'worker-escalated' and stamp >= start.timestamp():
            escalations += 1
        elif row.get('event') == 'trial' and stamp >= start.timestamp():
            if report := public(home, row.get('trial')):
                trials[report] = row
    recent = []
    for row in reversed(sorted(work, key=completed_time)):
        if public(home, row.get('evidence')):
            recent.append(row)
            if len(recent) == 25:
                break
    kb, observed = knowledge(home, start, end)
    kinds = {report: play_kind(row) for report, row in trials.items()}
    ledger = {report: row['rung'].split(':')[-1] for report, row in trials.items()
              if kinds[report] not in ('setup_failures', 'unknown_failures')}
    for report in trials.keys() - ledger.keys():
        kb.pop(report, None)
    return {'from': start.isoformat(), 'through': end.isoformat(), 'workers': workers(state, recent, escalations),
            'play': play_summary(kinds.values()), 'coverage': coverage(features, changes, kb, ledger),
            'detectors': detectors(trials.keys() | kb.keys(), observed)}


def changed_files(repo, end):
    paths = subprocess.check_output(['git', 'log', '--format=', '--name-only', '-z',
                                     '--since=' + (end - timedelta(days=7)).isoformat(),
                                     '--until=' + end.isoformat(), 'HEAD', '--', MOD], cwd=repo, text=True)
    return sorted({path.removeprefix(MOD + '/') for path in paths.split('\0')
                   if path.startswith(MOD + '/') and path != MOD + '/feature-coverage.json'
                   and 'gametest/' not in path.lower() and '/test/' not in path})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--home', type=Path, default=QA)
    parser.add_argument('--as-of', help='ISO timestamp with UTC offset, defaults to now')
    args = parser.parse_args()
    end = datetime.fromisoformat(args.as_of.replace('Z', '+00:00')) if args.as_of else datetime.now(timezone.utc)
    if not end.tzinfo:
        parser.error('--as-of needs a UTC offset')
    end = end.astimezone(timezone.utc)
    features = json.loads((REPO / MOD / 'feature-coverage.json').read_text(encoding='utf-8'))
    print(json.dumps(collect(args.home.resolve(), end, features, changed_files(REPO, end)), sort_keys=True))


if __name__ == '__main__':
    main()
