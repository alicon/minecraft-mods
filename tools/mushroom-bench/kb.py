"""Store Mushroom QA failure history and benchmark decisions."""

import argparse
from collections import Counter
from contextlib import closing, contextmanager
from dataclasses import replace
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import time

import bet_queue
import fix_attempts
import thermostat
from fixtures import now, read_json, sha256
from history import Run, historical_reports, mac_report
from information_value import SCHEMA as INFORMATION_SCHEMA
from replay import freeze_replay, run_replay
from results import OUTCOMES, normalize_category


DEFAULT_QA_HOME = Path.home() / 'Library/Application Support/MushroomQA'
KNOWLEDGE_DATABASE = Path('knowledge/knowledge.sqlite3')
SCENARIO_CATALOG = Path(__file__).resolve().parents[1] / 'mushroom-multiverse/scenarios.json'
REVISION = re.compile(r'[a-f0-9]{40}\Z')
BENCHMARK_SOURCES = ('bench', 'bench-linux')

from postmortem_metrics import SCHEMA as POSTMORTEM_SCHEMA, inspect_trial, store

SCHEMA = """
CREATE TABLE IF NOT EXISTS run (
    id TEXT PRIMARY KEY, revision TEXT, segment TEXT, fixture TEXT, source TEXT,
    outcome TEXT, category TEXT, report TEXT, tick_rate INT, finished_at TEXT
);
CREATE TABLE IF NOT EXISTS category (
    key TEXT PRIMARY KEY, example TEXT, first_seen TEXT, segment TEXT,
    kind TEXT, replay_fixture TEXT, status TEXT, fix_attempts INT DEFAULT 0, notes TEXT
);
CREATE TABLE IF NOT EXISTS decision (
    id INTEGER PRIMARY KEY, at TEXT, decision TEXT, why TEXT, supersedes INT
);
CREATE TABLE IF NOT EXISTS gate_generation (
    generation INTEGER PRIMARY KEY, receipt_sha256 TEXT NOT NULL UNIQUE,
    at TEXT NOT NULL, candidate TEXT NOT NULL, base TEXT NOT NULL, host TEXT NOT NULL,
    verdict TEXT NOT NULL, reason TEXT NOT NULL, receipt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS hypothesis (
    id INTEGER PRIMARY KEY, claim TEXT, experiment TEXT, result TEXT, status TEXT,
    shelved_reason TEXT, evidence TEXT, owner TEXT, opened_at TEXT, closed_at TEXT
);
CREATE TABLE IF NOT EXISTS creative_evidence (
    run_id TEXT PRIMARY KEY, scenario TEXT NOT NULL, failure_kind TEXT NOT NULL,
    scenario_sha256 TEXT NOT NULL, report_sha256 TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bedrock_baseline (
    platform TEXT NOT NULL, revision TEXT NOT NULL, segment TEXT NOT NULL, input TEXT NOT NULL,
    since TEXT NOT NULL, until TEXT NOT NULL, snapshot TEXT NOT NULL,
    PRIMARY KEY (platform, revision, segment, input, since, until)
);
CREATE TABLE IF NOT EXISTS structural_bet (
    hypothesis_id INTEGER PRIMARY KEY REFERENCES hypothesis(id), issue INTEGER NOT NULL UNIQUE,
    success TEXT NOT NULL, refuted TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS run_category ON run(category);
CREATE TABLE IF NOT EXISTS wtf (
    id TEXT PRIMARY KEY, run TEXT NOT NULL, revision TEXT NOT NULL, tick INTEGER NOT NULL,
    score INTEGER NOT NULL, kind TEXT NOT NULL, what TEXT NOT NULL, screenshot TEXT NOT NULL,
    state_card TEXT NOT NULL, confidence REAL NOT NULL, provider TEXT NOT NULL, purpose TEXT NOT NULL,
    observed_at TEXT NOT NULL, prompt_sha256 TEXT NOT NULL, frame_sha256 TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS wtf_kind_revision ON wtf(kind, revision);
""" + bet_queue.SCHEMA + thermostat.SCHEMA + fix_attempts.SCHEMA + INFORMATION_SCHEMA + POSTMORTEM_SCHEMA

CATEGORY_KIND = {'fail-bot': 'bot', 'fail-mushroom': 'mushroom', 'fail-harness': 'harness'}
HYPOTHESIS_STATES = ('open', 'confirmed', 'refuted', 'shelved')
HYPOTHESIS_DETAILS = ('experiment', 'result', 'status', 'shelved_reason', 'evidence', 'owner')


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


def ingest_bedrock_baselines(database, source_qa_home, since, until):
    from bedrock_baseline import baselines

    if since > until:
        raise ValueError('The baseline start must be on or before the end')
    report = baselines(source_qa_home.absolute(), since, until)
    counts = {'inserted': 0, 'duplicates': 0}
    with writer(database) as db:
        for platform, lane in report['lanes'].items():
            for cohort in lane['repeats']:
                inputs = cohort['input']
                identity = (platform, inputs['revision'], inputs['scenario'], json.dumps(inputs, sort_keys=True),
                            report['since'], report['until'])
                snapshot = json.dumps(cohort, sort_keys=True)
                cursor = db.execute('''INSERT INTO bedrock_baseline
                    (platform, revision, segment, input, since, until, snapshot) VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(platform, revision, segment, input, since, until) DO NOTHING''', (*identity, snapshot))
                if cursor.rowcount:
                    counts['inserted'] += 1
                    continue
                saved, = db.execute('''SELECT snapshot FROM bedrock_baseline
                    WHERE platform = ? AND revision = ? AND segment = ? AND input = ? AND since = ? AND until = ?''',
                                    identity).fetchone()
                if saved != snapshot:
                    raise ValueError('This Bedrock cohort and date window are already stored with different episodes')
                counts['duplicates'] += 1
    return counts


def read_bedrock_baselines(database, platform, revision, segment, *, seed=None, fixture_sha256=None):
    from bedrock_baseline import BEDROCK_LANES, SHA256

    if platform not in BEDROCK_LANES or not REVISION.fullmatch(revision) or not segment:
        raise ValueError('Provide an exact Bedrock platform, 40-character revision and segment')
    if seed is None and fixture_sha256 is None:
        raise ValueError('Provide the recorded seed or fixture SHA-256')
    if (fixture_sha256 is not None and not SHA256.fullmatch(fixture_sha256)
            or seed is not None and not -(2**63) <= seed < 2**63):
        raise ValueError('Provide a fixture SHA-256 or a signed 64-bit seed')
    if not database.is_file():
        return []
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bedrock_baseline'").fetchone():
            return []
        rows = db.execute('''SELECT since, until, snapshot FROM bedrock_baseline
            WHERE platform = ? AND revision = ? AND segment = ?
              AND (? IS NULL OR json_extract(input, '$.seed') = ?)
              AND (? IS NULL OR json_extract(input, '$.fixture_sha256') = ?)
            ORDER BY until DESC, since DESC, input''',
                          (platform, revision, segment, seed, seed, fixture_sha256, fixture_sha256)).fetchall()
    return [{'platform': platform, 'since': since, 'until': until, **json.loads(snapshot)}
            for since, until, snapshot in rows]


def record_gate_result(qa_home, path, receipt):
    qa_home = qa_home.resolve()
    candidate = receipt.get('candidate', '')
    base = receipt.get('base', '')
    host = receipt.get('host')
    if (receipt.get('version') != 1 or receipt.get('verdict') not in ('PASS', 'REJECT')
            or not REVISION.fullmatch(candidate) or not REVISION.fullmatch(base)
            or host not in ('mac', 'windows', 'linux')):
        raise ValueError('The receipt must be a Java benchmark decision for exact revisions')
    if path.resolve() != qa_home / 'bench' / 'gates' / f'{candidate}.json':
        raise ValueError('The gate file path must match the candidate revision')

    with writer(qa_home / KNOWLEDGE_DATABASE, timeout=10) as db:
        record_gate_generation(db, path, receipt)
        if receipt['verdict'] == 'PASS':
            decision = f'Benchmark gate granted {candidate} permission against {base} on {host}'
            why = f'{receipt["reason"]}. Gate file {path}.'
            db.execute('''INSERT INTO decision (at, decision, why)
                SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM decision WHERE decision = ?)''',
                       (receipt['at'], decision, why, decision))
        return fix_attempts.record_attempts(db, path, receipt)


def record_gate_generation(db, path, receipt):
    if receipt['reason'] == 'Benchmark evaluation in progress':
        return
    digest = hashlib.sha256(json.dumps(receipt, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    db.execute('''INSERT INTO gate_generation
        (receipt_sha256, at, candidate, base, host, verdict, reason, receipt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(receipt_sha256) DO NOTHING''',
               (digest, receipt.get('completed_at', receipt['at']), receipt['candidate'], receipt['base'], receipt['host'],
                receipt['verdict'], receipt['reason'], str(path)))
    bet_queue.apply_gate(db, digest, receipt)


def record_gate_permission(qa_home, path, receipt):
    if receipt.get('verdict') != 'PASS':
        raise ValueError('Only a passing benchmark decision grants permission')
    return record_gate_result(qa_home, path, receipt)


def benchmark_runs(path):
    result = json.loads(path.read_text(encoding='utf-8'))
    if result.get('scope') == 'category-replay':
        raise ValueError('A category replay is evidence outside the frozen benchmark')
    revision = result['revision']
    attempt = result['run_id']
    finished = result['finished_at']
    if not finished:
        raise ValueError(f'Benchmark attempt is incomplete: {path}')
    native_linux = result.get('platform') == 'linux' or result.get('hosts') == ['linux']
    source = 'bench-linux' if native_linux else 'bench'
    for segment, summary in result['segments'].items():
        for row in summary['runs']:
            if (row.get('host') == 'linux') != native_linux:
                raise ValueError(f'Linux benchmark rows require a separate Linux attempt: {path}')
            fixture = row['fixture']
            outcome = row['outcome']
            if outcome not in OUTCOMES:
                raise ValueError(f'Unknown benchmark outcome: {outcome}')
            example = row.get('category') if outcome != 'pass' else None
            yield source, Run(
                f'{source}:{revision}:{attempt}:{segment}:{fixture}', revision, segment, fixture,
                source, outcome, normalize_category(example) if example else None,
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
    if inserted:
        record_category(db, run)
    if run.report and run.finished_at and run.outcome != 'fail-harness':
        report = Path(run.report)
        if (report / 'postmortem.json').is_file():
            linux = run.source == 'bench-linux' or run.id.startswith('linux:')
            host = 'linux' if linux else 'windows' if '.win-' in report.name else 'mac'
            try:
                metric = inspect_trial({'report': str(report)})
                if metric:
                    store(db, report, run.revision, host, run.segment, run.finished_at, metric)
            except (OSError, ValueError, KeyError, TypeError):
                pass
    return inserted


def public_creative_path(path):
    """Check both the submitted path and the target before opening Creative evidence."""
    try:
        path = Path(path).absolute()
        if '..' in path.parts or path.is_symlink():
            return False
        for candidate in {path, path.resolve()}:
            if 'held-out' in candidate.parts:
                return False
            parents = (candidate, *candidate.parents) if candidate.is_dir() else candidate.parents
            for directory in parents:
                for flag in ('.mushroom-private-benchmark', '.mushroom-text-only'):
                    try:
                        (directory / flag).lstat()
                    except FileNotFoundError:
                        continue
                    return False
    except (OSError, RuntimeError):
        return False
    return True


def public_creative_report(path):
    """The native parser reads direct children, including optional failure logs."""
    return public_creative_path(path) and path.is_dir() and not any(item.is_symlink() for item in path.iterdir())


def record_creative(database, scenario, paths, *, host='mac', baritone_sha256=None, archived_replay=None):
    from creative_recurrence import replay_case
    from worker import clean_source_build

    if host not in ('mac', 'linux'):
        raise ValueError('Creative evidence requires a supported Java host')
    if baritone_sha256 is not None and (not isinstance(baritone_sha256, str)
                                        or not re.fullmatch(r'[a-f0-9]{64}', baritone_sha256)):
        raise ValueError('Creative evidence requires an exact Baritone digest')
    catalog = read_json(SCENARIO_CATALOG)
    case = next((row for row in catalog['cases'] if row['id'] == scenario and 'creative' in row), None)
    checkpoint = replay_case(database.parent.parent, scenario)
    if checkpoint:
        case, stage = checkpoint.description, checkpoint.metadata['stage']
    else:
        lane = case['lanes'].get('Mac · Java') if case else None
        if not lane or not lane['adapter'].startswith('java:'):
            raise ValueError(f'{scenario} has no Mac Java creative adapter')
        stage = lane['adapter'].removeprefix('java:')
    scenario_sha = hashlib.sha256(json.dumps(case, sort_keys=True).encode()).hexdigest()
    reports = []
    for path in paths:
        if not public_creative_report(path):
            raise ValueError('Creative intake requires public native evidence')
        report = path.resolve(strict=True)
        if checkpoint and (not archived_replay or archived_replay.get('native_restore_verified') is not True
                           or type(archived_replay.get('reproduced')) is not bool
                           or archived_replay.get('report') != str(report)
                           or archived_replay.get('fixture') != str(checkpoint.fixture)
                           or archived_replay.get('category') != checkpoint.metadata['category']):
            raise ValueError('Creative checkpoint intake requires the matching native restore receipt')
        run = mac_report(report)
        if (run is None or run.segment != stage or not run.finished_at or not REVISION.fullmatch(run.revision or '')
                or not clean_source_build(report, run.revision, baritone_sha256)):
            raise ValueError(f'The native report does not prove a completed exact {stage} run: {path}')
        logs = ('source-build.txt', 'campaign-launch', 'playtest.log', 'game.log')
        digest = hashlib.sha256(''.join(sha256(report / name) for name in logs).encode()).hexdigest()
        # The two Java hosts share the Creative catalog and native log format.
        if host == 'linux':
            run = replace(run, id=f'linux:{report.name}')
        reports.append((run, digest))

    added, runs_added = 0, 0
    with writer(database) as db:
        for run, digest in reports:
            runs_added += insert_run(db, replace(run, source='creative'))
            saved = db.execute('SELECT revision,segment,report,outcome,category FROM run WHERE id=?',
                               (run.id,)).fetchone()
            if saved != (run.revision, run.segment, run.report, run.outcome, run.category):
                raise ValueError(f'The creative report differs from the already registered native run: {run.id}')
            evidence = (scenario, case['creative']['failure_kind'], scenario_sha, digest)
            added += db.execute('INSERT INTO creative_evidence VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING',
                                (run.id, *evidence)).rowcount
            if db.execute('SELECT scenario,failure_kind,scenario_sha256,report_sha256 FROM creative_evidence '
                          'WHERE run_id=?', (run.id,)).fetchone() != evidence:
                raise ValueError(f'The existing creative evidence differs for {run.id}')
    return {'reports': len(reports), 'creative_evidence_added': added, 'native_runs_added': runs_added}


def creative_findings(database):
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='creative_evidence'").fetchone():
            return []
        db.row_factory = sqlite3.Row
        return [dict(row) for row in db.execute('''
            SELECT evidence.failure_kind, evidence.scenario, run.outcome, run.category, count(*) AS runs
            FROM creative_evidence AS evidence JOIN run ON run.id=evidence.run_id
            GROUP BY evidence.failure_kind, evidence.scenario, run.outcome, run.category
            ORDER BY evidence.failure_kind, evidence.scenario, runs DESC, run.outcome, run.category
        ''')]


def record_category(db, run):
    if run.category:
        db.execute("""
            INSERT INTO category (key, example, first_seen, segment, kind, status)
            VALUES (?, ?, ?, ?, ?, 'open')
            ON CONFLICT(key) DO UPDATE SET example = excluded.example,
                first_seen = excluded.first_seen, segment = excluded.segment
            WHERE excluded.first_seen IS NOT NULL AND
                (category.first_seen IS NULL OR excluded.first_seen < category.first_seen)
            """, (run.category, run.example, run.finished_at, run.segment, CATEGORY_KIND.get(run.outcome)))


def refresh_classification(db, run):
    existing = db.execute('SELECT source, report, outcome, category FROM run WHERE id = ?', (run.id,)).fetchone()
    if not existing or existing[:2] != (run.source, run.report) or run.source not in BENCHMARK_SOURCES:
        raise ValueError(f'Cannot refresh a different or unregistered benchmark report: {run.id}')
    if existing[2:] == (run.outcome, run.category):
        return 'duplicates'
    db.execute('UPDATE run SET outcome = ?, category = ? WHERE id = ?', (run.outcome, run.category, run.id))
    record_category(db, run)
    return 'reclassified'


def ingest(database, records, *, refresh=False):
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
            if refresh:
                action = refresh_classification(db, run)
            else:
                action = 'inserted' if insert_run(db, run) else 'duplicates'
            summary[action] += 1
    return counts


def category_replay(database, category, *, checkpoint_path=None, use_seed=False, source_run=None):
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        record = db.execute('SELECT replay_fixture FROM category WHERE key = ?', (category,)).fetchone()
        if record is None:
            raise ValueError(f'Unknown failure category: {category}')
        if record[0] and source_run is None:
            fixture = Path(record[0])
            if not fixture.is_dir():
                raise ValueError(f'The recorded replay fixture is missing: {fixture}')
            return fixture
        sources = db.execute('''SELECT id, report FROM run WHERE category = ? AND (? IS NULL OR id = ?)
            ORDER BY julianday(finished_at), finished_at, id''', (category, source_run, source_run)).fetchall()
    root = database.resolve().parent / 'replay-fixtures'
    if source_run is not None:
        if not sources:
            raise ValueError(f'The requested run is not recorded for this category: {source_run}')
        identity = json.dumps([source_run, use_seed, str(checkpoint_path.resolve()) if checkpoint_path else None])
        root = root / 'alternates' / hashlib.sha256(identity.encode()).hexdigest()
        return freeze_replay(root, category, sources, checkpoint_path=checkpoint_path, use_seed=use_seed)
    fixture = freeze_replay(root, category, sources, checkpoint_path=checkpoint_path, use_seed=use_seed)
    if fixture is not None:
        with writer(database) as db:
            db.execute('UPDATE category SET replay_fixture = ? WHERE key = ? AND replay_fixture IS NULL',
                       (str(fixture), category))
            return Path(db.execute('SELECT replay_fixture FROM category WHERE key = ?', (category,)).fetchone()[0])
    return None


def categories(database, source, limit):
    scopes = {'historical': ('pool', 'manual'), 'bench': ('bench',),
              'bench-linux': ('bench-linux',),
              'all': ('pool', 'manual', 'bench', 'creative', 'scheduled-qa')}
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


def set_hypothesis(database, details, *, claim=None, hypothesis_id=None):
    if claim is not None:
        claim = claim.strip()
        if not claim:
            raise ValueError('A hypothesis claim is required')
    with writer(database) as db:
        db.row_factory = sqlite3.Row
        if claim is not None:
            existing = db.execute('SELECT * FROM hypothesis WHERE claim = ? ORDER BY id LIMIT 1',
                                  (claim,)).fetchone()
            if existing:
                return dict(existing)
            hypothesis_id = db.execute('INSERT INTO hypothesis (claim, status, opened_at) VALUES (?, ?, ?)',
                                       (claim, 'open', now())).lastrowid
        current = db.execute('SELECT * FROM hypothesis WHERE id = ?', (hypothesis_id,)).fetchone()
        if current is None:
            raise ValueError(f'Unknown hypothesis: {hypothesis_id}')
        row = dict(current) | details
        if row['status'] == 'shelved' and not (row['shelved_reason'] or '').strip():
            raise ValueError('Give a reason for shelving the hypothesis')
        if row['status'] != 'shelved':
            row['shelved_reason'] = None
        if row['status'] != current['status']:
            row['closed_at'] = None if row['status'] == 'open' else now()
        db.execute('''UPDATE hypothesis SET experiment = :experiment, result = :result,
            status = :status, shelved_reason = :shelved_reason, evidence = :evidence,
            owner = :owner, closed_at = :closed_at WHERE id = :id''', row)
        return row


def hypotheses(database, status):
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'hypothesis'").fetchone():
            return []
        return [dict(row) for row in db.execute('''SELECT * FROM hypothesis
            WHERE (? IS NULL OR status = ?) ORDER BY id''', (status, status))]


def record_structural_bet(database, bet, issue, link):
    with writer(database) as db:
        current = db.execute('SELECT h.id, h.claim FROM structural_bet b JOIN hypothesis h ON h.id = b.hypothesis_id'
                             ' WHERE b.issue = ?', (issue,)).fetchone()
        if current:
            if current[1] != bet['hypothesis']:
                raise ValueError(f'Issue #{issue} already tracks another structural hypothesis')
            bet_queue.register(db, bet, issue)
            return current[0]
        bet_queue.register(db, bet, issue)
        claim = bet['hypothesis']
        known = db.execute('SELECT id, status FROM hypothesis WHERE claim = ? ORDER BY id LIMIT 1', (claim,)).fetchone()
        experiment = f'{bet["experiment"]}\nExpected change: {bet["expected_change"]}'
        if known:
            hypothesis_id, status = known
            if status == 'shelved':
                db.execute('''UPDATE hypothesis SET status = 'open', shelved_reason = NULL, closed_at = NULL
                    WHERE id = ?''', (hypothesis_id,))
            db.execute('UPDATE hypothesis SET experiment = ?, evidence = ?, owner = ? WHERE id = ?',
                       (experiment, link, 'Sol', hypothesis_id))
        else:
            hypothesis_id = db.execute('''INSERT INTO hypothesis (claim, experiment, status, evidence, owner, opened_at)
                VALUES (?, ?, 'open', ?, 'Sol', ?)''', (claim, experiment, link, now())).lastrowid
        db.execute('INSERT INTO structural_bet VALUES (?, ?, ?, ?)',
                   (hypothesis_id, issue, bet['success'], bet['refuted']))
        return hypothesis_id


def brief(database, *, full=False):
    def line(value):
        return ' '.join((value or '').split())

    def section(title, entries):
        entries = list(entries)
        visible = entries if full else entries[:10]
        return [f'## {title}', *(f'- {entry}' for entry in visible),
                *([f'- {len(entries) - len(visible)} more.'] if len(entries) > len(visible) else []),
                *(['- None recorded.'] if not entries else []), '']

    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        latest = db.execute('''SELECT id, revision FROM run WHERE source = 'bench'
            ORDER BY julianday(finished_at) DESC, finished_at DESC, id DESC LIMIT 1''').fetchone()
        failures = []
        if latest:
            cohort_id = latest[0].rsplit(':', 2)[0]
            cohort = cohort_id + ':'
            total = db.execute('''SELECT count(*) FROM run
                WHERE source = 'bench' AND substr(id, 1, ?) = ?''', (len(cohort), cohort)).fetchone()[0]
            failures = db.execute('''SELECT run.category, count(*) FROM run JOIN category ON category.key = run.category
                WHERE run.source = 'bench' AND substr(run.id, 1, ?) = ? AND category.status = 'open'
                GROUP BY run.category ORDER BY count(*) DESC, run.category LIMIT ?''',
                                  (len(cohort), cohort, -1 if full else 10)).fetchall()
        suspects = db.execute('''SELECT key FROM category WHERE status = 'architecture-suspect'
            ORDER BY fix_attempts DESC, key''').fetchall()
        has_decisions = db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'decision'").fetchone()
        decisions = db.execute('SELECT decision, why FROM decision ORDER BY id DESC LIMIT ?',
                               (-1 if full else 5,)).fetchall() if has_decisions else []
        has_bets = db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'structural_bet'").fetchone()
        bets = db.execute('''SELECT h.id, b.issue, h.claim, h.owner, h.experiment, b.success, b.refuted
            FROM structural_bet b JOIN hypothesis h ON h.id = b.hypothesis_id WHERE h.status = 'open'
            ORDER BY h.id''').fetchall() if has_bets else []
    all_hypotheses = hypotheses(database, None)
    active = [row for row in all_hypotheses if row['status'] in ('open', 'shelved')]
    lines = ['# Mushroom QA knowledge brief', '']
    if bets:
        entries = []
        for _, issue, claim, owner, experiment, success, refuted in bets:
            summary = f'Issue #{issue} · {line(claim)} ({line(owner)})'
            if full:
                summary += f'\n  - Experiment. {line(experiment)}\n  - Success. {line(success)}\n  - Refutation. {line(refuted)}'
            entries.append(summary)
        lines.extend(section('Structural bets to run first', entries))
    if latest:
        attempt = cohort_id.split(':', 2)[2]
        lines.extend([f'Latest benchmark `{attempt}` at `{latest[1][:12]}`. {total} scored trials.', ''])
    else:
        lines.extend(['No completed benchmark attempt has been imported.', ''])
    lines.extend(section('Open categories in the latest benchmark',
                         (f'{line(key)} ({count}/{total}, {count / total:.0%})' for key, count in failures)))
    lines.extend(section('Architecture suspects', (line(key) for (key,) in suspects)))
    bet_ids = {bet[0] for bet in bets}
    lines.extend(section('Open hypotheses', (f'#{row["id"]} {line(row["claim"])}'
                                             for row in active if row['status'] == 'open' and row['id'] not in bet_ids)))
    lines.extend(section('Shelved hypotheses', (f'#{row["id"]} {line(row["claim"])} ({line(row["shelved_reason"])})'
                                                for row in active if row['status'] == 'shelved')))
    if full:
        lines.extend(section('Hypothesis experiment history', (
            f'#{row["id"]} {line(row["claim"])} [{row["status"]}]. '
            + ' '.join(line(row[key]) for key in ('experiment', 'result', 'shelved_reason', 'evidence') if row[key])
            for row in all_hypotheses)))
    lines.extend(section('Recent decisions', (line(decision) + (f' ({line(why)})' if full and why else '')
                                               for decision, why in decisions)))
    return '\n'.join(lines).rstrip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    storage = parser.add_mutually_exclusive_group()
    storage.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    storage.add_argument('--database', type=Path)
    commands = parser.add_subparsers(dest='command', required=True)
    reports = commands.add_parser('ingest-reports', help='ingest Mac reports and a Windows snapshot')
    reports.add_argument('paths', type=Path, nargs='+')
    benchmark = commands.add_parser('ingest-bench', help='ingest a completed benchmark result')
    benchmark.add_argument('path', type=Path)
    benchmark.add_argument('--refresh-classification', action='store_true',
                           help='replace scores for the same already-ingested native reports')
    bedrock_ingest = commands.add_parser('ingest-bedrock-baselines', help='store repeated public Bedrock cohorts')
    bedrock_ingest.add_argument('--source-qa-home', type=Path, required=True)
    bedrock_ingest.add_argument('--since', required=True, help='inclusive UTC window start')
    bedrock_ingest.add_argument('--until', required=True, help='inclusive UTC window end')
    bedrock_read = commands.add_parser('bedrock-baselines', help='find stored repeats for an exact Bedrock input')
    bedrock_read.add_argument('--platform', required=True)
    bedrock_read.add_argument('--revision', required=True)
    bedrock_read.add_argument('--segment', required=True)
    bedrock_read.add_argument('--seed', type=int)
    bedrock_read.add_argument('--fixture-sha256')
    creative = commands.add_parser('ingest-creative', help='attach completed native reports to a creative scenario')
    creative.add_argument('scenario')
    creative.add_argument('reports', type=Path, nargs='+')
    commands.add_parser('creative-findings', help='print creative scenario outcomes by kind')
    query = commands.add_parser('categories', help='print failure counts in Markdown')
    query.add_argument('--source', choices=('historical', *BENCHMARK_SOURCES, 'all'), default='historical')
    query.add_argument('--limit', type=int, default=15)
    commands.add_parser('bets', help='print the durable candidate queue and exact gate decisions')
    brief_cmd = commands.add_parser('brief', help='summarize the latest benchmark and active knowledge')
    brief_cmd.add_argument('--full', action='store_true', help='include full hypothesis and decision histories')
    freeze = commands.add_parser('freeze-replay', help='freeze the first usable recorded archive for a category')
    freeze.add_argument('category')
    freeze.add_argument('--source-run', help='freeze an alternate from this exact recorded run ID')
    source = freeze.add_mutually_exclusive_group()
    source.add_argument('--checkpoint', type=Path, help='external checkpoint with an exact native reopen receipt')
    source.add_argument('--seed-start', action='store_true', help='recreate a recorded fresh or staged start')
    replay = commands.add_parser('replay', help='try to reproduce a category through native Java')
    replay.add_argument('category')
    replay.add_argument('--fixture', type=Path, help='use the path of an alternate frozen replay fixture')
    replay.add_argument('--revision', required=True)
    replay.add_argument('--host', choices=('mac', 'windows'), default='mac')
    replay.add_argument('--max-ticks', type=int, default=6000, help='size the replay wall-clock budget')
    replay.add_argument('--slot-wait', type=int, default=900, help='seconds to wait for normal admission')
    hypo = commands.add_parser('hypo', help='manage tracked hypotheses').add_subparsers(dest='action', required=True)
    hypo_add = hypo.add_parser('add')
    hypo_add.add_argument('claim')
    hypo_update = hypo.add_parser('update')
    hypo_update.add_argument('id', type=int)
    for command in (hypo_add, hypo_update):
        for field in HYPOTHESIS_DETAILS:
            choices = HYPOTHESIS_STATES if field == 'status' else None
            command.add_argument('--' + field.replace('_', '-'), choices=choices)
    hypo_list = hypo.add_parser('list')
    hypo_list.add_argument('--status', choices=HYPOTHESIS_STATES)
    permission = commands.add_parser('record-gate-permission')
    permission.add_argument('--gate-file', type=Path, required=True)
    gate_result = commands.add_parser('record-gate-result')
    gate_result.add_argument('--gate-file', type=Path, required=True)
    commands.add_parser('sync-architecture', help='file or update issues from recorded architecture suspects')
    args = parser.parse_args()
    qa_home = args.qa_home.resolve()
    database = args.database or qa_home / KNOWLEDGE_DATABASE
    try:
        if args.command in ('record-gate-permission', 'record-gate-result'):
            if args.database is not None:
                parser.error('Use --qa-home to select the gate and knowledge paths together.')
            os.umask(0o077)
            record = record_gate_permission if args.command == 'record-gate-permission' else record_gate_result
            suspect = record(qa_home, args.gate_file, json.load(sys.stdin))
            if args.command == 'record-gate-result':
                print(json.dumps({'architecture_suspect': suspect}))
        elif args.command == 'sync-architecture':
            if args.database is not None:
                parser.error('Use --qa-home to select the knowledge and filing receipt paths together.')
            for action, number in fix_attempts.sync_architecture(qa_home, database):
                print(f'{action} #{number}')
        elif args.command == 'categories':
            if args.limit < 1:
                raise ValueError('--limit must be positive')
            print(categories(database, args.source, args.limit))
        elif args.command == 'ingest-bedrock-baselines':
            from plateau import utc

            os.umask(0o077)
            counts = ingest_bedrock_baselines(database, args.source_qa_home, utc(args.since), utc(args.until))
            print(json.dumps(counts, indent=2))
        elif args.command == 'bedrock-baselines':
            print(json.dumps(read_bedrock_baselines(database, args.platform, args.revision, args.segment,
                                                    seed=args.seed, fixture_sha256=args.fixture_sha256), indent=2))
        elif args.command == 'ingest-creative':
            print(json.dumps(record_creative(database, args.scenario, args.reports), indent=2))
        elif args.command == 'creative-findings':
            print(json.dumps(creative_findings(database), indent=2))
        elif args.command == 'bets':
            with writer(database) as db:
                print(json.dumps(bet_queue.inventory(db), indent=2))
        elif args.command == 'brief':
            print(brief(database, full=args.full))
        elif args.command in ('freeze-replay', 'replay'):
            fixture = getattr(args, 'fixture', None) or category_replay(
                database, args.category, checkpoint_path=getattr(args, 'checkpoint', None),
                use_seed=getattr(args, 'seed_start', False), source_run=getattr(args, 'source_run', None))
            if fixture is None:
                raise ValueError(f'No usable archived restore manifest for {args.category}')
            if args.command == 'freeze-replay':
                print(fixture)
            else:
                result = run_replay(fixture, args.category, qa_home, args.revision,
                                    args.host, args.max_ticks, args.slot_wait)
                print(json.dumps(result, indent=2))
                return int(result['reproduced'] is None)
        elif args.command == 'hypo':
            if args.action == 'list':
                result = hypotheses(database, args.status)
            else:
                details = {field: getattr(args, field) for field in HYPOTHESIS_DETAILS
                           if getattr(args, field) is not None}
                result = set_hypothesis(database, details, claim=getattr(args, 'claim', None),
                                        hypothesis_id=getattr(args, 'id', None))
            print(json.dumps(result, indent=2))
        else:
            if args.command == 'ingest-reports':
                records = [record for path in args.paths for record in historical_reports(path)]
            else:
                records = list(benchmark_runs(args.path))
            counts = ingest(database, records, refresh=getattr(args, 'refresh_classification', False))
            for category in sorted({run.category for _, run in records if run is not None and run.category}):
                try:
                    category_replay(database, category)
                except (OSError, sqlite3.Error, ValueError) as error:
                    print(f'Could not freeze replay for {category}: {error}', file=sys.stderr)
            print(json.dumps(counts, indent=2, sort_keys=True))
    except (KeyError, OSError, RuntimeError, TypeError, sqlite3.Error, ValueError) as error:
        print(f'Knowledge database: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
