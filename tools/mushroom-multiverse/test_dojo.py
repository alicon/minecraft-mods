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


class ClipTest(unittest.TestCase):
    def test_clip_is_listed_and_frames_are_served_only_by_valid_name(self):
        with tempfile.TemporaryDirectory() as home:
            clip = Path(home, 'dojo', 'walk', 'best-clip')
            clip.mkdir(parents=True)
            png = b'\x89PNG\r\n\x1a\nrest'
            (clip / 'frame-000.png').write_bytes(png)
            (clip / 'clip.json').write_text(json.dumps({'score': 91, 'frames': ['frame-000.png', '../x.png'], 'frameMs': 400}))
            Path(home, 'dojo', 'walk', 'secret.png').write_bytes(png)
            summary = dojo.summary(home)['drills'][0]
            self.assertEqual(summary['clip']['frames'], ['frame-000.png'])
            self.assertEqual(dojo.clip_frame(home, 'walk', 'frame-000.png'), png)
            for drill, frame in (('walk', '../secret.png'), ('../walk', 'frame-000.png'), ('walk', 'frame-1.png')):
                self.assertIsNone(dojo.clip_frame(home, drill, frame))


    def test_clip_refuses_directory_links_and_partial_png_headers(self):
        with tempfile.TemporaryDirectory() as home:
            root = Path(home, 'dojo')
            outside = Path(home, 'elsewhere', 'best-clip')
            outside.mkdir(parents=True)
            root.mkdir()
            (root / 'walk').symlink_to(outside.parent, target_is_directory=True)
            (outside / 'frame-000.png').write_bytes(b'\x89PNG\r\n\x1a\nrest')
            self.assertIsNone(dojo.clip_frame(home, 'walk', 'frame-000.png'))
            self.assertEqual(dojo.summary(home)['drills'], [])
            content = root / 'log' / 'best-clip'
            content.mkdir(parents=True)
            (content / 'frame-000.png').write_bytes(b'\x89PNGnot a PNG')
            self.assertIsNone(dojo.clip_frame(home, 'log', 'frame-000.png'))


if __name__ == '__main__':
    unittest.main()
