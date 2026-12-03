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
import sys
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


class OtherWorldOpen(Blocked):
    pass


class UnreadableFrame(Blocked):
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
    return any(re.search(r"\bWorlds\b", word["text"], re.I)
               and word["y"] < 0.29 and word["x"] < 0.35 for word in frame)


def position(frame):
    for row in frame:
        if match := POSITION.search(row["text"]):
            return tuple(map(int, match.groups()))
    return None


def selected(frame, label):
    return (exact_label(frame, label) or {}).get("selected", False)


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
        self.run = None
        self.out = None
        self.sent_input = False

    def publish(self, status, reason, **detail):
        if status == "playing":
            detail.update(pid=self.pid, world=str(self.world))
        write_json(self.home / "status.json", dict(status=status, reason=reason, observed_at=utc(),
                   scenario=SCENARIO, **({"run": self.run} if self.run else {}), **detail))

    def ui(self, mode, *args):
        if mode not in {"key", "yield"}:
            return executable(self.bin, mode, str(self.pid), *map(str, args))
        if self.attached() - {self.world}:
            raise OtherWorldOpen("A different world is open in the retail client.")
        front = executable("/usr/bin/lsappinfo", "front", timeout=3)
        details = executable("/usr/bin/lsappinfo", "info", "-only", "pid", front, timeout=3)
        match = re.search(r"\bpid\s*=\s*(\d+)", details)
        if not match or int(match[1]) == self.pid:
            raise Blocked("The retail client is in the foreground. Waiting for it to return to the background.")
        prefix = self.profile / "prefixes/metalsharp-fex"
        if not (prefix / "drive_c").is_dir():
            raise Blocked("The Blockintosh QA profile has no configured FEX runtime.")
        wine = Path("/Applications/Blockintosh.app/Contents/Resources/backend/runtime/"
                    "blockintosh-wine-5.0/Blockintosh Wine.app/Contents/MacOS")
        binary = "Z:" + str(self.home / "mushroom-input.exe").replace("/", chr(92))
        result = subprocess.run([wine / "wine", binary, mode, *map(str, args)], capture_output=True,
                                text=True, timeout=10, env={**os.environ, "WINEPREFIX": str(prefix),
                                "WINESERVER": str(wine / "wineserver"), "WINEDEBUG": "-all"})
        if result.returncode:
            raise Blocked(result.stderr.strip()[:200] or f"The Wine input helper rejected {mode}.")
        self.sent_input = mode != "yield"
        return result.stdout.strip()

    def frame(self, proof=None):
        path = self.out / ((proof or "latest") + ".jpg")
        try:
            self.ui("capture", path)
        except subprocess.TimeoutExpired as error:
            raise Blocked("The retail Minecraft window capture did not return in time.") from error
        try:
            return json.loads(executable(sys.executable, str(self.home / "ocr.py"), str(path), timeout=8))
        except subprocess.TimeoutExpired as error:
            raise UnreadableFrame("The Minecraft image was captured, but text recognition timed out.") from error

    def waits_for(self, condition, message, seconds=10):
        stop = time.monotonic() + seconds
        while time.monotonic() < stop:
            try:
                value = condition()
            except UnreadableFrame:
                value = None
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
            executable(self.bin, "launch", self.config["profile_name"], self.config["build_label"], timeout=15)
            self.pid = self.waits_for(client_pid, "Blockintosh did not open the retail client. Check its sign-in and launch status.", seconds=80)
        worlds = self.attached()
        if worlds and worlds != {self.world}:
            raise OtherWorldOpen("A different local world is open. Waiting for the player to leave it.")
        def visible():
            try:
                return self.frame()
            except Blocked as error:
                if str(error) == "One visible Minecraft window is required.":
                    return None
                raise
        self.waits_for(visible, "Waiting for Minecraft's visible window.", seconds=25)

    def fixture_row(self, frame):
        if not worlds_menu(frame):
            return None
        # The pixel Q can look like O or D to Tesseract. Every accepted
        # spelling requires that the fixture alone has the name prefix on disk.
        aliases = {TITLE.casefold(), "mushroom mac oa", "mushroom mac ofa", "mushroom mac da"}
        rows = [row for row in frame if row["text"].casefold() in aliases]
        if not rows or any(abs(row["x"] - rows[0]["x"]) > .035 or abs(row["y"] - rows[0]["y"]) > .025
                           for row in rows):
            return None
        prefix = TITLE.rsplit(" ", 1)[0].casefold()
        matches = [path.parent for path in self.world.parent.glob("*/levelname.txt")
                   if path.read_text().strip().casefold().startswith(prefix)]
        if matches != [self.world]:
            return None
        return rows[0]

    def enter(self):
        def world_row():
            frame = self.frame()
            return self.fixture_row(frame)

        def title_play():
            frame = self.frame()
            return exact_label(frame, "Play") if not worlds_menu(frame) else None

        row = world_row()
        if not row:
            if worlds_menu(self.frame()):
                # Back out to clear a scrolled list before seeking the named row.
                self.ui("key", "escape")
            play = self.waits_for(title_play, "Minecraft must be on its main menu or local Worlds list.")
            for _ in range(4):
                if (play or {}).get("selected"):
                    break
                self.ui("key", "up")
                play = title_play()
            if not (play or {}).get("selected"):
                raise Blocked("Keyboard navigation could not verify focus on Play.")
            self.ui("key", "enter")
            self.waits_for(lambda: worlds_menu(self.frame()), "Targeted Play input did not open Worlds.", seconds=12)
            row = self.waits_for(world_row, "The exact disposable world is absent from the Worlds list.", seconds=12)
        if self.attached():
            raise Blocked("Another world opened before the test started.")
        # Bedrock's focus advances across both the play and edit buttons for
        # each tile. Only Enter on a fresh frame that proves the named tile's
        # play area has the keyboard outline.
        focused = row.get("selected")
        for key in ("tab", "down", "down", "right", "right", "right", "right"):
            if focused:
                break
            self.ui("key", key)
            row = world_row()
            focused = row and row.get("selected")
        if not focused:
            raise Blocked("Keyboard navigation could not verify focus on the disposable world.")
        if not ((self.fixture_row(self.frame("selected-world")) or {}).get("selected")):
            raise Blocked("The disposable world lost keyboard focus before the test could open it.")
        self.ui("key", "enter")
        self.waits_for(self.in_fixture, "The exact disposable save did not open.", seconds=24)
        self.publish("starting", "The disposable world is open. Waiting for the rendered coordinate HUD.")
        return self.waits_for(lambda: position(self.read_fixture()), "No coordinate HUD in the disposable world.", seconds=110)

    def save(self):
        if not self.in_fixture():
            raise Blocked("Cannot save without the disposable world open.")
        frame = self.frame()
        if exact_label(frame, "Crafting"):
            self.ui("key", self.config.get("inventory_key", "c"))
            self.waits_for(lambda: position(self.read_fixture()), "The inventory did not close.", seconds=25)
        if not exact_label(frame, "Save & Quit"):
            self.ui("key", "escape")
        self.waits_for(lambda: exact_label(self.read_fixture(), "Save & Quit"), "Save & Quit was not visible.", seconds=25)
        for key in ("down", "down", "down", "down", "down", "down"):
            if selected(self.read_fixture(), "Save & Quit"):
                break
            self.ui("key", key)
        if not selected(self.read_fixture("save-menu"), "Save & Quit"):
            raise Blocked("Keyboard navigation could not verify focus on Save & Quit.")
        self.ui("key", "enter")
        self.waits_for(lambda: not self.attached(), "The disposable save did not close.", seconds=50)
        def at_menu():
            frame = self.frame()
            return exact_label(frame, "Play") or worlds_menu(frame)

        self.waits_for(at_menu, "Minecraft did not return to the menu.", seconds=50)

    def exercise(self):
        self.connect()

        def ready_for_reset():
            worlds = self.attached()
            if worlds - {self.world}:
                raise OtherWorldOpen("A different local world is open. Waiting for the player to leave it.")
            if worlds:
                return True
            frame = self.frame()
            return worlds_menu(frame) or exact_label(frame, "Play")

        self.waits_for(ready_for_reset, "Waiting for the local Worlds list or title menu to be available.", seconds=40)
        if self.in_fixture():
            self.save()
        if self.attached():
            raise Blocked("A world opened before the fixture reset.")
        reset_world(Path(self.config["fixture"]), self.world)
        first = self.enter()
        self.publish("playing", "Retail Bedrock rendered the coordinate HUD in the disposable Mushroom world.")
        moved = first
        for key in ("w", "d", "s", "a"):
            if not self.in_fixture():
                raise Blocked("The disposable QA save closed before movement.")
            self.ui("key", key)
            time.sleep(0.5)
            moved = position(self.read_fixture("movement")) or first
            if moved != first:
                break
        if moved == first:
            raise Blocked("Keyboard movement did not change the rendered coordinates.")
        self.publish("playing", "Retail Bedrock movement changed the rendered coordinates.")
        inventory_key = self.config.get("inventory_key", "c")
        self.ui("key", inventory_key)
        self.waits_for(lambda: exact_label(self.read_fixture("inventory"), "Crafting"),
                       "The Survival inventory did not open.", seconds=35)
        self.ui("key", inventory_key)
        moved = self.waits_for(lambda: position(self.read_fixture()), "The inventory did not return to gameplay.", seconds=30)
        self.publish("playing", "Native movement and Survival inventory verified. Saving the disposable world.")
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
        session.publish("blocked", "Enable Accessibility and Screen & System Audio Recording for the updated Mushroom Mac QA helper.")
        return
    previous = read_json(home / "rotation.json")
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
    except OtherWorldOpen:
        with suppress(OSError):
            session.out.rmdir()
        session.publish("blocked", "Another Bedrock world is open. QA retries after you return to the menu.")
        return
    except (Blocked, OSError, ValueError, subprocess.SubprocessError) as error:
        reason = str(error)[:240]
        if session.pid:
            with suppress(Blocked, OSError, ValueError, subprocess.SubprocessError):
                if session.in_fixture():
                    session.read_fixture("failure")
                    session.save()
    finally:
        if session.sent_input:
            with suppress(Blocked, OSError, subprocess.SubprocessError):
                session.ui("yield")
    failures = previous.get("failures", 0) + 1 if status == "blocked" else 0
    retry = time.time() + (min(600, 25 * 2 ** min(failures, 5)) if failures else 120)
    result = dict(status=status, reason=reason, run=session.run, scenario=SCENARIO, observed_at=utc(),
                  client=session.config["client"], fixture_sha256=session.config["fixture_sha256"],
                  input="Window-targeted Win32 keyboard messages while the Mac game is in the background",
                  route="local Worlds", **detail)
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
