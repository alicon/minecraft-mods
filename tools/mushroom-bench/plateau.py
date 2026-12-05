"""Check comparable Java gate history for signs that QA needs a design review."""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from math import comb, prod
from pathlib import Path
import sqlite3
from uuid import uuid4

import bet_queue

from fix_attempts import ARCHITECTURE_LABEL, repeated_patching
from fixtures import read_json, write_json
from gate import SIGNIFICANCE
from kb import DEFAULT_QA_HOME, KNOWLEDGE_DATABASE, REVISION, record_gate_generation, writer
from java_priority import gate_omissions
from postmortem_metrics import collect_recent
import thermostat


REVIEW_PERIOD = timedelta(days=7)
WINDOW_SIZE = 10
TRAILING_SIZE = 5
REQUEST = 'convergence-request.json'
LAST_REVIEW = 'convergence-last-review.json'
SEGMENTS = Path(__file__).with_name('segments.json')


def utc(value):
    stamp = datetime.fromisoformat(value.replace('Z', '+00:00'))
    return (stamp if stamp.tzinfo else stamp.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


@dataclass(frozen=True)
class Measurement:
    revision: str
    at: datetime
    rates: tuple
    counts: tuple | None

    @property
    def headline(self):
        return prod(rate for _, rate in self.rates)

    @property
    def frontier(self):
        return next((name for name, rate in self.rates if rate < 0.5), None)


def measured_gates(root, segment_names, as_of):
    """Group complete passes by host, frozen roster, and measurement conditions."""
    cohorts = defaultdict(list)
    for path in sorted(root.glob('*.json')):
        if not REVISION.fullmatch(path.stem):
            continue
        bundle = read_json(path)
        records = bundle.get('hosts', {}) if bundle.get('version') == 2 else {bundle.get('host'): bundle}
        for host, record in records.items():
            rows = record.get('segments', {})
            omitted = gate_omissions(record)
            names = tuple(name for name in segment_names if name not in omitted)
            if (host not in ('mac', 'linux', 'windows') or record.get('host') != host
                    or record.get('candidate') != path.stem or record.get('verdict') != 'PASS'
                    or record.get('override') or record.get('invalid_segments')
                    or not names or set(rows) != set(names) or not record.get('suite_sha256')
                    or not record.get('bridge_sha256') or not record.get('tick_rate')):
                continue
            at = utc(record['at'])
            rates = tuple((name, rows[name].get('candidate_rate')) for name in names)
            if at > as_of or any(rate is None or not 0 <= rate <= 1 for _, rate in rates):
                continue
            counts = tuple(rows[name].get('candidate_counts') for name in names)
            if all(counts):
                counts = tuple((item['passes'], item['trials']) for item in counts)
                if any(not 0 <= a <= b or b == 0 or a / b != rate for (a, b), (_, rate) in zip(counts, rates)):
                    raise ValueError(f'Gate counts do not match the measured rates in {path}')
            else:
                counts = None
            fixture = record.get('fixture_adapter', {}).get('shared_setup_blob')
            cohort = (host, record['suite_sha256'], record['bridge_sha256'], record['tick_rate'],
                      record.get('roster_sha256'), fixture)
            cohorts[cohort].append(Measurement(path.stem, at, rates, counts))
    return {key: sorted(gates, key=lambda gate: (gate.at, gate.revision)) for key, gates in cohorts.items()}


def headline_improvement(before, after):
    """Exact one-sided test on the product difference, conditioned per segment."""
    if before.counts is None or after.counts is None:
        return None
    first_passes, first_trials = map(prod, zip(*before.counts))
    last_passes, last_trials = map(prod, zip(*after.counts))
    observed = last_passes * first_trials - first_passes * last_trials
    if observed <= 0:
        return 1.0
    distribution = {(1, 1): 1}
    denominator = 1
    for (a, a_total), (b, b_total) in zip(before.counts, after.counts):
        successes = a + b
        denominator *= comb(a_total + b_total, successes)
        choices = [(x, successes - x, comb(a_total, x) * comb(b_total, successes - x))
                   for x in range(max(0, successes - b_total), min(a_total, successes) + 1)]
        updated = Counter()
        for (a_product, b_product), weight in distribution.items():
            for x, y, choice_weight in choices:
                updated[a_product * x, b_product * y] += weight * choice_weight
        distribution = updated
    return sum(weight for (a, b), weight in distribution.items()
               if b * first_trials - a * last_trials >= observed) / denominator


def review_signals(cohorts, suspects, last_review, started, as_of):
    signals, grades = [], []
    for cohort, gates in cohorts.items():
        host = cohort[0]
        # Older receipts have segment rates, but cannot establish cross-revision roster identity.
        if not cohort[4]:
            continue
        identity = sha256(json.dumps(cohort).encode()).hexdigest()[:16]
        recent = gates[-TRAILING_SIZE:]
        if len(recent) == TRAILING_SIZE:
            window = f'{identity}:{recent[0].revision}:{recent[-1].revision}'
            comparisons = [headline_improvement(recent[0], item) for item in recent[1:]]
            if all(p is not None and p >= SIGNIFICANCE for p in comparisons):
                signals.append({'key': f'flat-headline:{window}', 'kind': 'flat-headline', 'host': host,
                                'p_values': comparisons})
            if recent[0].frontier and all(gate.frontier == recent[0].frontier for gate in recent):
                signals.append({'key': f'stalled-frontier:{window}', 'kind': 'stalled-frontier', 'host': host,
                                'segment': recent[0].frontier})
        previous = None
        for end in range(WINDOW_SIZE, len(gates) + 1, WINDOW_SIZE):
            first, last = gates[end - WINDOW_SIZE], gates[end - 1]
            p = headline_improvement(first, last)
            key = f'{identity}:{first.revision}:{last.revision}'
            grade = {'key': key, 'host': host, 'at': last.at.isoformat(), 'start': first.revision,
                     'end': last.revision, 'before': first.headline, 'after': last.headline,
                     'improvement_p': p, 'improved': None if p is None else p < SIGNIFICANCE}
            grades.append(grade)
            if previous is not None and previous['improved'] is False and grade['improved'] is False:
                signals.append({'key': f'flat-windows:{key}', 'kind': 'flat-windows', 'host': host,
                                'windows': [previous['key'], key]})
            previous = grade

    for suspect in suspects:
        signals.append({'key': f'{ARCHITECTURE_LABEL}:{suspect}', 'kind': ARCHITECTURE_LABEL, 'category': suspect})
    first_gate = min((gate.at for gates in cohorts.values() for gate in gates), default=None)
    anchor = utc(last_review['finished_at']) if last_review else started or first_gate
    if anchor is not None and as_of - anchor >= REVIEW_PERIOD:
        due = (anchor + REVIEW_PERIOD).isoformat()
        signals.append({'key': f'weekly:{due}', 'kind': 'weekly-cadence', 'due_at': due})
    seen = set(last_review.get('covered_triggers', []))
    return [signal for signal in signals if signal['key'] not in seen], grades


def read_optional(path):
    return read_json(path) if path.is_file() else {}


def architecture_suspects(db, as_of, historical):
    if not historical:
        return [key for key, in db.execute('SELECT key FROM category WHERE status = ? ORDER BY key',
                                           (ARCHITECTURE_LABEL,))]
    attempts = defaultdict(list)
    for key, *row in db.execute('''SELECT category, revision, host, tick_rate, suite, bridge,
            rate_before, rate_after, effective FROM fix_attempt WHERE julianday(at) <= julianday(?)
            ORDER BY id''', (as_of.isoformat(),)):
        attempts[key].append(row)
    return sorted(key for key, rows in attempts.items() if repeated_patching(rows)[1])


def check(qa_home, db, *, as_of, started=None, dry_run=False, historical=False, autonomous=False):
    knowledge = qa_home / 'knowledge'
    pending_path = knowledge / REQUEST
    pending = read_optional(pending_path)
    last_review = read_optional(knowledge / LAST_REVIEW)
    if last_review and utc(last_review['finished_at']) > as_of:
        last_review = {}
    if pending and pending['id'] == last_review.get('id'):
        if not dry_run:
            pending_path.unlink()
        pending = {}
    elif pending and utc(pending['requested_at']) > as_of:
        pending = {}
    names = tuple(item['id'] for item in read_json(SEGMENTS))
    cohorts = measured_gates(qa_home / 'bench' / 'gates', names, as_of)
    suspects = architecture_suspects(db, as_of, historical)
    signals, grades = review_signals(cohorts, suspects, last_review, started, as_of)
    improvement = None
    if autonomous and not historical:
        if not dry_run:
            thermostat.reconcile_gates(qa_home, db, record_gate_generation)
            collect_recent(db, qa_home, as_of.timestamp() - 7200)
        improvement = thermostat.cycle(db, as_of, dry_run=dry_run)
        covered = set(last_review.get('covered_triggers', ()))
        current_bets = [row['issue'] for row in bet_queue.inventory(db) if row['state'] in bet_queue.PENDING]
        inputs = {**improvement, 'in_flight': len(current_bets), 'active_issues': current_bets}
        signals.extend(signal for signal in thermostat.review_triggers(inputs) if signal['key'] not in covered)
    if not dry_run:
        for grade in grades:
            message = f'Convergence window {grade["key"]}'
            db.execute('INSERT INTO decision (at, decision, why) SELECT ?, ?, ?'
                       ' WHERE NOT EXISTS (SELECT 1 FROM decision WHERE decision = ?)',
                       (grade['at'], message, json.dumps(grade), message))
        if signals and not pending:
            pending = {'version': 1, 'id': str(uuid4()), 'requested_at': as_of.isoformat(), 'triggers': signals}
            write_json(pending_path, pending)
    return {'as_of': as_of.isoformat(), 'gated_revisions': sum(map(len, cohorts.values())),
            'pending': pending or None, 'triggers': signals, 'windows': grades, 'improvement': improvement}


def finish_review(qa_home, request_id, evidence, at):
    """Acknowledge a completed review without clearing a newer request on retry."""
    knowledge = qa_home / 'knowledge'
    with writer(qa_home / KNOWLEDGE_DATABASE):
        pending_path = knowledge / REQUEST
        last_path = knowledge / LAST_REVIEW
        last = read_optional(last_path)
        pending = read_optional(pending_path)
        if request_id == last.get('id'):
            if request_id == pending.get('id'):
                pending_path.unlink()
            return last
        if request_id != pending.get('id') or not evidence.strip() or at < utc(pending['requested_at']):
            raise ValueError('Completion requires the pending request ID, its review evidence, and a valid date')
        covered = set(last.get('covered_triggers', ()))
        covered.update(signal['key'] for signal in pending['triggers'])
        last = {'id': request_id, 'finished_at': at.isoformat(), 'evidence': evidence,
                'covered_triggers': sorted(covered)}
        write_json(last_path, last)
        pending_path.unlink()
        return last


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    parser.add_argument('--started-at', type=utc, help='Start of the initial seven-day review cadence')
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--at', type=utc, help='Replay gate history through this date (with --dry-run)')
    args = parser.parse_args()
    if args.at and not args.dry_run:
        parser.error('--at requires --dry-run')
    database = args.qa_home / KNOWLEDGE_DATABASE
    as_of = args.at or datetime.now(timezone.utc)
    connection = (closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True))
                  if args.dry_run else writer(database))
    with connection as db:
        print(json.dumps(check(args.qa_home, db, as_of=as_of, started=args.started_at,
                               dry_run=args.dry_run, historical=args.at is not None), indent=2))


if __name__ == '__main__':
    main()
