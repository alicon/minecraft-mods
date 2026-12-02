"""Read the supervisor's incident queue and incident worker activity."""

import fcntl
import json
import os
import re
import time

from audit import QA_HOME
from timeline_data import qa_incidents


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
    for item in items:
        activity = worker_activity(meta, item["id"], now)
        state = item.get("state")
        if state == "resolved":
            group, label = "addressed", "Native recovery verified"
        elif activity.get("live"):
            group, label = "active", activity["stage"]
            item["owner"] = activity["owner"]
        elif state == "candidate_ready":
            group, label = "waiting", "Offline candidate · native verification pending"
        elif state == "verifying":
            group, label = "waiting", "Awaiting a native result"
        elif state == "operator_needed":
            group, label = "waiting", "Operator action needed"
        elif state == "investigating":
            group, label = "waiting", "Awaiting new evidence"
        elif state == "deferred":
            group, label = "queued", "Review deferred"
        else:
            group, label = "queued", "Awaiting agent pickup"
        item.update(group=group, label=label, activity=activity.get("events", []))
        if state != "resolved" and group != "active":
            item.pop("owner", None)
    return {"items": items}
