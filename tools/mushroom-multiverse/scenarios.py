"""Deterministic scenario selection shared by any QA lane."""

from hashlib import sha256
import json
from pathlib import Path

from audit import BUG_TEST_TYPES, decode, identity, now, put
from qa_reports import SLUG, field, validate

ASSIGN_FIELDS = ("agent", "platform", "scenario", "seed")
LANES = BUG_TEST_TYPES - {"Project"} | {"Windows · Bedrock server"}
CATALOG = Path(__file__).with_name("scenarios.json")


def scenario_catalog(platform="", seed=None, scenario=None, *, practice=False):
    if not isinstance(platform, str) or platform and platform not in LANES:
        raise ValueError("Unknown gameplay platform.")
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    if scenario is not None and not any(case["id"] == scenario for case in catalog["cases"]):
        raise ValueError("Unknown scenario.")
    if seed is None:
        if platform:
            for case in catalog["cases"]:
                case["launch"] = case["lanes"].get(platform)
        return catalog

    if isinstance(seed, str) and seed.isascii() and seed.isdecimal() and len(seed) <= 9:
        seed = int(seed)
    if type(seed) is not int or not 0 <= seed < 1_000_000_000 or not platform:
        raise ValueError("Selection requires a platform and an integer seed between 0 and 999999999.")
    available = ([case for case in catalog["cases"] if case["id"] == scenario] if scenario else
                 [case for case in catalog["cases"]
                  if platform in case["lanes"] and case.get("suite") != "creative"])

    if not available:
        return {"platform": platform, "seed": seed, "scenario": None}

    version = catalog.get("selection_version", catalog["version"]) if scenario is None else catalog["version"]

    def pick(key, values):
        digest = sha256(f"{version}/{seed}/{key}".encode()).digest()
        return values[int.from_bytes(digest[:8], "big") % len(values)]

    case = pick("case", available)
    lane = case["lanes"].get(platform)
    variations = case["variations"]
    if lane:
        variations = [variant for variant in variations if variant["id"] in lane["variants"]]
    variation = pick(case["id"], variations)
    plan = {}
    if practice:
        from world_coverage import draw
        plan = {"world_draw": draw(catalog["world_axes"], platform, seed), "world_draw_version": 1}
    return {**plan, "version": catalog["version"], "platform": platform, "seed": seed, "scenario": case["id"],
            "title": case["title"], "player_goal": case["player_goal"], "checks": case["checks"],
            "launch": lane["adapter"] if lane else None, "variation": variation}



def assign_scenario(db, data):
    validate(data, ASSIGN_FIELDS)
    agent = field(data, "agent", 64, SLUG)
    platform = field(data, "platform", 40)
    scenario = field(data, "scenario", 80, SLUG)
    if data["seed"] is None:
        raise ValueError("An assignment requires a seed.")
    selection = scenario_catalog(platform, data["seed"], scenario)
    assignment = identity("qa-assignment-v1", selection["version"], platform, scenario, selection["seed"])
    db.execute("BEGIN IMMEDIATE")
    existing = db.execute("SELECT * FROM records WHERE id=?", (assignment,)).fetchone()
    if not existing:
        put(db, assignment, "qa-assignment", now(), platform, selection["title"],
            selection["player_goal"], meta={"agent": agent, "selection": selection})
        existing = db.execute("SELECT * FROM records WHERE id=?", (assignment,)).fetchone()
    return decode(existing)


def scenario_assignments(db, platform):
    if platform not in LANES:
        raise ValueError("Unknown gameplay platform.")
    assignments = [decode(row) for row in db.execute(
        "SELECT * FROM records WHERE kind='qa-assignment' AND platform=? ORDER BY at DESC,id LIMIT 40",
        (platform,))]
    for assignment in assignments:
        outcome = db.execute(
            "SELECT id,run_id,at,json_extract(meta,'$.status') AS status FROM records WHERE kind='evidence' "
            "AND json_extract(meta,'$.assignment_id')=? ORDER BY at DESC,id LIMIT 1",
            (assignment["id"],)).fetchone()
        assignment["latest_result"] = dict(outcome) if outcome else None
    return assignments
