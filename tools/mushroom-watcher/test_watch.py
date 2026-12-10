import unittest

import watch


class WaitNarrationTest(unittest.TestCase):
    def test_calm_deliberate_wait_discards_stuck_advice_from_an_earlier_frame(self):
        verdict = {
            'noticed': [{'kind': 'standing_in_the_dark', 'stuck': True}],
            'line': "We're stuck in the dark. Light something up.",
            'suggestion': 'Dig out for light',
            'take_wheel': True,
            'intent': 'Open the roof',
        }

        self.assertEqual(watch.respect_calm_wait(verdict, False), verdict)
        protected = watch.respect_calm_wait(verdict, True)
        self.assertEqual(protected['noticed'], [])
        self.assertIn('waiting', protected['line'])
        self.assertEqual(protected['suggestion'], '')
        self.assertIs(protected['take_wheel'], False)
        self.assertEqual(protected['intent'], '')
