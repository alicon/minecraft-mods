"""Match rotating gate starts and choose less-seen worlds for exploration."""

from collections import Counter, defaultdict
from contextlib import suppress
from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
import random
import re

from fixtures import K, cases, read_json, write_json
from results import read_log


POOL = Path(__file__).with_name('world-seeds.json')
WATER_GROUPS = ('river-crossing', 'ocean-island', 'near-mushroom-fields', 'archipelago')
TERRAIN_GROUPS = ('peaks', 'ravine-country', 'stony-peaks')
FOCUS_GROUPS = {'water-traversal': WATER_GROUPS, 'terrain-traversal': TERRAIN_GROUPS}
BIOME_ID = re.compile(r'[a-z0-9_.-]+:[a-z0-9_/.-]+\Z')


@lru_cache(maxsize=1)
def seed_pool():
    return read_json(POOL)


@lru_cache(maxsize=1)
def seed_profiles():
    return {row['seed']: row for row in seed_pool()['worlds']}


def seed_case(seed):
    return f'seed-{seed}', seed, None


def gate_roster(fixtures, definitions, selected, host, base, candidate, *, manifest=None, focus=None):
    """Pick one deterministic roster for both arms and every retry of an exact comparison."""
    if manifest and manifest.is_file():
        saved = read_json(manifest)
        if saved['identity'].get('focus') != focus:
            raise ValueError('A pinned rotating gate roster cannot change focus on retry')
        roster = {name: [(identity, seed, fixtures / archive if archive else None)
                         for identity, seed, archive in saved['starts'][name]] for name in selected}
        return roster, saved['identity']
    pool = seed_pool()
    groups = defaultdict(list)
    for row in pool['worlds']:
        groups[row['group']].append(row['seed'])
    roster = {}
    for name in selected:
        definition = definitions[name]
        start = definition['start']
        rng = random.Random(f"{pool['version']}/{host}/{base}/{candidate}/{name}")
        if start['kind'] == 'archive':
            originals = cases(fixtures, definition, K)
            archive_pool = {seed: (identity, seed, path) for identity, seed, path in originals}
            directory = (fixtures / start['fixture']).parent
            for fixture_manifest in directory.glob('seed-*/fixture.json'):
                with suppress(OSError, TypeError, ValueError, KeyError):
                    row = read_json(fixture_manifest)
                    seed, path = row['seed'], fixture_manifest.parent
                    if path.name == f'seed-{seed}' and row['origin'] == start['origin']:
                        archive_pool[seed] = (path.name, seed, path)
            choices = sorted(archive_pool.values())
            rng.shuffle(choices)
            roster[name] = choices[:K]
            continue
        buckets = {group: sorted(seeds) for group, seeds in groups.items()}
        order = sorted(buckets)
        rng.shuffle(order)
        for group in order:
            rng.shuffle(buckets[group])
        chosen = []
        if focus in FOCUS_GROUPS and name == 'S1-stone':
            focused = FOCUS_GROUPS[focus]
            if any(len(buckets.get(group, ())) < 2 for group in focused):
                raise ValueError(f'{focus} requires two screened starts per focused group')
            # Put each kind in the first look, then repeat specialties before filling the cohort.
            chosen = [buckets[group].pop() for _ in range(2) for group in focused]
            order = [group for group in order if group not in focused]
        starts = [seed_case(seed) for seed in chosen]
        starts.extend(seed_case(buckets[group].pop()) for group in order[:K-len(starts)])
        if len(starts) < K:
            extras = [seed_case(seed) for bucket in buckets.values() for seed in bucket]
            rng.shuffle(extras)
            starts.extend(extras[:K-len(starts)])
        if len(starts) != K:
            raise ValueError('The public world pool cannot fill a paired gate roster')
        roster[name] = starts
    signature = [[name, [
        [label, seed, read_json(path/'fixture.json')['sha256_of_tar'] if path else None]
        for label, seed, path in roster[name]]] for name in selected]
    digest = sha256(json.dumps(signature, separators=(',', ':')).encode()).hexdigest()
    identity = {'pool_version': pool['version'], 'sha256': digest}
    if focus:
        identity['focus'] = focus
    if manifest:
        starts = {name: [[label, seed, str(path.relative_to(fixtures)) if path else None]
                         for label, seed, path in roster[name]] for name in selected}
        write_json(manifest, {'identity': identity, 'starts': starts})
    return roster, identity


def recent_worlds(db, started):
    seen, biomes, scenarios = set(), Counter(), Counter()
    rows = db.execute('''SELECT w.identity, s.started, s.inputs FROM qa_sample_world w
                         JOIN qa_sample s USING (run_id)''')
    for encoded, at, inputs in rows:
        if not encoded.startswith('{'):
            continue
        profile = json.loads(encoded)
        seen.add(profile['seed'])
        if at >= started - 3600:
            if biome := profile.get('spawn_biome') or profile.get('screened_biome'):
                biomes[biome] += 1
            scenarios[json.loads(inputs)['scenario']] += 1
    return seen, biomes, scenarios


def fresh_seed(seen, biomes, *, group=None, village=False):
    available = [row for row in seed_profiles().values()
                 if row['seed'] not in seen and (group is None or row['group'] == group)
                 and (not village or row.get('village_near_spawn'))]
    if available:
        least = min(biomes[row['biome']] for row in available)
        return random.choice([row['seed'] for row in available if biomes[row['biome']] == least])
    while True:
        seed = random.getrandbits(64) - 2**63
        if seed not in seen:
            return seed


def observed_biome(report):
    """Use the first in-world native observation, before the controller travels."""
    source = read_log(Path(report), 'game.log')
    if native := re.search(r'Expedition start biome: ([a-z0-9_.-]+:[a-z0-9_/.-]+)', source):
        return native[1]
    with suppress(OSError):
        with (Path(report) / 'actions.jsonl').open(encoding='utf-8', errors='replace') as stream:
            for line in stream:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if row.get('action') != 'observe':
                    continue
                view = row.get('observation')
                if not isinstance(view, dict) or not view.get('inWorld'):
                    continue
                biome = view.get('biome')
                return biome if isinstance(biome, str) and BIOME_ID.fullmatch(biome) else None
    return None


def record_world(result, seed):
    profile = seed_profiles().get(seed, {})
    observed = observed_biome(result['report']) if result.get('report') else None
    launch = read_log(Path(result['report']), 'game.log') if result.get('report') else ''
    creative = re.search(r'Expedition creative start: ([a-z-]+)', launch)
    return {**result, 'spawn_biome': observed or profile.get('biome'),
            'biome_source': 'native' if observed else 'screened' if profile else None,
            **({'creative_start': creative[1]} if creative else {}),
            **({'world_group': profile['group']} if profile else {})}


def record_traversal(result):
    report = result.get('report')
    if not report or result['outcome'] == 'fail-harness':
        return result
    counts = Counter()
    trace = Path(report) / 'actions.jsonl'
    if trace.is_file():
        with trace.open(encoding='utf-8', errors='replace') as stream:
            for line in stream:
                if 'terrain_traversal' not in line:
                    continue
                with suppress(ValueError, KeyError, TypeError):
                    event = json.loads(line)
                    if event['action'] == 'terrain_traversal' and event['event'] in (
                            'attempt', 'landed', 'waiting-for-mushroom'):
                        counts[event['event']] += 1
    blocked = bool(re.search(r'stuck|unreachable|no (?:safe|dry) (?:route|way)|could not reach',
                             str(result.get('category') or ''), re.IGNORECASE))
    return {**result, 'terrain_traversal': {'trace_available': trace.is_file(), 'blocked_stop': blocked,
                                           'attempts': counts['attempt'], 'landings': counts['landed'],
                                           'companion_waits': counts['waiting-for-mushroom']}}
