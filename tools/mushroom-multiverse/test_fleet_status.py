import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fleet_status import fleet_status, watcher_spend
import watch_spend


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(value if isinstance(value, str) else json.dumps(value))


class FleetStatusTests(unittest.TestCase):
    def setUp(self):
        self.folder = TemporaryDirectory()
        self.home = Path(self.folder.name)
        now = time.strftime('%Y-%m-%dT%H:%M:%S+00:00', time.gmtime())
        write(self.home / 'dads-beast/pool-state.json', {'mac': {'active_count': 2}, 'linux': {'disk_admission': True}})
        write(self.home / 'meta-supervisor/steward.json', {'observed_at': now, 'lanes': {}})
        write(self.home / 'meta-supervisor/application-status.json', {'observed_at': now})
        for i in range(3):
            write(self.home / f'switch-evidence/run-{i}/lane-result.json', {'status': 'passed'})

    def tearDown(self):
        self.folder.cleanup()

    def states(self):
        status = fleet_status(self.home)
        return status['overall']['state'], {item['key']: item['state'] for item in status['checks']}

    def test_a_healthy_fleet_reads_ok_and_owner_pauses_dont_count_as_problems(self):
        write(self.home / 'mac-bedrock/paused', 'Paused by the owner')
        write(self.home / 'background-bedrock/paused', 'Paused by the owner')
        with patch('fleet_status.os.statvfs', return_value=SimpleNamespace(f_blocks=100, f_bavail=50)):
            overall, states = self.states()
        self.assertEqual(states['Switch'], 'ok')
        self.assertEqual(states['Mac Bedrock'], 'off')
        self.assertEqual(overall, 'ok')

    def test_a_steward_pause_is_a_problem_with_its_issue_linked(self):
        write(self.home / 'background-bedrock/paused', 'mushroom-qa-steward\npaused')
        write(self.home / 'meta-supervisor/steward.json', {
            'observed_at': time.strftime('%Y-%m-%dT%H:%M:%S+00:00', time.gmtime()),
            'lanes': {'Windows · Bedrock server': {'issue': 461, 'verdict': {'runs': 9}}}})
        status = fleet_status(self.home)
        lane = next(item for item in status['checks'] if item['key'] == 'Windows Bedrock')
        self.assertEqual((lane['state'], status['overall']['state']), ('bad', 'bad'))
        self.assertTrue(lane['link'].endswith('/461'))

    def test_a_silent_steward_or_full_linux_disk_is_a_problem(self):
        write(self.home / 'meta-supervisor/steward.json', {'observed_at': '2026-01-01T00:00:00+00:00'})
        write(self.home / 'dads-beast/pool-state.json', {'linux': {'disk_admission': False}})
        _, states = self.states()
        self.assertEqual((states['steward'], states['java']), ('bad', 'bad'))

    def test_a_mostly_blocked_lane_needs_a_look(self):
        for i in range(3):
            write(self.home / f'switch-evidence/run-{i}/lane-result.json', {'status': 'blocked', 'reason': 'HDMI'})
        self.assertEqual(self.states()[1]['Switch'], 'warn')

    def test_current_bedrock_evidence_does_not_refresh_the_java_bench(self):
        write(self.home / 'dads-beast/pool-state.json', {'linux': {'disk_admission': True}})
        write(self.home / 'bench/results/revision/bedrock-switch-recent.json', {'scope': 'bedrock'})
        self.assertEqual(self.states()[1]['java'], 'warn')


    def test_watcher_status_uses_the_effective_api_limit(self):
        path = watch_spend.ledger(self.home)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('{"usd": 7.44, "calls": {"review": 3}}')
        self.assertIn('3 review starts today', watcher_spend(self.home, 0)['label'])
        with patch.dict('os.environ', {'MUSHROOM_WATCH_DAILY_USD': ''}), \
                patch('watch_spend.legacy_watcher_limit', return_value='70'):
            row = watcher_spend(self.home, 0)
            self.assertEqual(row['state'], 'ok')
            self.assertEqual(row['detail'], '$7.44 of $70.00 today (Mac)')
            watch_spend.set_limit(self.home, 5)
            row = watcher_spend(self.home, 0)
            self.assertEqual(row['state'], 'bad')
            self.assertIn('OpenAI API calls paused', row['detail'])


if __name__ == '__main__':
    unittest.main()
