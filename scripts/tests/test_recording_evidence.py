"""A successful controller run cannot stand in for a usable recording."""
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tools/mushroom-bench'))
from contact_sheet import write_png
from verify_launch_frames import check_recording, PNG, PNG_END


class RecordingEvidence(unittest.TestCase):
    def test_missing_and_corrupt_frames_fail_the_recording_probe(self):
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder)
            images = report / 'progress-screenshots'
            images.mkdir()
            (report / 'status').write_text('finished')
            (report / 'campaign-progress-view').write_text('95-deep-0000')
            with self.assertRaises(ValueError):
                check_recording(report)
            (report / 'campaign-progress-view').unlink()
            frames = [images / f'95-deep-{i:04d}.png' for i in range(3)]
            for frame in frames:
                write_png(frame, 2, 1, [bytes(range(6))])
            check_recording(report)
            good = frames[1].read_bytes()
            for damaged in (PNG + PNG_END, good[:-5], good[:45] + bytes([good[45] ^ 1]) + good[46:]):
                with self.subTest(size=len(damaged)):
                    frames[1].write_bytes(damaged)
                    with self.assertRaises(ValueError):
                        check_recording(report)
