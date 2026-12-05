"""Track candidate experiments alongside their exact benchmark decisions."""

from contextlib import closing
from hashlib import sha256
import re
import sqlite3

from fixtures import now


SCHEMA = """
CREATE TABLE IF NOT EXISTS candidate_bet (
    issue INTEGER PRIMARY KEY CHECK (issue > 0),
    identity TEXT NOT NULL UNIQUE,
    target TEXT NOT NULL,
    mechanism TEXT NOT NULL,
    lens TEXT NOT NULL,
    novelty TEXT NOT NULL CHECK (novelty IN ('tweak', 'structural')),
    success TEXT NOT NULL,
    refuted TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN
        ('queued', 'building', 'gating', 'blocked', 'passed', 'retired', 'promoted')),
    candidate TEXT,
    base TEXT,
    lane TEXT,
    generation INTEGER REFERENCES gate_generation(generation),
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS candidate_job (
    issue INTEGER PRIMARY KEY REFERENCES candidate_bet(issue),
    segment TEXT,
    category TEXT,
    lineage INTEGER REFERENCES candidate_bet(issue),
    reason TEXT
);
CREATE TABLE IF NOT EXISTS candidate_transfer (
    issue INTEGER PRIMARY KEY REFERENCES candidate_bet(issue),
    receipt_issue INTEGER NOT NULL,
    profile_path TEXT NOT NULL,
    profile_sha256 TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS candidate_bet_gates ON candidate_bet(candidate, base, lane)
    WHERE candidate IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS candidate_bet_active_tweak ON candidate_bet(target)
    WHERE novelty = 'tweak' AND state IN ('queued', 'building', 'gating', 'blocked', 'passed');
"""
PENDING = ('queued', 'building', 'gating', 'passed')
LANES = ('mac', 'linux', 'windows')
REVISION = re.compile(r'[a-f0-9]{40}\Z')


def normalized(value):
    return ' '.join(value.casefold().split())


def proposal_key(bet):
    target = normalized(bet.get('category') or bet.get('target') or bet['segment'])
    mechanism = normalized(bet.get('mechanism') or bet['hypothesis'])
    if not target or not mechanism:
        raise ValueError('A bet requires a target and mechanism')
    return target, sha256(f'{target}\0{mechanism}'.encode()).hexdigest()


def rejection_reason(db, bet):
    target, identity = proposal_key(bet)
    if db.execute('SELECT 1 FROM candidate_bet WHERE identity = ?', (identity,)).fetchone():
        return 'mechanism already proposed for this target'
    if (lineage := bet.get('lineage_issue')) and not db.execute(
            "SELECT 1 FROM candidate_bet WHERE issue = ? AND state = 'retired'", (lineage,)).fetchone():
        return 'the cited lineage is not a scored retired candidate'
    if bet.get('novelty') != 'tweak':
        return None
    if db.execute("""SELECT 1 FROM candidate_bet WHERE target = ? AND novelty = 'tweak'
            AND state IN ('queued', 'building', 'gating', 'blocked', 'passed')""", (target,)).fetchone():
        return 'a parameter tweak already targets this failure'
    last = db.execute("""SELECT novelty, state FROM candidate_bet
        WHERE target = ? AND state IN ('retired', 'promoted') ORDER BY generation DESC LIMIT 1""",
                      (target,)).fetchone()
    if last == ('tweak', 'retired'):
        return 'the next bet after a failed tweak must be structural'
    return None


def register(db, bet, issue):
    target, identity = proposal_key(bet)
    current = db.execute('SELECT identity FROM candidate_bet WHERE issue = ?', (issue,)).fetchone()
    if current:
        if current[0] != identity:
            raise ValueError(f'Issue #{issue} already tracks a different mechanism')
        return
    reason = rejection_reason(db, bet)
    if reason:
        raise ValueError(f'Cannot queue #{issue}: {reason}')
    db.execute("""INSERT INTO candidate_bet
        (issue, identity, target, mechanism, lens, novelty, success, refuted, state, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)""",
               (issue, identity, target, bet.get('mechanism') or bet['hypothesis'],
                bet.get('lens', 'convergence'), bet.get('novelty', 'structural'),
                bet['success'], bet['refuted'], now()))
    db.execute('INSERT INTO candidate_job (issue, segment, category, lineage) VALUES (?, ?, ?, ?)',
               (issue, bet.get('segment'), bet.get('category'), bet.get('lineage_issue') or None))


def begin_gate(db, issue, candidate, base, lane):
    row = db.execute('SELECT state, candidate, base, lane FROM candidate_bet WHERE issue = ?',
                     (issue,)).fetchone()
    if row is None:
        return False
    if not REVISION.fullmatch(candidate) or not REVISION.fullmatch(base) or candidate == base or lane not in LANES:
        raise ValueError('A bet needs distinct exact commits and a Java lane')
    if row == ('gating', candidate, base, lane):
        return True
    if row[0] == 'building' and (row[2], row[3]) != (base, lane):
        raise ValueError(f'Bet #{issue} is assigned to another base or lane')
    if row[0] not in ('queued', 'building'):
        raise ValueError(f'Bet #{issue} is already {row[0]}')
    db.execute("""UPDATE candidate_bet SET state = 'gating', candidate = ?, base = ?, lane = ?, updated_at = ?
        WHERE issue = ?""", (candidate, base, lane, now(), issue))
    return True


def apply_gate(db, digest, receipt):
    if receipt.get('override') or not receipt.get('measured_scope'):
        return
    invalid = receipt.get('invalid_segments') or (receipt.get('held_out') or {}).get('invalid_segments')
    state = 'passed' if receipt['verdict'] == 'PASS' else 'blocked' if invalid else 'retired'
    db.execute("""UPDATE candidate_bet SET state = ?, updated_at = ?,
        generation = (SELECT generation FROM gate_generation WHERE receipt_sha256 = ?)
        WHERE state = 'gating' AND candidate = ? AND base = ? AND lane = ?
          AND (? IS NULL OR issue = ?)
          AND NOT EXISTS (SELECT 1 FROM candidate_transfer t WHERE t.issue = candidate_bet.issue
                          AND t.profile_sha256 <> coalesce(?, ''))""",
               (state, receipt.get('completed_at') or now(), digest, receipt['candidate'], receipt['base'], receipt['host'],
                receipt.get('bet_issue'), receipt.get('bet_issue'),
                (receipt.get('baritone_sha256') or {}).get('candidate')))


def inventory(db):
    with closing(db.cursor()) as cursor:
        cursor.row_factory = sqlite3.Row
        cursor.execute("""SELECT b.*, g.reason AS gate_reason, g.receipt AS gate_receipt,\n                   j.segment, j.category, j.lineage, j.reason AS worker_reason,
                   t.receipt_issue, t.profile_path, t.profile_sha256
            FROM candidate_bet b LEFT JOIN gate_generation g USING (generation)\n                LEFT JOIN candidate_job j USING (issue) LEFT JOIN candidate_transfer t USING (issue) ORDER BY b.issue""")
        return [dict(row) for row in cursor.fetchall()]
