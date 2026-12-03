"""Durable job and attempt ledger shared by Multiverse and native runners."""

from contextlib import closing, contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import time

from control import APPLICATION_PAUSE, ControlError, REQUEST_ID, read_state

POLICY = 'disposable-qa-v1'
MISSION = 'Find gameplay defects and verify improvements to the Mushroom QA harness.'
PLATFORMS = ('Mac · Java', 'Windows · Java', 'Mac · Bedrock', 'Switch · Bedrock')
SCENARIOS = ('guest-rejoin', 'local', 'causeway', 'causeway-candidate', 'companion-feed',
             'companion-stay', 'companion-rescue', 'retail-lead-rejoin')
JOB_FIELDS = ('request_id', 'objective', 'platforms', 'scenarios', 'duration_seconds',
              'max_attempts', 'required_passes', 'priority_seconds')
BUDGET_BOUNDARY = 'QA job attempt allowance'
BUDGET_ACTION = 'Raise the attempt allowance for this disposable QA job'
SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, plan TEXT NOT NULL, source TEXT NOT NULL, state TEXT NOT NULL,
    created REAL NOT NULL, deadline REAL NOT NULL, priority_until REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS job_events (
    sequence INTEGER PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
    at REAL NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, request_id TEXT UNIQUE
);
CREATE TABLE IF NOT EXISTS job_attempts (
    run TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id),
    platform TEXT NOT NULL, scenario TEXT NOT NULL, started REAL NOT NULL,
    state TEXT NOT NULL, evidence TEXT, finished REAL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_job_attempt ON job_attempts(job_id)
WHERE state='running';
CREATE UNIQUE INDEX IF NOT EXISTS one_active_platform_attempt ON job_attempts(platform)
WHERE state='running';
CREATE TABLE IF NOT EXISTS qa_ideas (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, created REAL NOT NULL, proposal TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS qa_guidance (
    id TEXT PRIMARY KEY, agent TEXT NOT NULL, source TEXT NOT NULL, created REAL NOT NULL,
    expires REAL NOT NULL, duration INTEGER NOT NULL, prompt TEXT NOT NULL
);
"""


@contextmanager
def ledger(home, *, write=False):
    root = home / 'meta-supervisor'
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = root / 'mission.sqlite3'
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    os.close(fd)
    db = sqlite3.connect(path, timeout=5)
    db.row_factory = sqlite3.Row
    try:
        db.execute('PRAGMA foreign_keys=ON')
        db.executescript(SCHEMA)
        with db:
            if write:
                db.execute('BEGIN IMMEDIATE')
            yield db
    finally:
        db.close()


def integer(value, low, high, field):
    if type(value) is not int or not low <= value <= high:
        raise ControlError(f'{field} must be a whole number from {low} to {high}.')
    return value


def choices(values, allowed, field):
    if (not isinstance(values, list) or not values or len(values) > len(allowed)
            or any(value not in allowed for value in values)):
        raise ControlError(f'Choose supported {field}.')
    return sorted(set(values))


def interpret(data):
    if not isinstance(data, dict) or set(data) != set(JOB_FIELDS):
        raise ControlError('Supply an objective, platforms, scenarios, duration, attempts, passes and priority.')
    key, objective = data['request_id'], data['objective']
    if not isinstance(key, str) or not REQUEST_ID.fullmatch(key):
        raise ControlError('Invalid request ID.')
    if not isinstance(objective, str) or not 0 < len(objective.strip()) <= 500:
        raise ControlError('Enter a QA objective of 1 to 500 characters.')
    duration = integer(data['duration_seconds'], 60, 14400, 'Duration in seconds')
    attempts = integer(data['max_attempts'], 1, 12, 'Attempt limit')
    return {
        'objective': objective.strip(),
        'platforms': choices(data['platforms'], PLATFORMS, 'platforms'),
        'scenarios': choices(data['scenarios'], SCENARIOS, 'scenarios'),
        'duration_seconds': duration, 'max_attempts': attempts,
        'required_passes': integer(data['required_passes'], 1, attempts, 'Required passes'),
        'priority_seconds': integer(data['priority_seconds'], 0, duration, 'Priority in seconds'),
        'policy_version': POLICY, 'disposable_only': True, 'parallel_attempts': 1,
    }


def record(db, key, now, kind, detail, request_id=None):
    db.execute('INSERT INTO job_events(job_id,at,kind,detail,request_id) VALUES(?,?,?,?,?)',
               (key, now, kind, json.dumps(detail, sort_keys=True), request_id))


def describe(db, row, now):
    key = row['id']
    result = dict(row, plan=json.loads(row['plan']))
    result['priority_active'] = now < row['priority_until'] and row['state'] in ('queued', 'running')
    attempts = [dict(r) for r in db.execute('SELECT * FROM job_attempts WHERE job_id=? ORDER BY started', (key,))]
    for attempt in attempts:
        attempt['evidence'] = json.loads(attempt['evidence']) if attempt['evidence'] else None
    result['attempts'] = attempts
    result['effective_max_attempts'] = attempt_allowance(db, key, result['plan'])
    receipts = [attempt['evidence'] for attempt in attempts if attempt['evidence']]
    timed = [receipt for receipt in receipts if receipt.get('verified_gameplay_seconds') is not None]
    result['resource_use'] = {
        'attempts': len(attempts),
        'passed': sum(attempt['state'] == 'passed' for attempt in attempts),
        'timed_attempts': len(timed),
        'runner_seconds': round(sum(receipt.get('elapsed_seconds', 0) for receipt in receipts), 1),
        'verified_gameplay_seconds': round(sum(receipt['verified_gameplay_seconds'] for receipt in timed), 1),
        'longest_verified_play_seconds': round(max(
            (receipt.get('longest_verified_play_seconds') or 0 for receipt in timed), default=0), 1),
    }
    result['next_action'] = {
        'queued': 'Wait for an eligible disposable runner and its lease.',
        'running': 'Wait for the native result or reconcile under the runner lease.',
        'paused': 'Resume the job to allow another attempt.',
    }.get(row['state'], 'Continue the standing mission.')
    result['events'] = [dict(r, detail=json.loads(r['detail'])) for r in db.execute(
        'SELECT * FROM job_events WHERE job_id=? ORDER BY sequence', (key,))]
    return result


def lookup(db, key):
    row = db.execute('SELECT * FROM jobs WHERE id=?', (key,)).fetchone()
    if row is None:
        raise ControlError('Unknown QA job.', 404)
    return row


def submit(home, data, source, now=None):
    plan = interpret(data)
    key = data['request_id']
    now = time.time() if now is None else now
    with ledger(home, write=True) as db:
        row = db.execute('SELECT * FROM jobs WHERE id=?', (key,)).fetchone()
        if row is not None:
            original = json.loads(row['plan'])
            if any(original.get(field) != value for field, value in plan.items() if field != 'policy_version'):
                raise ControlError('This request ID already belongs to a different plan.', 409)
            return describe(db, row, now)
        db.execute('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)',
                   (key, json.dumps(plan), source, 'queued', now, now + plan['duration_seconds'],
                    now + plan['priority_seconds']))
        record(db, key, now, 'accepted', {'selection': 'Operator assignment', 'plan': plan})
        return describe(db, lookup(db, key), now)


def list_jobs(home, now=None):
    now = time.time() if now is None else now
    with ledger(home) as db:
        rows = db.execute('SELECT * FROM jobs ORDER BY created DESC LIMIT 20').fetchall()
        jobs = [describe(db, row, now) for row in rows]
    include_owner_requests(home, jobs, now)
    return {'mission': MISSION, 'policy_version': POLICY, 'platforms': PLATFORMS, 'scenarios': SCENARIOS,
            'jobs': jobs, 'repairs': repair_evidence(home)}


def edit(home, data, now=None):
    if not isinstance(data, dict) or set(data) != {'id', 'request_id', 'action', 'priority_seconds'}:
        raise ControlError('Supply a job ID, request ID, action and priority seconds.')
    key, request, action = (data[k] for k in ('id', 'request_id', 'action'))
    if (not isinstance(key, str) or not isinstance(request, str) or not REQUEST_ID.fullmatch(request)
            or action not in ('pause', 'resume', 'prioritize')):
        raise ControlError('Invalid job action.')
    now = time.time() if now is None else now
    seconds = integer(data['priority_seconds'], 0, 14400 if action == 'prioritize' else 0, 'Priority in seconds')
    detail = {'priority_seconds': seconds}
    with ledger(home, write=True) as db:
        row = lookup(db, key)
        prior = db.execute('SELECT * FROM job_events WHERE request_id=?', (request,)).fetchone()
        if prior:
            if (prior['job_id'], prior['kind'], json.loads(prior['detail'])) != (key, action, detail):
                raise ControlError('This request ID was already used for a different job action.', 409)
            return describe(db, row, now)
        if row['deadline'] <= now or row['state'] not in ('queued', 'running', 'paused'):
            raise ControlError('This QA job has ended.', 409)
        if action == 'prioritize':
            db.execute('UPDATE jobs SET priority_until=? WHERE id=?', (min(now + seconds, row['deadline']), key))
        else:
            running = db.execute("SELECT 1 FROM job_attempts WHERE job_id=? AND state='running'", (key,)).fetchone()
            state = 'paused' if action == 'pause' else 'running' if running else 'queued'
            db.execute('UPDATE jobs SET state=? WHERE id=?', (state, key))
        record(db, key, now, action, detail, request)
        return describe(db, lookup(db, key), now)


def expire(home, now):
    with ledger(home, write=True) as db:
        ended = db.execute("SELECT * FROM jobs WHERE state IN ('queued','running','paused') AND deadline<=?",
                           (now,)).fetchall()
        for row in ended:
            db.execute("UPDATE jobs SET state='expired' WHERE id=?", (row['id'],))
            record(db, row['id'], now, 'expired', {'next': 'Standing mission'})
        priorities = db.execute("SELECT id,priority_until FROM jobs WHERE priority_until>created AND priority_until<=?",
                                (now,)).fetchall()
        for row in priorities:
            key = f"priority-expired:{row['id']}:{row['priority_until']}"
            if db.execute('SELECT 1 FROM job_events WHERE request_id=?', (key,)).fetchone() is None:
                record(db, row['id'], now, 'priority_expired', {
                    'expired_at': row['priority_until'], 'next': 'Use standing mission priority',
                }, key)


def inspect_job(home, key, now=None):
    now = time.time() if now is None else now
    with ledger(home) as db:
        job = describe(db, lookup(db, key), now)
    include_owner_requests(home, [job], now)
    return job


def receipt_bytes(home, path):
    try:
        expected = home.resolve() / path.relative_to(home)
        actual = path.resolve(strict=True)
        if actual != expected or not actual.is_relative_to(home.resolve()):
            raise ValueError('Receipt moved outside its registered location.')
        return actual.read_bytes()
    except (OSError, ValueError, RuntimeError) as error:
        raise ControlError('Receipt unavailable.', 404) from error


def attempt_receipt(home, key, run):
    with ledger(home) as db:
        row = db.execute('SELECT evidence FROM job_attempts WHERE job_id=? AND run=?', (key, run)).fetchone()
    evidence = json.loads(row['evidence']) if row and row['evidence'] else {}
    if not evidence.get('path') or not evidence.get('sha256'):
        raise ControlError('This attempt has no native receipt.', 404)
    path = Path(evidence['path'])
    if path.parent.name != run or path.name not in ('receipt.json', 'lane-result.json'):
        raise ControlError('Receipt unavailable.', 404)
    content = receipt_bytes(home, path)
    if hashlib.sha256(content).hexdigest() != evidence['sha256']:
        raise ControlError('The native receipt changed after it was recorded.', 409)
    return content


def claim_attempt(home, platform, eligible, run, now):
    """Select and record an attempt while the runner holds its exclusive native lease.

    Eligible scenarios come from the runner's reviewed configuration. Job text
    cannot supply commands, paths, accounts, or replacements for assertions.
    """
    if not eligible or (home / APPLICATION_PAUSE).exists():
        return None
    with ledger(home, write=True) as db:
        if db.execute("SELECT 1 FROM job_attempts WHERE platform=? AND state='running'", (platform,)).fetchone():
            return None
        rows = db.execute("""SELECT * FROM jobs WHERE state='queued' AND deadline>?
            ORDER BY CASE WHEN priority_until>? THEN 0 ELSE 1 END, created,rowid""", (now, now)).fetchall()
        deferred = []
        for row in rows:
            plan = json.loads(row['plan'])
            if platform not in plan['platforms'] or plan['policy_version'] != POLICY:
                continue
            # A test must fit the remaining runtime, including the adapter's startup and cleanup.
            candidates = [name for name in plan['scenarios'] if name in eligible and eligible[name] <= row['deadline'] - now]
            if not candidates:
                deferred.append(row['id'])
                continue
            counts = dict(db.execute('SELECT scenario,count(*) FROM job_attempts WHERE job_id=? GROUP BY scenario',
                                     (row['id'],)))
            scenario = min(candidates, key=lambda name: (counts.get(name, 0), name))
            attempt_id = run(scenario)
            db.execute("INSERT INTO job_attempts(run,job_id,platform,scenario,started,state) VALUES(?,?,?,?,?,'running')",
                       (attempt_id, row['id'], platform, scenario, now))
            db.execute("UPDATE jobs SET state='running' WHERE id=?", (row['id'],))
            record(db, row['id'], now, 'dispatch', {
                'run': attempt_id, 'platform': platform, 'scenario': scenario,
                'selection': 'Temporary priority' if row['priority_until'] > now else 'Oldest eligible assignment',
                'deferred_jobs': deferred, 'deferred_scenarios': sorted(set(plan['scenarios']) - {scenario}),
                'reserved_seconds': eligible[scenario],
            })
            return {'job_id': row['id'], 'run': attempt_id, 'scenario': scenario}
    return None


def close_attempt(db, attempt, now, evidence):
    key, run = attempt['job_id'], attempt['run']
    row = lookup(db, key)
    state = evidence['status'] if evidence else 'interrupted'
    db.execute('UPDATE job_attempts SET state=?,evidence=?,finished=? WHERE run=?',
               (state, json.dumps(evidence) if evidence else None, now, run))
    record(db, key, now, 'result' if evidence else 'interrupted', {
        'run': run, 'result': state,
        'next': 'Evaluate remaining assignment' if evidence else 'Retry on a disposable world when eligible',
    })
    outcomes = dict(db.execute('SELECT state,count(*) FROM job_attempts WHERE job_id=? GROUP BY state', (key,)))
    plan = json.loads(row['plan'])
    if outcomes.get('passed', 0) >= plan['required_passes']:
        next_state = 'passed'
    elif sum(outcomes.values()) >= attempt_allowance(db, key, plan):
        next_state = 'attempts_exhausted'
    elif row['deadline'] <= now:
        next_state = 'expired'
    else:
        next_state = 'paused' if row['state'] == 'paused' else 'queued'
    db.execute('UPDATE jobs SET state=? WHERE id=?', (next_state, key))


def recover_attempts(home, platform, receipt_for, now):
    """Recover under the same runner lease used to start attempts.

    Acquiring that lease proves that the previous driver has exited. The
    callback may use only the exact receipt location for that recorded run.
    A missing receipt consumes an attempt and credits no gameplay.
    """
    with ledger(home, write=True) as db:
        rows = db.execute("SELECT * FROM job_attempts WHERE platform=? AND state='running'", (platform,)).fetchall()
        for attempt in rows:
            evidence = receipt_for(attempt['run'], attempt['job_id'], attempt['scenario'])
            close_attempt(db, attempt, now, evidence)


def attempt_allowance(db, key, plan):
    latest = db.execute("""SELECT detail FROM job_events WHERE job_id=? AND kind='budget_raised'
        ORDER BY sequence DESC LIMIT 1""", (key,)).fetchone()
    return json.loads(latest['detail'])['max_attempts'] if latest else plan['max_attempts']


def budget_scope(home, key, cap):
    """Bind a request to the current job policy and exact attempt allowance."""
    with ledger(home) as db:
        row = lookup(db, key)
        plan = json.loads(row['plan'])
        current = attempt_allowance(db, key, plan)
        if row['state'] not in ('queued', 'running', 'paused') or row['deadline'] <= time.time():
            raise ControlError('This job has ended.', 409)
        integer(cap, current + 1, 12, 'Proposed attempt limit')
        return {'job_id': key, 'policy_version': plan['policy_version'], 'previous': current, 'max_attempts': cap}


def apply_budget(home, scope, grant_id, now):
    # A grant is consumed separately before this write. An interruption between
    # the two databases leaves a consumed grant and no side effect.
    key = scope['job_id']
    event_id = f'budget-grant:{grant_id}'
    with ledger(home, write=True) as db:
        row = lookup(db, key)
        if db.execute('SELECT 1 FROM job_events WHERE request_id=?', (event_id,)).fetchone():
            return 'applied'
        plan = json.loads(row['plan'])
        if (row['state'] not in ('queued', 'running', 'paused') or row['deadline'] <= now
                or scope['policy_version'] != plan['policy_version'] or not plan['disposable_only']
                or scope['previous'] != attempt_allowance(db, key, plan)):
            return 'stale'
        integer(scope['max_attempts'], scope['previous'] + 1, 12, 'Approved attempt limit')
        record(db, key, now, 'budget_raised', {**scope, 'approval_id': grant_id}, event_id)
        return 'applied'


def budget_was_applied(home, scope, grant_id):
    """Verify the exact committed event without changing the job or using the grant."""
    with ledger(home) as db:
        event = db.execute("""SELECT detail FROM job_events
            WHERE job_id=? AND kind='budget_raised' AND request_id=?""",
                           (scope['job_id'], f'budget-grant:{grant_id}')).fetchone()
        return event is not None and json.loads(event['detail']) == {**scope, 'approval_id': grant_id}


def repair_paths(home):
    java = home / 'meta-supervisor/native-evaluations'
    server = home / 'background-bedrock/canaries'
    switch = home / 'switch-supervisor'
    paths = sorted(java.glob('*/evaluation.json'))[-20:]
    paths += sorted(server.glob('*/result.json'))[-20:]
    paths.append(switch / 'rescue-controller-release.json')
    return paths


def repair_receipt(home, record):
    for path in repair_paths(home):
        if path.relative_to(home).as_posix() == record:
            return receipt_bytes(home, path)
    raise ControlError('Comparison receipt unavailable.', 404)


def repair_evidence(home):
    """Read bounded native comparisons from the workers that own promotion."""
    evaluations = []
    for path in repair_paths(home):
        data = read_state(path)
        if not data:
            continue
        trials = {}
        for key in ('results', 'trials', 'windows_trials'):
            group = data.get(key)
            if not isinstance(group, dict):
                continue
            for label, trial in group.items():
                if isinstance(trial, dict):
                    trials[f'Windows {label}' if key == 'windows_trials' else label] = {
                        name: trial[name] for name in ('outcome', 'run', 'seed', 'report', 'assertion')
                        if name in trial
                    }
        evaluations.append({
            'state': data.get('state'), 'recipe': data.get('recipe') or data.get('version'),
            'source_run': data.get('failure_run') or data.get('source_run') or data.get('trigger'),
            'baseline': data.get('baseline'), 'candidate': data.get('candidate'),
            'reason': data.get('reason'), 'trials': trials, 'record': str(path.relative_to(home)),
        })
    return evaluations


def include_owner_requests(home, jobs, now):
    owners = {job['id']: job.setdefault('owner_requests', []) for job in jobs}
    db_path = home / 'multiverse/audit.sqlite3'
    try:
        with closing(sqlite3.connect(db_path.as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
            rows = db.execute("""SELECT id,state,scope,expires FROM approvals
                WHERE boundary=? AND action=? ORDER BY created DESC LIMIT 100""", (BUDGET_BOUNDARY, BUDGET_ACTION))
            for key, state, scope, expiry in rows:
                try:
                    data = json.loads(scope)
                    job = data['job_id']
                    until = datetime.fromisoformat(expiry).astimezone(timezone.utc).timestamp()
                except (ValueError, TypeError, KeyError):
                    continue
                if isinstance(job, str) and job in owners:
                    observed = 'expired' if state in ('approved', 'pending') and until <= now else state
                    owners[job].append({'id': key, 'state': observed, 'scope': data})
    except sqlite3.OperationalError:
        # A missing or temporarily unavailable owner queue cannot change the job.
        return
