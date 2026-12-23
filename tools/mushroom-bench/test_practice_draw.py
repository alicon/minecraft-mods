from pathlib import Path
import json
import tempfile
import unittest
from collections import Counter
from dojo_jobs import practice_profiles, profiles_for


class PracticeDrawTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.qa = Path(temp.name).resolve()
        self.file = self.qa / 'dojo/walk/results.jsonl'
        self.file.parent.mkdir(parents=True)
        self.rows = [dict(drill='walk', mode='fixed', arm='fixed', origin='assisted', committed_profile=True,
                          level=1, source_revision='a'*40, platform='linux', session_seed=seed, arena=i,
                          biome='minecraft:' + biome, reached=passed, score=100 if passed else 0,
                          fingerprint=f'{seed*10+i:016x}', at=f'2026-12-01T00:00:0{i}Z')
                     for seed, biome, passed in [(11,'desert',False), (22,'badlands',True), (33,'plains',True)]
                     for i in range(1,5)]
        self.write(self.rows)

    def write(self, rows):
        self.file.write_text(''.join(json.dumps(row)+'\n' for row in rows))

    def draw(self, seed, count=1):
        return practice_profiles(self.qa, [('walk', 1)] * count, seed, 'linux', 'b'*40)['dojo-walk-L1']

    def test_skew_replay_floor_and_fresh_transfer(self):
        draws = [self.draw(seed) for seed in range(1000, 3000)]
        counts = Counter(p['seeds'][0] for p in draws)
        self.assertGreater(counts[11], counts[22] * 2)
        self.assertGreater(counts[22], counts[33])
        self.assertGreater(counts[33], 0)
        self.assertGreater(sum(n for seed, n in counts.items() if seed >= 1000), 800)
        multi = self.draw(1100, 6)
        self.assertEqual(len(set(multi['seeds'])), 6)
        self.assertGreaterEqual(sum(seed >= 1100 for seed in multi['seeds']), 3)
        self.assertEqual(multi['practice_draws'][0]['axis'], 'failure-weighted-world')
        self.write(self.rows * 4 + [dict(self.rows[0], session_seed=999, arm='challenger')])
        self.assertEqual(multi, self.draw(1100, 6))

    def test_ignore_wrong_level_sealed_and_already_scored_seeds(self):
        self.write([dict(r, source_revision='b'*40) for r in self.rows] +
                   [dict(r, session_seed=55, level=2) for r in self.rows] +
                   [dict(r, session_seed=66, report='/bench/held-out/secret') for r in self.rows])
        self.assertEqual(self.draw(500, 3)['seeds'], [500,501,502])
        self.assertEqual(profiles_for([('walk', 1)], 11),
                         {'dojo-walk-L1': {'drill':'walk', 'level':1, 'seeds':[11]}})

    def test_receipt_preserves_the_exact_draw_for_failed_runs(self):
        from dojo_jobs import import_sessions
        profile = self.draw(500, 2)
        selected = profile['seeds'][1]
        run = {'outcome': 'fail-harness', 'report': 'missing', 'seed': selected}
        receipt, = import_sessions(self.qa, self.qa, {'count': 4, 'preview': True}, {'walk': profile},
                                   {'segments': {'walk': {'runs': [run]}}})
        self.assertEqual(receipt['practice_draw'], profile['practice_draws'][1])
        self.assertEqual(receipt['practice_draw']['selected'], selected)
        self.assertIn('error', receipt)
