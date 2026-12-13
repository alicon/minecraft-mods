from pathlib import Path
import os
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fixtures import write_json
from linux_job import has_fixture, inspect_job, owner_frame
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


class FrozenFixtureRetentionTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.bench = Path(folder.name)
        self.old = time.time() - 24 * 3600

    def cached(self, index, *, active=False, recent=False):
        world, restore = f'{index:064x}', 'f' * 64
        copy = self.bench / 'fixtures' / f'{world}-{restore}'
        (copy / 'world').mkdir(parents=True)
        write_json(copy / 'fixture.json', {'sha256_of_tar': world, 'restore_sha256': restore})
        write_json(copy / 'restore.json', {})
        job = self.bench / 'jobs' / str(index)
        job.mkdir(parents=True)
        write_json(job / 'request.json', {'fixture_sha256': world, 'restore_sha256': restore})
        os.utime(job / 'request.json', (self.old - index, self.old - index))
        if not active:
            write_json(job / 'scored.json', {'job': str(index), 'finished_at': '2026-12-11T00:00:00Z'})
            if not recent:
                os.utime(job / 'scored.json', (self.old - index, self.old - index))
        os.utime(copy, (self.old - index, self.old - index))
        return copy

    def test_pressure_removes_only_idle_copies_and_stops_at_target(self):
        warm = self.cached(1)
        idle = self.cached(2)
        active = self.cached(3, active=True)
        recently_scored = self.cached(4, recent=True)
        # A scored first arm does not release a fixture in use by another job.
        shared = self.cached(6)
        later = self.bench / 'jobs/second-arm'
        later.mkdir()
        (later / 'request.json').write_bytes((self.bench / 'jobs/6/request.json').read_bytes())
        os.utime(later / 'request.json', (self.old, self.old))
        other = self.cached(7)
        (other / 'owner-data').write_text('outside the upload format')
        linked = self.cached(8)
        (linked / 'world').rmdir()
        (linked / 'world').symlink_to(other / 'world')
        unrelated = self.cached(5)
        write_json(unrelated / 'fixture.json', {'sha256_of_tar': 'wrong'})
        pending = self.bench / 'fixtures/.incoming-fixture'
        pending.mkdir()
        with patch('linux_storage.volume_has_room', return_value=True):
            self.assertTrue(sweep(self.bench))
        self.assertTrue(idle.exists())
        with patch('linux_storage.volume_has_room', side_effect=lambda *_: not idle.exists()):
            self.assertTrue(sweep(self.bench))
        self.assertFalse(idle.exists())
        for kept in (warm, active, recently_scored, shared, other, linked, unrelated, pending):
            self.assertTrue(kept.is_dir(), kept)
        self.assertTrue((self.bench / 'jobs/2/scored.json').is_file())
        self.assertIn(idle.name, (self.bench / 'linux-retention.jsonl').read_text())

    def test_cache_hit_protects_the_interval_before_staging_the_next_request(self):
        cached = self.cached(1)
        self.assertTrue(has_fixture(self.bench, cached.name))
        with patch('linux_storage.volume_has_room', return_value=False):
            self.assertFalse(sweep(self.bench))
        self.assertTrue(cached.is_dir())
        self.assertFalse(has_fixture(self.bench, '0' * 64 + '-' + '0' * 64))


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
