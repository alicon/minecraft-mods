"""Check the opening Survival route against fresh, local Bedrock observations."""

from collections import deque
from math import cos, dist, floor, hypot, radians, sin


def daylight_for_starter(time):
    """Leave room before dusk for mining and the crafting menu."""
    return 600 <= time < 10_500


def active_threats(state):
    owner = tuple(state["position"][axis] for axis in "xyz")
    day = state["time"] < 12_000
    for entity in state["nearby"]:
        if not entity["hostile"]:
            continue
        kind = entity["type"]
        if day and kind == "minecraft:spider":
            continue
        pos = tuple(entity["pos"][axis] for axis in "xyz")
        if entity.get("screened") and abs(owner[1] - pos[1]) > 5:
            continue
        reach = 17 if kind in {"minecraft:skeleton", "minecraft:stray", "minecraft:pillager"} else 9
        if dist(owner, pos) <= reach:
            yield pos


def dry_neighbors(tile, support, visited):
    x, y, z = tile
    for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        for dy in (0, 1, -1):
            step = (x + dx, y + dy, z + dz)
            if step in support and step not in visited:
                yield step


def retreat_route(state, threats):
    """Choose a short dry path that increases distance to the nearest threat."""
    if not threats:
        return ()
    start = tuple(floor(state["position"][axis]) for axis in "xyz")
    ground = {tuple(cell) for cell in state["terrain"]["ground"]}
    queue = deque([(start, ())])
    seen = {start}
    best = ()
    best_distance = min(dist(start, threat) for threat in threats)
    while queue:
        current, path = queue.popleft()
        if len(path) >= 5:
            continue
        from_here = min(dist(current, threat) for threat in threats)
        for step in dry_neighbors(current, ground, seen):
            separation = min(dist(step, threat) for threat in threats)
            if separation < from_here:
                continue
            seen.add(step)
            next_path = (*path, step)
            if separation > best_distance:
                best, best_distance = next_path, separation
            queue.append((step, next_path))
    return best


def retreat_sticks(position, yaw, target):
    """Strafe or backpedal toward a safe cell while keeping the camera on the threat."""
    dx = target[0] + .5 - position["x"]
    dz = target[2] + .5 - position["z"]
    gap = hypot(dx, dz)
    if gap < .26:
        return 0, 0
    heading = radians(yaw)
    speed = min(.96, .38 + .85 * gap) / gap
    right = (-dx * cos(heading) - dz * sin(heading)) * speed
    forward = (-dx * sin(heading) + dz * cos(heading)) * speed
    return right, forward
