"""Audit consecutive physical Switch QA from scheduled run receipts."""

import argparse
from contextlib import suppress
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import subprocess

TARGET = timedelta(hours=24)
# Launchd starts a new case every 12 seconds. Allow one missed dispatch.
MAX_HANDOFF = timedelta(seconds=30)
RUN_STAMP = re.compile(r"\d{8}T\d{12}Z")


def interruption_log(log_path):
    for line in log_path.read_text().splitlines():
        fields = line.split(maxsplit=2)
        if len(fields) != 3:
            continue
        stamp, state, reason = fields
        if state not in {"held", "blocked", "cooldown"}:
            continue
        if reason == "All configured scenarios are waiting for their next bounded retry.":
            continue  # The receipt gap determines how long the handoff lasted.
        try:
            yield datetime.fromisoformat(stamp), reason
        except ValueError:
            continue


def run_receipts(evidence):
    for directory in evidence.glob("supervised-*"):
        stamp = RUN_STAMP.search(directory.name)
        if not stamp:
            continue
        started = datetime.strptime(stamp.group(), "%Y%m%dT%H%M%S%fZ").replace(tzinfo=timezone.utc)
        # Pinned comparisons reserve the run name while queued. The Mac
        # supervisor creates its evidence directory only when it takes the rig.
        born = getattr(directory.stat(), "st_birthtime", None)
        if born is not None:
            started = max(started, datetime.fromtimestamp(born, tz=timezone.utc))
        try:
            report = json.loads((directory / "lane-result.json").read_text())
            finished = datetime.fromisoformat(report["finished_utc"])
        except (FileNotFoundError, ValueError, KeyError, TypeError):
            yield started, started, directory.name, {}
            continue
        yield started, finished, directory.name, report


def native_case_verified(run, report):
    if (report.get("run") != run or report.get("platform") != "Nintendo Switch"
            or report.get("disposable") is not True or report.get("save_and_quit_verified") is not True):
        return False
    if report.get("route") != "local single-player Worlds" and report.get("server_stop_verified") is not True:
        return False
    if report.get("status") == "passed":
        return True
    # A reproduced product assertion counts as exercising the Switch.
    # A harness timeout or an assertion without verified input cannot count.
    return report.get("status") == "failed" and bool(report.get("movement_checks"))


def audit(receipts, interruptions, now, active_run):
    events = [(started, "run", (finished, run, report))
              for started, finished, run, report in receipts]
    events += [(stamp, "break", (reason,)) for stamp, reason in interruptions]
    events.sort(key=lambda event: (event[0], event[1]))
    first = last = None
    cases = local = lan = 0
    current_started = None
    last_problem = "No completed native run."
    for stamp, event, details in events:
        if event == "break":
            first = last = None
            last_problem = details[0]
        else:
            finished, run, report = details
            if not report and run == active_run:
                current_started = stamp
                continue
            if not native_case_verified(run, report) or not stamp <= finished <= now:
                first = last = None
                last_problem = report.get("reason", f"Missing or invalid receipt for {run}.")
                continue
            if last is None or not timedelta(0) <= stamp - last <= MAX_HANDOFF:
                if last is not None:
                    last_problem = f"Gap or overlap between native runs before {run}."
                first, cases, local, lan = finished, 0, 0, 0
            last = finished
            cases += 1
            if report["route"] == "local single-player Worlds":
                local += 1
            else:
                lan += 1

    if last is not None and now - last > MAX_HANDOFF:
        if current_started is None or not timedelta(0) <= current_started - last <= MAX_HANDOFF:
            first = last = None
            last_problem = "Gap after the last completed native run."
    elapsed = (last - first) if first is not None else timedelta(0)
    return {
        "verified_since": first.isoformat() if first is not None else None,
        "verified_through": last.isoformat() if last is not None else None,
        "verified_seconds": int(elapsed.total_seconds()),
        "verified_completed_cases": cases if first is not None else 0,
        "verified_local_cases": local if first is not None else 0,
        "verified_lan_cases": lan if first is not None else 0,
        "last_interruption": last_problem,
        "active_run": active_run,
        "complete": elapsed >= TARGET and local > 0 and lan > 0,
    }


def live_run(runtime, evidence, now):
    """Match a fresh console or LAN startup observation to the rig owner."""
    try:
        status = json.loads((runtime / "status.json").read_text())
        if status["status"] != "running":
            return None
        run, pid = status["run"], status.get("pid")
        started = datetime.fromisoformat(status["observed_at"])
        if not started <= now:
            return None

        session = {}
        with suppress(FileNotFoundError, ValueError):
            session = json.loads((runtime.parent / "switch-session.json").read_text())
        if isinstance(session, dict) and session.get("run") == run:
            if pid is not None and pid != session["pid"]:
                return None
            pid = session["pid"]
            observed = datetime.fromtimestamp(session["observed_at"], tz=timezone.utc)
            if not started <= observed <= now:
                return None
            # LAN setup can outlast the first HDMI observation. Only
            # this run's own service logs may extend its observation.
            if now - observed > MAX_HANDOFF:
                directory = evidence / run
                for name in ("bds.log", "lan-proxy.log"):
                    try:
                        updated = datetime.fromtimestamp((directory / name).stat().st_mtime, tz=timezone.utc)
                    except FileNotFoundError:
                        continue
                    if observed <= updated <= now and now - updated <= MAX_HANDOFF:
                        break
                else:
                    return None
        elif now - started > MAX_HANDOFF or not (evidence / run).is_dir():
            # The launchd supervisor records its PID at dispatch. This
            # fallback covers startup only until HDMI publishes this run.
            return None
        if type(pid) is not int or pid <= 0:
            return None

        holders = subprocess.run(
            ["/usr/sbin/lsof", "-a", "-p", str(pid), "-F", "p", str(runtime.parent / "switch-input.lock")],
            capture_output=True, text=True, timeout=3,
        )
        return run if f"p{pid}" in holders.stdout.splitlines() else None
    except (OSError, ValueError, TypeError, KeyError, subprocess.TimeoutExpired):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime", type=Path, help="Switch supervisor directory")
    parser.add_argument("evidence", type=Path, help="Switch evidence directory")
    args = parser.parse_args()
    runs = list(run_receipts(args.evidence))
    interruptions = list(interruption_log(args.runtime / "supervisor.log"))
    now = datetime.now(timezone.utc)
    result = audit(runs, interruptions, now, live_run(args.runtime, args.evidence, now))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
