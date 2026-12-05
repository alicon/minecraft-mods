from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fixtures import write_json
from linux_storage import linux_disk_has_room, sweep


class LinuxRetentionTests(unittest.TestCase):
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
            below_target = SimpleNamespace(f_blocks=100, f_bfree=31, f_bavail=31)
            with patch('mac_disk.os.statvfs', return_value=above_stop):
                self.assertFalse(linux_disk_has_room(bench))
            with patch('mac_disk.os.statvfs', side_effect=[above_stop, above_stop, below_target, below_target]):
                self.assertTrue(sweep(bench))
            self.assertFalse((jobs / 'old/work').exists())
            self.assertFalse((jobs / 'old/reports/fixture-world').exists())
            for name in ('new', 'active'):
                self.assertTrue((jobs / name / 'work/client.dat').is_file())
            self.assertTrue((jobs / 'old/scored.json').is_file())
            self.assertTrue((jobs / 'old/reports/native.log').is_file())
            self.assertTrue((jobs / 'old/reports/saved-world/level.dat').is_file())
            self.assertIn('"logical_bytes": 4096', (bench / 'linux-retention.jsonl').read_text())
