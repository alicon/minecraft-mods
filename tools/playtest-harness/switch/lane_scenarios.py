"""Native scenarios for the docked Switch supervisor."""

from contextlib import contextmanager
import re
import time

from PIL import Image

from lane_recovery import (
    RigBlocked, closed_minecraft_home, dismiss_eshop_unavailable, expired_host, lan_join_loading, native_relaunch,
    resume_relaunch, user_picker,
)
from local_smoke import LocalSmoke, paused, realms_screen
from realm_smoke import (
    Blocked, classify_screen, container_inventory_open, contains, has_hud, inventory_open, is_title, lan_disconnect_code,
    nethernet_disconnect, player_died, wait_for_controller,
)

_POSITION = re.compile(r"\b.osition\s*[:.]\s*(-?\d+)\s*[,.:]\s*(-?\d+)\s*[,.:]\s*(-?\d+)", re.I)


def coordinates(screen):
    match = _POSITION.search(screen)
    return tuple(map(int, match.groups())) if match else None


class LaneSmoke(LocalSmoke):
    last_native_action = 0
    previous_play_sample = None
    current_play_span = 0.0

    def observe(self, observation):
        if observation == "in_game" and self.current.stat().st_mtime - self.last_native_action <= 8:
            observation = "play"
        if observation != "play":
            self.previous_play_sample = None
            self.current_play_span = 0.0
        else:
            stamp = self.current.stat().st_mtime
            previous = self.previous_play_sample
            self.previous_play_sample = stamp
            if previous is not None and stamp > previous:
                gap = stamp - previous
                if gap > 8:
                    self.current_play_span = 0.0
                else:
                    self.current_play_span += gap
                    self.report["verified_gameplay_seconds"] = self.report.get("verified_gameplay_seconds", 0) + gap
                    self.report["longest_verified_play_seconds"] = max(
                        self.report.get("longest_verified_play_seconds", 0), self.current_play_span)
        super().observe(observation)

    def record(self, state, response):
        super().record(state, response)
        if re.fullmatch(r"inventory-\d+", state) and inventory_open(response):
            self.prove_native_action()

    def prove_native_action(self):
        self.last_native_action = self.current.stat().st_mtime
        self.observe("play")


def back_to_menu_focused(path, *, error_code=None):
    """Confirm the white selection outline on the left button of the 720p disconnect dialog."""
    with Image.open(path) as frame:
        if frame.size != (1280, 720):
            return False
        rgb = frame.convert("RGB")
        samples = (315, 370, 470, 570, 620) if error_code in ("guardian", "kelp") else (165, 222, 320, 420, 458)
        top = {"kelp": 452, "terracotta": 478}.get(error_code, 465)
        return any(all(min(rgb.getpixel((x, y))) > 225 for x in samples) for y in range(top, top + 5))


def assert_idle(runner, *, stopped_lan_join=False):
    screen = runner.observable_console()
    # Controller reassignment can reveal a game already open. Never play or
    # save an unknown world, even if the harness owns the hardware lock.
    if has_hud(screen) or paused(screen) or container_inventory_open(screen):
        raise Blocked("Minecraft is already in an open world. The supervisor needs Worlds or the title.")
    if not (expired_host(screen) or user_picker(screen) or closed_minecraft_home(screen)):
        screen = runner.recover(screen)
    deadline = time.monotonic() + 9
    reassigned = False
    recovered_home = False
    dismissed_disconnect = False
    retried_nethernet = False
    waited_for_loading = False
    eshop_attempts = 0
    while True:
        phase = classify_screen(screen)
        if phase in {"user_picker", "minecraft_closed"}:
            return resume_relaunch(runner, screen)
        if phase == "eshop_unavailable":
            if eshop_attempts >= (2 if dismissed_disconnect else 1):
                raise RigBlocked("Nintendo eShop error 2622-1502 returned before Minecraft reached its menu.")
            screen = dismiss_eshop_unavailable(runner)
            eshop_attempts += 1
            if dismissed_disconnect and nethernet_disconnect(screen):
                return native_relaunch(runner, screen)
            deadline = time.monotonic() + 20
            continue
        if phase == "disconnected" and contains(screen, "Back to menu"):
            nethernet = nethernet_disconnect(screen)
            error_code = lan_disconnect_code(screen)
            if not dismissed_disconnect:
                host = getattr(runner.args, "controller_host", None)
                if isinstance(host, str) and host:
                    wait_for_controller(host, stable_samples=3)
                runner.record(f"return-from-{error_code or 'disconnect'}", screen)
                action = "a" if not nethernet and back_to_menu_focused(runner.current, error_code=error_code) else "b"
                runner.control.press(action, duration=.30)
                dismissed_disconnect = True
                # Returning to menu can start a separate resource-loading phase.
                waited_for_loading = False
                deadline = time.monotonic() + (9 if nethernet else 10)
            if time.monotonic() >= deadline:
                if nethernet and not retried_nethernet:
                    runner.record("retry-back-from-nethernet", screen)
                    runner.control.press("b", duration=.40)
                    retried_nethernet = True
                    deadline = time.monotonic() + 6
                elif expired_host(screen) or nethernet or error_code:
                    return native_relaunch(runner, screen)
                else:
                    raise RigBlocked("Minecraft stayed on its disconnect screen without verifying an expired host.")
            time.sleep(.35)
            screen = runner.screen()
            continue
        if runner.worlds_screen(screen) or is_title(screen):
            runner.args.recovery_profile.unlink(missing_ok=True)
            return screen
        if realms_screen(screen, runner.current):
            runner.record("return-to-worlds-from-realms", screen)
            try:
                screen = runner.select_worlds_tab(screen)
            except Blocked as error:
                raise RigBlocked(str(error)) from error
            runner.args.recovery_profile.unlink(missing_ok=True)
            return screen
        if phase == "dead":
            runner.record("unowned-death-screen", screen)
            raise RigBlocked("Minecraft is on a death screen in an unverified world. Return to Worlds to resume QA.")
        if has_hud(screen) or paused(screen) or inventory_open(screen) or container_inventory_open(screen):
            raise Blocked("Minecraft is already in an open world. The supervisor needs Worlds or the title.")
        if not reassigned and phase == "controller":
            screen = runner.recover_controller(screen)
            reassigned = True
            continue
        if not recovered_home and phase in {"home", "home_browse"}:
            screen = runner.recover(screen)
            recovered_home = True
            deadline = time.monotonic() + 12
            continue
        # The Switch can fade to black for longer than the Back-button retry
        # window. Wait through that transition once, without sending input.
        returning = dismissed_disconnect and not screen.strip() and getattr(runner, "black", False) is True
        if not returning and getattr(runner, "black", False) is True and hasattr(runner, "wait_for_hdmi"):
            screen = runner.wait_for_hdmi(screen)
            deadline = max(deadline, time.monotonic() + 9)
            continue
        if (phase == "joining" or returning) and not waited_for_loading:
            runner.record("waiting-for-menu-return" if returning else "waiting-for-minecraft-loading", screen)
            deadline = time.monotonic() + (15 if stopped_lan_join else 45)
            waited_for_loading = True
        if time.monotonic() >= deadline:
            if stopped_lan_join and phase == "joining" and lan_join_loading(screen):
                return native_relaunch(runner, screen, stopped_lan_join=True)
            reason = ("Minecraft was still loading after 45 seconds."
                      if phase == "joining" else "HDMI did not show Minecraft Worlds or the title after recovery.")
            raise RigBlocked(reason)
        time.sleep(.35)
        screen = runner.screen()


def gameplay_receipt(runner, name, screen):
    runner.record(name, screen)
    runner.prove_native_action()


@contextmanager
def leave_owned(runner):
    def leave(*, failed=False):
        screen = runner.wait(
            lambda s: (player_died(s) or has_hud(s) or paused(s) or inventory_open(s)
                       or container_inventory_open(s) or runner.worlds_screen(s)
                       or classify_screen(s) == "disconnected"),
            25, "the owned world or Worlds before cleanup", allow_death=True,
        )
        if failed and has_hud(screen):
            # After Save & Quit the final screenshot only shows the Worlds list.
            try:
                runner.record("owned-world-failure", screen)
            except Exception as error:
                runner.report["failure_capture_error"] = str(error) or type(error).__name__
        if classify_screen(screen) == "disconnected":
            runner.record("owned-world-disconnected-before-save", screen)
            raise Blocked("The disposable session disconnected before Save & Quit could be verified.")
        if player_died(screen):
            runner.record("owned-death-cleanup", screen)
            runner.control.press("plus", duration=.30)
            screen = runner.wait(paused, 12, "the game menu from the owned world death screen", allow_death=True)
        if container_inventory_open(screen):
            runner.record("owned-container-inventory-cleanup", screen)
            screen = runner.close_inventory(screen)
        elif inventory_open(screen):
            screen = runner.close_inventory(screen)
        if runner.worlds_screen(screen):
            raise Blocked("Reached Worlds before Save & Quit could be verified.")
        runner.leave_local()
        runner.report["save_and_quit_verified"] = True

    try:
        yield
    except (Exception, KeyboardInterrupt):
        try:
            leave(failed=True)
        except (Exception, KeyboardInterrupt) as error:
            runner.report["save_and_quit_error"] = str(error) or type(error).__name__
        raise
    else:
        leave()


def verify_local(runner, check_pause):
    runner.select_copy(check_pause)
    with leave_owned(runner):
        joined = runner.wait(has_hud, 75, "the disposable local world HUD")
        runner.record("local-hud", joined)
        runner.verify_inventory(1)
        checks = runner.report["movement_checks"] = []
        for action in ("forward", "back", "forward", "back"):
            check_pause()
            before = coordinates(runner.wait(has_hud, 8, "the HUD before controller movement"))
            runner.control.press(action, duration=.40)
            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                screen = runner.gameplay_screen()
                after = coordinates(screen)
                if before and after and before != after:
                    checks.append({"action": action, "before": before, "after": after})
                    gameplay_receipt(runner, f"movement-confirmed-{len(checks)}", screen)
                    break
        if not checks:
            raise AssertionError("Native inventory opened, but no controller-driven coordinate change was observed")
        check_pause()
        runner.verify_inventory(2)
    return f"HDMI verified {len(checks)} position changes, two inventory opens, and Save & Quit back to Worlds."
