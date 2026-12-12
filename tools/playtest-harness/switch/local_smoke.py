"""Run native inventory, Save & Quit and reopen in a verified local Switch copy."""

import argparse
from contextlib import suppress
from datetime import datetime, timezone
import json
from pathlib import Path
import signal
import subprocess
import time

from PIL import Image, ImageOps

from realm_smoke import (
    Blocked, classify_screen, contains, has_hud, has_quit, has_tabs, is_title, lan_disconnect_code, local_worlds,
    matches_world, preflight, screen_reader,
)
from rig_probe import RigProbe
from switch_checkpoint import publish
from switch_rig import Capture, Controller, rig_lock


# A cold launch starts on Back above the tabs and Create button. Descend
# into the actual list before sweeping back from the previous row. Every
# activation still requires the focused row to match the disposable world.
WORLD_ROW_SEARCH = ("down",) * 6 + ("up",) * 20 + ("down",) * 12


class WorldActivationStalled(Blocked):
    pass


def focused_world_crop(path, output, *, full_width=False):
    """Find the white outline of the focused Play row in the 720p Worlds screen."""
    with Image.open(path) as frame:
        if frame.size != (1280, 720):
            return False
        rgb = frame.convert("RGB")
        width_samples = (180, 400, 600, 800, 1000, 1132)
        if full_width:
            width_samples += (1230,)
        for top in range(135, 610):
            if all(min(rgb.getpixel((x, top))) > 235 for x in width_samples):
                left = next((
                    x for x in range(24, 38)
                    if min(rgb.getpixel((x + 2, top))) > 235
                    and all(min(rgb.getpixel((x, y))) > 215 for y in (top + 12, top + 45, top + 85))
                ), None)
                if left is not None:
                    # Network listings put the LAN badge on a third line below the host name.
                    crop_left = 168 if left >= 30 else 198
                    bottom = top + (114 if full_width else 86)
                    rgb.crop((crop_left, top + 14, 1010, bottom)).save(output)
                    return True
    return False


def green_button(samples):
    return all(green >= 120 and green > 1.8 * max(red, blue) for red, green, blue in samples)


def quit_focused(path):
    with Image.open(path) as frame:
        if frame.size != (1280, 720):
            return False
        rgb = frame.convert("RGB")
        # Sample both sides inside the shared interior of the two pause-menu
        # scales (444–493 and 456–522), clear of the label and outline.
        return green_button(rgb.getpixel((x, y)) for x in (181, 567) for y in (465, 484))


def play_focused(path):
    """Read the first title button, which moves with UI scale and the Realms offer."""
    with Image.open(path) as frame:
        if frame.size != (1280, 720):
            return None
        rgb = frame.convert("RGB")
        # Stop at a gray Play even if Settings below it is green.
        for top in range(290, 391, 10):
            samples = [rgb.getpixel((x, y)) for x in (540, 740) for y in (top, top + 20)]
            if green_button(samples):
                return True
            if all(min(px) > 160 and max(px) - min(px) < 24 for px in samples):
                return False
    return None


def paused(screen):
    return has_quit(screen) and (
        contains(screen, "Resume Game") or contains(screen, "Game is paused")
        or all(contains(screen, label) for label in ("Settings", "Dressing Room"))
    )


def play_tabs(screen):
    return contains(screen, "Play") and has_tabs(screen) and classify_screen(screen) == "menu"


def tab_underlined(path, positions):
    with Image.open(path) as frame:
        if frame.size != (1280, 720):
            return False
        rgb = frame.convert("RGB")
        return any(
            all(min(rgb.getpixel((x, y))) > 230 for x in positions)
            for y in (100, 101, 102, 103, 134, 135, 136)
        )


def realms_screen(screen, path):
    return (play_tabs(screen) and contains(screen, "Your Realms")
            and tab_underlined(path, (614, 631, 648, 667)))


class LocalSmoke(RigProbe):
    def read_screen(self, path):
        screen = super().read_screen(path)
        if self.black or classify_screen(screen) != "unverified":
            return screen
        crop = path.with_name("dimmed-disconnect.png")
        with Image.open(path) as frame:
            if frame.size != (1280, 720):
                return screen
            gray = frame.convert("L")
            if not 0 < gray.getextrema()[1] <= 100:
                return screen
            # The enlarged center keeps the disconnect labels clear when the dock dims the screen.
            panel = gray.crop((135, 160, 1145, 565)).resize((1515, 608))
            ImageOps.autocontrast(panel, cutoff=(1, .4)).save(crop)
        readable = "\n".join(self.read_detail(crop)["lines"])
        return readable if (lan_disconnect_code(readable) == "boat" or classify_screen(readable) in {"disconnected", "save_space"}) else screen

    def worlds_screen(self, screen):
        if local_worlds(screen):
            return True
        if not has_tabs(screen) or classify_screen(screen) != "menu":
            return False
        # Scrolling can hide both the Create button and the LAN heading.
        # A banner can also cover Play. The active tab underline stays visible.
        return tab_underlined(self.current, (216, 230, 244, 256))

    def open_play_tabs(self, screen, check_pause):
        # The title can render before the controller has focus. Recheck HDMI
        # after each input so a delayed transition cannot confirm a world.
        def opened(response):
            return self.worlds_screen(response) or play_tabs(response)

        def settings(response):
            return all(contains(response, label) for label in
                       ("Settings", "Accessibility", "Text to Speech", "Back"))

        deadline = time.monotonic() + 25
        backed_out = False
        presses = 0
        while presses < 4 and time.monotonic() < deadline:
            if opened(screen) or not is_title(screen) or classify_screen(screen) != "menu" or has_quit(screen):
                break
            check_pause()
            focused = play_focused(self.current)
            if focused is None or contains(screen, "Signing into Microsoft"):
                time.sleep(.35)
                screen = self.gameplay_screen()
                continue
            presses += 1
            self.record("activate-play" if focused else "focus-play", screen)
            self.control.press("a" if focused else "up")
            time.sleep(2 if focused else .6)
            screen = self.gameplay_screen()
            # Focus can move between the HDMI capture and A. A blank
            # transition frame may precede either destination.
            if focused and not backed_out and not is_title(screen) and not opened(screen):
                if not settings(screen):
                    screen = self.wait(lambda s: opened(s) or settings(s),
                                       deadline - time.monotonic(), "the tabs after Play")
                if settings(screen) and not opened(screen):
                    check_pause()
                    self.record("back-from-settings", screen)
                    self.control.press("b")
                    backed_out = True
                    screen = self.wait(lambda s: is_title(s) or opened(s),
                                       deadline - time.monotonic(), "the title after Settings")
        if opened(screen):
            return screen
        return self.wait(opened, deadline - time.monotonic(), "the tabs after Play")

    def select_worlds_tab(self, screen, check_pause=lambda: None):
        if is_title(screen):
            screen = self.open_play_tabs(screen, check_pause)
        for _ in range(2):
            if self.worlds_screen(screen):
                return screen
            if not realms_screen(screen, self.current):
                break
            check_pause()
            self.control.press("l", duration=.16)
            time.sleep(.55)
            screen = self.wait(lambda response: self.worlds_screen(response) or realms_screen(response, self.current),
                               9, "a verified Play tab after the shoulder press")
        if self.worlds_screen(screen):
            return screen
        self.record("worlds-tab-unverified", screen)
        raise Blocked("The verified Play tabs did not return to Worlds.")

    def activate_world(self, focused, check_pause, *, join_progressed=None, refresh_focus=None):
        for attempt in range(3):
            check_pause()
            if join_progressed and join_progressed():
                return
            self.control.press("a", duration=.27)
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                screen = self.gameplay_screen()
                if (join_progressed and join_progressed()) or not self.worlds_screen(screen):
                    return
                time.sleep(.35)
            if not focused():
                raise Blocked("The verified world selection changed before opening")
            if attempt < 2:
                self.record("confirmed-world-row-still-focused", screen)
            if attempt == 0 and refresh_focus:
                refresh_focus()
        raise WorldActivationStalled("Worlds stayed on the verified row after three bounded A presses")

    def select_copy(self, check_pause=lambda: None):
        response = self.wait(
            lambda screen: self.worlds_screen(screen) or is_title(screen) or play_tabs(screen),
            25, "the local Worlds menu",
        )
        self.select_worlds_tab(response, check_pause)
        crop = self.directory / "focused-row.jpg"

        def focused():
            if not focused_world_crop(self.current, crop):
                return False
            selection = "\n".join(self.read_detail(crop)["lines"])
            return any(matches_world(selection, value) for value in (self.args.world, *self.args.world_ocr))

        for action in WORLD_ROW_SEARCH:
            check_pause()
            response = self.wait(self.worlds_screen, 9, "the local Worlds screen while moving focus")
            if focused():
                self.record("disposable-world-selected", response)
                self.activate_world(focused, check_pause)
                return
            self.control.press(action)
            time.sleep(.5)
        self.record("world-focus-unverified", response)
        raise Blocked("Could not verify the focused disposable world row")

    def open_pause_for_exit(self):
        screen = self.gameplay_screen()
        for attempt in range(3):
            if paused(screen):
                return
            if has_hud(screen):
                self.control.press("plus", duration=.28)
            try:
                self.wait(paused, 4 if attempt < 2 else 8, "local pause menu")
                return
            except Blocked:
                screen = self.gameplay_screen()
                if paused(screen):
                    return
                if not has_hud(screen) or attempt == 2:
                    raise

    def leave_local(self):
        self.open_pause_for_exit()
        # Inspect the initial focus and each movement, including the last one.
        # Sweep back up in case the pause menu opened below Save & Quit.
        for direction in (None,) + ('down',) * 5 + ('up',) * 5:
            if direction:
                self.control.press(direction, duration=.16)
                time.sleep(.4)
            response = self.wait(paused, 8, "the local pause menu while moving focus")
            if quit_focused(self.current):
                self.record("save-and-quit-selected", response)
                self.control.press("a")
                # The tabs and Create button appear before the list loads, even when a system save error follows.
                response = self.wait(
                    lambda s: self.worlds_screen(s) and matches_world(s, "Edit"),
                    40, "loaded local world list after Save & Quit",
                )
                self.record("worlds-after-save", response)
                return
        self.record("save-and-quit-focus-unverified", response)
        raise Blocked("Could not verify the focused Save & Quit button")

    def run(self):
        response = self.recover(self.observable_console())
        if not (self.worlds_screen(response) or is_title(response) or play_tabs(response)):
            raise Blocked("Local smoke requires title or Worlds after controller recovery")
        for iteration in range(1, 3):
            self.select_copy()
            response = self.wait(has_hud, 75, "the HUD in the disposable copy")
            self.record(f"local-hud-{iteration}", response)
            self.verify_inventory(iteration)
            self.leave_local()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--controller-host", required=True)
    parser.add_argument("--capture-host", required=True)
    parser.add_argument("--report-dir", type=Path, required=True)
    parser.add_argument("--observed-client-version", required=True, help="Version already observed on the title")
    parser.add_argument("--world", required=True, help="Exact name of a known disposable local copy")
    parser.add_argument("--world-ocr", action="append", default=[], help="Previously reviewed glyph spelling")
    args = parser.parse_args()
    if "copy" not in args.world.lower().split() and "qa" not in args.world.lower().split():
        parser.error("The local world must have Copy or QA in its name")
    args.report_dir.mkdir(parents=True, exist_ok=False)
    report = {
        "platform": "Nintendo Switch", "route": "local single-player Worlds",
        "input": "SwitchNet slot 2 over ESP32 Wi-Fi and dock USB", "world": args.world,
        "observed_client_version": args.observed_client_version, "disposable": True,
        "scenario": "Nintendo Switch local inventory, save and reopen",
        "status": "running", "started": time.monotonic(), "steps": [],
    }
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    smoke = None
    try:
        with rig_lock():
            preflight(args.controller_host)
            ocr = ["swift", str(Path(__file__).with_name("read-screen.swift")), "--observe"]
            with Capture(args.capture_host, args.report_dir) as capture, \
                    Controller(args.controller_host, 2) as control, screen_reader(ocr, detailed=True) as recognize:
                smoke = LocalSmoke(args, control, capture, recognize, report)
                smoke.run()
                report["status"] = "passed"
                report["reason"] = "Opened inventory in the identified local copy on both joins and verified both saves returned to Worlds."
    except (KeyboardInterrupt, OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        report["status"] = "blocked"
        report["reason"] = str(error) or "Interrupted"
        if smoke:
            with suppress(OSError):
                smoke.record("blocked", "")
    finally:
        report["finished_utc"] = datetime.now(timezone.utc).isoformat()
        report.pop("started")
        result = json.dumps(report, indent=2) + "\n"
        (args.report_dir / "local-join-result.json").write_text(result)
        path = args.report_dir / "report.json"
        path.write_text(result)
        with suppress(OSError, ValueError):
            publish(path)
    print(f'{report["status"]} {path}\n{report["reason"]}', flush=True)
    return 0 if report["status"] == "passed" else 2


if __name__ == "__main__":
    raise SystemExit(main())
