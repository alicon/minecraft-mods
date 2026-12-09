"""Find and collect the first meal through the real Switch input path."""

from collections import deque
from math import atan2, copysign, degrees, dist, floor, hypot
import json
import time

from realm_smoke import Blocked
from survival_safety import active_threats, daylight_for_starter, dry_neighbors, retreat_sticks


MEAT = {
    "minecraft:chicken", "minecraft:beef", "minecraft:porkchop", "minecraft:rabbit",
    "minecraft:mutton",
}
LIVESTOCK = {"minecraft:chicken", "minecraft:cow", "minecraft:pig", "minecraft:rabbit", "minecraft:sheep"}


def axes(position):
    return tuple(position[axis] for axis in "xyz")


def food_count(state):
    return sum(count for _, item, count in state["stacks"] if item in MEAT)


def food_target(state, excluded):
    owner = axes(state["position"])
    drops = [item for item in state["drops"] if item["type"] in MEAT and item["id"] not in excluded]
    if drops:
        return "drop", min(drops, key=lambda item: dist(owner, axes(item["pos"])))
    animals = [animal for animal in state["nearby"] if animal["type"] in LIVESTOCK
               and animal["id"] not in excluded and animal["health"] > 0]
    if animals:
        return "animal", min(animals, key=lambda animal:
                             dist(owner, axes(animal["pos"])) + 4 * animal["screened"])
    return None, None


def food_waypoint(state, target, radius):
    """Return the first step toward a reachable stance near the target."""
    start = tuple(map(floor, axes(state["position"])))
    ground = {tuple(cell) for cell in state["terrain"]["ground"]}
    tx, ty, tz = axes(target)

    def score(tile):
        x, y, z = tile
        return hypot(x + .5 - tx, z + .5 - tz) + 1.8 * abs(y - ty)

    frontier = deque([(start, None, 0)])
    visited = {start}
    best, score_best = None, score(start)
    while frontier:
        current, first, moves = frontier.popleft()
        if moves >= 7:
            continue
        for step in dry_neighbors(current, ground, visited):
            visited.add(step)
            next_step = first or step
            rank = score(step)
            if rank <= radius:
                return next_step
            if rank < score_best:
                best, score_best = next_step, rank
            frontier.append((step, next_step, moves + 1))
    return best


def aim_sticks(state, target):
    dx, dy, dz = (toward - current for toward, current in zip(axes(target), axes(state["eyes"])))
    want_yaw = degrees(atan2(-dx, dz))
    want_pitch = -degrees(atan2(dy, hypot(dx, dz)))

    def deflect(error):
        return copysign(min(.94, .35 + abs(error) * .009), error) if abs(error) > .7 else 0

    return deflect((want_yaw - state["yaw"] + 180) % 360 - 180), deflect(want_pitch - state["pitch"])


def assert_forage_ready(state):
    if state["health"] < 6 or str(state["mode"]).lower() != "survival":
        raise Blocked("The player no longer has the health needed for the food search")
    if not daylight_for_starter(state["time"]):
        raise Blocked("There is too little daylight left to keep following food")
    if any(active_threats(state)):
        raise Blocked("A hostile is now too close to continue foraging")


def forage(control, feed, trace, emit):
    state = feed.next(-1, 3)
    initial = food_count(state)
    expires = time.monotonic() + 72
    excluded = set()
    target_id, progress_tick, last_position = None, None, None
    next_hit = 0

    def record(action, target):
        trace.write(json.dumps({
            "action": action, "tick": state["tick"], "health": state["health"],
            "position": state["position"], "target": target, "stacks": state["stacks"],
        }) + "\n")

    try:
        while time.monotonic() < expires:
            assert_forage_ready(state)
            if food_count(state) > initial:
                record("food-collected", target_id)
                return state
            kind, target = food_target(state, excluded)
            if target is None:
                raise Blocked("No reachable food source remains within the observed area")
            position = axes(state["position"])
            if target["id"] != target_id or dist(position, last_position) >= .7:
                target_id, progress_tick, last_position = target["id"], state["tick"], position
            if state["tick"] - progress_tick > 90:
                excluded.add(target_id)
                continue
            crosshair = state.get("entityHit") or {}
            if kind == "animal" and crosshair.get("id") == target_id and crosshair["distance"] <= 2.85:
                if state["tick"] >= next_hit:
                    control.tap("mine", duration=.13)
                    next_hit = state["tick"] + 12
                    progress_tick = state["tick"]
                    record("hit-food-animal", target_id)
            else:
                aim = target.get("head") if kind == "animal" else None
                turn, pitch = aim_sticks(state, aim) if aim else (0, 0)
                xp, yp, zp = axes(target["pos"])
                gap = hypot(position[0] - xp, position[2] - zp)
                step = None
                if kind == "drop" and gap < 1.55 and abs(position[1] - yp) < .7:
                    step = (xp - .5, yp, zp - .5)
                elif gap > 2 or abs(position[1] - yp) > .8:
                    step = food_waypoint(state, target["pos"], 1.6 if kind == "animal" else .65)
                side, forward = retreat_sticks(state["position"], state["yaw"], step) if step else (0, 0)
                jump = ("a",) if step and (side or forward) and state["floor"] and step[1] > position[1] + .35 else ()
                emit(control, side=side, forward=forward, turn=turn, pitch=pitch, actions=jump)
                record("approach-food" if step else "aim-at-food", target_id)
            state = feed.next(state["tick"], 2)
        raise Blocked("The food search reached its time limit")
    finally:
        control.steer()


def eat_collected_food(control, feed, state, trace):
    food = next(((slot, name) for slot, name, _ in state["stacks"] if slot < 9 and name in MEAT), None)
    if food is None:
        raise Blocked("The collected food is outside the hotbar")
    slot, name = food
    for _ in range(5):
        assert_forage_ready(state)
        if state["selected"] == slot:
            break
        gap = (slot - state["selected"]) % 9
        control.press("r" if gap <= 4 else "l", duration=.13)
        state = feed.next(state["tick"], 2)
    if state["selected"] != slot:
        raise Blocked("The hotbar did not select the observed food")
    before = food_count(state)
    control.press("use", duration=2.2)
    state = feed.next(state["tick"], 2)
    if food_count(state) >= before:
        raise Blocked("Native Use did not consume the selected food")
    trace.write(json.dumps({"action": "food-eaten", "tick": state["tick"], "food": name,
                            "health": state["health"], "remaining": food_count(state)}) + "\n")
    return state
