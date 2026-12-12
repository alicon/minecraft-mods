"""Check dock HDMI and Switch controller recovery without opening a world."""

import argparse
from contextlib import suppress
from datetime import datetime, timezone
import http.client
import json
import os
from pathlib import Path
import signal
import subprocess
import time

from realm_smoke import (
    Blocked, Smoke, classify_screen, contains, controller_status, is_title, local_worlds,
    preflight, screen_reader, switch_home, wait_for_controller,
)
from switch_rig import Capture, Controller, rig_lock


def usb_ready(status):
    return all(status.get(key) for key in (
        "controller_slot_2_connected", "usb_connected", "dual_usb_secondary_report_mode_30",
    )) and status.get("usb_reports_per_second", 0) > 0


def capture_no_signal(screen):
    lines = [line.strip() for line in screen.splitlines() if line.strip()]
    return bool(lines) and len(lines) <= 2 and any(contains(line, "No Signal") for line in lines)


class RigProbe(Smoke):
    def __init__(self, args, control, capture, recognize, report):
        self.black = False
        self.wakes_left = 2
        self.proved_input = False
        self.read_detail = recognize
        super().__init__(args, control, capture, args.report_dir, self.read_screen, report)

    def read_screen(self, image):
        observation = self.read_detail(image, refresh=lambda: self.capture.frame(image))
        screen = "\n".join(observation["lines"])
        self.black = observation["black"] or capture_no_signal(screen)
        return screen

    def observe(self, observation):
        if self.black:
            observation = "no_signal"
        super().observe(observation)

    def observe_usb(self):
        sample = {
            "seconds": round(time.monotonic() - self.report["started"], 2),
            "ready": False,
        }
        try:
            status = controller_status(self.args.controller_host)
        except (OSError, http.client.HTTPException, ValueError) as error:
            sample["error"] = type(error).__name__
        else:
            sample.update(ready=usb_ready(status), state=status.get("switch_usb_state"),
                          reports_per_second=status.get("usb_reports_per_second"))
        self.report["usb_samples"].append(sample)
        return sample["ready"]

    def until_visible(self, predicate, description, seconds=8):
        deadline = time.monotonic() + seconds
        response = ""
        while time.monotonic() < deadline:
            response = self.screen()
            if predicate(response):
                return response
            time.sleep(.3)
        self.record("screen-blocked", response)
        raise Blocked(f"HDMI did not show {description}")

    def home_wake(self, response):
        if self.wakes_left == 0:
            raise Blocked("Bounded HOME attempts exhausted")
        self.wakes_left -= 1
        self.record("home-wake-attempt", response)
        self.control.press("home", duration=.18)
        time.sleep(1.5)
        return self.screen()

    def observable_console(self):
        return self.until_visible(lambda response: self.black or classify_screen(response) != "unverified",
                                  "a recognized Switch or Minecraft screen", 10)

    def wait_for_hdmi(self, response, samples=18):
        for _ in range(samples):
            if not (self.black or capture_no_signal(response)):
                return response
            time.sleep(.5)
            response = self.screen()
        return response

    def focus_minecraft_on_home(self, response):
        wait_for_controller(self.args.controller_host)
        self.record("switch-home-browsing", response)
        # From the toolbar, Up enters the recent software row. All Software and
        # software tiles already sit on the row and step left up to 12 tiles.
        on_row = contains(response, "Options") or contains(response, "All Software")
        route = () if on_row else ("up",)
        steps = 12 if on_row else 7
        for button in route + ("left",) * steps:
            self.control.press(button)
            response = self.wait_for_hdmi(self.screen())
            phase = classify_screen(response)
            if phase in {"home", "minecraft_closed"}:
                return response
            if phase != "home_browse":
                break
        self.record("switch-home-focus-blocked", response)
        raise Blocked("Use the Switch HOME menu to focus the Minecraft tile. HDMI could not verify it.")

    def recover(self, response):
        controller_ready = False
        if self.black or capture_no_signal(response):
            # Capture dongles behind an HDMI splitter can emit black or No Signal
            # frames for ~6-7s after opening /dev/video0 before locking HDMI.
            response = self.wait_for_hdmi(response)
            while (self.black or capture_no_signal(response)) and self.wakes_left:
                response = self.home_wake(response)
            if self.black or capture_no_signal(response):
                self.record("hdmi-black-after-home", response)
                raise Blocked("HDMI remained black after two HOME attempts")
        if classify_screen(response) == "home_browse":
            response = self.focus_minecraft_on_home(response)
            controller_ready = True
        if switch_home(response):
            if not controller_ready:
                wait_for_controller(self.args.controller_host, stable_samples=3)
                controller_ready = True
            self.record("minecraft-selected-on-home", response)
            self.control.press("a")
            response = self.until_visible(
                lambda screen: classify_screen(screen) in {"controller", "menu", "in_game", "eshop_unavailable"},
                "Minecraft after continuing the selected tile",
            )
        if classify_screen(response) == "controller":
            if not controller_ready:
                wait_for_controller(self.args.controller_host, stable_samples=3)
                controller_ready = True
            try:
                return self.recover_controller(response)
            except Blocked:
                response = self.screen()
                if not self.wakes_left or classify_screen(response) != "controller":
                    raise
                response = self.home_wake(response)
                if classify_screen(response) in {"home", "home_browse"}:
                    return self.recover(response)
                if classify_screen(response) == "controller":
                    return self.recover_controller(response)
                raise Blocked("HOME did not restore a recognized Minecraft screen")
        return response

    def prove_input(self):
        for _ in range(2):
            wait_for_controller(self.args.controller_host)
            # A menu frame can predate Minecraft's controller-required dialog.
            response = self.recover(self.observable_console())
            if not (is_title(response) or local_worlds(response)):
                raise Blocked("Input proof requires the Minecraft title or local Worlds menu")
            self.record("input-proof-before", response)
            self.control.press("home", duration=.18)
            response = self.until_visible(
                lambda screen: switch_home(screen) or classify_screen(screen) == "controller",
                "HOME with Minecraft selected after a controller press",
            )
            if switch_home(response):
                break
        else:
            self.record("input-proof-controller-blocked", response)
            raise Blocked("Controller assignment returned during both HOME proof attempts")
        self.record("input-proof-home", response)
        response = self.recover(response)
        if not (is_title(response) or local_worlds(response)):
            raise Blocked("Continuing from HOME did not return to a safe Minecraft menu")
        self.record("input-proof-minecraft", response)
        self.proved_input = True

    def observe_menu(self):
        response = self.screen()
        if classify_screen(response) in {"controller", "home", "home_browse"} or self.black:
            self.recover(response)
            self.prove_input()
            response = self.screen()
        if not (is_title(response) or local_worlds(response)):
            self.record("unexpected-hdmi", response)
            raise Blocked("Heartbeat did not observe a safe Minecraft menu")
        return response

    def run(self):
        response = self.observable_console()
        self.record("initial-hdmi", response)
        self.recover(response)
        self.prove_input()
        deadline = time.monotonic() + self.args.seconds
        missed_samples = 0
        while True:
            response = self.observe_menu()
            missed_samples = 0 if self.observe_usb() else missed_samples + 1
            if missed_samples == 3:
                self.record("usb-heartbeat-lost", response)
                raise Blocked("USB heartbeat was missing for three consecutive samples")
            if not missed_samples and time.monotonic() >= deadline:
                break
            time.sleep(2 if missed_samples else min(2, max(0, deadline - time.monotonic())))
        self.record("heartbeat-complete", response)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--controller-host", required=True)
    parser.add_argument("--capture-host", required=True)
    parser.add_argument("--report-dir", type=Path, required=True)
    parser.add_argument("--seconds", type=int, default=45, help="Seconds to monitor after input proof")
    args = parser.parse_args()
    if not 0 <= args.seconds <= 600:
        parser.error("--seconds must be between 0 and 600")
    args.report_dir.mkdir(parents=True, exist_ok=False)
    report = {
        "platform": "Nintendo Switch", "route": "dock HDMI / Switch system menus",
        "input": "SwitchNet slot 2 over ESP32 Wi-Fi and dock USB",
        "world": None, "scenario": "Switch rig recovery and heartbeat",
        "status": "running", "started": time.monotonic(), "steps": [], "usb_samples": [],
    }
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    probe = None
    try:
        with rig_lock():
            preflight(args.controller_host)
            ocr = ["swift", str(Path(__file__).with_name("read-screen.swift")), "--observe"]
            with Capture(args.capture_host, args.report_dir) as capture, \
                    Controller(args.controller_host, 2) as control, screen_reader(ocr, detailed=True) as recognize:
                probe = RigProbe(args, control, capture, recognize, report)
                probe.run()
                report["status"] = "passed"
                report["reason"] = "HOME and Minecraft transitions visible over HDMI, followed by neutral USB heartbeats."
    except (KeyboardInterrupt, OSError, RuntimeError, http.client.HTTPException,
            ValueError, subprocess.SubprocessError) as error:
        report["status"] = "blocked"
        report["reason"] = str(error) or "Interrupted"
        if probe:
            with suppress(OSError):
                probe.record("blocked", "")
    finally:
        report["input_proven"] = bool(probe and probe.proved_input)
        report["home_wake_attempts"] = 2 - probe.wakes_left if probe else 0
        report["finished_utc"] = datetime.now(timezone.utc).isoformat()
        report.pop("started")
        path = args.report_dir / "rig-health-result.json"
        result = json.dumps(report, indent=2) + "\n"
        path.write_text(result)
        index = args.report_dir / "report.json"
        ready = args.report_dir / ".report-final"
        ready.write_text(result)
        os.replace(ready, index)
    print(f'{report["status"]} {path}\n{report["reason"]}', flush=True)
    return 0 if report["status"] == "passed" else 2


if __name__ == "__main__":
    raise SystemExit(main())
