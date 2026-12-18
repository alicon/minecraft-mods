"""Deep-dive mode: tile evenly spaced frames from a trial into one contact-sheet PNG.

Pure Python (zlib only), so every QA host builds the same sheet without image libraries. A reviewer,
human or agent, opens one picture and sees the whole run: lit or dark, stuck or moving, what is on screen.
"""

from __future__ import annotations

from pathlib import Path
import struct
from tempfile import NamedTemporaryFile
import zlib

FRAMES = 12
COLUMNS = 4
CELL_WIDTH = 427
SHEET_NAME = 'contact-sheet.png'


def _paeth(a, b, c):
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    return a if pa <= pb and pa <= pc else b if pb <= pc else c


def frame_data(path):
    """Validate the native PNG and inflate its scanlines without reconstructing every pixel."""
    data = Path(path).read_bytes()
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('not a PNG')
    position, chunks, header = 8, [], None
    while True:
        if position + 12 > len(data):
            raise ValueError('incomplete PNG chunk')
        length, kind = struct.unpack_from('>I4s', data, position)
        end = position + 8 + length
        if end + 4 > len(data) or zlib.crc32(data[position + 4:end]) != struct.unpack_from('>I', data, end)[0]:
            raise ValueError('damaged PNG chunk')
        body = data[position + 8:end]
        if kind == b'IHDR':
            if position != 8 or length != 13:
                raise ValueError('invalid PNG header')
            header = struct.unpack('>IIBBBBB', body)
        elif kind == b'IDAT':
            chunks.append(body)
        elif kind == b'IEND':
            if length or end + 4 != len(data) or not header or not chunks:
                raise ValueError('invalid PNG ending')
            break
        position = end + 4
    width, height, depth, color, compression, filters, interlace = header
    if not width or not height or depth != 8 or color not in (2, 6) or compression or filters or interlace:
        raise ValueError('unsupported PNG layout')
    channels = 4 if color == 6 else 3
    stride = width * channels
    size = height * (stride + 1)
    if size > 128 * 1024 * 1024:
        raise ValueError('oversized gameplay frame')
    decoder = zlib.decompressobj()
    try:
        raw = decoder.decompress(b''.join(chunks), size + 1)
    except zlib.error as error:
        raise ValueError('damaged PNG data') from error
    if len(raw) != size or not decoder.eof or decoder.unused_data or max(raw[::stride + 1]) > 4:
        raise ValueError('invalid PNG scanlines')
    return width, height, channels, raw


def read_png(path):
    """Return (width, height, rows of RGB bytes) for an 8-bit, non-interlaced RGB or RGBA PNG."""
    width, height, channels, raw = frame_data(path)
    stride = width * channels
    rows, previous = [], bytearray(stride)
    for y in range(height):
        start = y * (stride + 1)
        kind, line = raw[start], bytearray(raw[start + 1:start + 1 + stride])
        for i in range(stride):
            left = line[i - channels] if i >= channels else 0
            up = previous[i]
            corner = previous[i - channels] if i >= channels else 0
            if kind == 1:
                line[i] = (line[i] + left) & 255
            elif kind == 2:
                line[i] = (line[i] + up) & 255
            elif kind == 3:
                line[i] = (line[i] + ((left + up) >> 1)) & 255
            elif kind == 4:
                line[i] = (line[i] + _paeth(left, up, corner)) & 255
        previous = line
        rows.append(bytes(line) if channels == 3 else bytes(b for p in range(width) for b in line[p * 4:p * 4 + 3]))
    return width, height, rows


def write_png(path, width, height, rows):
    raw = b''.join(b'\x00' + row for row in rows)
    def chunk(kind, body):
        return struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body) & 0xffffffff)
    Path(path).write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
                           + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b''))


def pick_frames(frames, count=FRAMES):
    frames = sorted(frames)
    if len(frames) <= count:
        return frames
    return [frames[round(k * (len(frames) - 1) / (count - 1))] for k in range(count)]


def build(run_dir, frames_dir='progress-screenshots', prefix='95-deep', out_name=SHEET_NAME):
    """Write run_dir/contact-sheet.png from evenly spaced frames; return its path, or None without frames."""
    run_dir = Path(run_dir)
    folder = run_dir / frames_dir
    frames = [p for p in folder.glob(f'{prefix}-*.png')] if folder.is_dir() else []
    picks = pick_frames(frames)
    if not picks:
        return None
    cells = []
    for path in picks:
        try:
            cells.append(read_png(path))
        except (ValueError, OSError, zlib.error, struct.error):
            continue
    if not cells:
        return None
    width, height, _ = cells[0]
    cell_w = min(CELL_WIDTH, width)
    cell_h = max(1, round(height * cell_w / width))
    rows_n = (len(cells) + COLUMNS - 1) // COLUMNS
    sheet = [bytearray(cell_w * COLUMNS * 3) for _ in range(cell_h * rows_n)]
    for index, (w, h, rows) in enumerate(cells):
        top, left = (index // COLUMNS) * cell_h, (index % COLUMNS) * cell_w * 3
        xs = [min(w - 1, x * w // cell_w) * 3 for x in range(cell_w)]
        for y in range(cell_h):
            source = rows[min(h - 1, y * h // cell_h)]
            target = sheet[top + y]
            for x, sx in enumerate(xs):
                target[left + x * 3:left + x * 3 + 3] = source[sx:sx + 3]
        # A thin yellow rule marks each cell's top edge so cells read apart in dark runs.
        for x in range(cell_w):
            sheet[top][left + x * 3:left + x * 3 + 3] = b'\xff\xd0\x00'
    out = run_dir / out_name
    with NamedTemporaryFile(dir=run_dir, prefix=f'.{out_name}-', delete=False) as temporary:
        pending = Path(temporary.name)
    try:
        write_png(pending, cell_w * COLUMNS, cell_h * rows_n, [bytes(r) for r in sheet])
        pending.replace(out)
    finally:
        pending.unlink(missing_ok=True)
    return out
