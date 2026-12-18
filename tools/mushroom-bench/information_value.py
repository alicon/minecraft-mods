"""Information value of scored outcomes from identical QA inputs."""

from contextlib import closing, contextmanager
from hashlib import sha256
import json
from math import log2
from pathlib import Path
import sqlite3

from regression_guards import END_ENTRY, END_ENTRY_SPOT_CHECK_SECONDS
from results import normalize_category, wilson95


INPUTS = ('mod_build', 'harness', 'minecraft', 'scenario', 'fixture', 'platform', 'lane')
IDENTICAL_LIMIT = 5
CI_WIDTH_LIMIT = 0.20
HEARTBEAT_SECONDS = 4 * 60 * 60
DATABASE = Path('knowledge/knowledge.sqlite3')
SCHEMA = '''CREATE TABLE IF NOT EXISTS qa_sample (
    run_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, lane TEXT NOT NULL,
    inputs TEXT NOT NULL, intent TEXT NOT NULL, purpose TEXT, started REAL NOT NULL,
    settled_at_start INTEGER NOT NULL, outcome TEXT, finished TEXT, category TEXT, report TEXT
);
CREATE TABLE IF NOT EXISTS qa_sample_world (
    run_id TEXT PRIMARY KEY REFERENCES qa_sample(run_id),
    identity TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS qa_sample_fingerprint ON qa_sample(fingerprint, started);
CREATE INDEX IF NOT EXISTS qa_sample_lane ON qa_sample(lane, intent, started);
'''


def fingerprint(inputs):
    if set(inputs) != set(INPUTS) or any(not isinstance(value, str) or not value.strip() for value in inputs.values()):
        raise ValueError('A QA fingerprint requires all seven immutable inputs')
    canonical = json.dumps({field: inputs[field] for field in INPUTS}, separators=(',', ':'))
    return sha256(canonical.encode()).hexdigest()


def information(outcomes):
    """Summarize chronological valid gameplay outcomes, excluding rig failures."""
    scored = [outcome for outcome in outcomes if outcome in ('pass', 'fail')]
    n = len(scored)
    if not n:
        return {'n': 0, 'p': None, 'entropy': None, 'ci95_width': None,
                'streak': 0, 'settled': False, 'known_failure': False}
    passes = scored.count('pass')
    p = passes / n
    entropy = -(p * log2(p) + (1 - p) * log2(1 - p)) if 0 < p < 1 else 0.0
    low, high = wilson95(passes, n)
    last = scored[-1]
    streak = 0
    for outcome in reversed(scored):
        if outcome != last:
            break
        streak += 1
    deterministic = streak >= IDENTICAL_LIMIT
    return {'n': n, 'p': p, 'entropy': entropy, 'ci95_width': high - low, 'streak': streak,
            'settled': deterministic or high - low <= CI_WIDTH_LIMIT,
            'known_failure': deterministic and last == 'fail'}


@contextmanager
def samples(home, *, write=False):
    path = home / DATABASE
    if write:
        path.parent.mkdir(parents=True, exist_ok=True)
    location = str(path) if write else path.resolve().as_uri() + '?mode=ro'
    with closing(sqlite3.connect(location, uri=not write, timeout=5)) as db:
        if write:
            db.executescript(SCHEMA)
            with db:
                db.execute('BEGIN IMMEDIATE')
                yield db
        else:
            yield db


def history(db, key):
    rows = db.execute("SELECT outcome FROM qa_sample WHERE fingerprint=? AND outcome IN ('pass','fail')"
                      ' ORDER BY started, run_id', (key,))
    return information(outcome for outcome, in rows)


def last_heartbeat(db, lane):
    return db.execute("SELECT max(started) FROM qa_sample WHERE lane=? AND intent='heartbeat'", (lane,)).fetchone()[0]


def heartbeat_ready(db, lane, at):
    last = last_heartbeat(db, lane)
    return last is None or at >= last + HEARTBEAT_SECONDS


def end_entry_spot_check_ready(db, lane, at):
    last = db.execute(
        """SELECT max(started) FROM qa_sample WHERE lane=?
           AND json_extract(inputs, '$.scenario')=?""", (lane, END_ENTRY)
    ).fetchone()[0]
    return last is None or at >= last + END_ENTRY_SPOT_CHECK_SECONDS


def reserve(db, run, inputs, intent, at, *, purpose=None, budget=None, world=None, priority=None):
    """Check the policy and account for the run before committing a slot."""
    if intent not in ('routine', 'heartbeat', 'soak', 'gate', 'rung', 'rung-maintenance'):
        raise ValueError('Unknown QA run intent')
    if intent in ('soak', 'gate'):
        if not isinstance(purpose, str) or not purpose.strip() or type(budget) is not int or budget < 1:
            raise ValueError('A soak or gate needs a declared purpose and finite run budget')
        spent = db.execute('SELECT count(*) FROM qa_sample WHERE lane=? AND intent=? AND purpose=?',
                           (inputs['lane'], intent, purpose)).fetchone()[0]
        if spent >= budget:
            return False
    key = fingerprint(inputs)
    stats = history(db, key)
    end_entry = inputs['scenario'] == END_ENTRY
    faded = priority is not None and priority.faded
    if intent == 'routine' and (stats['settled'] or faded or end_entry and not (priority and priority.churn)):
        return False
    if intent == 'heartbeat':
        lane = inputs['lane']
        if stats['known_failure'] or not heartbeat_ready(db, lane, at):
            return False
        if end_entry and not end_entry_spot_check_ready(db, lane, at):
            return False
        if not end_entry and not stats['settled'] and not (faded and priority.spot_due):
            return False
    changed = db.execute('INSERT INTO qa_sample VALUES (?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL) ON CONFLICT DO NOTHING',
                         (run, key, inputs['lane'], json.dumps(inputs, sort_keys=True), intent, purpose, at,
                         int(stats['settled'] or faded))).rowcount
    if changed and world:
        db.execute('INSERT INTO qa_sample_world VALUES (?, ?)', (run, world))
    return changed == 1


def finish(db, run, outcome, finished, report, *, reason=None, kind=None):
    """Attach a native receipt to an admitted run and surface known failures."""
    if outcome not in (None, 'pass', 'fail'):
        raise ValueError('A scored QA outcome must be pass or fail')
    row = db.execute('SELECT fingerprint, inputs, finished FROM qa_sample WHERE run_id=?', (run,)).fetchone()
    if row is None or row[2] is not None:
        return
    key, inputs = row[0], json.loads(row[1])
    category = f'{inputs["platform"]} {inputs["scenario"]}: {normalize_category(reason)}' if outcome == 'fail' and reason else None
    db.execute('UPDATE qa_sample SET outcome=?, finished=?, report=?, category=? WHERE run_id=?',
               (outcome, finished, str(report), category, run))
    if category and history(db, key)['known_failure']:
        # The native run receipt remains the source of truth for the finding.
        db.execute('''INSERT INTO category (key, example, first_seen, segment, kind, status)
                      VALUES (?,?,?,?,?,'open') ON CONFLICT DO NOTHING''',
                   (category, str(report), finished, inputs['scenario'], kind))
        db.execute('''INSERT INTO run (id,revision,segment,fixture,source,outcome,category,report,finished_at)
                      VALUES (?,?,?,?,'scheduled-qa',?,?,?,?) ON CONFLICT DO NOTHING''',
                   (run, inputs['mod_build'], inputs['scenario'], inputs['fixture'],
                    {'mushroom': 'fail-mushroom', 'bot': 'fail-bot'}.get(kind, 'fail-harness'),
                    category, str(report), finished))


def recent_outcomes(db, lane, at):
    """Steward's six-hour window, restricted to public routine work in this lane."""
    groups = {}
    for raw, outcome, category in db.execute("""
            SELECT inputs,outcome,category FROM qa_sample WHERE lane=? AND intent='routine'
              AND started BETWEEN ? AND ? AND outcome IN ('pass','fail') ORDER BY started""",
            (lane, at - 6 * 3600, at)):
        inputs = json.loads(raw)
        key = tuple(inputs[k] for k in ('mod_build','harness','minecraft','scenario'))
        groups.setdefault(key, []).append((inputs['fixture'], outcome, category))
    return groups


def information_yield(history, fixture):
    """Estimate a new pass or failure signature. Preserve uncertainty on mixed fixtures."""
    same = [(outcome, reason) for world, outcome, reason in history if world == fixture]
    if len(same) >= 3 and len(set(same)) == 1:
        return 0.0
    # An unseen world can add a pass. Failure categories count once across worlds.
    seen_pass = any(outcome == 'pass' for outcome, _ in same)
    passes = sum(outcome == 'pass' for _, outcome, _ in history)
    reasons = {reason for _, outcome, reason in history if outcome == 'fail'}
    return (1 + (0 if seen_pass else passes) + len(reasons)) / (1 + len(history))


def expected_novelty(db, inputs, at, *, groups=None):
    if groups is None:
        groups = recent_outcomes(db, inputs['lane'], at)
    key = tuple(inputs[k] for k in ('mod_build','harness','minecraft','scenario'))
    return information_yield(groups.get(key, []), inputs['fixture'])
