from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from information_value import fingerprint, reserve, samples
from java_information import choose_trial
from java_priority import Evidence, JavaEvidence, MAINTENANCE_SHARE, WEIGHT_FLOOR, WEEK, changed_lines, gate_scope, priority
from standing import Trial


BASE = 'a' * 40
HEAD = 'b' * 40
HOUR = 3600
CHANGED_LINES = 100


def inputs(scenario, fixture='fixture', *, build='build'):
    return {'mod_build': build, 'harness': 'harness', 'minecraft': '1.21.11', 'scenario': scenario,
            'fixture': fixture, 'platform': 'mac', 'lane': 'Mac · Java'}


class JavaPriorityTests(unittest.TestCase):
    def test_relevant_code_revives_consistent_tests_and_ignores_unrelated_paths(self):
        stone, dragon = 'S1-stone', 'S8-dragon'
        rows = [Evidence('pass', index, BASE, inputs(stone, str(index))) for index in range(20)]
        changed_lines.cache_clear()
        self.addCleanup(changed_lines.cache_clear)
        with patch('java_priority.runtime_diff', return_value=(
                ('tools/playtest-harness/src/expedition-dragon-fight.mjs', 200),
                ('mods/mushroom-the-yorkie/clientGametest/ExpeditionWorldVariety.java', 16))):
            quiet = priority(rows, HEAD, stone, 10 * HOUR)
            awake = priority(rows, HEAD, dragon, 10 * HOUR)
        self.assertTrue(quiet.faded)
        self.assertLess(quiet.weight, 0.25 / 5)  # an always-pass stage gets a small share of a coin-flip stage
        self.assertEqual(awake.churn, 200)
        self.assertLess(awake.pass_rate, quiet.pass_rate)
        self.assertGreater(awake.weight, quiet.weight)
        self.assertFalse(awake.faded)

    def test_scope_keeps_claims_and_postpones_unchanged_passes_and_failures(self):
        names = ('easy', 'hard', 'uncertain', 'other')
        history = {name: [Evidence(outcome, index, BASE, inputs(name, str(index)))
                          for index, outcome in enumerate(outcomes)]
                   for name, outcomes in zip(names, (
                       ['pass'] * 20, ['fail'] * 20, ['pass', 'fail'] * 10, []))}
        weights = {name: priority(rows, BASE, name, HOUR, minimum=10, diversity=5)
                   for name, rows in history.items()}
        self.assertEqual(gate_scope(weights, set()), ['uncertain', 'other'])
        self.assertEqual(gate_scope(weights, {'hard'}), ['hard', 'uncertain', 'other'])
        late = {name: priority(rows, BASE, name, WEEK + HOUR, minimum=10, diversity=5)
                for name, rows in history.items()}
        self.assertIn('easy', gate_scope(late, set()))
        self.assertNotIn('hard', gate_scope(late, set()))

    def test_standing_skips_old_passes_across_pins_until_change_or_spot_check(self):
        case = ('seed-1', 1, None)
        easy = Trial('frozen', HEAD, 20, 'S1-stone', case)
        new = Trial('variety', HEAD, 20, 'S2-iron', case)
        old, current = inputs(easy.name), inputs(easy.name, build='next')
        a, b = (easy, 0, current), (new, 1, inputs(new.name))
        with TemporaryDirectory() as directory, samples(Path(directory), write=True) as db:
            for index in range(8):
                run = str(index)
                self.assertTrue(reserve(db, run, old, 'gate', index, purpose='fixture history', budget=8,
                                        world='{"revision":"' + BASE + '","tick_rate":20}'))
                db.execute('UPDATE qa_sample SET outcome=? WHERE run_id=?', ('pass', run))
            with patch('java_priority.changed_lines', return_value=0):
                early = JavaEvidence(db, 'mac', HOUR)
                self.assertIsNone(choose_trial(db, [a], set(), 'mac', HOUR, evidence=early))
                self.assertEqual(choose_trial(db, [a, b], set(), 'mac', HOUR, evidence=early)[0], new)
                late = JavaEvidence(db, 'mac', WEEK + HOUR)
                self.assertEqual(choose_trial(db, [a], set(), 'mac', WEEK + HOUR, evidence=late)[3], 'heartbeat')
                self.assertTrue(reserve(db, 'spot', current, 'heartbeat', WEEK + HOUR,
                                        priority=late.fixture(HEAD, current)))
            with patch('java_priority.changed_lines', return_value=CHANGED_LINES):
                fresh = JavaEvidence(db, 'mac', WEEK + HOUR + 1)
                self.assertEqual(choose_trial(db, [b, a], set(), 'mac', WEEK + HOUR + 1,
                                              evidence=fresh)[0], easy)
                self.assertIsNone(choose_trial(db, [a], {fingerprint(current)}, 'mac', WEEK + HOUR + 1,
                                               evidence=fresh))
            with patch('java_priority.changed_lines', side_effect=lambda before, after, _: 0 if before == after else 100):
                equivalent = JavaEvidence(db, 'mac', HOUR, runtimes={HEAD: BASE})
                self.assertTrue(equivalent.fixture(HEAD, current).faded)
