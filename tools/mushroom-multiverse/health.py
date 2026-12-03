"""Read dashboard health using the same live window as the timeline."""

import json
import sqlite3

from audit import stall_recovery
from timeline_data import OBSERVED, PLATFORMS, SAMPLE_TTL, epoch

IMPORT_TTL = 660


def dashboard_health(path, sampled, expected_mac_java=None):
    result = {"live_by_platform": {}, "stale_samplers": [], "alerts": []}
    alerts = result["alerts"]
    try:
        with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=3) as db:
            meta = dict(db.execute("SELECT key, value FROM metadata"))
            for platform in PLATFORMS:
                age = sampled - int(meta.get(f"telemetry:{platform}", 0))
                if not 0 <= age <= SAMPLE_TTL:
                    result["stale_samplers"].append(platform)
            for platform, state, count in db.execute("""
                SELECT platform, state, count(*) FROM activity a
                WHERE seen BETWEEN ? AND ? AND seen = (
                    SELECT max(b.seen) FROM activity b
                    WHERE b.platform = a.platform AND b.run_id = a.run_id
                ) GROUP BY platform, state
            """, (sampled - SAMPLE_TTL, sampled)):
                if state in OBSERVED:
                    result["live_by_platform"].setdefault(platform, {})[state] = count
            result["stalled_java_runs"] = [
                {"platform": platform, "run": run, "sampled_at": seen, "reason": reason}
                for platform, run, seen, reason in db.execute("""
                    SELECT platform, run_id, seen, reason FROM activity a
                    WHERE platform IN ('Mac · Java', 'Windows · Java')
                      AND state = 'attention' AND seen BETWEEN ? AND ?
                      AND seen = (SELECT max(b.seen) FROM activity b
                                  WHERE b.platform=a.platform AND b.run_id=a.run_id)
                    ORDER BY seen DESC, run_id LIMIT 24
                """, (sampled - SAMPLE_TTL, sampled))
            ]
            for row in result["stalled_java_runs"]:
                recovery = stall_recovery(db, row["platform"], row["run"], row["sampled_at"], sampled)
                row.update({key: recovery[key] for key in ("age", "overdue", "count")})
                row["latest_attempt"] = recovery["attempts"][0] if recovery["attempts"] else None
        result["last_sync"] = meta.get("last_sync")
        result["warnings"] = json.loads(meta.get("warnings", "[]"))
    except (OSError, sqlite3.Error, ValueError) as error:
        alerts.append("multiverse_db_unavailable")
        result["error"] = type(error).__name__
        return result
    if result["stalled_java_runs"]:
        alerts.append("multiverse_java_controller_stalled")
        if any(run["overdue"] for run in result["stalled_java_runs"]):
            alerts.append("multiverse_java_recovery_overdue")
    if result["stale_samplers"]:
        alerts.append("multiverse_telemetry_stale")
    if not 0 <= sampled - epoch(result["last_sync"]) <= IMPORT_TTL:
        alerts.append("multiverse_import_stale")
    if result["warnings"]:
        alerts.append("multiverse_ingest_warnings")
    mac_count = sum(result["live_by_platform"].get("Mac · Java", {}).values())
    if expected_mac_java is not None and mac_count != expected_mac_java:
        alerts.append("multiverse_mac_java_mismatch")
    return result
