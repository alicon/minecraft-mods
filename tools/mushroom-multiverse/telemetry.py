"""Sample owned QA clients without making in-game inputs."""
import base64
from collections import defaultdict
from contextlib import suppress
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import tempfile
import time
import urllib.request

from audit import QA_HOME, ROOT, connect, identity, initialize, put
from ingest import GITHUB, STAMP, add_image, clean, read, read_json, tail
from live_views import windows_on_demand
from quests import benchmark_quest, campaign_quest, describe, local_quest, store_quest, worker_quest
from timeline_data import SAMPLE_TTL, epoch

PLAY_IDLE = 120
CONTROLLER_SILENT = 300
PROGRESS_REVIEW = 300
STATIONARY_TTL = 15
STATIONARY_ACTIVITY = {
    "daylight": "Waiting for daylight",
    "shelter": "Sheltering until it is safe to leave",
    "companion": "Waiting for Mushroom to catch up",
    "healing": "Recovering health under cover",
    "cooking": "Cooking food",
    "charcoal": "Making charcoal",
    "smelting": "Smelting iron",
}
MAC, WINDOWS, LINUX = "Mac · Java", "Windows · Java", "Linux · Java"
MAC_BEDROCK, SWITCH_BEDROCK = "Mac · Bedrock", "Switch · Bedrock"
BEDROCK_SERVER = "Bedrock server"
SWITCH_ESP32_URL = "http://192.168.0.106/api/status"
SWITCH_OBSERVATION_TTL = 30
SWITCH_OBSERVATIONS = {
    "play": ("active", "Native Switch inventory action verified"),
    "in_game": ("in_game", "Minecraft gameplay HUD verified on the Switch"),
    "joining": ("starting", "Minecraft is connecting or loading resources"),
    "controller": ("blocked", "Switch is requesting controller assignment"),
    "disconnected": ("blocked", "Minecraft reported a host disconnect"),
    "dead": ("blocked", "Player died in the disposable Survival world · awaiting respawn"),
    "menu": ("held", "Switch is at a Minecraft menu"),
    "home": ("held", "Switch HOME shown over HDMI · Minecraft is suspended"),
    "no_signal": ("blocked", "Switch HDMI is black · bounded wake recovery"),
}
POSITION = re.compile(r"^At (-?\d+), (-?\d+), (-?\d+)\.")
PLAY_ACTIONS = {"craft", "mine", "break_block", "place", "place_block", "attack", "interact",
                "use_item", "eat", "sleep", "feed", "use", "attack_entity"}

def lines(path):
    for line in tail(path, 180_000).splitlines():
        if line.startswith("{"):
            with suppress(ValueError):
                row = json.loads(line)
                if isinstance(row, dict):
                    yield row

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
    position = None
    trace_position = None
    for row in actions:
        result = row.get("observation") or {}
        if isinstance(row.get("pos"), list) and len(row["pos"]) == 3:
            axes = row["pos"]
            if all(isinstance(axis, (int, float)) and math.isfinite(axis) for axis in axes):
                current = tuple(math.floor(axis) for axis in axes)
                if trace_position is not None and current != trace_position:
                    seen = max(seen, epoch(row.get("at")))
                trace_position = current
        if not isinstance(result,dict) or not row.get("ok"):
            continue
        action = row.get("action")
        if action == "observe" and result.get("inWorld") and isinstance(result.get("position"), dict):
            axes = [result["position"].get(key) for key in ("x", "y", "z")]
            if all(isinstance(axis, (int, float)) and math.isfinite(axis) for axis in axes):
                current = (result.get("dimension"), *(math.floor(axis) for axis in axes))
                if position is not None and current != position:
                    seen = max(seen, epoch(row.get("at")))
                position = current
        flags = [result.get(key) for key in ("success","placed","broken","crafted","consumed","slept","hit")
                 if key in result]
        if (action in PLAY_ACTIONS and any(flag is True for flag in flags)) or (
                action == "go_to" and result.get("arrived") is True and (result.get("ticks") or 0) > 0):
            seen = max(seen,epoch(row.get("at")))
    return seen

def stationary_activity(actions, sampled):
    current = None
    last_observation = None
    clocks = {}
    for row in actions:
        at = epoch(row.get("at"))
        if not row.get("ok") or not -5 <= sampled - at <= STATIONARY_TTL:
            continue
        if row.get("action") == "observe":
            observation = row.get("observation")
            if isinstance(observation, dict):
                last_observation = (at, observation)
        elif row.get("action") == "stationary_activity":
            kind = row.get("activity")
            if kind not in STATIONARY_ACTIVITY:
                continue
            if kind in {"daylight", "shelter"}:
                clock = row.get("gameTime")
                previous = clocks.get(kind)
                if not isinstance(clock, (int, float)):
                    continue
                clocks[kind] = clock
                if previous is None or clock <= previous:
                    current = None
                    continue
            current = at, STATIONARY_ACTIVITY[kind]
    if last_observation:
        at, observation = last_observation
        if observation.get("inWorld") and observation.get("screen") == "InBedChatScreen" and (
            current is None or at >= current[0]
        ):
            current = at, "Sleeping in a bed"
    return current

def classify(status, play, sampled, trace_age=None, stationary=None, began=0):
    if status == "held":
        return "held", "Client running · QA hold"
    if status in {"starting","resuming"}:
        return "starting", "Client online · waiting for gameplay"
    if stationary and stationary[0] >= play:
        return "stationary", stationary[1]
    if play and 0 <= sampled - play <= PLAY_IDLE:
        return "active", "Gameplay observed in the last two minutes"
    if not play and began and 0 <= sampled - began < PLAY_IDLE:
        return "starting", "Client online · beginning first actions"
    if isinstance(trace_age,(int,float)) and trace_age >= CONTROLLER_SILENT:
        return "attention", "Controller trace silent for five minutes or more · check the worker"
    return "no_progress", "Client running · no movement or successful gameplay action observed in two minutes"

def first_stamp(log):
    if match := STAMP.match(log):
        return epoch(match[1])
    return 0

GAMEDIR_JAVA = re.compile(
    r"^\s*([A-Z])[^ ]*\s+/.+?/bin/java(?=\s).*?\bKnotClient\b.*?\s--gameDir\s+(.+?)(?=\s+--[a-zA-Z]|\s*$)"
)

def infer_workspace_phase(workspace, recent_log=""):
    blob = workspace.name.lower() + "\n" + recent_log[:6000].lower()
    for candidate in ("reopen-verified.json", "disk-companion.json"):
        data = read_json(workspace / candidate)
        if isinstance(data, dict):
            dim = str(data.get("dimension") or "")
            if "the_end" in dim:
                return "end-surface"
            if "the_nether" in dim:
                return "nether"
    if any(token in blob for token in ("the_nether", "bastion", "fortress", "nether-resume", "wither")):
        return "nether"
    if "portal" in blob:
        return "portal-site"
    return "iron"

def assisted_java_client(processes, sampled):
    results = {}
    matched_profiles = set()
    session = read_json(QA_HOME/"assisted-java-session.json")
    if isinstance(session, dict):
        profile, run = session.get("profile"), session.get("run")
        if isinstance(profile, str) and profile and isinstance(run, str) and run:
            command = re.compile(r"^\s*([A-Z])[^ ]*\s+/.+?/bin/java(?=\s).*?\s--gameDir\s+"
                                 + re.escape(profile) + r"(?=\s|$)")
            process = next((match for line in processes if (match := command.search(line))), None)
            observed = epoch(session.get("observed_at"))
            if process and 0 < observed <= sampled:
                matched_profiles.add(profile)
                quest = describe({"stage": "expedition"}, saved=[
                    {"stage": "expedition", "phase": session.get("verified_phase")},
                ])
                quest.update(mode="assisted", objective=clean(session.get("objective") or quest["objective"], 180))
                if process[1] == "T":
                    reason = clean(session.get("paused_observation") or "Assisted client paused", 130)
                    results[run] = (observed, "held", reason, quest)
                else:
                    reason = clean(session.get("observation") or "Assisted session open", 130)
                    results[run] = (observed, "assisted", reason, quest)

    for line in processes:
        if "-Dmushroom.expedition.survivalTest=true" in line:
            continue
        match = GAMEDIR_JAVA.search(line)
        if not match:
            continue
        proc_state, profile_raw = match.group(1), match.group(2).strip()
        if profile_raw in matched_profiles:
            continue
        profile = Path(profile_raw)
        if not profile.is_absolute() or not (profile / "saves").is_dir():
            continue
        workspace = profile.parent
        run = workspace.name if workspace.name not in {"", "tmp"} else profile.name
        trace_times = []
        for trace in workspace.glob("*.jsonl"):
            with suppress(OSError):
                trace_times.append((trace, int(trace.stat().st_mtime)))
        actions = sorted((row for trace, mtime in trace_times
                          if 0 <= sampled - mtime <= PLAY_IDLE + 60 for row in lines(trace)),
                         key=lambda row: str(row.get("at", "")))
        game_log = workspace / "game.log"
        native_log = profile / "logs/latest.log"
        recent_log = tail(game_log, 16000) + "\n" + tail(native_log, 16000)
        play = last_gameplay(recent_log.splitlines(), actions)
        mtimes = [mtime for _, mtime in trace_times]
        for log in (game_log, native_log):
            with suppress(OSError):
                mtimes.append(int(log.stat().st_mtime))
        began = first_stamp(read(game_log, 350)) or min(mtimes, default=0)
        phase = infer_workspace_phase(workspace, recent_log)
        quest = describe({"stage": "expedition"}, saved=[{"stage": "expedition", "phase": phase}])
        quest.update(mode="assisted")
        status = "held" if proc_state == "T" else "ready"
        trace_age = sampled - max(mtime for _, mtime in trace_times) if trace_times else None
        state, reason = classify(status, play, sampled, trace_age, stationary_activity(actions, sampled), began)
        results[run] = (began or sampled, state, reason, quest)
    return results

CAPTURE_EVENT = re.compile(r"\b(adopted|reunited|portal lit|entered the (?:Nether|End)|checkpoint saved|dragon defeated)\b", re.I)


def requested_mac_capture(report, sampled, began, state, log):
    if state != "active" or sampled - began < 60:
        return None
    directory = report / "progress-screenshots"
    last = max(directory.glob("*.png"), key=lambda path: path.stat().st_mtime, default=None)
    age = sampled - int(last.stat().st_mtime) if last else sampled - began
    # A later milestone can interrupt the timer once the previous frame is at least a minute old.
    event = next((m for line in reversed(log.splitlines()) if (m := STAMP.fullmatch(line))
                  and m[2].strip() in {"Result", "Milestone", "Verification"} and CAPTURE_EVENT.search(m[3])), None)
    moment = event and 0 <= sampled - epoch(event[1]) <= min(60, age)
    if (moment and age >= 60) or (age >= 240) or last is None:
        pending = report / "campaign-progress-view"
        if not pending.exists():
            label = f"90-timeline-{'milestone' if moment else 'gameplay'}-{sampled}"
            with tempfile.NamedTemporaryFile(mode="w", dir=report, delete=False) as out:
                out.write(label + "\n")
            try:
                with suppress(FileExistsError):
                    os.link(out.name, pending)
            finally:
                Path(out.name).unlink()
    return last


def store_windows_frame(db, run, frame):
    if not isinstance(frame, dict) or not re.fullmatch(r"expedition-survival\.[a-zA-Z0-9.-]+", run):
        return
    encoded = frame.get("jpeg")
    at = epoch(frame.get("at"))
    if not isinstance(encoded, str) or len(encoded) > 350_000 or not at:
        return
    try:
        jpeg = base64.b64decode(encoded, validate=True)
    except ValueError:
        return
    if not jpeg.startswith(b"\xff\xd8\xff") or not jpeg.endswith(b"\xff\xd9"):
        return
    asset = hashlib.sha256(jpeg).hexdigest()[:32] + ".jpg"
    key = identity("image", run, asset)
    if db.execute("SELECT 1 FROM records WHERE id=?", (key,)).fetchone():
        return
    target = ROOT / "assets" / asset
    if not target.exists():
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as out:
            out.write(jpeg)
        os.replace(out.name, target)
    title = "Milestone capture" if frame.get("milestone") is True else "Gameplay capture"
    put(db, key, "screenshot",
        datetime.fromtimestamp(at, timezone.utc).isoformat(timespec="seconds"),
        WINDOWS, title, "Rendered by this Windows Java client.", run, GITHUB + "/issues/158", asset)


def latest_mac_report(root):
    candidates = []
    shared = QA_HOME / "mac-java-reports"
    with suppress(OSError):
        candidates.extend(report for report in shared.glob("expedition-survival.*")
                          if read(report / "source-root", 4096).strip() == str(root))
    with suppress(OSError):
        candidates.extend((root / "build/playtest-reports").glob("expedition-survival.*"))
    reports = []
    for report in candidates:
        for marker in (report / "start", report / "status"):
            with suppress(OSError):
                reports.append((marker.stat().st_mtime_ns, report))
                break
    return max(reports, key=lambda entry: entry[0], default=(0, None))[1]


def mac_benchmark_reports(roots, sampled):
    """Match benchmark clients to the report roots written by the worker."""
    reports, quests, unresolved = {}, {}, set()
    bench = (QA_HOME / "bench").resolve()
    for root in roots:
        benchmark = root.name.startswith("mushroom-bench-") or (
            root.name in {"standard", "assisted"} and root.parent.name.startswith("mushroom-bench-")
        )
        if not benchmark or (root / ".mushroom-private-benchmark").is_file():
            continue
        launch = read_json(root / "benchmark-view.json")
        if not isinstance(launch, dict) or not isinstance(launch.get("report_root"), str):
            unresolved.add(root.resolve())
            continue
        report_root = Path(launch["report_root"]).resolve()
        if (not report_root.is_relative_to(bench) or report_root.is_relative_to(bench / "held-out")
                or (report_root / ".mushroom-private-benchmark").is_file()):
            continue
        stage = launch.get("stage")
        if isinstance(stage, str) and re.fullmatch(r"[a-z0-9-]{1,40}", stage):
            quests[root] = benchmark_quest(launch.get("segment"), stage)
        report = next(report_root.glob("expedition-survival.*"), None)
        if report is not None:
            reports[root.resolve()] = report
    if unresolved:
        # Older active launchers already record their exact source root in the native report.
        for report in (bench / "runs").glob("*/*/*/*/expedition-survival.*"):
            with suppress(OSError):
                marker = report / "source-root"
                observed = marker.stat()
                if not -1 <= sampled - observed.st_mtime <= 8 * 3600:
                    continue
                value = read(marker, 4096).strip()
                if value and (root := Path(value).resolve()) in unresolved:
                    status = read(report / "status", 100).strip().lower()
                    if status in {"failed", "finished", "stopped", "error", "launch_failed"}:
                        continue
                    previous = reports.get(root)
                    if previous is None or observed.st_mtime_ns > (previous / "source-root").stat().st_mtime_ns:
                        reports[root] = report
    return reports, quests


def mac_java_commands():
    processes = subprocess.run(["/usr/bin/pgrep", "-x", "java"], text=True, capture_output=True, timeout=5)
    if processes.returncode == 1:
        return []
    processes.check_returncode()
    pids = ",".join(processes.stdout.split())
    details = subprocess.run(["/bin/ps", "-ww", "-p", pids, "-o", "state=,command="],
                             text=True, capture_output=True, timeout=5)
    if details.returncode == 1 and not details.stdout.strip() and not details.stderr.strip():
        return []  # All selected processes exited before ps read them.
    details.check_returncode()
    return details.stdout.splitlines()


def private_mac_benchmark(root, report):
    marker = ".mushroom-private-benchmark"
    if (root / marker).is_file():
        return True
    if report is None:
        return False
    path = report.resolve()
    if (path.parent / marker).is_file():
        return True
    bench = (QA_HOME / "bench").resolve()
    if path.is_relative_to(bench / "held-out"):
        return True
    resource = bench / "resource-starts"
    return path.is_relative_to(resource) and "held-out" in path.relative_to(resource).parts


def mac_clients(sampled):
    commands = mac_java_commands()
    roots = defaultdict(set)
    for line in commands:
        if not re.match(r"^\s*[A-Z][^ ]*\s+/.+?/bin/java\s",line) or "-Dmushroom.expedition.survivalTest=true" not in line:
            continue
        if match := re.search(r"-Dfabric.dli.config=(.+?)/\.gradle/loom-cache/",line):
            root = Path(match[1])
            if root.is_absolute():
                roots[root].add(line.split()[0][0])
    results = assisted_java_client(commands, sampled)
    private = 0
    benchmark_reports, benchmark_quests = mac_benchmark_reports(roots, sampled)
    for root, states in roots.items():
        report = benchmark_reports.get(root.resolve()) or latest_mac_report(root)
        if private_mac_benchmark(root, report):
            private += 1
            continue
        if report is None:
            state = "held" if states == {"T"} else "starting"
            reason = "Java client detected · awaiting its Survival report"
            if root in benchmark_quests:
                results[root.name] = (sampled, state, reason, benchmark_quests[root])
            else:
                results[root.name] = (sampled, state, reason)
            continue
        log = report/"playtest.log"
        status = read(report/"status",100).strip().lower() or "starting"
        if status in {"failed","finished","stopped","error","launch_failed"}:
            continue
        if states == {"T"}:
            status = "held"
        action_paths = [report/"actions.jsonl",*report.glob("*.actions.jsonl")]
        traces = [(item, sampled-item.stat().st_mtime) for item in action_paths if item.is_file()]
        recent = [item for item, age in traces if age <= PLAY_IDLE+30]
        actions = sorted((row for item in recent for row in lines(item)), key=lambda row: str(row.get("at", "")))
        recent_log = tail(log, 24000)
        first_line = read(log,350)
        play = last_gameplay(recent_log.splitlines(), actions)
        began = first_stamp(first_line) or int(report.stat().st_mtime)
        state, reason = classify(status,play,sampled,min((age for _, age in traces), default=None),
                                 stationary_activity(actions,sampled), began=began)
        quest = local_quest(report, first_line + "\n" + recent_log, status)
        capture = None
        if status == "ready":
            with suppress(OSError):
                capture = requested_mac_capture(report, sampled, began, state, recent_log)
        results[report.name] = (began, state, reason, quest, capture)
    for index in range(1, private + 1):
        results[f"private-benchmark-{index}"] = (sampled, "active", "Private benchmark capacity")
    return results, True

def linux_clients(sampled):
    snapshot = read_json(QA_HOME / "dads-beast/pool-state.json")
    if not isinstance(snapshot, dict) or not 0 <= sampled - epoch(snapshot.get("at_utc")) <= SAMPLE_TTL:
        return {}, False
    host = snapshot.get("linux") or {}
    if host.get("status") != "online" or not isinstance(host.get("native_jobs"), list):
        return {}, False
    pending = {row["job"]: row.get("native") for row in host["native_jobs"] if isinstance(row, dict)
               and isinstance(row.get("job"), str) and re.fullmatch(r"linux-[0-9a-f]{24}", row["job"])}
    results = {}
    if pending:
        public = (QA_HOME / "bench/runs").resolve()
        for receipt in public.glob("*/*/*/*/linux-job.json"):
            with suppress(OSError):
                started = receipt.stat().st_mtime
                if not -1 <= sampled - started <= 8 * 3600:
                    continue
                if receipt.is_symlink() or not receipt.resolve().is_relative_to(public):
                    continue
                data = read_json(receipt)
                if not isinstance(data, dict) or data.get("job") not in pending:
                    continue
                watch = data["job"]
                native = pending.pop(watch)
                stage = (data.get("request") or {}).get("stage")
                quest = benchmark_quest(receipt.parents[2].name, stage) if isinstance(stage, str) else {}
                if native == "held":
                    state, reason = "held", "Linux Java client on hold"
                elif native in {"ready", "victory"}:
                    state, reason = "in_game", "Linux Java benchmark ready on its fixture"
                else:
                    state, reason = "starting", "Starting the Linux Java benchmark client"
                observed = (int(started), state, reason)
                results[watch] = (*observed, quest) if quest else observed
                if not pending:
                    break
    for index, native in enumerate(pending.values(), start=1):
        state = "in_game" if native in {"ready", "victory"} else "starting"
        results[f"anonymous-linux-benchmark-{index}"] = (sampled, state, "Linux Java benchmark capacity")
    return results, True


def windows_clients(sampled):
    pool = read_json(QA_HOME / "dads-beast/pool-state.json")
    if windows_on_demand(QA_HOME, pool if isinstance(pool, dict) else {}):
        return {}, True
    reporter = (QA_HOME/"dads-beast/worker-report.ps1").read_text(encoding="utf-8")
    quests = Path(__file__).with_name("windows_quests.ps1").read_text(encoding="utf-8")
    command = ["/usr/bin/python3", str(QA_HOME/"dads-beast/windows-qa-ssh.py")]
    script = '$liveTelemetryOnly = $true\n$worker = & {\n' + reporter + '\n} | ConvertFrom-Json\n' + quests
    detailed = True
    try:
        result = subprocess.run(command, input='$includeTimeline = $true\n' + script,
                                text=True, capture_output=True, timeout=14, check=True)
    except subprocess.TimeoutExpired:
        detailed = False
        result = subprocess.run(command, input='$includeTimeline = $false\n' + script,
                                text=True, capture_output=True, timeout=8, check=True)
    sampled = max(sampled, int(time.time()))
    results = {}
    for row in json.loads(result.stdout)["runs"]:
        status = row["status"]
        live_starting = status in {"starting", "resuming"} and row.get("worker_running", False)
        if (not row["bridge_listening"] and not live_starting) or status in {"failed","finished","stopped","error","launch_failed"}:
            continue
        actions = row.get("timeline_actions") or []
        play = last_gameplay(row.get("latest",[]), actions)
        age = row.get("report_age_seconds")
        age = min(720,max(0,int(age))) if isinstance(age,(int,float)) else 0
        began = first_stamp(row.get("controller") or "") or play or (sampled - age)
        state, reason = classify(status,play,sampled,row.get("action_age_seconds"),stationary_activity(actions,sampled), began=began)
        if not detailed and status == "ready" and state != "active":
            state, reason = "in_game", "Game bridge verified · detailed gameplay observation delayed"
        results[row["run"]] = (began,state,reason,worker_quest(row),row.get("timeline_capture"))
    return results, True

def mac_bedrock_processes():
    output = subprocess.run(["/bin/ps", "-ww", "-axo", "pid=,state=,comm="],
                            capture_output=True, text=True, timeout=5, check=True).stdout
    for line in output.splitlines():
        fields = line.split(None, 2)
        if len(fields) == 3 and fields[2].casefold().endswith("minecraft.windows.exe"):
            yield int(fields[0]), fields[1]


def mac_bedrock_clients(sampled):
    results = {}
    lane = QA_HOME / "mac-bedrock"
    managed = read_json(lane / "status.json")
    if not isinstance(managed, dict):
        managed = {}
    updated = epoch(managed.get("observed_at"))
    current = managed.get("status") if 0 <= sampled - updated <= PLAY_IDLE else None
    run_id = managed.get("run")
    valid_run = isinstance(run_id, str) and run_id.startswith("mac-bedrock-")
    active_run = current == "playing" and valid_run and isinstance(managed.get("world"), str)
    clients = list(mac_bedrock_processes())
    transition = (valid_run and current in {"playing", "starting"} and len(clients) == 1
                  and lane_locked(lane / "runner.lock"))
    config = read_json(lane / "config.json") if transition and current == "starting" else None
    configured_worlds = config.get("worlds") if isinstance(config, dict) else None
    for pid, proc_state in clients:
        files = subprocess.run(["/usr/sbin/lsof", "-nP", "-p", str(pid), "-Fn"],
                               capture_output=True, text=True, timeout=5, check=True).stdout
        worlds = set()
        for line in files.splitlines():
            if not line.startswith("n") or "/minecraftWorlds/" not in line:
                continue
            path = Path(line[1:])
            if path.parent.name == "db":
                worlds.add(path.parent.parent)
        run = f"mac-bedrock-client-{pid}"
        quest = {"kind": "side", "objective": "Bedrock client coverage"}
        suspended = proc_state.startswith("T")
        known_client = active_run and managed.get("pid") == pid
        if known_client and not suspended and worlds == {Path(managed["world"])}:
            quest["objective"] = clean(managed.get("scenario"), 180)
            results[run_id] = (int(updated), "in_game", clean(managed.get("reason"), 180), quest)
            continue
        if transition and not suspended:
            reason = None
            if known_client and not worlds:
                reason = "Saving or reopening the disposable world."
            elif current == "starting" and (not worlds or (
                len(worlds) == 1 and isinstance(configured_worlds, str)
                and next(iter(worlds)).parent == Path(configured_worlds)
            )):
                reason = clean(managed.get("reason"), 180)
            if reason:
                quest["objective"] = clean(managed.get("scenario"), 180)
                results[run_id] = (int(updated), "starting", reason, quest)
                continue
        label = ""
        if len(worlds) == 1:
            world = next(iter(worlds))
            label = clean(read(world / "levelname.txt", 80).strip(), 80)
            if label:
                quest["objective"] = "Bedrock playtest · " + label
        if suspended:
            sample = "held", "Bedrock client suspended · QA hold"
        elif worlds:
            sample = "in_game", f"Local Bedrock world open{f' · {label}' if label else ''}"
        elif current in ("blocked", "starting") and managed.get("reason"):
            sample = current, clean(managed["reason"], 220)
        else:
            sample = "held", "Bedrock client open · waiting for local gameplay evidence"
        results[run] = (sampled, *sample, quest)
    return results, True

def switch_rig_locked():
    return lane_locked(QA_HOME / "switch-input.lock")


def lane_locked(lock_path):
    if not lock_path.is_file():
        return False
    with suppress(OSError):
        with lock_path.open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return True
            else:
                fcntl.flock(lock, fcntl.LOCK_UN)
    return False

def switch_session():
    # The lock and the native observation must belong to the same live process.
    with suppress(OSError, subprocess.SubprocessError):
        holders = subprocess.run(["/usr/sbin/lsof","-t",str(QA_HOME/"switch-input.lock")],
                                 capture_output=True,text=True,timeout=2,check=True).stdout.split()
        if len(holders) != 1 or not holders[0].isdecimal():
            return None
        report = read_json(QA_HOME/"switch-session.json")
        if (isinstance(report,dict) and report.get("pid") == int(holders[0])
                and report.get("platform") == "Nintendo Switch"
                and isinstance(report.get("run"),str) and report["run"]):
            return report
    return None

def switch_clients(sampled):
    rig_busy = switch_rig_locked()
    esp = None
    with suppress(OSError, ValueError):
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(SWITCH_ESP32_URL, timeout=2.5) as resp:
            esp = json.load(resp)
    online = bool(esp and esp.get("wifi_connected"))
    if not online and not rig_busy:
        return {}, False
    session = switch_session() if rig_busy else None
    if session:
        scenario = clean(session.get("scenario"),180)
        quest = campaign_quest(session.get("campaign_progress"), scenario) or {
            "kind":"side" if scenario else "unknown", "objective":scenario,
        }
        result = ("rig_in_use", "Rig in use · waiting for a fresh console observation")
        observed_at = session.get("observed_at")
        observation = session.get("observation")
        # The driver writes fractional frame times and can publish while the
        # sampler waits on the ESP32. Compare against the time of this read.
        if (isinstance(observed_at,(int,float))
                and 0 <= time.time() - observed_at <= SWITCH_OBSERVATION_TTL
                and isinstance(observation,str)):
            result = SWITCH_OBSERVATIONS.get(observation,result)
            if observation == "controller" and session["run"].startswith("supervised-"):
                result = "starting", "Assigning the Switch controller"
        return {session["run"]: (sampled, *result, quest)}, True
    if rig_busy or bool(esp and esp.get("controller_client_connected")):
        return {"switch-controller": (sampled, "rig_in_use", "Controller session detected · gameplay unverified",
                {"kind":"unknown", "objective":"The test objective hasn’t been reported."})}, True
    return {}, True

def bedrock_server_log_activity(log):
    if not log.is_file() or time.time() - log.stat().st_mtime > PLAY_IDLE:
        return None, True
    owner = subprocess.run(["/usr/sbin/lsof", "-nP", "-Fa", str(log)],
                           text=True, capture_output=True, timeout=3)
    if owner.returncode not in (0, 1):
        return None, False
    if not {"aw", "au"}.intersection(owner.stdout.splitlines()):
        return None, True
    # The runner reopens its disposable server several times before gameplay.
    _, stopped, recent = tail(log, 24000).rpartition("Quit correctly")
    if "MUSHROOM_PLAY_PASS " in recent or "MUSHROOM_TEST_FAIL " in recent:
        return None, True
    playing = "MUSHROOM_PLAY_ACTION " in recent or "MUSHROOM_PLAY_RESULT " in recent
    if stopped and not playing and "Server started." not in recent:
        return None, True
    if playing:
        return ("active", "Simulated players observed in Bedrock Dedicated Server"), True
    return ("starting", "Starting disposable Bedrock server test"), True


def bedrock_server_clients(sampled):
    lane = QA_HOME / "background-bedrock"
    status = read_json(lane / "status.json")
    if isinstance(status, dict):
        run = status.get("run")
        began = epoch(status.get("observed_at"))
        if (status.get("status") == "running" and isinstance(run, str)
                and re.fullmatch(r"bedrock-server-\d{8}T\d{12}Z", run)
                and 0 <= sampled - began <= PLAY_IDLE):
            activity, complete = bedrock_server_log_activity(lane / "evidence" / run / "server.log")
            if activity:
                quest = {"kind": "side", "objective": clean(status.get("scenario"), 180)}
                return {run: (began, *activity, quest)}, complete
            if not complete:
                return {}, False

    trials = {
        "baseline": "Baseline guest interaction",
        "candidate": "Candidate guest interaction",
        "guest-guard": "Second guest interaction seed",
        "owner-guard": "Survival companion follow",
        "snow-door-guard": "Doghouse and fetch",
        "duration-guard": "Survival feeding and inventory",
    }
    for record in (lane / "canaries").glob("*/result.json"):
        comparison = read_json(record)
        if not isinstance(comparison, dict) or comparison.get("state") not in ("preparing", "testing"):
            continue
        for trial, objective in trials.items():
            log = record.with_name(trial + ".log")
            activity, complete = bedrock_server_log_activity(log)
            if activity:
                info = log.stat()
                began = int(getattr(info, "st_birthtime", info.st_mtime))
                quest = {"kind": "side", "objective": objective}
                run = f"bedrock-canary-{record.parent.name}-{trial}"
                return {run: (began, *activity, quest)}, complete
            if not complete:
                return {}, False
    return {}, isinstance(status, dict)


def persistent_no_progress(db, platform, run, sampled):
    previous = sampled
    for row in db.execute("""
        SELECT seen,state FROM activity WHERE platform=? AND run_id=? AND seen BETWEEN ? AND ?
        ORDER BY seen DESC
    """, (platform, run, sampled - PROGRESS_REVIEW - SAMPLE_TTL, sampled - 1)):
        if previous - row["seen"] > SAMPLE_TTL or row["state"] not in {"no_progress", "attention"}:
            break
        if sampled - row["seen"] >= PROGRESS_REVIEW:
            return True
        previous = row["seen"]
    return False

def save(db, platform, sampled, runs, complete):
    previous = db.execute("""SELECT a.* FROM activity a WHERE platform=? AND seen=(
       SELECT max(b.seen) FROM activity b WHERE b.platform=a.platform AND b.run_id=a.run_id)
       AND state!='ended'""",(platform,)).fetchall()
    rows = []
    for run, sample in runs.items():
        began, state, reason = sample[:3]
        if len(sample) > 3:
            store_quest(db, platform, run, sampled, sample[3])
        if len(sample) > 4 and sample[4]:
            if platform == MAC:
                add_image(db, sample[4], MAC, run, GITHUB + "/issues/158")
            if platform == WINDOWS:
                store_windows_frame(db, run, sample[4])
        if state == "no_progress" and persistent_no_progress(db, platform, run, sampled):
            state, reason = "attention", "Successive samples show no gameplay progress for five minutes · check the current objective"
        rows.append((platform,run,sampled,began,state,reason))
    if complete:
        rows.extend((platform,row["run_id"],sampled,row["started"],"ended","Client is no longer reported running")
                    for row in previous if row["run_id"] not in runs)
        db.execute("INSERT OR REPLACE INTO metadata VALUES (?,?)",("telemetry:"+platform,str(sampled)))
    db.executemany("INSERT OR REPLACE INTO activity VALUES (?,?,?,?,?,?)",rows)
    issue_path = "/issues/148" if ("Bedrock" in platform or "Switch" in platform) else "/issues/158"
    for run, sample in runs.items():
        began = sample[0]
        key = identity("run",run)
        if db.execute("SELECT 1 FROM records WHERE id=?",(key,)).fetchone():
            continue
        put(db,key,"run",datetime.fromtimestamp(sampled,timezone.utc).isoformat(timespec="seconds"),platform,run,
            "Run observed by the live QA sampler.",run_id=run,source=GITHUB+issue_path,
            meta={"started":datetime.fromtimestamp(began,timezone.utc).isoformat(timespec="seconds"),"telemetry_stub":True})

HOST_SUBSYSTEM_PATTERNS = (
    ("meta-supervisor", ("meta-supervisor/application.py", "meta-supervisor/supervisor.py")),
    ("tight-loop", ("tight-loop/app/tight_loop.py", "tools/mushroom-tight-loop/tight_loop.py")),
    ("chief-of-staff", ("chief-of-staff/keeper.py", "chief-of-staff/session.py", "chief-of-staff/trial_wake.py")),
    ("watch-all", ("watch_all.py",)),
    ("watch-agent", ("mushroom-watcher/watch.py", "/watch.py --report")),
    ("noelle-lane", ("noelle_lane.py", "standing.py --plan")),
    ("qa-pool", ("pool_supervisor.py",)),
    ("mac-bedrock", ("mac-bedrock/runner.py", "mac-bedrock/ocr.py", "Minecraft.Windows.exe")),
    ("background-bedrock", ("background-bedrock/runner.py", "background-bedrock/gameplay.py")),
    ("switch-supervisor", ("switch-supervisor/source/lane_supervisor.py", "bedrockproxy")),
    ("multiverse", ("multiverse/server.py", "multiverse/ingest.py", "multiverse/telemetry.py", "multiverse/tunnel_connector.py")),
    ("release-autopilot", ("java_autopilot.py", "bedrock_autopilot.py")),
    ("java-client", ("net.fabricmc.devlaunchinjector.Main", "fabric.client.gametest")),
    ("gradle", ("org.gradle.launcher.daemon",)),
    ("codex", ("CodexCLI.app/Contents/MacOS/codex", "/bin/codex ", " codex exec ")),
    ("agy", ("/.local/bin/agy", " agy --")),
)


def _atomic_write_json(path, payload):
    temp_name = None
    try:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                         prefix=f".{path.name}.", suffix=".tmp", delete=False) as handle:
            temp_name = handle.name
            json.dump(payload, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
        os.replace(temp_name, path)
        temp_name = None
        return True
    except OSError:
        if temp_name:
            with suppress(OSError):
                os.unlink(temp_name)
        return False


def _sample_mac_memory():
    memory = {}
    with suppress(OSError, ValueError, subprocess.SubprocessError):
        raw_total = subprocess.run(["/usr/sbin/sysctl", "-n", "hw.memsize"],
                                   capture_output=True, text=True, timeout=3, check=True).stdout.strip()
        total_bytes = int(raw_total)
        memory["total_gib"] = round(total_bytes / (1024 ** 3), 2)
    with suppress(OSError, ValueError, subprocess.SubprocessError):
        vm_out = subprocess.run(["/usr/bin/vm_stat"], capture_output=True, text=True, timeout=3, check=True).stdout
        page_match = re.search(r"page size of (\d+) bytes", vm_out)
        page_size = int(page_match.group(1)) if page_match else 16384
        pages = {}
        for line in vm_out.splitlines():
            if ":" not in line:
                continue
            key, _, val = line.partition(":")
            digits = val.strip().rstrip(".")
            if digits.isdigit():
                pages[key.strip().lower()] = int(digits)
        free_pages = (pages.get("pages free", 0) + pages.get("pages inactive", 0)
                      + pages.get("pages speculative", 0) + pages.get("pages purgeable", 0))
        avail_gib = round((free_pages * page_size) / (1024 ** 3), 2)
        memory["available_gib"] = avail_gib
        if "total_gib" in memory:
            memory["used_gib"] = round(max(0.0, memory["total_gib"] - avail_gib), 2)
    with suppress(OSError, ValueError, subprocess.SubprocessError):
        swap_out = subprocess.run(["/usr/sbin/sysctl", "-n", "vm.swapusage"],
                                  capture_output=True, text=True, timeout=3, check=True).stdout
        used_match = re.search(r"used\s*=\s*([0-9.]+)([MGT])", swap_out)
        if used_match:
            val = float(used_match.group(1))
            unit = used_match.group(2)
            mult = {"M": 1.0, "G": 1024.0, "T": 1024.0 * 1024.0}[unit]
            memory["swap_used_mib"] = round(val * mult, 1)
    with suppress(OSError, ValueError, subprocess.SubprocessError):
        level = subprocess.run(["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"],
                               capture_output=True, text=True, timeout=3, check=True).stdout.strip()
        if level.isdigit():
            memory["pressure"] = int(level)
    return memory


def _sample_subsystems():
    buckets = {}
    try:
        out = subprocess.run(["/bin/ps", "-axo", "pid=,pcpu=,rss=,command="],
                             capture_output=True, text=True, timeout=5, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        return buckets
    for line in out.splitlines():
        parts = line.strip().split(None, 3)
        if len(parts) < 4:
            continue
        pid_s, cpu_s, rss_s, cmd = parts
        try:
            pid = int(pid_s)
            cpu = float(cpu_s)
            rss_mib = int(rss_s) / 1024.0
        except ValueError:
            continue
        for name, markers in HOST_SUBSYSTEM_PATTERNS:
            if any(marker in cmd for marker in markers):
                slot = buckets.setdefault(name, {"count": 0, "cpu_pct": 0.0, "rss_mib": 0.0, "pids": []})
                slot["count"] += 1
                slot["cpu_pct"] = round(slot["cpu_pct"] + cpu, 1)
                slot["rss_mib"] = round(slot["rss_mib"] + rss_mib, 1)
                if len(slot["pids"]) < 12:
                    slot["pids"].append(pid)
                break
    return buckets


def _sample_launch_agents():
    agents = {}
    try:
        out = subprocess.run(["/bin/launchctl", "list"],
                             capture_output=True, text=True, timeout=5, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        return agents
    for line in out.splitlines():
        parts = line.strip().split("\t")
        if len(parts) != 3:
            continue
        pid_s, exit_s, label = parts
        if not (label.startswith("com.alicon.mushroom-") or label.startswith("com.alicon.dads-beast-")):
            continue
        pid = int(pid_s) if pid_s.isdigit() else None
        last_exit = int(exit_s) if exit_s.lstrip("-").isdigit() else None
        agents[label] = {"pid": pid, "last_exit": last_exit, "running": pid is not None}
    return agents


def sample_host_health(qa_home=QA_HOME, *, now=None):
    """Collect a lightweight read-only host/process/LaunchAgent snapshot into telemetry/host-health.json."""
    ts = time.time() if now is None else float(now)
    disk = {}
    with suppress(OSError):
        stat = os.statvfs(qa_home)
        total = stat.f_blocks * stat.f_frsize
        free = stat.f_bavail * stat.f_frsize
        disk = {
            "total_gib": round(total / (1024 ** 3), 2),
            "free_gib": round(free / (1024 ** 3), 2),
            "used_pct": round((1.0 - (free / total)) * 100.0, 1) if total > 0 else None,
        }
    load_avg = None
    with suppress(OSError):
        load_avg = [round(v, 2) for v in os.getloadavg()]
    snapshot = {
        "observed_at": datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "observed_epoch": round(ts, 3),
        "mac": {
            "cpu_count": os.cpu_count(),
            "load_avg": load_avg,
            "memory": _sample_mac_memory(),
            "disk": disk,
        },
        "subsystems": _sample_subsystems(),
        "launch_agents": _sample_launch_agents(),
    }
    _atomic_write_json(Path(qa_home) / "telemetry" / "host-health.json", snapshot)
    return snapshot


def main():
    initialize()
    samplers = (
        (MAC, mac_clients),
        (LINUX, linux_clients),
        (WINDOWS, windows_clients),
        (MAC_BEDROCK, mac_bedrock_clients),
        (SWITCH_BEDROCK, switch_clients),
        (BEDROCK_SERVER, bedrock_server_clients),
    )
    for platform, read_clients in samplers:
        sampled = int(time.time())
        try:
            runs, complete = read_clients(sampled)
            with connect() as db:
                db.execute("BEGIN IMMEDIATE")
                save(db,platform,sampled,runs,complete)
            print(f"{platform}: {len(runs)} observed clients; complete={complete}",flush=True)
        except (OSError, ValueError, KeyError, sqlite3.OperationalError, subprocess.SubprocessError) as error:
            print(f"{platform}: observation unavailable ({type(error).__name__})",flush=True)
    with suppress(Exception):
        sample_host_health(QA_HOME)

if __name__ == "__main__":
    main()
