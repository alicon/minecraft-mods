"""Run a real Switch Realm smoke test over the controller and capture rig."""

import argparse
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


def player_died(screen):
    return contains(screen, "You Died") and contains(screen, "Respawn")


@contextmanager
def screen_reader(executable):
    with subprocess.Popen(executable, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as process:
        def recognize(path):
            process.stdin.write(f"{path.resolve()}\n")
            process.stdin.flush()
            if not select.select([process.stdout], [], [], 65)[0]:
                raise Blocked("The screen reader did not return a result")
            line = process.stdout.readline()
            if not line:
                raise Blocked("The screen reader exited unexpectedly")
            return "\n".join(json.loads(line))

        try:
            yield recognize
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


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

    def screen(self):
        for attempt in range(2):
            self.capture.frame(self.current)
            response = self.ocr(self.current)
            if not all(contains(response, label) for label in ("Sleep Mode", "Airplane Mode")):
                return response
            # The quick menu overlays Minecraft text. A would select Sleep Mode.
            if attempt == 0:
                self.control.press("b")
        raise Blocked("Nintendo Switch quick menu stayed open after Back")

    def gameplay_screen(self):
        response = self.screen()
        if player_died(response):
            self.record("player-died", response)
            raise Blocked("The test player died. Check the fixture spawn and difficulty.")
        return response

    def record(self, state, response):
        name = f"{len(self.report['steps']) + 1:02}-{state}"
        if self.current.is_file():
            shutil.copyfile(self.current, self.directory / (name + ".jpg"))
        self.report["steps"].append({
            "name": state, "seconds": round(time.monotonic() - self.report["started"], 2),
            "screen": response, "image": name + ".jpg",
        })
        self.save()
        print(state, flush=True)

    def save(self):
        data = {key: value for key, value in self.report.items() if key != "started"}
        self.report_path.write_text(json.dumps(data, indent=2) + "\n")

    def wait(self, predicate, seconds, description):
        deadline = time.monotonic() + seconds
        response = ""
        while time.monotonic() < deadline:
            response = self.gameplay_screen()
            if predicate(response):
                return response
            time.sleep(.35)
        self.record("timeout", response)
        raise Blocked(f"Timed out waiting for {description}")

    def open_play(self):
        response = self.wait(lambda s: contains(s, "Minecraft") or has_tabs(s) or is_title(s)
                             or needs_controller(s) or is_grip_order(s), 25, "Minecraft on HOME or title")
        if contains(response, "Nintendo Switch") or contains(response, "Close Software"):
            if not contains(response, "Minecraft for Nintendo Switch"):
                raise Blocked("Select the Minecraft tile on the Switch HOME menu")
            self.control.press("a")
        presses = Counter()
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            response = self.screen()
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
            elif is_grip_order(response) and presses["grip"] < 4:
                self.control.press("l", "r")
                self.control.press("a")
                presses["grip"] += 1
            elif needs_controller(response) and presses["controller"] < 4:
                self.control.press("a")
                presses["controller"] += 1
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
            lambda s: contains(s, "Crafting") and contains(s, "Recipe Book"),
            9, "the opened inventory",
        )
        self.record(f"inventory-{iteration}", response)
        self.control.press("b")
        self.wait(has_hud, 9, "game HUD after inventory")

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


def wait_for_controller(host):
    deadline = time.monotonic() + 35
    while time.monotonic() < deadline:
        status = controller_status(host)
        if status.get("controller_slot_2_connected") and status.get("usb_reports_per_second", 0) > 0:
            return
        time.sleep(.7)
    raise Blocked("Switch USB controller did not start sending reports")


def preflight(host):
    status = controller_status(host)
    if not status.get("wifi_connected"):
        raise Blocked("The ESP32 is reachable but has not joined Wi-Fi")
    if status.get("controller_client_connected"):
        raise Blocked("The ESP32 is already serving another controller session")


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
