"""Bounded native Dojo flipbooks used by collection, the owner view and the memo."""
from datetime import timedelta
import json
import os
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory

DRILL = re.compile(r'[a-z][a-z0-9_-]{0,31}')
DAY = re.compile(r'\d{4}-\d{2}-\d{2}')
FRAME = re.compile(r'frame-[0-9]{3}\.png')
MOMENTS = frozenset(('great-save', 'mushroom-cute', 'funny'))
KINDS = MOMENTS | frozenset(('best', 'fall', 'creeper', 'lava'))
MAX_FRAME = 4 * 1024 * 1024


def read_clip(folder):
    path = folder / 'clip.json'
    if folder.is_symlink() or path.is_symlink():
        return None
    try:
        with path.open('rb') as stream:
            payload = stream.read(65537)
        if len(payload) > 65536:
            return None
        row = json.loads(payload)
    except (OSError, ValueError):
        return None
    if not isinstance(row, dict) or not isinstance(row.get('frames'), list):
        return None
    frames = list(dict.fromkeys(name for name in row['frames'] if isinstance(name, str) and FRAME.fullmatch(name)))
    return {**row, 'frames': frames} if 0 < len(frames) <= 90 else None


def grade(row, kind):
    if not row:
        return -1, -1
    if kind == 'best':
        return row.get('level') or 0, row.get('score') or 0
    return row.get('rank') or 0, row.get('level') or 0


def keep_clip(source, destination, kind):
    row = read_clip(source)
    if not row:
        return
    previous = read_clip(destination)
    incoming = (grade(row, kind), bool(row.get('caption')))
    retained = (grade(previous, kind), bool(previous and previous.get('caption')))
    if incoming <= retained:
        return
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as temporary:
        pending = Path(temporary) / 'clip'
        pending.mkdir()
        frames = []
        for name in row['frames'][-12:]:
            frame = source / name
            if frame.is_symlink():
                continue
            try:
                with frame.open('rb') as stream:
                    pixels = stream.read(MAX_FRAME + 1)
            except FileNotFoundError:
                continue
            if len(pixels) <= MAX_FRAME and pixels.startswith(b'\x89PNG\r\n\x1a\n'):
                (pending / name).write_bytes(pixels)
                frames.append(name)
        if len(frames) < 3:
            return
        (pending / 'clip.json').write_text(json.dumps({**row, 'frames': frames}))
        previous = Path(temporary) / 'previous'
        if destination.exists():
            os.replace(destination, previous)
        try:
            os.replace(pending, destination)
        except OSError:
            if previous.exists():
                os.replace(previous, destination)
            raise


def import_native_clips(root, drill, report):
    if not DRILL.fullmatch(drill):
        return
    folder = root / drill
    keep_clip(report / 'best-clip', folder / 'best-clip', 'best')
    for day in (report / 'dojo-highlights').glob('*'):
        if not DAY.fullmatch(day.name) or not day.is_dir() or day.is_symlink():
            continue
        for kind in sorted(KINDS):
            target = folder / 'highlights' / day.name / kind
            keep_clip(day / kind, target, kind)
            if kind == 'best':
                keep_clip(day / kind, folder / 'best-clip', kind)


def prune_old_clips(folder, today, days=14):
    cutoff = (today - timedelta(days=days)).isoformat()
    for entry in (folder / 'highlights').glob('*'):
        if DAY.fullmatch(entry.name) and entry.name < cutoff and entry.is_dir() and not entry.is_symlink():
            shutil.rmtree(entry)


def highlight(root, key):
    match = re.fullmatch(r'dojo-([a-z][a-z0-9_-]{0,31})-(\d{4}-\d{2}-\d{2})-([a-z-]+)', key or '')
    if not match or match[3] not in KINDS:
        return None
    drill, day, kind = match.groups()
    folder = root / drill / 'highlights' / day / kind
    if folder.resolve() != folder:
        return None
    row = read_clip(folder)
    return {**row, 'drill': drill, 'day': day, 'kind': kind} if row else None


def reel(root, today, limit=3):
    """Mix records and witnessed mishaps, and skip duplicate attempts."""
    cutoff = (today - timedelta(days=6)).isoformat()
    entries = []
    for drill in root.glob('*'):
        if drill.is_symlink() or not DRILL.fullmatch(drill.name):
            continue
        for day in (drill / 'highlights').glob('*'):
            if day.is_symlink() or not DAY.fullmatch(day.name) or not cutoff <= day.name <= today.isoformat():
                continue
            for kind in KINDS:
                if clip := read_clip(day / kind):
                    entries.append({**clip, 'drill': drill.name, 'day': day.name, 'kind': kind})
    wins = sorted((row for row in entries if row['kind'] == 'best'), key=lambda row: (grade(row, 'best'), row['day']), reverse=True)
    moments = sorted((row for row in entries if row['kind'] in MOMENTS),
                     key=lambda row: (row['day'], row.get('at', ''), row['kind']), reverse=True)
    spills = sorted((row for row in entries if row['kind'] != 'best' and row['kind'] not in MOMENTS), key=lambda row: (grade(row, row['kind']), row['day']), reverse=True)
    ordered = moments[:1] + wins[:1] + spills[:1] + moments[1:] + wins[1:] + spills[1:]
    unique = {}
    for row in ordered:
        unique.setdefault((row['drill'], row.get('at') or row['day']), row)
    return list(unique.values())[:limit]
