import json
from pathlib import Path
import random
import sqlite3
import tempfile
import unittest

import bedrock_rungs as br


class BedrockRungsTests(unittest.TestCase):
    def test_catalog_covers_multi_stage_survival_rungs(self):
        ladder = br.load_ladder()
        self.assertEqual(ladder['platform'], 'linux-bedrock')
        ids = [rung['id'] for rung in ladder['rungs']]
        self.assertIn('bedrock-adopt', ids)
        self.assertIn('bedrock-terrain-vehicles', ids)
        self.assertIn('bedrock-camp-vest', ids)
        self.assertIn('bedrock-nether-travel', ids)
        self.assertIn('bedrock-portal-rejoin', ids)
        self.assertIn('bedrock-end-dragon', ids)
        drivers = {rung['driver'] for rung in ladder['rungs']}
        self.assertEqual(drivers, {'bds-smoke', 'bedrock-visit'})

    def test_scoreboard_parks_passing_rungs_and_weights_failing_rungs(self):
        rev = 'a' * 40
        ladder = br.load_ladder()
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            results = home / 'bench/results' / rev
            results.mkdir(parents=True)
            # Give bedrock-adopt 10 passes -> should park
            for i in range(10):
                (results / f'bedrock-linux-bedrock-adopt-{i:02d}.json').write_text(json.dumps({
                    'revision': rev, 'platform': 'linux-bedrock', 'scope': 'bedrock',
                    'finished_at': f'2026-12-11T00:00:{i:02d}+00:00',
                    'segments': {'bedrock-adopt': {'runs': [{'outcome': 'pass'}]}},
                }))
            # Give bedrock-nether-travel 2 failures -> active and high weight
            for i in range(2):
                (results / f'bedrock-linux-bedrock-nether-{i:02d}.json').write_text(json.dumps({
                    'revision': rev, 'platform': 'linux-bedrock', 'scope': 'bedrock',
                    'finished_at': f'2026-12-11T00:01:{i:02d}+00:00',
                    'segments': {'bedrock-nether-travel': {'runs': [{'outcome': 'fail-mushroom'}]}},
                }))
            board = {row['id']: row for row in br.scoreboard(home, rev, ladder)}
            self.assertTrue(board['bedrock-adopt']['parked'])
            self.assertEqual(board['bedrock-adopt']['win_rate'], 1.0)
            self.assertFalse(board['bedrock-nether-travel']['parked'])
            self.assertEqual(board['bedrock-nether-travel']['weight'], 1.0)
            # Untested active rung is selected before parked rung
            picked = br.select_next_rung(home, rev, ladder, rng=random.Random(7))
            self.assertNotEqual(picked['id'], 'bedrock-adopt')

    def test_run_rung_publishes_shared_receipt_and_ingests_knowledge_db(self):
        rev = 'b' * 40
        ladder = br.load_ladder()
        rung = ladder['rungs'][0]
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            (home / 'background-bedrock').mkdir(parents=True)
            (home / 'background-bedrock/config.json').write_text(json.dumps({
                'bundle_sha256': '1' * 64,
                'linux_gameplay': {'revision': rev, 'addon_sha256': '2' * 64},
            }))
            db = home / 'knowledge/knowledge.sqlite3'
            db.parent.mkdir(parents=True)
            with sqlite3.connect(db) as con:
                con.execute(
                    """CREATE TABLE run (
                        id TEXT PRIMARY KEY, revision TEXT, segment TEXT, fixture TEXT, source TEXT,
                        outcome TEXT, category TEXT, report TEXT, tick_rate INT, finished_at TEXT
                    )"""
                )

            def fake_exec(qa_home, target_rung, target_rev, seed, run_dir):
                (run_dir / 'server.log').write_text(target_rung['native_marker'] + '\n')
                return 'passed', 'verified', 0

            receipt, published = br.run_rung(home, rung, revision=rev, seed=4242, execute_fn=fake_exec)
            self.assertEqual(receipt['status'], 'passed')
            self.assertEqual(receipt['scenario_id'], rung['id'])
            self.assertEqual(len(published), 1)
            packet = json.loads(published[0].read_text())
            self.assertEqual(packet['scope'], 'bedrock')
            self.assertEqual(packet['platform'], 'linux-bedrock')
            self.assertEqual(packet['tick_rate'], 20)
            self.assertIn(rung['id'], packet['segments'])
            with sqlite3.connect(db) as con:
                rows = con.execute('SELECT revision, segment, source, outcome FROM run').fetchall()
            self.assertEqual(rows, [(rev, rung['id'], 'linux-bedrock', 'pass')])

    def test_switch_ladder_catalog_variety_and_hysteresis_parking(self):
        rev = 'c' * 40
        ladder = br.load_ladder(platform='switch')
        self.assertEqual(ladder['platform'], 'switch')
        ids = [rung['id'] for rung in ladder['rungs']]
        for required in (
            'switch-adopt', 'switch-feed', 'switch-stay-follow', 'switch-causeway',
            'switch-follow-terrain', 'switch-supply-escort', 'switch-survive-night', 'switch-rejoin-same-dog',
        ):
            self.assertIn(required, ids)
        v1 = br.generate_variation(ladder['rungs'][0], 12345)
        v2 = br.generate_variation(ladder['rungs'][0], 12345)
        self.assertEqual(v1, v2)
        self.assertIn(v1['biome'], ladder['rungs'][0]['biomes'])
        self.assertIn(v1['time_of_day'], ladder['rungs'][0]['times_of_day'])
        self.assertIn(v1['weather'], ladder['rungs'][0]['weathers'])

        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            results = home / 'bench/results' / rev
            results.mkdir(parents=True)

            def emit(idx, segment, outcome):
                (results / f'bedrock-switch-run-{idx:03d}.json').write_text(json.dumps({
                    'revision': rev, 'platform': 'switch', 'scope': 'bedrock',
                    'finished_at': f'2026-12-11T00:{idx // 60:02d}:{idx % 60:02d}+00:00',
                    'segments': {segment: {'runs': [{'outcome': outcome}]}},
                }))

            # 8/10 passes on companion-feed alias -> switch-feed parks
            for i in range(8):
                emit(i, 'companion-feed', 'pass')
            for i in range(8, 10):
                emit(i, 'companion-feed', 'fail-mushroom')
            board = {row['id']: row for row in br.scoreboard(home, rev, ladder)}
            self.assertTrue(board['switch-feed']['parked'])
            # Add 2 more failures -> 6/10 passes in last 10 -> stays parked (hysteresis >= 6)
            emit(10, 'companion-feed', 'fail-mushroom')
            emit(11, 'companion-feed', 'fail-mushroom')
            board = {row['id']: row for row in br.scoreboard(home, rev, ladder)}
            self.assertTrue(board['switch-feed']['parked'])
            # Add 1 more failure -> 5/10 passes (<6) -> unparks!
            emit(12, 'companion-feed', 'fail-mushroom')
            board = {row['id']: row for row in br.scoreboard(home, rev, ladder)}
            self.assertFalse(board['switch-feed']['parked'])


if __name__ == '__main__':
    unittest.main()
