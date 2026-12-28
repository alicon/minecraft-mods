#!/usr/bin/env python3
"""Run a bounded retail Bedrock save/reopen check on a disposable Mac world."""

from contextlib import suppress
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import plistlib
import re
import selectors
import signal
import sqlite3
import shutil
import struct
import sys
import subprocess
import tempfile
import time
from uuid import UUID, uuid5
import zipfile

from retail_scenarios import (Blocked, GameplayFailure, SilentHelper, TRAIL, UnreadableFrame, exercise_adoption, generated_trail,
                              pending_assignment, trail_history)

try:
    from bedrock_source import verified_revision
except ImportError:
    verified_revision = None

TITLE = "Mushroom Mac QA"
FOLDER = "MushroomMacQAAutomation"
PACK_LISTS = ("world_behavior_packs.json", "world_resource_packs.json")
SCENARIO = "Retail Survival movement, inventory, and save/reopen"
RETRY_LIMIT = 2
FOREGROUND_GRACE_SECONDS = 60
RECOVERY_PROBE_SECONDS = 120
CLIENT_LAUNCH = "client-launch"
STARTUP_WITNESSES = {"dispatch", CLIENT_LAUNCH, "visible-window"}
PLAY_UNAVAILABLE = "Blockintosh's Play view is unavailable."
CAPTURE_STREAM_ERROR = "audio/video capture failure"
APP_SERIAL = re.compile(r"ASN:0x[0-9a-f]+-0x[0-9a-f]+", re.I)
APP_PID = re.compile(r"\bpid\s*=\s*(\d+)")
POSITION = re.compile(r"Position\s*:\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)", re.I)


class OtherWorldOpen(Blocked):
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


def executable(*args, timeout=8, attempts=3):
    # A probe that fails without a word is asked again wherever it is made.
    for attempt in range(attempts):
        process = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        if not process.returncode:
            return process.stdout.strip()
        if process.stderr.strip():
            raise Blocked(process.stderr.strip()[:240])
        if attempt < attempts - 1:
            time.sleep(1)
    raise SilentHelper("The game window did not respond.")


def console_locked():
    try:
        content = subprocess.check_output(["/usr/sbin/ioreg", "-a", "-n", "Root", "-d", "1"], timeout=3)
        root = plistlib.loads(content)
        locked = root.get("IOConsoleLocked") if isinstance(root, dict) else None
        return locked if isinstance(locked, bool) else None
    except (OSError, ValueError, subprocess.SubprocessError, plistlib.InvalidFileException):
        return None


def client_pid():
    apps = APP_SERIAL.findall(executable("/usr/bin/lsappinfo", "find", "bundleID=com.metalsharp.wine"))
    if not apps:
        return None
    running = APP_PID.findall(executable("/usr/bin/lsappinfo", "info", "-only", "pid", *apps))
    if not running:
        return None
    output = executable("/bin/ps", "-ww", "-p", ",".join(sorted(set(running))), "-o", "pid=,comm=")
    pids = [int(row.split()[0]) for row in output.splitlines() if row.lower().endswith("minecraft.windows.exe")]
    if len(pids) > 1:
        raise Blocked("More than one retail Bedrock client is open.")
    return next(iter(pids), None)


def open_files(pid):
    # Darwin reports paths from the process. Skip mount metadata lookups that can block past our deadline.
    command = ("/usr/sbin/lsof", "-b", "-nP", "-p", str(pid), "-Fn")
    # A client busy loading a world can time out or exit nonzero for one read; ask again like a player would.
    for attempt in range(3):
        try:
            output = executable(*command)
            break
        except (subprocess.TimeoutExpired, Blocked):
            if attempt == 2:
                raise
            time.sleep(1)
    return [Path(line[1:]) for line in output.splitlines() if line.startswith("n/")]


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


def title_play_button(frame):
    play = exact_label(frame, "Play")
    # The anchored title-button reader supplies a focus witness. The Worlds
    # header also says Play, but it never has a keyboard focus witness.
    return play if play and isinstance(play.get("selected"), bool) else None


def position(frame):
    for row in frame:
        if match := POSITION.search(row["text"]):
            return tuple(map(int, match.groups()))
    return None


def selected(frame, label):
    return (exact_label(frame, label) or {}).get("selected", False)


def fixture_pack_lists(world):
    return {name: json.loads(path.read_text()) for name in PACK_LISTS if (path := world / name).is_file()}


def same_pack_stack(left, right):
    # The retail client may reorder or reformat the lists when it saves; only the set of packs matters.
    def stack(lists):
        return {name: sorted((pack["pack_id"], tuple(pack["version"])) for pack in packs)
                for name, packs in lists.items()}
    return stack(left) == stack(right)


def isolate_fixture_packs(world):
    # A globally installed pack can otherwise replace the requested version in a local save.
    manifests = {
        path: json.loads(path.read_text())
        for folder in ("behavior_packs", "resource_packs")
        for path in (world / folder).glob("*/manifest.json")
    }
    replacements = {}
    for manifest in manifests.values():
        for entry in [manifest["header"], *manifest["modules"]]:
            original = entry["uuid"]
            replacements[original] = str(uuid5(UUID(original), "mushroom-qa-disposable-retail"))
            entry["uuid"] = replacements[original]
    for path, manifest in manifests.items():
        for dependency in manifest.get("dependencies", ()):
            if dependency.get("uuid") in replacements:
                dependency["uuid"] = replacements[dependency["uuid"]]
        write_json(path, manifest)
    for name, packs in fixture_pack_lists(world).items():
        for pack in packs:
            pack["pack_id"] = replacements.get(pack["pack_id"], pack["pack_id"])
        write_json(world / name, packs)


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
        # LevelDB stays as exported. These fields are needed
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
        isolate_fixture_packs(root)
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


class LineWorker:
    def __init__(self, command, **options):
        self.process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, **options)

    def request(self, message, *, timeout):
        self.process.stdin.write(message.encode("utf-8") + b"\n")
        self.process.stdin.flush()
        response = bytearray()
        deadline = time.monotonic() + timeout
        with selectors.DefaultSelector() as selector:
            selector.register(self.process.stdout, selectors.EVENT_READ)
            while selector.select(timeout=max(0, deadline - time.monotonic())):
                data = os.read(self.process.stdout.fileno(), 8192)
                if not data:
                    raise EOFError("Worker exited before confirming the request.")
                response.extend(data)
                if response.endswith(b"\n"):
                    return response.strip()
                if time.monotonic() >= deadline or len(response) > 256 * 1024:
                    break
        raise TimeoutError("Worker did not return a complete response.")

    def close(self):
        try:
            self.process.stdin.close()
            self.process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=5)
        finally:
            self.process.stdout.close()


class Session:
    def __init__(self, home, config):
        self.home = home
        self.config = config
        self.revision = verified_revision(Path(__file__).resolve().parent, 'runner.py') if verified_revision else None
        self.bin = str(home / "Mushroom Mac QA.app/Contents/MacOS/MushroomMacQA")
        self.world = Path(config["worlds"]) / FOLDER
        self.profile = Path(config["profile_directory"])
        self.pid = None
        self.dismissed_for = None
        self.run = None
        self.out = None
        self.ocr = None
        self.keys = None
        self.assignment = None
        self.progress = "dispatch"
        self.verified_progress_at = None
        self.fixture_packs = None
        self.save_count = 0

    def publish(self, status, reason, *, scenario=None, verified_progress=False, **detail):
        observed_at = utc()
        if verified_progress:
            self.verified_progress_at = observed_at
        if self.verified_progress_at:
            detail["verified_progress_at"] = self.verified_progress_at
        if status == "playing":
            detail.update(pid=self.pid, world=str(self.world))
        if status != "awaiting_work":
            detail["scenario"] = scenario or (self.assignment.title if self.assignment else SCENARIO)
        write_json(self.home / "status.json", dict(status=status, reason=reason, observed_at=observed_at,
                   **(self.assignment.metadata if self.assignment else {}),
                   **({"run": self.run} if self.run else {}), **detail))

    def ui(self, mode, *args):
        if mode == "capture":
            return executable(self.bin, mode, str(self.pid), *map(str, args), timeout=15)
        if mode != "key":
            raise ValueError(f"Unsupported UI action: {mode}")
        if self.attached() - {self.world}:
            raise OtherWorldOpen("A different world is open in the retail client.")
        self.ensure_background()
        if self.keys is None:
            self.start_keys()
            self.ensure_background()
        key, = args
        self.trace_key(key, "send")
        try:
            result = self.keys.request(key, timeout=30)
        except (BrokenPipeError, EOFError, TimeoutError) as error:
            self.close_keys()
            raise Blocked(f"Background key {key} was not confirmed. {error}") from error
        self.trace_key(key, "confirmed" if result == b"0" else "rejected")
        if result != b"0":
            raise Blocked(f"The Wine input helper rejected key {key} ({result.decode(errors='replace')}).")

    def ensure_background(self):
        deadline = time.monotonic() + FOREGROUND_GRACE_SECONDS
        while self.client_in_foreground():
            if time.monotonic() >= deadline:
                raise Blocked("The retail client is in the foreground. Waiting for it to return to the background.")
            time.sleep(1)

    def client_in_foreground(self):
        front = executable("/usr/bin/lsappinfo", "front", timeout=3)
        details = executable("/usr/bin/lsappinfo", "info", "-only", "pid", front, timeout=3)
        match = APP_PID.search(details)
        return not match or int(match[1]) == self.pid

    def trace_key(self, key, phase):
        if self.out is not None:
            with (self.out / "background-keys.jsonl").open("a") as output:
                output.write(json.dumps(dict(at=utc(), key=key, phase=phase)) + "\n")

    def start_keys(self):
        prefix = self.profile / "prefixes/metalsharp-fex"
        if not (prefix / "drive_c").is_dir():
            raise Blocked("The Blockintosh QA profile has no configured FEX runtime.")
        wine = Path("/Applications/Blockintosh.app/Contents/Resources/backend/runtime/"
                    "blockintosh-wine-5.0/Blockintosh Wine.app/Contents/MacOS")
        binary = "Z:" + str(self.home / "mushroom-input.exe").replace("/", chr(92))
        self.keys = LineWorker([wine / "wine", binary, "--stream"], env={
            **os.environ, "WINEPREFIX": str(prefix), "WINESERVER": str(wine / "wineserver"), "WINEDEBUG": "-all",
        })
        try:
            if self.keys.request("verify", timeout=45) != b"0":
                raise Blocked("The Wine helper could not verify a unique Minecraft window.")
        except (BrokenPipeError, EOFError, TimeoutError) as error:
            self.close_keys()
            raise Blocked("The background Wine keyboard worker could not start.") from error

    def close_keys(self):
        if self.keys is not None:
            with suppress(OSError, subprocess.SubprocessError):
                self.keys.close()
            self.keys = None

    def frame(self, proof=None):
        path = self.out / ((proof or "latest") + ".jpg")
        for attempt in range(2):
            # Restart both the reader and its observation after an OCR failure.
            self.capture_frame(path)
            try:
                return self.read_text(path)
            except (BrokenPipeError, UnreadableFrame) as error:
                self.close_ocr()
                if attempt:
                    raise UnreadableFrame("Text recognition failed on two fresh Minecraft frames.") from error

    def capture_frame(self, path):
        for attempt in range(2):
            try:
                self.ui("capture", path)
                return
            except subprocess.TimeoutExpired as error:
                if attempt:
                    raise UnreadableFrame("The retail Minecraft window capture did not complete after two attempts.") from error
            except Blocked:
                if attempt:
                    raise
                # A new ScreenCaptureKit stream can fail while the game changes menus.
                time.sleep(0.3)

    def read_text(self, path):
        if self.ocr is None:
            self.ocr = LineWorker([sys.executable, "-u", str(self.home / "ocr.py"), "--stream"])
        try:
            return json.loads(self.ocr.request(json.dumps(str(path)), timeout=20))
        except (EOFError, TimeoutError) as error:
            raise UnreadableFrame(str(error)) from error

    def close_ocr(self):
        if self.ocr is not None:
            with suppress(OSError, subprocess.SubprocessError):
                self.ocr.close()
            self.ocr = None

    def waits_for(self, condition, message, seconds=10):
        stop = time.monotonic() + seconds
        while time.monotonic() < stop:
            try:
                value = condition()
            except (UnreadableFrame, SilentHelper):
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

    def read_fixture(self, proof=None, *, allow_loading=False):
        worlds = self.attached()
        # The database can detach while the client is still loading the save.
        if allow_loading and not worlds:
            return []
        if worlds != {self.world}:
            raise Blocked("The disposable QA save is no longer the open world.")
        return self.frame(proof)

    def wait_for_position(self, message, *, seconds, proof=None, allow_loading=False):
        previous = None

        def confirmed():
            nonlocal previous
            current = None
            with suppress(UnreadableFrame):
                current = position(self.read_fixture(proof, allow_loading=allow_loading))
            matched = current if current == previous else None
            previous = current
            return matched

        # A single rendered frame can yield a plausible but wrong OCR reading.
        # When proof is requested, the confirming capture becomes the receipt.
        return self.waits_for(confirmed, message, seconds=seconds)

    def client_identity(self, pid):
        return [pid, executable("/bin/ps", "-p", str(pid), "-o", "lstart="), self.config["client"]]

    def connect(self):
        self.pid = client_pid()
        if not self.pid:
            self.progress = CLIENT_LAUNCH
            for attempt in range(2):
                try:
                    executable(self.bin, "launch", self.config["profile_name"], self.config["build_label"],
                               timeout=15, attempts=1)
                    break
                except Blocked as error:
                    # The launcher can still be cleaning up after the game PID exits.
                    # Only this response proves the helper never pressed Play.
                    if attempt or str(error) != PLAY_UNAVAILABLE:
                        raise
                    self.pid = client_pid()
                    if self.pid:
                        break
            if not self.pid:
                self.pid = self.waits_for(client_pid, "Blockintosh Play did not open the pinned Minecraft client.", seconds=80)
            self.progress = "dispatch"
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
        frame = self.waits_for(visible, "Waiting for Minecraft's visible window.", seconds=45)
        self.progress = "visible-window"
        return frame

    def recovery_witness(self, guard):
        """Check the missing prerequisite without sending input or opening a save."""
        self.pid = client_pid()
        if not self.pid:
            if guard["witness"] != CLIENT_LAUNCH:
                return True
            # A new launcher helper gets one retry against the launch hold it inherited.
            opened_at = guard.get("opened_at")
            return opened_at is not None and int(Path(self.bin).stat().st_mtime) > opened_at
        if self.attached():
            return False
        client = self.client_identity(self.pid)
        if guard["witness"] not in STARTUP_WITNESSES and guard.get("client") in (None, client):
            return False
        with tempfile.TemporaryDirectory(prefix=".readiness-", dir=self.home) as folder:
            self.out = Path(folder)
            try:
                frame = self.frame()
                return bool(worlds_menu(frame) or title_play_button(frame))
            finally:
                self.close_ocr()
                self.out = None

    def recover_capture_stream(self, guard, previous):
        """Perform one bounded restart of an idle background client whose ScreenCaptureKit stream wedged."""
        reason = str((previous.get("result") or {}).get("reason", "")).casefold()
        # A wedged stream at any checkpoint is cured the same way; attached() still protects an open world.
        if CAPTURE_STREAM_ERROR not in reason:
            return False
        pid = client_pid()
        if not pid or previous.get("capture_recovery_pid") == pid:
            return False
        self.pid = pid
        if self.attached():
            return False
        try:
            self.ensure_background()
        except Blocked:
            return False
        previous["capture_recovery_pid"] = pid
        with suppress(ProcessLookupError):
            os.kill(pid, signal.SIGTERM)
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if client_pid() != pid:
                return True
            time.sleep(0.5)
        return False

    def fixture_row(self, frame):
        if not worlds_menu(frame):
            return None
        # The pixel Q can look like O or D to Tesseract. Reject local names
        # whose visible title could match any recognized fixture label.
        aliases = {TITLE.casefold(), "mushroom mac oa", "mushroom mac ofa", "mushroom mac da"}
        rows = [row for row in frame if row["text"].casefold() in aliases]
        if not rows or any(abs(row["x"] - rows[0]["x"]) > .035 or abs(row["y"] - rows[0]["y"]) > .025
                           for row in rows):
            return None
        matches = []
        for path in self.world.parent.glob("*/levelname.txt"):
            name = path.read_text().strip().casefold()
            if any(name.startswith(alias) for alias in aliases):
                matches.append(path.parent)
        if matches != [self.world]:
            return None
        return rows[0]

    def menu_frame(self):
        frame = self.frame()
        if not (exact_label(frame, "Dismiss") or {}).get("title_notice"):
            return frame
        # Only back out of an identified title overlay, once per launch.
        # Always read a fresh menu before choosing a world.
        if self.pid and self.dismissed_for != self.pid and not self.attached():
            self.dismissed_for = self.pid
            self.ui("key", "escape")
        return []

    def enter(self, *, expect_position=True, proof=None):
        def world_row():
            return self.fixture_row(self.frame())

        def ready_menu():
            frame = self.menu_frame()
            row = self.fixture_row(frame)
            play = title_play_button(frame)
            return (row, play) if row or play else None

        frame = self.frame()
        row = self.fixture_row(frame)
        if not row:
            if worlds_menu(frame):
                # Back out to clear a scrolled list before seeking the named row.
                self.ui("key", "escape")
            row, play = self.waits_for(ready_menu, "Minecraft must be on its main menu or local Worlds list.")
            for _ in range(4):
                if row or play["selected"]:
                    break
                self.ui("key", "up")
                row, play = self.waits_for(ready_menu, "Minecraft lost its verified Play button or local Worlds list.")
            if not row:
                if not play["selected"]:
                    raise Blocked("Keyboard navigation could not verify focus on Play.")
                self.ui("key", "enter")
                row = self.waits_for(world_row, "The exact disposable world is absent from the Worlds list.", seconds=12)
        if self.attached():
            raise Blocked("Another world opened before the test started.")
        # Bedrock's focus advances across both the play and edit buttons for
        # each tile. Only Enter on a fresh frame that proves the named tile's
        # play area has the keyboard outline.
        focused = row.get("selected")
        # A different QA world can leave focus to the right of our tile.
        keys = ("tab", "down", "down") + ("right",) * 4 + ("left",) * 6
        for key in keys:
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
        self.open_focused_world()
        self.progress = "fixture-entered"
        if not expect_position:
            return None
        self.publish("starting", "The disposable world is open. Waiting for the rendered coordinate HUD.")
        return self.wait_for_position("No confirmed coordinate HUD in the disposable world.",
                                      seconds=110, proof=proof, allow_loading=True)

    def open_focused_world(self, presses=3, patience=8):
        """Like a player: if Enter did nothing and the tile is still focused, press it again."""
        for press in range(presses):
            try:
                return self.waits_for(self.in_fixture, "The exact disposable save did not open.", seconds=patience)
            except Blocked:
                if press == presses - 1:
                    raise
            row = None
            with suppress(UnreadableFrame):
                row = self.fixture_row(self.frame())
            if not (row and row.get("selected")):
                # The world list is gone: the save is loading, so keep waiting.
                continue
            self.ui("key", "enter")

    def record_save_stall(self, name, packet):
        """Read only the pinned test client while its only world is the disposable fixture."""
        if not self.pid or not self.out:
            return
        with suppress(Blocked, OSError, ValueError, subprocess.SubprocessError):
            if client_pid() != self.pid:
                return
            frame = self.read_fixture(name + "-stall")
            packet["loading"] = bool(exact_label(frame, "Loading"))
            if not packet["loading"] or client_pid() != self.pid or not self.in_fixture():
                return
            packet["threads"] = "unavailable"
            with tempfile.TemporaryDirectory(dir=self.out) as folder:
                raw = Path(folder) / "sample.txt"
                result = subprocess.run(["/usr/bin/sample", str(self.pid), "1", "10", "-file", str(raw)],
                                        capture_output=True, timeout=8)
                if result.returncode or client_pid() != self.pid or not self.in_fixture():
                    return
                # Keep call stacks locally without the process header or loaded image paths.
                _, marker, rest = raw.read_text(errors="replace").partition("Call graph:")
                graph = rest.partition("Binary Images:")[0].strip()
                if marker and graph:
                    with tempfile.NamedTemporaryFile(mode="w", dir=folder, delete=False) as trace:
                        trace.write(marker + "\n" + graph + "\n")
                    os.replace(trace.name, self.out / (name + "-threads.txt"))
                    packet["threads"] = "captured"

    def restart_wedged_client(self, packet):
        """Like a player: a client stuck on Loading for 50 seconds gets force-quit so the next run starts fresh."""
        if not packet.get("loading"):
            return
        with suppress(Blocked, OSError, ValueError, subprocess.SubprocessError, ProcessLookupError):
            if self.pid and client_pid() == self.pid and self.attached() == {self.world}:
                os.kill(self.pid, signal.SIGTERM)
                packet["restarted"] = True

    def wait_for_save_close(self):
        self.save_count += 1
        name = f"save-{self.save_count}"
        start = time.monotonic()
        packet = {"after_enter": utc(), "timeline": []}

        def closed():
            worlds = self.attached()
            if worlds - {self.world}:
                raise OtherWorldOpen("A different local world is open. Waiting for the player to leave it.")
            packet["timeline"].append({"elapsed_ms": round((time.monotonic() - start) * 1000),
                                       "attached": bool(worlds)})
            return not worlds

        timeout = "The disposable save did not close."
        try:
            self.waits_for(closed, timeout, seconds=50)
        except Blocked as error:
            if str(error) == timeout:
                self.record_save_stall(name, packet)
                self.restart_wedged_client(packet)
            raise
        finally:
            if self.out:
                with suppress(OSError):
                    write_json(self.out / (name + ".json"), packet)

    def save(self):
        if not self.in_fixture():
            raise Blocked("Cannot save without the disposable world open.")
        frame = self.frame()
        if exact_label(frame, "Loading"):
            def ready_to_save():
                current = self.read_fixture()
                if position(current) or exact_label(current, "Crafting") or exact_label(current, "Save & Quit"):
                    return current

            try:
                frame = self.waits_for(ready_to_save, "Minecraft remained on the Loading dialog before Save & Quit.",
                                       seconds=25)
            except Blocked:
                # Same rule as a stall after Save & Quit: a client stuck on Loading gets force-quit.
                self.restart_wedged_client({"loading": True})
                raise
        if exact_label(frame, "Crafting"):
            self.ui("key", self.config.get("inventory_key", "c"))
            self.wait_for_position("The inventory did not close.", seconds=25)
        # A background Escape can be dropped (for example while the companion fills the
        # view). Press again only while the frame still shows gameplay: a second Escape
        # on the pause menu would close it.
        for attempt in range(3):
            if exact_label(frame, "Save & Quit"):
                break
            self.ui("key", "escape")
            try:
                self.waits_for(lambda: exact_label(self.read_fixture(), "Save & Quit"), "", seconds=10)
                break
            except Blocked as error:
                if str(error):
                    raise
                frame = self.read_fixture()
                if attempt == 2 or not position(frame):
                    raise Blocked("Save & Quit was not visible.")
        else:
            raise Blocked("Save & Quit was not visible.")
        def focused(proof=None):
            return selected(self.read_fixture(proof), "Save & Quit")

        def settled(proof=None):
            # The highlight redraws a moment after each key. Pressing again on a stale
            # frame walks focus past Save & Quit, so give each key a bounded chance to land.
            try:
                self.waits_for(lambda: focused(proof), "", seconds=4)
            except Blocked as error:
                if str(error):
                    raise
                return False
            return True

        for key in ("down", "down", "down", "down", "down", "down"):
            if focused():
                break
            self.ui("key", key)
            if settled():
                break
        if not settled("save-menu"):
            raise Blocked("Keyboard navigation could not verify focus on Save & Quit.")
        self.ui("key", "enter")
        self.wait_for_save_close()
        def at_menu():
            if client_pid() != self.pid:
                # Like a player: if the game closed itself after the save, open it again.
                # The world already saved, and the old input pipe died with the old Wine session.
                self.close_keys()
                self.close_ocr()
                self.connect()
            frame = self.frame()
            return title_play_button(frame) or worlds_menu(frame)

        self.waits_for(at_menu, "Minecraft did not return to the menu.", seconds=50)
        self.progress = "save-closed"
        saved_packs = fixture_pack_lists(self.world)
        if self.fixture_packs is not None and not same_pack_stack(saved_packs, self.fixture_packs):
            if self.out:
                with suppress(OSError):
                    write_json(self.out / "pack-lists.json", {"staged": self.fixture_packs, "saved": saved_packs})
            raise Blocked("The retail client saved different pack references than the staged fixture.")
        self.publish("starting", "The disposable world saved and returned to the menu.", verified_progress=True)

    def prepare_fixture(self, archive):
        self.connect()

        def ready_for_reset():
            worlds = self.attached()
            if worlds - {self.world}:
                raise OtherWorldOpen("A different local world is open. Waiting for the player to leave it.")
            if worlds:
                return True
            frame = self.menu_frame()
            return worlds_menu(frame) or title_play_button(frame)

        self.waits_for(ready_for_reset, "Waiting for the local Worlds list or title menu to be available.", seconds=40)
        if self.in_fixture():
            self.save()
        if self.attached():
            raise Blocked("A world opened before the fixture reset.")
        previous_packs = fixture_pack_lists(self.world)
        if self.world.exists():
            reset_world(archive, self.world)
        else:
            stage_world(archive, self.world)
        self.fixture_packs = fixture_pack_lists(self.world)
        if self.pid and previous_packs != self.fixture_packs:
            # Bedrock caches the previous add-on stack for this world folder.
            # The input pipe belongs to this Wine session and closes with it.
            self.close_keys()
            self.ensure_background()
            if self.attached():
                raise OtherWorldOpen("A world opened before switching the QA fixture packs.")
            old_pid = self.pid
            with suppress(ProcessLookupError):
                os.kill(old_pid, signal.SIGTERM)
            self.waits_for(lambda: client_pid() != old_pid,
                           "The idle retail client did not close for the fixture pack change.", seconds=18)
            self.connect()
            self.waits_for(ready_for_reset, "Waiting for the restarted retail client to reach its menu.", seconds=55)
        self.progress = "fixture-staged"

    def exercise(self):
        self.prepare_fixture(Path(self.config["fixture"]))
        first = self.enter()
        self.publish("playing", "Retail Bedrock rendered the coordinate HUD in the disposable Mushroom world.",
                     verified_progress=True)
        moved = first
        for key in ("w", "d", "s", "a"):
            if not self.in_fixture():
                raise Blocked("The disposable QA save closed before movement.")
            self.ui("key", key)
            time.sleep(0.5)
            moved = self.wait_for_position("Could not confirm the coordinates after keyboard movement.",
                                           seconds=10, proof="movement")
            if moved != first:
                break
        if moved == first:
            raise Blocked("Keyboard movement did not change the rendered coordinates.")
        self.publish("playing", "Retail Bedrock movement changed the rendered coordinates.", verified_progress=True)
        inventory_key = self.config.get("inventory_key", "c")
        self.ui("key", inventory_key)
        self.waits_for(lambda: exact_label(self.read_fixture("inventory"), "Crafting"),
                       "The Survival inventory did not open.", seconds=35)
        self.ui("key", inventory_key)
        moved = self.wait_for_position("The inventory did not return to gameplay.", seconds=30, proof="played")
        self.publish("playing", "Native movement and Survival inventory verified. Saving the disposable world.",
                     verified_progress=True)
        self.save()
        restored = self.enter(proof="reopened")
        if restored != moved:
            raise Blocked(f"The reopened position {restored} differed from the last played position {moved}.")
        self.publish("playing", "The reopened world kept the last played position.", verified_progress=True)
        self.save()
        return {"start_position": first, "played_position": moved, "reopened_position": restored,
                "verified": ["native movement", "Survival inventory", "save and quit", "reopen and retained position"]}


def tick(home):
    session = Session(home, read_json(home / "config.json"))
    if (home / "paused").exists():
        session.publish("paused", "The Mac Bedrock runner is paused.")
        return
    rotation = home / "rotation.json"
    previous = read_json(rotation)
    locked = console_locked()
    if locked:
        if not previous.get("desktop_locked"):
            previous["desktop_locked"] = True
            write_json(rotation, previous)
        session.publish("blocked", "The Mac desktop is locked.", waiting_for="Mac desktop unlock")
        return
    if locked is False and previous.pop("desktop_locked", False):
        guard = previous.get("retry_guard") or {}
        if guard.get("witness") in STARTUP_WITNESSES:
            previous.update(failures=0, retry_at=0, retry_guard={}, failed_checkpoints={})
        write_json(rotation, previous)
    try:
        grants = executable(session.bin, "permissions").split()
    except (Blocked, OSError, subprocess.SubprocessError) as error:
        session.publish("blocked", f"The Mushroom Mac QA permission check failed. {str(error)[:240]}")
        return
    if len(grants) != 2 or any(value not in ("true", "false") for value in grants):
        session.publish("blocked", "The Mushroom Mac QA permission check returned an unexpected response.")
        return
    access, capture = grants
    missing = []
    # Only launching Blockintosh needs Accessibility. A running game receives Win32 keys directly.
    if access == "false":
        try:
            if client_pid() is None:
                missing.append("Accessibility")
        except (Blocked, OSError, subprocess.SubprocessError) as error:
            session.publish("blocked", f"Could not check for a running Minecraft client. {str(error)[:240]}")
            return
    if capture == "false":
        missing.append("Screen & System Audio Recording")
    if missing:
        session.publish("blocked", f"Enable {' and '.join(missing)} for the Mushroom Mac QA helper.")
        return
    now = time.time()
    guard = previous.get("retry_guard") or {}
    if guard.get("attempts", 0) >= RETRY_LIMIT:
        if now >= guard.get("probe_at", 0):
            try:
                ready = session.recovery_witness(guard)
            except (Blocked, OSError, ValueError, subprocess.SubprocessError):
                ready = False
            if not ready:
                try:
                    ready = session.recover_capture_stream(guard, previous)
                except (Blocked, OSError, ValueError, subprocess.SubprocessError):
                    ready = False
            if ready:
                previous.pop("retry_guard", None)
                previous.pop("failed_checkpoints", None)
                previous.update(failures=0, retry_at=0)
                guard = {}
            else:
                guard["probe_at"] = now + RECOVERY_PROBE_SECONDS
            write_json(rotation, previous)
        if guard:
            result = previous["result"]
            session.run = result["run"]
            session.publish("blocked", f'Stopped after {guard["attempts"]} attempts at the same checkpoint. {result["reason"]}',
                            scenario=result["scenario"],
                            retry_guard=guard, waiting_for="Verified readiness or a changed test client")
            return
    if now < previous.get("retry_at", 0):
        result = previous["result"]
        session.run = result["run"]
        session.publish(result["status"], result["reason"], scenario=result["scenario"], retry_at=previous["retry_at"],
                        **({"assignment_id": result["assignment_id"]} if "assignment_id" in result else {}))
        return
    preflight = previous.get("preflight")
    managed = bool(session.config.get("scenario_fixtures"))
    history = trail_history(previous, session.config, session.revision, now)
    identity = None
    if managed:
        try:
            pid = client_pid()
            if pid is not None:
                identity = session.client_identity(pid)
            if identity is not None and preflight == identity:
                session.assignment = pending_assignment(home, session.config["scenario_fixtures"])
                if session.assignment is None:
                    session.assignment = generated_trail(session.config["scenario_fixtures"], history)
                if session.assignment is None:
                    reason = ("All six trail routes played recently. Ready for a shared QA assignment."
                              if TRAIL in session.config["scenario_fixtures"] else
                              "Retail client ready for a shared QA assignment.")
                    session.publish("awaiting_work", reason)
                    return
        except (Blocked, OSError, ValueError, subprocess.SubprocessError, sqlite3.Error) as error:
            session.publish("blocked", f"Retail assignment preflight could not finish. {error}")
            return
    session.run = datetime.now(timezone.utc).strftime("mac-bedrock-%Y%m%dT%H%M%S%fZ")
    session.out = home / "evidence" / session.run
    session.out.mkdir(parents=True)
    if session.assignment and session.assignment.id:
        (home / "assignments").mkdir(exist_ok=True)
        write_json(home / "assignments" / f"{session.assignment.id}.json", {"run": session.run})
    status = "blocked"
    detail = {}
    failure_witness = None
    try:
        session.publish("starting", "Opening the disposable Mushroom QA save.")
        if session.assignment:
            detail = exercise_adoption(session, session.assignment)
            status, reason = "passed", ("Retail adoption, care, three native trail legs, and the same Mushroom verified after reopening."
                                         if session.assignment.adapter == TRAIL else
                                         "Retail sleep adoption, one meal, and the same healed Mushroom verified after reopen.")
        else:
            detail = session.exercise()
            status, reason = "passed", "Retail Survival movement, inventory, and saved position verified after reopen."
        # Changing fixture packs restarts Bedrock. A verified scenario proves
        # that replacement is ready too. An unrelated restart still has to pass
        # the local movement, inventory and save check before any assignment.
        if managed and session.pid:
            preflight = session.client_identity(session.pid)
    except OtherWorldOpen:
        with suppress(OSError):
            session.out.rmdir()
        session.publish("blocked", "Another Bedrock world is open. QA retries after you return to the menu.")
        return
    except (Blocked, OSError, ValueError, subprocess.SubprocessError) as error:
        if isinstance(error, GameplayFailure):
            status = "failed"
            if error.invariant:
                detail["mushroom_invariant"] = error.invariant
        reason = str(error)[:240]
        failure_witness = session.progress
        if session.pid:
            with suppress(Blocked, OSError, ValueError, subprocess.SubprocessError):
                if session.in_fixture():
                    session.read_fixture("failure")
                    session.save()
    finally:
        session.close_keys()
        session.close_ocr()
    failures = previous.get("failures", 0) + 1 if status == "blocked" else 0
    retry = time.time() + (min(600, 25 * 2 ** min(failures, 5)) if failures else (15 if managed else 120))
    assignment = session.assignment
    retry_guard = {}
    failed_checkpoints = {}
    if status == "blocked":
        # A new scenario or random seed cannot repair an unavailable client.
        context = None if failure_witness in STARTUP_WITNESSES else (
            assignment.adapter if assignment else "local-preflight")
        same_previous = (
            guard.get("witness") == failure_witness and guard.get("context") == context
            and guard.get("client") == identity)
        failed_checkpoints = previous.get("failed_checkpoints") or {}
        key = json.dumps([identity, context, failure_witness], separators=(",", ":"))
        attempts = failed_checkpoints.pop(key, guard.get("attempts", 0) if same_previous else 0) + 1
        failed_checkpoints[key] = attempts
        failed_checkpoints = dict(list(failed_checkpoints.items())[-32:])
        retry_guard = {"witness": failure_witness, "context": context, "client": identity,
                       "attempts": attempts, "probe_at": retry}
        if retry_guard["attempts"] >= RETRY_LIMIT:
            retry_guard["opened_at"] = int(now)
            detail["retry_guard"] = retry_guard
            if failure_witness in STARTUP_WITNESSES:
                detail["failure_scope"] = "rig"
    result = dict(status=status, reason=reason, run=session.run, scenario=assignment.title if assignment else SCENARIO,
                  observed_at=utc(), client=session.config["client"],
                  fixture_sha256=assignment.sha256 if assignment else session.config["fixture_sha256"],
                  input="Window-targeted Win32 keyboard messages while the Mac game is in the background",
                  route="local Worlds", **(assignment.metadata if assignment else {}), **detail)
    if session.revision:
        result['revision'] = session.revision
    write_json(session.out / "mac-bedrock-result.json", result)
    if assignment and assignment.draw and status in ("passed", "failed"):
        history["played"][str(assignment.seed)] = time.time()
    write_json(rotation, dict(failures=failures, retry_at=retry, result=result, preflight=preflight,
                              trail_history=history, retry_guard=retry_guard, failed_checkpoints=failed_checkpoints))
    session.publish(status, reason, retry_at=retry, **({"retry_guard": retry_guard}
                    if retry_guard.get("attempts", 0) >= RETRY_LIMIT else {}))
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
