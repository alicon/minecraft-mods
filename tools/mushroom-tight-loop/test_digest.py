from datetime import datetime
import unittest

import digest


class DigestTest(unittest.TestCase):
    def test_compose_counts_noelle_share_bugs_and_plateaus(self):
        rows = [dict(event='trial', rung='creative-cave', status='failed', trial='/q/bench/creative/x', at='2026-12-10T01:00:00'),
                dict(event='trial', rung='craft-bed', status='finished', trial='/q/bench/runs/x', at='2026-12-10T01:00:00'),
                dict(event='trial', rung='craft-bed', status='failed', trial='/q/bench/runs/y', at='2026-12-10T02:00:00')]
        text = digest.compose(rows, [{'number': 913, 'title': 'x'}], [{'number': 886, 'title': 'Mushroom M0-death · was slain by Ender Dragon'}],
                              [], ['defeat-ender-dragon'], datetime(2026, 12, 10, 8))
        self.assertIn('**3 trials**, 2 failed', text)
        self.assertIn('Noelle scenarios **33%**', text)
        self.assertIn('#886 M0-death · was slain by Ender Dragon', text)
        self.assertIn('defeat-ender-dragon', text)
        self.assertIn('craft-bed 1/2', text)

    def test_due_once_a_day_after_the_hour(self):
        self.assertFalse(digest.due(None, datetime(2026, 12, 10, 7)))
        self.assertTrue(digest.due(None, datetime(2026, 12, 10, 8)))
        self.assertFalse(digest.due('2026-12-10', datetime(2026, 12, 10, 20)))


if __name__ == '__main__':
    unittest.main()
