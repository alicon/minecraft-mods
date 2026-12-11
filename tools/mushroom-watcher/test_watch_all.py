import json
import os
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest import mock

import budget
import watch_all


class WatchAllTelemetryTests(unittest.TestCase):
    def test_publish_status_writes_heartbeat_atomically(self):
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            report = qa / 'bench/runs/demo/expedition-survival.1234'
            report.mkdir(parents=True)
            proc = SimpleNamespace(pid=4242)
            ok = watch_all.publish_status(
                qa,
                {report: proc},
                {report: time.time() - 10},
                scan_ms=14.37,
                max_watchers=12,
                budget_phase='available',
            )
            self.assertTrue(ok)
            status = json.loads((qa / 'brain/watch-all-status.json').read_text(encoding='utf-8'))
            self.assertEqual(status['active_count'], 1)
            self.assertEqual(status['max'], 12)
            self.assertEqual(status['budget_phase'], 'available')
            self.assertEqual(status['scan_ms'], 14.4)
            self.assertIn(report.name, status['watched'])
            self.assertEqual(status['watched'][report.name]['pid'], 4242)
            self.assertTrue(status['observed_at'].endswith('Z'))

    def test_publish_status_is_fail_open_on_unwritable_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            blocker = Path(tmp) / 'blocker'
            blocker.write_text('x')
            self.assertFalse(watch_all.publish_status(blocker, {}, {}, scan_ms=1.0, max_watchers=4, budget_phase='available'))

    def test_budget_call_tracks_active_call_and_cleans_up(self):
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            observed_calls = []

            def fake_codex(body, timeout, kind='deep'):
                if budget.live_telemetry is not None:
                    observed_calls.extend(budget.live_telemetry.read_active_calls(qa))
                return {'model': 'codex', 'choices': [{'message': {'role': 'assistant', 'content': '{}'}}], 'usage': {}}

            with mock.patch.dict(os.environ, {'MUSHROOM_QA_HOME': str(qa), 'MUSHROOM_WATCH_TARGET': 'expedition-survival.99'}), \
                    mock.patch.object(budget, 'via_agy', return_value=False), \
                    mock.patch.object(budget, 'via_codex', return_value=True), \
                    mock.patch.object(budget, 'codex_call', side_effect=fake_codex):
                reply = budget.call({'model': 'gpt-5', 'messages': []}, '', 60, 'deep')
                self.assertEqual(reply['model'], 'codex')

            self.assertEqual(len(observed_calls), 1)
            self.assertEqual(observed_calls[0]['subsystem'], 'watcher')
            self.assertEqual(observed_calls[0]['role'], 'deep')
            self.assertEqual(observed_calls[0]['target_id'], 'expedition-survival.99')
            if budget.live_telemetry is not None:
                self.assertEqual(budget.live_telemetry.read_active_calls(qa), [])


if __name__ == '__main__':
    unittest.main()
