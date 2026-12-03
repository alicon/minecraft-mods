from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3

from quests import MILESTONES

SOURCE = Path(__file__).resolve().parent
QA_HOME = Path(os.environ.get("MUSHROOM_QA_HOME", Path.home() / "Library/Application Support/MushroomQA"))
ROOT = Path(os.environ.get("MUSHROOM_MULTIVERSE_STATE", QA_HOME / "multiverse"))
DB = ROOT / "audit.sqlite3"
UTC = timezone.utc
SAMPLE_TTL = 150
STALL_TIMEOUT = 30 * 60
BUG_TEST_TYPES = {
    "Mac · Java", "Windows · Java", "Mac · Bedrock", "Windows · Bedrock",
    "Switch · Bedrock", "Bedrock server", "Project",
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, at TEXT NOT NULL, platform TEXT NOT NULL,
  run_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, source TEXT NOT NULL,
  image TEXT NOT NULL, meta TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS timeline ON records(kind, at DESC);
CREATE INDEX IF NOT EXISTS run_timeline ON records(run_id, at DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS search_records USING fts5(id UNINDEXED, title, body, platform, run_id);
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY, record_id TEXT NOT NULL, parent INTEGER,
  at TEXT NOT NULL, author TEXT NOT NULL, role TEXT NOT NULL,
  kind TEXT NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open',
  FOREIGN KEY(record_id) REFERENCES records(id), FOREIGN KEY(parent) REFERENCES feedback(id)
);
CREATE INDEX IF NOT EXISTS feedback_threads ON feedback(record_id, at);
CREATE TABLE IF NOT EXISTS imports (
  source TEXT PRIMARY KEY, stamp TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS activity (
  platform TEXT NOT NULL, run_id TEXT NOT NULL, seen INTEGER NOT NULL, started INTEGER NOT NULL,
  state TEXT NOT NULL, reason TEXT NOT NULL, PRIMARY KEY(platform,run_id,seen)
);
CREATE INDEX IF NOT EXISTS activity_seen ON activity(seen);
CREATE INDEX IF NOT EXISTS activity_run ON activity(platform,run_id,seen DESC);
CREATE TABLE IF NOT EXISTS quest_observations (
  platform TEXT NOT NULL, run_id TEXT NOT NULL, seen INTEGER NOT NULL, quest TEXT NOT NULL,
  PRIMARY KEY(platform,run_id,seen)
);
CREATE TABLE IF NOT EXISTS campaign_saves (
  id TEXT PRIMARY KEY, campaign TEXT NOT NULL, run_record TEXT NOT NULL,
  title TEXT NOT NULL, saved_at TEXT NOT NULL, milestone INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS campaign_save_history ON campaign_saves(campaign,saved_at);
"""

def now():
    return datetime.now(UTC).isoformat(timespec="seconds")

def file_time(path):
    return datetime.fromtimestamp(path.stat().st_mtime, UTC).isoformat(timespec="seconds")

def identity(*parts):
    return hashlib.sha256("\0".join(map(str, parts)).encode()).hexdigest()[:24]

@contextmanager
def connect(path=DB):
    conn = sqlite3.connect(path, timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        with conn:
            yield conn
    finally:
        conn.close()

def initialize():
    ROOT.mkdir(mode=0o700,parents=True,exist_ok=True)
    (ROOT/"assets").mkdir(mode=0o700,exist_ok=True)
    with connect() as db:
        db.execute("PRAGMA journal_mode = WAL")
        db.executescript(SCHEMA)

def put(db, key, kind, at, platform, title, body="", run_id="", source="", image="", meta=None):
    data = (key, kind, at, platform, run_id, title, body, source, image, json.dumps(meta or {}, ensure_ascii=False))
    cur = db.execute("""
      INSERT INTO records VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, at=excluded.at,
        platform=excluded.platform, run_id=excluded.run_id, title=excluded.title,
        body=excluded.body, source=excluded.source, image=excluded.image, meta=excluded.meta
      WHERE records.kind!=excluded.kind OR records.at!=excluded.at OR records.platform!=excluded.platform
        OR records.run_id!=excluded.run_id OR records.title!=excluded.title OR records.body!=excluded.body
        OR records.source!=excluded.source OR records.image!=excluded.image OR records.meta!=excluded.meta
    """, data)
    if cur.rowcount:
        db.execute("DELETE FROM search_records WHERE id=?", (key,))
        db.execute("INSERT INTO search_records VALUES (?,?,?,?,?)", (key,title,body,platform,run_id))

def decode(row):
    result = dict(row)
    result["meta"] = json.loads(result["meta"])
    return result

def bug_evidence(db, fix_id):
    return {row["platform"]: row["source"] for row in db.execute(
        "SELECT platform,source FROM records WHERE kind='bugfix' AND json_extract(meta,'$.fix_id')=? "
        "ORDER BY platform", (fix_id,))}

def run_summary(db, platform, run, meta):
    row = db.execute("SELECT quest FROM quest_observations WHERE platform=? AND run_id=? "
                     "ORDER BY seen DESC LIMIT 1", (platform,run)).fetchone()
    quest = json.loads(row["quest"]) if row else {}
    mode = (quest.get("mode") or meta.get("mode") or "").lower()
    prefix = {"restore":"Restored", "restored":"Restored", "fresh":"Fresh", "assisted":"Assisted"}.get(mode)
    title = {
        "main": "Survival expedition",
        "side": quest.get("objective") or "Side quest",
    }.get(quest.get("kind"), "Survival run" if platform.endswith("Java") else "Playtest run")
    if prefix and quest.get("kind") != "side":
        title = f"{prefix} {title[0].lower()}{title[1:]}"
    return f"{platform} · {title}", quest

def saved_campaigns(db, *, recent=False):
    order = "saved_at DESC,best DESC" if recent else "best DESC,saved_at DESC"
    rows = db.execute(f"""
        WITH ranked AS (
          SELECT c.*, max(milestone) OVER (PARTITION BY campaign) AS best,
                 row_number() OVER (PARTITION BY campaign ORDER BY saved_at DESC,c.id) AS latest
          FROM campaign_saves c JOIN records r ON r.id=c.run_record
        )
        SELECT campaign,run_record,title,saved_at,best FROM ranked
        WHERE latest=1 ORDER BY {order},campaign LIMIT 5
    """)
    return [dict(row, milestone=MILESTONES[row["best"]][1],
                 percent=round(100 * row["best"] / (len(MILESTONES) - 1))) for row in rows]


def bug_counts(db):
    categories = {
        **{platform: {platform} for platform in sorted(BUG_TEST_TYPES)},
        "Java": {"Mac · Java", "Windows · Java"},
        "Bedrock": {"Mac · Bedrock", "Windows · Bedrock", "Switch · Bedrock", "Bedrock server"},
        "Mac": {"Mac · Java", "Mac · Bedrock"}, "PC": {"Windows · Java", "Windows · Bedrock"},
        "Switch": {"Switch · Bedrock"},
    }
    verified = [(row["platform"], json.loads(row["meta"])) for row in
                db.execute("SELECT platform,meta FROM records WHERE kind='bugfix'")]
    fixes = [(platform, meta["fix_id"], meta.get("area")) for platform, meta in verified if meta.get("fix_id")]
    return {"total": len({key for _, key, _ in fixes}),
            "by_type": {label: len({key for platform, key, _ in fixes if platform in group})
                        for label, group in categories.items()},
            "by_area": {area: len({key for _, key, found in fixes if found == area})
                        for area in ("Game and pack", "Test harness")}}

def records(db, *, q="", kind="", platform="", run="", limit=40, offset=0, oldest=False):
    terms = re.findall(r"[^\W_]+(?:[_-][^\W_]+)*", q[:240], flags=re.UNICODE)[:12]
    from_table = "records r"
    predicates, values = [], []
    if terms:
        from_table += " JOIN search_records s ON s.id=r.id"
        predicates.append("search_records MATCH ?")
        values.append(" AND ".join('"' + term.replace('"','""') + '"' for term in terms))
    for column, value in (("kind", kind), ("platform", platform), ("run_id", run)):
        if value:
            predicates.append(f"r.{column}=?")
            values.append(value)
    where = " WHERE " + " AND ".join(predicates) if predicates else ""
    if kind == "bugfix":
        # Timeline lanes retain their individual markers. The filtered list shows each fix once.
        from_table = f"""records r JOIN (
            SELECT min(r.id) AS id FROM {from_table}{where}
            GROUP BY coalesce(json_extract(r.meta, '$.fix_id'), r.id)
        ) fixes ON fixes.id=r.id"""
        where = ""
    count = db.execute(f"SELECT count(*) FROM {from_table}{where}", values).fetchone()[0]
    order = "ASC" if oldest else "DESC"
    query = f"SELECT r.* FROM {from_table}{where} ORDER BY r.at {order}, r.id LIMIT ? OFFSET ?"
    items = [decode(row) for row in db.execute(query, values+[limit,offset])]
    if kind == "bugfix":
        for item in items:
            item["meta"]["evidence"] = bug_evidence(db, item["meta"].get("fix_id"))
    for item in items:
        if item["kind"] == "run":
            item["display_title"], item["quest"] = run_summary(db, item["platform"], item["run_id"], item["meta"])
    return {"total": count, "items": items}

def stall_since(db, platform, run, sampled):
    cursor = sampled
    for seen, state in db.execute("""
        SELECT seen,state FROM activity WHERE platform=? AND run_id=? AND seen<=?
        ORDER BY seen DESC
    """, (platform, run, sampled)):
        if state != "attention" or cursor - seen > SAMPLE_TTL:
            break
        cursor = seen
    return cursor


def stall_recovery(db, platform, run, sampled, clock):
    since = stall_since(db, platform, run, sampled)
    cutoff = datetime.fromtimestamp(clock, UTC).isoformat(timespec="seconds")
    rows = [dict(zip(("id", "at", "title", "body", "type", "resumed", "guidance", "closed"), row)) for row in db.execute("""
        SELECT id,at,title,body,
               CASE WHEN kind='rewind' THEN 'attempt' ELSE json_extract(meta,'$.remediation_type') END,
               json_extract(meta,'$.resumed'), json_extract(meta,'$.guidance'), json_extract(meta,'$.closed')
        FROM records WHERE platform=? AND run_id=? AND at<=?
          AND (kind='rewind' OR json_extract(meta,'$.remediation_type') IN ('attempt','review','disposition'))
        ORDER BY at DESC,id
    """, (platform, run, cutoff))]
    attempts = [row for row in rows if row["type"] == "attempt"]
    review = next((row for row in rows if row["type"] == "review"), None)
    disposition = next((row for row in rows if row["type"] == "disposition"), None)
    reset = max((datetime.fromisoformat(row["at"]).timestamp() for row in attempts if row["resumed"]),
                default=0)
    # Verified gameplay in a later recovery can restart the clock even if the controller trace stayed quiet.
    since = int(max(since, reset))
    return {"since": since, "deadline": since + STALL_TIMEOUT, "age": max(0, clock - since),
            "overdue": clock >= since + STALL_TIMEOUT, "count": len(attempts),
            "attempts": attempts[:12], "review": review, "disposition": disposition}


def run_detail(db, record):
    args = (record["platform"], record["run_id"])
    sample = db.execute("""SELECT seen,state,reason FROM activity
                           WHERE platform=? AND run_id=? ORDER BY seen DESC LIMIT 1""", args).fetchone()
    summary = {}
    if sample:
        summary["activity"] = {"at": datetime.fromtimestamp(sample["seen"], UTC).isoformat(timespec="seconds"),
                               "state": sample["state"], "reason": sample["reason"],
                               "fresh": 0 <= datetime.now(UTC).timestamp() - sample["seen"] <= SAMPLE_TTL}
        if sample["state"] in {"attention", "ended"} and record["platform"].endswith("Java"):
            clock = int(datetime.now(UTC).timestamp())
            if sample["state"] == "attention" and not summary["activity"]["fresh"]:
                clock = sample["seen"]
            recovery = stall_recovery(db, *args, sample["seen"], clock)
            if sample["state"] == "attention" or recovery["disposition"]:
                summary["recovery"] = recovery
    quest = record["quest"]
    for field in ("start", "index"):
        index = quest.get(field)
        if isinstance(index, int) and 0 <= index < len(MILESTONES):
            summary[field] = MILESTONES[index][1]
    summary["issues"] = [dict(row) for row in db.execute("""
        SELECT id,at,title FROM records
        WHERE platform=? AND run_id=? AND kind='failure'
          AND title NOT IN ('gameplay-stall', 'owner-death', 'companion-loss')
        ORDER BY coalesce(json_extract(meta, '$.terminal'), 0) DESC, at DESC, id LIMIT 12
    """, args)]
    if not summary["issues"]:
        marker = db.execute("""
            SELECT id,at,title FROM records WHERE platform=? AND run_id=? AND kind='failure'
            ORDER BY at DESC, id LIMIT 1
        """, args).fetchone()
        if marker:
            summary["issues"] = [dict(marker)]
    return summary

def detail(db, key):
    row = db.execute("SELECT * FROM records WHERE id=?", (key,)).fetchone()
    if not row:
        return None
    result = decode(row)
    if result["kind"] == "bugfix":
        result["meta"]["evidence"] = bug_evidence(db, result["meta"].get("fix_id"))
    if result["kind"] == "run":
        result["display_title"], result["quest"] = run_summary(db, result["platform"], result["run_id"], result["meta"])
        result["run_detail"] = run_detail(db, result)
        result["continuations"] = [decode(child) for child in db.execute("""
            SELECT * FROM records WHERE platform=? AND kind='run'
              AND json_extract(meta,'$.resumed_from')=? ORDER BY at DESC LIMIT 12
        """, (result["platform"], key))]
        if parent := result["meta"].get("resumed_from"):
            prior = db.execute("SELECT * FROM records WHERE id=? AND platform=? AND kind='run'",
                               (parent, result["platform"])).fetchone()
            if prior:
                result["resumed_from"] = decode(prior)
    if result["run_id"]:
        result["timeline"] = [decode(row) for row in db.execute(
            "SELECT * FROM records WHERE run_id=? AND id!=? ORDER BY at DESC LIMIT 200",
            (result["run_id"],key))]
    if result["kind"]=="run" and result["meta"].get("lineages"):
        related = db.execute("""
            SELECT DISTINCT r.* FROM records r, json_each(r.meta, '$.lineages') candidate
            WHERE r.kind='run' AND r.id!=? AND candidate.value IN (SELECT value FROM json_each(?))
            ORDER BY r.at DESC LIMIT 24
        """,(key,json.dumps(result["meta"]["lineages"])))
        result["related_runs"] = [related_attempt(db, decode(attempt)) for attempt in related]
    result["feedback"] = [dict(row) for row in db.execute(
        "SELECT * FROM feedback WHERE record_id=? ORDER BY id", (key,))]
    return result


def related_attempt(db, attempt):
    args = (attempt["platform"], attempt["run_id"])
    reason = db.execute("""
        SELECT id,title FROM records WHERE platform=? AND run_id=? AND kind='failure'
        ORDER BY title LIKE 'Run stopped. %' DESC,
                 title IN ('gameplay-stall', 'owner-death', 'companion-loss'),
                 coalesce(json_extract(meta, '$.terminal'),0) DESC, at DESC, id LIMIT 1
    """, args).fetchone()
    if reason:
        attempt["stop_reason"] = {"id": reason["id"], "title": reason["title"].removeprefix("Run stopped. ")}
    sample = db.execute("""
        SELECT state,seen,reason FROM activity WHERE platform=? AND run_id=?
        ORDER BY seen DESC LIMIT 1
    """, args).fetchone()
    if sample and 0 <= datetime.now(UTC).timestamp() - sample["seen"] <= SAMPLE_TTL:
        attempt["observation"] = {"state": sample["state"], "reason": sample["reason"]}
    return attempt

def submit_feedback(db, *, key, kind, body, author, role, parent=None):
    body = str(body).strip()
    author = str(author).strip()
    if kind not in {"question","suggestion","observation","reply"} or not body or len(body)>4000:
        raise ValueError("Choose a feedback type and enter up to 4,000 characters.")
    if not author or len(author)>60 or role not in {"human","agent"}:
        raise ValueError("Provide a name of up to 60 characters.")
    if not db.execute("SELECT 1 FROM records WHERE id=?",(key,)).fetchone():
        raise ValueError("This evidence record no longer exists.")
    if parent is not None:
        thread = db.execute("SELECT record_id,parent FROM feedback WHERE id=?", (parent,)).fetchone()
        if not thread or thread["record_id"]!=key or thread["parent"] is not None:
            raise ValueError("Choose a review thread on this record.")
    if (kind == "reply") != (parent is not None):
        raise ValueError("Replies must belong to a review thread.")
    cursor = db.execute("INSERT INTO feedback(record_id,parent,at,author,role,kind,body) VALUES (?,?,?,?,?,?,?)",
                        (key,parent,now(),author,role,kind,body))
    return dict(db.execute("SELECT * FROM feedback WHERE id=?",(cursor.lastrowid,)).fetchone())

def review_queue(db, q=""):
    pattern = str(q)[:160].lower()
    rows = [dict(row) for row in db.execute("""
      SELECT f.*, r.title AS record_title, r.kind AS record_kind, r.platform, r.run_id, r.meta,
        (SELECT count(*) FROM feedback WHERE parent=f.id) AS replies
      FROM feedback f JOIN records r ON r.id=f.record_id
      WHERE f.parent IS NULL AND (
        instr(lower(f.body || ' ' || f.author || ' ' || r.title), ?) > 0
        OR EXISTS (SELECT 1 FROM feedback reply WHERE reply.parent=f.id AND instr(lower(reply.body), ?) > 0)
      )
      ORDER BY (f.state='open') DESC, f.id DESC LIMIT 100
    """, (pattern,pattern))]
    for row in rows:
        if row["record_kind"] == "run":
            row["record_title"], _ = run_summary(db, row["platform"], row["run_id"], json.loads(row["meta"]))
        del row["meta"]
    return rows

def resolve_feedback(db, key, state):
    if state not in {"open","resolved"}:
        raise ValueError("Invalid review status.")
    result = db.execute("UPDATE feedback SET state=? WHERE id=? AND parent IS NULL",(state,int(key)))
    if not result.rowcount:
        raise ValueError("Review thread unavailable.")
    return {"state":state}


def export_audit(db):
    return {"records":[decode(row) for row in db.execute("SELECT * FROM records ORDER BY at,id")],
            "feedback":[dict(row) for row in db.execute("SELECT * FROM feedback ORDER BY id")],
            "activity":[dict(row) for row in db.execute("SELECT * FROM activity ORDER BY seen,platform,run_id")]}
