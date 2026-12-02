"""Coordinate a pinned native Switch comparison through the normal rig owner."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile

WESTBOUND_RECIPE = 'switch-dry-causeway-west-east-west-v1'
RECIPE = 'switch-dry-causeway-round-trip-v2'
RECIPES = frozenset((WESTBOUND_RECIPE, RECIPE))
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
    if (scenario.get('kind') != 'causeway' or scenario.get('route') != 'disposable Bedrock Dedicated Server over LAN'
            or scenario.get('world') != 'Mushroom Switch Expedition QA (companion)' or not DIGEST.fullmatch(addon)):
        raise ValueError('The configured comparison slot is not a disposable causeway.')
    return scenario


def pin(config, source):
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
    return {'client': config['client_version'], 'verifier_sha256': verifier_sha(source),
            'ocr_sha256': digest(Path(config['ocr']).read_bytes()),
            'fixture_sha256': digest(json.dumps(contract(baseline), sort_keys=True).encode()),
            'baseline_pack': baseline['lan']['addon_sha256'], 'candidate_pack': candidate['lan']['addon_sha256']}


def pending(runtime):
    root = runtime / 'native-comparisons'
    for request_path in sorted(root.glob('*/*/request.json')):
        request = read(request_path)
        run = request.get('run', '')
        stage = request_path.parent.name
        comparison = request_path.parent.parent.name
        if (ID.fullmatch(comparison) and request.get('id') == comparison and stage in STAGES
                and request.get('recipe') in RECIPES and request.get('stage') == stage
                and re.fullmatch(f'supervised-{SCENARIOS[stage]}-[0-9]{{8}}T[0-9]{{12}}Z', run)
                and not (request_path.parent / 'result.json').is_file()):
            return request_path.parent, request
    return None


def execute(config, runtime, source, request_dir, request, run_case):
    """Called only while the existing Switch supervisor owns the rig."""
    stage = request['stage']
    directory = Path(config['evidence']) / request['run']
    try:
        if request['pin'] != pin(config, source):
            raise ValueError('The installed native verifier or fixture slots changed after dispatch.')
        result = read(directory / 'lane-result.json')
        if not result:
            if directory.exists():
                raise ValueError('The rig was interrupted before it recorded a native result.')
            directory.mkdir(parents=True)
            result = run_case(config, fixture(config, SCENARIOS[stage]), runtime, directory)
    except (KeyError, OSError, ValueError) as error:
        result = {'status': 'blocked', 'reason': str(error), 'run': request['run']}
    write(request_dir / 'result.json', {'request': request, 'native': result})
    return result


def classify(stage, request, result):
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


def tick(home):
    runtime = home / 'switch-supervisor'
    if (home / 'meta-supervisor/application-paused').exists() or (runtime / 'paused').exists():
        return
    root = runtime / 'native-comparisons'
    for plan_path in sorted(root.glob('*/comparison.json')):
        plan = read(plan_path)
        ident = plan_path.parent.name
        if (not ID.fullmatch(ident) or plan.get('id') != ident or plan.get('recipe') not in RECIPES
                or plan.get('state') not in {'queued', 'running'}):
            continue
        stages = plan.setdefault('trials', {})
        for stage in STAGES:
            request_dir = plan_path.parent / stage
            request_path = request_dir / 'request.json'
            request = read(request_path)
            packet = read(request_dir / 'result.json')
            if not request:
                stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
                request = {'id': ident, 'recipe': plan['recipe'], 'stage': stage, 'pin': plan['pin'],
                           'run': f'supervised-{SCENARIOS[stage]}-{stamp}'}
                write(request_path, request)
                plan['state'] = 'running'
                break
            if not packet:
                break
            evidence = packet.get('native', {})
            verdict = classify(stage, request, evidence) if packet.get('request') == request else 'unverified'
            stages[stage] = {'verdict': verdict, 'run': request['run'], 'reason': evidence.get('reason', '')}
            if verdict != ('reproduced' if stage == 'baseline' else 'passed'):
                plan['state'] = 'withheld'
                break
        else:
            plan['state'] = 'verified'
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
