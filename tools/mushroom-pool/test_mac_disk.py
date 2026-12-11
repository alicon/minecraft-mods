import tempfile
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
