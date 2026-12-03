#!/usr/bin/env python3
"""Read the matched Mac campaign trials from their rendered-client reports."""

import argparse
import json
from pathlib import Path

QA_HOME = Path.home() / "Library/Application Support/MushroomQA"
POLICIES = ("hybrid", "rules", "jev")


def read(path):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def trace(path):
    try:
        with path.open() as stream:
            for line in stream:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if isinstance(row, dict):
                    yield row
    except OSError:
        return


def run_evidence(report, policy, expected):
    restored = read(report / "restored-checkpoint.json").get("campaign") or {}
    start_tick = restored.get("gameTime")
    owner_dog = restored.get("dog")
    last_dog_health = None
    last_wait = None
    wait_ticks = 0
    nights_waited = 0
    first_bed_observed = None
    first_nether_tick = None
    last_tick = None
    jev_calls = 0
    jev_usd = 0.0
    for event in trace(report / "actions.jsonl"):
        action = event.get("action")
        observation = event.get("observation") or {}
        if action == "observe" and isinstance(observation.get("gameTime"), int):
            last_tick = observation["gameTime"]
            if first_nether_tick is None and observation.get("dimension") == "minecraft:the_nether":
                first_nether_tick = last_tick
        if action == "get_inventory" and first_bed_observed is None:
            if any(item.get("id", "").endswith("_bed") for item in observation.get("slots") or []):
                first_bed_observed = event.get("at")
        if action == "get_entities" and owner_dog:
            for dog in observation.get("entities") or []:
                if dog.get("uuid") == owner_dog and isinstance(dog.get("health"), (float, int)):
                    last_dog_health = dog["health"]
        if action == "portal_scout_waiting_for_daylight":
            nights_waited = max(nights_waited, event.get("daylightWaits") or 1)
        if action == "stationary_activity" and event.get("activity") == "daylight":
            tick = event.get("gameTime")
            if isinstance(tick, int):
                if last_wait is not None and 0 < tick - last_wait <= 200:
                    wait_ticks += tick - last_wait
                last_wait = tick
        if event.get("policy") == "jev":
            jev_calls += 1
            if isinstance(event.get("costUsd"), (float, int)):
                jev_usd += event["costUsd"]

    coach = list(trace(report / "campaign-coach-decisions.jsonl"))
    selections = [row for row in coach if row.get("event") == "selected"]
    outcomes = [row for row in coach if row.get("event") == "outcome"]
    phase = read(report / "controller-checkpoint.json").get("phase")
    try:
        status = (report / "status").read_text().strip()
    except OSError:
        log = report / "playtest.log"
        status = ("setup-failed" if log.is_file()
                  and "The native game test exited with code" in log.read_text() else "starting")
    return {
        "policy": policy, "run": report.name, "status": status,
        "same_start": bool(restored) and start_tick == expected.get("gameTime") and owner_dog == expected.get("dog"),
        "last_phase": phase, "nights_waited": nights_waited, "observed_daylight_wait_ticks": wait_ticks,
        "played_ticks": last_tick - start_tick if last_tick is not None and isinstance(start_tick, int) else None,
        "first_bed_observed": first_bed_observed, "first_nether_tick": first_nether_tick,
        "original_dog_last_observed_health": last_dog_health,
        "original_dog_death_recorded": bool(owner_dog and (report / f"companion-death-{owner_dog}").is_file()),
        "jev_trace_calls": jev_calls, "jev_reported_usd": round(jev_usd, 8),
        "coach_selections": selections, "coach_outcomes": outcomes,
    }


def comparison(home, workspace=Path("/private/tmp")):
    state = home / "dads-beast"
    request = read(state / "pool-config.json").get("mac_campaign_comparison") or {}
    revision, checkpoint = request.get("revision"), request.get("checkpoint")
    runs = read(state / "ratchet-ledger.json").get("mac_campaign_comparisons", {}).get(f"{revision}:{checkpoint}", {})
    expected = read(home / "mac-runtime/campaign-comparisons" / str(revision) / str(checkpoint) / "restore.json")
    results = []
    for policy in POLICIES:
        port = runs.get(policy)
        reports = (workspace / f"mushroom-pool-{revision}-client-{port}/build/playtest-reports").glob("expedition-survival.*")
        report = max((path for path in reports if (path / "start").is_file()),
                     key=lambda path: (path / "start").stat().st_mtime_ns, default=None)
        results.append(run_evidence(report, policy, expected.get("campaign") or {}) if report else {
            "policy": policy, "status": "starting" if port else "queued",
        })
    return {"revision": revision, "checkpoint": checkpoint, "seed": expected.get("seed"), "runs": results}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--qa-home", type=Path, default=QA_HOME)
    print(json.dumps(comparison(parser.parse_args().qa_home), indent=2))
