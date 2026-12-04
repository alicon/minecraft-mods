"""Store and query the Mushroom QA failure backfill."""

import argparse
from collections import Counter
from contextlib import closing, contextmanager
import fcntl
import json
from pathlib import Path
import sqlite3
import sys
import time

from history import Run, historical_reports
from results import OUTCOMES, normalize_category


DEFAULT_DATABASE = (Path.home() / 'Library/Application Support/MushroomQA'
                    / 'knowledge/knowledge.sqlite3')

SCHEMA = """
CREATE TABLE IF NOT EXISTS run (
    id TEXT PRIMARY KEY, revision TEXT, segment TEXT, fixture TEXT, source TEXT,
    outcome TEXT, category TEXT, report TEXT, tick_rate INT, finished_at TEXT
);
CREATE TABLE IF NOT EXISTS category (
    key TEXT PRIMARY KEY, example TEXT, first_seen TEXT, segment TEXT,
    kind TEXT, replay_fixture TEXT, status TEXT, fix_attempts INT DEFAULT 0, notes TEXT
);
CREATE INDEX IF NOT EXISTS run_category ON run(category);
"""

CATEGORY_KIND = {'fail-bot': 'bot', 'fail-mushroom': 'mushroom', 'fail-harness': 'harness'}


@contextmanager
def writer(database, timeout=5):
    database.parent.mkdir(parents=True, exist_ok=True)
    with database.with_suffix('.lock').open('a') as lock:
        deadline = time.monotonic() + timeout
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise TimeoutError(f'Knowledge writer lock held: {lock.name}') from None
                time.sleep(0.1)
        with closing(sqlite3.connect(database, timeout=timeout)) as connection:
            connection.execute('PRAGMA journal_mode=WAL')
            connection.executescript(SCHEMA)
            with connection:
                yield connection


def benchmark_runs(path):
    result = json.loads(path.read_text(encoding='utf-8'))
    revision = result['revision']
    attempt = result['run_id']
    finished = result['finished_at']
    if not finished:
        raise ValueError(f'Benchmark attempt is incomplete: {path}')
    for segment, summary in result['segments'].items():
        for row in summary['runs']:
            fixture = row['fixture']
            outcome = row['outcome']
            if outcome not in OUTCOMES:
                raise ValueError(f'Unknown benchmark outcome: {outcome}')
            example = row.get('category') if outcome != 'pass' else None
            yield 'bench', Run(
                f'bench:{revision}:{attempt}:{segment}:{fixture}', revision, segment, fixture,
                'bench', outcome, normalize_category(example) if example else None,
                row['report'], result['tick_rate'], row.get('finished_at') or finished, example,
            )


def insert_run(db, run):
    inserted = db.execute("""
        INSERT INTO run (id, revision, segment, fixture, source, outcome, category,
                         report, tick_rate, finished_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
        """, (run.id, run.revision, run.segment, run.fixture, run.source, run.outcome,
              run.category, run.report, run.tick_rate, run.finished_at)).rowcount
    if inserted and run.category:
        db.execute("""
            INSERT INTO category (key, example, first_seen, segment, kind, status)
            VALUES (?, ?, ?, ?, ?, 'open')
            ON CONFLICT(key) DO UPDATE SET example = excluded.example,
                first_seen = excluded.first_seen, segment = excluded.segment
            WHERE excluded.first_seen IS NOT NULL AND
                (category.first_seen IS NULL OR excluded.first_seen < category.first_seen)
            """, (run.category, run.example, run.finished_at, run.segment, CATEGORY_KIND.get(run.outcome)))
    return inserted


def ingest(database, records):
    counts = {}
    with writer(database) as db:
        for platform, run in records:
            summary = counts.setdefault(platform, Counter())
            summary['seen'] += 1
            if run is None:
                summary['skipped'] += 1
                continue
            summary['terminal'] += 1
            summary['categorized'] += bool(run.category)
            summary[run.outcome] += 1
            summary['inserted' if insert_run(db, run) else 'duplicates'] += 1
    return counts


def categories(database, source, limit):
    scopes = {'historical': ('pool', 'manual'), 'bench': ('bench',),
              'all': ('pool', 'manual', 'bench')}
    selected = scopes[source]
    placeholders = ','.join('?' for _ in selected)
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        counts = db.execute(f"""
            SELECT category, COUNT(*),
                   SUM(outcome = 'fail-bot'), SUM(outcome = 'fail-harness'),
                   SUM(outcome = 'fail-mushroom'), SUM(outcome = 'timeout'),
                   SUM(outcome = 'fail-unclassified')
            FROM run WHERE source IN ({placeholders}) AND category IS NOT NULL
            GROUP BY category ORDER BY COUNT(*) DESC, category LIMIT ?
            """, (*selected, limit)).fetchall()
    lines = ['| Category | Runs | Bot | Harness | Mushroom | Timeout | Unclassified |',
             '| --- | ---: | ---: | ---: | ---: | ---: | ---: |']
    return '\n'.join(lines + [
        '| ' + ' | '.join(str(field).replace('|', r'\|') for field in row) + ' |'
        for row in counts
    ])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, default=DEFAULT_DATABASE)
    commands = parser.add_subparsers(dest='command', required=True)
    reports = commands.add_parser('ingest-reports', help='ingest Mac reports and a Windows snapshot')
    reports.add_argument('paths', type=Path, nargs='+')
    benchmark = commands.add_parser('ingest-bench', help='ingest a completed benchmark result')
    benchmark.add_argument('path', type=Path)
    query = commands.add_parser('categories', help='print failure counts in Markdown')
    query.add_argument('--source', choices=('historical', 'bench', 'all'), default='historical')
    query.add_argument('--limit', type=int, default=15)
    args = parser.parse_args()
    try:
        if args.command == 'categories':
            if args.limit < 1:
                raise ValueError('--limit must be positive')
            print(categories(args.database, args.source, args.limit))
        else:
            if args.command == 'ingest-reports':
                records = [record for path in args.paths for record in historical_reports(path)]
            else:
                records = list(benchmark_runs(args.path))
            print(json.dumps(ingest(args.database, records), indent=2, sort_keys=True))
    except (KeyError, OSError, sqlite3.Error, ValueError) as error:
        print(f'Knowledge database: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
