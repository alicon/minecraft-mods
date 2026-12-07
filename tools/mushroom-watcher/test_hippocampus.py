import gzip
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from datetime import datetime, timedelta, timezone

import hippocampus
import wheel

START = datetime(2026, 12, 5, 22, 0, tzinfo=timezone.utc)


def at(seconds):
    return (START + timedelta(seconds=seconds)).isoformat()


class EfferenceTest(unittest.TestCase):
    def test_pushing_without_moving_is_felt(self):
        self.assertIn('in the way', wheel.efference({'forward': True, 'ticks': 10}, (0, 64, 0), (0.1, 64, 0)))

    def test_moving_as_expected_is_not(self):
        self.assertIsNone(wheel.efference({'forward': True, 'ticks': 10}, (0, 64, 0), (2, 64, 0)))

    def test_jumping_into_a_ceiling_is_felt(self):
        self.assertIn('above', wheel.efference({'jump': True, 'ticks': 10}, (0, 50, 0), (0, 50.05, 0)))


class HippocampusTest(unittest.TestCase):
    def rows(self):
        cells = [{'x': x, 'y': 52, 'z': z, 'b': 'minecraft:stone'} for x in range(-1, 2) for z in range(-1, 2)]
        return [
            {'at': at(0), 'action': 'observe', 'observation': {'position': {'x': 0, 'y': 60, 'z': 0},
                                                              'dimension': 'minecraft:overworld', 'inWater': False,
                                                              'air': 300, 'health': 20, 'food': 20}},
            {'at': at(20), 'action': 'get_blocks', 'observation': {'origin': [-1, 50, -1], 'size': [3, 3, 3],
                                                                   'cells': cells}},
            {'at': at(25), 'action': 'move', 'felt': 'swam but did not rise: something is overhead'},
            {'at': at(30), 'action': 'observe', 'observation': {'position': {'x': 0.5, 'y': 50, 'z': 0.5},
                                                               'dimension': 'minecraft:overworld', 'inWater': True,
                                                               'air': 80, 'health': 20, 'food': 20}},
        ]

    def test_remembers_the_trail_the_bump_and_the_ceiling(self):
        memory = hippocampus.Hippocampus()
        rows = self.rows()
        memory.remember(rows[:1], None, START.timestamp())  # fed every loop, like the watcher does
        now = (START + timedelta(seconds=30)).timestamp()
        memory.remember(rows, None, now)
        recalled = memory.recall(now)
        self.assertIn('dry', recalled)
        self.assertIn('in water, air 80', recalled)
        self.assertIn('felt: swam but did not rise', recalled)
        overhead = recalled.split('overhead (y=52):')[1].splitlines()[1:10]
        self.assertEqual(overhead[4][2 + 4], '#')  # solid right above him

    def test_remembers_a_survey_saved_outside_the_action_trace(self):
        rows = self.rows()
        raw = rows[1]['observation']
        first = gzip.compress(b'{}')
        payload = gzip.compress(json.dumps({'sha256': 'terrain', 'observation': raw}).encode())
        rows[1]['observation'] = {'survey': {'sha256': 'terrain', 'offset': len(first), 'length': len(payload)}}
        with TemporaryDirectory() as directory:
            report = Path(directory)
            (report / 'surveys.jsonl.gz').write_bytes(first + payload)
            memory = hippocampus.Hippocampus(report)
            now = (START + timedelta(seconds=30)).timestamp()
            memory.remember(rows, None, now)
            self.assertEqual(memory.blocks[(0, 52, 0)][1], 'stone')

    def test_filmstrip_looks_back(self):
        memory = hippocampus.Hippocampus()
        for second in range(0, 91, 5):
            memory.remember([], ('image/png', f'frame{second}'.encode()), float(second))
        ago = [seconds for seconds, _ in memory.filmstrip(90.0)]
        self.assertEqual(ago, [60, 30, 15])


if __name__ == '__main__':
    unittest.main()
