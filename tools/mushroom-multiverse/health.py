"""Read dashboard health using the same live window as the timeline."""

import json
import sqlite3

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
        result["last_sync"] = meta.get("last_sync")
        result["warnings"] = json.loads(meta.get("warnings", "[]"))
    except (OSError, sqlite3.Error, ValueError) as error:
        alerts.append("multiverse_db_unavailable")
        result["error"] = type(error).__name__
        return result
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
