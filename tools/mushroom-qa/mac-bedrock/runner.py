#!/usr/bin/env python3
"""Run a bounded retail Bedrock save/reopen check on a disposable Mac world."""

from contextlib import suppress
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tempfile
import time
import zipfile

TITLE = "Mushroom Mac QA"
FOLDER = "MushroomMacQAAutomation"
SCENARIO = "Retail Survival movement, inventory, and save/reopen"
POSITION = re.compile(r"Position\s*:\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)", re.I)


class Blocked(RuntimeError):
    pass


def utc():
    return datetime.now(timezone.utc).isoformat()


def write_json(path, data):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as output:
        json.dump(data, output, indent=2)
        output.write("\n")
    os.replace(output.name, path)


def read_json(path):
    return json.loads(path.read_text()) if path.exists() else {}


def executable(*args, timeout=8):
    process = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if process.returncode:
        raise Blocked((process.stderr.strip() or "The game window did not respond.")[:240])
    return process.stdout.strip()


def client_pid():
    output = executable("/bin/ps", "-ww", "-axo", "pid=,comm=")
    pids = [int(row.split()[0]) for row in output.splitlines() if row.lower().endswith("minecraft.windows.exe")]
    if len(pids) > 1:
        raise Blocked("More than one retail Bedrock client is open.")
    return next(iter(pids), None)


def open_files(pid):
    return [Path(line[1:]) for line in executable("/usr/sbin/lsof", "-nP", "-p", str(pid), "-Fn").splitlines()
            if line.startswith("n/")]


def open_worlds(paths):
    return {item.parent.parent for item in paths
            if item.parent.name == "db" and item.parent.parent.parent.name == "minecraftWorlds"}


def exact_label(frame, text):
    norm = lambda value: " ".join(value.casefold().replace("&", "and").split())
    matches = [word for word in frame if norm(word["text"]) == norm(text)]
    return matches[0] if len(matches) == 1 else None


def worlds_menu(frame):
    return any(re.fullmatch(r"Worlds(?:\s*\(\d+\))?", word["text"].strip(), re.I)
               and word["y"] < 0.3 for word in frame)


def position(frame):
    for row in frame:
        if match := POSITION.search(row["text"]):
            return tuple(map(int, match.groups()))
    return None


def stage_world(archive, world):
    if world.exists():
        if (world / "levelname.txt").read_text().strip() != TITLE:
            raise Blocked("The reserved QA save folder contains a different world.")
        return
    with tempfile.TemporaryDirectory(prefix=".mac-qa-", dir=world.parent) as directory:
        with zipfile.ZipFile(archive) as fixture:
            for item in fixture.infolist():
                name = Path(item.filename)
                if name.is_absolute() or ".." in name.parts:
                    raise Blocked("The fixture contains an invalid archive path.")
            fixture.extractall(directory)
        root = Path(directory)
        old = (root / "levelname.txt").read_bytes().strip()
        header = b"\x08\x09\x00LevelName"
        name = header + struct.pack("<H", len(old)) + old
        level = (root / "level.dat").read_bytes()
        if level[8:].count(name) != 1:
            raise Blocked("The fixture's world name could not be verified.")
        new = TITLE.encode()
        payload = level[8:].replace(name, header + struct.pack("<H", len(new)) + new, 1)
        # LevelDB and the mod packs stay as exported. These fields are needed
        # for the local test list and an independently observable movement check.
        for kind, tag, value in ((4, b"LastPlayed", struct.pack("<q", int(time.time()))),
                                 (1, b"showcoordinates", b"\x01"),
                                 (1, b"MultiplayerGame", b"\x00")):
            marker = bytes([kind]) + struct.pack("<H", len(tag)) + tag
            if payload.count(marker) != 1:
                raise Blocked(f"The fixture is missing its {tag.decode()} setting.")
            index = payload.index(marker) + len(marker)
            payload = payload[:index] + value + payload[index + len(value):]
        (root / "level.dat").write_bytes(level[:4] + struct.pack("<I", len(payload)) + payload)
        (root / "levelname.txt").write_text(TITLE)
        os.rename(root, world)


def reset_world(archive, world):
    if (world / "levelname.txt").read_text().strip() != TITLE:
        raise Blocked("The reserved QA save folder contains a different world.")
    with tempfile.TemporaryDirectory(prefix=".mac-qa-reset-", dir=world.parent) as directory:
        previous = Path(directory) / FOLDER
        world.rename(previous)
        try:
            stage_world(archive, world)
        except BaseException:
            previous.rename(world)
            raise


class Session:
    def __init__(self, home, config):
        self.home = home
        self.config = config
        self.bin = str(home / "Mushroom Mac QA.app/Contents/MacOS/MushroomMacQA")
        self.world = Path(config["worlds"]) / FOLDER
        self.profile = Path(config["profile_directory"])
        self.pid = None
        self.previous_app = None
        self.run = None
        self.out = None

    def publish(self, status, reason, **detail):
        if status == "playing":
            detail.update(pid=self.pid, world=str(self.world))
        write_json(self.home / "status.json", dict(status=status, reason=reason, observed_at=utc(),
                   scenario=SCENARIO, **({"run": self.run} if self.run else {}), **detail))

    def ui(self, mode, *args):
        return executable(self.bin, mode, str(self.pid), *map(str, args))

    def frame(self, proof=None):
        try:
            data = self.ui("read", *((self.out / (proof + ".jpg"),) if proof else ()))
        except subprocess.TimeoutExpired as error:
            raise Blocked("The native Minecraft window did not return a capture and text check in time.") from error
        return json.loads(data)

    def click(self, word):
        self.ui("click", word["x"], word["y"])

    def waits_for(self, condition, message, seconds=10):
        stop = time.monotonic() + seconds
        while time.monotonic() < stop:
            value = condition()
            if value:
                return value
            time.sleep(0.5)
        raise Blocked(message)

    def attached(self):
        paths = open_files(self.pid)
        if not any(self.profile in path.parents for path in paths):
            raise Blocked("The running retail client belongs to a different Blockintosh profile.")
        game = Path(self.config["game_directory"])
        if not any(game in path.parents for path in paths):
            raise Blocked("The running retail client does not match the pinned game build.")
        return open_worlds(paths)

    def in_fixture(self):
        return self.attached() == {self.world}

    def read_fixture(self, proof=None):
        if not self.in_fixture():
            raise Blocked("The disposable QA save is no longer the open world.")
        return self.frame(proof)

    def connect(self):
        self.pid = client_pid()
        if not self.pid:
            idle = float(executable(self.bin, "idle"))
            if idle < 90:
                raise Blocked("Waiting for the Mac to be idle before opening the test client.")
            executable(self.bin, "launch", self.config["profile_name"], self.config["build_label"], timeout=15)
            self.pid = self.waits_for(client_pid, "Blockintosh did not open the retail client. Check its sign-in and launch status.", seconds=80)
        worlds = self.attached()
        if worlds and worlds != {self.world}:
            raise Blocked("A different local world is open. Waiting for the player to leave it.")
        def visible():
            try:
                return self.frame()
            except Blocked as error:
                if str(error) == "One visible Minecraft window is required.":
                    return None
                raise
        self.waits_for(visible, "Waiting for Minecraft's visible window.", seconds=25)

    def enter(self):
        def world_row():
            frame = self.frame()
            return exact_label(frame, TITLE) if worlds_menu(frame) else None

        def title_play():
            frame = self.frame()
            return exact_label(frame, "Play") if not worlds_menu(frame) else None

        row = world_row()
        if not row:
            if worlds_menu(self.frame()):
                # Back out to clear a scrolled list before seeking the named row.
                self.ui("key", "escape")
            play = self.waits_for(title_play, "Minecraft must be on its main menu or local Worlds list.")
            self.click(play)
            row = self.waits_for(world_row, "The exact disposable world is absent from the Worlds list.", seconds=12)
        if self.attached():
            raise Blocked("Another world opened before the test started.")
        self.click(row)
        self.waits_for(self.in_fixture, "The exact disposable save did not open.", seconds=24)
        return self.waits_for(lambda: position(self.read_fixture()), "No coordinate HUD in the disposable world.", seconds=16)

    def save(self):
        if not self.in_fixture():
            raise Blocked("Cannot save without the disposable world open.")
        if not exact_label(self.frame(), "Save & Quit"):
            self.ui("key", "escape")
        button = self.waits_for(lambda: exact_label(self.read_fixture(), "Save & Quit"), "Save & Quit was not visible.")
        self.click(button)
        self.waits_for(lambda: not self.attached(), "The disposable save did not close.", seconds=22)
        self.waits_for(lambda: exact_label(self.frame(), "Play") or any(
            word["text"].casefold().startswith("worlds (") for word in self.frame()), "Minecraft did not return to the menu.")

    def exercise(self):
        self.connect()
        frame = self.frame()
        if not (self.in_fixture() or worlds_menu(frame) or exact_label(frame, "Play")):
            raise Blocked("Waiting for the local Worlds list or title menu to be available.")
        self.previous_app = self.ui("activate")
        time.sleep(0.5)
        if self.in_fixture():
            self.save()
        if self.attached():
            raise Blocked("A world opened before the fixture reset.")
        reset_world(Path(self.config["fixture"]), self.world)
        first = self.enter()
        self.publish("playing", "Retail Bedrock rendered the coordinate HUD in the disposable Mushroom world.")
        moved = first
        for key in ("w", "d", "s", "a"):
            self.read_fixture()
            self.ui("key", key)
            time.sleep(0.5)
            moved = position(self.read_fixture()) or first
            if moved != first:
                break
        if moved == first:
            raise Blocked("Keyboard movement did not change the rendered coordinates.")
        self.read_fixture("movement")
        self.ui("key", "e")
        self.waits_for(lambda: exact_label(self.read_fixture(), "Crafting"), "The Survival inventory did not open.")
        self.read_fixture("inventory")
        self.ui("key", "e")
        moved = self.waits_for(lambda: position(self.read_fixture()), "The inventory did not return to gameplay.")
        self.save()
        restored = self.enter()
        self.read_fixture("reopened")
        if restored != moved:
            raise Blocked(f"The reopened position {restored} differed from the last played position {moved}.")
        self.save()
        return {"start_position": first, "played_position": moved, "reopened_position": restored,
                "verified": ["native movement", "Survival inventory", "save and quit", "reopen and retained position"]}


def tick(home):
    session = Session(home, read_json(home / "config.json"))
    if (home / "paused").exists():
        session.publish("paused", "The Mac Bedrock runner is paused.")
        return
    if executable(session.bin, "permissions") != "true true":
        session.publish("blocked", "Enable Accessibility and Screen & System Audio Recording for Mushroom Mac QA.")
        return
    previous = read_json(home / "rotation.json")
    if float(executable(session.bin, "idle")) < 90:
        reason = "The runner can start after 90 seconds without keyboard or mouse use."
        last = previous.get("result", {})
        if last.get("status") == "blocked" and last.get("reason"):
            reason += f' Last test result · {last["reason"]}'
        session.publish("waiting_for_idle", reason)
        return
    if time.time() < previous.get("retry_at", 0):
        result = previous["result"]
        session.run = result["run"]
        session.publish(result["status"], result["reason"], retry_at=previous["retry_at"])
        return
    session.run = datetime.now(timezone.utc).strftime("mac-bedrock-%Y%m%dT%H%M%S%fZ")
    session.out = home / "evidence" / session.run
    session.out.mkdir(parents=True)
    status = "blocked"
    detail = {}
    try:
        stage_world(Path(session.config["fixture"]), session.world)
        session.publish("starting", "Opening the disposable Mushroom QA save.")
        detail = session.exercise()
        status, reason = "passed", "Retail Survival movement, inventory, and saved position verified after reopen."
    except (Blocked, OSError, ValueError, subprocess.SubprocessError) as error:
        reason = str(error)[:240]
        if session.pid:
            with suppress(Blocked, OSError, ValueError, subprocess.SubprocessError):
                if session.in_fixture():
                    session.read_fixture("failure")
                    session.save()
    finally:
        if session.previous_app:
            with suppress(Blocked, OSError, subprocess.SubprocessError):
                session.ui("restore-focus", session.previous_app)
    failures = previous.get("failures", 0) + 1 if status == "blocked" else 0
    retry = time.time() + (min(600, 25 * 2 ** min(failures, 5)) if failures else 120)
    result = dict(status=status, reason=reason, run=session.run, scenario=SCENARIO, observed_at=utc(),
                  client=session.config["client"], fixture_sha256=session.config["fixture_sha256"], input="keyboard and mouse", route="local Worlds", **detail)
    write_json(session.out / "mac-bedrock-result.json", result)
    write_json(home / "rotation.json", dict(failures=failures, retry_at=retry, result=result))
    session.publish(status, reason, retry_at=retry)
    # Keep recent screenshots and failures without growing the test evidence indefinitely.
    evidence = home / "evidence"
    for old in sorted(evidence.glob("mac-bedrock-*"), reverse=True)[120:]:
        if old.is_dir() and not old.is_symlink() and (old / "mac-bedrock-result.json").is_file():
            shutil.rmtree(old)


def main():
    home = Path(__file__).resolve().parent
    with (home / "runner.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        tick(home)


if __name__ == "__main__":
    main()
