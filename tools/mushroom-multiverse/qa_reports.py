"""Agent submissions and evidence-backed credit for QA discoveries and fixes."""

import re

from audit import BUG_TEST_TYPES, decode, identity, now, put

DISCOVERY_FIELDS = ("agent", "fingerprint", "area", "title", "expected", "actual", "evidence")
FIX_FIELDS = ("agent", "bug_id", "commit", "artifact", "summary", "baseline", "replay")
AREAS = {"Game and pack", "Test harness"}
SLUG = r"[a-z0-9]+(?:[.-][a-z0-9]+)*"
KEY = r"[0-9a-f]{24}"
SHA256 = r"[0-9a-f]{64}"


def field(data, name, limit, pattern=None):
    value = data.get(name)
    if (not isinstance(value, str) or not 0 < len(value.strip()) <= limit
            or any(ord(char) < 32 and char != "\n" for char in value)
            or (pattern and not re.fullmatch(pattern, value))):
        raise ValueError(f"Invalid {name}.")
    return value.strip()


def validate(data, fields):
    if not isinstance(data, dict) or set(data) != set(fields):
        raise ValueError("Expected exactly these fields: " + ", ".join(fields))


def record(db, key, kinds):
    row = db.execute("SELECT * FROM records WHERE id=?", (key,)).fetchone()
    if not row or row["kind"] not in kinds:
        raise ValueError(f"Evidence record {key} is unavailable for this operation.")
    return decode(row)


def evidence(db, key):
    row = record(db, key, {"run", "evidence", "failure", "screenshot"})
    if not row["run_id"] or row["platform"] not in BUG_TEST_TYPES - {"Project"}:
        raise ValueError("Link evidence from a specific playtest run.")
    return row


def report_bug(db, data):
    validate(data, DISCOVERY_FIELDS)
    agent = field(data, "agent", 64, SLUG)
    fingerprint = field(data, "fingerprint", 120, SLUG)
    area = field(data, "area", 32)
    if area not in AREAS:
        raise ValueError("Area must be Game and pack or Test harness.")
    title = field(data, "title", 150)
    expected = field(data, "expected", 1600)
    actual = field(data, "actual", 1600)
    proof = evidence(db, field(data, "evidence", 24, KEY))
    bug_id = identity("agent-bug-v1", fingerprint)
    report_id = identity("agent-observation-v1", bug_id, proof["platform"], proof["run_id"])
    at = now()

    # Serialize competing discoveries and preserve the first reporter through retries.
    db.execute("BEGIN IMMEDIATE")
    bug = db.execute("SELECT * FROM records WHERE id=?", (bug_id,)).fetchone()
    if bug is None:
        put(db, bug_id, "bug", at, proof["platform"], title, expected + "\n\n" + actual,
            proof["run_id"], proof["source"], meta={"agent": agent, "fingerprint": fingerprint,
                                                  "area": area, "evidence": proof["id"]})
    elif decode(bug)["meta"]["area"] != area:
        raise ValueError("This fingerprint is already registered in a different area.")
    if not db.execute("SELECT 1 FROM records WHERE id=?", (report_id,)).fetchone():
        put(db, report_id, "bug-observation", at, proof["platform"], title, expected + "\n\n" + actual,
            proof["run_id"], proof["source"], meta={"bug_id": bug_id, "agent": agent, "evidence": proof["id"]})
    owner = record(db, bug_id, {"bug"})["meta"]["agent"]
    submitter = record(db, report_id, {"bug-observation"})["meta"]["agent"]
    return {"bug_id": bug_id, "report_id": report_id, "discovery_credit": owner,
            "observation_credit": submitter}


def proof_problem(before, after, fingerprint, artifact, commit):
    a, b = before["meta"].get("qa_proof"), after["meta"].get("qa_proof")
    if not isinstance(a, dict) or not isinstance(b, dict):
        return "Awaiting structured failure and replay evidence from the harness."
    keys = ("scenario", "check", "variation")
    if any(a.get(key) in (None, "") or a[key] != b.get(key) for key in keys):
        return "Replay must use the same scenario, assertion and variation."
    if b.get("revision") and b["revision"] != commit:
        return "The replay was built from a different commit."
    if a["check"] != fingerprint:
        return "The harness assertion does not match the bug fingerprint."
    if (a.get("result"), b.get("result")) != ("failed", "passed"):
        return "The baseline must fail the assertion and the replay must pass it."
    old_artifact = a.get("artifact")
    if (not isinstance(old_artifact, str) or not re.fullmatch(SHA256, old_artifact)
            or old_artifact == artifact or b.get("artifact") != artifact):
        return "The failing and fixed artifacts must have distinct recorded digests."
    return ""


def report_fix(db, data):
    validate(data, FIX_FIELDS)
    agent = field(data, "agent", 64, SLUG)
    bug = record(db, field(data, "bug_id", 24, KEY), {"bug"})
    commit = field(data, "commit", 40, r"[0-9a-f]{40}")
    artifact = field(data, "artifact", 64, SHA256)
    summary = field(data, "summary", 1600)
    baseline = evidence(db, field(data, "baseline", 24, KEY))
    replay = evidence(db, field(data, "replay", 24, KEY))
    if baseline["platform"] != replay["platform"] or baseline["run_id"] == replay["run_id"]:
        raise ValueError("A fix requires two distinct runs on the same platform.")
    claim = identity("agent-fix-claim-v1", bug["id"], commit, replay["platform"], replay["run_id"])
    fix_id = "agent-" + bug["id"]
    platform = replay["platform"]
    at = now()
    db.execute("BEGIN IMMEDIATE")
    existing = db.execute("SELECT id FROM records WHERE id=?", (claim,)).fetchone()
    if not existing:
        put(db, claim, "fix-submission", at, platform, bug["title"], summary, replay["run_id"],
            replay["source"], meta={"bug_id": bug["id"], "agent": agent, "commit": commit, "artifact": artifact,
                                    "baseline": baseline["id"], "replay": replay["id"]})
    saved = record(db, claim, {"fix-submission"})
    meta = saved["meta"]
    if meta["artifact"] != artifact or (meta["baseline"], meta["replay"]) != (baseline["id"], replay["id"]):
        raise ValueError("This replay already has a submission with different evidence.")
    problem = proof_problem(baseline, replay, bug["meta"]["fingerprint"], artifact, commit)
    credit = db.execute("SELECT json_extract(meta,'$.agent') FROM records "
                        "WHERE kind='bugfix' AND json_extract(meta,'$.fix_id')=? ORDER BY at,id LIMIT 1",
                        (fix_id,)).fetchone()
    if not problem:
        owner = credit[0] if credit else meta["agent"]
        key = identity("bugfix", fix_id, platform)
        if not db.execute("SELECT 1 FROM records WHERE id=?", (key,)).fetchone():
            put(db, key, "bugfix", at, platform, bug["title"], saved["body"], replay["run_id"],
                replay["source"], meta={**meta, "fix_id": fix_id, "agent": owner, "verified_by": meta["agent"],
                                       "area": bug["meta"]["area"], "verification": "Harness failure and replay"})
        return {"submission_id": claim, "status": "verified", "fix_id": fix_id, "fix_credit": owner}
    return {"submission_id": claim, "status": "submitted", "reason": problem}


def agent_credit(db, agent):
    agent = field({"agent": agent}, "agent", 64, SLUG)
    rows = db.execute("""
        SELECT kind, count(DISTINCT CASE WHEN kind='bugfix' THEN json_extract(meta,'$.fix_id') ELSE id END)
        FROM records WHERE kind IN ('bug','bug-observation','bugfix','fix-submission')
        AND json_extract(meta,'$.agent')=? GROUP BY kind
    """, (agent,))
    counts = dict(rows)
    return {"agent": agent, "discoveries": counts.get("bug", 0), "observations": counts.get("bug-observation", 0),
            "verified_fixes": counts.get("bugfix", 0), "fix_submissions": counts.get("fix-submission", 0)}
