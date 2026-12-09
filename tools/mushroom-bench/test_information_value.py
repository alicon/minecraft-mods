from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

from information_value import HEARTBEAT_SECONDS, INPUTS, fingerprint, finish, history, information, reserve, samples
from java_information import choose_trial
from kb import KNOWLEDGE_DATABASE, writer


class InformationValueTests(unittest.TestCase):
    def test_heartbeat_only_control_never_uses_a_routine_slot(self):
        with TemporaryDirectory() as directory, samples(Path(directory), write=True) as db:
            control = dict.fromkeys(INPUTS, 'old') | {'lane': 'Linux · Java'}
            new = {**control, 'fixture': 'island'}
            heartbeat = SimpleNamespace(heartbeat_only=True)
            routine = SimpleNamespace(heartbeat_only=False)
            eligible = [(heartbeat, 0, control), (routine, 1, new)]
            self.assertEqual(choose_trial(db, eligible, set(), 'linux', 10)[3], 'routine')
            self.assertIsNone(choose_trial(db, eligible[:1], set(), 'linux', 10))
            for index in range(5):
                self.assertTrue(reserve(db, str(index), control, 'routine', index))
                finish(db, str(index), 'pass', '2026-12-05T00:00:00Z', '/result')
            self.assertEqual(choose_trial(db, eligible, set(), 'linux', 10)[3], 'routine')
            self.assertEqual(choose_trial(db, eligible[:1], set(), 'linux', 10)[3], 'heartbeat')

    def test_java_dispatch_skips_repeated_setup_failures_without_scoring_them(self):
        with TemporaryDirectory() as directory, samples(Path(directory), write=True) as db:
            stamp = '2026-12-05T00:00:00Z'
            for host, label in (('mac', 'Mac'), ('linux', 'Linux'), ('windows', 'Windows')):
                inputs = dict.fromkeys(INPUTS, 'same') | {'lane': f'{label} · Java', 'platform': host}
                changed = {**inputs, 'fixture': 'rebuilt'}
                candidates = [('bad fixture', 0, inputs), ('rebuilt fixture', 1, changed)]
                self.assertTrue(reserve(db, f'{host}-1', inputs, 'routine', 1))
                finish(db, f'{host}-1', None, stamp, '/first')
                self.assertEqual(choose_trial(db, candidates, set(), host, 2, new_inputs_only=True)[0],
                                 'bad fixture')
                self.assertTrue(reserve(db, f'{host}-2', inputs, 'routine', 2))
                finish(db, f'{host}-2', None, stamp, '/second')
                self.assertEqual(history(db, fingerprint(inputs))['n'], 0)
                self.assertEqual(choose_trial(db, candidates, set(), host, 3, new_inputs_only=True)[0],
                                 'rebuilt fixture')
                self.assertTrue(reserve(db, f'{host}-gate', inputs, 'gate', 3, purpose='fixture recovery', budget=1))
                finish(db, f'{host}-gate', 'pass', stamp, '/gate')
                self.assertEqual(choose_trial(db, candidates, set(), host, 4)[0], 'bad fixture')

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
                self.assertEqual(db.execute("SELECT count(*) FROM category WHERE key LIKE '%Dog stuck'").fetchone()[0], 1)
