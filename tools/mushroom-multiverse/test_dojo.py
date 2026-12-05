import json
import tempfile
import unittest
from pathlib import Path

import dojo


class DojoSummaryTest(unittest.TestCase):
    def test_summary_crowns_only_well_sampled_best_and_lists_recent_tries(self):
        with tempfile.TemporaryDirectory() as home:
            folder = Path(home) / 'dojo' / 'walk'
            (folder / 'reports' / 'r1').mkdir(parents=True)
            rows = [{'at': f't{i}', 'try': i, 'score': 50 + i, 'reached': True, 'biome': f'minecraft:b{i % 3}'}
                    for i in range(20)]
            (folder / 'results.jsonl').write_text(''.join(json.dumps(row) + '\n' for row in rows[:15]))
            (folder / 'reports' / 'r1' / 'dojo-results.jsonl').write_text(
                ''.join(json.dumps(row) + '\n' for row in rows[10:]))
            state = {'level': 2, 'round': 7, 'best': {'score': 91.2, 'samples': 4, 'params': {'a': 1}},
                     'chains': [{'name': 'fast-cool', 'temperature': 0.42, 'rounds': 3, 'accepted': 2, 'improvements': 1}],
                     'history': [{'round': 6, 'chain': 'fast-cool', 'delta': 3.5, 'accepted': True, 'temperatureAfter': 0.42}]}
            (folder / 'state.json').write_text(json.dumps(state))
            drill = dojo.summary(home)['drills'][0]
            self.assertEqual(drill['tries'], 20)
            self.assertEqual(drill['recent'][0]['try'], 19)
            self.assertEqual(drill['biomes'], 3)
            self.assertIsNone(drill['best_score'])
            self.assertEqual(drill['belt'], 'white')
            state['best']['samples'] = 12
            (folder / 'state.json').write_text(json.dumps(state))
            drill = dojo.summary(home)['drills'][0]
            self.assertEqual((drill['best_score'], drill['belt'], drill['level']), (91.2, 'brown', 2))
            self.assertEqual(drill['chains'][0]['temperature'], 0.42)

    def test_missing_dojo_is_empty(self):
        with tempfile.TemporaryDirectory() as home:
            self.assertEqual(dojo.summary(home)['drills'], [])


if __name__ == '__main__':
    unittest.main()
