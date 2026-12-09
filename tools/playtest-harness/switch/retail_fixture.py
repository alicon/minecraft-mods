"""Prepare an independently identifiable disposable copy of the retail lead fixture."""

from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO
from pathlib import PurePosixPath
import re
from struct import pack, unpack_from
from zipfile import ZIP_DEFLATED, ZipFile


RUN_ID = re.compile(r"supervised-retail-lead-rejoin-\d{8}T\d{12}Z")
LEVEL_NAME = b"\x08\x09\x00LevelName"
LAST_PLAYED = b"\x04\x0a\x00LastPlayed"


def title_for(run):
    if not RUN_ID.fullmatch(run):
        raise ValueError("Invalid retail run ID")
    return f"Mushroom QA {int.from_bytes(sha256(run.encode()).digest()[:4], 'little'):010d}"


def prepare_level(level, original, title, run):
    version, length = unpack_from("<II", level)
    encoded = original.encode()
    field = LEVEL_NAME + pack("<H", len(encoded)) + encoded
    if length != len(level) - 8 or level[8:].count(field) != 1:
        raise ValueError("The retail fixture has an unexpected level name record")
    renamed = title.encode()
    changed = level[8:].replace(field, LEVEL_NAME + pack("<H", len(renamed)) + renamed, 1)
    if changed.count(LAST_PLAYED) != 1:
        raise ValueError("The retail fixture has an unexpected last-played record")
    position = changed.index(LAST_PLAYED) + len(LAST_PLAYED)
    played = datetime.strptime(run.rsplit('-', 1)[1], '%Y%m%dT%H%M%S%fZ').replace(tzinfo=timezone.utc)
    changed = changed[:position] + pack('<q', int(played.timestamp())) + changed[position + 8:]
    return pack("<II", version, len(changed)) + changed


def copy_fixture(archive, digest, run):
    """Pin the behavior packs and give the disposable copy a recent listing entry."""
    if sha256(archive).hexdigest() != digest:
        raise ValueError("The retail fixture SHA-256 differs from its registration")
    title = title_for(run)
    result = BytesIO()
    with ZipFile(BytesIO(archive)) as source, ZipFile(result, 'w', compression=ZIP_DEFLATED) as target:
        names = source.namelist()
        if len({name.casefold() for name in names}) != len(names):
            raise ValueError("The fixture contains duplicate archive paths")
        original = source.read('levelname.txt').decode('utf-8').strip()
        for name in names:
            path = PurePosixPath(name)
            if path.is_absolute() or '..' in path.parts or ':' in name or '\\' in name:
                raise ValueError("The fixture contains an invalid archive path")
            if name.endswith('/'):
                continue
            content = source.read(name)
            if name == 'level.dat':
                content = prepare_level(content, original, title, run)
            elif name == 'levelname.txt':
                content = title.encode()
            target.writestr(name, content)
    return title, result.getvalue()
