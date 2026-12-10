import json
from pathlib import Path
import tempfile
import unittest

import noelle_lane

REV = 'b' * 40


class NoelleLaneTests(unittest.TestCase):
    def test_plan_runs_creative_on_mac_and_linux_on_one_revision(self):
        plan = noelle_lane.plan_for(REV)
        self.assertEqual(plan['creative_hosts'], ['mac', 'linux'])
        self.assertEqual(plan['mac_creative']['revision'], REV)
        self.assertEqual({group['revision'] for host in ('mac', 'linux') for group in plan[host]}, {REV})

    def test_prepare_writes_plan_once_per_pin_and_points_the_scout_at_it(self):
        with tempfile.TemporaryDirectory() as location:
            qa = Path(location)
            (qa / 'meta-supervisor').mkdir()
            (qa / 'meta-supervisor/config.json').write_text(json.dumps({'rotate_creative_scenarios': True}))
            folder = noelle_lane.prepare(REV, lane=qa / 'lane', qa=qa, checkout=Path('/src'))
            self.assertEqual(folder.name, 'state-' + REV[:12])
            config = json.loads((qa / 'meta-supervisor/config.json').read_text())
            self.assertEqual(config['information_value_standing'],
                             {'plan': str(folder / 'plan.json'), 'checkout': '/src'})
            self.assertTrue(config['rotate_creative_scenarios'])
            (folder / 'plan.json').write_text('{"kept": true}')
            noelle_lane.prepare(REV, lane=qa / 'lane', qa=qa, checkout=Path('/src'))
            self.assertEqual(json.loads((folder / 'plan.json').read_text()), {'kept': True})

    def test_switches_pins_only_after_the_minimum_stay(self):
        self.assertFalse(noelle_lane.should_switch('a', 'b', started=0, now=600))
        self.assertTrue(noelle_lane.should_switch('a', 'b', started=0, now=2 * 3600))
        self.assertFalse(noelle_lane.should_switch('a', 'a', started=0, now=10 ** 6))


if __name__ == '__main__':
    unittest.main()
