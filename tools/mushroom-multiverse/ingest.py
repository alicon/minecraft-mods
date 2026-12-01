import argparse
from collections import Counter
from quests import campaign_quest, local_quest, store_quest, worker_quest
from contextlib import suppress
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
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
            temp = target.with_suffix(".pending")
            temp.write_bytes(content)
            temp.replace(target)
        return name
    except OSError:
        return ""

def source_for(platform):
    return GITHUB + ("/issues/148" if "Bedrock" in platform or "Switch" in platform else "/issues/158")

def image_title(path):
    return re.sub(r"^\d+[-_]+", "", path.stem).replace("-", " ").replace("_"," ").strip().capitalize()

def add_image(db, path, platform, run, source):
    asset = store_image(path)
    if not asset:
        return ""
    put(db,identity("image",run,asset), "screenshot",file_time(path),platform,image_title(path),
        "Captured gameplay evidence. Timestamp reflects the saved screenshot.",run,source,asset)
    return asset

def event(db, run, platform, at, category, message, source):
    message = clean(message, 1700)
    if category == "Status" or not IMPORTANT.search(message):
        return
    kind = "failure" if FAILURE.search(message) else "event"
    put(db,identity(run,at,category,message),kind,at,platform,message,category,run,source)

def import_report(db,path):
    log = path/"playtest.log"
    restored = path/"restored-checkpoint.json"
    launch = path/"campaign-launch"
    build = path/"source-build.txt"
    status_file = path/"status"
    snaps = list(path.glob("*.png")) + list((path/"progress-screenshots").glob("*.png"))
    if not log.is_file() and not snaps:
        return
    manifests = list(path.glob("campaign-checkpoint-*/restore.json"))
    stamp = "v5:" + modified([log,restored,launch,build,status_file,*snaps,*manifests])
    if marked(db,str(path),stamp):
        return
    log_text = tail(log)
    first = read(log,350)
    start = timestamp((STAMP.search(first).group(1) if STAMP.search(first) else ""),file_time(path/"start") if (path/"start").is_file() else file_time(path))
    at = file_time(log) if log.is_file() else file_time(path)
    name = path.name
    platform = "Windows · Java" if re.search(r"windows|\.win[-.]|283\d\d",name,re.I) else "Mac · Bedrock" if re.search(r"bedrock|blockintosh",name,re.I) else "Mac · Java"
    run = name
    archived = name.startswith("archive-")
    stage_policy = re.search(r"Stage ([\w-]+), policy ([\w-]+)",first)
    revision = re.search(r"(?i)(?:revision|commit)\s+([0-9a-f]{7,40})",read(build))
    mode = "Restored" if restored.is_file() else "Fresh" if re.search(r"mode\s*=\s*fresh",read(launch)) else "Unclassified"
    final = clean(read(status_file,100)).strip().lower()
    status = final if final in ENDINGS else ("archive" if archived else "evidence")
    source = source_for(platform)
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
    failure = next((clean(read(path/key,480)) for key in ("companion-loss","owner-death","gameplay-stall","archived-controller-failure.txt") if (path/key).is_file()),"").strip()
    if failure:
        put(db,identity(run,"terminal-signal"),"failure",at,platform,failure,"Native run marker",run,source)
    matched_lines = [m.groups() for line in log_text.splitlines() if (m:=STAMP.fullmatch(line))]
    for when, category, message in matched_lines:
        event(db,run,platform,timestamp(when,at),category.strip(),message,source)
    cover = ""
    key_images = [p for p in sorted(set(snaps)) if not re.search(r"^\d*\.?$|debug|thumbnail",p.stem,re.I)]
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
            "policy":stage_policy[2] if stage_policy else "", "stage":stage_policy[1] if stage_policy else "",
            "revision":revision[1][:10] if revision else "", "snapshot":archived, "loops":loops,
            "loop_repeats":sum(count-1 for count in repeats.values() if count>1), "lineages":sorted(lineage)}
    put(db,identity("run",run),"run" if log.is_file() else "evidence",at,platform,run,body,run,source,cover,meta)
    if log.is_file():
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
            for line in lines:
                if match := STAMP.fullmatch(line):
                    event(db,run,platform,timestamp(match[1],at),match[2].strip(),match[3],source)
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
                    and report.get("world") and verdict.get("world") == report["world"]
                    and verdict.get("status") in {"passed","blocked","failed"} and verdict.get("reason")):
                candidates.append((verdict_path.stat().st_mtime, verdict_path, verdict))
        latest = max(candidates,default=None)
        if latest is None and report.get("status") not in {"ended","passed","blocked","failed"}:
            continue
        inputs = [path, *(item[1] for item in candidates)]
        if marked(db, str(path), "v3:"+modified(inputs)):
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
        legacy_key = identity(run,"result")
        legacy = db.execute("SELECT title,at FROM records WHERE id=?",(legacy_key,)).fetchone()
        for _, result_path, result in candidates:
            result_at = timestamp(result.get("finished_utc"),file_time(result_path))
            title = clean(result.get("scenario") or scenario,180)
            summary = f'Physical Switch test · {clean(result["status"]).capitalize()}. {clean(result["reason"],750)}'
            # Keep the prior result's permalink when separating phases of the same run.
            key = legacy_key if legacy and (title,result_at) == tuple(legacy) else identity(run,"result",result_path.name)
            put(db,key,"evidence",result_at,platform,title,summary,run,source)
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
            meta={"status":verdict["status"],"started":began})

def import_mac_bedrock_reports(db):
    platform = "Mac · Bedrock"
    names = {"movement": "Retail movement verified", "inventory": "Native inventory open",
             "reopened": "Reopened disposable save", "failure": "Last verified fixture screen"}
    for path in (QA / "mac-bedrock/evidence").glob("*/mac-bedrock-result.json"):
        report = read_json(path)
        if not isinstance(report, dict) or report.get("status") not in {"passed", "blocked"}:
            continue
        run = report.get("run")
        if run != path.parent.name or not str(run).startswith("mac-bedrock-"):
            continue
        if marked(db, str(path), "v1:" + modified([path])):
            continue
        at = timestamp(report.get("observed_at"), file_time(path))
        began = at
        with suppress(ValueError):
            began = datetime.strptime(run.removeprefix("mac-bedrock-"), "%Y%m%dT%H%M%S%fZ").replace(tzinfo=timezone.utc).isoformat()
        scenario = clean(report.get("scenario"), 180)
        body = clean(f'{report["status"].capitalize()}. {report.get("reason", "")} '
                     f'{report.get("client", "")}. Local world, keyboard and mouse.', 600)
        store_quest(db, platform, run, int(datetime.fromisoformat(began).timestamp()),
                    {"kind": "side", "objective": scenario})
        put(db, identity("run", run), "run", at, platform, scenario, body, run, source_for(platform),
            meta={"status": report["status"], "started": began})
        put(db, identity(run, "result"), "evidence", at, platform, scenario, body, run, source_for(platform))
        for name, caption in names.items():
            image = path.parent / (name + ".jpg")
            if image.is_file():
                with suppress(OSError):
                    put(db, identity(run, name), "screenshot", file_time(image), platform, caption, "", run,
                        source_for(platform), store_image(image))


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
    result = subprocess.run(["/usr/bin/git","-C",str(REPO),"log","HEAD","--format=%H%x09%aI%x09%s","--",*paths],
                            capture_output=True,text=True,timeout=20)
    if result.returncode == 0:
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

def import_gamedir_workspaces(db, tmp_root=Path("/private/tmp")):
    for workspace in qa_workspaces(tmp_root):
        profile = workspace / "profile"
        if not (profile / "saves").is_dir() or profile.is_symlink():
            continue
        run = workspace.name
        traces = sorted(workspace.glob("*.jsonl"))
        snaps = sorted(profile.glob("screenshots/*.png")) + sorted(profile.glob("saves/*/icon.png"))
        markers = [workspace / "game.log", workspace / "reopen-verified.json", *traces, *snaps]
        stamp = "ws1:" + modified(markers)
        if marked(db, f"workspace:{workspace}", stamp):
            continue
        at = file_time(traces[-1]) if traces else file_time(profile)
        source = GITHUB + "/issues/158"
        cover = ""
        for snap in snaps[:6]:
            cover = add_image(db, snap, "Mac · Java", run, source) or cover
        highlights = []
        for trace in traces[-4:]:
            for line in tail(trace, 24000).splitlines()[-6:]:
                with suppress(ValueError):
                    row = json.loads(line)
                    if isinstance(row, dict) and row.get("action"):
                        observation = row.get("observation")
                        pos = row.get("pos") or (observation.get("position") if isinstance(observation, dict) else None)
                        highlights.append(clean(f"{row.get('action')} {pos or ''}".strip(), 200))
        body = "\n".join(highlights[-8:]) or "Native Mac runClient session."
        existing = db.execute("SELECT meta FROM records WHERE id=?", (identity("run", run),)).fetchone()
        meta = json.loads(existing[0]) if existing and existing[0] else {"mode": "Assisted", "stage": "expedition"}
        put(db, identity("run", run), "run", at, "Mac · Java", run, body, run, source, cover, meta)

def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("--local-only",action="store_true")
    args = parser.parse_args()
    initialize()
    errors = []
    with connect() as db:
        for path in reports():
            try:
                import_report(db,path)
            except (OSError, ValueError) as error:
                errors.append(str(error))
        db.execute("""UPDATE records SET kind='event' WHERE kind='rewind'
                    AND title NOT IN ('Checkpoint reopened','Worker verified a checkpoint reopen')""")
        import_gamedir_workspaces(db)
        import_workers(db)
        import_switch_reports(db)
        import_mac_bedrock_reports(db)
        import_lessons(db)
        import_verified_fixes(db)
        db.commit()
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
