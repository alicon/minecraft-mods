import struct
import tempfile
import unittest
import zlib
from pathlib import Path

import contact_sheet


def frame(path, width, height, shade, alpha=False):
    channels = 4 if alpha else 3
    pixel = bytes([shade, shade, shade] + ([255] if alpha else []))
    rows = [b'\x00' + pixel * width for _ in range(height)]
    def chunk(kind, body):
        return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body) & 0xffffffff)
    Path(path).write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8,
                           6 if alpha else 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(b''.join(rows)))
                           + chunk(b'IEND', b''))


class ContactSheetTests(unittest.TestCase):
    def test_tiles_evenly_spaced_frames_from_rgb_and_rgba(self):
        with tempfile.TemporaryDirectory() as directory:
            run = Path(directory)
            frames = run / 'progress-screenshots'
            frames.mkdir()
            for index in range(30):
                frame(frames / f'95-deep-{index:04d}.png', 40, 20, index * 8, alpha=index % 2 == 1)
            sheet = contact_sheet.build(run)
            width, height, rows = contact_sheet.read_png(sheet)
            self.assertEqual((width, height), (160, 60))
            self.assertEqual(rows[1][0], 0)  # first cell is the first frame (shade 0)
            self.assertEqual(rows[-1][-3], 29 * 8)  # last cell is the last frame

    def test_no_frames_means_no_sheet(self):
        with tempfile.TemporaryDirectory() as directory:
            self.assertIsNone(contact_sheet.build(directory))


if __name__ == '__main__':
    unittest.main()
