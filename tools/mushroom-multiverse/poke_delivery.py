"""Deliver Multiverse owner pokes to the existing implementer queue."""

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import tempfile
from uuid import UUID, uuid4

import pokes


WINDOW = timedelta(days=7)
KIND_RULES = (
    ('starving', r'\b(starv\w*|hungr\w*|hunger|won.t eat|not eating)\b'),
    ('lost-the-dog', r'\b(lost|left|forgot|abandon\w*)\b.{0,45}\b(dog|mushroom)\b'),
    ('wrong-tool', r'\b(wrong tool|wrong weapon|unarmed)\b'),
    ('ignored-own-decision', r'\b(ignor\w*|drop\w*)\b.{0,45}\b(advi[cs]e|decision|plan)\b'),
    ('oblivious-to-danger', r'\b(ignor\w*|walk\w*|run\w*|fight\w*)\b.{0,40}\b(lava|danger|creeper)\b'),
    ('other:crab-walk', r'\b(crab[- ]walk\w*|walks? (like a crab|sideways))\b'),
    ('looping', r'\b(loop\w*|repeat\w*|same thing|circles)\b'),
    ('stuck', r'\b(stuck|can.t move|won.t move|stationary)\b'),
)
SCHEMA = """
CREATE TABLE IF NOT EXISTS poke_relay (
    id TEXT PRIMARY KEY REFERENCES poke(id), queued_at TEXT NOT NULL
);
"""


def classify(text):
    for kind, pattern in KIND_RULES:
        if re.search(pattern, text, re.IGNORECASE):
            return kind
    return 'other:owner-feedback'


@contextmanager
def file_lock(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('a') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def read_optional(path):
    try:
        data = json.loads(path.read_text())
    except FileNotFoundError:
        return {}
    if not isinstance(data, dict):
        raise ValueError(f'Invalid configuration in {path.name}')
    return data


def atomic_json(path, data):
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as output:
        pending = Path(output.name)
        try:
            json.dump(data, output, indent=2)
            output.write('\n')
            output.flush()
            os.replace(pending, path)
        finally:
            pending.unlink(missing_ok=True)


def relay_message(row):
    parts = [f'[User poke via authenticated Mushroom Multiverse] Poke {row["id"]}. Kind {row["kind"]}.']
    if row['record']:
        parts.append(f'Attached evidence record {row["record"]}.')
    if row['image']:
        parts.append(f'Owner photo https://mushroommultiverse.com/{row["image"]}')
    parts.append('Update this poke through Multiverse MCP when action or a measured result is available.')
    parts.append(f'Owner’s text\n{row["text"]}')
    return '\n\n'.join(parts)


def send_to_implementer(thread, message):
    cli = shutil.which('codex') or Path(
        '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex')
    subprocess.run([str(cli), 'queue', '--thread', thread, '--message', message],
                   check=True, capture_output=True, timeout=15)


def relay_one(home, thread, send=send_to_implementer):
    with file_lock(home / 'knowledge/poke-relay.lock'):
        with pokes.database(home) as db:
            db.executescript(SCHEMA)
            row = db.execute("""SELECT p.* FROM poke p LEFT JOIN poke_relay r ON r.id = p.id
                WHERE r.id IS NULL ORDER BY p.received_at, p.id LIMIT 1""").fetchone()
        if row is None:
            return None
        item = pokes.public(row)
        if item['status'] == 'received':
            item = pokes.advance(home, {'id': item['id'], 'status': 'classified', 'evidence': classify(item['text'])})
        send(thread, relay_message(item))
        with pokes.database(home) as db:
            db.execute('INSERT INTO poke_relay VALUES (?, ?)', (item['id'], pokes.now()))
        return item


def recurrence_after_fix(home, measured, groups, covered):
    triggers = {}
    promotion = read_optional(home / 'releases/production-mac-java.json')
    revision = promotion.get('revision')
    if not isinstance(revision, str) or not re.fullmatch(r'[a-f0-9]{40}', revision):
        return triggers
    gate = read_optional(home / 'bench/gates' / f'{revision}.json')
    mac = gate.get('hosts', {}).get('mac', {}) if gate.get('version') == 2 else gate
    if mac.get('verdict') != 'PASS' or mac.get('candidate') != revision or mac.get('host') != 'mac':
        return triggers
    for row in measured:
        if json.loads(row['measured']).get('gated_revision') != revision:
            continue
        kind = row['kind']
        key = f'owner-poke-after-fix:{kind}:{revision}'
        if key in covered or kind in triggers:
            continue
        new = [item['id'] for item in groups.get(kind, ())
               if item['received_at'] > max(row['updated_at'], promotion.get('at', ''))]
        if new:
            triggers[kind] = {'kind': 'owner-poke-after-gated-fix', 'key': key, 'poke_kind': kind,
                              'gated_revision': revision, 'poke_ids': new[-5:]}
    return triggers


def request_review(home, at):
    knowledge = home / 'knowledge'
    pending = knowledge / 'convergence-request.json'
    last = knowledge / 'convergence-last-review.json'
    with file_lock(knowledge / 'knowledge.lock'):
        if pending.is_file():
            return None
        previous = read_optional(last)
        covered = set(previous.get('covered_triggers', []))
        cutoff = (at - WINDOW).isoformat()
        with pokes.database(home) as db:
            groups = {}
            for row in db.execute("""SELECT id, kind, received_at FROM poke
                WHERE kind IS NOT NULL AND received_at BETWEEN ? AND ? ORDER BY received_at,id""",
                                  (cutoff, at.isoformat())):
                groups.setdefault(row['kind'], []).append(row)
            measured = db.execute("""SELECT kind, measured, updated_at FROM poke
                WHERE status = 'measured' AND measured IS NOT NULL ORDER BY updated_at DESC""").fetchall()
        post_fix = recurrence_after_fix(home, measured, groups, covered)
        triggers = list(post_fix.values())
        for kind, rows in groups.items():
            if kind in post_fix:
                continue
            prefix = f'owner-poke:{kind}:'
            if any(value.startswith(prefix) for value in covered):
                rows = [row for row in rows if row['received_at'] > previous['finished_at']]
            if len(rows) >= 3:
                triggers.append({'kind': 'owner-poke-recurrence', 'key': prefix + rows[0]['id'],
                                 'poke_kind': kind, 'count': len(rows), 'window_days': WINDOW.days,
                                 'poke_ids': [row['id'] for row in rows[-5:]]})
        if not triggers:
            return None
        request = {'version': 1, 'id': str(uuid4()), 'requested_at': at.isoformat(), 'triggers': triggers}
        atomic_json(pending, request)
        return request


def run_delivery(home, stop):
    """Run alongside the authenticated Multiverse server using the saved inbox."""
    while not stop.is_set():
        try:
            config = read_optional(home / 'knowledge/poke-routing.json')
            if thread := config.get('implementer_thread'):
                relay_one(home, str(UUID(thread)))
                request_review(home, datetime.now(timezone.utc))
        except (OSError, sqlite3.Error, ValueError, subprocess.SubprocessError) as error:
            # The durable row stays ready for retry. Never log owner text from CLI arguments.
            print(f'Owner poke delivery pending ({type(error).__name__}).', flush=True)
        stop.wait(15)
