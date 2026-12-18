"""Deep-dive mode recorder: ask the running trial's client for an in-game screenshot every PERIOD seconds.

It uses the trial's own `campaign-progress-view` request file, so frames land in
progress-screenshots/95-deep-NNNN.png. It never replaces a pending request, and stops once `status`
reaches a final state. The postmortem then tiles the frames into contact-sheet.png (contact_sheet.py).
Started by scripts/run-mushroom-java-survival.sh unless MUSHROOM_DEEP_DIVE=0.
"""
import json
import os
import stat
import struct
import sys
import time
import zlib
from contextlib import suppress
from pathlib import Path
from tempfile import NamedTemporaryFile

PERIOD = float(os.environ.get('MUSHROOM_DEEP_DIVE_PERIOD', '1.5'))
FINAL = ('finished', 'failed', 'passed', 'interrupted', 'blocked')


def finished(report):
    try:
        return (report / 'status').read_text().strip() in FINAL
    except OSError:
        return False


def opaque_rgb(raw, width, height):
    """Strip a constant opaque channel only when every filtered alpha sample proves it."""
    # The PNG predictors use the same channel to the left, above and above left.
    # An all-255 alpha plane therefore has a known residual for each row filter.
    full = bytes([255]) * width
    zero = bytes(width)
    left = bytes([255]) + zero[1:]
    first = (full, left, full, bytes([255]) + bytes([128]) * (width - 1), left)
    later = (full, left, zero, bytes([128]) + zero[1:], zero)
    stride = 4 * width + 1
    rgb = bytearray()
    for y in range(height):
        row = bytearray(raw[y * stride:(y + 1) * stride])
        if row[0] > 4 or row[4::4] != (later if y else first)[row[0]]:
            return None
        del row[4::4]
        rgb.extend(row)
    return rgb


def compact(frame):
    """Repack only Minecraft's complete single-data-chunk PNG, preserving every pixel."""
    temporary = None
    try:
        old = frame.lstat()
        if (not stat.S_ISREG(old.st_mode) or old.st_nlink != 1 or frame.parent.is_symlink()
                or not 4096 < old.st_size < 32 * 1024 ** 2):
            return
        # Native RGBA captures have an 8-byte signature, a 25-byte header,
        # one IDAT with a length and CRC, and a 12-byte end marker.
        data = frame.read_bytes()
        if (data[:16] != b'\x89PNG\r\n\x1a\n\0\0\0\rIHDR' or data[24:29] != bytes([8, 6, 0, 0, 0])
                or zlib.crc32(data[12:29]) != int.from_bytes(data[29:33], 'big')
                or data[37:41] != b'IDAT' or data[-12:] != b'\0\0\0\0IEND\xaeB`\x82'
                or int.from_bytes(data[33:37], 'big') != len(data) - 57
                or zlib.crc32(data[37:-16]) != int.from_bytes(data[-16:-12], 'big')):
            return
        width, height = struct.unpack('>II', data[16:24])
        size = (4 * width + 1) * height
        if not width or not height or size > 32 * 1024 ** 2:
            return
        decoder = zlib.decompressobj()
        raw = decoder.decompress(data[41:-16], size + 1)
        if not decoder.eof or decoder.unused_data or len(raw) != size:
            return
        rgb = opaque_rgb(raw, width, height)
        header = data[:33]
        if rgb is not None:
            raw = rgb
            ihdr = data[12:25] + bytes([2]) + data[26:29]
            header = data[:12] + ihdr + struct.pack('>I', zlib.crc32(ihdr))
        body = b'IDAT' + zlib.compress(raw)
        if len(body) >= len(data) - 53:  # Compare the IDAT type and payload only.
            return
        with NamedTemporaryFile(dir=frame.parent, delete=False) as out:
            temporary = Path(out.name)
            out.write(header + struct.pack('>I', len(body) - 4) + body
                      + struct.pack('>I', zlib.crc32(body)) + data[-12:])
        os.chmod(temporary, stat.S_IMODE(old.st_mode))
        os.utime(temporary, ns=(old.st_atime_ns, old.st_mtime_ns))
        current = frame.lstat()
        if os.path.samestat(old, current) and old.st_ctime_ns == current.st_ctime_ns:
            os.replace(temporary, frame)
    except (OSError, zlib.error, struct.error):
        pass  # Never stop recording or lose a frame for a storage optimization.
    finally:
        if temporary:
            with suppress(OSError):
                temporary.unlink(missing_ok=True)


class Events:
    """Read complete new trace records only. Coalesce simultaneous frame requests."""
    def __init__(self, report):
        self.report = report
        self.offsets = {}
        self.health = self.dimension = None
        self.dead = False

    def poll(self):
        triggers = set()
        for name in ('actions.jsonl', 'avatar-plan.jsonl', 'watcher.jsonl'):
            path = self.report / name
            if path.is_symlink():
                continue
            with suppress(OSError), path.open('rb') as stream:
                size = os.fstat(stream.fileno()).st_size
                offset = self.offsets.get(name, 0)
                if offset > size:
                    offset = 0
                stream.seek(max(offset, size - 256 * 1024))
                while stream.tell() < size:
                    line = stream.readline(256 * 1024)
                    if not line.endswith(b'\n'):
                        break
                    self.offsets[name] = stream.tell()
                    with suppress(ValueError, TypeError, AttributeError):
                        row = json.loads(line)
                        if name != 'actions.jsonl':
                            if name == 'avatar-plan.jsonl' or row.get('take_wheel') or row.get('_skill_calls'):
                                triggers.add('decision')
                            continue
                        if row.get('action') != 'observe':
                            continue
                        player = row.get('observation') or {}
                        health = player.get('health')
                        if isinstance(health, (int, float)):
                            if self.health is not None and health < self.health:
                                triggers.add('damage')
                            self.health = health
                            dead = health <= 0 or player.get('dead')
                            if dead and not self.dead:
                                triggers.add('death')
                            self.dead = dead
                        dimension = player.get('dimension')
                        if dimension:
                            if self.dimension and self.dimension != dimension:
                                triggers.add('dimension')
                            self.dimension = dimension
        return triggers


def record(report):
    request = report / 'campaign-progress-view'
    (report / 'deep-dive-recording').write_text(f'{os.getpid()}\n')
    count = 0
    previous = None
    events = Events(report)
    pending = set()
    next_frame = 0
    while report.is_dir() and not finished(report):
        started = time.monotonic()
        pending.update(events.poll())
        if (pending or started >= next_frame) and not request.exists():
            label = f'95-deep-{count:04d}'
            frame = report / 'progress-screenshots' / (label + '.png')
            fresh = not frame.exists()
            temporary = report / f'.{label}'
            temporary.write_text(label + '\n')
            try:
                os.link(temporary, request)
                count += 1
                next_frame = started + PERIOD
                if pending:
                    with suppress(OSError), (report / 'frame-events.jsonl').open('a') as stream:
                        stream.write(json.dumps(dict(label=label, requested=time.time(), events=sorted(pending))) + '\n')
                    pending.clear()
                # Use the interval after posting a new request. Keep capture off the game thread.
                if previous:
                    compact(previous)
                previous = frame if fresh else None
            except FileExistsError:
                pass
            finally:
                temporary.unlink(missing_ok=True)
        time.sleep(min(0.25, PERIOD))
    return count


if __name__ == '__main__':
    print(record(Path(sys.argv[1])))
