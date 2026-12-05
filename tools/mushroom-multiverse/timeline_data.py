"""Shared wall-clock timeline projection used by HTTP and MCP."""
from collections import defaultdict
from datetime import datetime, timezone
import json
import time

from audit import QA_HOME, SAMPLE_TTL, STALL_TIMEOUT, bug_counts, decode, identity, saved_campaigns, stall_recovery, stall_since
from quests import MILESTONES

PLATFORMS = ("Mac · Java", "Linux · Java", "Windows · Java", "Mac · Bedrock", "Switch · Bedrock", "Bedrock server")
OBSERVED = {"active", "stationary", "no_progress", "attention", "blocked", "held", "starting",
            "assisted", "in_game", "rig_in_use"}


def epoch(value):
    if isinstance(value, (int, float)):
        return int(value)
    try:
        return int(datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp())
    except (ValueError, OverflowError):
        return 0


def stamp(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat(timespec="seconds")


def compact(row):
    record = {key: row[key] for key in ("id", "title", "kind", "at", "run_id", "image")}
    if row["status"]:
        record["status"] = row["status"]
    return record


def supervisor_lanes(current):
    lanes = {}
    try:
        snapshot = json.loads((QA_HOME / 'meta-supervisor/status.json').read_text())
        if 0 <= current - epoch(snapshot.get('observed_at')) <= SAMPLE_TTL:
            lanes = {label: {key: lane[key] for key in ('state', 'reason', 'target', 'active', 'starting', 'held')
                             if key in lane}
                     for label, lane in snapshot.get('lanes', {}).items() if isinstance(lane, dict)}
    except (OSError, ValueError, AttributeError):
        pass
    try:
        pool = json.loads((QA_HOME / 'dads-beast/pool-state.json').read_text())
        if 0 <= current - epoch(pool.get('at_utc')) <= SAMPLE_TTL:
            linux = pool.get('linux') or {}
            if linux.get('status') == 'online':
                lanes['Linux · Java'] = {'state': 'running', 'reason': 'Linux Java benchmark lane',
                                         'target': (pool.get('bench_slots') or {}).get('linux'),
                                         'active': linux.get('bench_active_count'),
                                         'starting': linux.get('starting_count')}
            if (pool.get('windows') or {}).get('reason') == 'booted on demand':
                lanes['Windows · Java'] = {'state': 'offline', 'reason': 'Windows boots on demand'}
    except (OSError, ValueError, AttributeError):
        pass
    try:
        switch = json.loads((QA_HOME / 'switch-supervisor/status.json').read_text())
        if 0 <= current - epoch(switch.get('observed_at')) <= SAMPLE_TTL and switch.get('status') in {
            'cooldown', 'blocked', 'held',
        }:
            lanes['Switch · Bedrock'] = {
                'state': switch['status'],
                **{key: switch[key] for key in ('reason', 'retry_at', 'attempts', 'failure_scope') if key in switch},
            }
    except (OSError, ValueError, AttributeError):
        pass
    return lanes


def qa_incidents(db, current, *, home=None, include_history=False):
    home = QA_HOME if home is None else home
    try:
        state = json.loads((home / 'meta-supervisor/status.json').read_text())
        items = [item for item in state.get('incidents', []) if isinstance(item, dict)]
    except (OSError, ValueError, AttributeError, TypeError):
        return []
    active = [item for item in items if item.get('state') != 'resolved']
    resolved = [item for item in items if item.get('state') == 'resolved']
    if not include_history:
        resolved = [item for item in resolved if 0 <= current - item['resolved_at'] < 7200][:3]
    for item in (*active, *resolved):
        run = item.get('proof_run') or item.get('run')
        row = db.execute("SELECT id FROM records WHERE platform=? AND run_id=? AND kind='run' ORDER BY at DESC LIMIT 1",
                         (item['platform'], run)).fetchone()
        if row:
            item['record_id'] = row[0]
    return [*active, *resolved]


def mark_overdue(db, platform, run, spans):
    if not any(span["state"] == "attention" for span in spans):
        return spans
    resumed = [epoch(row[0]) for row in db.execute("""
        SELECT at FROM records WHERE platform=? AND run_id=? AND at<=?
          AND json_extract(meta,'$.remediation_type')='attempt' AND json_extract(meta,'$.resumed')=1
        ORDER BY at
    """, (platform, run, stamp(spans[-1]["end"])))]
    result = []
    for span in spans:
        if span["state"] != "attention":
            result.append(span)
            continue
        observed = span.pop("observed")
        since = max(stall_since(db, platform, run, observed),
                    max((at for at in resumed if at <= span["start"]), default=0))
        cursor = span["start"]
        boundaries = [at for at in resumed if cursor < at < span["end"]]
        for point in (*boundaries, span["end"]):
            overdue = min(point, max(cursor, since + STALL_TIMEOUT))
            if cursor < overdue:
                result.append(dict(span, start=cursor, end=overdue))
            if overdue < point:
                result.append(dict(span, start=overdue, end=point, state="overdue"))
            since = cursor = point
    return result


def timeline_window(db, *, focus=None, minutes=120):
    current = int(time.time())
    end = current if focus is None else min(current, max(0, int(focus)))
    start = max(0, end - max(15, min(360, int(minutes))) * 60)
    live = focus is None
    samples = defaultdict(list)
    for row in db.execute("""SELECT * FROM activity WHERE seen BETWEEN ? AND ?
                             ORDER BY platform,run_id,seen""", (start - SAMPLE_TTL, end)):
        entry = dict(row)
        if entry["state"] == "stalled":
            entry["state"] = "blocked" if entry["reason"].startswith(("Switch blocked", "Switch failed")) else "no_progress"
        if row["platform"] == "Switch · Bedrock" and entry["state"] == "starting" and entry["reason"] in {
            "Controller session detected · gameplay unverified", "Switch test session detected · checking gameplay",
        }:
            entry["state"] = "rig_in_use"
        samples[(row["platform"], row["run_id"])].append(entry)
    evidence = defaultdict(list)
    for row in db.execute("""SELECT id,title,kind,at,platform,run_id,image,json_extract(meta,'$.status') AS status FROM records
                            WHERE kind IN ('screenshot','event','failure','rewind','evidence','bugfix')
                              AND at BETWEEN ? AND ? ORDER BY at""", (stamp(start), stamp(end))):
        if row["platform"] in PLATFORMS:
            evidence[row["platform"]].append(compact(row))

    grouped = defaultdict(list)
    quests = {(row["platform"], row["run_id"]): json.loads(row["quest"]) for row in db.execute(
        """SELECT q.platform,q.run_id,q.quest FROM quest_observations q WHERE q.seen=(
             SELECT max(p.seen) FROM quest_observations p WHERE p.platform=q.platform
               AND p.run_id=q.run_id AND p.seen<=?)""", (end,),
    )}
    indexed = {}
    for row in db.execute("SELECT * FROM records WHERE kind='run'"):
        run = decode(row)
        if run["platform"] not in PLATFORMS or run["meta"].get("snapshot"):
            continue
        indexed[(run["platform"], run["run_id"])] = run

    for platform, run_id in indexed.keys() | samples.keys():
        run = indexed.get((platform, run_id))
        stream = samples.get((platform, run_id), [])
        latest = stream[-1] if stream else None
        current_run = latest and latest["state"] in OBSERVED and end - latest["seen"] <= SAMPLE_TTL
        if live and not current_run:
            continue
        if latest:
            observed = [entry for entry in stream if entry["state"] in OBSERVED]
            if not observed:
                continue
            first = observed[0]
            began = latest["started"] or first["seen"]
            finished = latest["seen"] if latest["state"] == "ended" else min(end, latest["seen"] + SAMPLE_TTL)
            if finished < start:
                continue
            spans = []
            for i, item in enumerate(stream):
                if item["state"] not in OBSERVED:
                    continue
                next_seen = stream[i+1]["seen"] if i+1 < len(stream) else end
                span_start = max(start, item["seen"])
                span_end = min(end, next_seen, item["seen"] + SAMPLE_TTL)
                if span_end < span_start:
                    continue
                span_reason = item["reason"] if item["state"] == "stationary" else None
                if spans and spans[-1]["state"] == item["state"] and spans[-1]["end"] == span_start and spans[-1].get("reason") == span_reason:
                    spans[-1]["end"] = span_end
                else:
                    span = {"start": span_start, "end": span_end, "state": item["state"]}
                    if span_reason:
                        span["reason"] = span_reason
                    if platform.endswith("Java") and item["state"] == "attention":
                        span["observed"] = item["seen"]
                    spans.append(span)
            status = latest["state"] if current_run else "recorded"
            reason = latest["reason"] if current_run else "Historical activity"
        else:
            finished = epoch(run["at"])
            began = min(finished, epoch(run["meta"].get("started")) or finished)
            if finished < start or began > end:
                continue
            status, reason = "recorded", "Historical run report"
            spans = [{"start":max(start,began),"end":min(end,finished),"state":"recorded"}]
        recovery = None
        if platform.endswith("Java"):
            spans = mark_overdue(db, platform, run_id, spans)
            if status == "attention":
                recovery = stall_recovery(db, platform, run_id, latest["seen"], end)
                if recovery["overdue"]:
                    status = "overdue"
        key = run["id"] if run else identity("run", run_id)
        quest = quests.get((platform, run_id)) or {"kind":"unknown","objective":""}
        events = [item for item in evidence[platform] if item["run_id"] == run_id]
        grouped[platform].append({"id":key,"run_id":run_id,"title":run["title"] if run else run_id,
             "state":status,"reason":reason,"started":began,"end":min(end,finished),"spans":spans,
             "policy":(run or {}).get("meta",{}).get("policy"),"events":events,"quest":quest,
             **({"recovery": {key: value for key, value in recovery.items() if key != "attempts"} |
                {"latest_attempt": recovery["attempts"][0] if recovery["attempts"] else None}}
                if recovery else {})})

    health = {row["key"].split(":", 1)[1]: int(row["value"]) for row in
              db.execute("SELECT key,value FROM metadata WHERE key LIKE 'telemetry:%'")}
    supervision = supervisor_lanes(current) if live else {}
    lanes = []
    for platform in PLATFORMS:
        runs = sorted(grouped[platform], key=lambda row: (row["started"],row["run_id"]))
        relevant = {row["run_id"] for row in runs}
        lane_events = [item for item in evidence[platform] if item["kind"] in {"screenshot","failure","rewind","evidence","bugfix"}
                       and (not live or item["kind"]=="bugfix" or platform.endswith("Bedrock")
                            or not item["run_id"] or item["run_id"] in relevant)]
        shots = [item for item in lane_events if item["kind"] == "screenshot" and item["run_id"] not in relevant]
        lanes.append({"platform":platform,"single":platform=="Switch · Bedrock","observed":health.get(platform),
                      "runs":runs,"events":lane_events[-70:],"captures":shots[-24:],
                      **({'supervision':supervision[platform]} if platform in supervision else {})})
    platform_slots = ",".join("?" for _ in PLATFORMS)
    oldest = db.execute(f"""SELECT min(at) FROM records WHERE platform IN ({platform_slots})
        AND kind IN ('run','screenshot','failure','rewind','evidence','bugfix')""", PLATFORMS).fetchone()[0]
    return {"now":current,"start":start,"end":end,"live":live,"oldest":epoch(oldest),"lanes":lanes,
            "milestones":[label for _, label in MILESTONES],"bugs":bug_counts(db),
            "campaigns":saved_campaigns(db) if live else [],
            "recent_campaigns":saved_campaigns(db, recent=True) if live else [],
            "incidents":qa_incidents(db,current) if live else []}
