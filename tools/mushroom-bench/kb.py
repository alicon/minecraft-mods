#!/usr/bin/env python3
"""Write decisions to the Mushroom QA knowledge store."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import time


DEFAULT_QA_HOME = Path.home() / 'Library/Application Support/MushroomQA'
REVISION = re.compile(r'[a-f0-9]{40}\Z')


def record_gate_permission(qa_home, path, receipt):
    candidate = receipt.get('candidate', '')
    base = receipt.get('base', '')
    host = receipt.get('host')
    if (receipt.get('version') != 1 or receipt.get('verdict') != 'PASS'
            or not REVISION.fullmatch(candidate) or not REVISION.fullmatch(base)
            or host not in ('mac', 'windows')):
        raise ValueError('The authorization must be a passing Java benchmark decision for exact revisions')
    if path.resolve() != qa_home / 'bench' / 'gates' / f'{candidate}.json':
        raise ValueError('The gate file path must match the candidate revision')

    store = qa_home / 'knowledge'
    store.mkdir(parents=True, exist_ok=True)
    with (store / 'knowledge.lock').open('a') as lock:
        deadline = time.monotonic() + 10
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise TimeoutError('The QA knowledge store remained busy')
                time.sleep(0.1)

        db = sqlite3.connect(store / 'knowledge.sqlite3', timeout=3)
        try:
            db.execute('PRAGMA journal_mode=WAL')
            with db:
                db.execute('''CREATE TABLE IF NOT EXISTS decision (
                    id INTEGER PRIMARY KEY, at TEXT, decision TEXT, why TEXT, supersedes INT
                )''')
                decision = f'Benchmark gate granted {candidate} permission against {base} on {host}'
                why = f'{receipt["reason"]}. Gate file {path}.'
                db.execute('''INSERT INTO decision (at, decision, why)
                    SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM decision WHERE decision = ?)''',
                           (receipt['at'], decision, why, decision))
        finally:
            db.close()


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    commands = parser.add_subparsers(dest='command', required=True)
    permission = commands.add_parser('record-gate-permission')
    permission.add_argument('--gate-file', type=Path, required=True)
    args = parser.parse_args()
    try:
        record_gate_permission(args.qa_home.resolve(), args.gate_file, json.load(sys.stdin))
    except (KeyError, OSError, TypeError, ValueError, sqlite3.Error) as error:
        print(f'QA knowledge: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
