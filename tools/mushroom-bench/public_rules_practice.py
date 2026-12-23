"""Nominate timber practice from explicitly selected, completed public Linux reports."""

import argparse
from collections import defaultdict
from hashlib import sha256
from math import dist, isfinite
from pathlib import Path
import json
import re
import sys

from fixtures import canonical_json
from postmortem import position_of, read_rows
from skill_chunks import MUTATIONS

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-dojo'))
from curriculum import public_evidence, public_receipt


SEGMENTS = Path(__file__).with_name('segments.json')
TIMBER = re.compile(r'minecraft:[a-z_]+_log')


def stock(slots):
    if not isinstance(slots, list):
        return None
    carried = set()
    for stack in slots:
        if (not isinstance(stack, dict) or not isinstance(stack.get('id'), str)
                or type(stack.get('count')) is not int or stack['count'] < 0):
            return None
        if stack['count'] and stack['id'].endswith(('_log', '_planks')):
            carried.add(stack['id'])
    return carried


def horizontal(position):
    return position[::2]


def native_position(row):
    position = position_of(row)
    if position and all(type(value) in (int, float) for value in position):
        return position
    return None


def log_center(row):
    target = row.get('args')
    target = target.get('pos') if isinstance(target, dict) else None
    if isinstance(target, list) and len(target) == 3 and all(type(v) in (int, float) and isfinite(v) for v in target):
        return tuple(v + 0.5 for v in target)
    return None


def timber_sequence(rows):
    """Recognize the first carried timber, with movement and the typed break witnessed by the bridge."""
    pose = walk = cut = None
    empty = pickup = False
    watcher_owns = avatar_owns = False
    for row in rows:
        name, at = row['action'], row['t']
        if name == 'watcher_wheel' or name == 'avatar_skill':
            if name == 'watcher_wheel':
                watcher_owns = row.get('state') != 'resumed'
            else:
                avatar_owns = row.get('state') == 'running'
            pose = walk = cut = None
            empty = pickup = False
            continue
        if row.get('by') not in (None, 'rules'):
            pose = walk = cut = None
            empty = pickup = False
            continue
        if watcher_owns or avatar_owns:
            continue
        if walk and not 0 <= at - walk[2] <= 35:
            walk = cut = None
        observation = row.get('observation')
        if name == 'companion_emergency':
            pose = walk = cut = None
            continue
        if row.get('ok') is not True or not isinstance(observation, dict):
            continue
        if name == 'get_inventory':
            carried = stock(observation.get('slots'))
            if carried is None:
                walk = cut = None
            elif carried:
                if empty and cut and cut[0] in carried and 0 <= at - cut[2] <= 10:
                    return ('go_to', 'mine_block', 'go_to') if pickup else ('go_to', 'mine_block')
                return None
            else:
                empty = True
        elif name == 'observe':
            feet = native_position(row)
            if (feet and observation.get('inWorld') is True and observation.get('onGround') is True
                    and not any(observation.get(flag) for flag in ('inWater', 'dead', 'onFire'))):
                pose = (feet, at)
            else:
                pose = walk = cut = None
        elif name == 'go_to':
            feet, view = native_position(row), observation.get('player')
            if (not feet or not isinstance(view, dict) or view.get('onGround') is not True
                    or not pose or not 0 <= at - pose[1] <= 10):
                pose = walk = cut = None
                continue
            start = pose[0]
            moved = dist(horizontal(start), horizontal(feet))
            ticks = observation.get('ticks')
            walked = type(ticks) is int and ticks > 0
            arrived = observation.get('arrived') is True
            # The bridge can lose its item target because the player collected it during the walk.
            args = row.get('args')
            lost_item_target = (isinstance(args, dict) and type(args.get('entityId')) is int
                                and observation.get('reason') == 'target entity is gone')
            if (cut and (arrived or lost_item_target)
                    and dist(horizontal(feet), horizontal(cut[1])) <= 2 and abs(feet[1] - cut[1][1]) <= 3):
                pickup |= walked and moved >= 0.25
            else:
                walk = (start, feet, at) if arrived and walked and moved >= 0.75 else None
                cut = None
                pickup = False
            pose = (feet, at)
        elif name == 'break_block':
            if observation.get('broken') is not True or observation.get('already'):
                continue
            block, center = observation.get('block'), log_center(row)
            if not walk or not empty or not center or not isinstance(block, str) or not TIMBER.fullmatch(block):
                walk = cut = None
                continue
            start, arrived, _ = walk
            eye = (arrived[0], arrived[1] + 1.62, arrived[2])
            approached = dist(horizontal(start), horizontal(center)) - dist(horizontal(arrived), horizontal(center))
            if (approached < 0.25 or dist(eye, center) > 5
                    or (cut and (block != cut[0] or horizontal(center) != horizontal(cut[1])))):
                walk = cut = None
                continue
            cut = (block, min(center, cut[1], key=lambda point: point[1]) if cut else center, at)
        elif name in MUTATIONS:
            pose = walk = cut = None
    return None


def public_metadata(path, root):
    if not public_evidence(path, root) or not path.is_file():
        return None
    try:
        receipt = json.loads(path.read_text())
        canonical_json(receipt)
    except (ValueError, OSError):
        return None
    if not isinstance(receipt, dict):
        return None
    if any(receipt.get(key) for key in ('heldout', 'held_out', 'held-out', 'held_out_roster', 'text_only', 'text-only')):
        return None
    # The remote score links a report relative to the admitted job. Verify that link below.
    flags = {key: value for key, value in receipt.items() if key != 'report'}
    return receipt if public_receipt(flags, root) else None


def linux_receipt(report, root):
    attempt = report.parent.parent
    records = []
    for name in ('request.json', 'linux-job.json', 'scored.json'):
        metadata = public_metadata(attempt / name, root)
        if metadata is None:
            return None
        records.append(metadata)
    request, submission, score = records
    job = 'linux-' + sha256(str(attempt).encode()).hexdigest()[:24]
    if (submission.get('job') != job or score.get('job') != job
            or canonical_json(submission.get('request')) != canonical_json(request)):
        return None
    if (score.get('host') != 'linux' or score.get('platform') != 'linux' or score.get('outcome') != 'pass'
            or type(score.get('returncode')) is not int or score['returncode'] != 0 or score.get('timed_out') is not False
            or score.get('report') != str(report.relative_to(attempt))
            or canonical_json({key: score[key] for key in request if key in score}) != canonical_json(request)):
        return None
    return request


def witnessed_start(report, root, parts, segment, seed):
    request = linux_receipt(report, root)
    if (request is None or request.get('revision') != parts[0] or request.get('segment') != segment['id']
            or request.get('stage') != segment['stage'] or request.get('origin') != 'natural'
            or type(request.get('seed')) is not int or request['seed'] != seed or request.get('fixture') != parts[2]
            or request.get('fixture_sha256') is not None or request.get('restore_sha256') is not None):
        return None
    return request['revision']


def public_survival_rows(reports, root):
    eligible = {segment['id']: segment
                for segment in json.loads(SEGMENTS.read_text()) if segment['id'] in ('S0-adopt', 'S1-stone')}
    for report in reports:
        if not public_evidence(report, root) or not report.is_dir():
            continue
        parts = report.relative_to(root).parts
        if (len(parts) != 6 or parts[4] != 'reports' or parts[1] not in eligible
                or not re.fullmatch(r'[a-f0-9]{40}', parts[0])):
            continue
        stage = parts[1]
        seed = re.fullmatch(r'seed-(-?\d+)', parts[2])
        if not seed:
            continue
        revision = witnessed_start(report, root, parts, eligible[stage], int(seed[1]))
        if revision is None:
            continue
        actions, status, native, build = (report / name for name in ('actions.jsonl', 'status', 'game.log', 'source-build.txt'))
        if not all(public_evidence(path, root) and path.is_file() for path in (actions, status, native, build)):
            continue
        if status.read_text().strip() != 'finished':
            continue
        if re.findall(r'^Revision ([a-f0-9]{40})\b', build.read_text(), re.M) != [revision]:
            continue
        missing = set(eligible[stage]['pass']['native_markers'])
        with native.open(encoding='utf-8', errors='replace') as log:
            for line in log:
                missing = {marker for marker in missing if marker not in line}
                if not missing:
                    break
        if missing:
            continue
        yield revision, stage, int(seed[1]), read_rows(actions)


def nominate(reports, root):
    cohorts = defaultdict(set)
    for revision, stage, seed, rows in public_survival_rows(reports, root):
        sequence = timber_sequence(rows)
        if sequence:
            cohorts[revision, stage, sequence].add(seed)
    return [dict(drill='log', situation='rules', objective='starter-wood', revision=revision, stage=stage,
                 sequence=list(sequence), starts=len(seeds))
            for (revision, stage, sequence), seeds in sorted(cohorts.items()) if len(seeds) >= 2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path, nargs='+', help='absolute path beneath the ordinary bench/runs directory')
    args = parser.parse_args()
    root = Path.home() / 'Library/Application Support/MushroomQA/bench/runs'
    print(json.dumps(nominate(args.report, root), indent=2))


if __name__ == '__main__':
    main()
