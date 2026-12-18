"""Fingerprint the exact native Java inputs shared by the QA schedulers."""

from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess

from fixtures import read_json
from information_value import expected_novelty, recent_outcomes
from information_value import end_entry_spot_check_ready, fingerprint, finish, heartbeat_ready, history, reserve, samples
from java_priority import LANES as JAVA_LANES, NATIVE_RUNNER_PATHS
from regression_guards import END_ENTRY
from results import read_log
from world_variety import seed_profiles


REPO = Path(__file__).resolve().parents[2]
HUD_SOURCE = ('mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest/java/'
              'dev/alicon/mushroomyorkie/entity/ExpeditionDebugHud.java')
HARNESS_PATHS = ('tools/playtest-harness', 'scripts/run-mushroom-java-survival.sh',
                 'gradle/fabric-mod.gradle', 'mods/mushroom-the-yorkie/src/gametest')


def canonical_digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def git(*args):
    return subprocess.check_output(['git', *args], cwd=REPO, text=True).strip()


@lru_cache(maxsize=256)
def java_build(revision, bridge_digest):
    if not re.fullmatch(r'[a-f0-9]{40}', revision):
        raise ValueError('A Java scheduling fingerprint requires an exact revision')
    paths = ('mods/mushroom-the-yorkie', *HARNESS_PATHS)
    mod, *harness = git('rev-parse', *(f'{revision}:{path}' for path in paths)).splitlines()
    native_runner = git('ls-tree', revision, '--', *NATIVE_RUNNER_PATHS)
    properties = git('show', f'{revision}:gradle.properties')
    match = re.search(r'^minecraft_version\s*=\s*(\S+)', properties, re.M)
    if not match:
        raise ValueError(f'Cannot identify the Minecraft version for {revision}')
    return mod, canonical_digest([*harness, native_runner, bridge_digest]), match[1]


def chat_debug_value(segment):
    return segment.get('environment', {}).get('MUSHROOM_EXPEDITION_CHAT_DEBUG', '1')


@lru_cache(maxsize=128)
def hud_supported(revision):
    return subprocess.run(['git', 'cat-file', '-e', f'{revision}:{HUD_SOURCE}'], cwd=REPO,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def hud_debug_value(revision, segment):
    explicit = segment.get('environment', {}).get('MUSHROOM_EXPEDITION_HUD_DEBUG')
    return explicit if explicit is not None else ('1' if hud_supported(revision) else '0')


def java_inputs(trial, segment, host, bridge_digest, *, observer_handoff=False):
    mod, harness, version = java_build(trial.revision, bridge_digest)
    identity, seed, archive = trial.case
    environment = {'MUSHROOM_EXPEDITION_HUD_DEBUG': hud_debug_value(trial.revision, segment),
                   'MUSHROOM_EXPEDITION_LIVE_VIEW': '1', **segment.get('environment', {})}
    environment['MUSHROOM_EXPEDITION_CHAT_DEBUG'] = chat_debug_value(segment)
    if observer_handoff:
        environment['MUSHROOM_EXPEDITION_OBSERVER_HANDOFF'] = '1'
    if host == 'linux' and 'MUSHROOM_EXPEDITION_LIVE_VIEW' not in segment.get('environment', {}):
        environment['MUSHROOM_EXPEDITION_LIVE_VIEW'] = '0'
    if environment.get('MUSHROOM_EXPEDITION_PRIVATE_RUN') == '1':
        environment['MUSHROOM_EXPEDITION_LIVE_VIEW'] = '0'
    fixture = {'id': identity, 'seed': seed, 'stage': segment['stage'], 'origin': segment['start']['origin'],
               'tick_rate': trial.rate, 'max_ticks': segment.get('max_ticks'), 'environment': environment}
    if archive is not None:
        manifest = read_json(archive / 'fixture.json')
        fixture.update({key: manifest[key] for key in ('sha256_of_tar', 'restore_sha256')})
    return {'mod_build': mod, 'harness': harness, 'minecraft': version,
            'scenario': trial.creative or trial.name, 'fixture': canonical_digest(fixture),
            'platform': host, 'lane': JAVA_LANES[host]}


@lru_cache(maxsize=8)
def public_spawn_biomes(home):
    audit = home / 'feature-evidence/epic-191-217-biome-coverage'
    profiles = {}
    for name, key in [('native-spawn-biomes.json', 'seeds'), ('creative-biome-starts-v2.json', 'profiles')]:
        path = audit / name
        if path.is_file():
            public = read_json(path)
            if public.get('cohort') not in (None, 'creative'):
                continue
            profiles.update({str(row['seed']): row['biome'] for row in public[key]})
    return profiles


def world_identity(name, case, definition, *, home=None, revision=None, tick_rate=None):
    identity, seed, archive = case
    origin = definition['start']['origin']
    environment = definition.get('environment', {})
    kit = environment.get('MUSHROOM_EXPEDITION_KIT_ID')
    inputs = [seed, name, identity, origin]
    if kit:
        inputs.extend((kit, environment.get('MUSHROOM_EXPEDITION_KIT_ROLL')))
    key = canonical_digest(inputs)
    biome = public_spawn_biomes(home).get(str(seed)) if home and origin == 'natural' else None
    profile = seed_profiles().get(seed)
    if archive is not None:
        practice = read_json(archive / 'fixture.json').get('practice', {})
        biome = practice.get('biome', biome)
    return json.dumps({'identity': key, 'fixture': identity, 'seed': seed, 'spawn_biome': biome,
                       'screened_biome': profile['biome'] if profile else None,
                       'scenario': name, 'rung': definition.get('rung'), 'revision': revision,
                       'tick_rate': tick_rate, **({'kit_id': kit} if kit else {})}, separators=(',', ':'))


def record_gate_start(home, run_id, *, name, case, revision, rate, definition, host, bridge, purpose, budget):
    from types import SimpleNamespace
    import time

    trial = SimpleNamespace(revision=revision, case=case, name=name, creative=None, rate=rate)
    inputs = java_inputs(trial, definition, host, bridge)
    with samples(home, write=True) as db:
        return reserve(db, run_id, inputs, 'gate', time.time(), purpose=purpose, budget=budget,
                       world=world_identity(name, case, definition, home=home, revision=revision, tick_rate=rate))


def needs_rig_review(db, key):
    """Allow one routine retry without counting setup failures as gameplay."""
    recent = db.execute(
        """SELECT outcome FROM qa_sample WHERE fingerprint=? AND finished IS NOT NULL
           ORDER BY started DESC, run_id DESC LIMIT 2""", (key,)
    ).fetchall()
    return recent == [(None,), (None,)]


def choose_trial(db, candidates, active, host, at, *, new_inputs_only=False, explore=False, evidence=None,
                 prefer_creative=None):
    """Prefer an unsettled input. A settled pass can use the lane heartbeat."""
    heartbeat = None
    spot_check = None
    novel = None
    due = heartbeat_ready(db, JAVA_LANES[host], at)
    groups = recent_outcomes(db, JAVA_LANES[host], at) if explore or evidence is not None else {}
    recent = set()
    for trial, position, inputs in candidates:
        key = fingerprint(inputs)
        if key in active or key in recent:
            continue
        recent.add(key)
        if needs_rig_review(db, key):
            continue
        score = history(db, key)
        gain = expected_novelty(db, inputs, at, groups=groups)
        if evidence is not None:
            value = evidence.fixture(trial.revision, inputs)
            heartbeat_only = getattr(trial, 'heartbeat_only', False) or inputs['scenario'] == END_ENTRY
            if (not value.faded and not score['settled'] and (not heartbeat_only or value.churn)
                    and (not new_inputs_only or not score['n'])):
                in_preferred_lane = prefer_creative is None or bool(trial.creative) == prefer_creative
                if not gain and not value.churn:
                    continue
                rank = in_preferred_lane, value.weight * (1 if value.churn else gain), -score['n'] if explore else 0
                if novel is None or rank > novel[0]:
                    novel = rank, (trial, position, inputs, 'routine'), gain
            if not due or score['known_failure'] or value.consistent == 'fail':
                continue
            if inputs['scenario'] == END_ENTRY:
                if spot_check is None:
                    spot_check = trial, position, inputs, 'heartbeat'
            elif value.faded and value.spot_due and (heartbeat is None or value.weight > heartbeat[0]):
                heartbeat = value.weight, (trial, position, inputs, 'heartbeat')
            continue
        if inputs['scenario'] == END_ENTRY:
            if due and spot_check is None and not score['known_failure']:
                spot_check = trial, position, inputs, 'heartbeat'
            continue
        if (not getattr(trial, 'heartbeat_only', False)
                and not score['settled'] and (not new_inputs_only or not score['n'])):
            if not explore:
                return trial, position, inputs, 'routine'
            rank = gain, -score['n']
            if gain and (novel is None or rank > novel[0]):
                novel = rank, (trial, position, inputs, 'routine'), gain
        if due and score['settled'] and not score['known_failure']:
            last = db.execute('SELECT max(started) FROM qa_sample WHERE fingerprint=?', (key,)).fetchone()[0]
            if heartbeat is None or last < heartbeat[0]:
                heartbeat = last, (trial, position, inputs, 'heartbeat')
    if novel is not None:
        trial, position, inputs, intent = novel[1]
        if isinstance(position, dict):
            position = dict(position, expected_novelty=novel[2])
        return trial, position, inputs, intent
    if spot_check and end_entry_spot_check_ready(db, JAVA_LANES[host], at):
        return spot_check
    return heartbeat[1] if heartbeat is not None else None


def record_java_result(db, run_id, receipt_path):
    result = read_json(receipt_path)
    if result['run_id'] != run_id:
        raise ValueError('The admitted Java run and receipt do not match')
    segment, = result['segments'].values()
    case, = segment['runs']
    record_native_sample(db, run_id, result.get('native_revision', result['revision']), case, result['finished_at'])


def record_native_sample(db, run_id, revision, case, finished_at):
    report = Path(case['report'])
    code = case.get('returncode')
    source_lines = read_log(report, 'source-build.txt').splitlines()
    exact = bool(source_lines) and source_lines[0].split(',', 1)[0] == f'Revision {revision}'
    reached_world = (report / 'status').is_file()
    outcome, kind = None, None
    if exact and reached_world:
        if case['outcome'] == 'pass' and code == 0:
            outcome = 'pass'
        elif case['outcome'] in ('fail-mushroom', 'fail-bot', 'timeout'):
            outcome = 'fail'
            kind = 'mushroom' if case['outcome'] == 'fail-mushroom' else 'bot'
    if case.get('biome_source') == 'native':
        row = db.execute('SELECT identity FROM qa_sample_world WHERE run_id=?', (run_id,)).fetchone()
        if row and row[0].startswith('{'):
            profile = json.loads(row[0])
            profile['spawn_biome'] = case['spawn_biome']
            db.execute('UPDATE qa_sample_world SET identity=? WHERE run_id=?',
                       (json.dumps(profile, separators=(',', ':')), run_id))
    finish(db, run_id, outcome, finished_at, report, reason=case['category'], kind=kind)
