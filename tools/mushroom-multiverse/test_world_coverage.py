from pathlib import Path
import json
import tempfile
import unittest

from audit import connect, SCHEMA, put
from scenarios import scenario_catalog
from world_coverage import observe, coverage, draw


class WorldCoverageTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.axes = scenario_catalog()['world_axes']

    def test_draw_is_reproducible_and_never_requests_amplified_bedrock(self):
        for seed in range(100):
            result = draw(self.axes, 'Switch · Bedrock', seed)
            self.assertEqual(result, draw(self.axes, 'Switch · Bedrock', seed))
            self.assertNotEqual(result['terrain'], 'Amplified')
            self.assertIn('Bedrock',result['client'])
            if result['route'] == 'LAN':
                self.assertEqual(result['players'], 'Two')
        plan = scenario_catalog('Mac · Java',42,practice=True)
        self.assertEqual(plan['world_draw'], draw(self.axes, 'Mac · Java',42))
        self.assertNotIn('world_draw',scenario_catalog('Mac · Java',42))

    def test_public_observations_override_intent_and_ignore_blocked_runs(self):
        p = self.root
        data = dict(status='passed', observed_client_version='26.70', route='disposable Bedrock Dedicated Server over LAN')
        (p/'world-observed.json').write_text(json.dumps(dict(mode='Creative',players='Two',secret='private')))
        actual = observe(p,'Switch · Bedrock',data)
        self.assertEqual(actual, dict(client='Bedrock 26.70', mode='Creative', route='LAN',players='Two'))
        self.assertFalse(observe(p,'Switch · Bedrock',dict(data,status='blocked')))
        (p/'.mushroom-private-benchmark').touch()
        self.assertFalse(observe(p,'Switch · Bedrock',data))

    def test_partial_rows_do_not_imply_full_coverage(self):
        with connect(self.root/'audit.sqlite3') as db:
            db.executescript(SCHEMA)
            for i, observed in enumerate([{'mode':'Creative'}, {'route':'LAN'}, {'mode':'Creative'}]):
                put(db,str(i),'run','2026-12-18','Switch · Bedrock','trial',run_id=str(i),meta={'world_observed':observed})
            db.commit()
        rows = coverage(self.root/'audit.sqlite3',self.axes)['groups']
        self.assertEqual(sum(r['count'] for r in rows),3)
        self.assertEqual(len(rows),2)
        self.assertFalse(any('mode' in r['observed'] and 'route' in r['observed'] for r in rows))

    def test_legacy_backfill_leaves_screenshots_alone_and_refreshes_only_once(self):
        from ingest import world_imported
        from audit import identity
        report = self.root/'report.json'
        with connect(self.root/'audit.sqlite3') as db:
            db.executescript(SCHEMA)
            db.execute("INSERT INTO imports VALUES (?,?)",(str(report),'v7:123'))
            put(db,identity('run',self.root.name),'run','2026-12-18','Switch · Bedrock','old',meta={'status':'passed'})
            data = dict(status='passed',observed_client_version='26.70')
            self.assertTrue(world_imported(db,report,'v7:123','Switch · Bedrock', data))
            meta = json.loads(db.execute('SELECT meta FROM records').fetchone()[0])
            self.assertEqual(meta,dict(status='passed',world_observed={'client':'Bedrock 26.70'}))
            self.assertTrue(world_imported(db,report,'v7:123','Switch · Bedrock', {}))
            self.assertFalse(world_imported(db,report,'v7:456','Switch · Bedrock', data))
