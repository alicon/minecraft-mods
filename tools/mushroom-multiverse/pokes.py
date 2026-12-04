"""Durable owner pokes and their evidence in the shared QA knowledge store."""

import base64
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from hashlib import sha256
import json
import re
import sqlite3
from urllib.parse import urlsplit
from uuid import UUID

from control import ControlError


MAX_IMAGE = 2 * 1024 * 1024
MAX_REQUEST = 4 * ((MAX_IMAGE + 2) // 3) + 16384
KINDS = {'ignored-own-decision', 'wrong-tool', 'oblivious-to-danger', 'starving', 'looping', 'stuck', 'lost-the-dog'}
TRANSITIONS = {'received': 'classified', 'classified': 'action', 'action': 'measured'}
SCHEMA = """
CREATE TABLE IF NOT EXISTS poke_asset (
    sha256 TEXT PRIMARY KEY, mime TEXT NOT NULL, image BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS poke (
    id TEXT PRIMARY KEY, text TEXT NOT NULL, record TEXT, asset TEXT REFERENCES poke_asset(sha256),
    payload_digest TEXT NOT NULL, source TEXT NOT NULL, received_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, status TEXT NOT NULL, kind TEXT, action TEXT, measured TEXT
);
CREATE INDEX IF NOT EXISTS poke_kind_received ON poke(kind, received_at);
"""


def now():
    return datetime.now(timezone.utc).isoformat()


def identifier(value):
    if not isinstance(value, str):
        raise ControlError('Give this poke a stable request ID.')
    try:
        return str(UUID(value))
    except ValueError:
        raise ControlError('Give this poke a valid request UUID.') from None


@contextmanager
def database(home):
    path = home / 'knowledge/knowledge.sqlite3'
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path, timeout=5)) as db:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        db.executescript(SCHEMA)
        with db:
            yield db


def image_asset(value):
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) != {'mime', 'data'}:
        raise ControlError('Attach an image with its MIME type and base64 data.')
    mime, data = value['mime'], value['data']
    if mime not in ('image/jpeg', 'image/png') or not isinstance(data, str) or len(data) > MAX_REQUEST:
        raise ControlError('Attach a PNG or JPEG at most 2 MiB.')
    try:
        raw = base64.b64decode(data, validate=True)
    except ValueError:
        raise ControlError('The attached image is invalid.') from None
    if mime == 'image/png':
        valid = raw.startswith(b'\x89PNG\r\n\x1a\n') and raw.endswith(b'IEND\xaeB\x60\x82')
    else:
        valid = raw.startswith(b'\xff\xd8\xff') and raw.endswith(b'\xff\xd9')
    if not valid or len(raw) > MAX_IMAGE:
        raise ControlError('The attached image is invalid or exceeds 2 MiB.')
    return (sha256(raw).hexdigest(), mime, raw)


def public(row):
    result = dict(row)
    result.pop('payload_digest')
    digest = result.pop('asset')
    result['image'] = f'api/control/poke-image?id={result["id"]}' if digest else None
    for field in ('action', 'measured'):
        if result[field]:
            result[field] = json.loads(result[field])
    return result


def submit(home, payload, source, record_exists):
    if not isinstance(payload, dict) or set(payload) - {'id', 'text', 'record', 'image'}:
        raise ControlError('Invalid owner poke fields.')
    key = identifier(payload.get('id'))
    text, record = payload.get('text'), payload.get('record')
    if not isinstance(text, str) or not 1 <= len(text.strip()) <= 4000 or '\x00' in text:
        raise ControlError('Enter a poke of 1 to 4,000 characters.')
    text = text.strip()
    if record is not None and (not isinstance(record, str) or not 1 <= len(record) <= 240):
        raise ControlError('Invalid evidence record.')
    asset = image_asset(payload.get('image'))
    image_hash = asset[0] if asset else None
    digest = sha256(json.dumps([text, record, image_hash], ensure_ascii=False).encode()).hexdigest()
    with database(home) as db:
        db.execute('BEGIN IMMEDIATE')
        row = db.execute('SELECT * FROM poke WHERE id = ?', (key,)).fetchone()
        if row:
            if row['payload_digest'] != digest:
                raise ControlError('This request ID already belongs to a different poke.', 409)
            return public(row)
        if record is not None and not record_exists(record):
            raise ControlError('The evidence record is unavailable.', 404)
        if asset:
            db.execute('INSERT OR IGNORE INTO poke_asset VALUES (?, ?, ?)', asset)
        stamp = now()
        db.execute("""INSERT INTO poke (id, text, record, asset, payload_digest, source, received_at, updated_at, status)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'received')""",
                   (key, text, record, image_hash, digest, source, stamp, stamp))
        return public(db.execute('SELECT * FROM poke WHERE id = ?', (key,)).fetchone())


def listing(home, request_id=None):
    with database(home) as db:
        if request_id is not None:
            row = db.execute('SELECT * FROM poke WHERE id = ?', (identifier(request_id),)).fetchone()
            if row is None:
                raise ControlError('Poke unavailable.', 404)
            return public(row)
        rows = db.execute('SELECT * FROM poke ORDER BY received_at DESC, id DESC LIMIT 100')
        return {'items': [public(row) for row in rows]}


def asset(home, request_id):
    with database(home) as db:
        row = db.execute("""SELECT mime, image FROM poke_asset a JOIN poke p ON p.asset=a.sha256 WHERE p.id=?""",
                         (identifier(request_id),)).fetchone()
    if row is None:
        raise ControlError('Poke image unavailable.', 404)
    return row['mime'], row['image']


def linked_evidence(value, *, measured=False):
    fields = {'text', 'url', 'gated_revision'} if measured else {'text', 'url'}
    if not isinstance(value, dict) or set(value) - fields or not {'text', 'url'} <= value.keys():
        raise ControlError('Include an outcome summary and its evidence link.')
    text, url = value['text'], value['url']
    if not isinstance(text, str) or not text.strip() or len(text) > 500:
        raise ControlError('Include an outcome summary of at most 500 characters.')
    if not isinstance(url, str) or len(url) > 700 or any(char.isspace() for char in url):
        raise ControlError('Include a valid HTTPS evidence link.')
    parsed = urlsplit(url)
    if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password:
        raise ControlError('Include a valid HTTPS evidence link.')
    evidence = {'text': text.strip(), 'url': url}
    if 'gated_revision' in value:
        revision = value['gated_revision']
        if not isinstance(revision, str) or not re.fullmatch(r'[a-f0-9]{40}', revision):
            raise ControlError('A measured gated revision must be an exact commit SHA.')
        evidence['gated_revision'] = revision
    return json.dumps(evidence, ensure_ascii=False, sort_keys=True)


def advance(home, payload):
    if not isinstance(payload, dict) or set(payload) != {'id', 'status', 'evidence'}:
        raise ControlError('Provide the poke ID, next status and evidence.')
    key = identifier(payload['id'])
    status, evidence = payload['status'], payload['evidence']
    if status == 'classified':
        if not isinstance(evidence, str) or (evidence not in KINDS and not re.fullmatch(r'other:[a-z][a-z0-9-]{0,35}', evidence)):
            raise ControlError('Use a known observer kind or other:<name>.')
        field = 'kind'
    elif status in ('action', 'measured'):
        field = status
        evidence = linked_evidence(evidence, measured=status == 'measured')
    else:
        raise ControlError('Unknown poke status.')
    with database(home) as db:
        db.execute('BEGIN IMMEDIATE')
        row = db.execute('SELECT * FROM poke WHERE id=?', (key,)).fetchone()
        if row is None:
            raise ControlError('Poke unavailable.', 404)
        if row['status'] == status and row[field] == evidence:
            return public(row)
        if TRANSITIONS.get(row['status']) != status:
            raise ControlError('Apply the next poke status once.', 409)
        db.execute(f'UPDATE poke SET status=?, {field}=?, updated_at=? WHERE id=?',
                   (status, evidence, now(), key))
        return public(db.execute('SELECT * FROM poke WHERE id=?', (key,)).fetchone())
