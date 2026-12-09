"""Project saved Survival milestones into the expedition route."""

import json
import re

MILESTONES = (
    ("starter", "Fresh start"), ("stone", "Mushroom adopted"), ("iron", "Stone tools"),
    ("iron-home", "First iron brought home"), ("iron-pickaxe", "Iron pickaxe"),
    ("filled-bucket", "Filled water bucket"), ("portal-site", "Dry Nether portal site"),
    ("nether", "Ready for the Nether"), ("nether-returned", "Nether round trip with blaze rods"),
    ("gather-eyes", "Blaze powder crafted"), ("arm-for-end", "Eyes of Ender"),
    ("follow-eyes", "End gear ready"), ("descend-stronghold", "Stronghold located"),
    ("cross-end", "End portal room reached"), ("end-camp", "Entered the End together"),
    ("end-surface", "Mushroom sheltered in the End"), ("end-crystals", "Reached the End island surface"),
    ("end-dragon", "End crystals cleared"), ("end-return", "Dragon defeated"),
    ("home", "Returned home with Mushroom"),
)
INDEX = {key: index for index, (key, _) in enumerate(MILESTONES)}
FINISH = "Returned to the Overworld with the original living Mushroom after the dragon fight."
OBJECTIVE = re.compile(r"^\[[^\]]+\] Objective \| (.+)$", re.M)
STAGE = re.compile(r"\bStage ([\w-]+), policy\b")
SIDE_OBJECTIVES = {
    "adoption": "Adopt and feed Mushroom",
    "camp-return": "Bring Mushroom back to the camp bed",
    "defense": "Verify companion defense",
    "end": "Defeat the Ender Dragon and return with Mushroom",
    "end-crystal": "Verify End crystal targeting",
    "end-entry": "Enter the End with Mushroom",
    "end-return": "Verify the dragon fight and return from the End",
    "generated-end-crystals": "Clear the End crystals with Mushroom sheltered",
    "iron": "Mine and smelt iron for the expedition kit",
    "nether": "Prepare and enter the Nether with Mushroom",
    "nether-powder": "Earn blaze powder in the Nether",
    "quarry-care": "Feed Mushroom and return from the quarry",
    "quarry-iron": "Recover iron from the quarry",
    "quarry-wake": "Wake Mushroom at the quarry",
    "stone": "Craft stone tools during Survival",
    "stronghold": "Find the stronghold and open the End portal",
}

BENCHMARK_OBJECTIVES = {
    "S0-adopt": "Adopt and feed Mushroom",
    "S1-stone": "Craft stone tools during Survival",
    "S2-iron": "Mine and smelt iron for the expedition kit",
    "S3-portal": "Build, light, and enter a Nether portal",
    "S4-blaze": "Earn a blaze rod with Mushroom",
    "S5-eyes": "Craft Eyes of Ender",
    "S6-end-entry": "Enter the End with Mushroom",
    "S7-crystals": "Clear the End crystals with Mushroom sheltered",
    "S8-dragon": "Defeat the Ender Dragon and return with Mushroom",
}


def public_rung_starts(rows):
    if not isinstance(rows, list):
        return []
    starts = []
    for row in rows:
        if not isinstance(row, dict) or not re.fullmatch(r"seed--?[0-9]+-[a-f0-9]{16}", str(row.get("id"))):
            continue
        wins, tries, unscored = (row.get(field) for field in ("wins", "tries", "unscored"))
        if any(type(value) is not int for value in (wins, tries, unscored)) or not 0 <= wins <= tries or unscored < 0:
            continue
        start = {"id": row["id"]}
        for field in ("kind", "biome", "weather"):
            if isinstance(row.get(field), str):
                start[field] = row[field]
        for field in ("time_of_day", "spare_food"):
            if type(row.get(field)) is int and row[field] >= 0:
                start[field] = row[field]
        start.update(wins=wins, tries=tries, unscored=unscored, rate=wins / tries if tries else None)
        starts.append(start)
    return sorted(starts, key=lambda row: (row["rate"] is None, row["rate"] or 0, -row["tries"], row["id"]))


def ladder_progress(qa_home):
    lanes = []
    for lane in ("mac", "linux", "windows"):
        try:
            payload = json.loads((qa_home / "bench" / "ladders" / f"progress-{lane}.json").read_text())
            scores = payload["rungs"]
            if not isinstance(scores, dict) or payload.get("host") != lane:
                continue
            items = []
            for name, row in scores.items():
                tries, wins, parked = row.get("tries"), row.get("wins"), row.get("parked")
                if (type(tries) is not int or type(wins) is not int or type(parked) is not bool
                        or not 0 <= wins <= tries <= 10):
                    continue
                label = row.get("label") or name.replace("-", " ").capitalize()
                item = {"id": name, "label": label, "tries": tries, "wins": wins, "rate": wins / tries if tries else None,
                        "parked": parked}
                starts = row.get("start_count")
                if type(starts) is int and starts >= 0:
                    item["start_count"] = starts
                    item["starts"] = public_rung_starts(row.get("starts"))
                edge = row.get("transition")
                if isinstance(edge, list) and len(edge) == 2 and all(isinstance(key, str) and key in INDEX for key in edge):
                    item["transition"] = edge
                    item["milestone_pass"] = row.get("milestone_pass") is True
                items.append(item)
            if items:
                lanes.append({"host": lane, "rungs": items})
        except (OSError, KeyError, TypeError, ValueError, AttributeError):
            continue
    return {"lanes": lanes}


def benchmark_quest(segment, stage):
    if isinstance(segment, str) and segment in BENCHMARK_OBJECTIVES:
        return {"kind": "side", "objective": BENCHMARK_OBJECTIVES[segment]}
    return describe({"stage": stage})


def checkpoint_milestone(campaign):
    phase = campaign.get("phase")
    if phase == "iron" and (campaign.get("earnedIronPickaxe") is True or campaign.get("hasWaterBucket") is True):
        return "filled-bucket" if campaign.get("hasWaterBucket") is True else "iron-pickaxe"
    if phase == "iron" and campaign.get("firstIronHome") is True:
        return "iron-home"
    return phase


def milestone(campaign):
    if not isinstance(campaign, dict) or campaign.get("stage") != "expedition":
        return None
    phase = checkpoint_milestone(campaign)
    # A controller's home value alone cannot verify the final return.
    return INDEX.get(phase) if phase != "home" else None


def campaign_from_manifest(payload):
    if not isinstance(payload, dict):
        return None
    campaign = payload.get("campaign") if isinstance(payload.get("campaign"), dict) else payload
    if not isinstance(campaign, dict) or "stage" not in campaign:
        return None
    slots = (payload.get("inventory") or {}).get("slots")
    if isinstance(slots, list):
        ids = {slot.get("id") for slot in slots if isinstance(slot, dict)}
        campaign = dict(
            campaign,
            earnedIronPickaxe=bool(campaign.get("earnedIronPickaxe")) or "minecraft:iron_pickaxe" in ids,
            hasWaterBucket=bool(campaign.get("hasWaterBucket")) or "minecraft:water_bucket" in ids,
        )
    return campaign


def campaign_quest(progress, scenario=""):
    if not isinstance(progress, dict):
        return None
    if "stage" in progress:
        saved = [campaign_from_manifest(progress)]
        restored = None
        mode = progress.get("mode") or "restore"
    else:
        restored = campaign_from_manifest(progress.get("restored"))
        saved = [campaign_from_manifest(item) for item in (progress.get("saved") or ())]
        mode = progress.get("mode") or ("restore" if restored else "fresh")
    log = f"[0] Objective | {scenario}" if scenario else ""
    return describe({"stage": "expedition", "mode": mode, "drill": progress.get("drill")},
                    log, restored=restored, saved=[item for item in saved if item],
                    finished=progress.get("finished") is True)


def describe(launch, log="", *, restored=None, saved=(), finished=False):
    observed_stage = STAGE.search(log)
    stage = launch.get("stage") or (observed_stage[1] if observed_stage else "")
    objectives = OBJECTIVE.findall(log)
    objective = objectives[-1][:180] if objectives else ""
    drill = launch.get("drill")
    if drill or (stage and stage != "expedition"):
        label = objective or SIDE_OBJECTIVES.get(stage) or (drill or stage).replace("-", " ").capitalize()
        return {"kind": "side", "objective": label}
    if stage != "expedition":
        return {"kind": "unknown", "objective": objective}
    mode = str(launch.get("mode", "")).lower()
    start = milestone(restored) if mode in {"restore", "restored"} else 0 if mode == "fresh" else None
    points = [point for campaign in saved if (point := milestone(campaign)) is not None]
    if start is not None:
        points.append(start)
    if finished and any(line.endswith("Result | " + FINISH) for line in log.splitlines()):
        points.append(INDEX["home"])
    index = max(points, default=None)
    return {
        "kind": "main", "objective": objective or "Reach the End and return with Mushroom",
        "start": start, "index": index, "mode": mode or None,
        "percent": round(100 * index / (len(MILESTONES) - 1)) if index is not None else None,
        "advanced": index - start if index is not None and start is not None else None,
    }

def worker_quest(row):
    source = row.get("quest_source") or {}
    launch = {
        "mode": row.get("campaign_mode"), "drill": row.get("recovery_drill"),
        **(source.get("launch") or {}),
    }
    log = "\n".join([row.get("controller") or "", *(row.get("latest") or [])])
    quest = describe(launch, log, restored=source.get("restored"), saved=source.get("saved") or (),
                     finished=row.get("status") == "finished")
    rotation = source.get("rotation")
    if quest["kind"] == "side" and isinstance(rotation, dict):
        passed, at, outcome, stage = (rotation.get(key) for key in ("passed", "at", "outcome", "stage"))
        if (type(passed) is int and passed >= 0 and type(at) is int and at > 0
                and outcome in ("passed", "failed", "timeout") and isinstance(stage, str)
                and re.fullmatch(r"[a-z0-9-]{1,40}", stage)):
            quest["rotation"] = {"passed": passed, "at": at, "outcome": outcome,
                                 "scenario": SIDE_OBJECTIVES.get(stage, stage.replace("-", " ").capitalize())}
    pace = source.get("pace")
    if quest["kind"] == "side" and isinstance(pace, dict):
        target, active, average, samples = (pace.get(key) for key in
                                            ("target_seconds", "active_seconds", "avg_solve_seconds", "solve_samples"))
        if type(target) is int and target > 0 and type(samples) is int and samples >= 0:
            quest["pace"] = {
                "target_seconds": target, "solve_samples": samples,
                "active_seconds": active if type(active) is int and active >= 0 else None,
                "avg_solve_seconds": average if type(average) is int and average > 0 and samples else None,
            }
    return quest


def read_campaign(path):
    try:
        return campaign_from_manifest(json.loads(path.read_text()))
    except (OSError, ValueError, AttributeError):
        return None


def local_quest(report, log, status):
    try:
        launch = dict(line.split("=", 1) for line in (report / "campaign-launch").read_text().splitlines()
                      if "=" in line)
    except OSError:
        launch = {}
    if not launch.get("stage") and (report / "archived-end-start.json").is_file():
        launch = {"stage": "end-return", "mode": "restore"}
    if launch.get("stage") != "expedition" or launch.get("drill"):
        return describe(launch, log, finished=status == "finished")
    saved = (read_campaign(path) for path in report.glob("campaign-checkpoint-*/restore.json")
             if (path.parent / "world" / "level.dat").is_file())
    return describe(launch, log, restored=read_campaign(report / "restored-checkpoint.json"),
                    saved=saved, finished=status == "finished")


def store_quest(db, platform, run, seen, quest):
    previous = db.execute(
        "SELECT quest FROM quest_observations WHERE platform=? AND run_id=? AND seen<=? "
        "ORDER BY seen DESC LIMIT 1", (platform, run, seen),
    ).fetchone()
    if previous is not None:
        prior = json.loads(previous["quest"])
        if quest["kind"] == "unknown" and prior["kind"] != "unknown":
            return
        if prior["kind"] == quest["kind"] == "main":
            started = quest["start"] if quest["start"] is not None else prior["start"]
            index = max((point for point in (prior["index"], quest["index"]) if point is not None),
                        default=None)
            quest = dict(quest, start=started, index=index, mode=quest["mode"] or prior["mode"],
                         percent=round(100 * index / (len(MILESTONES) - 1)) if index is not None else None,
                         advanced=index - started if index is not None and started is not None else None)
    data = json.dumps(quest, sort_keys=True, ensure_ascii=False)
    if previous is None or previous["quest"] != data:
        db.execute(
            "INSERT OR REPLACE INTO quest_observations VALUES (?,?,?,?)", (platform, run, seen, data),
        )
