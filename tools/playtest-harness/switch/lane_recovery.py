"""Recover Minecraft on the physical Switch after a verified expired host."""

import time

from PIL import Image

from realm_smoke import (
    Blocked, classify_screen, contains, eshop_unavailable, is_title, lan_disconnect_code, nethernet_disconnect,
    switch_home, user_picker, wait_for_controller,
)


class RigBlocked(Blocked):
    """A shared console problem unrelated to the selected test case."""


def expired_host(screen):
    return all(contains(screen, label) for label in (
        "Disconnected from host", "no longer active", "Back to menu",
    ))


def close_prompt(screen):
    return switch_home(screen) and contains(screen, "Close the software you are currently")


def quick_menu(screen):
    return all(contains(screen, label) for label in ("Sleep Mode", "Airplane Mode"))


def open_software_home(screen):
    return switch_home(screen) and not close_prompt(screen) and not quick_menu(screen)


def closed_minecraft_home(screen):
    return (contains(screen, "Minecraft for Nintendo Switch") and contains(screen, "Start")
            and not switch_home(screen) and not quick_menu(screen))


def color_outline(frame, xs, rows):
    return any(all(r < 160 and g > 170 and b > 140 for r, g, b in (
        frame.getpixel((x, y)) for x in xs
    )) for y in rows)


def close_is_focused(path):
    with Image.open(path) as source:
        return source.size == (1280, 720) and color_outline(
            source.convert("RGB"), (665, 746, 830, 915, 995), range(455, 464),
        )


# Observed 720p HOME Playing badge and native eight-column profile picker.
# Central samples avoid comparing the round HOME clip with the square tile border.
_USER_CENTERS = tuple(range(115, 1166, 150))
_FACE_POINTS = [(x, y) for x in range(16) for y in range(16) if (x - 7.5)**2 + (y - 7.5)**2 < 7.5**2]
_QA_PROFILE_REQUIRED = "Nintendo is waiting for the QA profile. Resume Minecraft on that profile."


def avatar(frame, x, y, radius):
    return frame.crop((x - radius, y - radius, x + radius, y + radius)).resize(
        (16, 16), Image.Resampling.LANCZOS,
    )


def avatar_distance(first, second):
    differences = [abs(a - b) for point in _FACE_POINTS
                   for a, b in zip(first.getpixel(point), second.getpixel(point))]
    return sum(differences) / len(differences)


def playing_badge(path, screen):
    if not contains(screen, "Playing"):
        return None
    with Image.open(path) as source:
        if source.size == (1280, 720):
            return source.convert("RGB").crop((125, 390, 180, 444))
    return None


def picker_positions(path, previous):
    with Image.open(path) as source:
        if source.size != (1280, 720) or previous is None:
            return None, None
        frame = source.convert("RGB")
    # The HOME animation can move the avatar center below the nominal badge center.
    samples = [avatar(previous, 27, y, 20) for y in range(19, 36, 2)]
    matches = []
    for x in _USER_CENTERS:
        candidate = avatar(frame, x, 494, 57)
        matches.append((min(avatar_distance(sample, candidate) for sample in samples), x))
    matches.sort()
    distance, x = matches[0]
    outlined = [center for center in _USER_CENTERS
                if color_outline(frame, (center - 55, center, center + 55), range(416, 424))]
    return (x if distance < 25 and matches[1][0] - distance > 20 else None,
            outlined[0] if len(outlined) == 1 else None)


def focused_previous_user(path, previous):
    target, focused = picker_positions(path, previous)
    return target if target == focused else None


def raw_screen(runner):
    runner.capture.frame(runner.current)
    return runner.read_screen(runner.current)


def wait_for_screen(runner, predicate, seconds):
    deadline = time.monotonic() + seconds
    while True:
        screen = raw_screen(runner)
        if predicate(screen) or time.monotonic() >= deadline:
            return screen
        time.sleep(.35)


def dismiss_eshop_unavailable(runner):
    """Back out of the observed Nintendo error and verify the screen underneath."""
    def visible(response):
        return classify_screen(response) != "unverified"

    def cleared(response):
        return visible(response) and not eshop_unavailable(response)

    wait_for_controller(runner.args.controller_host, stable_samples=3)
    screen = wait_for_screen(runner, visible, 8)
    if not visible(screen):
        raise RigBlocked("HDMI did not confirm the Nintendo eShop dialog after the controller connected.")
    if cleared(screen):
        return screen
    runner.record("eshop-unavailable", screen)
    # On retail Switch, A on Close left the modal up. B revealed the Minecraft
    # disconnect. A black frame during this transition is not a dismissal.
    runner.control.press("b", duration=.27)
    screen = wait_for_screen(runner, cleared, 12)
    if not cleared(screen):
        raise RigBlocked("HDMI did not verify dismissal of Nintendo eShop error 2622-1502.")
    runner.record("eshop-dialog-dismissed", screen)
    return screen


def lan_join_loading(screen):
    return contains(screen, "Generating World") and any(
        contains(screen, label) for label in ("Locating server", "Loading Resources", "Loading Fiesources")
    )


def native_relaunch(runner, screen, *, stopped_lan_join=False):
    """Keep the same controller connected from HOME through relaunch."""
    def can_relaunch(response):
        return (expired_host(response) or nethernet_disconnect(response) or lan_disconnect_code(response)
                or (stopped_lan_join and lan_join_loading(response)))

    if not can_relaunch(screen):
        raise RigBlocked("Cannot relaunch without verifying Minecraft's disconnect or stopped LAN join.")
    try:
        wait_for_controller(runner.args.controller_host, stable_samples=3)
    except Blocked as error:
        raise RigBlocked(str(error)) from error
    prefix = lan_disconnect_code(screen) or ("stalled-lan-join" if lan_join_loading(screen) else "expired-host")
    runner.record(f"{prefix}-relaunch", screen)
    for duration in (.25, .35):
        runner.control.press("home", duration=duration)
        screen = wait_for_screen(runner, open_software_home, 4)
        runner.record(f"{prefix}-home", screen)
        if open_software_home(screen):
            break
        if not (can_relaunch(screen) or quick_menu(screen)):
            raise RigBlocked("The Switch left Minecraft's recovery screen without showing the Minecraft HOME tile.")
    else:
        raise RigBlocked("The ESP32 USB handshake succeeded, but Nintendo HOME did not open.")

    previous = playing_badge(runner.current, screen)
    if previous is None:
        raise RigBlocked("Nintendo HOME did not show the profile already playing Minecraft.")

    return close_and_launch(runner, previous)


def close_and_launch(runner, previous):
    runner.control.press("x", duration=.25)
    screen = wait_for_screen(runner, close_prompt, 5)
    if not close_prompt(screen):
        raise RigBlocked("Nintendo did not show the Minecraft Close Software confirmation.")
    runner.record("expired-host-close-prompt", screen)
    # Refocus with this controller in the native prompt, then verify Close.
    runner.control.press("left", duration=.35)
    if not close_prompt(raw_screen(runner)):
        raise RigBlocked("The Minecraft Close Software confirmation changed before selecting Close.")
    runner.control.press("right", duration=.35)
    screen = wait_for_screen(runner, lambda s: close_prompt(s) and close_is_focused(runner.current), 3)
    if not (close_prompt(screen) and close_is_focused(runner.current)):
        raise RigBlocked("The native Minecraft Close button was never visibly focused.")
    profile = runner.args.recovery_profile
    staged = profile.with_name(".recovery-profile.png")
    previous.save(staged)
    staged.replace(profile)
    runner.control.press("a", duration=.35)
    screen = wait_for_screen(runner, closed_minecraft_home, 8)
    if not closed_minecraft_home(screen):
        raise RigBlocked("Nintendo did not verify that Minecraft closed. Use the Switch controller to return to Worlds.")
    runner.record("expired-host-software-closed", screen)
    return launch_minecraft(runner, screen, previous)


def resume_relaunch(runner, screen):
    profile = runner.args.recovery_profile
    try:
        if time.time() - profile.stat().st_mtime > 900:
            raise FileNotFoundError(profile)
        with Image.open(profile) as image:
            previous = image.convert("RGB")
    except FileNotFoundError as error:
        if user_picker(screen):
            raise RigBlocked(_QA_PROFILE_REQUIRED) from error
        previous = None
    wait_for_controller(runner.args.controller_host, stable_samples=3)
    runner.record("expired-host-resume-relaunch", screen)
    return launch_minecraft(runner, screen, previous)


def launch_minecraft(runner, screen, previous):
    idle = lambda s: is_title(s) or runner.worlds_screen(s)
    if closed_minecraft_home(screen):
        runner.control.press("a", duration=.30)
        screen = wait_for_screen(
            runner, lambda s: user_picker(s) or idle(s)
            or classify_screen(s) in {"controller", "eshop_unavailable"}, 25,
        )
    if user_picker(screen):
        if previous is None:
            raise RigBlocked(_QA_PROFILE_REQUIRED)
        screen = select_previous_profile(runner, previous)
    if classify_screen(screen) == "controller":
        screen = runner.recover_controller(screen)
    if eshop_unavailable(screen):
        screen = dismiss_eshop_unavailable(runner)
        if classify_screen(screen) == "controller":
            screen = runner.recover_controller(screen)
        if classify_screen(screen) == "joining":
            screen = wait_for_screen(runner, idle, 35)
    account = runner.args.qa_account

    def title_ready(response):
        return (is_title(response) and (not account or contains(response, account))
                and not contains(response, "Signing into Microsoft"))

    # The title can show a cached gamertag while Microsoft sign-in is still in progress.
    if is_title(screen) and not title_ready(screen):
        runner.record("waiting-for-microsoft-sign-in", screen)
        screen = wait_for_screen(runner, title_ready, 45)
        if contains(screen, "Signing into Microsoft"):
            raise RigBlocked("Minecraft stayed on Signing into Microsoft after reopening.")
        if not title_ready(screen):
            raise RigBlocked("Minecraft reopened but did not verify the configured QA account.")
    if not idle(screen):
        raise RigBlocked("Minecraft relaunched, but HDMI did not verify its title or Worlds menu.")
    runner.record("expired-host-menu-restored", screen)
    runner.args.recovery_profile.unlink(missing_ok=True)
    return screen


def select_previous_profile(runner, previous):
    for _ in _USER_CENTERS:
        screen = wait_for_screen(
            runner, lambda s: user_picker(s) and all(picker_positions(runner.current, previous)), 6,
        )
        if not user_picker(screen):
            break
        target, focused = picker_positions(runner.current, previous)
        if target is None or focused is None:
            break
        if target != focused:
            runner.control.press("right" if target > focused else "left", duration=.12)
            time.sleep(.65)
            continue
        # The input queue and HDMI can briefly show the correct highlight before
        # a delayed directional input takes effect. Confirm it has settled.
        time.sleep(.8)
        screen = raw_screen(runner)
        if user_picker(screen) and focused_previous_user(runner.current, previous) == target:
            runner.record("expired-host-same-profile", screen)
            runner.control.press("a", duration=.27)
            screen = wait_for_screen(runner, lambda s: not user_picker(s), 4)
            if not user_picker(screen):
                time.sleep(.5)
                screen = raw_screen(runner)
                if not user_picker(screen):
                    return wait_for_screen(
                        runner, lambda s: is_title(s) or runner.worlds_screen(s)
                        or classify_screen(s) in {"controller", "eshop_unavailable"}, 85,
                    )
    raise RigBlocked("Nintendo did not confirm the verified previous profile. Resume Minecraft on the QA profile.")
