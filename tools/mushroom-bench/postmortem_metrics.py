"""Archive scored native action-log reviews and compare matched natural trials."""
from collections import Counter
from contextlib import closing, suppress
from datetime import datetime, timezone
from itertools import chain, product
from math import fsum, isfinite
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
CREATE TABLE IF NOT EXISTS run_trapped_movement (
    report TEXT PRIMARY KEY, movement_seconds REAL NOT NULL, trapped_seconds REAL NOT NULL
);
"""
DOJO_DRILLS = {'idle': 'survive', 'cycle': 'walk', 'hollow-arrival': 'log', 'trapped': 'walk'}


def inspect_trial(trial, *, archive=False):
    if not trial.get('report'):
        return None
    report = Path(trial['report'])
    cached = report / 'postmortem.json'
    trace = report / 'actions.jsonl'
    data = None
    if cached.is_file() and (not trace.is_file() or cached.stat().st_mtime_ns >= trace.stat().st_mtime_ns):
        with suppress(ValueError, OSError):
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
    kinds = Counter(item['kind'] for item in data['findings'])
    if data['trapped_episodes']:
        kinds['trapped'] = len(data['trapped_episodes'])
    return {'span_seconds': data['span_seconds'], 'dumb_seconds': data['dumb_seconds'], 'kinds': dict(kinds),
            'passage_torches': data['passage_torches'],
            **{key: data[key] for key in ('movement_seconds', 'trapped_seconds', 'trapped_share', 'watcher_takeovers')}}


def record_trial(qa, revision, segment, trial, finished, *, private=False):
    try:
        result = inspect_trial(trial, archive=True)
        if result is None:
            return
        trial['postmortem'] = result
        trial['trapped_share'] = result['trapped_share']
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
    if 'movement_seconds' in metric:
        db.execute("""INSERT INTO run_trapped_movement VALUES (?, ?, ?)
                    ON CONFLICT(report) DO UPDATE SET movement_seconds=excluded.movement_seconds,
                        trapped_seconds=excluded.trapped_seconds""",
                   (str(report.resolve()), metric['movement_seconds'], metric['trapped_seconds']))


def mac_campaign_receipts(qa, since):
    for report in (qa / 'mac-java-reports').glob('expedition-survival.*'):
        if report.is_symlink():
            continue
        status = report / 'status'
        try:
            finished = status.stat().st_mtime
            if finished < since or status.read_text().strip() not in ('finished', 'failed'):
                continue
            marker = (report / 'source-build.txt').read_text().strip()
            if match := re.match(r'^Revision ([a-f0-9]{40})$', marker):
                yield match.group(1), 'expedition', {'host': 'mac', 'report': str(report)}, \
                    datetime.fromtimestamp(finished, timezone.utc).isoformat()
        except (OSError, KeyError, TypeError, ValueError):
            continue


def bench_receipts(qa, since):
    for receipt in (qa / 'bench/results').glob('*/*.json'):
        try:
            if receipt.is_symlink() or receipt.stat().st_mtime < since:
                continue
            result = read_json(receipt)
            if not result.get('finished_at') or result.get('scope') in ('held-out', 'resource-start'):
                continue
            for segment, section in result['segments'].items():
                for trial in section['runs']:
                    if trial['outcome'] != 'fail-harness':
                        yield result['revision'], segment, trial, result['finished_at']
        except (OSError, KeyError, TypeError, ValueError):
            continue


def collect_recent(qa, since):
    """Recover missed postmortems without holding the knowledge writer during scans."""
    from kb import KNOWLEDGE_DATABASE, writer

    database = (qa / KNOWLEDGE_DATABASE).resolve()
    existing = set()
    with suppress(sqlite3.OperationalError):
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as db:
            existing.update(report for report, in db.execute('SELECT report FROM run_trapped_movement'))
    records = {}
    for revision, segment, trial, finished in chain(mac_campaign_receipts(qa, since), bench_receipts(qa, since)):
        try:
            report = Path(trial['report']).resolve()
            if str(report) in existing or report in records:
                continue
            metric = inspect_trial(trial, archive=True)
            if metric:
                trace = report / 'actions.jsonl'
                finished = trial.get('finished_at') or (
                    datetime.fromtimestamp(trace.stat().st_mtime, timezone.utc).isoformat()
                    if trace.is_file() else finished)
                records[report] = revision, trial['host'], segment, finished, metric
        except (OSError, KeyError, TypeError, ValueError):
            continue
    if records:
        with writer(database, timeout=10) as db:
            for report, fields in records.items():
                store(db, report, *fields)
    return len(records)


def trapped_share_value(trial):
    ratio = trial.get('trapped_share', (trial.get('postmortem') or {}).get('trapped_share'))
    return ratio if type(ratio) in (int, float) and 0 <= ratio <= 1 else None


def matched_trapped_shares(before, after):
    """Summarize measured movement on exact matched starts."""
    def identity(trial):
        return tuple(trial.get(key) for key in ('fixture', 'seed', 'origin', 'fixture_sha256'))

    left, right = ({identity(trial): trial for trial in side} for side in (before, after))
    paired = [(trapped_share_value(left[key]), trapped_share_value(right[key]))
              for key in left.keys() & right.keys()]
    measured = [(a, b) for a, b in paired if a is not None and b is not None]
    if measured:
        count = len(measured)
        expected = len(left.keys() | right.keys())
        return {'pairs': count, 'expected': expected, 'complete': count == expected,
                'base': fsum(row[0] for row in measured) / count,
                'candidate': fsum(row[1] for row in measured) / count}


def matched_rates(before, after):
    left = {(trial.get('fixture'), trial.get('seed')): trial for trial in before}
    right = {(trial.get('fixture'), trial.get('seed')): trial for trial in after}
    deltas = []
    for key in sorted(left.keys() & right.keys(), key=repr):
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
                      candidate=sum(row[1] for row in deltas) / len(deltas),
                      regression_p=paired_regression_p([after - before for before, after in deltas]))
    return result


def paired_regression_p(deltas):
    """Exact one-sided randomization test for a paired rate increase."""
    differences = [delta for delta in deltas if delta]
    observed = fsum(differences)
    if observed <= 0:
        return 1.0
    cutoff = observed - 1e-9
    extremes = sum(fsum(sample) >= cutoff for sample in product(*[(-delta, delta) for delta in differences]))
    return extremes / 2**len(differences)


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
