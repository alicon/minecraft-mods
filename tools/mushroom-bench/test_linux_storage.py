from pathlib import Path
import os
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fixtures import write_json
from linux_job import inspect_job, owner_frame
from linux_storage import RETENTION_TARGET_PERCENT, linux_disk_has_room, sweep


class LinuxRetentionTests(unittest.TestCase):
    def test_daily_retention_removes_only_closed_passing_worlds_from_older_reports(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            reports = {}
            for name, outcome, age in (('pass', 'pass', 900), ('fail', 'fail-bot', 900), ('recent', 'pass', 2)):
                job = bench / 'jobs' / name
                report = job / 'reports/expedition-survival.example'
                report.mkdir(parents=True)
                (report / 'saved-world').mkdir()
                (report / 'saved-world/level.dat').write_text('closed world copy')
                (report / 'game.log').write_text('native evidence')
                marker = job / 'scored.json'
                write_json(marker, {'job': name, 'finished_at': '2026-12-04T00:00:00Z', 'outcome': outcome,
                                    'report': str(report.relative_to(job))})
                os.utime(marker, (time.time() - age, time.time() - age))
                reports[name] = report
            sample = SimpleNamespace(f_blocks=100, f_bfree=69, f_bavail=69)
            with patch('mac_disk.os.statvfs', return_value=sample):
                self.assertTrue(sweep(bench))
            self.assertFalse((reports['pass'] / 'saved-world').exists())
            for name in ('fail', 'recent'):
                self.assertTrue((reports[name] / 'saved-world/level.dat').is_file())
            self.assertTrue(all((report / 'game.log').is_file() for report in reports.values()))
            self.assertIn('reports/expedition-survival.example/saved-world', (bench / 'linux-retention.jsonl').read_text())

    def test_scored_work_is_pruned_oldest_first_and_admission_fails_closed(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            jobs = bench / 'jobs'
            for name in ('old', 'new', 'active'):
                job = jobs / name
                (job / 'work').mkdir(parents=True)
                (job / 'work/client.dat').write_bytes(b'play' * 1024)
                (job / 'reports/saved-world').mkdir(parents=True)
                (job / 'reports/native.log').write_text('evidence')
                (job / 'reports/saved-world/level.dat').write_text('closed save')
            for day, name in ((4, 'old'), (5, 'new')):
                write_json(jobs / name / 'scored.json',
                           {'job': name, 'finished_at': f'2026-12-0{day}T00:00:00Z'})
            (jobs / 'old/reports/fixture-world').mkdir()
            above_stop = SimpleNamespace(f_blocks=100, f_bfree=15, f_bavail=15)
            available = 101 - RETENTION_TARGET_PERCENT
            below_target = SimpleNamespace(f_blocks=100, f_bfree=available, f_bavail=available)

            def disk_space(_path):
                return above_stop if (jobs / 'old/work').exists() else below_target

            with patch('mac_disk.os.statvfs', side_effect=disk_space):
                self.assertFalse(linux_disk_has_room(bench))
                self.assertTrue(sweep(bench))
            self.assertFalse((jobs / 'old/work').exists())
            self.assertFalse((jobs / 'old/reports/fixture-world').exists())
            for name in ('new', 'active'):
                self.assertTrue((jobs / name / 'work/client.dat').is_file())
            self.assertTrue((jobs / 'old/scored.json').is_file())
            self.assertTrue((jobs / 'old/reports/native.log').is_file())
            self.assertTrue((jobs / 'old/reports/saved-world/level.dat').is_file())
            self.assertIn('"logical_bytes": 4096', (bench / 'linux-retention.jsonl').read_text())


class LinuxOwnerViewTests(unittest.TestCase):
    def test_private_active_trial_never_exposes_debug_or_a_frame_request(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            job_id = 'linux-' + 'a' * 24
            job = bench / 'jobs' / job_id
            report = job / 'reports/expedition-survival.abcdef'
            report.mkdir(parents=True)
            (report / 'status').write_text('ready')
            (report / 'live-view-enabled').touch()
            write_json(report / 'debug-view.json', ['Objective · Find iron'])
            with patch('linux_job.subprocess.run', return_value=SimpleNamespace(stdout='active\n')):
                write_json(job / 'request.json', {})
                self.assertNotIn('owner_view', inspect_job(bench, job_id))
                self.assertIsNone(owner_frame(bench, job_id))
                self.assertFalse((report / 'campaign-progress-view').exists())
                write_json(job / 'request.json', {'owner_live_view': True})
                self.assertEqual(inspect_job(bench, job_id)['owner_view'], {
                    'frame_available': True, 'lines': ['Objective · Find iron'],
                })
