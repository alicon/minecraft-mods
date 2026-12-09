import json
import random
import tempfile
import unittest
from pathlib import Path

import brain_search


def receipt(folder, n, knobs, outcome):
    (folder / f'{n}.dispatched.json').write_text(json.dumps({'knobs': knobs}))
    if outcome:
        (folder / f'{n}.complete.json').write_text(json.dumps({'outcome': outcome}))


class BrainSearchTest(unittest.TestCase):
    def test_tallies_count_only_finished_trials_per_value(self):
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            receipt(folder, 1, {'coach': True}, 'pass')
            receipt(folder, 2, {'coach': True}, 'fail')
            receipt(folder, 3, {'coach': False}, 'pass')
            receipt(folder, 4, {'coach': False}, None)  # still running
            (folder / '5.dispatched.json').write_text('{"policy": "rules"}')  # from before the search
            counts = brain_search.tallies(folder)
            self.assertEqual(counts['coach']['true'], [1, 1])
            self.assertEqual(counts['coach']['false'], [1, 0])

    def test_sampling_leans_to_winners_but_keeps_exploring(self):
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            for n in range(20):
                receipt(folder, n, {'jevQuota': 2}, 'pass')
                receipt(folder, 100 + n, {'jevQuota': 0.5}, 'fail')
            rng = random.Random(7)
            picks = [brain_search.sample(folder, {'jevQuota': [0.5, 2, 4]}, rng)['jevQuota'] for _ in range(300)]
            self.assertGreater(picks.count(2), picks.count(0.5) * 5)
            self.assertGreater(picks.count(4), 3)  # an untried value still gets its chance (about 1 in 22 here)

    def test_space_file_overrides_and_bad_one_falls_back(self):
        with tempfile.TemporaryDirectory() as name:
            home = Path(name)
            self.assertEqual(brain_search.space(home), brain_search.SPACE)
            (home / 'brain-space.json').write_text('{"coach": [true]}')
            self.assertEqual(brain_search.space(home), {'coach': [True]})
            (home / 'brain-space.json').write_text('{"coach": []}')
            self.assertEqual(brain_search.space(home), brain_search.SPACE)

    def test_every_knob_is_one_the_harness_knows(self):
        module = Path(__file__).resolve().parents[1] / 'playtest-harness' / 'src' / 'brain-knobs.mjs'
        text = module.read_text()
        for name in brain_search.SPACE:
            self.assertIn(f'  {name}: ', text)


if __name__ == '__main__':
    unittest.main()
