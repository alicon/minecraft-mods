"""Coordinate a pinned native Switch comparison through the normal rig owner."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile

WESTBOUND_RECIPE = 'switch-dry-causeway-west-east-west-v1'
RECIPE = 'switch-dry-causeway-round-trip-v2'
RESCUE_RECIPE = 'switch-companion-rescue-settle-v1'
RESCUE_TIMEOUT = 'The player did not reach the lost supplies on the safe end of the ledge.'
SETTLE_TICKS = 30
RECIPES = frozenset((WESTBOUND_RECIPE, RECIPE, RESCUE_RECIPE))
STAGES = ('baseline', 'candidate', 'guard')
SCENARIOS = {'baseline': 'causeway', 'candidate': 'causeway-candidate', 'guard': 'causeway-candidate'}
ID = re.compile(r'[a-z0-9][a-z0-9-]{0,63}')
DIGEST = re.compile(r'[0-9a-f]{64}')


def read(path):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as pending:
        try:
            json.dump(value, pending, indent=2, sort_keys=True)
            pending.write('\n')
            pending.close()
            os.replace(pending.name, path)
        finally:
            Path(pending.name).unlink(missing_ok=True)


def digest(content):
    return hashlib.sha256(content).hexdigest()


def verifier_sha(source):
    files = [file for file in sorted(source.glob('*.py')) if not file.name.startswith('test_')]
    if not files or not (source / 'lane_lan.py').is_file():
        raise ValueError('The installed Switch verifier is unavailable.')
    return digest(b'\x00'.join(file.name.encode() + b'\x00' + file.read_bytes() for file in files))


def fixture(config, scenario_id):
    scenario = next((s for s in config.get('scenarios', []) if s['id'] == scenario_id), {})
    addon = scenario.get('lan', {}).get('addon_sha256', '')
    kind = 'companion' if scenario_id == 'companion-rescue' else 'causeway'
    if (scenario.get('kind') != kind or scenario.get('route') != 'disposable Bedrock Dedicated Server over LAN'
            or scenario.get('world') != 'Mushroom Switch Expedition QA (companion)' or not DIGEST.fullmatch(addon)):
        raise ValueError('The configured comparison slot is not the reviewed disposable world.')
    if kind == 'companion' and scenario.get('companion_case') != 'rescue':
        raise ValueError('The configured companion world is not the rescue fixture.')
    return scenario


def pin(config, source, recipe=RECIPE):
    common = {'client': config['client_version'], 'verifier_sha256': verifier_sha(source),
              'ocr_sha256': digest(Path(config['ocr']).read_bytes())}
    if recipe == RESCUE_RECIPE:
        staged = fixture(config, 'companion-rescue')
        return {**common, 'fixture_sha256': digest(json.dumps(staged, sort_keys=True).encode()),
                'addon_sha256': staged['lan']['addon_sha256']}
    baseline, candidate = (fixture(config, name) for name in ('causeway', 'causeway-candidate'))
    if baseline['lan']['addon_sha256'] == candidate['lan']['addon_sha256']:
        raise ValueError('The configured baseline and candidate must have distinct pack digests.')
    # Only the declared artifact and the display labels may differ. Both
    # versions use the same installed assertions and native test controls.
    def contract(scenario):
        return {**{k: v for k, v in scenario.items() if k not in ('id', 'scenario', 'lan')},
                'lan': {k: v for k, v in scenario['lan'].items() if k != 'addon_sha256'}}

    if contract(baseline) != contract(candidate):
        raise ValueError('The baseline and candidate did not use the same native test configuration.')
    return {**common,
            'fixture_sha256': digest(json.dumps(contract(baseline), sort_keys=True).encode()),
            'baseline_pack': baseline['lan']['addon_sha256'], 'candidate_pack': candidate['lan']['addon_sha256']}


def scenario_id(recipe, stage):
    return 'companion-rescue' if recipe == RESCUE_RECIPE else SCENARIOS[stage]


def rescue_seed(seed):
    return type(seed) is int and 0 <= seed < 1_000_000_000


def pending(runtime):
    root = runtime / 'native-comparisons'
    for request_path in sorted(root.glob('*/*/request.json')):
        request = read(request_path)
        run = request.get('run', '')
        stage = request_path.parent.name
        comparison = request_path.parent.parent.name
        recipe = request.get('recipe')
        if (ID.fullmatch(comparison) and request.get('id') == comparison and stage in STAGES
                and recipe in RECIPES and request.get('stage') == stage
                and not (request_path.parent / 'result.json').is_file()):
            prefix = f'supervised-{scenario_id(recipe, stage)}-[0-9]{{8}}T[0-9]{{12}}Z'
            if recipe == RESCUE_RECIPE:
                if not rescue_seed(request.get('seed')):
                    continue
                prefix += f'-s{request["seed"]}'
            if re.fullmatch(prefix, run):
                return request_path.parent, request
    return None


def execute(config, runtime, source, request_dir, request, run_case):
    """Called only while the existing Switch supervisor owns the rig."""
    stage = request['stage']
    recipe = request['recipe']
    directory = Path(config['evidence']) / request['run']
    try:
        if request['pin'] != pin(config, source, recipe):
            raise ValueError('The installed native verifier or fixture slots changed after dispatch.')
        result = read(directory / 'lane-result.json')
        if not result:
            if directory.exists():
                raise ValueError('The rig was interrupted before it recorded a native result.')
            directory.mkdir(parents=True)
            scenario = fixture(config, scenario_id(recipe, stage))
            if recipe == RESCUE_RECIPE:
                scenario = dict(scenario, rescue_settle_ticks=0 if stage == 'baseline' else SETTLE_TICKS)
            result = run_case(config, scenario, runtime, directory)
    except (KeyError, OSError, ValueError) as error:
        result = {'status': 'blocked', 'reason': str(error), 'run': request['run']}
    write(request_dir / 'result.json', {'request': request, 'native': result})
    return result


def classify(stage, request, result):
    if request['recipe'] == RESCUE_RECIPE:
        return classify_rescue(stage, request, result)
    expected_pack = request['pin']['baseline_pack' if stage == 'baseline' else 'candidate_pack']
    clean = (result.get('run') == request['run'] and result.get('disposable') is True
             and result.get('platform') == 'Nintendo Switch' and result.get('starting_bank') == 'west'
             and result.get('observed_client_version') == request['pin']['client']
             and result.get('addon_sha256') == expected_pack and result.get('server_stop_verified') is True
             and result.get('save_and_quit_verified') is True and result.get('original_dog'))
    if not clean:
        return 'unverified'
    outcomes = result.get('direction_outcomes', [])
    banks = [item.get('side') for item in outcomes
             if item.get('health') == 20 and item.get('original_dog') == result['original_dog']]
    if result.get('status') == 'passed' and banks == ['east', 'west']:
        return 'passed'
    if result.get('status') == 'failed':
        leg = re.search(r'did not reach the dry (east|west) bank in 20 seconds', result.get('reason', ''))
        if leg and (leg[1], banks) in (('east', []), ('west', ['east'])):
            if stage == 'baseline' and (request['recipe'] == RECIPE or leg[1] == 'west'):
                return 'reproduced'
            return 'native-failure'
    return 'unverified'


def rescue_receipt(pin_data, result):
    probe = result.get('fixture_probe_sha256')
    if (result.get('disposable') is not True or result.get('platform') != 'Nintendo Switch'
            or result.get('companion_case') != 'rescue' or result.get('addon_sha256') != pin_data['addon_sha256']
            or result.get('observed_client_version') != pin_data['client']
            or not isinstance(probe, str) or not DIGEST.fullmatch(probe)
            or result.get('save_and_quit_verified') is not True or result.get('server_stop_verified') is not True):
        return False
    before, after = result.get('before', {}), result.get('after', {})
    dog, owner = result.get('original_dog'), before.get('owner')
    return bool(dog and owner and before.get('dog') == after.get('dog') == dog
                and after.get('owner') == owner and before.get('food') == 2 and after.get('food') == 1
                and isinstance(before.get('dogHealth'), (float, int)) and before['dogHealth'] > 0
                and after.get('dogHealth') == before['dogHealth'] + 4
                and before.get('sitting') == after.get('sitting'))


def classify_rescue(stage, request, result):
    ticks = 0 if stage == 'baseline' else SETTLE_TICKS
    if (result.get('run') != request['run'] or result.get('variation_seed') != request['seed']
            or result.get('rescue_settle_ticks') != ticks or not rescue_receipt(request['pin'], result)):
        return 'unverified'
    if result.get('status') == 'blocked' and result.get('reason') == RESCUE_TIMEOUT:
        return 'reproduced' if stage == 'baseline' else 'controller-failure'
    if result.get('status') == 'failed':
        return 'product-failure'
    arrival = result.get('arrival', {})
    after = result['after']
    if (result.get('status') == 'passed' and arrival.get('supplies') is True
            and arrival.get('dog') == after['dog'] and arrival.get('owner') == after['owner']):
        try:
            separation = math.dist([arrival['position'][axis] for axis in ('x', 'y', 'z')],
                                   [arrival['dogPosition'][axis] for axis in ('x', 'y', 'z')])
            if (separation < 4.5 and arrival['dogHealth'] >= after['dogHealth']
                    and arrival['dogPosition']['y'] >= after['dogPosition']['y'] - 1):
                return 'passed'
        except (KeyError, TypeError):
            pass
    return 'unverified'


def rescue_use_unchanged(log, result):
    marker = 'MUSHROOM_SWITCH_COMPANION_STATE '
    fields = ('owner', 'dog', 'held', 'food', 'dogHealth', 'sitting', 'interactions')
    try:
        before = result['before']
        retry_tick = result['companion_use_retries'][-1]['reaimed_tick']
        if (before['dog'] != result['original_dog'] or before['interactions'] != 0
                or retry_tick <= before['tick']):
            return False
        observed_retry = False
        with log.open(errors='replace') as lines:
            for line in lines:
                _, found, payload = line.partition(marker)
                if not found:
                    continue
                state = json.loads(payload)
                if state['tick'] < before['tick']:
                    continue
                if (state['scenario'] != 'rescue' or state['seed'] != result['variation_seed']
                        or any(state[key] != before[key] for key in fields)):
                    return False
                observed_retry |= state['tick'] > retry_tick
        return observed_retry
    except (IndexError, KeyError, OSError, TypeError, ValueError):
        return False


def retry_rescue_setup(request_dir, request, result, evidence_root=None):
    interrupted = request_dir.with_name(request_dir.name + '-setup-retry')
    if (interrupted.exists() or result.get('run') != request['run']
            or result.get('variation_seed') != request['seed'] or result.get('status') != 'blocked'
            or result.get('disposable') is not True or result.get('after')
            or result.get('save_and_quit_verified') is not True or result.get('server_stop_verified') is not True):
        return False
    reason = result.get('reason')
    if reason == 'The server did not receive the controller Use on Mushroom.':
        run = request['run']
        if (evidence_root is None
                or not re.fullmatch(r'supervised-companion-rescue-[0-9]{8}T[0-9]{12}Z-s[0-9]{1,9}', run)
                or not rescue_use_unchanged(evidence_root / run / 'bds.log', result)):
            return False
    elif reason != 'The controller could not aim at the original Mushroom.':
        return False
    request_dir.rename(interrupted)
    return True


def release_path(runtime):
    return runtime / 'rescue-controller-release.json'


def select_rescue_policy(config, scenario, runtime, source):
    """Use the qualified timing only for future runs of the same disposable fixture."""
    if scenario['id'] != 'companion-rescue':
        return scenario
    active = read(release_path(runtime))
    if active.get('state') == 'promoted' and active.get('settle_ticks') == SETTLE_TICKS:
        try:
            probe = active['fixture_probe_sha256']
            if isinstance(probe, str) and DIGEST.fullmatch(probe) and active['pin'] == pin(config, source, RESCUE_RECIPE):
                return dict(scenario, rescue_settle_ticks=SETTLE_TICKS, rescue_release=active['comparison'],
                            rescue_probe_sha256=probe)
        except (KeyError, OSError, ValueError):
            pass
    return scenario


def late_pickup(report_path, result):
    marker = 'MUSHROOM_SWITCH_COMPANION_STATE '
    try:
        log = report_path.with_name('bds.log').read_text(errors='replace')
        after = result['after']
        for line in log.splitlines():
            _, found, payload = line.partition(marker)
            if not found:
                continue
            state = json.loads(payload)
            if (state.get('scenario') == 'rescue' and state.get('seed') == result['variation_seed']
                    and state.get('dog') == after['dog'] and state.get('owner') == after['owner']
                    and state.get('supplies') is True and state.get('tick', 0) > after['tick']):
                return state['tick']
    except (KeyError, OSError, ValueError):
        pass
    return None


def discover_rescue(runtime, root):
    """Use a real late pickup to propose a bounded wait with no extra controller actions."""
    config = read(runtime / 'config.json')
    try:
        pinned = pin(config, runtime / 'source', RESCUE_RECIPE)
        evidence = Path(config['evidence'])
    except (KeyError, OSError, ValueError):
        return
    active = read(release_path(runtime))
    if active.get('pin') == pinned:
        if active.get('state') == 'promoted':
            monitor_rescue(runtime, evidence, active)
        if active.get('state') in ('promoted', 'rolled_back'):
            return
    prior = [read(folder) for folder in root.glob('rescue-settle-*/comparison.json')]
    same_fixture = [item for item in prior if item.get('pin') == pinned]
    if len(same_fixture) >= 3 or any(item.get('state') in ('queued', 'running') for item in same_fixture):
        return
    receipts = sorted(evidence.glob('supervised-companion-rescue-*/lane-result.json'), reverse=True)[:30]
    source_run = active.get('source_run', '')
    old_pin = active.get('pin', {})
    if (active.get('state') == 'promoted'
            and all(old_pin.get(key) == pinned[key] for key in ('client', 'fixture_sha256', 'addon_sha256'))
            and re.fullmatch(r'supervised-companion-rescue-[0-9]{8}T[0-9]{12}Z(?:-s[0-9]{1,9})?', source_run)):
        # A verifier update invalidates the selected release, but the
        # original late-pickup evidence can seed a fresh native comparison.
        previous_receipt = evidence / source_run / 'lane-result.json'
        if previous_receipt not in receipts:
            receipts.append(previous_receipt)
    for report_path in receipts:
        result = read(report_path)
        seed = result.get('variation_seed')
        if (result.get('status') != 'blocked' or result.get('reason') != RESCUE_TIMEOUT or not rescue_seed(seed)
                or not rescue_receipt(pinned, result) or any(item.get('seed') == seed for item in same_fixture)):
            continue
        pickup = late_pickup(report_path, result)
        if pickup:
            ident = f'rescue-settle-{pinned["verifier_sha256"][:10]}-s{seed}'
            write(root / ident / 'comparison.json', {'id': ident, 'recipe': RESCUE_RECIPE,
                  'state': 'queued', 'change_kind': 'controller', 'seed': seed, 'pin': pinned,
                  'source_run': result['run'], 'observed_pickup_tick': pickup,
                  'fixture_probe_sha256': result['fixture_probe_sha256']})
            return


def monitor_rescue(runtime, evidence, active):
    outcomes = []
    for path in sorted(evidence.glob('supervised-companion-rescue-*/lane-result.json'), reverse=True)[:25]:
        result = read(path)
        if (result.get('rescue_release') != active['comparison']
                or result.get('fixture_probe_sha256') != active.get('fixture_probe_sha256')):
            continue
        request = {'run': path.parent.name, 'seed': result.get('variation_seed'), 'pin': active['pin']}
        verdict = classify_rescue('candidate', request, result)
        if verdict == 'passed':
            break
        if verdict == 'controller-failure' and rescue_seed(request['seed']):
            outcomes.append(request)
        if len({row['seed'] for row in outcomes}) >= 2:
            write(release_path(runtime), dict(active, state='rolled_back', settle_ticks=active['previous_ticks'],
                                               regressions=outcomes))
            return


def tick(home):
    runtime = home / 'switch-supervisor'
    if (home / 'meta-supervisor/application-paused').exists() or (runtime / 'paused').exists():
        return
    root = runtime / 'native-comparisons'
    discover_rescue(runtime, root)
    evidence_dir = read(runtime / 'config.json').get('evidence')
    evidence_root = Path(evidence_dir) if isinstance(evidence_dir, str) else None
    for plan_path in sorted(root.glob('*/comparison.json')):
        plan = read(plan_path)
        ident = plan_path.parent.name
        if (not ID.fullmatch(ident) or plan.get('id') != ident or plan.get('recipe') not in RECIPES
                or plan.get('state') not in {'queued', 'running'}):
            continue
        recipe = plan['recipe']
        if recipe == RESCUE_RECIPE and not rescue_seed(plan.get('seed')):
            continue
        stages = plan.setdefault('trials', {})
        for stage in STAGES:
            request_dir = plan_path.parent / stage
            request_path = request_dir / 'request.json'
            request = read(request_path)
            packet = read(request_dir / 'result.json')
            if not request:
                stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
                request = {'id': ident, 'recipe': recipe, 'stage': stage, 'pin': plan['pin'],
                           'run': f'supervised-{scenario_id(recipe, stage)}-{stamp}'}
                if recipe == RESCUE_RECIPE:
                    request['seed'] = (plan['seed'] + (stage == 'guard')) % 1_000_000_000
                    request['run'] += f'-s{request["seed"]}'
                write(request_path, request)
                plan['state'] = 'running'
                break
            if not packet:
                break
            evidence = packet.get('native', {})
            verdict = classify(stage, request, evidence) if packet.get('request') == request else 'unverified'
            reason = evidence.get('reason', '')
            probe = evidence.get('fixture_probe_sha256')
            if recipe == RESCUE_RECIPE and probe and probe != plan.get('fixture_probe_sha256'):
                verdict = 'fixture-changed'
                reason = 'The guest rescue fixture did not match the source run.'
            if (recipe == RESCUE_RECIPE and verdict == 'unverified' and packet.get('request') == request
                    and retry_rescue_setup(request_dir, request, evidence, evidence_root)):
                break
            stages[stage] = {'verdict': verdict, 'run': request['run'], 'reason': reason,
                             **({'seed': request['seed']} if recipe == RESCUE_RECIPE else {})}
            if verdict != ('reproduced' if stage == 'baseline' else 'passed'):
                plan['state'] = 'withheld'
                break
        else:
            plan['state'] = 'verified'
            if recipe == RESCUE_RECIPE:
                if (home / 'meta-supervisor/application-paused').exists() or (runtime / 'paused').exists():
                    return
                write(release_path(runtime), {'state': 'promoted', 'recipe': recipe, 'comparison': ident,
                      'pin': plan['pin'], 'settle_ticks': SETTLE_TICKS, 'previous_ticks': 0,
                      'source_run': plan['source_run'], 'trials': stages,
                      'fixture_probe_sha256': plan['fixture_probe_sha256']})
                plan['state'] = 'promoted'
        write(plan_path, plan)
        return


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, required=True)
    parser.add_argument('--enroll', metavar='COMPARISON_ID')
    args = parser.parse_args()
    if args.enroll:
        if not ID.fullmatch(args.enroll):
            parser.error('Use a lowercase comparison ID.')
        runtime = args.qa_home / 'switch-supervisor'
        path = runtime / 'native-comparisons' / args.enroll / 'comparison.json'
        if path.exists():
            parser.error('This comparison ID is already in use.')
        write(path, {'id': args.enroll, 'recipe': RECIPE, 'state': 'queued', 'change_kind': 'product',
                     'pin': pin(read(runtime / 'config.json'), runtime / 'source')})
    else:
        tick(args.qa_home)


if __name__ == '__main__':
    main()
