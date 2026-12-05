"""Cheap post-mortem of a native run's action log: find the moments a watcher would call dumb.

Three general rules, no per-scenario cases:
- idle: the bot issues no world-changing action and its body stays put for a long stretch.
- cycle: the same short sequence of world-changing actions repeats while inventory and health stay unchanged.
- hollow-arrival: a move toward one target keeps reporting arrival without anything else happening there.

Usage: postmortem.py RUN_DIR_OR_ACTIONS_JSONL... [--write] [--json]
With --write each run directory gets a postmortem.json beside its actions.jsonl.
"""

import argparse
from datetime import datetime
import json
import math
import re
from pathlib import Path
import sys

# Tool calls that change the world or the body. Everything else (looking, reading state, progress markers such
# as cooking or path events) is watching, and watching for long stretches is what the user calls standing around.
ACTIVE = frozenset({'go_to', 'move', 'break_block', 'place_block', 'craft', 'attack_entity', 'interact_block',
                    'interact_entity', 'use_item', 'click_slot', 'transfer_items'})
BULKY = ('get_blocks', 'scan_blocks', 'get_entities', 'get_block')
ACTION_NAME = re.compile(r'"action":\s*"([^"]+)"')
AT = re.compile(r'"at":\s*"([^"]+)"')
IDLE_SECONDS = 20  # longer than any sensible pause to think, aim or wait for a furnace tick
IDLE_RADIUS = 1.0  # blocks; hopping in place still counts as standing around
CYCLE_MAX_PERIOD = 6
CYCLE_MIN_REPEATS = 3
ARRIVAL_REPEATS = 3
ARRIVAL_WINDOW = 60
MIN_SECONDS = 15  # quick repeats are normal (swinging at a mob, nudging into place)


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
                row['t'] = instant(row['at']).timestamp()
                rows.append(row)
    return rows


def parse(line):
    try:
        return json.loads(line)
    except ValueError:
        return None


def position_of(row):
    observation = row.get('observation') if isinstance(row.get('observation'), dict) else {}
    position = observation.get('position') or (observation.get('player') or {}).get('position')
    if isinstance(position, dict):
        position = [position.get('x'), position.get('y'), position.get('z')]
    if isinstance(position, list) and len(position) == 3 and all(isinstance(v, (int, float)) for v in position):
        return position
    return None


def signature(row):
    """What a world-changing action was aimed at, coarse enough that a repeat looks identical."""
    args = row.get('args') if isinstance(row.get('args'), dict) else {}
    target = args.get('entityId')
    if target is None and isinstance(args.get('pos'), list):
        target = tuple(round(v) for v in args['pos'])
    if target is None:
        target = args.get('item') or args.get('recipe') or args.get('slot')
    return (row['action'], target)


def inventory_key(row):
    slots = (row.get('observation') or {}).get('slots')
    if not isinstance(slots, list):
        return None
    counts = {}
    for item in slots:
        if isinstance(item, dict) and isinstance(item.get('id'), str):
            counts[item['id']] = counts.get(item['id'], 0) + (item.get('count') or 0)
    return tuple(sorted(counts.items()))


def finding(kind, start, end, detail):
    return {'kind': kind, 'start': start['at'], 'end': end['at'], 'seconds': round(end['t'] - start['t'], 1),
            'detail': detail}


def idle_stretches(rows):
    found = []
    anchor = None  # first row of the current stretch, with its position
    origin = None
    last = None
    for row in rows:
        position = position_of(row)
        active = row['action'] in ACTIVE
        moved = position is not None and origin is not None and math.dist(position, origin) > IDLE_RADIUS
        if active or moved:
            if anchor and last and last['t'] - anchor['t'] >= IDLE_SECONDS:
                found.append(finding('idle', anchor, last, f'no action and under {IDLE_RADIUS:g} block of movement'))
            anchor, origin = (row, position) if position is not None else (None, None)
            if active:
                anchor = None
        elif anchor is None and position is not None:
            anchor, origin = row, position
        last = row
    if anchor and last and last['t'] - anchor['t'] >= IDLE_SECONDS:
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
            while active[i + repeats * period:i + (repeats + 1) * period] and \
                    [entry[1] for entry in active[i + repeats * period:i + (repeats + 1) * period]] == pattern:
                repeats += 1
            if repeats >= CYCLE_MIN_REPEATS and (period > 1 or pattern[0][0] != 'go_to'):
                end = i + repeats * period - 1
                if active[i][2] == active[end][2] and (best is None or repeats * period > best[1] * best[0]):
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


def review(path):
    path = Path(path)
    actions = path / 'actions.jsonl' if path.is_dir() else path
    rows = read_rows(actions)
    findings = dedupe([f for f in idle_stretches(rows) + cycles(rows) + list(hollow_arrivals(rows))
                       if f['kind'] == 'idle' or f['seconds'] >= MIN_SECONDS])
    return {'run': actions.parent.name, 'actions': len(rows),
            'span_seconds': round(rows[-1]['t'] - rows[0]['t'], 1) if rows else 0,
            'dumb_seconds': round(sum(f['seconds'] for f in merge_spans(findings)), 1),
            'findings': findings}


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
            (directory / 'postmortem.json').write_text(json.dumps(report, indent=2) + '\n')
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
