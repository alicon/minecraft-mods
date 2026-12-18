import random
import struct
import tempfile
import unittest
import zlib
from pathlib import Path

import contact_sheet
import deep_record


def capture(first, transparent=False):
    """A single native-style RGBA chunk with all five PNG predictors."""
    def chunk(kind, body):
        return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body))

    width, height = 64, 40
    rng = random.Random(191)
    raw = bytearray()
    for y in range(height):
        kind = (first + y) % 5
        raw.append(kind)
        for x in range(width):
            left = 255 if x else 0
            above = 255 if y else 0
            corner = 255 if x and y else 0
            prediction = (0, left, above, (left + above) // 2, contact_sheet._paeth(left, above, corner))[kind]
            alpha = 254 if transparent and (x, y) == (width - 1, height - 1) else 255
            raw.extend((rng.randrange(256), rng.randrange(256), rng.randrange(256), alpha - prediction & 255))
    header = struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(raw, 0))
            + chunk(b'IEND', b''))


class DeepRecordTests(unittest.TestCase):
    def test_opaque_filters_preserve_the_entire_image(self):
        with tempfile.TemporaryDirectory() as tmp:
            frame = Path(tmp) / '95-deep-0001.png'
            for first in range(5):
                with self.subTest(first=first):
                    original = capture(first)
                    frame.write_bytes(original)
                    before = frame.stat()
                    pixels = contact_sheet.read_png(frame)
                    deep_record.compact(frame)
                    packed = frame.read_bytes()
                    self.assertEqual(packed[25], 2)
                    self.assertEqual(zlib.crc32(packed[12:29]), int.from_bytes(packed[29:33], 'big'))
                    self.assertEqual(zlib.crc32(packed[37:-16]), int.from_bytes(packed[-16:-12], 'big'))
                    self.assertEqual(contact_sheet.read_png(frame), pixels)
                    self.assertLess(len(packed), len(original))
                    self.assertEqual(frame.stat().st_mtime_ns, before.st_mtime_ns)
                    deep_record.compact(frame)
                    self.assertEqual(frame.read_bytes(), packed)

    def test_a_single_translucent_pixel_keeps_all_four_channels(self):
        with tempfile.TemporaryDirectory() as tmp:
            frame = Path(tmp) / '95-deep-0001.png'
            for first in range(5):
                original = capture(first, transparent=True)
                frame.write_bytes(original)
                deep_record.compact(frame)
                self.assertEqual(frame.read_bytes()[25], 6)
                self.assertEqual(zlib.decompress(frame.read_bytes()[41:-16]), zlib.decompress(original[41:-16]))

    def test_a_truncated_or_corrupt_capture_stays_untouched(self):
        with tempfile.TemporaryDirectory() as tmp:
            frame = Path(tmp) / '95-deep-0001.png'
            original = capture(0)
            for data in (original[:-1], original[:41] + b'X' + original[42:]):
                frame.write_bytes(data)
                deep_record.compact(frame)
                self.assertEqual(frame.read_bytes(), data)


class EventTests(unittest.TestCase):
    def test_damage_death_dimension_and_plan_are_coalesced_without_repeating_partial_lines(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            events = deep_record.Events(root)
            path = root/'actions.jsonl'
            path.write_text('{"action":"observe","observation":{"health":20,"dimension":"overworld"}}\n')
            self.assertEqual(events.poll(),set())
            with path.open('a') as f:
                f.write('{"action":"observe","observation":{"health":16,"dimension":"nether"}}\n{"action":"observe",')
            self.assertEqual(events.poll(),{'damage','dimension'})
            with path.open('a') as f:
                f.write('"observation":{"health":0,"dead":true}}\n')
            (root/'avatar-plan.jsonl').write_text('{"plan":["wait"]}\n')
            self.assertEqual(events.poll(),{'damage','death','decision'})
            self.assertEqual(events.poll(),set())

    def test_event_requests_a_frame_before_next_interval_and_preserves_outstanding_request(self):
        import json
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            request = root/'campaign-progress-view'
            status = root/'status'
            actions = root/'actions.jsonl'
            actions.write_text('{"action":"observe","observation":{"health":20}}\n')
            request.write_text('existing')
            ticks = []
            def tick(seconds):
                ticks.append(seconds)
                if len(ticks) == 1:
                    self.assertEqual(request.read_text(),'existing')
                    request.unlink()
                elif len(ticks) == 2:
                    self.assertEqual(request.read_text().strip(),'95-deep-0000')
                    request.unlink()
                    with actions.open('a') as f:
                        f.write('{"action":"observe","observation":{"health":6}}\n')
                else:
                    self.assertEqual(request.read_text().strip(),'95-deep-0001')
                    status.write_text('finished')
            with patch.object(deep_record,'PERIOD',12), patch.object(deep_record.time,'sleep',tick):
                self.assertEqual(deep_record.record(root),2)
            event = json.loads((root/'frame-events.jsonl').read_text())
            self.assertEqual((event['label'], event['events']), ('95-deep-0001',['damage']))
