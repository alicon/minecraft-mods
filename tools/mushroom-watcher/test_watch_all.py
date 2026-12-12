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
    def test_scan_stops_at_report_boundary_and_keeps_all_public_roots(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(watch_all, 'LINUX', False):
            qa = Path(tmp)
            def ready(relative):
                report = qa / relative
                report.mkdir(parents=True)
                for name in ('bridge.json', 'live-view-enabled'):
                    (report / name).touch()
                (report / 'status').write_text('ready')
                return report
            real = [
                ready('bench/runs/rev/seg/seed/job/expedition-survival.mac'),
                ready('bench/runs/rev/seg/seed/job/reports/expedition-survival.worker'),
                ready('mac-java-reports/expedition-survival.launch'),
                ready('dojo/walk/reports/expedition-survival.scout'),
            ]
            ready(real[0] / 'saved-world/archived-reports/expedition-survival.copy')
            disabled = ready('mac-java-reports/expedition-survival.disabled')
            (disabled / 'watcher-disabled').touch()
            self.assertEqual(set(watch_all.running_reports(qa)), set(real))

    def test_mac_discovery_skips_scored_jobs_and_never_lists_report_contents(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(watch_all, 'LINUX', False):
            qa = Path(tmp)
            seed = qa / 'bench/runs/rev/stage/seed'
            closed = seed / 'completed'
            active = seed / 'current'
            for job in (closed, active):
                report = job / 'reports/expedition-survival.game'
                report.mkdir(parents=True)
                for marker in ('bridge.json', 'live-view-enabled'):
                    (report / marker).touch()
                (report / 'status').write_text('ready')
            (closed / 'scored.json').write_text('{}')
            (active / 'expedition-survival.link').symlink_to(closed / 'reports/expedition-survival.game')
            with mock.patch.object(os, 'scandir', wraps=os.scandir) as scan:
                current = active / 'reports/expedition-survival.game'
                self.assertEqual(list(watch_all.running_reports(qa)), [current])
            visited = {Path(call.args[0]) for call in scan.call_args_list}
            self.assertNotIn(closed / 'reports', visited)
            self.assertNotIn(current, visited)

    def test_app_watch_returns_when_idle_and_keeps_each_report_single(self):
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            report, switch = qa / 'java', qa / 'switch'
            for path in (report, switch):
                path.mkdir()
            def child(*args, **kwargs):
                return mock.Mock(pid=321, poll=mock.Mock(side_effect=[None, 0]))
            with mock.patch.object(watch_all, 'running_reports', side_effect=[[report], [report], []]), \
                    mock.patch.object(watch_all, 'running_switch_reports', side_effect=[[switch], [switch], []]), \
                    mock.patch.object(watch_all.subprocess, 'Popen', side_effect=child) as launch, \
                    mock.patch.object(watch_all.time, 'sleep') as sleep, \
                    mock.patch.object(watch_all, '_budget_phase', return_value='available'):
                watch_all.main(['--qa-home', tmp, '--until-idle'])
            self.assertEqual([Path(c.args[0][1]).name for c in launch.call_args_list], ['watch.py', 'switch_watch.py'])
            self.assertEqual(sleep.call_count, 2)
            status = json.loads((qa / 'brain/watch-all-status.json').read_text())
            self.assertEqual(status['active_count'], 0)

    def test_paused_or_busy_watcher_does_not_admit_any_clients(self):
        import fcntl
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(watch_all, 'running_reports') as reports:
            qa = Path(tmp)
            (qa / 'brain').mkdir()
            with (qa / 'brain/watch-all.lock').open('a') as held:
                fcntl.flock(held, fcntl.LOCK_EX)
                watch_all.main(['--qa-home', tmp, '--until-idle'])
            (qa / 'meta-supervisor').mkdir()
            (qa / 'meta-supervisor/application-paused').touch()
            watch_all.main(['--qa-home', tmp, '--until-idle'])
            reports.assert_not_called()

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
