"""Retire an unattended disposable Mac Java client after its controller goes silent."""

from contextlib import suppress
from datetime import datetime, timezone
import filecmp
import gzip
import json
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import tempfile

WORLD = "Codex Expedition Survival"
IDLE_SECONDS = 10 * 60
SHUTDOWN_SECONDS = 45
PROFILE = re.compile(r"--gameDir (/(?:private/)?tmp/issue158-[\w.-]+/profile)(?=\s|$)")


def stamp(now):
    return datetime.fromtimestamp(now, timezone.utc).isoformat(timespec="seconds")


def read_json(path):
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def write_json(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as temp:
        json.dump(data, temp, indent=2)
    Path(temp.name).replace(path)


def process_table():
    output = subprocess.check_output(
        ["/bin/ps", "-ww", "-axo", "pid=,comm=,args="], text=True, timeout=5)
    return [line.strip().split(None, 1) for line in output.splitlines() if line.strip()]


def owned_clients(table):
    owned = {}
    for pid, command in table:
        if ("KnotClient" not in command or "/bin/java" not in command
                or "--quickPlaySingleplayer " + WORLD not in command
                or re.search(r"--(?:quickPlayMultiplayer|quickPlayRealms|server)(?:\s|$)", command)):
            continue
        match = PROFILE.search(command)
        if match:
            profile = Path(match[1])
            canonical = profile.resolve()
            if canonical == Path("/private/tmp") / profile.parent.name / "profile" and not profile.is_symlink():
                owned.setdefault(canonical.parent, []).append(int(pid))
    return owned


def recent_controller_work(workspace, now):
    for item in workspace.iterdir():
        if (item.name != "game.log" and item.suffix in {".jsonl", ".json", ".log"}
                and not item.is_symlink() and item.is_file() and now - item.stat().st_mtime < IDLE_SECONDS):
            return True
    return False


def controller_connected(pid, port):
    for status in ("LISTEN", "ESTABLISHED"):
        result = subprocess.run(
            ["/usr/sbin/lsof", "-nP", "-a", "-p", str(pid), "-iTCP", "-sTCP:" + status, "-Fn"],
            text=True, capture_output=True, timeout=4)
        sockets = [line[1:] for line in result.stdout.splitlines() if line.startswith("n")]
        if result.stderr or result.returncode not in (0, 1):
            return True
        if status == "LISTEN" and sockets != [f"127.0.0.1:{port}"]:
            return True
        if status == "ESTABLISHED" and any(line.startswith(f"127.0.0.1:{port}->") for line in sockets):
            return True
    return False


def stalled_runs(base, now):
    path = base / "multiverse/audit.sqlite3"
    with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=3) as db:
        return {run for (run,) in db.execute("""
            SELECT run_id FROM activity a
            WHERE a.platform='Mac · Java' AND a.seen BETWEEN ? AND ?
              AND a.state='attention' AND a.reason LIKE 'Controller trace silent%'
              AND a.seen=(SELECT max(b.seen) FROM activity b WHERE b.platform=a.platform AND b.run_id=a.run_id)
        """, (int(now) - 150, int(now)))}


def save_complete(log, offset):
    with log.open("rb") as stream:
        if log.stat().st_size < offset:
            return False
        stream.seek(offset)
        data = stream.read(262144)
    return b"ThreadedAnvilChunkStorage: All dimensions are saved" in data


def archive_world(workspace, archive):
    source = workspace / "profile/saves" / WORLD
    if source.resolve() != workspace / "profile/saves" / WORLD:
        raise ValueError("The save is outside the dedicated QA profile.")
    with gzip.open(source / "level.dat", "rb") as data:
        if data.read(1) != b"\x0a":
            raise ValueError("The saved world has no readable level data.")
        while data.read(65536):
            pass
    target = archive / "saved-world"
    if target.exists():
        if filecmp.cmp(source / "level.dat", target / "level.dat", shallow=False):
            return
        raise ValueError("A different archive already exists.")
    if any(item.is_symlink() for item in source.rglob("*")):
        raise ValueError("The QA save contains a symlink.")
    with tempfile.TemporaryDirectory(dir=archive) as pending:
        copied = Path(pending) / "world"
        shutil.copytree(source, copied, ignore=shutil.ignore_patterns("session.lock"))
        if not all(filecmp.cmp(item, copied / item.relative_to(source), shallow=False)
                   for item in source.rglob("*") if item.is_file() and item.name != "session.lock"):
            raise ValueError("The saved copy could not be verified.")
        copied.rename(target)


def evidence(base, run, now, phase, detail):
    entry = {"platform": "Mac · Java", "run": run,
             "disposition": {"id": "controller-watchdog", "at": stamp(now),
                             "title": phase, "outcome": detail,
                             "closed": phase == "Archived and closed"}}
    write_json(base / "multiverse/remediation" / (run + ".watchdog.json"), entry)


def finish_retirement(base, workspace, archive, state, now):
    if not save_complete(workspace / "game.log", state["log_offset"]):
        raise ValueError("Minecraft did not confirm a clean save after the quit request.")
    archive_world(workspace, archive)
    evidence(base, workspace.name, now, "Archived and closed",
             "The controller was silent. QA closed the client normally and verified a copy of the saved world.")
    write_json(archive / "watchdog.json", dict(state, phase="archived"))


def watchdog(base, now):
    helper = base / "meta-supervisor/quit-background-java"
    if not helper.is_file():
        return []
    table = process_table()
    clients = owned_clients(table)
    archive_root = base / "archived-assisted-java"
    stalled = stalled_runs(base, now)
    protected = read_json(base / "assisted-java-session.json").get("profile")
    results = []
    for journal in archive_root.glob("*/watchdog.json"):
        state = read_json(journal)
        if state.get("phase") != "quitting":
            continue
        workspace = Path("/private/tmp") / journal.parent.name
        run = workspace.name
        if workspace in clients and now - state["requested_at"] < SHUTDOWN_SECONDS:
            continue
        try:
            if workspace in clients:
                raise ValueError("The game did not close normally within 45 seconds.")
            finish_retirement(base, workspace, journal.parent, state, now)
            results.append({"run": run, "status": "archived"})
        except (OSError, ValueError) as error:
            detail = str(error) if isinstance(error, ValueError) else type(error).__name__
            evidence(base, run, now, "Archive still pending", detail)
            write_json(journal, dict(state, phase="blocked"))
            results.append({"run": run, "status": "blocked"})
    for workspace, pids in clients.items():
        run = workspace.name
        archive = archive_root / run
        profile = workspace / "profile"
        if (run not in stalled or len(pids) != 1 or str(profile) == protected or (workspace/"keep-open").exists()
                or (archive/"watchdog.json").exists() or recent_controller_work(workspace, now)):
            continue
        if any(str(workspace) in command and re.search(r"/(?:node|bun|python[\d.]*)\b", command)
               and "KnotClient" not in command for _, command in table):
            continue
        bridge = read_json(profile / "config/mcagent.json")
        port = bridge.get("port")
        if (bridge.get("bindAddress") != "127.0.0.1" or bridge.get("allowCommands") is not False
                or type(port) is not int or controller_connected(pids[0], port)):
            continue
        log = workspace / "game.log"
        if not log.is_file() or not (profile / "saves" / WORLD / "level.dat").is_file():
            continue
        state = {"phase": "quitting", "requested_at": now, "log_offset": log.stat().st_size}
        write_json(archive / "watchdog.json", state)
        quit_result = subprocess.run([str(helper), str(pids[0])], capture_output=True, timeout=5)
        if quit_result.returncode:
            # A foreground user or a missing app is not a shutdown failure.
            (archive / "watchdog.json").unlink()
            continue
        results.append({"run": run, "status": "quitting"})
        break
    return results
