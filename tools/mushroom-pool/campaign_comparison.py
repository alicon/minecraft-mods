#!/usr/bin/env python3
"""Read the matched Mac campaign trials from their rendered-client reports."""

import argparse
import json
import math
import re
from datetime import datetime
from pathlib import Path
from statistics import median

QA_HOME = Path.home() / "Library/Application Support/MushroomQA"
POLICIES = ("hybrid", "rules", "jev")
BETWEEN_WALKS = {"observe", "get_blocks", "get_entities", "get_inventory", "look"}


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


def event_time_ms(event):
    try:
        parsed = datetime.fromisoformat(event["at"].replace("Z", "+00:00"))
        return parsed.timestamp() * 1000 if parsed.tzinfo is not None else None
    except (KeyError, TypeError, AttributeError, ValueError):
        return None


def p95(samples):
    return sorted(samples)[math.ceil(len(samples) * 0.95) - 1] if samples else None


def run_evidence(report, policy, expected, fresh_seed=None):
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
    last_position = None
    last_dimension = None
    last_walk_end_ms = None
    walk_distances = []
    walk_gaps_ms = []
    observation_ms = []
    reattachments = 0
    targets = set()
    target_attempts = 0
    repeated_targets = 0
    jev_calls = 0
    jev_usd = 0.0
    for event in trace(report / "actions.jsonl"):
        action = event.get("action")
        observation = event.get("observation") or {}
        if action not in BETWEEN_WALKS and action != "go_to":
            last_walk_end_ms = None
        if action == "controller_resume_started":
            reattachments += 1
        if action == "observe" and isinstance(observation.get("gameTime"), int):
            dimension = observation.get("dimension")
            if dimension != last_dimension:
                last_walk_end_ms = None
                last_position = None
                targets.clear()
                last_dimension = dimension
            last_tick = observation["gameTime"]
            if fresh_seed is not None and start_tick is None:
                start_tick = last_tick
            pos = observation.get("position")
            if isinstance(pos, dict) and all(isinstance(pos.get(axis), (int, float)) for axis in ("x", "z")):
                last_position = (pos["x"], pos["z"])
            if isinstance(event.get("elapsedMs"), (int, float)):
                observation_ms.append(event["elapsedMs"])
            if first_nether_tick is None and observation.get("dimension") == "minecraft:the_nether":
                first_nether_tick = last_tick
        if action == "go_to":
            elapsed = event.get("elapsedMs")
            finished = event_time_ms(event)
            arrived = bool(observation.get("arrived"))
            if arrived and finished is not None and isinstance(elapsed, (int, float)) and elapsed >= 0:
                if last_walk_end_ms is not None:
                    elapsed_between_walks = finished - elapsed - last_walk_end_ms
                    if elapsed_between_walks >= 0:
                        walk_gaps_ms.append(round(elapsed_between_walks))
                last_walk_end_ms = finished
            else:
                last_walk_end_ms = None
            target = (event.get("args") or {}).get("pos")
            if isinstance(target, list) and len(target) == 3 and all(isinstance(axis, int) for axis in target):
                key = tuple(target)
                target_attempts += 1
                repeated_targets += key in targets
                targets.add(key)
            pos = observation.get("position")
            if isinstance(pos, list) and len(pos) == 3 and all(isinstance(axis, (int, float)) for axis in pos):
                end = (pos[0], pos[2])
                if observation.get("arrived") and last_position is not None:
                    walk_distances.append(math.dist(last_position, end))
                last_position = end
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
    coach += list(trace(report / "expedition-review-decisions.jsonl"))
    requests = [row for row in coach if row.get("event") == "requested"]
    acceptances = [row for row in coach if row.get("event") == "accepted"]
    selections = [row for row in coach if row.get("event") == "selected"]
    outcomes = [row for row in coach if row.get("event") == "outcome"]
    phase = read(report / "controller-checkpoint.json").get("phase")
    try:
        status = (report / "status").read_text().strip()
    except OSError:
        log = report / "playtest.log"
        status = ("setup-failed" if log.is_file()
                  and "The native game test exited with code" in log.read_text() else "starting")
    same_start = (bool(restored) and start_tick == expected.get("gameTime") and owner_dog == expected.get("dog")
                  if fresh_seed is None else False)
    same_save_respawns = 0
    try:
        with (report / "game.log").open() as game_log:
            for line in game_log:
                if "Expedition Survival owner respawned in the same save" in line:
                    same_save_respawns += 1
                if fresh_seed is not None and (match := re.search(r"Expedition Survival ready: seed=(-?\d+) world=", line)):
                    same_start |= match[1] == str(fresh_seed)
    except OSError:
        pass
    return {
        "policy": policy, "run": report.name, "status": status,
        "same_start": same_start,
        "last_phase": phase, "nights_waited": nights_waited, "observed_daylight_wait_ticks": wait_ticks,
        "played_ticks": last_tick - start_tick if last_tick is not None and isinstance(start_tick, int) else None,
        "first_bed_observed": first_bed_observed, "first_nether_tick": first_nether_tick,
        "original_dog_last_observed_health": last_dog_health,
        "original_dog_death_recorded": bool(owner_dog and (report / f"companion-death-{owner_dog}").is_file()),
        "jev_trace_calls": jev_calls, "jev_reported_usd": round(jev_usd, 8),
        "walk_arrivals": len(walk_distances), "short_walks_under_two_blocks": sum(distance < 2 for distance in walk_distances),
        "walk_target_attempts": target_attempts,
        "repeated_walk_targets": repeated_targets,
        "walk_gap_sample_count": len(walk_gaps_ms),
        "walk_gap_ms_median": median(walk_gaps_ms) if walk_gaps_ms else None,
        "walk_gap_ms_p95": p95(walk_gaps_ms),
        "observation_ms_median": median(observation_ms) if observation_ms else None,
        "observation_ms_p95": p95(observation_ms),
        "native_same_save_respawns": same_save_respawns,
        "controller_reattachments": reattachments,
        "coach_requests": requests,
        "coach_selections": selections, "coach_acceptances": acceptances, "coach_outcomes": outcomes,
    }


def comparison(home, workspace=Path("/private/tmp")):
    state = home / "dads-beast"
    request = read(state / "pool-config.json").get("mac_campaign_comparison") or {}
    if isinstance(request, list):
        return {"cases": [compare_case(home, workspace, case) for case in request if isinstance(case, dict)]}
    return compare_case(home, workspace, request)


def compare_case(home, workspace, request):
    revision, checkpoint = request.get("revision"), request.get("checkpoint")
    fresh_seed = request.get("seed") if checkpoint is None else None
    key = f"{revision}:{checkpoint if checkpoint is not None else f'fresh-{fresh_seed}'}"
    runs = read(home / "dads-beast/ratchet-ledger.json").get("mac_campaign_comparisons", {}).get(key, {})
    expected = read(home / "mac-runtime/campaign-comparisons" / str(revision) / str(checkpoint) / "restore.json")
    results = []
    for policy in request.get("policies", POLICIES):
        port = runs.get(policy)
        reports = (workspace / f"mushroom-pool-{revision}-client-{port}/build/playtest-reports").glob("expedition-survival.*")
        report = max((path for path in reports if (path / "start").is_file()),
                     key=lambda path: (path / "start").stat().st_mtime_ns, default=None)
        results.append(run_evidence(report, policy, expected.get("campaign") or {}, fresh_seed) if report else {
            "policy": policy, "status": "starting" if port else "queued",
        })
    return {"revision": revision, "checkpoint": checkpoint, "seed": expected.get("seed", fresh_seed), "runs": results}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--qa-home", type=Path, default=QA_HOME)
    print(json.dumps(comparison(parser.parse_args().qa_home), indent=2))
