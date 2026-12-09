"""Describe targeted fresh starts and score escape to usable wood from native traces."""

from datetime import datetime
from hashlib import sha256
import json
from math import hypot
from pathlib import Path
import re


STAGES = ('S0-adopt', 'S1-stone')
FAMILIES = {'desert', 'snow', 'badlands', 'jungle', 'island', 'mountain'}
WOOD = re.compile(r'minecraft:(?:stripped_)?[a-z_]+_(?:log|wood|planks)\Z')
SHA256 = re.compile(r'[0-9a-f]{64}\Z')


def read_roster(path, definitions, selected):
    data = path.read_bytes()
    roster = json.loads(data)
    if not isinstance(roster, dict):
        raise ValueError('Resource rosters must be JSON objects')
    version, cohort = roster.get('version'), roster.get('cohort')
    if type(version) is not int or version < 1 or cohort not in ('creative', 'held-out'):
        raise ValueError('Resource starts require a positive roster version and a creative or held-out cohort')
    if cohort == 'held-out' and path.stat().st_mode & 0o077:
        raise ValueError('Keep the held-out roster readable only by its operator')
    profiles = roster.get('profiles')
    if not isinstance(profiles, list) or not profiles:
        raise ValueError('The resource roster is empty')
    fixed = {seed for segment in definitions.values() for seed in segment['start'].get('seeds', ())}
    seeds, names = set(), set()
    for profile in profiles:
        if not isinstance(profile, dict):
            raise ValueError('Resource profiles must be JSON objects')
        name, family, seed, travel = (profile.get(key) for key in ('id', 'family', 'seed', 'min_travel_blocks'))
        digest = profile.get('native_profile_sha256')
        if (not isinstance(name, str) or not re.fullmatch(r'[a-z0-9-]{1,50}', name) or name in names
                or family not in FAMILIES or type(seed) is not int or not -(2**63) <= seed < 2**63
                or seed in fixed or seed in seeds or type(travel) is not int or not 0 <= travel <= 1024
                or not isinstance(digest, str) or not SHA256.fullmatch(digest)):
            raise ValueError('Invalid or repeated native resource profile, or a frozen seed reused in the resource roster')
        seeds.add(seed)
        names.add(name)
    if cohort == 'held-out' and {profile['family'] for profile in profiles} != FAMILIES:
        raise ValueError('The private roster must cover all six target biome families')
    if selected is not None:
        if cohort != 'creative' or selected not in names:
            raise ValueError('Select one named profile only for a creative-suite run')
        profiles = [profile for profile in profiles if profile['id'] == selected]
    return {'version': version, 'cohort': cohort, 'sha256': sha256(data).hexdigest(),
            'selection': selected, 'profiles': {profile['seed']: profile for profile in profiles}}


def configured_cases(fixtures, ids):
    """Read the archived part of the frozen roster without opening world saves."""
    fixed = set()
    for definition in ids.values():
        start = definition['start']
        if start['kind'] != 'archive':
            continue
        index = fixtures / start['fixture']
        if index.is_file():
            fixed.update(int(name.removeprefix('seed-')) for name in json.loads(index.read_bytes()))
    return fixed


def stamp(action):
    return datetime.fromisoformat(action['at'].replace('Z', '+00:00'))


def score_report(report, profile, run_outcome):
    trace = Path(report) / 'actions.jsonl'
    threshold = profile['min_travel_blocks']
    score = {'profile': profile['id'], 'family': profile['family'], 'required_travel_blocks': threshold,
             'outcome': 'incomplete-evidence', 'native_qualification_sha256': profile['native_profile_sha256']}
    if run_outcome == 'fail-harness' or not trace.is_file():
        return score

    start, latest, start_time, first_inventory = None, None, None, False
    maximum, observed_water, first_wood, outside_start = 0.0, False, None, False
    with trace.open(encoding='utf-8') as lines:
        for line in lines:
            try:
                action = json.loads(line)
            except json.JSONDecodeError:
                return score
            if not action.get('ok') or not isinstance(action.get('observation'), dict):
                continue
            observed = action['observation']
            if action['action'] == 'observe' and observed.get('inWorld') and observed.get('dimension') == 'minecraft:overworld':
                if observed.get('dead') or observed.get('health', 20) <= 0:
                    break
                point = observed.get('position')
                if isinstance(point, dict) and 'x' in point and 'z' in point:
                    latest = point['x'], point['z']
                    if start is None:
                        start, start_time = latest, stamp(action)
                    maximum = max(maximum, hypot(latest[0] - start[0], latest[1] - start[1]))
                observed_water |= observed.get('inWater') is True
            if action['action'] != 'get_inventory' or latest is None or not isinstance(observed.get('slots'), list):
                continue
            wood = [slot['id'] for slot in observed['slots']
                    if WOOD.fullmatch(slot.get('id') or '') and slot.get('count', 0) > 0]
            if not first_inventory:
                if wood:
                    return score | {'outcome': 'wood-present-at-start'}
                first_inventory = True
            distance = hypot(latest[0] - start[0], latest[1] - start[1])
            if wood and first_wood is None:
                first_wood = {'seconds': round((stamp(action) - start_time).total_seconds(), 2),
                              'distance_blocks': round(distance, 1), 'item': wood[0]}
                outside_start = distance >= threshold
    if not first_inventory:
        return score
    outcome = 'no-wood-reached'
    if first_wood:
        outcome = 'wood-reached' if outside_start else 'wood-found-within-start'
    return score | {'outcome': outcome, 'first_wood': first_wood, 'furthest_blocks': round(maximum, 1),
                    'observed_in_water': observed_water}
