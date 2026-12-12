"""Run a real Switch Realm smoke test over the controller and capture rig."""

import argparse
import http.client
import os
import shutil
import signal
import socket
from collections import Counter
import ipaddress
from contextlib import contextmanager
import json
from pathlib import Path
import re
import select
import subprocess
import sys
import time
import urllib.request

from switch_checkpoint import publish
from switch_rig import Capture, Controller, rig_lock


class Blocked(RuntimeError):
    """The client could not reach the requested test state."""


class RigBlocked(Blocked):
    """A shared console problem unrelated to the selected test case."""


class ScreenTimeout(Blocked):
    def __init__(self, description, screen):
        super().__init__(f"Timed out waiting for {description}")
        self.screen = screen


def plain(value):
    return " ".join(re.findall(r"[a-z0-9.]+", value.lower()))


def near(actual, expected):
    if actual == expected:
        return True
    if len(expected) < 4 or any(character.isdigit() for character in expected):
        return False
    # The rendered Minecraft font can produce a single wrong glyph in OCR.
    if len(actual) == len(expected):
        return sum(a != b for a, b in zip(actual, expected)) <= 1
    if abs(len(actual) - len(expected)) != 1:
        return False
    longer, shorter = sorted((actual, expected), key=len, reverse=True)
    return any(longer[:i] + longer[i + 1:] == shorter for i in range(len(longer)))


def contains(screen, value):
    expected = plain(value).split()
    for line in screen.splitlines():
        actual = plain(line).split()
        for offset in range(len(actual) - len(expected) + 1):
            if all(near(a, b) for a, b in zip(actual[offset:], expected)):
                return True
    return False


def matches_world(screen, world):
    return any(plain(line) == plain(world) for line in screen.splitlines())


def matches_smoke_world(screen, world):
    expected = plain(world).split()
    for line in screen.splitlines():
        actual = plain(line).split()
        if len(actual) != len(expected):
            continue
        # Version tokens always match literally. Tolerate OCR substitutions only in labels.
        if all(near(a, b) or (
            len(a) == len(b) and len(b) >= 6 and not any(ch.isdigit() for ch in b)
            and sum(left != right for left, right in zip(a, b)) <= 2
        ) for a, b in zip(actual, expected)):
            return True
    return False


def needs_controller(screen):
    return contains(screen, "controller required") and contains(screen, "Pro Controller")


def is_grip_order(screen):
    return contains(screen, "ready") and (
        contains(screen, "on the controller") or contains(screen, "Controller Not Connecting")
    )


def is_title(screen):
    return all(contains(screen, label) for label in ("Play", "Settings", "Dressing"))


def has_tabs(screen):
    return (contains(screen, "Worlds") and (contains(screen, "Servers") or contains(screen, "Play"))
            and any(contains(screen, label) for label in ("Realms", "Reains")))


def has_quit(screen):
    return any(contains(screen, label) for label in (
        "Save Quit", "Save 4 Quit", "Save Duif", "Save Dult",
    ))


def has_realm_play(screen):
    # The Play heading renders before the Realm's Play button is ready.
    return sum(plain(line) == "play" for line in screen.splitlines()) >= 2


def has_hud(screen):
    return contains(screen, "Inventory") and (
        contains(screen, "Position") or contains(screen, "Crafting")
    )


def inventory_open(screen):
    # The small Crafting title can disappear from retail HDMI text. The
    # equipment tab and the full item controls also identify the player grid.
    if contains(screen, "Equipment") and item_controls(screen):
        return True
    return contains(screen, "Crafting") and (
        any(contains(screen, label) for label in ("Recipe Book", "All recipes"))
        or all(contains(screen, label) for label in ("Equipment", "Exit"))
    )


def item_controls(screen):
    return all(contains(screen, label) for label in ("Take Half", "Quick Move", "Exit"))


def container_inventory_open(screen):
    return contains(screen, "Inventory") and item_controls(screen)


def player_died(screen):
    return contains(screen, "You Died") and contains(screen, "Respawn")


def switch_home(screen):
    return contains(screen, "Close Software") and contains(screen, "Minecraft for Nintendo Switch")


def browsing_switch_home(screen):
    clock = re.search(r"(?im)^\s*(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[ap]m)?\b", screen)
    toolbar = (contains(screen, "System Settings") or contains(screen, "Nintendo Switch Online")
               or contains(screen, "All Software"))
    software_row = contains(screen, "Options") and (contains(screen, "Start") or contains(screen, "Continue"))
    return bool(clock) and (toolbar or software_row or (matches_world(screen, "Online") and contains(screen, "Playing")))


def local_worlds(screen):
    return all(contains(screen, label) for label in ("Play", "Worlds")) and (
        contains(screen, "Create new world") or (has_tabs(screen) and contains(screen, "LAN world"))
    )


def user_picker(screen):
    return contains(screen, "Who is using the software")


def nethernet_disconnect(screen):
    if not (contains(screen, "Multiplayer Connection Failed") and contains(screen, "Back to menu")):
        return False
    # On a dimmed dock the explanation can be unreadable while the quoted
    # help code and both buttons are still clear.
    return (contains(screen, "NetherNet") or contains(screen, "connection to multiplayer services")
            or ('"Door"' in screen and contains(screen, "Show details")))


def lan_disconnect_code(screen):
    if contains(screen, "Back to menu"):
        if contains(screen, "authenticate to Microsoft services") and contains(screen, "Guardian"):
            return "guardian"
        if contains(screen, "Connection timed out.") and contains(screen, "for Kelp for more information"):
            return "kelp"
        if contains(screen, "Disconnected from Server") and contains(screen, "Terracotta"):
            return "terracotta"
        if contains(screen, "An error has occurred") and contains(screen, 'for "Boat" for more information'):
            return "boat"
    return None


def eshop_unavailable(screen):
    return all(contains(screen, label) for label in (
        "Error Code: 2622-1502", "Some Nintendo eShop services are currently",
        "unavailable", "Close", "Details",
    ))


def save_space_warning(screen):
    message = " ".join(screen.split())
    return (contains(message, "Save data cannot be created")
            and contains(message, "free space") and contains(message, "system memory"))


def require_save_space(screen):
    if save_space_warning(screen):
        amount = re.search(r"free up (\d+(?:[.,]\d+)?\s*[kmg]b)\b", " ".join(screen.split()), re.I)
        needed = " at least " + amount[1] if amount else " space"
        raise RigBlocked(f"Switch cannot create save data. Free{needed} in system memory and return to Minecraft.")
    return screen


def classify_screen(screen, name=""):
    if save_space_warning(screen):
        return "save_space"
    if eshop_unavailable(screen):
        return "eshop_unavailable"
    if needs_controller(screen) or is_grip_order(screen):
        return "controller"
    if name == "player-died" or player_died(screen):
        return "dead"
    if nethernet_disconnect(screen) or lan_disconnect_code(screen) or any(
            contains(screen, label) for label in ("Disconnected from host", "Disconnected from Server")):
        return "disconnected"
    if any(contains(screen, label) for label in ("Connecting to multiplayer game", "Loading resources", "Locating server", "Generating World")):
        return "joining"
    if user_picker(screen):
        return "user_picker"
    if switch_home(screen):
        return "home"
    if contains(screen, "Minecraft for Nintendo Switch") and contains(screen, "Start"):
        return "minecraft_closed"
    if has_tabs(screen) or local_worlds(screen) or is_title(screen) or has_quit(screen):
        return "menu"
    if name.startswith("inventory-") or (name.startswith("y-") and contains(screen, "All recipes")):
        return "play"
    if has_hud(screen) or inventory_open(screen) or container_inventory_open(screen) or contains(screen, "All recipes"):
        return "in_game"
    if browsing_switch_home(screen):
        return "home_browse"
    return "unverified"


def publish_observation(directory, report, pid, observation, observed_at, receipt=None):
    """Publish fresh evidence from the lock holder without OCR text or account data."""
    if report.get("platform") != "Nintendo Switch" or report.get("status") != "running":
        return
    if receipt is None:
        receipt = Path.home() / "Library/Application Support/MushroomQA/switch-session.json"
    data = {
        "pid": pid, "run": directory.name, "platform": "Nintendo Switch",
        "scenario": report.get("scenario") or (
            "Verify Switch Realm join, inventory and rejoin" if report.get("route") == "Realms" else ""
        ),
        "observation": observation, "observed_at": observed_at,
    }
    if report.get("campaign_progress") is not None:
        data["campaign_progress"] = report["campaign_progress"]
    tmp = receipt.with_name(f".{receipt.name}.{pid}")
    try:
        tmp.write_text(json.dumps(data) + "\n")
        tmp.chmod(0o600)
        tmp.replace(receipt)
    finally:
        tmp.unlink(missing_ok=True)


def publish_live(directory, report, pid, receipt=None):
    for step in reversed(report.get("steps", [])):
        screen = step.get("screen", "")
        if not screen or not step.get("image"):
            continue
        frame = directory / Path(step["image"]).name
        if frame.is_file():
            publish_observation(directory, report, pid, classify_screen(screen, step.get("name", "")),
                                frame.stat().st_mtime, receipt)
            return


_OCR_TIMEOUT = 8
_OCR_STARTUP_TIMEOUT = 18


@contextmanager
def screen_reader(executable, *, detailed=False, alternate=None):
    def start(command):
        return subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

    def stop(process):
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        process.stdin.close()
        process.stdout.close()

    command = executable
    process = start(command)
    answered = False

    def recognize(path, *, refresh=None):
        nonlocal process, command, answered
        latest_error = None
        for attempt in range(2):
            try:
                process.stdin.write(f"{path.resolve()}\n")
                process.stdin.flush()
                # Vision initializes lazily, so the first frame can cost more than a warm read.
                timeout = _OCR_TIMEOUT if answered else _OCR_STARTUP_TIMEOUT
                if not select.select([process.stdout], [], [], timeout)[0]:
                    raise TimeoutError("the reader did not respond")
                line = process.stdout.readline()
                if not line:
                    raise EOFError("the reader exited")
                result = json.loads(line)
                answered = True
                return result if detailed else "\n".join(result)
            except (OSError, EOFError, ValueError) as error:
                latest_error = error
                if attempt == 0:
                    stop(process)
                    if alternate is not None:
                        command = alternate if command == executable else executable
                    process = start(command)
                    answered = False
                    if refresh is not None:
                        refresh()
        raise Blocked(f"The screen reader did not respond after restart: {latest_error}") from latest_error

    try:
        yield recognize
    finally:
        stop(process)


class Smoke:
    def __init__(self, args, control, capture, directory, ocr, report):
        self.args = args
        self.control = control
        self.capture = capture
        self.directory = directory
        self.ocr = ocr
        self.report = report
        self.current = directory / "latest.jpg"
        self.report_path = directory / "report.json"
        self.last_observation = (None, 0)

    def screen(self):
        for attempt in range(2):
            self.capture.frame(self.current)
            response = self.ocr(self.current)
            observation = classify_screen(response)
            if observation == "save_space":
                self.observe(observation)
                require_save_space(response)
            if not all(contains(response, label) for label in ("Sleep Mode", "Airplane Mode")):
                self.observe(observation)
                return response
            # The quick menu overlays Minecraft text. A would select Sleep Mode.
            if attempt == 0:
                self.control.press("b")
        raise Blocked("Nintendo Switch quick menu stayed open after Back")

    def observe(self, observation):
        if not self.report.get("status") == "running" or not self.current.is_file():
            return
        observed_at = self.current.stat().st_mtime
        previous, last_at = self.last_observation
        if previous == observation and observed_at - last_at < 2:
            return
        self.last_observation = observation, observed_at
        try:
            publish_observation(self.directory, self.report, os.getpid(), observation, observed_at)
        except OSError:
            pass  # Local evidence is still available if the dashboard receipt cannot be written.

    def gameplay_screen(self, *, allow_death=False):
        response = self.screen()
        if needs_controller(response) or is_grip_order(response):
            response = self.recover_controller(response)
        if player_died(response) and not allow_death:
            self.record("player-died", response)
            raise Blocked("The test player died. Check the fixture spawn and difficulty.")
        return response

    def recover_controller(self, response):
        self.record("controller-reassignment", response)
        for _ in range(8):
            if needs_controller(response):
                self.control.press("a")
            elif is_grip_order(response):
                self.control.press("l", "r")
                self.control.press("a")
            time.sleep(.8)
            response = self.screen()
            if classify_screen(response) in {"menu", "in_game", "joining", "dead", "disconnected",
                                             "eshop_unavailable"}:
                self.record("controller-reassigned", response)
                return response
        self.record("controller-reassignment-blocked", response)
        raise Blocked("Minecraft did not restore its controller assignment after reconnecting")

    def record(self, state, response):
        name = f"{len(self.report['steps']) + 1:02}-{state}"
        if self.current.is_file():
            shutil.copy2(self.current, self.directory / (name + ".jpg"))
        self.report["steps"].append({
            "name": state, "seconds": round(time.monotonic() - self.report["started"], 2),
            "screen": response, "image": name + ".jpg",
        })
        self.save()
        print(state, flush=True)

    def save(self):
        data = {key: value for key, value in self.report.items() if key != "started"}
        self.report_path.write_text(json.dumps(data, indent=2) + "\n")
        try:
            publish_live(self.directory, data, os.getpid())
        except OSError:
            # The live dashboard is optional. The native evidence is already saved.
            pass

    def wait(self, predicate, seconds, description, *, allow_death=False):
        deadline = time.monotonic() + seconds
        response = ""
        while time.monotonic() < deadline:
            response = self.gameplay_screen(allow_death=True) if allow_death else self.gameplay_screen()
            if predicate(response):
                return response
            time.sleep(.35)
        self.record("timeout", response)
        raise ScreenTimeout(description, response)

    def open_play(self):
        response = self.wait(lambda s: contains(s, "Minecraft") or has_tabs(s) or is_title(s),
                             25, "Minecraft on HOME or title")
        if contains(response, "Nintendo Switch") or contains(response, "Close Software"):
            if not contains(response, "Minecraft for Nintendo Switch"):
                raise Blocked("Select the Minecraft tile on the Switch HOME menu")
            self.control.press("a")
        presses = Counter()
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            response = self.gameplay_screen()
            if is_title(response):
                if self.args.account and not (
                    matches_world(response, self.args.account) if self.args.disposable
                    else any(contains(response, value) for value in (self.args.account, *self.args.account_ocr))
                ):
                    time.sleep(.5)
                    continue
                versions = re.findall(r"(?im)^[vo0]?([0-9]+(?:[.,][0-9]+)+)\s*$", response)
                if versions:
                    self.report["observed_client_version"] = versions[-1].replace(",", ".")
                self.record("client-title", response)
                self.control.press("a")
                return self.wait(has_tabs, 45, "Minecraft Play tabs")
            if contains(response, "Who is using the software"):
                raise Blocked("Launch Minecraft once under the intended Switch profile")
            if has_tabs(response):
                if self.args.from_play_tabs:
                    return response
                if presses["tabs"] < 3:
                    self.control.press("b")
                    presses["tabs"] += 1
            time.sleep(1.1)
        self.record("title-unavailable", response)
        raise Blocked("Minecraft did not reach the title with the expected account")

    def enter(self, play_tabs, iteration):
        # Play opens on Worlds. After leaving a Realm, Worlds receives focus.
        if not has_tabs(play_tabs):
            raise Blocked("Minecraft Play tabs are unavailable")
        if not contains(play_tabs, "About this Realm"):
            self.control.press("left")
            self.control.press("left")
            self.control.press("right")
            self.control.press("a")
        response = self.wait(
            lambda s: (matches_world(s, self.args.world) if self.args.disposable else
                       matches_smoke_world(s, self.args.world) or
                       any(matches_world(s, label) for label in self.args.world_ocr))
            and contains(s, "Hub")
            and has_realm_play(s)
            and (matches_world(s, self.args.realm) if self.args.disposable
                 else contains(s, self.args.realm)),
            60, f"the exact Realm and world {self.args.realm} / {self.args.world}",
        )
        self.record(f"realm-target-{iteration}", response)
        self.control.press("down")
        self.control.press("right")
        self.control.press("a")
        deadline = time.monotonic() + self.args.join_timeout
        downloads = 0
        response = ""
        while time.monotonic() < deadline:
            response = self.gameplay_screen()
            if has_hud(response):
                self.record(f"joined-{iteration}", response)
                return response
            if contains(response, "Everything") and contains(response, "Leave") and contains(response, "Resource"):
                if downloads == 0:
                    self.record(f"required-pack-{iteration}", response)
                    self.control.press("a")
                    downloads += 1
            if any(contains(response, error) for error in (
                "Unable to connect to world", "Disconnected from Server",
                "Outdated client", "Outdated server",
            )):
                break
            time.sleep(1)
        self.record(f"join-blocked-{iteration}", response)
        raise Blocked(f"Realm join {iteration} never reached the game HUD")

    def verify_inventory(self, iteration):
        self.control.press("x")
        response = self.wait(
            inventory_open, 9, "the opened inventory",
        )
        self.record(f"inventory-{iteration}", response)
        if not has_hud(self.close_inventory(response)):
            raise Blocked("Inventory opened, but the game HUD did not return")

    def close_inventory(self, screen):
        for _ in range(3):
            if inventory_open(screen) or container_inventory_open(screen):
                self.control.press("b", duration=.26)
            deadline = time.monotonic() + 2
            while time.monotonic() < deadline:
                screen = self.gameplay_screen()
                if (has_hud(screen) or has_quit(screen) or local_worlds(screen)) and not (
                        inventory_open(screen) or container_inventory_open(screen)):
                    return screen
                time.sleep(.3)
        self.record("inventory-exit-unverified", screen)
        raise Blocked("Controller could not verify exit from the inventory")

    def verify_guide(self, iteration):
        # The fixture login is staged facing empty space with only the guide in slot 1.
        self.control.press("r")
        self.control.press("l")
        response = self.wait(
            lambda s: contains(s, "Field Guide"), 8, "Field Guide selected in the fixture",
        )
        self.record(f"field-guide-held-{iteration}", response)
        self.control.press("use")
        try:
            response = self.wait(lambda s: contains(s, self.args.guide_text),
                                 12, f"the open guide showing {self.args.guide_text}")
        except Blocked as error:
            raise AssertionError("Use input did not show the expected Field Guide text") from error
        self.record(f"field-guide-opened-{iteration}", response)
        self.control.press("b")
        self.wait(has_hud, 9, "game HUD after closing the Field Guide")

    def leave(self, iteration):
        self.control.press("plus")
        self.wait(lambda s: contains(s, "Resume Game") and has_quit(s),
                  12, "Realm pause menu")
        for _ in range(3):
            self.control.press("down")
        response = self.wait(lambda s: has_quit(s) and contains(s, "Hub"),
                             8, "Realm exit menu")
        self.record(f"leaving-{iteration}", response)
        self.control.press("a")
        response = self.wait(has_tabs, 60, "Play tabs after leaving the Realm")
        self.record(f"left-{iteration}", response)
        return response


def controller_status(host):
    address = socket.gethostbyname(host)
    if not ipaddress.IPv4Address(address).is_private:
        raise Blocked("Use the local address of the Switch QA controller")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(f"http://{address}/api/status", timeout=4) as response:
        return json.load(response)


def wait_for_controller(host, *, stable_samples=1):
    deadline = time.monotonic() + 35
    last_status_error = None
    consecutive = 0
    while time.monotonic() < deadline:
        try:
            status = controller_status(host)
        except (OSError, http.client.HTTPException, ValueError) as error:
            last_status_error = error
            consecutive = 0
        else:
            last_status_error = None
            if (status.get("controller_slot_2_connected")
                    and status.get("usb_connected")
                    and status.get("dual_usb_secondary_report_mode_30")
                    and status.get("usb_reports_per_second", 0) > 0):
                consecutive += 1
                if consecutive >= stable_samples:
                    return
            else:
                consecutive = 0
        time.sleep(.7)
    if last_status_error:
        raise Blocked(f"Could not read the ESP32 status while attaching slot 2: {last_status_error}")
    raise Blocked("The Switch did not finish the USB handshake for ESP32 slot 2")


def preflight(host):
    for attempt in range(3):
        try:
            status = controller_status(host)
        except (OSError, http.client.HTTPException, ValueError) as error:
            if attempt == 2:
                raise Blocked(f"Could not read the ESP32 preflight status after three attempts: {error}") from error
            time.sleep(.75)
            continue
        if not status.get("wifi_connected"):
            raise Blocked("The ESP32 is reachable but has not joined Wi-Fi")
        if status.get("controller_client_connected"):
            raise Blocked("The ESP32 is already serving another controller session")
        return


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--controller-host", required=True)
    parser.add_argument("--capture-host", required=True)
    parser.add_argument("--realm", required=True)
    parser.add_argument("--world", required=True)
    parser.add_argument("--account")
    parser.add_argument("--from-play-tabs", action="store_true",
                        help="Resume a basic smoke check from the open Play menu")
    parser.add_argument("--world-ocr", action="append", default=[],
                        help="Previously reviewed OCR spelling of the exact world label")
    parser.add_argument("--account-ocr", action="append", default=[],
                        help="Previously reviewed OCR spelling of the account")
    parser.add_argument("--joins", type=int, choices=(1, 2), default=2)
    parser.add_argument("--join-timeout", type=int, default=260)
    parser.add_argument("--report-dir", type=Path, required=True)
    parser.add_argument("--disposable", action="store_true")
    parser.add_argument("--guide-text", help="Expected text unique to the prepared Field Guide screen")
    args = parser.parse_args()
    if not plain(args.realm) or not plain(args.world):
        parser.error("--realm and --world must contain visible text")
    if args.disposable and (args.world_ocr or args.account_ocr):
        parser.error("A disposable fixture requires exact world and account labels")
    if args.guide_text and (not args.disposable or not args.account):
        parser.error("--guide-text requires --disposable and an explicit QA --account")
    if args.from_play_tabs and (args.account or args.disposable):
        parser.error("--from-play-tabs skips account verification")
    if args.join_timeout < 15:
        parser.error("--join-timeout must be at least 15 seconds")
    args.report_dir.mkdir(parents=True, exist_ok=False)
    report = {
        "platform": "Nintendo Switch", "route": "Realms", "input": "ESP32 Wi-Fi to dock USB",
        "realm": args.realm, "world": args.world, "account": args.account,
        "disposable": args.disposable,
        "expected_guide_text": args.guide_text, "steps": [], "started": time.monotonic(),
        "status": "running",
    }
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        with rig_lock():
            preflight(args.controller_host)
            ocr = ["swift", str(Path(__file__).resolve().with_name("read-screen.swift"))]
            with Capture(args.capture_host, args.report_dir) as capture, \
                    Controller(args.controller_host, 2) as control, screen_reader(ocr) as recognize:
                smoke = Smoke(args, control, capture, args.report_dir, recognize, report)
                wait_for_controller(args.controller_host)
                time.sleep(10)
                tabs = smoke.open_play()
                for iteration in range(1, args.joins + 1):
                    smoke.enter(tabs, iteration)
                    smoke.verify_inventory(iteration)
                    if args.guide_text:
                        smoke.verify_guide(iteration)
                    tabs = smoke.leave(iteration)
                control.press("home")
                report["status"] = "passed"
    except KeyboardInterrupt:
        report["status"] = "blocked"
        report["reason"] = "Interrupted"
    except AssertionError as error:
        report["status"] = "failed"
        report["reason"] = str(error)
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError) as error:
        report["status"] = "blocked"
        report["reason"] = str(error)
    finally:
        report.pop("started")
        report_path = args.report_dir / "report.json"
        report_path.write_text(json.dumps(report, indent=2) + "\n")
        try:
            publish(report_path)
        except (OSError, ValueError) as error:
            print(f"Could not publish hourly Switch checkpoint: {error}", file=sys.stderr)
    print(f"{report['status']}: {args.report_dir / 'report.json'}")
    if "reason" in report:
        print(report["reason"])
    return {"passed": 0, "failed": 1, "blocked": 2}[report["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
