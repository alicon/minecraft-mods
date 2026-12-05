from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from information_value import HEARTBEAT_SECONDS, INPUTS, fingerprint, finish, information, reserve, samples
from kb import KNOWLEDGE_DATABASE, writer


class InformationValueTests(unittest.TestCase):
    def test_fingerprint_is_stable_and_every_input_can_wake_a_run(self):
        inputs = dict.fromkeys(INPUTS, 'old')
        initial = fingerprint(inputs)
        self.assertEqual(fingerprint(dict(reversed(list(inputs.items())))), initial)
        for field in INPUTS:
            self.assertNotEqual(fingerprint({**inputs, field: 'changed'}), initial)

    def test_streak_excludes_rig_interruptions_and_breaks_when_outcome_changes(self):
        failed = information(['fail'] * 4 + ['rig-blocked', 'fail'])
        self.assertTrue(failed['known_failure'])
        self.assertTrue(failed['settled'])
        self.assertEqual((failed['n'], failed['entropy']), (5, 0))
        self.assertFalse(information(['fail'] * 4 + ['pass', 'fail'])['settled'])

    def test_mixed_outcomes_need_a_narrow_interval(self):
        small = information(['pass', 'fail'] * 5)
        mature = information(['pass', 'fail'] * 50)
        self.assertEqual((small['p'], small['entropy']), (0.5, 1.0))
        self.assertFalse(small['settled'])
        self.assertTrue(mature['settled'])
        self.assertFalse(mature['known_failure'])

    def test_settled_budget_and_known_failures_share_one_ledger(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            with writer(home / KNOWLEDGE_DATABASE):
                pass
            passes = dict.fromkeys(INPUTS, 'passing') | {'lane': 'Switch'}
            failures = {**passes, 'scenario': 'failing'}
            with samples(home, write=True) as db:
                for index in range(5):
                    for inputs, outcome in ((passes, 'pass'), (failures, 'fail')):
                        run = f'{outcome}-{index}'
                        self.assertTrue(reserve(db, run, inputs, 'routine', index))
                        finish(db, run, outcome, '2026-12-05T00:00:00Z', '/receipt', reason='Dog stuck', kind='mushroom')
                self.assertFalse(reserve(db, 'more', failures, 'routine', 10))
                self.assertFalse(reserve(db, 'dead-heartbeat', failures, 'heartbeat', 10))
                self.assertTrue(reserve(db, 'heartbeat', passes, 'heartbeat', 10))
                self.assertFalse(reserve(db, 'too-early', passes, 'heartbeat', 11))
                self.assertTrue(reserve(db, 'next-heartbeat', passes, 'heartbeat', 10 + HEARTBEAT_SECONDS))
                self.assertTrue(reserve(db, 'changed', {**failures, 'mod_build': 'new'}, 'routine', 11))
                self.assertTrue(reserve(db, 'soak-1', passes, 'soak', 12, purpose='surface stability', budget=1))
                self.assertFalse(reserve(db, 'soak-2', passes, 'soak', 13, purpose='surface stability', budget=1))
                self.assertFalse(reserve(db, 'soak-mac', {**passes, 'lane': 'Mac'}, 'soak', 14,
                                         purpose='surface stability', budget=1))
                self.assertEqual(db.execute("SELECT count(*) FROM category WHERE key LIKE '%Dog stuck'").fetchone()[0], 1)
