"""Cheap post-mortem of a native run's action log: find the moments a watcher would call dumb.

Three general rules, no per-scenario cases:
- idle: the bot issues no world-changing action and its body stays put for a long stretch.
- cycle: the same short sequence returns to the same ground without inventory, health, or objective progress.
- hollow-arrival: a move toward one target keeps reporting arrival without anything else happening there.

Usage: postmortem.py RUN_DIR_OR_ACTIONS_JSONL... [--write] [--json]
With --write each run directory gets a postmortem.json beside its actions.jsonl.
"""

import argparse
from datetime import datetime, timedelta
from itertools import groupby
import json
import math
import re
from pathlib import Path
import sys

from fixtures import write_json
from skill_chunks import candidates
from contact_sheet import build as build_contact_sheet

# Tool calls that change the world or the body. Everything else (looking, reading state, progress markers such
# as cooking or path events) is watching, and watching for long stretches is what the user calls standing around.
ACTIVE = frozenset({'go_to', 'move', 'break_block', 'place_block', 'craft', 'attack_entity', 'interact_block',
                    'interact_entity', 'use_item', 'click_slot', 'transfer_items'})
BULKY = ('get_blocks', 'scan_blocks', 'get_entities', 'get_block')
ACTION_NAME = re.compile(r'"action":\s*"([^"]+)"')
SCENT_PHASE = re.compile(r'"phase":\s*"following_scent"')
AT = re.compile(r'"at":\s*"([^"]+)"')
IDLE_SECONDS = 20  # report long idle findings for triage
IDLE_WORK_SECONDS = 4  # measure the threshold used by the live idle-work controller
IDLE_RADIUS = 1.0  # blocks; hopping in place still counts as standing around
CLOCK_WAITS = frozenset({'before-bed', 'daylight', 'shelter'})
CYCLE_MAX_PERIOD = 6
CYCLE_MIN_REPEATS = 3
ARRIVAL_REPEATS = 3
ARRIVAL_WINDOW = 60
MIN_SECONDS = 15  # quick repeats are normal (swinging at a mob, nudging into place)
STALL_MS = 20_000  # walking without improving best distance to the route goal
PACING_SECONDS = 30
PACING_BOX_SPAN = 18.0
PACING_MIN_PATH = 24.0
PACING_MIN_WALKS = 8
VERSION = 14


def instant(value):
    return datetime.fromisoformat(value.replace('Z', '+00:00'))


def read_rows(path):
    rows = []
    with open(path, encoding='utf-8', errors='replace') as lines:
        for line in lines:
            head = line[:160]
            name = ACTION_NAME.search(head)
            skim = name.group(1) if name and name.group(1) in BULKY else None
            if skim:  # huge world dumps; only the time and the name matter here
                stamp = AT.search(head)
                at = stamp.group(1) if stamp else ''
                try:
                    row = {'at': at, 'action': skim, 't': instant(at).timestamp()}
                    if SCENT_PHASE.search(head):
                        row['phase'] = 'following_scent'
                    rows.append(row)
                except ValueError:
                    pass
                continue
            row = parse(line)
            if isinstance(row, dict) and isinstance(row.get('at'), str) and isinstance(row.get('action'), str):
                try:
                    row['t'] = instant(row['at']).timestamp()
                except (ValueError, OverflowError, OSError):
                    continue
                rows.append(row)
    return rows


def parse(line):
    try:
        return json.loads(line)
    except ValueError:
        return None


def position_of(row):
    observation = observation_of(row)
    player = observation.get('player')
    position = observation.get('position') or (player.get('position') if isinstance(player, dict) else None)
    if isinstance(position, dict):
        position = [position.get('x'), position.get('y'), position.get('z')]
    if isinstance(position, list) and len(position) == 3 and all(isinstance(v, (int, float)) and math.isfinite(v) for v in position):
        return position
    return None


def signature(row):
    """What a world-changing action was aimed at, coarse enough that a repeat looks identical."""
    args = row.get('args') if isinstance(row.get('args'), dict) else {}
    target = args.get('entityId')
    pos = args.get('pos')
    if target is None and isinstance(pos, list) and len(pos) == 3 and all(
            isinstance(value, (int, float)) and math.isfinite(value) for value in pos):
        target = tuple(round(v) for v in pos)
    if target is None:
        target = args.get('item') or args.get('recipe') or args.get('slot')
    return row['action'], target if isinstance(target, (tuple, int, float, str)) else None


def observation_of(row):
    observation = row.get('observation')
    return observation if isinstance(observation, dict) else {}


def inventory_key(row):
    slots = observation_of(row).get('slots')
    if not isinstance(slots, list):
        return None
    counts = {}
    for item in slots:
        if isinstance(item, dict) and isinstance(item.get('id'), str) and isinstance(item.get('count'), int):
            counts[item['id']] = counts.get(item['id'], 0) + item['count']
    return tuple(sorted(counts.items()))


def finding(kind, start, end, detail):
    return {'kind': kind, 'start': start['at'], 'end': end['at'], 'seconds': round(end['t'] - start['t'], 1),
            'detail': detail}


def productive_idle_action(row):
    observed = observation_of(row)
    name = row['action']
    if row.get('ok') is False or name not in ACTIVE or name in ('go_to', 'move', 'click_slot'):
        return False
    if name in ('craft', 'transfer_items', 'attack_entity'):
        value = observed.get({'craft': 'crafted', 'transfer_items': 'moved', 'attack_entity': 'attackStrength'}[name])
        return type(value) in (int, float) and value > 0
    return any(observed.get(key) is True for key in ('success', 'broken', 'placed', 'completed'))


def advancing_clock_wait_rows(rows):
    """Exempt the measured interval between two declarations of the same clock wait."""
    waiting = set()
    previous = None
    for index, row in enumerate(rows):
        if row['action'] != 'stationary_activity':
            continue
        activity, tick = row.get('activity'), row.get('gameTime')
        if (not isinstance(activity, str) or activity not in CLOCK_WAITS
                or type(tick) is not int or row.get('ok') is not True):
            previous = None
            continue
        if previous:
            last_index, last_activity, last_tick = previous
            if (activity == last_activity and tick > last_tick
                    and 0 <= row['t'] - rows[last_index]['t'] <= IDLE_SECONDS):
                waiting.update(range(last_index, index + 1))
        previous = index, activity, tick
    return waiting


def idle_stretches(rows, threshold=IDLE_SECONDS, productive=False):
    found = []
    clock_waiting = advancing_clock_wait_rows(rows)
    anchor = None  # first row of the current stretch, with its position
    origin = None
    last = None
    for index, row in enumerate(rows):
        position = position_of(row)
        observation = observation_of(row)
        player = observation.get('player')
        actor = player if isinstance(player, dict) else observation
        sleeping = actor.get('sleeping') is True or actor.get('screen') == 'InBedChatScreen'
        active = (sleeping or index in clock_waiting
                  or (productive_idle_action(row) if productive else row['action'] in ACTIVE))
        moved = position is not None and origin is not None and math.dist(position, origin) > IDLE_RADIUS
        if active or moved:
            if anchor and last and last['t'] - anchor['t'] >= threshold:
                found.append(finding('idle', anchor, last, f'no action and under {IDLE_RADIUS:g} block of movement'))
            anchor, origin = (row, position) if position is not None else (None, None)
            if active:
                anchor = None
        elif anchor is None and position is not None:
            anchor, origin = row, position
        last = row
    if anchor and last and last['t'] - anchor['t'] >= threshold:
        found.append(finding('idle', anchor, last, 'still idle when the log ends'))
    return found


def advancing_objective_progress(row, progress):
    if row['action'] != 'objective_progress':
        return None
    objective, completed = row.get('objective'), row.get('completed')
    if isinstance(objective, str) and type(completed) is int and completed > progress.get(objective, 0):
        progress[objective] = completed
        return objective, completed
    return None


def cycles(rows):
    """Find action sequences that repeat without a change to the player or the objective."""
    active = []
    progress = {}
    inventory = health = None
    for row in rows:
        key = inventory_key(row)
        if key is not None:
            inventory = key
        observation = row.get('observation') if isinstance(row.get('observation'), dict) else {}
        if isinstance(observation.get('health'), (int, float)):
            health = observation['health']
        if row['action'] in ACTIVE:
            active.append((row, signature(row), (inventory, health)))
        elif checkpoint := advancing_objective_progress(row, progress):
            # An advancing counter separates repetitions even when no inventory or health changed.
            active.append((row, ('objective_progress', checkpoint), (inventory, health)))
    found = []
    i = 0
    while i < len(active):
        best = None
        origin = position_of(active[i][0])
        for period in range(1, CYCLE_MAX_PERIOD + 1):
            pattern = [entry[1] for entry in active[i:i + period]]
            if len(pattern) < period:
                break
            repeats = 1
            while True:
                next_index = i + repeats * period
                block = active[next_index:next_index + period]
                if [entry[1] for entry in block] != pattern:
                    break
                # GqAzXB: the same inputs can carry a swimmer across an entire river.
                # A cycle returns to its starting area on each repetition.
                here = position_of(block[0][0])
                if origin and here and math.dist(origin, here) > IDLE_RADIUS:
                    break
                adjacent = active[next_index - 1:next_index + period]
                if any(right[0]['t'] - left[0]['t'] > ARRIVAL_WINDOW
                       for left, right in zip(adjacent, adjacent[1:])):
                    break
                repeats += 1
            different_actions = any(item != pattern[0] for item in pattern[1:])
            if repeats >= CYCLE_MIN_REPEATS and (different_actions or pattern[0][0] != 'go_to'):
                end = i + repeats * period - 1
                if all(entry[2] == active[i][2] for entry in active[i:end + 1]) and (
                        best is None or repeats * period > best[1] * best[0]):
                    best = (period, repeats)
        if best:
            period, repeats = best
            end = i + repeats * period - 1
            steps = ' -> '.join(f'{action}({target})' for action, target in (e[1] for e in active[i:i + period]))
            found.append(finding('cycle', active[i][0], active[end][0],
                                 f'{repeats} passes of {steps} with inventory and health unchanged'))
            i = end + 1
        else:
            i += 1
    return found


def hollow_arrivals(rows):
    found = {}
    streak = {}
    progress = {}
    last_target = None
    returns = {}

    def report(target, hit):
        result = finding('hollow-arrival', hit['first'], hit['last'],
                         f"arrived at {target} {hit['count']} times without acting on it")
        # Repeated trips back from another block are stronger evidence than nudges in place.
        if result['seconds'] >= MIN_SECONDS or returns.get(target, 0) >= 2 * ARRIVAL_REPEATS:
            yield result

    for row in rows:
        if row['action'] not in ACTIVE and not advancing_objective_progress(row, progress):
            continue
        observation = row.get('observation') if isinstance(row.get('observation'), dict) else {}
        target = signature(row)[1]
        if row['action'] == 'go_to' and observation.get('arrived') is True and target is not None:
            previous = streak.get(target, [])
            if previous and row['t'] - previous[-1]['t'] > ARRIVAL_WINDOW and target in found:
                hit = found.pop(target)
                yield from report(target, hit)
            if not previous or row['t'] - previous[-1]['t'] > ARRIVAL_WINDOW:
                returns[target] = 0
            elif isinstance(target, tuple) and isinstance(last_target, tuple) and last_target != target:
                returns[target] += 1
            last_target = target
            times = [r for r in streak.get(target, []) if row['t'] - r['t'] <= ARRIVAL_WINDOW] + [row]
            streak[target] = times
            if len(times) >= ARRIVAL_REPEATS:
                first = found[target]['first'] if target in found else times[0]
                found[target] = {'first': first, 'count': found.get(target, {}).get('count', ARRIVAL_REPEATS - 1) + 1,
                                 'last': row}
        elif row['action'] != 'go_to':
            for target in list(streak):
                streak.pop(target)
            for target, hit in list(found.items()):
                yield from report(target, hit)
            found.clear()
            returns.clear()
            last_target = None
    for target, hit in found.items():
        yield from report(target, hit)


def walk_goal_stalls(rows):
    """Best-distance-to-goal stalls emitted by walk-progress.mjs (walk_goal_sample)."""
    groups = {}
    order = []
    for row in rows:
        if row['action'] != 'walk_goal_sample':
            continue
        obs = observation_of(row)
        route = row.get('route') or obs.get('route') or 'goal'
        revision = row.get('revision') if row.get('revision') is not None else obs.get('revision', 0)
        key = (str(route), revision)
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append(row)
    findings = []
    movement_ms = 0.0
    trapped_ms = 0.0
    for key in order:
        samples = groups[key]
        elapsed_total = 0.0
        progress_elapsed = 0.0
        max_stall_ms = 0.0
        stall_start = None
        stall_end = None
        for sample in samples:
            obs = observation_of(sample)
            elapsed = sample.get('elapsedMs', obs.get('elapsedMs', 0))
            without = sample.get('withoutProgressMs', obs.get('withoutProgressMs', 0))
            gained = sample.get('gained', obs.get('gained')) is True
            if type(elapsed) in (int, float) and math.isfinite(elapsed) and elapsed > 0:
                elapsed_total += elapsed
                if gained:
                    progress_elapsed += elapsed
            if gained:
                continue
            if stall_start is None:
                stall_start = sample
            if type(without) in (int, float) and math.isfinite(without):
                max_stall_ms = max(max_stall_ms, without)
                if without >= STALL_MS:
                    stall_end = sample
        stall_elapsed = elapsed_total - progress_elapsed
        if elapsed_total <= 0 and len(samples) >= 2:
            elapsed_total = max(0.0, (samples[-1]['t'] - samples[0]['t']) * 1000.0)
            if stall_start is not None:
                stall_elapsed = max(0.0, (samples[-1]['t'] - stall_start['t']) * 1000.0)
        movement_ms += elapsed_total
        if stall_end is not None:
            trapped_ms += stall_elapsed
            duration = stall_end['t'] - stall_start['t']
            if duration >= MIN_SECONDS or stall_elapsed >= STALL_MS:
                findings.append(finding(
                    'walk-stall', stall_start, stall_end,
                    f"no new best distance toward {key[0]} for {max_stall_ms / 1000:.1f}s",
                ))
    movement_seconds = round(movement_ms / 1000.0, 1)
    trapped_seconds = round(trapped_ms / 1000.0, 1)
    trapped_share = round(trapped_ms / movement_ms, 3) if movement_ms > 0 else None
    return findings, {'movement_seconds': movement_seconds, 'trapped_seconds': trapped_seconds,
                      'trapped_share': trapped_share}


def box_pacing(rows):
    """Catch pacing inside a bounded room/corridor (e.g. 8x12) even when waypoints vary."""
    found = []
    start = None
    last_walk = None
    last_pos = None
    bounds = None  # [min_x, max_x, min_z, max_z, min_y, max_y]
    path_length = 0.0
    walks = 0
    baseline = None  # (inventory, health)
    inventory = None
    progress = {}
    health = None

    def flush():
        nonlocal start, last_walk, last_pos, bounds, path_length, walks, baseline
        if start is not None and last_walk is not None and bounds is not None:
            dx = bounds[1] - bounds[0]
            dz = bounds[3] - bounds[2]
            span = max(dx, dz)
            duration = last_walk['t'] - start['t']
            if (duration >= PACING_SECONDS and walks >= PACING_MIN_WALKS
                    and span <= PACING_BOX_SPAN and path_length >= PACING_MIN_PATH
                    and path_length >= 2.0 * max(span, 1.0)):
                found.append(finding(
                    'pacing', start, last_walk,
                    f'paced {path_length:.0f} blocks inside a {dx:.0f}x{dz:.0f} area without progress',
                ))
        start = last_walk = last_pos = bounds = baseline = None
        path_length = 0.0
        walks = 0

    for row in rows:
        key = inventory_key(row)
        if key is not None:
            inventory = key
        obs = observation_of(row)
        player = obs.get('player')
        actor = player if isinstance(player, dict) else obs
        if isinstance(actor.get('health'), (int, float)):
            health = actor['health']
        sleeping = actor.get('sleeping') is True or actor.get('screen') == 'InBedChatScreen'
        if sleeping or productive_idle_action(row) or advancing_objective_progress(row, progress):
            flush()
            continue
        if baseline is not None and (inventory, health) != baseline:
            flush()
            continue
        if row['action'] in ('go_to', 'move'):
            pos = position_of(row)
            if pos is None:
                args = row.get('args') if isinstance(row.get('args'), dict) else {}
                raw = args.get('pos')
                if isinstance(raw, list) and len(raw) == 3 and all(isinstance(v, (int, float)) and math.isfinite(v) for v in raw):
                    pos = raw
            if pos is None:
                continue
            if start is None:
                start = last_walk = row
                last_pos = pos
                bounds = [pos[0], pos[0], pos[2], pos[2], pos[1], pos[1]]
                baseline = (inventory, health)
                walks = 1
                path_length = 0.0
            else:
                new_bounds = [min(bounds[0], pos[0]), max(bounds[1], pos[0]),
                              min(bounds[2], pos[2]), max(bounds[3], pos[2]),
                              min(bounds[4], pos[1]), max(bounds[5], pos[1])]
                # Height counts like map distance: a climb or descent leaves the box (iad0yB).
                if max(new_bounds[1] - new_bounds[0], new_bounds[3] - new_bounds[2],
                       new_bounds[5] - new_bounds[4]) > PACING_BOX_SPAN:
                    flush()
                    start = last_walk = row
                    last_pos = pos
                    bounds = [pos[0], pos[0], pos[2], pos[2], pos[1], pos[1]]
                    baseline = (inventory, health)
                    walks = 1
                    path_length = 0.0
                else:
                    path_length += math.hypot(pos[0] - last_pos[0], pos[2] - last_pos[2])
                    bounds = new_bounds
                    last_pos = pos
                    last_walk = row
                    walks += 1
    flush()
    return found


LAVA_DEATH = re.compile(r'^\[(\d\d:\d\d:\d\d)\] \[Server thread/INFO\] (?:\(Minecraft\) )?Player\d+ tried to swim in lava(?: to escape .+)?$')
LIGHT_ITEM = re.compile(r'(?:torch|lantern|glowstone|shroomlight|froglight|campfire|jack_o_lantern|light_block)$')


def legacy_darkness(directory, rows):
    """Before passage telemetry, pair timestamped gameplay frames with contemporaneous stock."""
    from contact_sheet import read_png
    import struct
    import zlib

    folder = directory / 'progress-screenshots'
    if folder.is_symlink():
        return
    frames = sorted(folder.glob('90-timeline-gameplay-*.png'))
    inventories = [r for r in rows if r['action'] == 'get_inventory' and r.get('ok', True)]
    for frame in frames[:3]:
        match = re.fullmatch(r'90-timeline-gameplay-(\d{10})\.png', frame.name)
        if not match or frame.is_symlink():
            continue
        second = int(match[1])
        stock = next((r for r in reversed(inventories) if r['t'] <= second), None)
        if not stock or second - stock['t'] > 10:
            continue
        slots = observation_of(stock).get('slots')
        if not isinstance(slots, list) or not slots or any(
                not isinstance(item, dict) or not isinstance(item.get('id'), str) or LIGHT_ITEM.search(item['id'])
                for item in slots):
            continue
        try:
            width, height, pixels = read_png(frame)
        except (OSError, ValueError, struct.error, zlib.error, IndexError):
            continue
        # Exclude the plan, hotbar and edges. This measures the rendered scene,
        # never a native sky/block light value or the cause of the death.
        samples = [(54 * line[x] + 183 * line[x + 1] + 19 * line[x + 2]) // 256
                   for line in pixels[height // 3:height * 3 // 4:8]
                   for x in range(width // 4 * 3, width * 3 // 4 * 3, 24)]
        if samples and sum(value < 24 for value in samples) >= .9 * len(samples):
            return {'frame': frame.name, 'inventory_at': stock['at'], 'light_items': 0,
                    'rendered_luma_mean': round(sum(samples) / len(samples), 1)}


def trace_card(rows):
    """Small measured context for the film reviewer. Gaps alone do not prove loss."""
    card = {}
    health = initial = latest = None
    for row in rows:
        if not row.get('ok', True):
            continue
        action, stamp = row['action'], row['at']
        if action in ('observe', 'go_to'):
            pos = position_of(row)
            if pos:
                y = round(pos[1], 2)
                lo, hi = card.get('y_range', (y, y))
                card['y_range'] = [min(lo, y), max(hi, y)]
                args = row.get('args')
                goal = args.get('pos') if isinstance(args, dict) else None
                if action == 'go_to' and isinstance(goal, list) and len(goal) == 3 and all(
                        type(v) in (int, float) and math.isfinite(v) for v in goal):
                    card['last_walk_gap'] = [stamp, round(math.dist(pos, goal), 2)]
            hp = observation_of(row).get('health')
            if type(hp) in (int, float) and math.isfinite(hp):
                if health is not None and hp < health:
                    card.setdefault('first_health_drop', [stamp, health, hp])
                health = hp
        elif action in ('companion_tether', 'ridge-check'):
            gap = row.get('gap' if action == 'companion_tether' else 'distance')
            if type(gap) in (int, float) and 0 <= gap < math.inf:
                card['last_dog_gap'] = [stamp, round(gap, 2)]
                if 'max_dog_gap' not in card or gap > card['max_dog_gap'][1]:
                    card['max_dog_gap'] = card['last_dog_gap']
        elif action == 'passage_light':
            light = [row.get('block_light'), row.get('sky_light')]
            if all(type(v) is int and 0 <= v <= 15 for v in light):
                card['block_sky'] = [stamp, *light]
        elif action == 'get_inventory':
            stock = inventory_key(row)
            if stock is not None:
                latest = dict(stock)
                if initial is None:
                    initial = latest
    if initial is not None:
        changes = {k[10:]: latest.get(k, 0) - initial.get(k, 0)
                   for k in sorted(initial.keys() | latest.keys())
                   if re.fullmatch(r'minecraft:[a-z0-9_]{1,64}', k) and latest.get(k, 0) != initial.get(k, 0)}
        card['net_items'] = dict(sorted(changes.items(), key=lambda pair: -abs(pair[1]))[:12])
    return card


def makes_light_at_once(rows, index):
    # OIHTNy: coal in hand is light in hand. A player who crafts torches as the dark
    # closes in was never stuck without light.
    deadline = instant(rows[index]['at']) + timedelta(seconds=5)
    for row in rows[index + 1:]:
        if instant(row['at']) > deadline:
            return False
        observed = row.get('observation') or {}
        if (row['action'] == 'craft' and observed.get('item') == 'minecraft:torch'
                and observed.get('success') is True):
            return True
    return False


def verified_tags(directory, rows):
    tags = {}
    log = directory / 'game.log'
    if log.is_file() and not log.is_symlink():
        try:
            with log.open(errors='replace') as lines:
                for number, line in enumerate(lines, 1):
                    if match := LAVA_DEATH.fullmatch(line.rstrip()):
                        tags['death:lava'] = {'line': number, 'server_time': match[1]}
                        break
        except OSError:
            pass
    sampled = False
    for index, row in enumerate(rows):
        if row['action'] != 'passage_light':
            continue
        sampled = True
        if (type(row.get('light_items')) is int and row['light_items'] == 0 and
                all(type(row.get(key)) is int and 0 <= row[key] <= 7 for key in ('block_light', 'sky_light'))
                and not makes_light_at_once(rows, index)):
            tags['dark-no-light'] = {k: row[k] for k in ('at', 'block_light', 'sky_light', 'light_items')}
            break
    if not sampled and 'death:lava' in tags:
        if evidence := legacy_darkness(directory, rows):
            tags['dark-no-light'] = evidence
    return tags


def watcher_takeovers(rows):
    keys = ('id', 'reason', 'watcher_drive_seconds', 'watcher_progress', 'goal_best_before', 'goal_best_after')
    return [{key: row[key] for key in keys} for row in rows
            if row.get('action') == 'watcher_wheel' and row.get('state') == 'resumed'
            and all(key in row for key in keys)]


def review(path):
    path = Path(path)
    actions = path / 'actions.jsonl' if path.is_dir() else path
    rows = read_rows(actions)
    ordinary = [list(group) for following, group in groupby(rows, key=lambda row:
                row.get('phase') == 'following_scent' or row['action'] == 'following_scent') if not following]
    goal_hits, movement = walk_goal_stalls(rows)
    hits = [finding for section in ordinary
            for finding in idle_stretches(section) + cycles(section) + list(hollow_arrivals(section)) + box_pacing(section)
            if finding['kind'] in ('idle', 'hollow-arrival') or finding['seconds'] >= MIN_SECONDS]
    hits.extend(item for item in goal_hits if item['seconds'] >= MIN_SECONDS)
    jobs = [row for row in rows if row['action'] == 'idle_work']
    gathered = sum(row['gathered'] for row in jobs if type(row.get('gathered')) is int and row['gathered'] > 0)
    notices = sum(row['action'] == 'noticed' and row.get('kind') in ('idle', 'long_idle', 'long-idle') for row in rows)
    predictions = {}
    sources = {}
    for row in rows:
        if (row['action'] == 'prediction_error' and type(row.get('mismatch')) is bool
                and isinstance(row.get('name'), str)):
            counts = predictions.setdefault(row['name'], [0, 0])
            counts[0] += int(row['mismatch'])
            counts[1] += 1
            if row.get('source') in ('slow', 'fast'):
                source = sources.setdefault(row['source'], [0, 0])
                source[0] += int(row['mismatch'])
                source[1] += 1
    return {'version': VERSION, 'skill_chunks': candidates(rows), 'skill_sources': sources, 'skill_predictions': predictions, 'run': actions.parent.name, 'actions': len(rows),
            'idle_seconds': round(sum(f['seconds'] for section in ordinary for f in idle_stretches(section, IDLE_WORK_SECONDS, productive=True)), 1),
            'idle_work_jobs': len(jobs), 'idle_work_items': gathered, 'idle_notices': notices,
            'span_seconds': round(rows[-1]['t'] - rows[0]['t'], 1) if rows else 0,
            'dumb_seconds': round(sum(f['seconds'] for f in merge_spans(hits)), 1),
            'trace_card': trace_card(rows),
            'verified_tags': verified_tags(actions.parent, rows),
            **movement,
            'findings': dedupe(hits), 'watcher_takeovers': watcher_takeovers(rows)}


def dedupe(findings):
    """One finding per stuck episode: keep the longest, drop others that mostly overlap it."""
    kept = []
    for f in sorted(findings, key=lambda f: -f['seconds']):
        start, end = instant(f['start']).timestamp(), instant(f['end']).timestamp()
        overlaps = any(min(end, instant(k['end']).timestamp()) - max(start, instant(k['start']).timestamp())
                       >= 0.5 * max(end - start, 1e-9) for k in kept)
        if not overlaps:
            kept.append(f)
    return sorted(kept, key=lambda f: f['start'])


def merge_spans(findings):
    spans = sorted((instant(f['start']).timestamp(), instant(f['end']).timestamp()) for f in findings)
    merged = []
    for start, end in spans:
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return [{'seconds': end - start} for start, end in merged]


def prior_film_review(directory, report):
    """A rules refresh can replace measurements but cannot repeat a visual review."""
    path = directory / 'postmortem.json'
    try:
        if (path.is_symlink() or not path.is_file() or path.stat().st_size > 8 * 1024 * 1024
                or path.stat().st_mtime_ns < (directory / 'actions.jsonl').stat().st_mtime_ns):
            return None
        old = json.loads(path.read_bytes())
        if (not isinstance(old, dict) or directory.name != old.get('run') or report.get('run') != directory.name
                or old.get('actions') != report.get('actions')):
            return None
        note = old.get('film_review')
        if not isinstance(note, dict):
            return None
        name, tag, cause = note.get('first_frame'), note.get('tag'), note.get('cause')
        if (not isinstance(name, str) or not re.fullmatch(r'(?:95-deep-\d{4,8}|90-timeline-gameplay-\d{10})\.png', name)
                or not isinstance(tag, str) or len(tag) > 64 or not re.fullmatch(r'[a-z][a-z0-9]*(?:-[a-z0-9]+)*', tag)
                or not isinstance(cause, str) or not cause.strip() or len(cause) > 500 or len(cause.splitlines()) != 1):
            return None
        frame = directory / 'progress-screenshots' / name
        if frame.parent.is_symlink() or frame.is_symlink() or not frame.is_file() or not frame.stat().st_size:
            return None
        result = dict(first_frame=name, tag=tag, cause=cause)
        if 'confidence' in note:
            confidence = note['confidence']
            if type(confidence) not in (int, float) or not 0 <= confidence <= 1:
                return None
            result['confidence'] = confidence
        elif not name.startswith('95-deep-'):
            return None
        seconds = note.get('seconds_from_first_frame')
        if type(seconds) in (int, float) and 0 <= seconds < 86400:
            result['seconds_from_first_frame'] = seconds
        return result
    except (OSError, ValueError, RecursionError):
        return None


def archive_review(directory, report):
    # Image decoding failures should never prevent the action-log review from being saved.
    try:
        sheet = build_contact_sheet(directory)
    except Exception as failure:
        sheet, report['contact_sheet_error'] = None, str(failure)[:200]
    if sheet:
        report['contact_sheet'] = sheet.name
    report.pop('film_review', None)
    if note := prior_film_review(directory, report):
        report['film_review'] = note
    write_json(directory / 'postmortem.json', report)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('paths', nargs='+')
    parser.add_argument('--write', action='store_true', help='save postmortem.json in each run directory')
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args(argv)
    reports = []
    for raw in args.paths:
        report = review(raw)
        reports.append(report)
        if args.write:
            directory = Path(raw) if Path(raw).is_dir() else Path(raw).parent
            archive_review(directory, report)
    if args.json:
        json.dump(reports, sys.stdout, indent=2)
        print()
        return
    for report in reports:
        print(f"{report['run']}: {len(report['findings'])} findings, {report['dumb_seconds']}s of "
              f"{report['span_seconds']}s")
        for f in report['findings']:
            print(f"  {f['start'][11:19]}–{f['end'][11:19]} {f['kind']:<14} {f['seconds']:>6}s  {f['detail']}")


if __name__ == '__main__':
    main()
