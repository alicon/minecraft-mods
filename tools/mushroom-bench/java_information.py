"""Fingerprint the exact native Java inputs shared by the QA schedulers."""

from datetime import datetime
from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
from types import SimpleNamespace

from fixtures import read_json
from information_value import fingerprint, finish, heartbeat_ready, history, reserve, samples
from results import read_log


REPO = Path(__file__).resolve().parents[2]
JAVA_LANES = {'mac': 'Mac · Java', 'windows': 'Windows · Java'}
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
    properties = git('show', f'{revision}:gradle.properties')
    match = re.search(r'^minecraft_version\s*=\s*(\S+)', properties, re.M)
    if not match:
        raise ValueError(f'Cannot identify the Minecraft version for {revision}')
    return mod, canonical_digest([*harness, bridge_digest]), match[1]


def java_inputs(trial, segment, host, bridge_digest):
    mod, harness, version = java_build(trial.revision, bridge_digest)
    identity, seed, archive = trial.case
    environment = {'MUSHROOM_EXPEDITION_CHAT_DEBUG': '0', 'MUSHROOM_EXPEDITION_HUD_DEBUG': '0',
                   'MUSHROOM_EXPEDITION_LIVE_VIEW': '1', **segment.get('environment', {})}
    fixture = {'id': identity, 'seed': seed, 'stage': segment['stage'], 'origin': segment['start']['origin'],
               'tick_rate': trial.rate, 'max_ticks': segment.get('max_ticks'), 'environment': environment}
    if archive is not None:
        manifest = read_json(archive / 'fixture.json')
        fixture.update({key: manifest[key] for key in ('sha256_of_tar', 'restore_sha256')})
    return {'mod_build': mod, 'harness': harness, 'minecraft': version,
            'scenario': trial.creative or trial.name, 'fixture': canonical_digest(fixture),
            'platform': host, 'lane': JAVA_LANES[host]}


def choose_trial(db, candidates, active, host, at):
    """Prefer an unsettled input. A settled pass can use the lane heartbeat."""
    heartbeat = None
    due = heartbeat_ready(db, JAVA_LANES[host], at)
    recent = set()
    for trial, position, inputs in candidates:
        key = fingerprint(inputs)
        if key in active or key in recent:
            continue
        recent.add(key)
        score = history(db, key)
        if not score['settled']:
            return trial, position, inputs, 'routine'
        if due and not score['known_failure']:
            last = db.execute('SELECT max(started) FROM qa_sample WHERE fingerprint=?', (key,)).fetchone()[0]
            if heartbeat is None or last < heartbeat[0]:
                heartbeat = last, (trial, position, inputs, 'heartbeat')
    return heartbeat[1] if heartbeat is not None else None


def native_score(revision, case):
    report = Path(case['report'])
    code = case.get('returncode')
    exact = read_log(report, 'source-build.txt').strip().split(',', 1)[0] == f'Revision {revision}'
    reached_world = (report / 'status').is_file()
    outcome, kind = None, None
    if exact and reached_world:
        if case['outcome'] == 'pass' and code == 0:
            outcome = 'pass'
        elif case['outcome'] in ('fail-mushroom', 'fail-bot', 'timeout'):
            outcome = 'fail'
            kind = 'mushroom' if case['outcome'] == 'fail-mushroom' else 'bot'
    return outcome, kind, report


def record_java_result(db, run_id, receipt_path):
    result = read_json(receipt_path)
    if result['run_id'] != run_id:
        raise ValueError('The admitted Java run and receipt do not match')
    segment, = result['segments'].values()
    case, = segment['runs']
    outcome, kind, report = native_score(result['revision'], case)
    finish(db, run_id, outcome, result['finished_at'], report, reason=case['category'], kind=kind)


def reserve_gate_sample(home, attempt, segment, case, name, host, ordinal, started, budget):
    """Account for the exception at admission, before the native outcome is known."""
    purpose = attempt['run_id']
    revision = attempt['revision']
    identity = f'{purpose}-gate-{ordinal}-{host}'
    if attempt.get('scope') == 'held-out':
        mod, harness, version = java_build(revision, attempt['bridge_sha256'])
        inputs = {'mod_build': mod, 'harness': harness, 'minecraft': version, 'scenario': name,
                  'fixture': canonical_digest(identity), 'platform': host, 'lane': JAVA_LANES[host]}
    else:
        trial = SimpleNamespace(revision=revision, creative='', name=name, case=case, rate=attempt['tick_rate'])
        inputs = java_inputs(trial, segment, host, attempt['bridge_sha256'])
    at = datetime.fromisoformat(started).timestamp()
    with samples(home, write=True) as db:
        if not reserve(db, identity, inputs, 'gate', at, purpose=purpose, budget=budget):
            raise ValueError('The planned gate sample has no audit reservation')
    return identity


def finish_gate_sample(home, attempt, row, identity, finished):
    private = attempt.get('scope') == 'held-out'
    if private:
        outcome, kind, report, reason = None, None, 'operator-held', None
    else:
        outcome, kind, report = native_score(attempt['revision'], row)
        reason = row['category']
    with samples(home, write=True) as db:
        finish(db, identity, outcome, finished, report, reason=reason, kind=kind)
