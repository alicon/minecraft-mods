import ctypes
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib


def clone_id(path):
    # Darwin getattrlist with ATTR_CMNEXT_CLONEID and FSOPT_ATTR_CMN_EXTENDED.
    args = struct.pack('=HH5I', 5, 0, 0, 0, 0, 0, 0x100)
    buf = ctypes.create_string_buffer(256)
    if ctypes.CDLL(None).getattrlist(os.fsencode(path), args, buf, len(buf), 0x20):
        return None
    return struct.unpack_from('=IQ', buf.raw)[1] or None


@unittest.skipUnless(sys.platform == 'darwin', 'The contact sheet renderer uses AppKit')
class ContactSheetTests(unittest.TestCase):
    def test_two_readers_share_only_matching_sheets(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            binary = root / 'contact_sheet'
            subprocess.run(['/usr/bin/swiftc', str(Path(__file__).with_name('contact_sheet.swift')), '-o', binary],
                           check=True)
            first, second = [root / viewer / 'sheets' / 'sample.png' for viewer in ('tight-loop', 'deep-record')]
            for path in (first, second):
                path.parent.mkdir(parents=True)

            # A single black pixel. Changing just the frame label must change the output.
            def chunk(key, data):
                return struct.pack('>I', len(data)) + key + data + struct.pack('>I', zlib.crc32(key + data))

            def draw(out, label):
                image = root / f'95-deep-{label}.png'
                image.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0))
                                  + chunk(b'IDAT', zlib.compress(bytes(4))) + chunk(b'IEND', b''))
                subprocess.run([binary, out, '1', '160', image], check=True)
                return out.read_bytes()

            original = draw(first, '001')
            # The black backing makes the composite opaque. Keep the label in an 8-bit RGB PNG.
            self.assertEqual(struct.unpack_from('>IIBB', original, 16), (160, 160, 8, 2))
            self.assertEqual(draw(second, '001'), original)
            self.assertFalse(first.samefile(second))
            if clone_id(first) is not None:
                self.assertEqual(clone_id(first), clone_id(second))
            changed = draw(second, '002')
            self.assertNotEqual(changed, original)
            self.assertEqual(first.read_bytes(), original)
            self.assertEqual(draw(first, '002'), changed)
            self.assertFalse(first.samefile(second))
            self.assertEqual(list(second.parent.iterdir()), [second])
            if clone_id(second) is not None:
                self.assertEqual(clone_id(first), clone_id(second))
            # A symlink with matching bytes is never a source for a shared sheet.
            other = root / 'other.png'
            first.rename(other)
            first.symlink_to(other)
            self.assertEqual(draw(second, '002'), changed)
            self.assertFalse(second.is_symlink())
            if clone_id(other) is not None:
                self.assertNotEqual(clone_id(other), clone_id(second))
            self.assertEqual(other.read_bytes(), changed)
