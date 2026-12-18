import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from threading import Event

import noelle_lane

REV = 'b' * 40


class NoelleLaneTests(unittest.TestCase):
    def test_plan_runs_creative_on_mac_and_linux_on_one_revision(self):
        plan = noelle_lane.plan_for(REV)
        self.assertTrue(plan['new_inputs_only'])
        self.assertTrue(plan['confirm_public_failures'])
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

    def test_follows_the_newest_pin_on_either_host(self):
        with tempfile.TemporaryDirectory() as temporary:
            releases = Path(temporary) / 'releases'
            releases.mkdir()
            for host, revision, at in (('mac', 'a' * 40, '2026-12-13T19:00:00'),
                                       ('linux', 'b' * 40, '2026-12-14T07:00:00')):
                (releases / f'production-{host}-java.json').write_text(json.dumps({'revision': revision, 'at': at}))
            self.assertEqual(noelle_lane.live_pin(Path(temporary)), 'b' * 40)

    def test_switches_pins_only_after_the_minimum_stay(self):
        self.assertFalse(noelle_lane.should_switch('a', 'b', started=0, now=600))
        self.assertTrue(noelle_lane.should_switch('a', 'b', started=0, now=2 * 3600))
        self.assertFalse(noelle_lane.should_switch('a', 'a', started=0, now=10 ** 6))

    def test_pin_change_drains_the_worker_without_leaving_a_stop_marker(self):
        with tempfile.TemporaryDirectory() as location:
            qa = Path(location)
            lane = qa / 'noelle-lane'
            folder = noelle_lane.state_dir(REV, lane)
            folder.mkdir(parents=True)
            stopped = Event()
            follow = noelle_lane.follow_pin(qa, REV, folder, started=0)
            with patch.object(noelle_lane, 'live_pin', side_effect=[OSError(), 'c' * 40, 'd' * 40]), \
                    patch.object(noelle_lane, 'live_telemetry') as telemetry, \
                    patch.object(noelle_lane, 'publish_status') as publish:
                follow(stopped)
                self.assertFalse(stopped.is_set())
                self.assertIsNone(publish.call_args.kwargs['live_pin_revision'])
                follow(stopped)
                self.assertTrue(stopped.is_set())
                self.assertTrue(publish.call_args.kwargs['draining'])
                follow(stopped)
                self.assertEqual(publish.call_args.kwargs['live_pin_revision'], 'd' * 40)
                telemetry.record_handoff.assert_called_once()
                self.assertFalse((folder / 'stop-standing').exists())

    def test_noelle_runs_in_one_process_and_clears_its_pid_on_exit(self):
        import os
        import standing

        with tempfile.TemporaryDirectory() as location:
            lane = Path(location) / 'noelle-lane'
            folder = noelle_lane.state_dir(REV, lane)
            folder.mkdir(parents=True)

            def worker(argv, *, heartbeat):
                self.assertIn(str(folder / 'plan.json'), argv)
                heartbeat(Event())
                running = json.loads((lane / 'status.json').read_text())
                self.assertEqual(running['standing_pid'], os.getpid())
                self.assertEqual(running['pid'], os.getpid())
                raise ValueError('test drain')

            with patch.object(noelle_lane, 'QA', lane.parent), patch.object(noelle_lane, 'LANE', lane), \
                    patch.object(noelle_lane, 'prepare', return_value=folder), \
                    patch.object(noelle_lane, 'update_checkout'), patch.object(noelle_lane, 'live_pin', return_value=REV), \
                    patch.object(standing, 'main', side_effect=worker), patch('subprocess.Popen') as child:
                with self.assertRaisesRegex(ValueError, 'test drain'):
                    noelle_lane.run()
                child.assert_not_called()
                self.assertIsNone(json.loads((lane / 'status.json').read_text())['standing_pid'])

    def test_publish_status_writes_active_and_draining_state(self):
        with tempfile.TemporaryDirectory() as location:
            lane = Path(location) / 'noelle-lane'
            folder = lane / f'state-{REV[:12]}'
            folder.mkdir(parents=True)
            self.assertTrue(noelle_lane.publish_status(
                lane,
                active_revision=REV,
                live_pin_revision=REV,
                folder=folder,
                standing_pid=7777,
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
                standing_pid=7777,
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
