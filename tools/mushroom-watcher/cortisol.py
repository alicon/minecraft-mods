"""Cortisol: a cheap stress level (0..1) from the action log that decides which brain thinks.

Calm, the autopilot plays and the fast brain glances now and then. When he is doing nothing useful
(no progress for a while, staring, pacing, spinning, bumping into things, repeating himself, hungry),
stress rises: the fast brain looks more often, and at high stress the slow, deep brain is called in to
work out a plan. In danger (health falling fast) only reflexes act: fight back if the attacker is close and he can take it,
otherwise run. The slow brain only thinks once he is settled, away from danger.

No model calls here: just arithmetic on actions.jsonl, so it can run every second.
"""
import json
import math
from collections import Counter, deque
from datetime import datetime

WINDOW = 60            # seconds of recent play the signals look at
DEEP_AT = 0.7          # stress at which the slow brain is called in
READS = {'observe', 'get_blocks', 'scan_blocks', 'get_entities', 'get_inventory', 'get_container', 'can_reach'}
ROUTINE = READS | {'look', 'select_slot', 'set_reflexes'}  # aiming and checking are muscle memory, not a stuck loop
PRODUCTIVE = {'craft', 'interact_entity', 'transfer_items', 'smelt', 'equip', 'sleep', 'eat'}


def stamp(row):
    try:
        return datetime.fromisoformat(str(row['at']).replace('Z', '+00:00')).timestamp()
    except (KeyError, ValueError):
        return None


def tail_rows(path, limit=600):
    try:
        with open(path, errors='ignore') as handle:
            lines = deque(handle, maxlen=limit)
    except OSError:
        return []
    rows = []
    for line in lines:
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(row, dict) and stamp(row) is not None:
            rows.append(row)
    return rows


def _obs(row):
    obs = row.get('observation')
    return obs if isinstance(obs, dict) else {}


def position(row):
    obs = _obs(row)
    for spot in (obs.get('position'), (obs.get('player') or {}).get('position') if isinstance(obs.get('player'), dict) else None):
        if isinstance(spot, dict) and all(k in spot for k in 'xyz'):
            return (spot['x'], spot['y'], spot['z'])
        if isinstance(spot, list) and len(spot) == 3:
            return tuple(spot)
    return None


def yaw(row):
    obs = _obs(row)
    player = obs.get('player') if isinstance(obs.get('player'), dict) else {}
    value = obs.get('yaw', player.get('yaw'))
    return value if isinstance(value, (int, float)) else None


def productive(row):
    """Did this action change the world or the inventory for the better?"""
    action, obs = str(row.get('action', '')), _obs(row)
    if row.get('ok') is False or obs.get('error'):
        return False
    if action == 'break_block':
        return obs.get('broken') is True
    if action == 'place_block':
        return obs.get('placed') is True or obs.get('success') is True
    if action == 'transfer_items':
        return (obs.get('moved') or 0) > 0
    if action == 'attack_entity':
        return True
    if action in PRODUCTIVE or action.endswith(('_complete', '_completed', '_packed', '_opened', '_consumed')):
        return True
    return False


def failed(row):
    if row.get('action') in READS:
        return False
    obs = _obs(row)
    reason = str(obs.get('reason') or obs.get('error') or '')
    return row.get('ok') is False or bool(obs.get('error')) or 'blocked' in reason or 'timed out' in reason


WAIT_FRESH = 20  # seconds a declared wait counts as current


def last_wait(rows):
    """Return the time and purpose of the last wait. A wait is declared by the controller
    (stationary_activity / idle_work rows name the activity), or seen in a container it opened that is still
    working (a furnace with something in its input slot). Waiting isn't being stuck."""
    for row in reversed(rows):
        action = row.get('action')
        if action in ('stationary_activity', 'idle_work') and row.get('activity'):
            return stamp(row), str(row['activity'])
        obs = _obs(row)
        if action == 'get_container' and any(kind in str(obs.get('type', '')) for kind in ('furnace', 'smoker')):
            slots = obs.get('slots') if isinstance(obs.get('slots'), list) else []
            if any(isinstance(slot, dict) and slot.get('section') == 'input' and (slot.get('count') or 0) > 0
                   for slot in slots):
                return stamp(row), 'smelting'
    return -math.inf, ''


def waiting(rows, now):
    at, activity = last_wait(rows)
    return activity if now - at <= WAIT_FRESH else ''


def calm_wait_in_trace(path, now):
    """Check the current trace before acting on a reply computed from earlier frames."""
    rows = tail_rows(path)
    if not waiting(rows, now):
        return False
    stress, _, mode = level(rows, now)
    return mode == 'settled' and stress < 0.5


def health_loss(rows, now, seconds):
    """Hit points lost over the last `seconds`, from every row that reports the player's health."""
    seen = []
    for row in rows:
        obs = _obs(row)
        player = obs.get('player') if isinstance(obs.get('player'), dict) else {}
        value = obs.get('health', player.get('health'))
        if isinstance(value, (int, float)) and now - stamp(row) <= seconds:
            seen.append(value)
    return sum(max(0, a - b) for a, b in zip(seen, seen[1:]))


def level(rows, now):
    """Return (stress 0..1, reasons, mode) for the recent action rows.

    mode is 'danger' (losing health fast or cornered while weak: lizard brain only), 'alert' (a threat
    nearby or recently hurt: fast brain only) or 'settled' (safe: the slow brain may think)."""
    recent = [r for r in rows if now - stamp(r) <= WINDOW]
    if not rows:
        return 0.0, [], 'settled'
    signals = {}

    last_progress = max((stamp(r) for r in rows if productive(r)), default=stamp(rows[0]))
    # HDiUtW: waking up should not inherit the entire time spent waiting for night.
    waited_at, _ = last_wait(rows)
    idle = now - max(last_progress, waited_at)
    waits = now - waited_at <= WAIT_FRESH
    # qESI2X: time spent standing still during a declared wait is expected. Other stress signals still count.
    if idle > 30 and not waits:
        signals[f'no progress for {idle:.0f}s'] = min(1.0, (idle - 30) / 90)

    # In the zone: if he is getting things done, moving around and repeating himself is just work.
    busy = any(productive(r) for r in recent)
    covered = bool(recent) and now - stamp(recent[0]) >= 0.75 * WINDOW
    spots, last = [], None
    for row in recent:  # one sample per 5 s, so jitter and bobbing don't add up to fake pacing
        spot = position(row)
        if spot and (last is None or stamp(row) - last >= 5):
            spots.append(spot)
            last = stamp(row)
    if not busy and covered and len(spots) >= 2:
        net = math.dist(spots[0], spots[-1])
        path = sum(math.dist(a, b) for a, b in zip(spots, spots[1:]))
        if path < 1.5 and not waits and now - waited_at >= 0.75 * WINDOW:
            signals['standing still'] = 0.6
        elif path >= 15 and net < path / 4:
            signals['pacing without getting anywhere'] = 0.6
        turns = [y for y in (yaw(r) for r in recent) if y is not None]
        if sum(abs(b - a) for a, b in zip(turns, turns[1:])) >= 720 and net < 3:
            signals['spinning in place'] = 0.5

    failures = sum(1 for r in recent if failed(r))
    if failures >= 4:
        signals[f'{failures} failed actions'] = min(0.8, 0.15 * failures)

    misses = sum(row.get('action') == 'prediction_error' and row.get('mismatch') is True for row in recent)
    if misses:
        signals['skill predictions missed'] = min(0.5, 0.15 * misses)

    bumps = {row['felt'] for row in recent if isinstance(row.get('felt'), str)
             and row['felt'].startswith('target line hit terrain')}
    if bumps:
        signals['target line blocked'] = min(0.5, 0.2 * len(bumps))

    # Controller notices have no bridge arguments, even when they repeat.
    repeats = Counter((r.get('action'), json.dumps(r['args'], sort_keys=True)) for r in recent
                      if isinstance(r.get('args'), dict) and r.get('action') not in ROUTINE)
    if not busy and repeats and max(repeats.values()) >= 5:
        signals['repeating the same move'] = 0.5

    latest = next((_obs(r) for r in reversed(rows) if r.get('action') == 'observe'), {})
    food, health = latest.get('food'), latest.get('health')
    near = [t for t in latest.get('threats') or [] if isinstance(t, dict) and (t.get('distance') or 99) <= 8]
    lost_fast, lost_lately = health_loss(rows, now, 6), health_loss(rows, now, 15)
    # Fight or flight is the lizard brain's job: losing health fast means react now, never stop to think.
    if lost_fast >= 3 or (near and isinstance(health, (int, float)) and health <= 10):
        mode = 'danger'
    elif near or lost_lately > 0:
        mode = 'alert'
    else:
        mode = 'settled'  # away from danger: slow thinking is safe here
    if isinstance(food, (int, float)) and food <= 6:
        signals['hungry'] = 0.7 if food <= 3 else 0.4
    if isinstance(health, (int, float)) and health <= 8 and mode == 'settled':
        signals['hurt'] = 0.4

    calm = 1.0
    for weight in signals.values():
        calm *= 1 - weight
    return round(1 - calm, 2), sorted(signals, key=signals.get, reverse=True), mode
