"""The recorder can save disk space between requests without changing the scene."""
import importlib.util
import os
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zlib


TOOLS = Path(__file__).resolve().parents[2] / 'tools/mushroom-bench'
SPEC = importlib.util.spec_from_file_location('deep_record', TOOLS / 'deep_record.py')
recorder = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(recorder)


def screenshot():
    def chunk(kind, body):
        return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body))
    header = struct.pack('>IIBBBBB', 256, 100, 8, 6, 0, 0, 0)
    rows = b''.join(bytes([i % 5]) + bytes(range(256)) * 4 for i in range(100))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(rows, 0))
            + chunk(b'IEND', b''))


class DeepRecordTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.report = Path(temp.name)
        self.frames = self.report / 'progress-screenshots'
        self.frames.mkdir()
        self.first = self.frames / '95-deep-0000.png'

    def run_recorder(self, data):
        calls = []
        request = self.report / 'campaign-progress-view'

        def client(_seconds):
            calls.append(request.read_text().strip())
            if len(calls) == 1:
                request.unlink()
                self.first.write_bytes(data)
                os.utime(self.first, (1600000000, 1600000000))
            elif len(calls) == 3:
                (self.report / 'status').write_text('finished')

        # Simulate one complete capture interval between client responses.
        with patch.object(recorder.time, 'monotonic', side_effect=lambda: len(calls) * recorder.PERIOD), \
                patch.object(recorder.time, 'sleep', side_effect=client):
            self.assertEqual(recorder.record(self.report), 2)
        self.assertEqual(calls, ['95-deep-0000', '95-deep-0001', '95-deep-0001'])

    def test_completed_frame_is_smaller_with_identical_pixels_filters_and_capture_time(self):
        original = screenshot()
        self.run_recorder(original)
        packed = self.first.read_bytes()
        self.assertLess(len(packed), len(original))
        self.assertEqual(packed[:33], original[:33])
        self.assertEqual(packed[-12:], original[-12:])
        self.assertEqual(zlib.decompress(packed[41:-16]), zlib.decompress(original[41:-16]))
        self.assertEqual(zlib.crc32(packed[37:-16]), struct.unpack('>I', packed[-16:-12])[0])
        self.assertEqual(self.first.stat().st_mtime, 1600000000)

    def test_incomplete_capture_is_left_for_the_writer(self):
        partial = screenshot()[:-7]
        self.run_recorder(partial)
        self.assertEqual(self.first.read_bytes(), partial)

    def test_corrupt_capture_is_not_rewritten(self):
        data = bytearray(screenshot())
        data[100] ^= 1
        self.run_recorder(data)
        self.assertEqual(self.first.read_bytes(), data)

    def test_replaced_capture_is_left_for_the_writer(self):
        compress = zlib.compress

        def writer_intervenes(raw):
            self.first.rename(self.first.with_suffix('.previous'))
            self.first.write_bytes(b'next capture')
            return compress(raw)

        original = screenshot()
        with patch.object(recorder.zlib, 'compress', side_effect=writer_intervenes):
            self.run_recorder(original)
        self.assertEqual(self.first.read_bytes(), b'next capture')
        self.assertEqual(self.first.with_suffix('.previous').read_bytes(), original)

    def test_disk_pressure_keeps_original_and_does_not_stop_recording(self):
        original = screenshot()
        with patch.object(recorder.os, 'replace', side_effect=OSError('disk full')):
            self.run_recorder(original)
        self.assertEqual(self.first.read_bytes(), original)
        self.assertEqual(list(self.frames.iterdir()), [self.first])
