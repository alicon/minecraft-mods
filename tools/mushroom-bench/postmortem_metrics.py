"""Archive scored native action-log reviews and compare matched natural trials."""
from collections import Counter
from datetime import datetime, timezone
from math import isfinite
from pathlib import Path
import json
import sqlite3
import re
import sys

from fixtures import read_json, write_json
from postmortem import VERSION, review

SCHEMA = """
CREATE TABLE IF NOT EXISTS run_postmortem (
    report TEXT PRIMARY KEY, revision TEXT, host TEXT, segment TEXT, finished_at TEXT,
    span_seconds REAL NOT NULL, dumb_seconds REAL NOT NULL, kinds TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS postmortem_finished ON run_postmortem(finished_at);
"""
DOJO_DRILLS = {'idle': 'survive', 'cycle': 'walk', 'hollow-arrival': 'log'}


def inspect_trial(trial, *, archive=False):
    if not trial.get('report'):
        return None
    report = Path(trial['report'])
    cached = report / 'postmortem.json'
    trace = report / 'actions.jsonl'
    data = None
    if cached.is_file() and (not trace.is_file() or cached.stat().st_mtime_ns >= trace.stat().st_mtime_ns):
        candidate = read_json(cached)
        if isinstance(candidate, dict) and candidate.get('version') == VERSION:
            data = candidate
    if data is None:
        if not trace.is_file():
            return None
        data = review(report)
        if archive:
            write_json(cached, data)
    if not data['span_seconds'] or trial.get('outcome') == 'fail-harness':
        return None
    return {'span_seconds': data['span_seconds'], 'dumb_seconds': data['dumb_seconds'],
            'kinds': dict(Counter(item['kind'] for item in data['findings']))}


def record_trial(qa, revision, segment, trial, finished, *, private=False):
    try:
        result = inspect_trial(trial, archive=True)
        if result is None:
            return
        trial['postmortem'] = result
        if not private:
            from kb import KNOWLEDGE_DATABASE, writer
            with writer(qa / KNOWLEDGE_DATABASE, timeout=1) as db:
                store(db, Path(trial['report']), revision, trial['host'], segment,
                      trial.get('finished_at') or finished, result)
    except (OSError, KeyError, TypeError, ValueError, sqlite3.Error) as error:
        print(f'Postmortem archive pending for {segment}: {type(error).__name__}', file=sys.stderr)


def store(db, report, revision, host, segment, finished, metric):
    db.execute("""INSERT INTO run_postmortem VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(report) DO UPDATE SET
                    span_seconds=excluded.span_seconds, dumb_seconds=excluded.dumb_seconds, kinds=excluded.kinds""",
               (str(report.resolve()), revision, host, segment, finished, metric['span_seconds'],
                metric['dumb_seconds'], json.dumps(metric['kinds'], sort_keys=True)))


def collect_mac_campaigns(db, qa, start):
    for report in (qa / 'mac-java-reports').glob('expedition-survival.*'):
        if report.is_symlink():
            continue
        status = report / 'status'
        try:
            finished = status.stat().st_mtime
            if finished < start or status.read_text().strip() not in ('finished', 'failed'):
                continue
            if db.execute('SELECT 1 FROM run_postmortem WHERE report=?', (str(report.resolve()),)).fetchone():
                continue
            marker = (report / 'source-build.txt').read_text().strip()
            if not (match := re.match(r'^Revision ([a-f0-9]{40})$', marker)):
                continue
            metric = inspect_trial({'report': str(report)}, archive=True)
            if metric:
                store(db, report, match.group(1), 'mac', 'expedition',
                      datetime.fromtimestamp(finished, timezone.utc).isoformat(), metric)
        except (OSError, KeyError, TypeError, ValueError):
            continue


def collect_recent(db, qa, since):
    """Catch terminal reports from already-running dispatchers and retry missed writes."""
    collect_mac_campaigns(db, qa, since)
    for receipt in (qa / 'bench/results').glob('*/*.json'):
        try:
            if receipt.is_symlink() or receipt.stat().st_mtime < since:
                continue
            result = read_json(receipt)
            if not result.get('finished_at') or result.get('scope') in ('held-out', 'resource-start'):
                continue
            for segment, section in result['segments'].items():
                for trial in section['runs']:
                    if trial['outcome'] == 'fail-harness':
                        continue
                    report = Path(trial['report']).resolve()
                    if db.execute('SELECT 1 FROM run_postmortem WHERE report=?', (str(report),)).fetchone():
                        continue
                    metric = inspect_trial(trial, archive=True)
                    if metric:
                        store(db, report, result['revision'], trial['host'], segment,
                              trial.get('finished_at') or result['finished_at'], metric)
        except (OSError, KeyError, TypeError, ValueError):
            continue


def matched_rates(before, after):
    left = {(trial.get('fixture'), trial.get('seed')): trial for trial in before}
    right = {(trial.get('fixture'), trial.get('seed')): trial for trial in after}
    deltas = []
    for key in left.keys() & right.keys():
        rates = []
        for trial in (left[key], right[key]):
            try:
                metric = trial.get('postmortem') or inspect_trial(trial, archive=True)
                span, dumb = metric['span_seconds'], metric['dumb_seconds']
            except (OSError, KeyError, TypeError, ValueError):
                break
            if not all(type(n) in (int, float) and isfinite(n) for n in (span, dumb)) or not 0 <= dumb <= span or not span:
                break
            rates.append(3600 * dumb / span)
        if len(rates) == 2:
            deltas.append(rates)
    result = {'pairs': len(deltas), 'expected': len(left.keys() | right.keys()), 'complete': bool(deltas) and len(deltas) == len(left.keys() | right.keys())}
    if deltas:
        result.update(base=sum(row[0] for row in deltas) / len(deltas),
                      candidate=sum(row[1] for row in deltas) / len(deltas))
    return result


def recent_kinds(db, since, until):
    try:
        rows = db.execute("""SELECT kinds FROM run_postmortem
            WHERE julianday(finished_at) BETWEEN julianday(?) AND julianday(?)
              AND (segment GLOB 'S[0-8]-*' OR segment='expedition')""", (since, until))
        counts = Counter()
        for (row,) in rows:
            counts.update(json.loads(row))
        return counts
    except sqlite3.OperationalError:
        return Counter()


def drill_for(kinds):
    return DOJO_DRILLS[max(DOJO_DRILLS, key=lambda kind: kinds.get(kind, 0))] if kinds else 'walk'
