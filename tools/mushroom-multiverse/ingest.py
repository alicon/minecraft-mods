import argparse
from world_coverage import observe
from collections import Counter
from quests import INDEX, campaign_from_manifest, campaign_quest, local_quest, milestone, store_quest, worker_quest
from contextlib import closing, suppress
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import tempfile
import sys

from audit import BUG_TEST_TYPES, QA_HOME, ROOT, SOURCE, connect, file_time, identity, initialize, now, put

QA = QA_HOME
REVIEW = QA / "hourly-review"
PROJECT = Path(os.environ.get("MUSHROOM_QA_PROJECT", Path.home() / "Documents/Codex/2026-11-24/yo"))
REPO = Path(os.environ.get("MUSHROOM_QA_REPO", PROJECT / "minecraft-mods-end-expedition"))
SWITCH = Path.home() / "Documents/Codex/switch-qa-pi/evidence"
GITHUB = "https://github.com/alicon/minecraft-mods"
STAMP = re.compile(r"^\[([^\]]+)\]\s+([^|]+)\|\s*(.+)")
IMPORTANT = re.compile(r"adopt|fed |ate |craft|portal|fortress|bastion|dragon|smelt|shelter|iron|stone|wooden|rejoin|reopen|wool|mat\b|recall|rewind|retreat|stuck|stall|kill|died|lost|failed|stopped|held", re.I)
FAILURE = re.compile(r"\b(?:Run (?:held|stopped)|stalled|Mushroom (?:died|was slain)|player (?:died|was slain)|companion.loss|owner death|failed to|was killed|no supported|gave up)\b", re.I)
SECRET = re.compile(r"(?i)(?:/Users/[^\s)<>'\x22]+|/private/tmp/[^\s)<>'\x22]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:bearer|api[_-]?key|token|password)\s*[:=]\s*[^\s,)]+)")
DOG_ID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}",re.I)
ENDINGS = {"failed", "held", "stopped", "finished", "error", "ready", "resuming", "starting"}
REPLAN = "Change tactics in the same world: "

def clean(value, limit=10000):
    return SECRET.sub("[local detail]", str(value or ""))[:limit]

def timestamp(value, fallback):
    if not value:
        return fallback
    try:
        return datetime.fromisoformat(str(value).replace("Z","+00:00")).astimezone(timezone.utc).isoformat(timespec="seconds")
    except ValueError:
        return fallback

def read(path, limit=12000):
    try:
        with path.open(encoding="utf-8",errors="replace") as stream:
            return stream.read(limit)
    except OSError:
        return ""

def read_json(path):
    try:
        return json.loads(read(path, 4_000_000))
    except (ValueError, TypeError):
        return {}

def tail(path, cap=196608):
    try:
        with path.open("rb") as stream:
            stream.seek(max(0,path.stat().st_size-cap))
            return stream.read(cap).decode("utf-8","replace")
    except OSError:
        return ""

def modified(paths):
    stamps = []
    for p in paths:
        with suppress(OSError):
            stamps.append(p.stat().st_mtime_ns)
    return str(max(stamps, default=0))

def marked(db, source, stamp):
    prior = db.execute("SELECT stamp FROM imports WHERE source=?",(source,)).fetchone()
    if prior and prior[0] == stamp:
        return True
    db.execute("INSERT OR REPLACE INTO imports VALUES (?,?)",(source,stamp))
    return False

def qa_workspaces(tmp_root):
    for pattern in ("mushroom-*", "issue158-*"):
        for base in Path(tmp_root).glob(pattern):
            if not base.is_dir() or base.is_symlink():
                continue
            yield base
            with suppress(OSError):
                yield from (sub for sub in base.iterdir() if sub.is_dir() and not sub.is_symlink())

def reports(tmp_root=Path("/private/tmp")):
    locations = {
        QA/"mac-java-reports",
        REPO/"build/playtest-reports",
        PROJECT/"minecraft-mods-git/build/playtest-reports",
        PROJECT/"minecraft-mods-bedrock-realm-expedition/build/playtest-reports",
    }
    for base in qa_workspaces(tmp_root):
        locations.update(parent/"build/playtest-reports" for parent in (base, base/"checkout", base/"native", base/"worktree"))
    for location in sorted(locations):
        with suppress(OSError):
            for path in location.iterdir():
                if path.is_dir() and not path.is_symlink():
                    yield path

def publish_image(path, target, content):
    # Keep the viewer's copy independent when the original capture rotates or disappears.
    with tempfile.TemporaryDirectory(dir=target.parent) as directory:
        pending = Path(directory) / target.name
        if sys.platform == "darwin":
            clone = Path(directory) / "clone"
            with suppress(OSError, subprocess.TimeoutExpired):
                copied = subprocess.run(["/bin/cp", "-c", "-P", str(path.absolute()), str(clone)],
                                        capture_output=True, timeout=5)
                if (not copied.returncode and not clone.is_symlink() and clone.is_file()
                        and clone.stat().st_size == len(content) and clone.read_bytes() == content):
                    clone.replace(pending)
        if not pending.exists():
            pending.write_bytes(content)
        pending.chmod(0o600)
        pending.replace(target)


def store_image(path):
    try:
        suffix = path.suffix.lower()
        if path.is_symlink() or suffix not in {".png",".jpg",".jpeg",".webp"} or not 0 < path.stat().st_size <= 15_000_000:
            return ""
        with path.open("rb") as stream:
            content = stream.read(15_000_001)
        if len(content) > 15_000_000:
            return ""
        name = hashlib.sha256(content).hexdigest()[:32] + suffix
        target = ROOT/"assets"/name
        if not target.exists():
            publish_image(path, target, content)
        return name
    except OSError:
        return ""

def source_for(platform):
    return GITHUB + ("/issues/148" if "Bedrock" in platform or "Switch" in platform else "/issues/158")

def image_title(path):
    if match := re.fullmatch(r"90-timeline-(milestone|gameplay)-\d+", path.stem):
        return match[1].capitalize() + " capture"
    return re.sub(r"^\d+[-_]+", "", path.stem).replace("-", " ").replace("_"," ").strip().capitalize()

def add_image(db, path, platform, run, source):
    asset = store_image(path)
    if not asset:
        return ""
    put(db,identity("image",run,asset), "screenshot",file_time(path),platform,image_title(path),
        "Captured gameplay evidence. Timestamp reflects the saved screenshot.",run,source,asset)
    return asset

def event(db, run, platform, at, category, message, source, contact_sheet=""):
    message = clean(message, 1700)
    replanned = category == "Decision" and message.startswith(REPLAN)
    if category == "Status" or (not replanned and not IMPORTANT.search(message)):
        return
    kind = "failure" if not replanned and FAILURE.search(message) else "event"
    sheet = contact_sheet if kind == "failure" else ""
    put(db,identity(run,at,category,message),kind,at,platform,message,category,run,source,sheet,
        {"contact_sheet": True} if sheet else None)

def last_player_status(lines):
    for at, category, message in reversed(lines):
        if category.strip() == "Status" and re.match(r"^At -?\d+, -?\d+, -?\d+\. Health ", message):
            if observed := timestamp(at, ""):
                return {"at": observed, "text": clean(message, 260)}
    return None

def record_campaign_save(db, key, run, saved_at, receipt, milestone):
    seed, owner, dog = (str(receipt.get(field, "")) for field in ("seed", "owner", "dog"))
    if milestone is None or not re.fullmatch(r"-?\d{1,20}", seed) or not DOG_ID.fullmatch(owner) or not DOG_ID.fullmatch(dog):
        return
    campaign = identity("survival-campaign", int(seed), owner.lower(), dog.lower())
    title = clean(receipt.get("title"), 100).strip() or "Survival expedition"
    db.execute("""
        INSERT INTO campaign_saves VALUES (?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET run_record=excluded.run_record,title=excluded.title,
          saved_at=excluded.saved_at,milestone=excluded.milestone
    """, (key, campaign, identity("run", run), title, saved_at, milestone))


def import_preserved_campaigns(db):
    for root in (QA / "archived-assisted-java").glob("*"):
        path = root / "campaign-save.json"
        archived = root / "saved-world/level.dat"
        if path.is_symlink() or not path.is_file() or not archived.is_file():
            continue
        receipt = read_json(path)
        if isinstance(receipt, dict):
            record_campaign_save(db, identity("preserved-campaign", root.name), root.name,
                                 file_time(archived), receipt, INDEX.get(receipt.get("milestone")))


def preserve_assisted_save(db, report, platform, verified):
    closed = report / "assisted-save-closed"
    if platform != "Mac · Java" or read(closed, 30).strip() != "verified" or (report/"verification-fixture").exists():
        return
    source = report / "saved-world"
    archive = QA / "archived-assisted-java" / report.name
    saved = archive / "saved-world"
    if not (source / "level.dat").is_file():
        return
    seed, owner, dog = (str(verified.get(field, "")) for field in ("seed", "owner", "dog"))
    if not re.fullmatch(r"-?\d{1,20}", seed) or not DOG_ID.fullmatch(owner) or not DOG_ID.fullmatch(dog):
        return
    campaign = identity("survival-campaign", int(seed), owner.lower(), dog.lower())
    prior = db.execute("SELECT title,milestone FROM campaign_saves WHERE campaign=? ORDER BY milestone DESC,saved_at DESC LIMIT 1",
                       (campaign,)).fetchone()
    if prior is None:
        return
    if not saved.exists():
        archive.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=archive) as temp:
            pending = Path(temp) / "world"
            shutil.copytree(source, pending, ignore=shutil.ignore_patterns("session.lock"))
            if (pending/"level.dat").read_bytes() != (source/"level.dat").read_bytes():
                raise ValueError("The closed assisted save did not match its retained copy")
            pending.rename(saved)
    record_campaign_save(db, identity("preserved-campaign", report.name), report.name,
                         file_time(closed), dict(verified, title=prior["title"]), prior["milestone"])


def assignment_reference(db, key, platform):
    if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9]{24}", key):
        return {}
    row = db.execute("SELECT 1 FROM records WHERE id=? AND kind='qa-assignment' AND platform=?",
                     (key, platform)).fetchone()
    return {"assignment_id": key} if row else {}


def import_java_feeding_proof(db, path, platform, at, source):
    build = read(path / "feeding-fixture-build", 140).split()
    if (len(build) != 2 or not re.fullmatch(r"[a-f0-9]{40}", build[0])
            or not re.fullmatch(r"[a-f0-9]{64}", build[1])):
        return
    log = tail(path / "game.log")
    seed = re.search(r"Expedition Survival ready: seed=(-?\d+) world=", log)
    if not seed or not re.search(r"^stage=feeding$", read(path / "campaign-launch"), re.M):
        return
    if "Expedition native feeding passed:" in log and "BUILD SUCCESSFUL" in log:
        status, body = "passed", "The client verified the chase, the original dog's healing, and exactly one meal used."
    elif "AssertionError: Feeding fixture never observed Mushroom chasing the sheep" in log and "BUILD FAILED" in log:
        status, body = "failed", "The feeding fixture never observed Mushroom chasing the sheep."
    else:
        return
    check = "companion-feed.staged-sheep-chase"
    assignment = assignment_reference(db, read(path / "qa-assignment", 40).strip(), platform)
    put(db, identity(path.name, check), "evidence", at, platform, "Native Java feeding scenario", body,
        path.name, source, meta={**assignment, "status": status, "qa_proof": {"scenario": "companion-feed", "check": check,
        "artifact": build[1], "revision": build[0], "variation": seed[1], "result": status}})
    store_quest(db, platform, path.name, int(datetime.fromisoformat(at).timestamp()),
                {"kind":"side", "objective":"Recall and feed Mushroom at camp"})


def report_media_is_private(report):
    return any((directory / name).exists() for directory in (report, report.parent, report.parent.parent)
               for name in (".mushroom-private-benchmark", ".mushroom-text-only"))


def import_report(db,path,platform=None):
    log = path/"playtest.log"
    restored = path/"restored-checkpoint.json"
    launch = path/"campaign-launch"
    archived_end = path/"archived-end-start.json"
    build = path/"source-build.txt"
    status_file = path/"status"
    sheet_path = path / "contact-sheet.png"
    snaps = [image for image in path.glob("*.png") if image != sheet_path]
    snaps.extend(image for image in (path/"progress-screenshots").glob("*.png")
                 if not image.name.startswith("95-deep-"))
    if not log.is_file() and not snaps:
        return
    manifests = list(path.glob("campaign-checkpoint-*/restore.json"))
    closed = path / "assisted-save-closed"
    proof_build = path / "feeding-fixture-build"
    proof_paths = [proof_build, path / "game.log", path / "qa-assignment"] if proof_build.is_file() else []
    revision_stamp = "v10:" if archived_end.is_file() else "v9:"
    stamp = revision_stamp + modified([log,restored,launch,archived_end,build,status_file,closed,
                                      path/"world-observed.json",path/"verification-fixture",sheet_path,*snaps,*manifests,*proof_paths])
    if marked(db,str(path),stamp):
        return
    log_text = tail(log)
    first = read(log,350)
    start = timestamp((STAMP.search(first).group(1) if STAMP.search(first) else ""),file_time(path/"start") if (path/"start").is_file() else file_time(path))
    at = file_time(log) if log.is_file() else file_time(path)
    name = path.name
    if platform is None:
        platform = "Windows · Java" if re.search(r"windows|\.win[-.]|283\d\d",name,re.I) else "Mac · Bedrock" if re.search(r"bedrock|blockintosh",name,re.I) else "Mac · Java"
    run = name
    archived = name.startswith("archive-")
    stage_policy = re.search(r"Stage ([\w-]+), policy ([\w-]+)",first)
    revision = re.search(r"(?i)(?:revision|commit)\s+([0-9a-f]{7,40})",read(build))
    launch_text = read(launch)
    mode = ("Restored" if restored.is_file() or archived_end.is_file() or re.search(r"^mode=restore$", launch_text, re.M)
            else "Fresh" if re.search(r"^mode=fresh$", launch_text, re.M) else "Unclassified")
    final = clean(read(status_file,100)).strip().lower()
    status = final if final in ENDINGS else ("archive" if archived else "evidence")
    source = source_for(platform)
    if proof_paths:
        import_java_feeding_proof(db, path, platform, at, source)
    cps = len(manifests)
    recovery = read_json(restored)
    candidates = [recovery] + [read_json(item) for item in manifests[-12:]]
    lineage = set()
    for candidate in candidates:
        campaign = candidate.get("campaign") or {}
        dog = candidate.get("dog") or campaign.get("dog")
        if isinstance(dog,str) and DOG_ID.fullmatch(dog):
            lineage.add(identity("original-dog",dog.lower()))
    if restored.is_file():
        checkpoint = recovery.get("source") or recovery.get("manifest") or recovery.get("checkpoint")
        match = re.search(r"campaign-checkpoint-\d+-\d+",str(checkpoint))
        body = "Found the native runner's restored-checkpoint marker."
        if match:
            body += " Source checkpoint " + match[0] + "."
        put(db,identity(run,"restore"),"rewind",start,platform,"Checkpoint reopened",body,run,source)
    private_media = report_media_is_private(path)
    contact_sheet = "" if private_media else store_image(sheet_path)
    failure = next((clean(read(path/key,480)) for key in ("controller-timeout","companion-loss","owner-death","gameplay-stall","archived-controller-failure.txt") if (path/key).is_file()),"").strip()
    rejected = final == "failed" or "Verification | The native game test exited with code" in log_text
    if failure or (rejected and contact_sheet):
        put(db,identity(run,"terminal-signal"),"failure",at,platform,failure or "Native trial failed","Native run marker",run,source,
            contact_sheet,{"contact_sheet": True} if contact_sheet else None)
    matched_lines = [m.groups() for line in log_text.splitlines() if (m:=STAMP.fullmatch(line))]
    for when, category, message in matched_lines:
        event(db,run,platform,timestamp(when,at),category.strip(),message,source,contact_sheet)
    cover = ""
    key_images = [] if private_media else [p for p in sorted(set(snaps)) if not re.search(r"^\d*\.?$|debug|thumbnail",p.stem,re.I)]
    if len(key_images) > 12:
        key_images = key_images[:3] + key_images[-9:]
    for screenshot in key_images:
        cover = add_image(db,screenshot,platform,run,source) or cover
    repeats = Counter(clean(m,240) for _,category,m in matched_lines
                      if category.strip() in {"Objective","Result","Scouting"} and IMPORTANT.search(m))
    loops = [{"message":message,"observations":count}
             for message,count in repeats.most_common(6) if count>1]
    highlights = [clean(m,280) for _,c,m in matched_lines if c.strip()!="Status" and IMPORTANT.search(m)]
    body = "\n".join(([failure] if failure else []) + highlights[-10:])
    meta = {"status":status,"mode":mode,"started":start,"rewinds":int(restored.is_file()),"checkpoints":cps,
            "policy":stage_policy[2] if stage_policy else "",
            "stage":stage_policy[1] if stage_policy else "end-return" if archived_end.is_file() else "",
            "revision":revision[1][:10] if revision else "", "snapshot":archived, "loops":loops,
            "loop_repeats":sum(count-1 for count in repeats.values() if count>1), "lineages":sorted(lineage),
            "player_status":last_player_status(matched_lines)}
    replans = [{"at": timestamp(when, at), "reason": clean(message.removeprefix(REPLAN).removesuffix(
                ". Scout new ground and set up a field camp."), 250)}
               for when, category, message in matched_lines if category.strip() == "Decision" and message.startswith(REPLAN)]
    if replans:
        meta["field_replans"] = replans[-8:]
    continuation = recovery.get("continuation") if isinstance(recovery, dict) else None
    if isinstance(continuation, dict) and isinstance(continuation.get("source_run"), str):
        previous = identity("run", continuation["source_run"])
        if db.execute("SELECT 1 FROM records WHERE id=? AND kind='run' AND platform=?", (previous, platform)).fetchone():
            meta["resumed_from"] = previous
        meta["mode"] = "Assisted"
        objective = next((clean(message, 180) for _, category, message in reversed(matched_lines)
                          if category.strip() == "Objective"), "")
        progress = ["Verified the same player and original living Mushroom when opening the save."]
        progress.extend(clean(message, 220) for _, category, message in matched_lines[-10:]
                        if category.strip() == "Result")
        meta["workspace_findings"] = {"objective": objective, "progress": progress}
        if read(closed, 30).strip() == "verified" and (path/"saved-world/level.dat").is_file():
            meta["verified_closed_save"] = True
            outcome = read_json(path/"assisted-job-result.json")
            if isinstance(outcome, dict) and outcome.get("reason"):
                meta["assisted_exit"] = clean(outcome["reason"], 80)
            elif (path/"controller-timeout").is_file():
                meta["assisted_exit"] = "runner-expired"
    if observed := observe(path, platform, meta):
        meta["world_observed"] = observed
    if contact_sheet:
        meta["contact_sheet"] = contact_sheet
    put(db,identity("run",run),"run" if log.is_file() else "evidence",at,platform,run,body,run,source,
        contact_sheet or cover,meta)
    for manifest in manifests:
        if (manifest.parent/"world/level.dat").is_file():
            payload = read_json(manifest)
            if isinstance(payload, dict):
                record_campaign_save(db, identity(run, manifest.parent.name), run, file_time(manifest),
                                     payload, milestone(campaign_from_manifest(payload)))
    if continuation and meta.get("verified_closed_save"):
        try:
            preserve_assisted_save(db, path, platform, recovery)
        except (OSError, ValueError):
            db.execute("DELETE FROM imports WHERE source=?", (str(path),))
            raise
    if log.is_file():
        if archived_end.is_file():
            for when, category, message in matched_lines:
                if category.strip() == "Objective":
                    observed = int(datetime.fromisoformat(timestamp(when, at)).timestamp())
                    store_quest(db, platform, run, observed, {"kind": "side", "objective": clean(message, 180)})
        quest = local_quest(path, first + "\n" + log_text, final)
        if quest["kind"] != "unknown":
            store_quest(db, platform, run, int(datetime.fromisoformat(at).timestamp()), quest)

def import_workers(db):
    path = REVIEW/"windows-checkpoint.json"
    snapshot = read_json(path)
    if snapshot and not marked(db,str(path),"v3:"+modified([path])):
        at = timestamp(snapshot.get("observed_at_utc"),file_time(path))
        for item in snapshot.get("runs",[]):
            run = item.get("run","")
            if not run:
                continue
            platform = "Windows · Java"
            status = str(item.get("status","unknown"))
            rewind = int(bool(item.get("restored_checkpoint_verified")))
            controller = str(item.get("controller") or "")
            stage_policy = re.search(r"Stage ([\w-]+), policy ([\w-]+)", controller)
            started_match = STAMP.search(controller)
            started = timestamp(started_match.group(1), "") if started_match else ""
            reason = clean(item.get("rewind_reason"),450)
            meta = {"status":status,"mode":item.get("campaign_mode","Unclassified"),"started":started,
                    "rewinds":rewind,"checkpoints":item.get("checkpoints",0),"revision":item.get("revision",""),
                    "last_action_age_seconds":item.get("action_age_seconds"),
                    "stage":stage_policy[1] if stage_policy else "",
                    "policy":stage_policy[2] if stage_policy else "",
                    "rewind_reason":reason,"worker_observed_at":at}
            lines = [clean(line,700) for line in item.get("latest",[])]
            matched_lines = [match.groups() for line in lines if (match := STAMP.fullmatch(line))]
            meta["player_status"] = last_player_status(matched_lines)
            seen = int(datetime.fromisoformat(at).timestamp())
            quest = worker_quest(item)
            if item.get("quest_source") or not db.execute(
                "SELECT 1 FROM quest_observations WHERE platform=? AND run_id=? AND seen<=?",
                (platform, run, seen),
            ).fetchone():
                store_quest(db, platform, run, seen, quest)
            if reason and status not in {"ready", "starting", "resuming"}:
                lines.insert(0,reason)
            source = GITHUB+"/issues/166"
            existing = db.execute("SELECT image FROM records WHERE id=?",(identity("run",run),)).fetchone()
            put(db,identity("run",run),"run",at,platform,run,"\n".join(lines),run,source,existing[0] if existing else "",meta)
            if rewind:
                key = identity(run,"restore")
                if not db.execute("SELECT 1 FROM records WHERE id=?",(key,)).fetchone():
                    put(db,key,"rewind",at,platform,"Worker verified a checkpoint reopen",reason,run,source)
            for at_text, category, message in matched_lines:
                event(db,run,platform,timestamp(at_text,at),category.strip(),message,source)
    path = REVIEW/"expedition-checkpoint.json"
    snapshot = read_json(path)
    if snapshot and not marked(db,str(path),modified([path])):
        observed_at = timestamp(snapshot.get("observed_at_utc"),file_time(path))
        for item in snapshot.get("recent_local_runs",[]):
            run = str(item.get("run",""))
            if not run or db.execute("SELECT 1 FROM records WHERE id=?",(identity("run",run),)).fetchone():
                continue
            at = timestamp(item.get("last_activity_utc"),observed_at)
            restored = int(bool(item.get("restored_checkpoint")))
            platform = "Mac · Java"
            meta = {"status":item.get("status"), "mode":"Restored" if restored else "Unclassified",
                    "rewinds":restored,"started":item.get("started_utc"),"worker_observed_at":observed_at}
            put(db,identity("run",run),"run",at,platform,run,
                clean("\n".join(item.get("reported_milestones",[]))),run,source_for(platform),meta=meta)
            for line in item.get("playtest_log","").splitlines():
                if match := STAMP.fullmatch(line):
                    event(db,run,platform,timestamp(match[1],at),match[2].strip(),match[3],source_for(platform))
            if restored:
                put(db,identity(run,"restore"),"rewind",at,platform,"Checkpoint reopened",
                    "The exported Mac checkpoint records a native restore marker.",run,source_for(platform))
    path = REVIEW/"switch-checkpoint.json"
    snapshot = read_json(path)
    if snapshot and not marked(db,str(path),"v2:"+modified([path])):
        at = timestamp(snapshot.get("observed_at_utc"),file_time(path))
        body = "\n".join(f"{key.replace('_',' ').capitalize()} · {clean(value)}" for key,value in snapshot.items() if key!="observed_at_utc")
        run_id = str(snapshot.get("run") or "switch-local-survival")
        put(db,identity("switch",at),"evidence",at,"Switch · Bedrock","Retail Switch QA checkpoint",body,run_id=run_id,source=GITHUB+"/issues/148")
        quest = campaign_quest(snapshot.get("campaign_progress"), clean(snapshot.get("scenario"), 180))
        if quest or snapshot.get("scenario"):
            store_quest(db,"Switch · Bedrock",run_id,int(datetime.fromisoformat(at).timestamp()),
                        quest or {"kind":"side","objective":clean(snapshot["scenario"],180)})
    path = REVIEW/"bedrock-checkpoint.json"
    snapshot = read_json(path)
    if snapshot and not marked(db,str(path),"v1:"+modified([path])):
        at = timestamp(snapshot.get("observed_at_utc"),file_time(path))
        platform = str(snapshot.get("platform") or "Mac · Bedrock")
        run_id = str(snapshot.get("run") or "bedrock-expedition")
        quest = campaign_quest(snapshot.get("campaign_progress"), clean(snapshot.get("scenario"), 180))
        body = clean(snapshot.get("summary") or snapshot.get("scenario") or "Bedrock expedition checkpoint")
        put(db,identity("run",run_id),"run",at,platform,run_id,body,run_id,source_for(platform),
            meta={"status":snapshot.get("status","ready"),"mode":(quest or {}).get("mode","Restored"),
                  "started":timestamp(snapshot.get("started_utc"),at),"worker_observed_at":at})
        if quest:
            store_quest(db,platform,run_id,int(datetime.fromisoformat(at).timestamp()),quest)
    switch_screenshots = SWITCH/"realm-smoke-20261129/local-single-player"
    for name in ("40-look-right.jpg","41-forward.jpg","42-x.jpg","49-wait.jpg"):
        path = switch_screenshots/name
        if path.is_file():
            add_image(db,path,"Switch · Bedrock","switch-local-survival",GITHUB+"/issues/148#issuecomment-7267624226")

def world_imported(db, path, stamp, platform, report):
    """Backfill unchanged run metadata without recopying historical media."""
    key = str(path)
    previous = db.execute("SELECT stamp FROM imports WHERE source=?", (key,)).fetchone()
    current = "world-v1:" + stamp
    if previous and previous[0] == current:
        return True
    if previous and previous[0] == stamp:
        actual = observe(path.parent, platform, report)
        if actual:
            db.execute("""UPDATE records SET meta=json_set(meta,'$.world_observed',json(?))
                          WHERE id=? AND kind='run' AND platform=?""",
                       (json.dumps(actual), identity('run', path.parent.name), platform))
        db.execute("UPDATE imports SET stamp=? WHERE source=?", (current, key))
        return True
    return marked(db, key, current)


def import_switch_reports(db):
    platform = "Switch · Bedrock"
    platform_name = "Nintendo Switch"
    source = source_for(platform)
    reports = {path.parent.name: path for root in (SWITCH, QA / "switch-evidence")
               for path in root.glob("*/report.json")}
    for path in reports.values():
        report = read_json(path)
        if (not isinstance(report,dict) or report.get("platform") != platform_name
                or not report.get("scenario")):
            continue
        candidates = []
        for verdict_path in path.parent.glob("*-result.json"):
            verdict = read_json(verdict_path)
            if (isinstance(verdict,dict) and verdict.get("platform") == platform_name
                    and belongs_to_switch_report(report, verdict)
                    and verdict.get("status") in {"passed","blocked","failed"} and verdict.get("reason")):
                candidates.append((verdict_path.stat().st_mtime, verdict_path, verdict))
        latest = max(candidates,default=None)
        if latest is None and report.get("status") not in {"ended","passed","blocked","failed"}:
            continue
        inputs = [path, path.parent/"world-observed.json", *(item[1] for item in candidates)]
        if world_imported(db, path, "v7:"+modified(inputs), platform,
                          {**report, **latest[2]} if latest else report):
            continue
        run = path.parent.name
        at = file_time(path)
        scenario = clean(report["scenario"],180)
        began = at
        if match := re.search(r"\d{8}T\d{6}Z$", run):
            with suppress(ValueError):
                began = min(at,datetime.strptime(match[0],"%Y%m%dT%H%M%SZ")
                            .replace(tzinfo=timezone.utc).isoformat())
        store_quest(db, platform, run, int(datetime.fromisoformat(began).timestamp()),
                    campaign_quest(report.get("campaign_progress"), scenario) or {"kind":"side","objective":scenario})
        verdict = latest[2] if latest else report
        steps = verdict.get("steps") or report.get("steps") or []
        death = next((step for step in steps if isinstance(step,dict) and step.get("name") == "player-died"),None)
        body = f'Physical Switch test · {clean(verdict["status"]).capitalize()}'
        if not latest and verdict.get("reason"):
            body += ". " + clean(verdict["reason"],750)
        legacy_key = identity(run,"result")
        legacy = db.execute("SELECT title,at FROM records WHERE id=?",(legacy_key,)).fetchone()
        for _, result_path, result in candidates:
            result_at = timestamp(result.get("finished_utc"),file_time(result_path))
            title = clean(result.get("scenario") or scenario,180)
            summary = f'Physical Switch test · {clean(result["status"]).capitalize()}. {clean(result["reason"],750)}'
            # Keep the prior result's permalink when separating phases of the same run.
            key = legacy_key if legacy and (title,result_at) == tuple(legacy) else identity(run,"result",result_path.name)
            metadata = {"status": result["status"], **assignment_reference(db, result.get("assignment_id"), platform)}
            case, check = result.get("companion_case"), result.get("qa_check")
            seed, artifact = result.get("variation_seed"), result.get("addon_sha256")
            if (case == "feed" and check == "companion-feed.one-meal-heals-original-dog"
                    and type(seed) is int and isinstance(artifact, str) and re.fullmatch(r"[0-9a-f]{64}", artifact)
                    and result["status"] in {"failed", "passed"} and result.get("original_dog")
                    and (result["status"] == "failed" or result.get("server_stop_verified"))):
                metadata["qa_proof"] = {"scenario": "companion-feed", "check": check,
                                        "variation": str(seed), "artifact": artifact, "result": result["status"]}
            put(db,key,"evidence",result_at,platform,title,summary,run,source,meta=metadata)
            if result is verdict:
                at, body = result_at, summary
        if death:
            if not latest:
                body += ". The native client reached the death screen during this attempt."
            image = path.parent / Path(str(death.get("image") or "")).name
            if image.is_file():
                put(db,identity(run,"player-died"),"failure",file_time(image),platform,
                    "Switch Survival player death","Native death screen captured on the test console.",
                    run,source,store_image(image))
        put(db,identity("run",run),"run",at,platform,scenario,body,run,source,
            meta={"status":verdict["status"],"started":began,
                  "world_observed": observe(path.parent, platform, {**report, **verdict})})

def import_background_scenario_reports(db):
    lane = "Windows · Bedrock server"
    for path in (QA / "background-bedrock/evidence").glob("*/result.json"):
        result = read_json(path)
        if not isinstance(result, dict) or result.get("platform") != lane or result.get("run") != path.parent.name:
            continue
        assignment = assignment_reference(db, result.get("assignment_id"), lane)
        if result.get("status") not in {"passed", "failed", "blocked"}:
            continue
        if marked(db, str(path), "background-v1:" + modified([path])):
            continue
        at = timestamp(result.get("observed_at"), file_time(path))
        title = clean(result.get("scenario"), 180)
        put(db, identity(path.parent.name, "background-scenario"), "evidence", at, "Bedrock server", title,
            clean(result.get("reason"), 800), path.parent.name, source_for("Bedrock server"),
            meta={**assignment, "status": result["status"], "case": result.get("case"), "seed": result.get("seed"),
                  "artifact": result.get("bundle_sha256"), "input": "Simulated Bedrock players"})


def import_mac_bedrock_reports(db):
    platform = "Mac · Bedrock"
    names = {"movement": "Retail movement verified", "inventory": "Native inventory open",
             "reopened": "Reopened disposable save", "failure": "Last verified fixture screen"}
    for path in (QA / "mac-bedrock/evidence").glob("*/mac-bedrock-result.json"):
        report = read_json(path)
        if not isinstance(report, dict) or report.get("status") not in {"passed", "blocked", "failed"}:
            continue
        run = report.get("run")
        if run != path.parent.name or not str(run).startswith("mac-bedrock-"):
            continue
        if world_imported(db, path, "v2:" + modified([path, path.parent/"world-observed.json"]), platform, report):
            continue
        at = timestamp(report.get("observed_at"), file_time(path))
        began = at
        with suppress(ValueError):
            began = datetime.strptime(run.removeprefix("mac-bedrock-"), "%Y%m%dT%H%M%S%fZ").replace(tzinfo=timezone.utc).isoformat()
        scenario = clean(report.get("scenario"), 180)
        body = clean(f'{report["status"].capitalize()}. {report.get("reason", "")} '
                     f'{report.get("client", "")}. Local world, window-targeted keyboard.', 600)
        store_quest(db, platform, run, int(datetime.fromisoformat(began).timestamp()),
                    {"kind": "side", "objective": scenario})
        put(db, identity("run", run), "run", at, platform, scenario, body, run, source_for(platform),
            meta={"status": report["status"], "started": began,
                  "world_observed": observe(path.parent, platform, report)})
        put(db, identity(run, "result"), "evidence", at, platform, scenario, body, run, source_for(platform),
            meta={**assignment_reference(db, report.get("assignment_id"), platform),
                  "status": report["status"], "seed": report.get("seed"),
                  "fixture": report.get("fixture_sha256"), "input": report.get("input")})
        screenshots = names
        if report["status"] == "passed" and report.get("assignment_id"):
            screenshots = {**names, "scenario-fed": "Native feeding verified in retail Minecraft",
                           "scenario-reopened": "The same healed Mushroom verified after reopen"}
        for name, caption in screenshots.items():
            image = path.parent / (name + ".jpg")
            if image.is_file():
                with suppress(OSError):
                    put(db, identity(run, name), "screenshot", file_time(image), platform, caption, "", run,
                        source_for(platform), store_image(image))


def import_local_guidance(db):
    path = REVIEW / "latest.md"
    title, _, body = read(path).partition("\n")
    match = re.fullmatch(r"### Astra campaign strategy · ([0-9T.]+-[0-9a-f]+)", title)
    if match and body.strip():
        key = identity("local-guidance", match[1])
        put(db, key, "guidance", file_time(path), "Project", "Astra campaign strategy",
            clean(body.strip()), source=GITHUB + "/issues/158", meta={"author": "Astra"})
        state = read_json(REVIEW / "strategy-state.json")
        triage = read_json(REVIEW / "latest-triage.json")
        strategy = state.get("latest_review", {}) if isinstance(state, dict) else {}
        if (not isinstance(triage, dict) or strategy.get("id") != match[1]
                or strategy.get("created_at") != triage.get("observed_at")):
            return
        for row in (triage.get("multiverse") or {}).get("stalled_java_runs", []):
            platform, run = row.get("platform"), row.get("run")
            if platform not in {"Mac · Java", "Windows · Java"} or not isinstance(run, str):
                continue
            put(db, identity(key, platform, run), "guidance", file_time(path), platform,
                "Astra reviewed this stall", "The run was included in the evidence for Astra’s published strategy.",
                run, source_for(platform), meta={"remediation_type": "review", "guidance": key})


def import_recovery_receipts(db):
    for path in (ROOT / "remediation").glob("*.json"):
        receipt = read_json(path)
        if not isinstance(receipt, dict) or receipt.get("platform") not in {"Mac · Java", "Windows · Java"}:
            continue
        platform = receipt["platform"]
        run = receipt.get("run")
        if not isinstance(run, str) or not re.fullmatch(r"[a-zA-Z0-9._-]{1,150}", run):
            continue
        entries = [("attempt", attempt) for attempt in (receipt.get("attempts") or [])]
        if disposition := receipt.get("disposition"):
            entries.append(("disposition", disposition))
        for entry_type, attempt in entries:
            if not isinstance(attempt, dict) or not isinstance(attempt.get("id"), str):
                continue
            at = timestamp(attempt.get("at"), "")
            title = clean(attempt.get("title"), 140).strip()
            body = clean(attempt.get("outcome"), 900).strip()
            if not (at and title and body):
                continue
            put(db, identity(platform, run, "recovery-" + entry_type, attempt["id"]), "evidence",
                at, platform, title, body, run, source_for(platform),
                meta={"remediation_type": entry_type, "resumed": attempt.get("resumed") is True,
                      "closed": attempt.get("closed") is True})


def belongs_to_switch_report(report, verdict):
    if report.get("world"):
        return verdict.get("world") == report["world"]
    return (report.get("route") == "dock HDMI / Switch system menus"
            and verdict.get("route") == report["route"]
            and verdict.get("scenario") == report["scenario"])

def import_github(db):
    issues = {}
    for number in (158,166,148,147):
        response = subprocess.run([str(REVIEW/"gh"),"issue","view",str(number),"-R","alicon/minecraft-mods",
                                   "--json","body,comments,createdAt,title,url"],capture_output=True,text=True,timeout=35,check=True)
        issues[number] = json.loads(response.stdout)
    for number, issue in issues.items():
        put(db,identity("gh",number),"evidence",timestamp(issue["createdAt"],now()),"Project",issue["title"],clean(issue["body"]),source=issue["url"])
        for item in issue["comments"]:
            body = clean(item["body"])
            title_line = next((line for line in body.splitlines() if line.strip() and not line.startswith("Generated by")),"")
            title = title_line.strip(" #*")[:150] or f"Issue #{number} update"
            kind = "guidance" if re.search(r"^### Hourly (?:Astra|Gemini)",body,re.M) else "evidence"
            platform = "Project"
            if re.search(r"switch",title,re.I):
                platform = "Switch · Bedrock"
            elif re.search(r"bedrock|BDS",title,re.I) and not re.search(r"Java",title,re.I):
                platform = "Mac · Bedrock"
            elif re.search(r"Nether|Java",title,re.I) and not re.search(r"Bedrock",title,re.I):
                platform = "Windows · Java" if re.search(r"Windows|Dad.s Beast",title,re.I) else "Mac · Java"
            put(db,identity("gh",item["url"]),kind,timestamp(item["createdAt"],now()),platform,title,body,
                source=item["url"],meta={"issue":number, "author":("Gemini" if "Hourly Gemini" in title else "Astra") if kind=="guidance" else ""})
            if (item.get("author") or {}).get("login") == "alicon":
                import_fix_receipts(db, item)

def import_git(db):
    paths = ["tools/playtest-harness","scripts/run-mushroom-java-survival.sh","scripts/run-mushroom-java-survival.ps1",
             "scripts/summarize-mushroom-expedition.py","scripts/smoke-mushroom-bedrock.py","tools/mc-agent-mcp"]
    try:
        result = subprocess.run(["/usr/bin/git","-C",str(REPO),"log","HEAD","--format=%H%x09%aI%x09%s","--",*paths],
                                capture_output=True,text=True,timeout=20)
    except subprocess.TimeoutExpired:
        result = None
    if result is not None and result.returncode == 0:
        commits = [line.split("\t",2) for line in result.stdout.splitlines()]
    else:
        # Background macOS jobs may not read the Documents checkout.
        since = (datetime.now(timezone.utc)-timedelta(days=5)).isoformat(timespec="seconds")
        def load(path):
            output = subprocess.run([str(REVIEW/"gh"), "api", "-X", "GET", "repos/alicon/minecraft-mods/commits",
                "-f","sha=abel/mushroom-end-expedition","-f",f"path={path}","-f",f"since={since}",
                "-f","per_page=100"],capture_output=True,text=True,timeout=20,check=True)
            return json.loads(output.stdout)
        with ThreadPoolExecutor(max_workers=4) as pool:
            items = {item["sha"]:item for group in pool.map(load,paths) for item in group}
        commits = [(sha,row["commit"]["author"]["date"],row["commit"]["message"].splitlines()[0])
                   for sha,row in items.items()]
    for rev,at,title in commits:
        put(db,identity("git",rev),"harness",timestamp(at,now()),"Project",clean(title),f"Harness revision {rev[:8]}",
            source=GITHUB+"/commit/"+rev,meta={"revision":rev[:8]})

def import_lessons(db):
    for item in read_json(SOURCE/"lessons.json"):
        put(db,identity("lesson",item["key"]),"lesson",item["at"],item["platform"],item["title"],item["body"],
            source=item["source"],meta={"class":item["class"],"takeaway":item["takeaway"]})

def import_verified_fixes(db):
    for item in read_json(SOURCE/"verified_fixes.json"):
        write_verified_fix(db, item)

def write_verified_fix(db, item):
    evidence = {platform: item.get("evidence", {}).get(platform, item["source"])
                for platform in item["platforms"]}
    meta = {"fix_id":item["key"],"area":item["area"],"verification":item.get("verification","")}
    for platform, source in evidence.items():
        put(db,identity("bugfix",item["key"],platform),"bugfix",item["at"],platform,
            item["title"],item["body"],run_id=item.get("run_id",""),source=source,meta=meta)

def import_fix_receipts(db, comment):
    entries = re.findall(r"^`{3}multiverse-fix\s*\n([^\x60]{1,3000})\n`{3}\s*$",
                         comment["body"], re.M)
    for raw in entries[:12]:
        try:
            item = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(item, dict):
            continue
        limits = {"key":80,"title":150,"body":900,"verification":60,"area":40}
        if not all(isinstance(item.get(field),str) and 0 < len(item[field].strip()) <= limit
                   for field, limit in limits.items()):
            continue
        platforms = item.get("platforms")
        if (not re.fullmatch(r"[a-z0-9][a-z0-9-]*",item["key"])
                or item["area"] not in {"Test harness","Game and pack"}
                or not isinstance(platforms,list) or not platforms
                or not all(isinstance(p,str) and p in BUG_TEST_TYPES for p in platforms)):
            continue
        item = {field: clean(item[field],limit).strip() for field,limit in limits.items()}
        # The same fix can receive a new platform verification later.
        for platform in dict.fromkeys(platforms):
            key = identity("bugfix",item["key"],platform)
            if not db.execute("SELECT 1 FROM records WHERE id=?", (key,)).fetchone():
                write_verified_fix(db, dict(item, platforms=[platform],
                    at=timestamp(comment["createdAt"],now()), source=comment["url"]))

def workspace_run_detail(db, traces, receipts, platform, run, source):
    actions = []
    for trace in traces:
        for line in tail(trace).splitlines():
            with suppress(ValueError):
                row = json.loads(line)
                if isinstance(row, dict) and (at := timestamp(row.get("at"), "")):
                    actions.append((at, row))
    actions.sort(key=lambda item: item[0])
    progress = []
    if any(row.get("action") == "fortress_covered_walk" for _, row in actions):
        progress.append("Traversed the covered approach to the Nether fortress.")
    if any(row.get("action") in ("roofed_sortie_shot", "bulkhead_sortie_shot")
           and row.get("hit") is True for _, row in actions):
        progress.append("Landed a bow hit on a Blaze.")
    if any(row.get("action") == "salvage_gear_back_behind_cover" for _, row in actions):
        progress.append("Recovered dropped gear and brought it back behind cover.")
    rod_counts = [row.get(field) for _, row in actions for action, field in
                  (("fortress_result", "carried"), ("bulkhead_sortie_complete", "rodCount"))
                  if row.get("action") == action and type(row.get(field)) is int]
    if any(count > 0 for count in rod_counts):
        progress.append(f"Confirmed {max(rod_counts)} blaze rods in inventory during the attempt.")
    elif progress:
        progress.append("Blaze rod pickup is unverified.")

    deaths = set()
    last_respawn = None
    for path in receipts:
        receipt = read_json(path)
        if not isinstance(receipt, dict):
            continue
        before = receipt.get("before")
        if isinstance(before, dict) and before.get("dead") is True:
            for entry in receipt.get("deaths") or []:
                if not isinstance(entry, dict):
                    continue
                message = re.fullmatch(r"\S+ (was .+|drowned|fell .+|burned .+|died)", str(entry.get("text", "")))
                millis = entry.get("timeMs")
                if message and type(millis) is int and 0 < millis < 10**13:
                    at = datetime.fromtimestamp(millis / 1000, timezone.utc).isoformat(timespec="seconds")
                    deaths.add((at, "Player " + clean(message[1], 180)))
        after = receipt.get("after")
        if (isinstance(after, dict) and after.get("inWorld") is True and after.get("dead") is False
                and isinstance(after.get("health"), (int, float)) and after["health"] > 0):
            at = file_time(path)
            if last_respawn is None or at > last_respawn[0]:
                inventory = receipt.get("inventory")
                health = after["health"]
                maximum = after.get("maxHealth")
                last_respawn = (at, {"at": at, "dimension": clean(after.get("dimension"), 60),
                                     "health": health, "max_health": maximum,
                                     "inventory_empty": isinstance(inventory, list) and not inventory})
    for at, title in sorted(deaths):
        put(db, identity(run, "native-death", at, title), "failure", at, platform, title,
            "Death message captured by the Java client.", run, source, meta={"terminal": True})
    for at, row in actions:
        action = row.get("action")
        if not isinstance(action, str) or not action.endswith("_stopped") or not row.get("reason"):
            continue
        if row.get("health") == 0 and any(0 <=
                (datetime.fromisoformat(at) - datetime.fromisoformat(death_at)).total_seconds() <= 120
                for death_at, _ in deaths):
            continue
        reason = re.sub(r"^AssertionError \[ERR_ASSERTION\]: ", "", clean(row["reason"], 400))
        title = "Controller stopped the attempt"
        if row.get("health") == 0:
            title = "Attempt stopped at zero health"
        elif reason.startswith("A hostile mob is too close"):
            title = "A hostile mob was too close to continue"
        elif reason.startswith(("Native geometry changed", "Could not find another dry path", "Could not settle on")):
            title = "Terrain blocked the planned route"
        put(db, identity(run, "trace-stop", at, action), "failure", at, platform, title,
            reason, run, source, meta={"terminal": row.get("health") == 0})
    result = {"progress": progress}
    if progress:
        result["objective"] = "Recover blaze rods at the Nether fortress."
    if last_respawn and deaths and last_respawn[0] >= max(at for at, _ in deaths):
        result["respawn"] = last_respawn[1]
    return result, actions

def import_gamedir_workspaces(db, tmp_root=Path("/private/tmp")):
    for workspace in qa_workspaces(tmp_root):
        # Each workspace is an independently retryable import. Give live telemetry
        # and owner decisions a chance to write between large workspace batches.
        with db:
            import_gamedir_workspace(db, workspace)


def import_gamedir_workspace(db, workspace):
    profile = workspace / "profile"
    if not (profile / "saves").is_dir() or profile.is_symlink():
        return
    run = workspace.name
    traces = sorted(path for path in workspace.glob("*.jsonl") if not path.is_symlink())
    receipts = sorted(path for pattern in ("*-death.json", "*-respawn.json")
                      for path in workspace.glob(pattern) if not path.is_symlink())
    snaps = sorted(profile.glob("screenshots/*.png"))
    icons = sorted(profile.glob("saves/*/icon.png"))
    reopen = workspace / "reopen-verified.json"
    reunion = workspace / "reunion-result.json"
    markers = [workspace / "game.log", reopen, reunion, *traces, *receipts, *snaps, *icons]
    stamp = "ws4:" + modified(markers)
    if marked(db, f"workspace:{workspace}", stamp):
        return
    platform = "Mac · Java"
    source = source_for(platform)
    cover = ""
    for snap in snaps[:6]:
        cover = add_image(db, snap, platform, run, source) or cover
    for icon in icons[:6]:
        if asset := store_image(icon):
            put(db, identity("image", run, asset), "evidence", file_time(icon), platform,
                "Saved world icon", "Thumbnail from the world selection screen.", run, source, asset)
    findings, actions = workspace_run_detail(db, traces, receipts, platform, run, source)
    highlights = [clean(row["action"], 200) for _, row in actions[-12:]
                  if isinstance(row.get("action"), str)]
    body = "\n".join(highlights) or "Native Mac runClient session."
    at = max([file_time(path) for path in (*traces, *receipts)] or [file_time(profile)])
    key = identity("run", run)
    existing = db.execute("SELECT meta FROM records WHERE id=?", (key,)).fetchone()
    meta = json.loads(existing[0]) if existing else {"mode": "Assisted", "stage": "expedition"}
    meta["workspace_findings"] = findings
    verified = read_json(reopen)
    if isinstance(verified, dict) and verified.get("kind") == "assisted-continuation":
        previous_run = verified.get("source_run")
        previous_key = identity("run", previous_run)
        if isinstance(previous_run, str) and previous_run != run and db.execute(
            "SELECT 1 FROM records WHERE id=? AND platform=? AND kind='run'", (previous_key, platform)
        ).fetchone():
            meta["resumed_from"] = previous_key
            findings["objective"] = clean(verified.get("objective"), 180)
            confirmed = ["Opened a verified copy of the archived world with the same player."]
            if any(row.get("action") == "salvage_nether_crossed" for _, row in actions):
                confirmed.append("Returned through the existing Nether portal.")
            result = read_json(reunion)
            if isinstance(result, dict) and result.get("originalDog") == verified.get("original_dog"):
                if result.get("originalDog") and result.get("health", 0) > 0:
                    confirmed.append("Reunited with the original living Mushroom in the Nether refuge.")
            findings["progress"] = confirmed
    put(db, key, "run", at, platform, run, body, run, source, cover, meta)

def import_benchmark_failure_sheets(db):
    from trial_film import indexed_report, recent_replays

    # Visual replay failures have a completed public claim but no scored benchmark receipt.
    for report in recent_replays(QA):
        if ((report / 'contact-sheet.png').is_file() and (report / 'visual-review.json').is_file()
                and read(report / 'status', 64).strip() == 'failed'):
            import_report(db, report, platform='Mac · Java')

    # Use the public postmortem index and keep sealed cohorts outside the asset importer.
    database = QA / "knowledge/knowledge.sqlite3"
    platforms = {"mac": "Mac · Java", "linux": "Linux · Java", "windows": "Windows · Java"}
    with suppress(sqlite3.Error, OSError):
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as archive:
            rows = archive.execute("""SELECT report,host FROM run_postmortem
                WHERE julianday(finished_at)>=julianday('now','-1 day') ORDER BY finished_at DESC""").fetchall()
        for raw, host in rows:
            report = indexed_report(QA, raw)
            if host not in platforms or report is None:
                continue
            if not (report / "contact-sheet.png").is_file():
                continue
            status = read(report / "status", 64).strip()
            log = tail(report / "playtest.log", 8192)
            if status == "failed" or any(marker in log for marker in
                    ("Result | Run stopped.", "Verification | The native game test exited with code")):
                import_report(db, report, platform=platforms[host])


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("--local-only",action="store_true")
    args = parser.parse_args()
    initialize()
    errors = []
    with connect() as db:
        with db:
            import_preserved_campaigns(db)
        for path in reports():
            try:
                # Release the write lock between reports so live sampling can keep up.
                with db:
                    import_report(db, path)
            except (OSError, ValueError) as error:
                errors.append(str(error))
        with db:
            db.execute("""UPDATE records SET kind='event' WHERE kind='rewind'
                        AND title NOT IN ('Checkpoint reopened','Worker verified a checkpoint reopen')""")
        for operation in (
            import_benchmark_failure_sheets, import_gamedir_workspaces, import_local_guidance, import_recovery_receipts,
            import_workers, import_switch_reports, import_mac_bedrock_reports,
            import_background_scenario_reports, import_lessons, import_verified_fixes,
        ):
            with db:
                operation(db)
        if not args.local_only:
            for operation in (import_git,import_github):
                try:
                    operation(db)
                    db.commit()
                except (OSError, ValueError, subprocess.SubprocessError) as error:
                    errors.append(f"{operation.__name__}: {type(error).__name__}")
        db.execute("INSERT OR REPLACE INTO metadata VALUES ('last_sync',?)",(now(),))
        db.execute("INSERT OR REPLACE INTO metadata VALUES ('warnings',?)",(json.dumps([clean(e,300) for e in errors]),))
        print(dict(db.execute("SELECT kind,count(*) FROM records GROUP BY kind").fetchall()))
    if errors:
        print(f"{len(errors)} source warning(s)", file=sys.stderr)

if __name__ == "__main__":
    main()
