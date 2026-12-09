"""Production play points deducted for stillness in native Survival traces."""

import json
from math import dist, isfinite
from pathlib import Path
import re

TICKS_PER_SECOND = 20
GRACE_TICKS = 3 * TICKS_PER_SECOND
CAP = 30
ACTION = re.compile(r'"action":\s*"([a-z_]+)"')
PROGRESS = {
    'attack_entity': 'attackStrength', 'break_block': 'broken', 'craft': 'crafted',
    'interact_block': 'success', 'interact_entity': 'success', 'place_block': 'placed',
    'transfer_items': 'moved', 'use_item': 'completed',
}


def finite(value):
    return type(value) in (float, int) and isfinite(value)


def idle_score(report):
    """Use the same 3 s grace, movement thresholds and 30-point cap as the Dojo."""
    previous = None
    samples = stretch = idle_ticks = 0
    try:
        trace = (Path(report) / 'actions.jsonl').open(encoding='utf-8', errors='replace')
    except OSError:
        return None
    with trace:
        for line in trace:
            match = ACTION.search(line[:180])
            if not match:
                continue
            name = match.group(1)
            if name != 'observe' and name not in PROGRESS:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                continue
            observed = row.get('observation') if isinstance(row, dict) and row.get('ok') is not False else None
            if not isinstance(observed, dict):
                continue
            if name in PROGRESS:
                value = observed.get(PROGRESS[name])
                used_item = name == 'use_item' and observed.get('success') is True
                if value is True or finite(value) and value > 0 or used_item:
                    previous, stretch = None, 0
                continue
            location = observed.get('position')
            point = tuple(location.get(axis) for axis in ('x', 'y', 'z')) if isinstance(location, dict) else ()
            tick = observed.get('gameTime')
            yaw, pitch = observed.get('yaw'), observed.get('pitch')
            if (observed.get('inWorld') is False or observed.get('dead') is True or len(point) != 3
                    or not all(finite(value) for value in (*point, tick, yaw, pitch))):
                previous, stretch = None, 0
                continue
            if observed.get('sleeping') is True or observed.get('screen') == 'InBedChatScreen':
                previous, stretch = None, 0
                continue
            dimension = observed.get('dimension')
            if previous:
                before, last_tick, last_yaw, last_pitch, last_dimension = previous
                turned = abs((yaw - last_yaw + 180) % 360 - 180) + abs(pitch - last_pitch)
                elapsed = tick - last_tick
                if elapsed >= 0 and dimension == last_dimension:
                    samples += 1
                    if dist(before, point) < 0.15 and turned < 2:
                        old = stretch
                        stretch += elapsed
                        idle_ticks += max(0, stretch - GRACE_TICKS) - max(0, old - GRACE_TICKS)
                    else:
                        stretch = 0
                else:
                    stretch = 0
            previous = point, tick, yaw, pitch, dimension
    if not samples:
        return None
    seconds = idle_ticks / TICKS_PER_SECOND
    return {'idle_seconds': seconds, 'idle_penalty': min(CAP, seconds)}
