"""Sample owned QA clients without making in-game inputs."""
from collections import defaultdict
from contextlib import suppress
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import subprocess
import time

from audit import QA_HOME, connect, identity, initialize, put
from ingest import GITHUB, STAMP, read, tail
from timeline_data import epoch

PLAY_IDLE = 120
MAC, WINDOWS = "Mac · Java", "Windows · Java"
POSITION = re.compile(r"^At (-?\d+), (-?\d+), (-?\d+)\.")
PLAY_ACTIONS = {"craft", "mine", "break_block", "place", "place_block", "attack", "interact",
                "use_item", "eat", "sleep", "feed", "use", "attack_entity"}

def lines(path):
    for line in tail(path, 180_000).splitlines():
        if line.startswith("{"):
            with suppress(ValueError):
                yield json.loads(line)

def last_gameplay(log, actions=()):
    seen = 0
    position = None
    for line in log:
        if match := STAMP.fullmatch(line):
            at, category, message = match.groups()
            if category.strip() == "Action" and not re.search(r"try|fail|could not|did not|wait|scan|look",message,re.I):
                seen = max(seen, epoch(at))
            if pos := POSITION.match(message):
                current = pos.groups()
                if position is not None and current != position:
                    seen = max(seen, epoch(at))
                position = current
    for row in actions:
        result = row.get("observation") or {}
        if not isinstance(result,dict) or not row.get("ok"):
            continue
        action = row.get("action")
        flags = [result.get(key) for key in ("success","placed","broken","crafted","consumed","slept","hit")
                 if key in result]
        if (action in PLAY_ACTIONS and any(flag is True for flag in flags)) or (
                action == "go_to" and result.get("arrived") is True and result.get("ticks",0) > 0):
            seen = max(seen,epoch(row.get("at")))
    return seen

def classify(status, play, sampled):
    if status == "held":
        return "held", "Client running · QA hold"
    if play and sampled - play <= PLAY_IDLE:
        return "active", "Gameplay observed in the last two minutes"
    if status in {"starting","resuming"}:
        return "starting", "Client online · waiting for gameplay"
    return "stalled", "Client running · no gameplay observed in the last two minutes"

def first_stamp(log):
    if match := STAMP.match(log):
        return epoch(match[1])
    return 0

def mac_clients(sampled):
    output = subprocess.run(["/bin/ps","-ww","-axo","state=,command="],text=True,
                            capture_output=True,timeout=5,check=True).stdout
    roots = defaultdict(set)
    for line in output.splitlines():
        if not re.match(r"^\s*[A-Z][^ ]*\s+/.+?/bin/java\s",line) or "-Dmushroom.expedition.survivalTest=true" not in line:
            continue
        if match := re.search(r"-Dfabric.dli.config=(.+?)/\.gradle/loom-cache/",line):
            root = Path(match[1])
            if root.is_absolute():
                roots[root].add(line.split()[0][0])
    results = {}
    complete = True
    for root, states in roots.items():
        try:
            reports = [item for item in (root/"build/playtest-reports").iterdir()
                       if item.name.startswith("expedition-survival.") and (item/"status").is_file()]
            report = max(reports,key=lambda item: (item/"status").stat().st_mtime_ns)
        except (OSError, ValueError):
            complete = False
            continue
        log = report/"playtest.log"
        status = read(report/"status",100).strip().lower()
        if status in {"failed","finished","stopped","error","launch_failed"}:
            continue
        if states == {"T"}:
            status = "held"
        action_paths = [report/"actions.jsonl",*report.glob("*.actions.jsonl")]
        recent = [item for item in action_paths if item.is_file() and sampled-item.stat().st_mtime<=PLAY_IDLE+30]
        play = last_gameplay(tail(log, 24000).splitlines(), (row for item in recent for row in lines(item)))
        began = first_stamp(read(log,350)) or int(report.stat().st_mtime)
        state, reason = classify(status,play,sampled)
        results[report.name] = (began,state,reason)
    return results, complete

def windows_clients(sampled):
    script = (QA_HOME/"dads-beast/worker-report.ps1").read_text(encoding="utf-8").replace("-Tail 4 |","-Tail 48 |")
    result = subprocess.run(["/usr/bin/python3",str(QA_HOME/"dads-beast/windows-qa-ssh.py")],
                            input=script,text=True,capture_output=True,timeout=14,check=True)
    results = {}
    for row in json.loads(result.stdout)["runs"]:
        status = row["status"]
        if not row["bridge_listening"] or status in {"failed","finished","stopped","error","launch_failed"}:
            continue
        play = last_gameplay(row.get("latest",[]))
        began = first_stamp(row.get("controller") or "") or play or sampled
        state, reason = classify(status,play,sampled)
        results[row["run"]] = (began,state,reason)
    return results, True

def save(db, platform, sampled, runs, complete):
    previous = db.execute("""SELECT a.* FROM activity a WHERE platform=? AND seen=(
       SELECT max(b.seen) FROM activity b WHERE b.platform=a.platform AND b.run_id=a.run_id)
       AND state!='ended'""",(platform,)).fetchall()
    rows = [(platform,run,sampled,began,state,reason) for run,(began,state,reason) in runs.items()]
    if complete:
        rows.extend((platform,row["run_id"],sampled,row["started"],"ended","Client is no longer reported running")
                    for row in previous if row["run_id"] not in runs)
        db.execute("INSERT OR REPLACE INTO metadata VALUES (?,?)",("telemetry:"+platform,str(sampled)))
    db.executemany("INSERT OR REPLACE INTO activity VALUES (?,?,?,?,?,?)",rows)
    for run, (began,_,_) in runs.items():
        key = identity("run",run)
        if db.execute("SELECT 1 FROM records WHERE id=?",(key,)).fetchone():
            continue
        put(db,key,"run",datetime.fromtimestamp(sampled,timezone.utc).isoformat(timespec="seconds"),platform,run,
            "Run observed by the live QA sampler.",run_id=run,source=GITHUB+"/issues/158",
            meta={"started":datetime.fromtimestamp(began,timezone.utc).isoformat(timespec="seconds"),"telemetry_stub":True})

def main():
    initialize()
    for platform, read_clients in ((MAC,mac_clients),(WINDOWS,windows_clients)):
        sampled = int(time.time())
        try:
            runs, complete = read_clients(sampled)
            with connect() as db:
                save(db,platform,sampled,runs,complete)
            print(f"{platform}: {len(runs)} observed clients; complete={complete}",flush=True)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
            print(f"{platform}: observation unavailable ({type(error).__name__})",flush=True)

if __name__ == "__main__":
    main()
