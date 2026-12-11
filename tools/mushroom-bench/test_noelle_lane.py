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

    def test_publish_status_writes_active_and_draining_state(self):
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as location:
            lane = Path(location) / 'noelle-lane'
            folder = lane / f'state-{REV[:12]}'
            folder.mkdir(parents=True)
            child = SimpleNamespace(pid=7777, poll=lambda: None)
            self.assertTrue(noelle_lane.publish_status(
                lane,
                active_revision=REV,
                live_pin_revision=REV,
                folder=folder,
                child=child,
                draining=False,
                started=1700000000.0,
            ))
            status = json.loads((lane / 'status.json').read_text())
            self.assertEqual(status['standing_pid'], 7777)
            self.assertEqual(status['active_revision'], REV)
            self.assertFalse(status['draining'])
            self.assertTrue(status['observed_at'].endswith('Z'))

            (folder / 'stop-standing').write_text('draining\n')
            self.assertTrue(noelle_lane.publish_status(
                lane,
                active_revision=REV,
                live_pin_revision='c' * 40,
                folder=folder,
                child=child,
                draining=True,
                started=1700000000.0,
            ))
            draining_status = json.loads((lane / 'status.json').read_text())
            self.assertTrue(draining_status['draining'])
            self.assertEqual(draining_status['live_pin_revision'], 'c' * 40)


if __name__ == '__main__':
    unittest.main()


class SyncCatalogTest(unittest.TestCase):
    def test_copies_the_catalog_from_the_revision_under_test(self):
        import subprocess, tempfile
        with tempfile.TemporaryDirectory() as tmp:
            repo, qa = Path(tmp) / 'repo', Path(tmp) / 'qa'
            (repo / 'tools/mushroom-multiverse').mkdir(parents=True)
            (qa / 'meta-supervisor').mkdir(parents=True)
            run = lambda *a: subprocess.run(['git', '-C', str(repo), *a], check=True, capture_output=True, text=True)
            run('init', '-q'); run('config', 'user.email', 't@t'); run('config', 'user.name', 't')
            (repo / 'tools/mushroom-multiverse/scenarios.json').write_text('{"version": 5, "cases": []}\n')
            run('add', '-A'); run('commit', '-qm', 'c')
            revision = run('rev-parse', 'HEAD').stdout.strip()
            self.assertTrue(noelle_lane.sync_catalog(revision, qa, repo))
            self.assertIn('"version": 5', (qa / 'meta-supervisor/scenarios.json').read_text())
            self.assertFalse(noelle_lane.sync_catalog(revision, qa, repo))
            self.assertFalse(noelle_lane.sync_catalog('0' * 40, qa, repo))
