"""Cheap post-mortem of a native run's action log: find the moments a watcher would call dumb.

Three general rules, no per-scenario cases:
- idle: the bot issues no world-changing action and its body stays put for a long stretch.
- cycle: the same short sequence of world-changing actions repeats while inventory and health stay unchanged.
- hollow-arrival: a move toward one target keeps reporting arrival without anything else happening there.

Usage: postmortem.py RUN_DIR_OR_ACTIONS_JSONL... [--write] [--json]
With --write each run directory gets a postmortem.json beside its actions.jsonl.
"""

import argparse
from bisect import bisect_left, bisect_right
from datetime import datetime
import json
import math
import re
from pathlib import Path
import sys

from fixtures import write_json

# Tool calls that change the world or the body. Everything else (looking, reading state, progress markers such
# as cooking or path events) is watching, and watching for long stretches is what the user calls standing around.
ACTIVE = frozenset({'go_to', 'move', 'break_block', 'place_block', 'craft', 'attack_entity', 'interact_block',
                    'interact_entity', 'use_item', 'click_slot', 'transfer_items'})
BULKY = ('get_blocks', 'scan_blocks', 'get_entities', 'get_block')
ACTION_NAME = re.compile(r'"action":\s*"([^"]+)"')
AT = re.compile(r'"at":\s*"([^"]+)"')
IDLE_SECONDS = 20  # report long idle findings for triage
IDLE_WORK_SECONDS = 4  # measure the threshold used by the live idle-work controller
IDLE_RADIUS = 1.0  # blocks; hopping in place still counts as standing around
CYCLE_MAX_PERIOD = 6
CYCLE_MIN_REPEATS = 3
ARRIVAL_REPEATS = 3
ARRIVAL_WINDOW = 60
MIN_SECONDS = 15  # quick repeats are normal (swinging at a mob, nudging into place)
TRAP_SECONDS = 30
MOVEMENT = frozenset({'go_to', 'move'})
VERSION = 3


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
                    rows.append({'at': at, 'action': skim, 't': instant(at).timestamp()})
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


def idle_stretches(rows, threshold=IDLE_SECONDS, productive=False):
    found = []
    anchor = None  # first row of the current stretch, with its position
    origin = None
    last = None
    for row in rows:
        position = position_of(row)
        observation = observation_of(row)
        player = observation.get('player')
        actor = player if isinstance(player, dict) else observation
        sleeping = actor.get('sleeping') is True or actor.get('screen') == 'InBedChatScreen'
        active = sleeping or (productive_idle_action(row) if productive else row['action'] in ACTIVE)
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


def cycles(rows):
    """Repeating action sequences with no change in inventory or health between their first and last pass."""
    active = []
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
    found = []
    i = 0
    while i < len(active):
        best = None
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
    for row in rows:
        if row['action'] not in ACTIVE:
            continue
        observation = row.get('observation') if isinstance(row.get('observation'), dict) else {}
        target = signature(row)[1]
        if row['action'] == 'go_to' and observation.get('arrived') is True and target is not None:
            previous = streak.get(target, [])
            if previous and row['t'] - previous[-1]['t'] > ARRIVAL_WINDOW and target in found:
                hit = found.pop(target)
                yield finding('hollow-arrival', hit['first'], hit['last'],
                              f"arrived at {target} {hit['count']} times without acting on it")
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
                yield finding('hollow-arrival', hit['first'], hit['last'],
                              f"arrived at {target} {hit['count']} times without acting on it")
            found.clear()
    for target, hit in found.items():
        yield finding('hollow-arrival', hit['first'], hit['last'],
                      f"arrived at {target} {hit['count']} times without acting on it")


def movement_traps(rows):
    """Charge movement inside a tight pocket or during a reported goal stall."""
    rows = sorted(rows, key=lambda row: row['t'])
    moves = []
    windows = []
    movement = 0.0
    left = 0
    for row in rows:
        if row['action'] not in MOVEMENT:
            continue
        ticks = observation_of(row).get('ticks', 0)
        elapsed = row.get('elapsedMs')
        seconds = elapsed / 1000 if type(elapsed) in (int, float) else ticks / 20 if type(ticks) in (int, float) else 0
        if not math.isfinite(seconds) or seconds <= 0:
            seconds = 0
        movement += seconds
        position = position_of(row)
        if not position:
            continue
        if moves and row['t'] - seconds - moves[-1][0]['t'] >= TRAP_SECONDS:
            left = len(moves)
        right = len(moves)
        moves.append((row, seconds, position))
        # Use consecutive observed movement endpoints. Pauses add no movement time.
        # Slide past excursions so one earlier step cannot hide a later pocket.
        while any(max(axis) - min(axis) > 3 for axis in zip(*(entry[2] for entry in moves[left:]))):
            left += 1
        if right - left < 2 or row['t'] - moves[left][0]['t'] + moves[left][1] < TRAP_SECONDS:
            continue
        if windows and left <= windows[-1][1]:
            windows[-1] = windows[-1][0], right
        else:
            windows.append((left, right))
    times = [entry[0]['t'] for entry in moves]
    for row in rows:
        seconds = row.get('seconds')
        if row['action'] == 'walk_goal_stall' and type(seconds) in (int, float) and math.isfinite(seconds) and seconds >= 20:
            first = bisect_left(times, row['t'] - seconds)
            last = bisect_right(times, row['t']) - 1
            if first <= last:
                windows.append((first, last))
    merged = []
    for first, last in sorted(windows):
        if merged and first <= merged[-1][1]:
            merged[-1] = merged[-1][0], max(merged[-1][1], last)
        else:
            merged.append((first, last))
    episodes = []
    trapped = 0.0
    for left, right in merged:
        seconds = sum(entry[1] for entry in moves[left:right + 1])
        trapped += seconds
        start = dict(moves[left][0])
        start['t'] -= moves[left][1]
        start['at'] = datetime.fromtimestamp(start['t'], tz=instant(start['at']).tzinfo).isoformat()
        episodes.append({**finding('trapped', start, moves[right][0], 'movement confined to a pocket or stalled against its goal'),
                         'movement_seconds': round(seconds, 3)})
    return {'movement_seconds': round(movement, 3), 'trapped_seconds': round(trapped, 3),
            'trapped_share': round(trapped / movement, 5) if movement else None,
            'trapped_episodes': episodes}


def review(path):
    path = Path(path)
    actions = path / 'actions.jsonl' if path.is_dir() else path
    rows = read_rows(actions)
    idle = idle_stretches(rows)
    hits = [f for f in idle + cycles(rows) + list(hollow_arrivals(rows))
            if f['kind'] == 'idle' or f['seconds'] >= MIN_SECONDS]
    jobs = [row for row in rows if row['action'] == 'idle_work']
    gathered = sum(row['gathered'] for row in jobs if type(row.get('gathered')) is int and row['gathered'] > 0)
    notices = sum(row['action'] == 'noticed' and row.get('kind') in ('idle', 'long_idle', 'long-idle') for row in rows)
    return {'version': VERSION, 'run': actions.parent.name, 'actions': len(rows),
            'idle_seconds': round(sum(f['seconds'] for f in idle_stretches(rows, IDLE_WORK_SECONDS, productive=True)), 1),
            'idle_work_jobs': len(jobs), 'idle_work_items': gathered, 'idle_notices': notices,
            'span_seconds': round(rows[-1]['t'] - rows[0]['t'], 1) if rows else 0,
            'dumb_seconds': round(sum(f['seconds'] for f in merge_spans(hits)), 1),
            'findings': dedupe(hits), **movement_traps(rows)}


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
            write_json(directory / 'postmortem.json', report)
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
