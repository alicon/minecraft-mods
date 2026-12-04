from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from fixtures import read_json, write_json
from kb import KNOWLEDGE_DATABASE, writer
from plateau import (ARCHITECTURE_LABEL, LAST_REVIEW, REQUEST, SEGMENTS, Measurement, check, finish_review,
                     headline_improvement, measured_gates, review_signals, utc)


START = utc('2026-11-24T00:00:00Z')
NAMES = tuple(item['id'] for item in read_json(SEGMENTS))
COHORT = ('mac', 'suite', 'bridge', 20, 'roster', None)


def measurement(i, passes=4, last_passes=None):
    counts = [(passes, 10)] * len(NAMES)
    if last_passes is not None:
        counts[-1] = (last_passes, 10)
    rates = tuple((name, a / b) for name, (a, b) in zip(NAMES, counts))
    return Measurement(f'{i:040x}', START + timedelta(minutes=i), rates, tuple(counts))


def kinds(signals):
    return {signal['kind'] for signal in signals}


class PlateauTests(unittest.TestCase):
    def test_exact_headline_probability_with_unequal_eligible_totals(self):
        first = Measurement('a', START, (('S0', 0.0), ('S1', 1.0)), ((0, 9), (10, 10)))
        last = Measurement('b', START, (('S0', 0.4), ('S1', 1.0)), ((4, 10), (10, 10)))
        self.assertAlmostEqual(headline_improvement(first, last), 210 / 3876)
        self.assertEqual(headline_improvement(last, first), 1)

    def test_flat_headline_and_frontier_require_five_compatible_revisions(self):
        gates = [measurement(i) for i in range(5)]
        self.assertEqual(review_signals({COHORT: gates[:4]}, (), {}, START, START)[0], [])
        self.assertEqual(kinds(review_signals({COHORT: gates}, (), {}, START, START)[0]),
                         {'flat-headline', 'stalled-frontier'})
        changed = gates[:4] + [measurement(4, 10)]
        self.assertEqual(review_signals({COHORT: changed}, (), {}, START, START)[0], [])
        wrong_roster = (*COHORT[:4], 'changed', None)
        self.assertEqual(review_signals({COHORT: gates[:4], wrong_roster: gates[4:]}, (), {}, START, START)[0], [])

    def test_flat_headline_and_frontier_can_trigger_independently(self):
        gates = [measurement(i, 10, 0) for i in range(4)]
        different_frontier = gates + [measurement(4, 4, 0)]
        self.assertEqual(kinds(review_signals({COHORT: different_frontier}, (), {}, START, START)[0]),
                         {'flat-headline'})
        same_frontier = [measurement(i, 0, 10) for i in range(4)] + [measurement(4, 4, 10)]
        self.assertEqual(kinds(review_signals({COHORT: same_frontier}, (), {}, START, START)[0]),
                         {'stalled-frontier'})

    def test_two_completed_flat_windows_trigger_with_frozen_membership(self):
        gates = [measurement(i) for i in range(21)]
        signals, grades = review_signals({COHORT: gates}, (), {}, START, START)
        self.assertEqual([item['end'] for item in grades], [gates[9].revision, gates[19].revision])
        self.assertIn('flat-windows', kinds(signals))
        self.assertFalse(any(item['improved'] for item in grades))
        changed = gates[:19] + [measurement(19, 10)]
        self.assertNotIn('flat-windows', kinds(review_signals({COHORT: changed}, (), {}, START, START)[0]))

    def test_weekly_cadence_waits_for_exactly_seven_days(self):
        due = START + timedelta(days=7)
        self.assertEqual(review_signals({}, (), {}, START, due - timedelta(seconds=1))[0], [])
        signals, _ = review_signals({}, (), {}, START, due)
        self.assertEqual(kinds(signals), {'weekly-cadence'})
        self.assertEqual(signals[0]['due_at'], due.isoformat())

    def test_architecture_signal_has_a_category_key(self):
        signals, _ = review_signals({}, ('nav',), {}, START, START)
        self.assertEqual(kinds(signals), {ARCHITECTURE_LABEL})
        self.assertEqual(signals[0]['category'], 'nav')


class PlateauStorageTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.qa = Path(self.temp.name)
        self.database = self.qa / KNOWLEDGE_DATABASE

    def gate(self, i, **changes):
        gate = measurement(i)
        rows = {name: {'candidate_rate': rate, 'candidate_counts': {'passes': a, 'trials': b}}
                for (name, rate), (a, b) in zip(gate.rates, gate.counts)}
        body = {'version': 1, 'candidate': gate.revision, 'at': gate.at.isoformat(), 'host': 'mac',
                'verdict': 'PASS', 'segments': rows, 'suite_sha256': 'suite', 'bridge_sha256': 'bridge',
                'tick_rate': 20, 'roster_sha256': 'roster', **changes}
        write_json(self.qa / 'bench/gates' / f'{gate.revision}.json',
                   {'version': 2, 'candidate': gate.revision, 'hosts': {'mac': body}})

    def test_load_only_complete_passing_gates_and_keep_legacy_in_its_own_cohort(self):
        self.gate(0)
        self.gate(1, segments={})
        self.gate(2, verdict='REJECT')
        self.gate(3, roster_sha256=None)
        self.gate(4, override={'reason': 'Emergency'})
        cohorts = measured_gates(self.qa / 'bench/gates', NAMES, START + timedelta(days=3))
        self.assertEqual(cohorts[COHORT], [measurement(0)])
        self.assertEqual(cohorts[(*COHORT[:4], None, None)], [measurement(3)])

    def test_request_and_window_decisions_are_idempotent_across_ticks_and_completion(self):
        for i in range(20):
            self.gate(i)
        at = START + timedelta(hours=2)
        pending = self.qa / 'knowledge' / REQUEST
        with writer(self.database) as db:
            db.execute('INSERT INTO category (key, status) VALUES (?, ?)', ('nav', ARCHITECTURE_LABEL))
            self.assertIsNone(check(self.qa, db, as_of=at, dry_run=True)['pending'])
            self.assertFalse(pending.exists())
            first = check(self.qa, db, as_of=at)['pending']
        with writer(self.database) as db:
            second = check(self.qa, db, as_of=at + timedelta(hours=1))['pending']
            self.assertEqual(first, second)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM decision').fetchone()[0], 2)
        completed = finish_review(self.qa, first['id'], 'memo-and-bet', at)
        self.assertFalse(pending.exists())
        self.assertEqual(completed, read_json(self.qa / 'knowledge' / LAST_REVIEW))
        with writer(self.database) as db:
            self.assertIsNone(check(self.qa, db, as_of=at)['pending'])
            newer = check(self.qa, db, as_of=at + timedelta(days=7))['pending']
        self.assertEqual(finish_review(self.qa, first['id'], 'memo-and-bet', at), completed)
        self.assertEqual(read_json(pending), newer)
        self.assertEqual(kinds(newer['triggers']), {'weekly-cadence'})


if __name__ == '__main__':
    unittest.main()
