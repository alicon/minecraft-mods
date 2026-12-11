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


if __name__ == '__main__':
    unittest.main()
