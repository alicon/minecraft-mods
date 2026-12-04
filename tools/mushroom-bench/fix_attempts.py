"""Record comparable category measurements and report repeated patching."""

from collections import defaultdict
from contextlib import closing
import hashlib
import json
import os
import sqlite3

from file_violations import Github, filing_lock, reconcile
from gate import SIGNIFICANCE


SCHEMA = """
CREATE TABLE IF NOT EXISTS fix_attempt (
    id INTEGER PRIMARY KEY, category TEXT NOT NULL, revision TEXT NOT NULL, gate_file TEXT NOT NULL,
    rate_before REAL NOT NULL, rate_after REAL NOT NULL, p REAL NOT NULL, effective INT NOT NULL,
    at TEXT NOT NULL, base TEXT NOT NULL, host TEXT NOT NULL, tick_rate INT NOT NULL, suite TEXT NOT NULL,
    bridge TEXT NOT NULL, evidence TEXT NOT NULL, UNIQUE (category, revision, base, host, tick_rate, suite, bridge, evidence)
);
"""
ARCHITECTURE_LABEL = 'architecture-suspect'


def fingerprint(value):
    return hashlib.sha256(value.encode()).hexdigest()


def repeated_patching(attempts):
    latest = {}
    first_rate = {}
    for revision, host, tick_rate, suite, bridge, before, after, effective in attempts:
        cohort = (host, tick_rate, suite, bridge)
        first_rate.setdefault(cohort, before)
        latest.pop((revision, cohort), None)
        latest[revision, cohort] = (after, bool(effective))

    revisions = defaultdict(bool)
    by_cohort = defaultdict(list)
    for (revision, cohort), (after, effective) in latest.items():
        revisions[revision] |= effective
        by_cohort[cohort].append(after)
    return len(revisions), (
        sum(not effective for effective in revisions.values()) >= 2
        or any(len(rates) >= 3 and rates[-1] >= first_rate[cohort] / 2
               for cohort, rates in by_cohort.items())
    )


def record_attempts(db, path, receipt):
    counts = receipt.get('category_counts', {})
    if not counts or receipt.get('invalid_segments') or set(receipt['measured_scope']) != set(receipt['scope']):
        return False

    a_total, b_total = (receipt['category_trial_totals'][side] for side in ('base', 'candidate'))
    now_suspect = False
    for claim, count in counts.items():
        category = claim.removeprefix('category:')
        a, b = count['base'], count['candidate']
        p = receipt['claims'][claim]
        if not (claim.startswith('category:') and category.strip() and 0 <= a <= a_total and 0 <= b <= b_total
                and a_total > 0 and b_total > 0 and 0 <= p <= 1):
            raise ValueError(f'Invalid measured category evidence for {claim}')
        evidence = fingerprint(json.dumps([receipt['attempts'], a, a_total, b, b_total, p], sort_keys=True))
        db.execute('''INSERT INTO category (key, example, first_seen, status) VALUES (?, ?, ?, 'open')
            ON CONFLICT(key) DO NOTHING''', (category, category, receipt['at']))
        db.execute('''INSERT INTO fix_attempt
            (category, revision, gate_file, rate_before, rate_after, p, effective, at,
             base, host, tick_rate, suite, bridge, evidence)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING''',
                   (category, receipt['candidate'], str(path), a / a_total, b / b_total, p,
                    b < a and p < SIGNIFICANCE, receipt['at'], receipt['base'], receipt['host'],
                    receipt['tick_rate'], receipt['suite_sha256'], receipt['bridge_sha256'], evidence))
        attempts = db.execute('''SELECT revision, host, tick_rate, suite, bridge, rate_before, rate_after, effective
            FROM fix_attempt WHERE category = ? ORDER BY id''', (category,))
        total, alarm = repeated_patching(attempts)
        db.execute('''UPDATE category SET fix_attempts = ?,
            status = CASE WHEN ? AND status = 'open' THEN ? ELSE status END WHERE key = ?''',
                   (total, alarm, ARCHITECTURE_LABEL, category))
        status = db.execute('SELECT status FROM category WHERE key = ?', (category,)).fetchone()[0]
        now_suspect |= status == ARCHITECTURE_LABEL
    return now_suspect


def architecture_items(db):
    rows = db.execute('''SELECT c.key, f.revision, f.base, f.host, f.tick_rate, f.rate_before, f.rate_after,
            f.p, f.effective, f.gate_file, f.bridge, f.evidence
        FROM category AS c JOIN fix_attempt AS f ON c.key = f.category WHERE c.status = ? ORDER BY c.key, f.id''',
                      (ARCHITECTURE_LABEL,))
    for category, revision, base, host, tick_rate, before, after, p, effective, gate, bridge, proof in rows:
        identity = fingerprint(category)
        short_title = ' '.join(category.split())[:190]
        result = 'effective' if effective else 'no measurable improvement'
        yield {
            'marker': f'<!-- mushroom-architecture:{identity} -->',
            'evidence_marker': f'<!-- mushroom-fix:{fingerprint(f"{revision}:{base}:{host}:{tick_rate}:{bridge}:{proof}")} -->',
            'title': f'Architecture suspect · {short_title} [{identity[:10]}]',
            'evidence': (f'Category `{category}` goes to the convergence review in #198.\n\n'
                         f'- Candidate `{revision}` against `{base}` on {host} at {tick_rate} TPS\n'
                         f'- Category rate {before:.2%} → {after:.2%}, p = {p:.4f}, {result}\n'
                         f'- Gate file `{gate}`'),
        }


def sync_architecture(qa_home, database):
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        has_attempts = db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fix_attempt'").fetchone()
        items = list(architecture_items(db)) if has_attempts else []
    if not items:
        return []
    token = os.environ.get('GH_TOKEN') or os.environ.get('GITHUB_TOKEN')
    if not token:
        raise ValueError('Set GH_TOKEN or GITHUB_TOKEN to file pending architecture issues')
    github = Github('alicon/minecraft-mods', token, label=ARCHITECTURE_LABEL, label_color='5319e7',
                    label_description='Repeated benchmark fixes need convergence review')
    knowledge = qa_home / 'knowledge'
    with filing_lock(knowledge / 'architecture-filing.lock'):
        return reconcile(github, items, knowledge / 'architecture-filing.json')
