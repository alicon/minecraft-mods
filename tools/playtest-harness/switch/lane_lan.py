"""Resume a verified copy of the causeway on Bedrock Dedicated Server/LAN."""

from contextlib import ExitStack, contextmanager, suppress
import json
import re
import shutil
import subprocess
import time

from lane_scenarios import assert_idle, gameplay_receipt, leave_owned
from local_smoke import focused_world_crop
from realm_smoke import Blocked, contains, has_hud, is_title


def ssh(config):
    return [
        "/usr/bin/ssh", "-F", config["config"], "-o", "ControlMaster=no",
        "-o", "ControlPath=none", "-o", "ConnectTimeout=5", "-o", "ServerAliveInterval=8",
        "-o", "ServerAliveCountMax=2", config["host"],
    ]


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


def await_log(process, log, marker, description, seconds, check_pause):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        check_pause()
        value = read_log(log)
        if process.poll() is not None:
            last = value.splitlines()[-1:] or ["no service output"]
            raise Blocked(f"{description} exited with {process.returncode}: {last[0]}")
        if marker in value:
            return
        time.sleep(.35)
    raise Blocked(f"{description} did not report {marker!r} in {seconds} seconds. See {log.name}.")


@contextmanager
def lan(runner, check_pause):
    config = runner.args.lan
    logs = {name: runner.directory / f"{name}.log" for name in ("bds", "relay", "lan-proxy")}

    def record_stop():
        runner.report["server_stop_verified"] = "Quit correctly" in read_log(logs["bds"])

    with ExitStack() as stack:
        stack.callback(record_stop)
        server = stack.enter_context(service(
            [*ssh(config["server"]), runner.directory.name], logs["bds"], stop_command=b"stop\n",
        ))
        relay_ssh = ssh(config["relay"])
        relay = stack.enter_context(service(
            [*relay_ssh[:-1], "-tt", relay_ssh[-1], "timeout --kill-after=5s 275s python3 -u "
             "~/.local/share/mushroom-switch-supervisor/lan-relay.py"], logs["relay"],
        ))
        proxy = stack.enter_context(service(config["proxy"], logs["lan-proxy"]))
        await_log(relay, logs["relay"], "Switch discovery relay ready", "Pi LAN relay", 8, check_pause)
        await_log(server, logs["bds"], "MUSHROOM_CLIENT_IRON_PORTAL_WORLD_READY",
                  "Bedrock Dedicated Server causeway", 48, check_pause)
        await_log(proxy, logs["lan-proxy"], "(Mushroom Switch Expedition QA (companion),",
                  "Mac LAN proxy advertisement", 28, check_pause)
        yield logs["bds"]


def focused_causeway(runner, crop):
    if not focused_world_crop(runner.current, crop, full_width=True):
        return False
    selection = "\n".join(runner.read_detail(crop)["lines"]).lower()
    return (
        contains(selection, "Mushroom") and contains(selection, "Expedition")
        and bool(re.search(r"\(companio[mn][)/]", selection))
    )


def select_causeway(runner, check_pause):
    # Loading and advertising the cloned world can outlast the initial
    # controller assignment. Recheck and recover at the point of selection.
    response = assert_idle(runner)
    if is_title(response):
        check_pause()
        runner.control.press("a")
        runner.wait(runner.worlds_screen, 25, "Worlds after Play")
    crop = runner.directory / "focused-lan-row.jpg"
    navigation = runner.directory / "lan-navigation"
    navigation.mkdir()
    # Moving down into this list jumps to the last-used local row. Moving up
    # from a local row visits the LAN listing above it.
    actions = ["down"] * 2 + ["up"] * 20 + ["down"] * 3 + ["up"] * 10
    for index, action in enumerate(actions, start=1):
        check_pause()
        response = runner.wait(runner.worlds_screen, 7, "Worlds while looking for the disposable LAN listing")
        if focused_causeway(runner, crop):
            runner.record("disposable-lan-companion-selected", response)
            runner.activate_world(lambda: focused_causeway(runner, crop), check_pause)
            return
        shutil.copy2(runner.current, navigation / f"{index:02}-before-{action}.jpg")
        runner.control.press(action, duration=.12)
        time.sleep(.62)
    runner.record("companion-row-unverified", response)
    raise Blocked("Could not verify focus on the disposable LAN companion listing")


def companion_state(log, check_pause, after=-1):
    deadline = time.monotonic() + 6
    prefix = "MUSHROOM_CLIENT_PORTAL_STATE "
    while time.monotonic() < deadline:
        check_pause()
        for line in reversed(read_log(log).splitlines()):
            if prefix in line:
                state = json.loads(line.split(prefix, 1)[1])
                if state["tick"] > after:
                    return state
                break
        time.sleep(.14)
    raise Blocked("No fresh read-only server observation of the player and original companion")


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


def wait_for_dog(runner, state, side, target_reached, sample):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        state = assert_safe(sample(state["tick"]), state["dog"])
        runner.gameplay_screen()
        if target_reached(state["dogPosition"]["x"]) and state["dogDry"]:
            runner.report["direction_outcomes"].append({
                "side": side, "original_dog": state["dog"], "position": state["dogPosition"],
                "health": state["dogHealth"], "tick": state["tick"],
            })
            runner.record(f"same-dog-dry-{side}-bank", runner.gameplay_screen())
            return state
    raise AssertionError(
        f"Original dog {state['dog']} did not reach the dry {side} bank in 20 seconds. "
        f"Dog at {state['dogPosition']} with {state['dogHealth']} HP, player at {state['position']}."
    )


def verify_causeway(runner, check_pause):
    runner.report.update(
        movement_checks=[], direction_outcomes=[], server_version=runner.args.lan["server_version"],
        addon_sha256=runner.args.lan["addon_sha256"],
    )
    with lan(runner, check_pause) as log:
        select_causeway(runner, check_pause)
        joined = runner.wait(lambda s: has_hud(s) or (contains(s, "Download Everything") and contains(s, "Join")),
                             55, "the disposable LAN world HUD or its required pack prompt")
        if not has_hud(joined):
            runner.record("qa-required-pack-prompt", joined)
            check_pause()
            runner.control.press("a", duration=.27)
            joined = runner.wait(has_hud, 55, "the LAN HUD after the QA pack download")
        with leave_owned(runner):
            runner.record("companion-lan-hud", joined)
            def sample(after=-1):
                return companion_state(log, check_pause, after)

            state = sample()
            dog = "-4294967294"
            position = state["position"]
            if (abs(position["x"] - 29.53) > .75 or abs(position["z"] - 268.5) > .75
                    or abs(state["rotation"]["y"] + 90) > 4 or state["dog"] != dog):
                raise Blocked("The copied east-bank save did not match the reviewed position and original dog")
            assert_safe(state, dog)
            runner.verify_inventory(1)
            state = move_toward(runner, state, 23.9, "westbound midspan", sample, check_pause)
            hold_until = time.monotonic() + 14
            while time.monotonic() < hold_until:
                state = assert_safe(sample(state["tick"]), dog)
                runner.gameplay_screen()
            runner.record("midspan-hold-same-dog", runner.gameplay_screen())
            state = move_toward(runner, state, 18.8, "west bank", sample, check_pause)
            state = wait_for_dog(runner, state, "west", lambda x: x < 20, sample)
            state = move_toward(runner, state, 29.6, "east bank", sample, check_pause)
            wait_for_dog(runner, state, "east", lambda x: x >= 25, sample)
    if not runner.report["server_stop_verified"]:
        raise Blocked("The disposable Bedrock server did not confirm its clean shutdown. See bds.log.")
    return "The original 20-HP dog stayed dry midspan and reached both banks. Save & Quit returned to Worlds."
