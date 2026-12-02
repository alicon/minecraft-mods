"""Compare one bounded controller change on the pinned Bedrock server fixture."""

import argparse
import base64
import fcntl
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import sys
import time
from zipfile import BadZipFile, ZipFile

from providers import advise
from supervisor import APPLICATION_PAUSE, QA_HOME, read_json, write_json

FIXTURE = 'scripts/fixtures/mushroom-bedrock-autoplay.js'
CASE = 'guest-walk'
FAILURE = 'input: could not interact at the crosshair'
DIGEST = re.compile(r'[0-9a-f]{64}')
VERSION = 'crosshair-far-side-v3'
PREVIOUS_VERSION = 'crosshair-wide-v2'
MIN_SECONDS = 45
REPOSITION = (
    '          const offset = sideSteps++ === 1 ? -2 : 1.4;\n'
    '          actor.moveToLocation({ x: from.x - dz * offset / length, y: from.y, z: from.z + dx * offset / length });'
)
DEFAULT_PLAN = {'ahead': 0.85, 'offsets': [1.6, -1.6, 1.9]}
FAR_SIDE = {'route': 'far-side', 'offsets': [1.8, 1.0, -1.1], 'depths': [0.65, -1.5, -1.35]}


def controller(plan):
    offsets, ahead = plan.get('offsets'), plan.get('ahead')
    if (type(ahead) not in (float, int) or not 0.65 <= ahead <= 1.05
            or not isinstance(offsets, list) or len(offsets) != 3
            or any(type(offset) not in (float, int) or not 1.45 <= abs(offset) <= 2.1 for offset in offsets)
            or offsets[0] * offsets[1] > 0):
        raise ValueError('The proposed movement exceeds the supported canary bounds')
    return (
        f'          const offset = {json.dumps(offsets)}[sideSteps++];\n'
        f'          const ahead = {ahead};\n'
        '          actor.moveToLocation({ x: target.x - (dx * ahead + dz * offset) / length,\n'
        '            y: from.y, z: target.z - (dz * ahead - dx * offset) / length });'
    )


ARC = controller(DEFAULT_PLAN)


def sha(content):
    return hashlib.sha256(content).hexdigest()


def propose(baseline, candidate, plan=DEFAULT_PLAN):
    """Preserve every assertion, all other code, and the exact product packs."""
    with ZipFile(baseline) as original:
        fixture = original.read(FIXTURE).decode()
        if fixture.count(REPOSITION) != 1:
            raise ValueError('The pinned input controller does not match this experiment')
        if plan.get('route') == 'far-side':
            if any(plan.get(key) != value for key, value in FAR_SIDE.items()):
                raise ValueError('The far-side controller does not match its tested movement bounds')
            anchor = '  let sideSteps = 0;'
            if fixture.count(anchor) != 1:
                raise ValueError('The pinned input controller does not expose its retry state')
            fixture = fixture.replace(anchor, anchor + '\n  let bearing;')
            reposition = (
                '          bearing ??= { x: dx / length, z: dz / length };\n'
                '          const step = sideSteps++;\n'
                f'          const offset = {json.dumps(plan["offsets"])}[step];\n'
                f'          const ahead = {json.dumps(plan["depths"])}[step];\n'
                '          actor.moveToLocation({ x: target.x - (bearing.x * ahead + bearing.z * offset),\n'
                '            y: from.y, z: target.z - (bearing.z * ahead - bearing.x * offset) });'
            )
        else:
            reposition = controller(plan)
        fixture = fixture.replace(REPOSITION, reposition)
        with ZipFile(candidate, 'x') as archive:
            for entry in original.infolist():
                content = fixture.encode() if entry.filename == FIXTURE else original.read(entry)
                archive.writestr(entry, content)


def proof(archive, log, code, case, seed):
    with ZipFile(archive) as bundled:
        fixture_hash = sha(bundled.read(FIXTURE))
        addon_hash = sha(bundled.read('mushroom.mcaddon'))
    build = next((json.loads(line.partition(' ')[2]) for line in log.splitlines()
                  if line.startswith('MUSHROOM_PLAY_BUILD ')), {})
    expected = (build.get('case'), build.get('seed'), build.get('seconds'), build.get('sha256'),
                build.get('fixtures', {}).get(Path(FIXTURE).name))
    if expected != (case, seed, MIN_SECONDS, addon_hash, fixture_hash):
        return 'unverified'
    failure = next((json.loads(payload) for payload in re.findall(
        r'^.* ERROR\] \[Scripting\] MUSHROOM_TEST_FAIL (\{.*\})$', log, re.M)), {})
    if code and failure.get('case') == case and failure.get('seed') == seed:
        if failure.get('phase') == 'input' and failure.get('error', '').startswith(FAILURE):
            return 'reproduced'
        return 'other-failure'
    seconds = re.search(r'^MUSHROOM_PLAY_OBSERVED_SECONDS (\d+(?:\.\d+)?)$', log, re.M)
    results = re.findall(r'^.* \[Scripting\] MUSHROOM_PLAY_PASS (\{.*\})$', log, re.M)
    passed = json.loads(results[-1]) if results else {}
    if (not code and not failure and seconds and float(seconds[1]) >= MIN_SECONDS
            and passed.get('seed') == seed and passed.get('counts', {}).get(case, 0) > 0
            and 'Quit correctly' in log):
        return 'passed'
    return 'unverified'


def recent_failure(lane, bundle):
    for result in recent_reports(lane):
        if (result.get('bundle_sha256') == bundle and result.get('status') == 'failed'
                and result.get('case') == CASE and FAILURE in result.get('reason', '')
                and type(result.get('seed')) is int and 0 <= result['seed'] < 1_000_000_000):
            return result
    return {}


def recent_reports(lane):
    reports = sorted((lane / 'evidence').glob('bedrock-server-*/result.json'), reverse=True)
    return [read_json(path) for path in reports[:24]]


def regressions(lane, bundle):
    return {result['seed'] for result in recent_reports(lane)
            if result.get('bundle_sha256') == bundle and result.get('case') == CASE
            and type(result.get('seed')) is int and result.get('status') == 'failed'
            and FAILURE in result.get('reason', '')}


def advance(lane, config, record):
    digest = config.get('bundle_sha256')
    result = read_json(record)
    candidate = result.get('candidate', '')
    if (result.get('state') != 'verified' or result.get('version') != VERSION
            or result.get('baseline') != digest or not DIGEST.fullmatch(candidate)):
        return False
    expected = {'baseline': 'reproduced', 'candidate': 'passed', 'guest-guard': 'passed', 'owner-guard': 'passed'}
    outcomes = {name: trial.get('outcome') for name, trial in result.get('results', {}).items()}
    if outcomes != expected:
        return False
    archive = record.parent / 'candidate.zip'
    if not archive.is_file() or sha(archive.read_bytes()) != candidate:
        return False
    write_json(lane / 'config.json', dict(config, bundle_sha256=candidate, canary={
        'baseline': digest, 'candidate': candidate, 'record': record.parent.name,
    }))
    return True


def rollback_if_regressed(lane, config):
    canary = config.get('canary', {})
    active = config.get('bundle_sha256')
    baseline = canary.get('baseline', '')
    if canary.get('candidate') != active or not DIGEST.fullmatch(baseline):
        return False
    if len(regressions(lane, active)) < 2:
        return False
    receipt = canary.get('record', '')
    if not re.fullmatch(r'[a-z][a-z0-9-]{0,80}', receipt):
        return False
    record = lane / 'canaries' / receipt / 'result.json'
    result = read_json(record)
    if result.get('baseline') != baseline or result.get('candidate') != active:
        return False
    write_json(record, dict(result, state='rolled_back', reason='Crosshair stall returned on multiple live seeds'))
    write_json(lane / 'config.json', dict(config, bundle_sha256=baseline, canary={}))
    return True


def transfer(home, digest, path, download=False):
    remote = f"$p = Join-Path $env:USERPROFILE 'MushroomQA\\background-bedrock\\bundle-{digest}.zip'\n"
    if download:
        command = remote + '[Convert]::ToBase64String([IO.File]::ReadAllBytes($p))\n'
    else:
        payload = base64.b64encode(path.read_bytes()).decode()
        command = remote + (f"[IO.File]::WriteAllBytes($p + '.candidate', [Convert]::FromBase64String('{payload}'))\n"
                            "Move-Item -Force ($p + '.candidate') $p\n")
    result = subprocess.run([sys.executable, str(home / 'dads-beast/windows-qa-ssh.py')],
                            input="$ErrorActionPreference = 'Stop'\n" + command,
                            text=True, capture_output=True, timeout=40, check=True)
    if download:
        data = base64.b64decode(result.stdout.strip(), validate=True)
        if sha(data) != digest:
            raise ValueError('Baseline bundle digest mismatch')
        path.write_bytes(data)


def native_runner(lane):
    spec = importlib.util.spec_from_file_location('background_bedrock_runner', lane / 'runner.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.run_remote


def choose_plan(home, directory, prior):
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / 'plan.json'
    if path.is_file():
        return read_json(path)
    if (prior.get('version') == PREVIOUS_VERSION
            and prior.get('results', {}).get('candidate', {}).get('outcome') == 'reproduced'):
        plan = {'source': 'far-side geometry after a wide-angle failure', **FAR_SIDE}
        write_json(path, plan)
        return plan
    fallback = {'source': 'geometry', **DEFAULT_PLAN}
    write_json(path, fallback)
    seed = prior.get('seed')
    if type(seed) is not int:
        return fallback
    failed_wider_trial = prior.get('results', {}).get('candidate', {}).get('outcome') == 'reproduced'
    tried = ('A prior approach from 1.8 blocks ahead with lateral offsets [1.2,-1.2,1.65] '
             'still hit the bystander. ' if failed_wider_trial else
             'The original lateral sidesteps exhausted their retry budget. ')
    prompt = (
        'Choose a bounded reposition policy for the disposable Minecraft Bedrock QA tester. '
        f'The native guest-walk case on seed {seed} hit a seated bystander 0.32 blocks '
        'in front of the intended dog. '
        f'{tried}Test a wider angle while staying in reach. '
        'Return a JSON object only with ahead (0.65 to 1.05) and offsets (three signed numbers, absolute values '
        '1.45 to 2.1, first two opposite signs). The independent native evaluator will check the target '
        'and bystander health, lead ownership, and inventory. Do not change the checks.'
    )
    try:
        source, answer = advise(home / 'meta-supervisor', 'incident', prompt, timeout=45)
        plan = json.loads(answer)
        if not isinstance(plan, dict) or set(plan) != {'ahead', 'offsets'}:
            raise ValueError('Unexpected proposal shape')
        controller(plan)
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
        return fallback
    result = dict(plan, source=source)
    write_json(path, result)
    return result


def compare(home, lane, directory, digest, trigger, plan):
    directory.mkdir(parents=True, exist_ok=True)
    record = directory / 'result.json'
    baseline, candidate = (directory / name for name in ('baseline.zip', 'candidate.zip'))
    seed = trigger['seed']
    retries = read_json(record).get('retries', 0)
    result = {'version': VERSION, 'case': CASE, 'seed': seed, 'trigger': trigger['run'],
              'baseline': digest, 'plan': plan, 'results': {}, 'state': 'preparing', 'retries': retries}

    def defer(reason):
        result.update(state='waiting_for_runner', reason=reason, retries=retries + 1,
                      retry_at=int(time.time()) + min(3600, 60 * 2 ** min(retries, 6)))

    write_json(record, result)
    try:
        transfer(home, digest, baseline, download=True)
        candidate.unlink(missing_ok=True)
        propose(baseline, candidate, plan)
        candidate_digest = sha(candidate.read_bytes())
        result['candidate'] = candidate_digest
        remote = native_runner(lane)
        transfer(home, candidate_digest, candidate)
        trials = (
            ('baseline', baseline, digest, CASE, seed, 'reproduced'),
            ('candidate', candidate, candidate_digest, CASE, seed, 'passed'),
            ('guest-guard', candidate, candidate_digest, CASE, (seed + 997) % 1_000_000_000, 'passed'),
            ('owner-guard', candidate, candidate_digest, 'owner-walk', seed, 'passed'),
        )
        for name, archive, trial_digest, case, trial_seed, expected in trials:
            if (home / APPLICATION_PAUSE).exists() or (lane / 'paused').exists():
                result['state'] = 'paused'
                break
            log = directory / (name + '.log')
            code = remote(lane, trial_digest, case, trial_seed, log)
            actual = proof(archive, log.read_text(errors='replace'), code, case, trial_seed)
            result['results'][name] = {'case': case, 'seed': trial_seed, 'outcome': actual, 'expected': expected}
            if actual == 'unverified':
                defer(f'The {name} run did not produce a complete native receipt')
                break
            result['state'] = 'testing' if actual == expected else 'withheld'
            write_json(record, result)
            if actual != expected:
                break
        else:
            result['state'] = 'verified'
    except (OSError, subprocess.SubprocessError) as error:
        defer(type(error).__name__)
    except (ValueError, KeyError, BadZipFile) as error:
        result.update(state='withheld', reason=type(error).__name__)
    write_json(record, result)


def tick(home):
    lane = home / 'background-bedrock'
    if not (lane / 'runner.py').is_file() or (lane / 'paused').exists() or (home / APPLICATION_PAUSE).exists():
        return
    config_file = lane / 'config.json'
    config = read_json(config_file)
    digest = config.get('bundle_sha256', '')
    if not DIGEST.fullmatch(digest):
        return
    promoted = config.get('canary', {}).get('candidate') == digest
    directory = lane / 'canaries' / f'{VERSION}-{digest[:12]}'
    record = directory / 'result.json'
    snapshot = read_json(record)
    prior = snapshot.get('state')
    trigger = recent_failure(lane, digest)
    previous = read_json(lane / 'canaries' / f'{PREVIOUS_VERSION}-{digest[:12]}' / 'result.json')
    if previous.get('baseline') == digest and previous.get('results', {}).get('baseline', {}).get('outcome') == 'reproduced':
        trigger = {'seed': previous['seed'], 'run': previous['trigger']}
    trial_waiting = (not promoted and prior not in ('withheld', 'rolled_back')
                     and time.time() >= snapshot.get('retry_at', 0)
                     and (prior == 'verified' or bool(trigger)))
    if not trial_waiting and (not promoted or len(regressions(lane, digest)) < 2):
        return
    plan = choose_plan(home, directory, previous or trigger) if trial_waiting and prior != 'verified' else None
    with (lane / 'runner.lock').open('a') as lease:
        until = time.monotonic() + 100
        while not (home / APPLICATION_PAUSE).exists() and not (lane / 'paused').exists():
            try:
                fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= until:
                    return
                time.sleep(1)
        else:
            return
        if read_json(config_file) != config or rollback_if_regressed(lane, config) or promoted:
            return
        snapshot = read_json(record)
        prior = snapshot.get('state')
        if prior in ('withheld', 'rolled_back') or time.time() < snapshot.get('retry_at', 0):
            return
        if prior != 'verified' and trigger and plan:
            compare(home, lane, directory, digest, trigger, plan)
        if not (home / APPLICATION_PAUSE).exists() and not (lane / 'paused').exists():
            advance(lane, config, record)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    tick(parser.parse_args().qa_home)
