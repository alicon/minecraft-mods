import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from mac_disk import reclaim_trial_space


class MacDiskTest(unittest.TestCase):
    def test_thins_snapshots_on_the_qa_data_volume(self):
        with tempfile.TemporaryDirectory(prefix='QA home ') as directory:
            qa_home = Path(directory)
            df = (
                'Filesystem 512-blocks Used Available Capacity Mounted on\n'
                '/dev/disk3s5 1942700360 1580261968 296215584 85% /Volumes/QA Data\n'
            )
            with patch('mac_disk.subprocess.check_output', return_value=df) as mounted, \
                    patch('mac_disk.subprocess.run') as thin:
                reclaim_trial_space(qa_home)

        mounted.assert_called_once()
        self.assertIn(str(qa_home), mounted.call_args.args[0])
        thin.assert_called_once()
        self.assertEqual(thin.call_args.args[0][:3], ['tmutil', 'thinlocalsnapshots', '/Volumes/QA Data'])

    def test_reclaims_closed_linux_copies_without_touching_replays_or_reopening_the_report(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            old = time.time() - 3 * 86400

            def copy(name, **fields):
                run = home / 'bench/runs/revision/stage/seed' / (name + '-standing-linux')
                report = run / 'reports/expedition-survival.abcdef'
                world = report / 'saved-world'
                world.mkdir(parents=True)
                (world / 'level.dat').write_bytes(b'disposable')
                (report / 'actions.jsonl').write_bytes(b'trace')
                score = dict(host='linux', finished_at='2026-01-01', fixture_sha256='a' * 64,
                             report='reports/expedition-survival.abcdef')
                (run / 'scored.json').write_text(json.dumps({**score, **fields}))
                for path in run.rglob('*'):
                    os.utime(path, (old, old))
                return world

            expired = copy('old')
            stamp = expired.parent.stat().st_mtime_ns
            shared = copy('shared')
            region = shared / 'region'
            region.mkdir()
            (region / 'r.0.0.mca').write_bytes(b'unchanged')
            os.utime(region / 'r.0.0.mca', (old, old))
            os.utime(shared, (old, old))
            # Sharing unchanged APFS blocks refreshes the enclosing directory.
            self.assertGreater(region.stat().st_mtime, old)
            nested = copy('written')
            (nested / 'region').mkdir()
            (nested / 'region' / 'r.0.0.mca').touch()
            os.utime(nested, (old, old))
            empty = copy('empty')
            (empty / 'region').mkdir()
            os.utime(empty, (old, old))
            link = copy('linked-child')
            (link / 'region').symlink_to(nested / 'region')
            os.utime(link, (old, old))
            protected = [copy('fresh-seed', fixture_sha256=None), copy('different', report='other'),
                         copy('pending', finished_at=None), copy('active'), copy('checkpoint'),
                         copy('young'), copy('unscored'), copy('damaged')]
            (protected[3] / 'level.dat').touch()
            (protected[4].parent / 'saved-world.restore.json').touch()
            protected[5].touch()
            (protected[6].parents[2] / 'scored.json').unlink()
            marker = protected[7].parents[2] / 'scored.json'
            marker.write_text('{')
            os.utime(marker, (old, old))
            other = copy('linked')
            target = home / 'kept'
            other.rename(target)
            other.symlink_to(target, target_is_directory=True)
            with patch('mac_disk.subprocess.check_output', side_effect=OSError):
                reclaim_trial_space(home)
            self.assertFalse(expired.exists())
            self.assertFalse(shared.exists())
            self.assertEqual(expired.parent.stat().st_mtime_ns, stamp)
            self.assertEqual((expired.parent / 'actions.jsonl').read_bytes(), b'trace')
            for world in [*protected, target, other, nested, empty, link]:
                self.assertTrue((world / 'level.dat').exists(), world)
