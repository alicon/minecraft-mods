"""Drive ordinary Mushroom interactions on the retail Switch."""

import math
import time

from lane_lan import joined_lan, lan_state_sampler
from lane_scenarios import gameplay_receipt, leave_owned
from lane_trial import RESCUE_TIMEOUT, SETTLE_TICKS
from realm_smoke import Blocked


LOOK_YAW_DEGREES_PER_SECOND = 175
LOOK_PITCH_DEGREES_PER_SECOND = 160
AIM_RANGE = 3
AIM_RANGE_WAIT_SECONDS = 12


def separation(first, second):
    return math.dist(tuple(first[axis] for axis in ("x", "y", "z")),
                     tuple(second[axis] for axis in ("x", "y", "z")))


def east_turn(state):
    return (-90 - state["rotation"]["y"] + 180) % 360 - 180


def turn_horizontally(runner, degrees):
    runner.control.press("look-right" if degrees > 0 else "look-left",
                         duration=max(.06, min(.40, abs(degrees) / LOOK_YAW_DEGREES_PER_SECOND)))


def check_feed(before, after):
    expected = min(before["maxHealth"], before["dogHealth"] + 4)
    if (after["dogHealth"] != expected or after["food"] != before["food"] - 1
            or after["sitting"] != before["sitting"]):
        raise AssertionError(
            f"Feeding changed health {before['dogHealth']} to {after['dogHealth']} and beef "
            f"{before['food']} to {after['food']}. Expected {expected} health, one piece used, and the same stay order."
        )


def mushroom_angles(state):
    us, dog = state["head"], state["dogPosition"]
    dx, dz = dog["x"] - us["x"], dog["z"] - us["z"]
    yaw = math.degrees(math.atan2(-dx, dz))
    pitch = math.degrees(math.atan2(us["y"] - dog["y"] - .22, math.hypot(dx, dz)))
    return yaw, pitch


def within_aim_range(state):
    head, dog = state["head"], state["dogPosition"]
    return math.hypot(dog["x"] - head["x"], dog["z"] - head["z"]) <= AIM_RANGE


def aim_at_mushroom(runner, state, sample, check_pause):
    range_deadline = None
    for turns_remaining in range(16, -1, -1):
        if state["aim"] == state["dog"]:
            return state
        if not turns_remaining:
            break
        if not within_aim_range(state):
            # The fixture's ray is three blocks long. Give a wandering dog time
            # to return without spending the camera corrections out of reach.
            if range_deadline is None:
                range_deadline = time.monotonic() + AIM_RANGE_WAIT_SECONDS
            wait = {"start_tick": state["tick"]}
            runner.report.setdefault("companion_aim_range_waits", []).append(wait)
            while state["aim"] != state["dog"] and not within_aim_range(state):
                check_pause()
                if time.monotonic() >= range_deadline:
                    raise Blocked("The controller could not aim at the original Mushroom.")
                state = sample(state["tick"])
            wait["return_tick"] = state["tick"]
            if state["aim"] == state["dog"]:
                return state
        check_pause()
        yaw, pitch = mushroom_angles(state)
        turn = (yaw - state["rotation"]["y"] + 180) % 360 - 180
        tilt = pitch - state["rotation"]["x"]
        if abs(turn) > abs(tilt):
            turn_horizontally(runner, turn)
        else:
            runner.control.press("look-down" if tilt > 0 else "look-up",
                                 duration=max(.06, min(.40, abs(tilt) / LOOK_PITCH_DEGREES_PER_SECOND)))
        # The probe logs every five ticks. Let the pulse settle before using its ray.
        time.sleep(.12)
        state = sample(state["tick"])
    raise Blocked("The controller could not aim at the original Mushroom.")


def center_use_aim(runner, state, sample, check_pause):
    yaw, pitch = mushroom_angles(state)
    turn = (yaw - state["rotation"]["y"] + 180) % 360 - 180
    tilt = pitch - state["rotation"]["x"]
    if max(abs(turn), abs(tilt)) <= 6:
        return state
    check_pause()
    if abs(turn) > abs(tilt):
        runner.control.press("look-right" if turn > 0 else "look-left",
                             duration=max(.06, min(.14, abs(turn) / LOOK_YAW_DEGREES_PER_SECOND)))
    else:
        runner.control.press("look-down" if tilt > 0 else "look-up",
                             duration=max(.06, min(.14, abs(tilt) / LOOK_PITCH_DEGREES_PER_SECOND)))
    time.sleep(.12)
    return sample(state["tick"])


def use_on_mushroom(runner, before, sample, check_pause, effect):
    before = aim_at_mushroom(runner, before, sample, check_pause)
    latest = before
    effect_fields = ("held", "food", "dogHealth", "sitting")

    def unchanged(state):
        return (state["interactions"] == before["interactions"]
                and all(state[key] == before[key] for key in effect_fields))

    for attempt in range(2):
        check_pause()
        runner.control.press("use", duration=.14)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            latest = sample(latest["tick"])
            if latest["interactions"] > before["interactions"] and effect(latest):
                return latest
        if latest["interactions"] > before["interactions"]:
            return latest  # Let the scenario evaluate the acknowledged effect.
        if attempt or not unchanged(latest):
            break

        missed = latest
        release = missed["sitting"] and missed["held"] is None
        if latest["aim"] == before["dog"]:
            if release:
                runner.record("companion-release-use-missed", runner.gameplay_screen())
            # A delayed first Use can arrive while the capture is reading HDMI.
            latest = sample(latest["tick"])
        if latest["interactions"] > before["interactions"]:
            return latest
        if not unchanged(latest):
            break
        latest = aim_at_mushroom(runner, latest, sample, check_pause)
        if latest["interactions"] > before["interactions"]:
            return latest
        if not unchanged(latest):
            break
        # A ray grazing the dog can register on the server without sending Use.
        adjusted = False
        for _ in range(2):
            centered = center_use_aim(runner, latest, sample, check_pause)
            if centered is latest:
                break
            adjusted = adjusted or centered["rotation"] != latest["rotation"]
            latest = centered
            if latest["interactions"] > before["interactions"]:
                return latest
            if not unchanged(latest):
                break
        if not unchanged(latest):
            break
        if latest["aim"] != before["dog"]:
            latest = aim_at_mushroom(runner, latest, sample, check_pause)
            if latest["interactions"] > before["interactions"]:
                return latest
            if not unchanged(latest):
                break
        runner.report.setdefault("companion_use_retries", []).append(
            {"missed_tick": missed["tick"], "reaimed_tick": latest["tick"],
             "aim_was_on_target": missed["aim"] == before["dog"],
             "aim_adjusted": adjusted, "release_aim_adjusted": release and adjusted},
        )
    runner.record("companion-use-unacknowledged", runner.gameplay_screen())
    raise Blocked("The server did not receive the controller Use on Mushroom.")


def walk(runner, state, x, origin, sample, check_pause):
    """Reach an X coordinate on the stay fixture's raised center lane."""
    for _ in range(24):
        check_pause()
        pos = state["position"]
        lane_offset = pos["z"] - origin["z"]
        if pos["y"] < origin["y"] - .75 or abs(lane_offset) > 2.5:
            raise Blocked("The controller left the safe lane while checking Mushroom's stay.")
        remaining = x - pos["x"]
        if abs(remaining) <= .38 and abs(lane_offset) <= .45:
            return state
        # Aiming at Mushroom can turn the player perpendicular to the lane.
        # Face east before either of the stick axes can move the player.
        turn = east_turn(state)
        if abs(turn) > 12:
            turn_horizontally(runner, turn)
        elif abs(lane_offset) > .45:
            runner.control.press("strafe-left" if lane_offset > 0 else "strafe-right", duration=.16)
        else:
            runner.control.press("forward" if remaining > 0 else "back",
                                 duration=max(.11, min(.55, abs(remaining) / 4.5)))
        time.sleep(.14)
        state = sample(state["tick"])
    raise Blocked("The controller did not reach the marked spot for checking Mushroom.")


def escort_across_ice(runner, start, sample, check_pause):
    state = start
    origin = start["position"]
    # Feeding can leave the camera pointed almost 180 degrees away from the ledge.
    for turns_remaining in range(12, -1, -1):
        check_pause()
        turn = east_turn(state)
        if abs(turn) <= 7:
            break
        if not turns_remaining:
            raise Blocked("The controller could not face the rescue ledge after feeding Mushroom.")
        turn_horizontally(runner, turn)
        state = sample(state["tick"])

    approach_steps = 18
    for step in range(approach_steps + 6):
        check_pause()
        position = state["position"]
        if position["y"] < origin["y"] - 1:
            raise Blocked("The player slipped off the ledge while steering.")
        if state["supplies"]:
            break
        turn = east_turn(state)
        goal_x = origin["x"] - 9
        goal_z = origin["z"]
        drop = state.get("suppliesPosition")
        tracking = drop is not None and position["x"] <= origin["x"] - 2.5 and abs(drop["y"] - origin["y"]) < .6
        if tracking:
            # Item momentum can put the drop over the edge. Approach it from
            # the inside of the three-block-wide ledge after leaving the pen.
            goal_x = max(goal_x, min(origin["x"] - 4, drop["x"]))
            goal_z = max(goal_z - .85, min(goal_z + .85, drop["z"]))
        if step == approach_steps:
            # Slow controller pulses can leave the player just short of a safe drop.
            if not (tracking and drop["x"] == goal_x and drop["z"] == goal_z
                    and 1.75 < separation(position, drop) <= 3):
                break
        lateral = goal_z - position["z"]
        remaining = goal_x - position["x"]
        if abs(turn) > 7:
            turn_horizontally(runner, turn)
        elif abs(lateral) > (.15 if tracking else .35):
            duration = max(.065, min(.14, abs(lateral) / 4.5)) if tracking else .12
            runner.control.press("strafe-right" if lateral > 0 else "strafe-left", duration=duration)
        elif not tracking or abs(remaining) > .3:
            duration = max(.07, min(.28, abs(remaining) / 4.5)) if tracking else .28
            runner.control.press("back" if remaining < 0 else "forward", duration=duration)
        state = sample(state["tick"])
    settle_ticks = getattr(runner.args, "rescue_settle_ticks", 0)
    drop = state.get("suppliesPosition")
    if drop is not None and not state["supplies"] and separation(state["position"], drop) <= 1.75:
        # The last pulse can still carry the player into pickup range on ice.
        settle_ticks = max(settle_ticks, SETTLE_TICKS)
        runner.report["rescue_drop_settle_ticks"] = settle_ticks
    until = state["tick"] + settle_ticks
    while not state["supplies"] and state["tick"] < until:
        state = sample(state["tick"])
        if state["position"]["y"] < start["position"]["y"] - 1:
            raise Blocked("The player slipped off the ledge while steering.")
    if not state["supplies"] or state["tick"] > until:
        runner.report["rescue_pickup_timeout"] = state
        raise Blocked(RESCUE_TIMEOUT)

    runner.report["supplies_recovered"] = state
    if abs(state["position"]["x"] - start["position"]["x"]) > .15:
        runner.report["movement_checks"] = [{"before": start["position"], "after": state["position"],
                                             "tick": state["tick"]}]
    deadline = time.monotonic() + 14
    while time.monotonic() < deadline:
        if state["dogHealth"] < start["dogHealth"] or state["dogPosition"]["y"] < start["dogPosition"]["y"] - 1:
            raise AssertionError("Mushroom was hurt or slipped off the ledge during the rescue.")
        if separation(state["dogPosition"], state["position"]) < 4.5:
            runner.report["arrival"] = state
            gameplay_receipt(runner, "mushroom-and-supplies-across-ice", runner.gameplay_screen())
            return "The original Mushroom healed and reached the far end of the icy ledge with the recovered supplies."
        state = sample(state["tick"])
    runner.report["rescue_follow_timeout"] = state
    raise AssertionError("The original Mushroom did not reach the player after the supplies were recovered.")


def verify_stay(runner, start, sample, check_pause):
    if start["sitting"]:
        raise Blocked("The stay fixture did not start with a following dog.")
    for _ in range(9):
        if start["held"] is None:
            break
        check_pause()
        runner.control.press("r", duration=.12)
        start = sample(start["tick"])
    else:
        raise Blocked("The controller could not select an empty hotbar slot.")
    seated = use_on_mushroom(runner, start, sample, check_pause, lambda s: s["sitting"])
    if not seated["sitting"]:
        raise AssertionError("An empty-hand Use reached Mushroom but he did not sit.")
    runner.report["seated"] = seated
    gameplay_receipt(runner, "mushroom-sits", runner.gameplay_screen())
    origin = start["position"]
    home = origin["x"]
    away = home - (5.25 + start["seed"] % 3)
    left = walk(runner, seated, away, origin, sample, check_pause)
    until_tick = left["tick"] + 35
    while left["tick"] < until_tick:
        if not left["sitting"] or separation(left["dogPosition"], seated["dogPosition"]) > .7:
            raise AssertionError("Mushroom left his sit spot while the owner was still nearby.")
        left = sample(left["tick"])
    runner.report["stayed"] = left
    gameplay_receipt(runner, "mushroom-stays-while-owner-leaves", runner.gameplay_screen())
    # Mushroom can move while the client loads. Return to interaction range of
    # his actual sit spot using the same two-block spacing as the fixture start.
    back = walk(runner, left, left["dogPosition"]["x"] - 2.0, origin, sample, check_pause)
    runner.report["before_follow"] = back
    released = use_on_mushroom(runner, back, sample, check_pause, lambda s: not s["sitting"])
    if released["sitting"]:
        raise AssertionError("The second empty-hand Use reached Mushroom but he did not stand.")
    left = walk(runner, released, away, origin, sample, check_pause)
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if (not left["sitting"] and separation(left["dogPosition"], left["position"]) <= 4.5
                and separation(left["dogPosition"], seated["dogPosition"]) >= 2.5):
            runner.report["followed"] = left
            gameplay_receipt(runner, "original-mushroom-follows-again", runner.gameplay_screen())
            return "Mushroom stayed while the player walked away, then followed again after an empty-hand cue."
        left = sample(left["tick"])
    raise AssertionError("Mushroom stood after the cue but did not follow the owner.")


def bring_rescue_supplies_home(runner, origin, sample, check_pause):
    recovered = runner.report["arrival"]
    # Stay on the observed center line of the same ledge. The variation seed
    # sets the delivery spot on the wide part of the camp approach.
    target_x = origin["position"]["x"] + (origin["seed"] % 3) * .4

    def assert_return_safe(state):
        if not state["supplies"]:
            raise AssertionError("The player lost the recovered supplies on the return.")
        if (state["dogHealth"] < recovered["dogHealth"]
                or state["dogPosition"]["y"] < origin["position"]["y"] - 1):
            raise AssertionError("The original Mushroom was hurt or fell while returning to camp.")

    def sample_return(after):
        state = sample(after)
        assert_return_safe(state)
        return state

    state = walk(runner, recovered, target_x, origin["position"], sample_return, check_pause)
    if abs(state["position"]["x"] - recovered["position"]["x"]) < 3:
        raise Blocked("The controller did not travel from the supply ledge back to camp.")
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        check_pause()
        assert_return_safe(state)
        dog_x = state["dogPosition"]["x"]
        if abs(dog_x - target_x) < 3 and abs(dog_x - recovered["dogPosition"]["x"]) >= 2:
            runner.report["rescue_return"] = state
            gameplay_receipt(runner, "original-mushroom-and-supplies-back-at-camp", runner.gameplay_screen())
            return "The Switch player fed Mushroom, recovered the supplies, and brought both the supplies and the original dog back to camp."
        state = sample_return(state["tick"])
    raise AssertionError("The original Mushroom did not follow the recovered supplies back to camp.")


def verify_companion(runner, check_pause):
    case = runner.args.companion_case
    runner.args.lan = dict(runner.args.lan, ready_marker="MUSHROOM_SWITCH_COMPANION_READY " + case)
    runner.report.update(companion_case=case, server_version=runner.args.lan["server_version"],
                         requested_addon_sha256=runner.args.lan["addon_sha256"])
    if case == "rescue":
        runner.report["rescue_settle_ticks"] = getattr(runner.args, "rescue_settle_ticks", 0)
        release = getattr(runner.args, "rescue_release", None)
        if release:
            runner.report["rescue_release"] = release
    with joined_lan(runner, check_pause) as (log, _):
        probe = runner.report.get("fixture_probe_sha256")
        if case == "rescue" and release and (not probe or probe != getattr(runner.args, "rescue_probe_sha256", None)):
            runner.args.rescue_settle_ticks = runner.report["rescue_settle_ticks"] = 0
            runner.report.pop("rescue_release")
        with leave_owned(runner):
            read_state = lan_state_sampler(runner, check_pause, log, prefix="MUSHROOM_SWITCH_COMPANION_STATE ")
            start = read_state()
            if start["scenario"] != case or not start["dog"] or start["dogHealth"] <= 0:
                raise Blocked("The disposable world did not stage the requested companion case.")

            def sample(after):
                state = read_state(after)
                if state["dog"] != start["dog"] or state["owner"] != start["owner"] or state["dogHealth"] <= 0:
                    raise AssertionError("The original living companion was lost during the case.")
                return state

            runner.report.update(original_dog=start["dog"], variation_seed=start["seed"], before=start)
            if case in {"feed", "rescue"}:
                if start["food"] != (2 if case == "rescue" else 3) or not 0 < start["dogHealth"] <= start["maxHealth"] - 4:
                    raise Blocked("The feeding fixture did not stage an injured dog and the required beef.")
                after = use_on_mushroom(runner, start, sample, check_pause,
                                        lambda s: s["food"] != start["food"] and s["dogHealth"] > start["dogHealth"])
                runner.report["after"] = after
                runner.report["qa_check"] = "companion-feed.one-meal-heals-original-dog"
                check_feed(start, after)
                gameplay_receipt(runner, "mushroom-healed-after-feeding", runner.gameplay_screen())
                if case == "rescue":
                    runner.report["qa_check"] = "companion-rescue.original-dog-reaches-supplies"
                    result = escort_across_ice(runner, after, sample, check_pause)
                    if getattr(runner.args, "rescue_roundtrip", False) is True:
                        runner.report["qa_check"] = "companion-rescue.original-dog-and-supplies-return-to-camp"
                        result = bring_rescue_supplies_home(runner, start, sample, check_pause)
                else:
                    result = f"Mushroom healed from {start['dogHealth']} to {after['dogHealth']} HP after eating one piece of beef."
            else:
                result = verify_stay(runner, start, sample, check_pause)
    if not runner.report["server_stop_verified"]:
        raise Blocked("The disposable Bedrock server did not confirm its clean shutdown.")
    return result
