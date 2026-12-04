"""Durable, immutable requests for a single scoped operator decision."""
import re
from datetime import datetime, timedelta, timezone
import json
import sqlite3

import mission

FIELDS = ('agent', 'action', 'scope', 'boundary', 'reason')


def table(db):
    db.execute("""CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY, agent TEXT NOT NULL, action TEXT NOT NULL, scope TEXT NOT NULL,
        boundary TEXT NOT NULL, reason TEXT NOT NULL, created TEXT NOT NULL, expires TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', decided TEXT, decided_by TEXT)""")
    db.execute("""CREATE TABLE IF NOT EXISTS approval_execution (
        id TEXT PRIMARY KEY REFERENCES approvals(id), status TEXT NOT NULL, updated TEXT NOT NULL,
        summary TEXT NOT NULL
    )""")


def clock():
    return datetime.now(timezone.utc)


def get(db, key):
    table(db)
    row = db.execute('SELECT * FROM approvals WHERE id=?', (key,)).fetchone()
    if row is None:
        raise ValueError('Unknown permission request.')
    item = dict(row)
    if item['state'] in ('pending', 'approved') and item['expires'] <= clock().isoformat():
        item['state'] = 'expired'
    outcome = db.execute('SELECT status,updated,summary FROM approval_execution WHERE id=?', (key,)).fetchone()
    if outcome:
        item['execution'] = dict(outcome)
    return item


def submit(db, data):
    if set(data) != {'id', *FIELDS} or not isinstance(data['id'], str) or not re.fullmatch(r'[a-zA-Z0-9_-]{8,100}', data['id']):
        raise ValueError('Use a unique request ID and supply all permission fields.')
    if any(not isinstance(data[k], str) or not 0 < len(data[k].strip()) <= 1000 for k in FIELDS):
        raise ValueError('Each permission field requires 1 to 1000 characters.')
    table(db)
    stamp = clock()
    db.execute("""INSERT INTO approvals(id,agent,action,scope,boundary,reason,created,expires)
        VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING""",
        (data['id'], *(data[k] for k in FIELDS), stamp.isoformat(), (stamp + timedelta(days=1)).isoformat()))
    item = get(db, data['id'])
    if any(item[k] != data[k] for k in FIELDS):
        raise ValueError('A different request already uses this ID.')
    return item


def listing(db, home=None):
    table(db)
    rows = db.execute("""SELECT id FROM approvals WHERE state='pending' AND expires>? ORDER BY created
        """, (clock().isoformat(),)).fetchall()
    recent = db.execute("""SELECT id FROM approvals WHERE state!='pending' OR expires<=?
        ORDER BY coalesce(decided,expires) DESC LIMIT 50""", (clock().isoformat(),)).fetchall()
    items = [get(db, row[0]) for row in rows + recent]
    if home:
        for item in items:
            if item['state'] == 'approved' and item['boundary'] == mission.BUDGET_BOUNDARY:
                try:
                    scope = json.loads(item['scope'])
                    available = mission.budget_scope(home, scope['job_id'], scope['max_attempts']) == scope
                except (KeyError, ValueError, TypeError):
                    available = False
                if not available:
                    item['execution'] = {'status': 'unavailable', 'summary': 'The job or attempt limit changed.'}
    return {'items': items}


def decide(db, data, operator):
    if not isinstance(data, dict) or set(data) != {'id','state'} or not isinstance(data['id'], str) or data['state'] not in ('approved','denied'):
        raise ValueError('Choose approve or deny for one request.')
    table(db)
    stamp = clock().isoformat()
    db.execute("""UPDATE approvals SET state=?,decided=?,decided_by=?
        WHERE id=? AND state='pending' AND expires>?""", (data['state'], stamp, operator, data['id'], stamp))
    item = get(db, data['id'])
    if item['state'] != data['state']:
        raise ValueError('This request expired or already has a different decision.')
    return item


def claim(db, request):
    """Compare the executor's actual operation with the immutable owner decision.

    The transaction must commit before side effects. A claimed request is
    consumed even if execution crashes before recording the result.
    """
    if not isinstance(request, dict) or set(request) != {'id', *FIELDS}:
        raise ValueError('The executor must supply the exact approved request.')
    key = request['id']
    item = get(db, key)
    if any(item[field] != request[field] for field in FIELDS):
        raise ValueError('Execution scope differs from the owner decision.')
    changed = db.execute("""UPDATE approvals SET state='claimed'
        WHERE id=? AND state='approved' AND expires>?""", (key, clock().isoformat())).rowcount
    return {'acquired': changed == 1, 'request': get(db, key)}


def record_execution(db, key, status, summary):
    """Trusted workers publish the action outcome while preserving the owner decision."""
    if status not in ('running', 'executed', 'blocked') or not isinstance(summary, str) or not 0 < len(summary) <= 350:
        raise ValueError('Supply a bounded execution outcome.')
    if get(db, key)['state'] != 'claimed':
        raise ValueError('The executor must claim the approval first.')
    db.execute("""INSERT INTO approval_execution VALUES (?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET status=excluded.status, updated=excluded.updated, summary=excluded.summary
        WHERE approval_execution.status='running'""", (key, status, clock().isoformat(), summary))
    return get(db, key)['execution']


def request_budget(db, home, data):
    if not isinstance(data, dict) or set(data) != {'id', 'job_id', 'max_attempts', 'reason', 'agent'}:
        raise ValueError('Supply job ID, requested attempts, agent and reason.')
    if not all(isinstance(data[key], str) for key in ('id', 'job_id', 'reason', 'agent')):
        raise ValueError('Use text for the permission ID, job ID, agent and reason.')
    table(db)
    existing = db.execute('SELECT * FROM approvals WHERE id=?', (data['id'],)).fetchone()
    if existing and existing['boundary'] == mission.BUDGET_BOUNDARY:
        scope = json.loads(existing['scope'])
        if (scope['job_id'], scope['max_attempts'], existing['agent'], existing['reason']) != (
                data['job_id'], data['max_attempts'], data['agent'], data['reason']):
            raise ValueError('A different request already uses this ID.')
        return get(db, data['id'])
    scope = mission.budget_scope(home, data['job_id'], data['max_attempts'])
    return submit(db, dict(id=data['id'], agent=data['agent'], reason=data['reason'],
                           scope=json.dumps(scope, sort_keys=True), action=mission.BUDGET_ACTION,
                           boundary=mission.BUDGET_BOUNDARY))


def execute_approved_budgets(home, now):
    """Recover receipts and execute job-budget grants under the application control lease."""
    path = home / 'multiverse/audit.sqlite3'
    if not path.is_file():
        return
    db = sqlite3.connect(path, timeout=5)
    db.row_factory = sqlite3.Row
    try:
        table(db)
        interrupted = db.execute("""SELECT a.id,a.scope FROM approvals a
            LEFT JOIN approval_execution e ON a.id=e.id
            WHERE a.state='claimed' AND a.action=? AND a.boundary=?
              AND (e.status IS NULL OR e.status='running')""", (mission.BUDGET_ACTION, mission.BUDGET_BOUNDARY)).fetchall()
        for row in interrupted:
            try:
                applied = mission.budget_was_applied(home, json.loads(row['scope']), row['id'])
            except (ValueError, KeyError, TypeError):
                applied = False
            with db:
                record_execution(db, row['id'], 'executed' if applied else 'blocked',
                                 'Recovered the recorded attempt limit change.' if applied else
                                 'Execution was interrupted before the attempt limit changed.')
        rows = db.execute("""SELECT * FROM approvals WHERE state='approved'
            AND action=? AND boundary=?""", (mission.BUDGET_ACTION, mission.BUDGET_BOUNDARY)).fetchall()
        for row in rows:
            request = {key: row[key] for key in ('id', *FIELDS)}
            try:
                scope = json.loads(row['scope'])
                if scope != mission.budget_scope(home, scope['job_id'], scope['max_attempts']):
                    continue
            except (ValueError, KeyError, TypeError):
                continue
            with db:
                authorized = claim(db, request)['acquired']
            if authorized:
                applied = mission.apply_budget(home, scope, request['id'], now) == 'applied'
                with db:
                    record_execution(db, request['id'], 'executed' if applied else 'blocked',
                                     'The new attempt limit is in effect.' if applied else 'The job or attempt limit changed.')
    finally:
        db.close()
