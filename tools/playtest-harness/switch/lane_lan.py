"""Exercise a disposable copy of the causeway on Bedrock Dedicated Server/LAN."""

from contextlib import ExitStack, contextmanager, suppress
from datetime import datetime, timezone
import json
import math
import re
import shutil
import socket
import subprocess
import time

import lane_recovery
from lane_addon import MARKER as ADDON_MARKER, pack_bytes
from lane_scenarios import assert_idle, gameplay_receipt, leave_owned
from local_smoke import WORLD_ROW_SEARCH, focused_world_crop
from realm_smoke import (
    Blocked, ScreenTimeout, classify_screen, contains, has_hud, lan_disconnect_code, nethernet_disconnect,
)


# Leave more than the native four-block follow start distance beyond the
# bridge when waiting for the dog. Shorter stops can leave it within range
# while it is still standing on the dry span.
CAUSEWAY_BANKS = {
    "west": (15.0, lambda x: x < 20),
    "east": (30.6, lambda x: x >= 25),
}


def ssh(config):
    return [
        "/usr/bin/ssh", "-F", config["config"], "-o", "ControlMaster=no",
        "-o", "ControlPath=none", "-o", "ConnectTimeout=5", "-o", "ServerAliveInterval=8",
        "-o", "ServerAliveCountMax=2", config["host"],
    ]


def discovery_status(server):
    """Ask whether the guest is reachable and can start disposable LAN discovery."""
    try:
        result = subprocess.run(
            [*ssh(server), "probe-discovery"], capture_output=True, text=True, timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired):
        return "unavailable"
    if result.returncode != 0:
        return "unavailable"
    return {
        "SWITCH_DISCOVERY_AVAILABLE": "available",
        "SWITCH_DISCOVERY_OCCUPIED": "occupied",
    }.get(result.stdout.strip(), "unavailable")


@contextmanager
def service(command, log, *, stop_command=None):
    with log.open("wb") as output:
        process = subprocess.Popen(command, stdin=subprocess.PIPE if stop_command else subprocess.DEVNULL,
                                   stdout=output, stderr=subprocess.STDOUT)
        try:
            yield process
        finally:
            if process.poll() is None:
                if stop_command:
                    with suppress(BrokenPipeError):
                        process.stdin.write(stop_command)
                        process.stdin.flush()
                    try:
                        process.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        process.terminate()
                else:
                    process.terminate()
                try:
                    process.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            if process.stdin:
                process.stdin.close()


def read_log(log):
    return log.read_text(errors="replace")


class ServiceNotReady(Blocked):
    """A LAN service exited or missed its readiness marker."""


class StalledLanJoin(Blocked):
    """The verified disposable route did not deliver the client to gameplay."""


class GameplayLanDisconnect(Blocked):
    """The disposable server lost its player while gameplay was in progress."""


def await_log(process, log, marker, description, seconds, check_pause, *, grace_marker=None, grace_seconds=0):
    deadline = time.monotonic() + seconds
    while True:
        check_pause()
        value = read_log(log)
        if process.poll() is not None:
            last = value.splitlines()[-1:] or ["no service output"]
            raise ServiceNotReady(f"{description} exited with {process.returncode}: {last[0]}")
        if marker in value:
            return
        now = time.monotonic()
        if now >= deadline:
            if not grace_marker or grace_marker not in value:
                break
            deadline += grace_seconds
            seconds += grace_seconds
            grace_marker = None
        time.sleep(max(0, min(.35, deadline - now)))
    raise ServiceNotReady(f"{description} did not report {marker!r} in {seconds} seconds. See {log.name}.")


def proxy_command(config, controller_host):
    """Use the Mac's current route to the Switch rig for all client-facing sockets."""
    # UDP connect selects a source address without sending a controller packet.
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as route:
        route.connect((controller_host, 9))
        address = route.getsockname()[0]

    command = list(config["proxy"])
    for flag in ("-bind", "-lan-discover"):
        index = command.index(flag) + 1
        port = command[index].rsplit(":", 1)[1]
        command[index] = f"{address}:{port}"
    command[command.index("-media-client-address") + 1] = address
    return command


@contextmanager
def advertised_proxy(make_command, log, first_attempt, check_pause):
    marker = "(Mushroom Switch Expedition QA (companion),"
    description = "Mac LAN proxy advertisement"
    with service(make_command(), log) as proxy:
        try:
            await_log(proxy, log, marker, description, 28, check_pause)
        except ServiceNotReady:
            pass
        else:
            yield
            return

    # BDS and the relay have already signaled ready. Give this run one
    # fresh Mac proxy session before treating its discovery as blocked.
    check_pause()
    log.replace(first_attempt)
    with service(make_command(), log) as proxy:
        await_log(proxy, log, marker, description, 18, check_pause)
        yield


@contextmanager
def lan(runner, check_pause, *, server_run=None):
    config = runner.args.lan
    logs = {name: runner.directory / f"{name}.log" for name in ("bds", "relay", "lan-proxy")}

    def record_stop():
        runner.report["server_stop_verified"] = "Quit correctly" in read_log(logs["bds"])

    runner.report.pop("addon_sha256", None)
    digest = config.get("addon_sha256")
    try:
        addon = pack_bytes(runner.args.addon_dir, digest)
    except (OSError, ValueError) as error:
        raise Blocked(f"Cannot stage the selected LAN add-on. {error}") from error
    request = f"{server_run or runner.directory.name}@{digest}@{len(addon)}"
    with ExitStack() as stack:
        stack.callback(record_stop)
        server = stack.enter_context(service(
            [*ssh(config["server"]), request], logs["bds"], stop_command=b"stop\n",
        ))
        try:
            server.stdin.write(addon)
            server.stdin.flush()
        except OSError as error:
            raise Blocked("The LAN server did not receive the selected Switch add-on.") from error
        marker = f"{ADDON_MARKER} {digest}\n"
        await_log(server, logs["bds"], marker, "Switch add-on installation", 25, check_pause)
        runner.report["addon_sha256"] = digest
        relay_ssh = ssh(config["relay"])
        relay = stack.enter_context(service(
            [*relay_ssh[:-1], "-tt", relay_ssh[-1], "timeout --kill-after=5s 275s python3 -u "
             "~/.local/share/mushroom-switch-supervisor/lan-relay.py"], logs["relay"],
        ))
        await_log(relay, logs["relay"], "Switch discovery relay ready", "Pi LAN relay", 8, check_pause)
        await_log(server, logs["bds"], config.get("ready_marker", "MUSHROOM_CLIENT_IRON_PORTAL_WORLD_READY"),
                  "Bedrock Dedicated Server", 48, check_pause,
                  grace_marker="Signed in to signaling service successfully", grace_seconds=20)
        stack.enter_context(advertised_proxy(
            lambda: proxy_command(config, runner.args.controller_host),
            logs["lan-proxy"], runner.directory / "lan-proxy-attempt-1.log", check_pause,
        ))
        yield logs["bds"]


def companion_probe_digest(log):
    digests = set(re.findall(r"(?m)^MUSHROOM_SWITCH_COMPANION_PROBE_SHA256 ([0-9a-f]{64})$", read_log(log)))
    return next(iter(digests)) if len(digests) == 1 else None


def focused_causeway(runner, crop):
    if not focused_world_crop(runner.current, crop, full_width=True):
        return False
    selection = "\n".join(runner.read_detail(crop)["lines"]).lower()
    return (
        contains(selection, "Mushroom") and contains(selection, "Expedition")
        and bool(re.search(r"\bcompanio[mn]\b", selection))
    )


def select_causeway(runner, check_pause, *, retry=False, join_progressed=None):
    # Loading and advertising the cloned world can outlast the initial
    # controller assignment. Recheck and recover at the point of selection.
    runner.select_worlds_tab(assert_idle(runner), check_pause)
    suffix = "-retry" if retry else ""
    for repeat in ("-second-server", "-rejoin"):
        if not (runner.directory / f"lan-navigation{suffix}").exists():
            break
        suffix += repeat
    crop = runner.directory / f"focused-lan-row{suffix}.jpg"
    navigation = runner.directory / f"lan-navigation{suffix}"
    navigation.mkdir()
    for index, action in enumerate(WORLD_ROW_SEARCH, start=1):
        check_pause()
        response = runner.wait(runner.worlds_screen, 7, "Worlds while looking for the disposable LAN listing")
        if focused_causeway(runner, crop):
            runner.record("disposable-lan-companion-selected", response)
            runner.activate_world(lambda: focused_causeway(runner, crop), check_pause,
                                  join_progressed=join_progressed)
            return
        shutil.copy2(runner.current, navigation / f"{index:02}-before-{action}.jpg")
        runner.control.press(action, duration=.12)
        time.sleep(.62)
    runner.record("companion-row-unverified", response)
    raise Blocked("Could not verify focus on the disposable LAN companion listing")


def companion_state(log, check_pause, after=-1, *, prefix="MUSHROOM_CLIENT_PORTAL_STATE "):
    # A newly joined retail client can reach its HUD while the disposable
    # fixture is still creating the two ticking areas and initial state.
    deadline = time.monotonic() + (24 if after < 0 else 6)
    while time.monotonic() < deadline:
        check_pause()
        for line in reversed(read_log(log).splitlines()):
            if "MUSHROOM_SWITCH_COMPANION_SETUP_ERROR " in line:
                raise Blocked(line.split("MUSHROOM_SWITCH_COMPANION_SETUP_ERROR ", 1)[1])
            if "Player connected:" in line:
                break  # Earlier samples belong to the previous LAN session.
            if "Player disconnected:" in line:
                raise GameplayLanDisconnect("The disposable LAN server lost the player during gameplay.")
            if prefix in line:
                state = json.loads(line.split(prefix, 1)[1])
                if state["tick"] > after:
                    return state
                break
        time.sleep(.14)
    raise Blocked("No fresh read-only server observation of the player and original companion")


def lan_state_sampler(runner, check_pause, log, *, prefix="MUSHROOM_CLIENT_PORTAL_STATE "):
    original = None
    attempted_rejoin = False

    def sample(after=-1):
        nonlocal original, attempted_rejoin
        try:
            state = companion_state(log, check_pause, after, prefix=prefix)
        except GameplayLanDisconnect:
            if attempted_rejoin or original is None:
                raise
            attempted_rejoin = True
            check_pause()
            screen = runner.wait(lambda s: classify_screen(s) == "disconnected" or runner.worlds_screen(s),
                                 10, "the disconnect from the owned disposable LAN world")
            runner.record("disposable-lan-gameplay-disconnect", screen)
            joined = join_companion_world(runner, check_pause, log)
            state = companion_state(log, check_pause, after, prefix=prefix)
            if (state.get("owner"), state.get("dog")) != original or state["dogHealth"] <= 0:
                raise Blocked("Rejoining the same disposable server did not verify the original player and living dog.")
            runner.report["lan_gameplay_rejoin"] = {"after_tick": after, "resumed_tick": state["tick"]}
            runner.record("disposable-lan-gameplay-rejoined", joined)
        if original is None:
            original = state.get("owner"), state.get("dog")
        return state

    return sample


def join_companion_world(runner, check_pause, log=None):
    def pack_prompt(screen):
        return contains(screen, "Download Everything") and contains(screen, "Join")

    def connection_events():
        return re.findall(r"\bPlayer (connected|disconnected|Spawned):", read_log(log)) if log else []

    def latest_connection_event():
        fresh = connection_events()[before_join:]
        return fresh[-1] if fresh else None

    def entry_finished(screen):
        return (has_hud(screen) or nethernet_disconnect(screen) or lan_disconnect_code(screen) is not None
                or (runner.worlds_screen(screen) and latest_connection_event() == "disconnected"))

    def wait_for_entry(predicate, description):
        nonlocal waited_after_spawn
        seconds = 55
        while True:
            try:
                return runner.wait(predicate, seconds, description)
            except ScreenTimeout as error:
                event = latest_connection_event()
                loading = classify_screen(error.screen) == "joining" or contains(error.screen, "Loading...")
                # Bedrock can spawn the player before the Switch finishes rendering the HUD.
                if loading and event == "Spawned" and not waited_after_spawn:
                    check_pause()
                    waited_after_spawn = True
                    runner.record("disposable-lan-spawned-still-loading", error.screen)
                    seconds = 15
                    continue
                if loading and event in ("connected", "Spawned"):
                    runner.record("disposable-lan-connected-still-loading", error.screen)
                    raise StalledLanJoin("The disposable LAN server accepted the Switch, but the client stayed on Loading.") from error
                if runner.worlds_screen(error.screen) and event in (None, "disconnected"):
                    return error.screen
                raise

    nethernet_disconnects = 0
    nethernet_before_entry = 0
    for retry in (False, True):
        before_join = len(connection_events())
        waited_after_spawn = False
        select_causeway(runner, check_pause, retry=retry, join_progressed=lambda: latest_connection_event() is not None)
        joined = wait_for_entry(lambda screen: pack_prompt(screen) or entry_finished(screen),
                                "the disposable LAN world HUD or its required pack prompt")
        if pack_prompt(joined):
            runner.record("qa-required-pack-prompt", joined)
            check_pause()
            runner.control.press("a", duration=.27)
            joined = wait_for_entry(entry_finished, "the LAN HUD after the QA pack download")
        if has_hud(joined):
            return joined
        error_code = lan_disconnect_code(joined)
        if error_code:
            runner.record(f"disposable-lan-{error_code}-disconnect", joined)
            if retry:
                issue = {
                    "guardian": "Microsoft Guardian authentication failed",
                    "kelp": "Minecraft timed out with Kelp",
                    "terracotta": "Minecraft lost its LAN connection with Terracotta",
                }
                raise Blocked(f"{issue[error_code]} on the final disposable LAN join.")
        elif nethernet_disconnect(joined):
            runner.record("disposable-lan-nethernet-disconnect", joined)
            if log is not None:
                nethernet_disconnects += 1
                if latest_connection_event() is None:
                    nethernet_before_entry += 1
        else:
            runner.record("disposable-lan-returned-to-worlds", joined)
        check_pause()
        if error_code == "guardian":
            # Back can return to Worlds without refreshing the rejected Microsoft session.
            lane_recovery.native_relaunch(runner, joined)
    if nethernet_before_entry == 2:
        raise StalledLanJoin("NetherNet reported a disconnect on both joins before the disposable server saw the player.")
    if nethernet_disconnects == 2:
        raise StalledLanJoin("NetherNet reported a disconnect before gameplay on both disposable LAN joins.")
    raise Blocked("The client disconnected before gameplay on both verified disposable LAN joins.")


def replacement_server_run(run):
    match = re.fullmatch(r"(supervised-(?:causeway(?:-candidate)?|companion-(?:feed|stay|rescue)))-"
                         r"(\d{8}T\d{12}Z)(?:-s(\d{1,9}))?", run)
    if not match:
        raise Blocked("Could not name a new disposable server for this LAN retry.")
    scenario, stamp, seed = match.groups()
    if scenario.startswith("supervised-companion-") and seed is None:
        seed = stamp[-5:-1]
    new_stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    return f"{scenario}-{new_stamp}" + (f"-s{seed}" if seed is not None else "")


@contextmanager
def joined_lan(runner, check_pause):
    server_run = runner.directory.name
    if getattr(runner.args, "rescue_roundtrip", False) is True:
        match = re.fullmatch(r"supervised-supply-escort-(\d{8}T\d{12}Z(?:-s\d{1,9})?)", server_run)
        if not match:
            raise Blocked("Expected a generated ID for the disposable supply escort.")
        server_run = f"supervised-companion-rescue-{match[1]}"
        runner.report["lan_server_run"] = server_run
    for attempt in range(2):
        runner.report.pop("fixture_probe_sha256", None)
        with lan(runner, check_pause, server_run=server_run) as log:
            probe = companion_probe_digest(log)
            if probe:
                runner.report["fixture_probe_sha256"] = probe
            try:
                joined = join_companion_world(runner, check_pause, log)
            except StalledLanJoin:
                if attempt:
                    runner.report["lan_transport_exhausted"] = True
                    raise
            else:
                yield log, joined
                return
        check_pause()
        if runner.report.get("server_stop_verified") is not True:
            raise Blocked("The stalled disposable LAN server did not confirm a clean shutdown.")
        restart_deadline = getattr(runner.args, "restart_lan_attempt_deadline", None)
        if restart_deadline is not None:
            restart_deadline()
        assert_idle(runner, stopped_lan_join=True)
        for name in ("bds", "relay", "lan-proxy", "lan-proxy-attempt-1"):
            log = runner.directory / f"{name}.log"
            if log.exists():
                log.rename(log.with_name(f"first-join-{log.name}"))
        server_run = replacement_server_run(server_run)
        runner.report["lan_join_replacement"] = server_run


def assert_safe(state, dog):
    if (state["dog"] != dog or state["dogHealth"] != 20 or state["dogInWater"]
            or state["dogPosition"]["y"] < 110.98 or state["playerInWater"]
            or state["position"]["y"] < 110.98):
        raise AssertionError(
            f"Dry follow failed at tick {state['tick']}. Dog {state['dog']} at {state['dogPosition']} "
            f"with {state['dogHealth']} HP and inWater={state['dogInWater']}."
        )
    return state


def move_toward(runner, state, target, leg, sample, check_pause):
    for _ in range(11):
        check_pause()
        difference = target - state["position"]["x"]
        if abs(difference) < .75:
            return state
        duration = max(.12, min(.8, abs(difference) / 4.45))
        runner.control.press("forward" if difference > 0 else "back", duration=duration)
        time.sleep(.21)
        following = assert_safe(sample(state["tick"]), state["dog"])
        if abs(following["position"]["x"] - state["position"]["x"]) > .15:
            checks = runner.report["movement_checks"]
            checks.append({"leg": leg, "before": state["position"], "after": following["position"],
                           "tick": following["tick"]})
            gameplay_receipt(runner, f"movement-confirmed-{len(checks)}",
                             runner.wait(has_hud, 8, "fresh causeway gameplay HUD"))
        state = following
    raise Blocked(f"Controller movement did not reach the {leg} target")


LOOK_YAW_DEGREES_PER_SECOND = 175
LOOK_PITCH_DEGREES_PER_SECOND = 160


def turn_horizontally(runner, degrees):
    runner.control.press("look-right" if degrees > 0 else "look-left",
                         duration=max(.06, min(.40, abs(degrees) / LOOK_YAW_DEGREES_PER_SECOND)))


def mushroom_angles(state):
    # The causeway probe reports feet, while the companion probe includes the eyes.
    us = state.get("head") or {**state["position"], "y": state["position"]["y"] + 1.52}
    dog = state["dogPosition"]
    dx, dz = dog["x"] - us["x"], dog["z"] - us["z"]
    yaw = math.degrees(math.atan2(-dx, dz))
    pitch = math.degrees(math.atan2(us["y"] - dog["y"] - .22, math.hypot(dx, dz)))
    return yaw, pitch


def adjust_companion_view(runner, turn, tilt):
    if abs(turn) > abs(tilt):
        turn_horizontally(runner, turn)
    else:
        runner.control.press("look-down" if tilt > 0 else "look-up",
                             duration=max(.06, min(.40, abs(tilt) / LOOK_PITCH_DEGREES_PER_SECOND)))


def frame_companion(runner, state, sample, check_pause):
    """Look back for the last shot without walking or using the held item."""
    original = state["dog"]
    for remaining in range(8, -1, -1):
        if state["dog"] != original:
            raise AssertionError("The original Mushroom changed during the final camera turn.")
        yaw, pitch = mushroom_angles(state)
        turn = (yaw - state["rotation"]["y"] + 180) % 360 - 180
        tilt = pitch - state["rotation"]["x"]
        centered = max(abs(turn), abs(tilt)) <= 10
        if centered or not remaining:
            runner.report["companion_view"] = {"tick": state["tick"], "dog": original,
                                                "centered": centered, "turn": turn, "tilt": tilt}
            return state
        check_pause()
        adjust_companion_view(runner, turn, tilt)
        time.sleep(.12)
        state = sample(state["tick"])


def wait_for_dog(runner, state, side, target_reached, sample, *, final_view=None):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        state = assert_safe(sample(state["tick"]), state["dog"])
        runner.gameplay_screen()
        if target_reached(state["dogPosition"]["x"]) and state["dogDry"]:
            runner.report["direction_outcomes"].append({
                "side": side, "original_dog": state["dog"], "position": state["dogPosition"],
                "health": state["dogHealth"], "tick": state["tick"],
            })
            # Keep the fixed heading until both movement legs are complete.
            if final_view:
                dog = state["dog"]
                state = frame_companion(runner, state, lambda tick: assert_safe(sample(tick), dog), final_view)
            runner.record(f"same-dog-dry-{side}-bank", runner.gameplay_screen())
            return state
    raise AssertionError(
        f"Original dog {state['dog']} did not reach the dry {side} bank in 20 seconds. "
        f"Dog at {state['dogPosition']} with {state['dogHealth']} HP, player at {state['position']}."
    )


def causeway_heading_ready(state):
    return abs(state["rotation"]["y"] + 90) <= 4


def starting_bank(state):
    position = state["position"]
    if (abs(position["z"] - 268.5) > .75 or not causeway_heading_ready(state)
            or not state["dog"] or not state["playerDry"] or not state["dogDry"]):
        raise Blocked("The LAN fixture did not stage the reviewed dry path and companion")
    for side, x in (("west", 15.5), ("east", 29.53)):
        if abs(position["x"] - x) <= .75:
            return side
    raise Blocked(f"The LAN fixture started outside its known banks at {position}")


def sample_causeway_start(sample):
    state = sample()
    # Retail clients have taken over eight seconds to report the fixture's turn.
    heading_deadline = time.monotonic() + 18
    while not causeway_heading_ready(state) and time.monotonic() < heading_deadline:
        state = sample(state["tick"])
    return state, starting_bank(state)


def verify_causeway(runner, check_pause):
    runner.report.update(
        movement_checks=[], direction_outcomes=[], server_version=runner.args.lan["server_version"],
        requested_addon_sha256=runner.args.lan["addon_sha256"],
    )
    with joined_lan(runner, check_pause) as (log, joined):
        with leave_owned(runner):
            runner.record("companion-lan-hud", joined)
            sample = lan_state_sampler(runner, check_pause, log)
            state, beginning = sample_causeway_start(sample)
            dog = state["dog"]
            assert_safe(state, dog)
            runner.report.update(starting_bank=beginning, original_dog=dog)
            runner.verify_inventory(1)
            other_side = "east" if beginning == "west" else "west"
            for side in (other_side, beginning):
                state = move_toward(runner, state, 23.9, f"{side}bound midspan", sample, check_pause)
                if side == other_side:
                    hold_until = time.monotonic() + 14
                    while time.monotonic() < hold_until:
                        state = assert_safe(sample(state["tick"]), dog)
                        runner.gameplay_screen()
                    runner.record("midspan-hold-same-dog", runner.gameplay_screen())
                target, dog_reached = CAUSEWAY_BANKS[side]
                state = move_toward(runner, state, target, f"{side} bank", sample, check_pause)
                state = wait_for_dog(runner, state, side, dog_reached, sample,
                                     final_view=check_pause if side == beginning else None)
    if not runner.report["server_stop_verified"]:
        raise Blocked("The disposable Bedrock server did not confirm its clean shutdown. See bds.log.")
    return "The original 20-HP dog stayed dry in the midspan samples and reached both banks. Save & Quit returned to Worlds."
