import unittest

from information_value import INPUTS, fingerprint, information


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
