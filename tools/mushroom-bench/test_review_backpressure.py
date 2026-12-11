from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from fixtures import read_json, write_json
from review_backpressure import ReviewBackpressure, pending_reviews


class ReviewBackpressureTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        self.claims = self.home / 'tight-loop/claims'

    def claim(self, name, host='linux', **changes):
        data = dict(state='pending', trial=f'/bench/run-{host}-standing-{host}/reports/expedition-survival.{name}')
        write_json(self.claims / f'{name}.json', dict(data, **changes))

    def test_counts_only_distinct_waiting_trial_reviews_for_the_host(self):
        self.claim('one')
        self.claim('duplicate', trial='/bench/run-linux-standing-linux/reports/expedition-survival.one')
        self.claim('active', state='claimed')
        self.claim('done', state='merged')
        self.claim('expired', state='expired')
        self.claim('bedrock', host='bedrock')
        self.claim('mac', host='mac')
        self.claim('measurement', measurement='score')
        self.claim('bug', bug=100)
        (self.claims / 'invalid.json').write_text('{')
        self.assertEqual(pending_reviews(self.claims, 'linux'), 1)
        self.assertEqual(pending_reviews(self.claims, 'mac'), 1)

    def test_drain_target_survives_a_restart_and_resumes_automatically(self):
        config = self.home / 'dads-beast/pool-config.json'
        write_json(config, {'review_backpressure': {'pause_at': 3, 'resume_at': 1}})
        self.claim('one')
        self.claim('two')
        pressure = ReviewBackpressure(self.home, 'linux')
        with patch('review_backpressure.time.monotonic', return_value=100):
            self.assertTrue(pressure.allows_admission())
            self.claim('three')
            self.assertTrue(pressure.allows_admission())  # Cached until the next intake check.
        with patch('review_backpressure.time.monotonic', return_value=130):
            self.assertFalse(pressure.allows_admission())
            self.assertEqual(read_json(pressure.status)['pending'], 3)
            (self.claims / 'three.json').unlink()
            pressure = ReviewBackpressure(self.home, 'linux')
            self.assertFalse(pressure.allows_admission())
            (self.claims / 'two.json').unlink()
        with patch('review_backpressure.time.monotonic', return_value=160):
            self.assertTrue(pressure.allows_admission())
            self.assertFalse(read_json(pressure.status)['held'])

    def test_disabling_policy_reopens_admission(self):
        pressure = ReviewBackpressure(self.home, 'linux')
        pressure.held = True
        write_json(self.home / 'dads-beast/pool-config.json', {'review_backpressure': False})
        self.assertTrue(pressure.allows_admission())
        self.assertIsNone(read_json(pressure.status)['pause_at'])
