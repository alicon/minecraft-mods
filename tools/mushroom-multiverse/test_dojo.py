import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

import dojo
from dojo_highlights import import_native_clips


class DojoSummaryTest(unittest.TestCase):
    def test_stress_comparisons_stay_out_of_clean_curriculum(self):
        with tempfile.TemporaryDirectory() as home:
            folder = Path(home) / 'dojo/walk/robustness'
            folder.mkdir(parents=True)
            entry = dict(axis='input-jitter', clean=98, perturbed=72, restored=97, pairs=4, seed=100,
                         lane='linux', revision='b'*40, level=1, at='2026-12-18T12:00:00Z')
            (folder / 'results.jsonl').write_text(json.dumps(entry)+'\n'+json.dumps(dict(entry, pairs=0)))
            drill, = dojo.summary(home)['drills']
            self.assertEqual(drill['tries'], 0)
            self.assertEqual(drill['robustness'], [entry])

    def test_recent_verified_tags_are_grouped_by_drill(self):
        with tempfile.TemporaryDirectory() as home:
            database = Path(home) / 'knowledge/knowledge.sqlite3'
            database.parent.mkdir()
            with sqlite3.connect(database) as db:
                db.executescript("""
                    CREATE TABLE run_postmortem(report, segment, finished_at);
                    CREATE TABLE verified_trial_tag(report, tag);
                    INSERT INTO run_postmortem VALUES ('a','walk',datetime('now')),
                        ('b','walk',datetime('now')), ('c','log',datetime('now','-8 days'));
                    INSERT INTO verified_trial_tag VALUES ('a','death:lava'), ('b','death:lava'), ('c','death:lava');
                """)
            self.assertEqual(dojo.summary(home)['verified_tags'],
                             [{'drill': 'walk', 'tag': 'death:lava', 'count': 2}])


    def test_summary_crowns_only_well_sampled_best_and_lists_recent_tries(self):
        with tempfile.TemporaryDirectory() as home:
            folder = Path(home) / 'dojo' / 'walk'
            (folder / 'reports' / 'r1').mkdir(parents=True)
            rows = [{'at': f't{i}', 'try': i, 'score': 50 + i, 'reached': True, 'biome': f'minecraft:b{i % 3}'}
                    for i in range(20)]
            rows[-1]['start_conditions'] = {'seed': '822401', 'weather': 'rain', 'hunger': 14, 'mob_density': 0}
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
            self.assertEqual(drill['recent'][0]['start_conditions'], {'weather': 'rain', 'hunger': 14, 'mob_density': 0})
            self.assertEqual(drill['biomes'], 3)
            self.assertIsNone(drill['best_score'])
            self.assertEqual(drill['belt'], 'white')
            state['best']['samples'] = 12
            (folder / 'state.json').write_text(json.dumps(state))
            drill = dojo.summary(home)['drills'][0]
            self.assertEqual((drill['best_score'], drill['belt'], drill['level']), (91.2, 'brown', 2))
            self.assertEqual(drill['chains'][0]['temperature'], 0.42)

    def test_fleet_and_system_temperatures_use_the_existing_qa_state(self):
        with tempfile.TemporaryDirectory() as home:
            folder = Path(home) / 'dojo/walk/tuning/linux'
            folder.mkdir(parents=True)
            revision = 'a' * 40
            state = {
                'optimizer': 'portfolio', 'drill': 'walk', 'source_revision': revision, 'preview': True,
                'best': {'score': 87.0, 'samples': 12, 'level': 1},
                'chains': [{'name': 'fast-cool', 'temperature': 0.51, 'accepted': 2, 'rounds': 4, 'improvements': 2}],
            }
            (folder / f'{revision}.json').write_text(json.dumps(state))
            database = Path(home) / 'knowledge/knowledge.sqlite3'
            database.parent.mkdir()
            with sqlite3.connect(database) as db:
                db.execute('CREATE TABLE improvement_cycle (hour INTEGER, snapshot TEXT)')
                db.execute('INSERT INTO improvement_cycle VALUES (?, ?)',
                           (1, json.dumps({'temperature': 0.83, 'entropy': 0.5, 'measured_at': 100})))
            payload = dojo.summary(home)
            self.assertEqual(payload['thermostat']['temperature'], 0.83)
            fleet, = payload['drills'][0]['portfolios']
            self.assertEqual((fleet['platform'], fleet['best_score'], fleet['belt']), ('linux', 87.0, 'blue'))
            self.assertEqual(fleet['chains'][0]['accept_rate'], 0.5)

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


    def test_native_archive_serves_a_fragment_link_to_a_daily_fall(self):
        with tempfile.TemporaryDirectory() as home:
            root = Path(home)
            day = '2026-12-05'
            report = root / 'native'
            source = report / 'dojo-highlights' / day / 'fall'
            source.mkdir(parents=True)
            png = b'\x89PNG\r\n\x1a\nrest'
            frames = [f'frame-{index:03d}.png' for index in range(3)]
            for name in frames:
                (source / name).write_bytes(png)
            clip = {'at': day + 'T12:00:00Z', 'rank': 13, 'score': 10, 'frames': frames}
            (source / 'clip.json').write_text(json.dumps(clip))
            import_native_clips(root / 'dojo', 'gap', report)
            caption = 'I jumped. Gravity had a counterargument.'
            (source / 'clip.json').write_text(json.dumps({**clip, 'caption': caption}))
            import_native_clips(root / 'dojo', 'gap', report)
            (source / 'clip.json').write_text(json.dumps(clip))
            import_native_clips(root / 'dojo', 'gap', report)
            summary = dojo.summary(home, highlight_key='dojo-gap-' + day + '-fall')
            self.assertEqual(summary['highlights'][0]['kind'], 'fall')
            self.assertEqual(summary['highlights'][0]['caption'], caption)
            self.assertEqual(dojo.clip_frame(root, 'gap', frames[0], day, 'fall'), png)
            self.assertIsNone(dojo.clip_frame(root, 'gap', frames[0], day, '../fall'))
            live = dojo.summary(home, [{'dojo': {'drill': 'ledge'}, 'platform': 'Mac'}])
            self.assertEqual(next(row for row in live['drills'] if row['drill'] == 'ledge')['live'][0]['platform'], 'Mac')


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

class ReelMomentTest(unittest.TestCase):
    def test_one_label_per_attempt_and_a_working_daily_link(self):
        from datetime import date
        from dojo_highlights import reel
        with tempfile.TemporaryDirectory() as home:
            root = Path(home)
            day = '2026-12-18'
            report = root / 'report'
            for kind in ('best', 'great-save'):
                source = report / 'dojo-highlights' / day / kind
                source.mkdir(parents=True)
                frames = [f'frame-{i:03d}.png' for i in range(3)]
                for frame in frames:
                    (source / frame).write_bytes(b'\x89PNG\r\n\x1a\nrest')
                (source / 'clip.json').write_text(json.dumps(dict(at=day + 'T09:01:02Z', frames=frames, rank=60)))
            import_native_clips(root / 'dojo', 'clutch', report)
            rows = reel(root / 'dojo', date.fromisoformat(day))
            self.assertEqual([r['kind'] for r in rows], ['great-save'])
            self.assertIsNotNone(dojo.clip_frame(root, 'clutch', frames[0], day, 'great-save'))
            self.assertIsNotNone(dojo.highlight((root / 'dojo').resolve(), 'dojo-clutch-' + day + '-great-save'))
