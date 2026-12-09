from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from fixtures import read_json, write_json
from observer_control import RECEIPT, REQUEST, relay_completed, stop_request
from results import classify


class ObserverControlTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.report = Path(temp.name)
        (self.report / 'status').write_text('ready')
        (self.report / 'controller-owner').write_text('fixture')
        self.rules = {'status': 'finished', 'log_markers': []}

    def test_request_requires_controller_opt_in_and_scoring_requires_consumer_receipt(self):
        verdict = 'a' * 64
        self.assertFalse(stop_request(self.report, verdict, 99, 'starving'))
        (self.report / 'observer-stop-enabled').write_text('different-controller')
        self.assertFalse(stop_request(self.report, verdict, 99, 'starving'))
        (self.report / 'observer-stop-enabled').write_text('fixture')
        self.assertTrue(stop_request(self.report, verdict, 99, 'starving'))
        self.assertFalse(stop_request(self.report, verdict, 99, 'starving'))
        (self.report / 'status').write_text('failed')
        (self.report / 'playtest.log').write_text('[time] Result | Run stopped. wtf:starving\n')
        self.assertNotEqual(classify(self.report, self.rules, 1), ('fail-bot', 'wtf:starving'))
        write_json(self.report / RECEIPT, read_json(self.report / REQUEST) | {'safe_tick': 104})
        self.assertEqual(classify(self.report, self.rules, 1), ('fail-bot', 'wtf:starving'))
        with patch('observer_control.subprocess.run') as queue:
            self.assertTrue(relay_completed(self.report, 'test-thread'))
            self.assertFalse(relay_completed(self.report, 'test-thread'))
            self.assertEqual(queue.call_count, 1)
            command = queue.call_args.args[0]
            self.assertEqual(command[1:5], ['queue', '--thread', 'test-thread', '--message'])
            self.assertIn(verdict, command[5])
