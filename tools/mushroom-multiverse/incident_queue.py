"""Read the supervisor's incident queue and incident worker activity."""

import fcntl
import json
import os
import re
import time

from audit import QA_HOME
from timeline_data import epoch, qa_incidents


def active_server_replay(home, now):
    try:
        status = json.loads((home / "background-bedrock/status.json").read_text())
    except (OSError, ValueError):
        return None
    if (isinstance(status, dict) and status.get("status") == "running"
            and 0 <= now - epoch(status.get("observed_at")) <= 315):
        return status.get("incident_id")
    return None


def worker_activity(meta, incident_id, now):
    if not re.fullmatch(r"[a-f0-9]{16}", incident_id):
        return {}
    try:
        activity = json.loads((meta / "incident-receipts" / (incident_id + ".activity.json")).read_text())
    except (OSError, ValueError):
        return {}
    if not isinstance(activity, dict):
        return {}
    events = activity.get("events", [])
    result = {"events": events[-60:] if isinstance(events, list) else []}
    started_at = activity.get("started_at", 0)
    pid = activity.get("pid")
    if activity.get("finished_at") or not isinstance(started_at, (int, float)) or not 0 <= now - started_at < 900:
        return result
    if not isinstance(pid, int) or pid < 2:
        return result
    try:
        os.kill(pid, 0)
        with (meta / "incident-worker.lock").open("rb") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                return dict(result, live=True, owner=activity.get("owner"), stage=activity.get("stage"))
    except OSError:
        pass
    return result


def incident_queue(db, home=QA_HOME, now=None):
    now = time.time() if now is None else now
    meta = home / "meta-supervisor"
    items = qa_incidents(db, now, home=home, include_history=True)
    server_replay = active_server_replay(home, now)
    for item in items:
        activity = worker_activity(meta, item["id"], now)
        run = item.get("run")
        if run:
            sheet = db.execute("""SELECT image FROM records WHERE platform=? AND run_id=?
                AND kind='failure' AND json_extract(meta,'$.contact_sheet')=1 AND image!=''
                ORDER BY at DESC LIMIT 1""", (item["platform"], run)).fetchone()
            if sheet and re.fullmatch(r"[a-f0-9]{32}\.png", sheet[0]):
                item["contact_sheet"] = sheet[0]
        state = item.get("state")
        next_actor = None
        if state == "resolved":
            group, label = "addressed", "Native recovery verified"
        elif activity.get("live"):
            group, label = "active", activity["stage"]
            item["owner"] = activity["owner"]
            next_actor = activity["owner"]
        elif state == "operator_needed":
            group, label = "waiting", "Operator action needed"
            next_actor = "You"
        elif item["id"] == server_replay and item["platform"] == "Windows · Bedrock server":
            group, label = "active", "Replaying the reported test case"
            next_actor = item["platform"] + " runner"
            item["owner"] = next_actor
        elif state == "candidate_ready":
            group, label = "queued", "Candidate needs a gameplay retest"
            next_actor = "QA worker and " + item["platform"] + " runner"
            if handoff := item.get("candidate_handoff"):
                decision = (handoff.get("review") or {}).get("decision")
                if not decision:
                    label, next_actor = "Independent candidate review queued", "Astra"
                elif decision == "needs_changes":
                    label, next_actor = "Candidate changes requested", "QA worker"
                elif handoff.get("native_verification") == "promoted":
                    group, label, next_actor = "addressed", "Candidate passed gameplay verification", None
                elif handoff.get("native_verification") in {"withheld", "rolled_back", "superseded"}:
                    label, next_actor = "Candidate rollout withheld", "QA worker"
                elif handoff.get("native_verification") in {"queued", "comparing", "waiting", "verified"}:
                    label, next_actor = "Exact native replay queued", item["platform"] + " runner"
        elif state == "verifying":
            group, label = "queued", "Gameplay verification queued"
            next_actor = item["platform"] + " runner"
        elif state == "investigating":
            group, label = "queued", "Evidence follow-up queued"
            next_actor = "QA worker"
        elif state == "deferred":
            group, label = "queued", "Review retry scheduled"
            next_actor = "QA incident worker"
        else:
            group, label = "queued", "Ready for review"
            next_actor = "QA incident worker"
        item.update(group=group, label=label, activity=activity.get("events", []), next_actor=next_actor,
                    activity_live=bool(activity.get("live")))
        if state != "resolved" and group != "active":
            item.pop("owner", None)
    return {"items": items}
