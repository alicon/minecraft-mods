"""Exercise the native frame mailbox across the Mac and Linux Java launcher modes."""

import json
from argparse import ArgumentParser
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from subprocess import SubprocessError
from tempfile import TemporaryDirectory
from threading import Event

from bench import DEFAULT_QA_HOME, DEFINITIONS, git, installed_walk_profile, native_bridge, production_pin
from bench_mix import request_work
from contact_sheet import frame_data
from fixtures import read_json, write_json
from gate_runtime import prepare_linux_revisions
from linux_worker import launch_linux_trial
from worker import admit_workers, clean_source_build, launch_trial, queue_gate_trials, snapshot, unpack


MODES = ('prepared', 'standing', 'rung', 'gate', 'dojo')
# Public natural starts kept for replay only. Leave the measured rosters alone.
SURVIVAL = {'treeless-coast': ('S1-stone', 3014697072908130049)}
PNG = b'\x89PNG\r\n\x1a\n'
PNG_END = b'IEND\xaeB\x60\x82'


def prepared_case(home, host, rung):
    root = home / 'bench' / 'ladders' / host / 'v3' / 'practice' / rung
    if root.resolve().is_relative_to((home / 'bench' / 'held-out').resolve()):
        raise ValueError('The native frame regression only uses public fixtures')
    for path in sorted(root.glob('seed-*/fixture.json')):
        if path.resolve().is_relative_to(root.resolve()) and not path.parent.is_symlink():
            fixture = read_json(path)
            manifest = read_json(path.with_name('restore.json'))
            if fixture.get('origin') == 'assisted' and manifest.get('benchmark_start') == rung:
                return manifest['campaign']['stage'], (path.parent.name, fixture['seed'], path.parent)
    raise ValueError(f'The native frame regression needs a public {host} fixture for {rung}')


# Opt in separately from launcher smoke. These run real assisted gameplay until termination.
RECORDINGS = {
    'marked-stair-return': ('creative-cave-expedition', -7318174735143476230, 2),
    'feeding-recording': ('companion-feed', 4641236226323606131, None),
    'sleep-recording': ('creative-field-sleep', -7512993306311704879, None),
    'garden-recording': ('creative-field-sleep', -7512993306311704879, None),
    'camp-recording': ('creative-camp-return', 3220038464522891344, None),
    'portal-recording': ('creative-portal-round-trip', 5234523512475297202, None),
    'fire-recording': ('creative-forest-fire-creep', -8452510662035336543, 0),
    'mine-recording': ('strip-mining-deep-ores', 2049094004319605882, 1),
    'cave-recording': ('creative-ravine-expedition', -6668152143709553859, 7),
}


DEDICATED = {
    'equipment': 'companion equipment',
    'shelter': 'sheltered adoption',
    'defense': 'companion defense',
    'quarry-tools': 'native quarry tools',
    'evade': 'native live creeper evade',
    'scouted-trail': 'native scouted trail',
    'eye-route': 'native eye route',
    'ender-supplies': 'native pearl and Eye',
    'end-kit': 'earned End kit',
    'quarry-iron': 'native quarry iron',
}
DEDICATED_MODES = {name + '-recording': name for name in DEDICATED}


def scenario(home, host, mode, revision=None):
    if mode in DEDICATED_MODES:
        name = DEDICATED_MODES[mode]
        marker = 'Expedition ' + DEDICATED[name] + ' passed'
        env = dict(MUSHROOM_EXPEDITION_POLICY='rules', MUSHROOM_EXPEDITION_WATCHER='0',
                   MUSHROOM_EXPEDITION_LIVE_VIEW='1', MUSHROOM_DEEP_DIVE='1',
                   MUSHROOM_DEEP_DIVE_PERIOD='0.5' if name in ('equipment', 'defense', 'quarry-tools', 'evade', 'shelter') else '2')
        if name == 'scouted-trail':
            # Both the native builder and the controller need the same trail.
            env['MUSHROOM_EXPEDITION_TRAIL'] = json.dumps({
                'stage': name, 'seed': '14721', 'care': 'meal', 'offset': [0, 0],
                'route': [{'kind': kind, 'length': 6, 'side': 1} for kind in ('bridge', 'steps', 'turn')],
            })
        if name == 'evade':
            env['MUSHROOM_EXPEDITION_DEFENSE_CREEPER_EVADE'] = '1'
        return {
            'id': 'recording-' + name, 'stage': 'defense' if name == 'evade' else name,
            'start': {'origin': 'assisted'}, 'max_ticks': 6000, 'work_type': 'exploration', 'environment': env,
            'pass': {'native_markers': [marker], 'log_markers': ['Benchmark native | ' + marker], 'status': 'finished'},
        }, ('seed-14721', 14721, None), True

    if mode in SURVIVAL:
        name, seed = SURVIVAL[mode]
        segment = next(row for row in read_json(DEFINITIONS) if row['id'] == name)
        segment.pop('held_out', None)
        segment['start']['seeds'] = [seed]
        segment['work_type'] = 'exploration'
        segment.setdefault('environment', {}).update(
            MUSHROOM_DEEP_DIVE='1', MUSHROOM_DEEP_DIVE_PERIOD='12',
            MUSHROOM_EXPEDITION_POLICY='rules', MUSHROOM_EXPEDITION_WATCHER='0')
        return segment, (f'seed-{seed}', seed, None), True

    if mode in RECORDINGS:
        from creative_rotation import CreativeRotation
        name, seed, cycle = RECORDINGS[mode]
        rotation = CreativeRotation(home, dict(revision=revision, seed=seed))
        segment = rotation.definition(rotation.stage(name), name, kit_cycle=cycle)
        segment['work_type'] = 'exploration'
        segment['environment'].update(MUSHROOM_DEEP_DIVE='1', MUSHROOM_DEEP_DIVE_PERIOD='2',
                                      MUSHROOM_EXPEDITION_POLICY='rules', MUSHROOM_EXPEDITION_WATCHER='0')
        if mode == 'marked-stair-return':
            marker = 'Expedition marked stair recovery passed:'
            segment['id'] = mode
            segment['environment']['MUSHROOM_CAVE_RETURN_CHECK'] = '1'
            segment['pass'] = dict(status='finished', native_markers=[marker],
                                   log_markers=['Benchmark native | ' + marker])
        if mode == 'garden-recording':
            marker = 'Expedition native garden passed:'
            segment['environment']['MUSHROOM_EXPEDITION_FIELD_GARDEN'] = '1'
            segment['pass']['native_markers'].append(marker)
            segment['pass']['log_markers'].append('Benchmark native | ' + marker)
        if mode in ('feeding-recording', 'sleep-recording', 'garden-recording'):
            segment['environment']['MUSHROOM_DEEP_DIVE_PERIOD'] = '0.5'
        return segment, (f'seed-{seed}', seed, None), True

    visible = mode != 'gate'
    environment = {'MUSHROOM_EXPEDITION_LIVE_VIEW': '1' if visible else '0',
                   'MUSHROOM_EXPEDITION_LIVE_VIEW_SMOKE': '1',
                   'MUSHROOM_EXPEDITION_WATCHER': '1' if visible else '0'}
    label = f'frame-smoke-{mode}'
    role = 'exam' if mode == 'gate' else 'exploration'
    if mode == 'dojo':
        stage, case = 'dojo', ('seed-14721', 14721, None)
        label = 'dojo-walk-level-1-tries-1'
        environment.update(MUSHROOM_DOJO_DRILL='walk', MUSHROOM_DOJO_LEVEL='1', MUSHROOM_DOJO_TRIES='1')
        role = 'dojo'
    elif mode == 'prepared':
        stage, case = 'portal', ('seed-14721', 14721, None)
        environment['MUSHROOM_EXPEDITION_PORTAL_LADDER'] = 'prebuilt'
    else:
        rung = {'standing': 'craft-wooden-pickaxe', 'rung': 'craft-stone-pickaxe',
                'gate': 'craft-stone-pickaxe'}[mode]
        stage, case = prepared_case(home, host, rung)
    return {
        'id': label,
        'stage': stage,
        'start': {'kind': 'archive' if case[2] else 'staged', 'origin': 'assisted'},
        'max_ticks': 3000,
        'pass': {'status': 'finished', 'native_markers': [], 'log_markers': []},
        'environment': environment,
        'work_type': role,
    }, case, visible


def check_marked_return(report, outcome):
    score = read_json(report / 'cave-expedition-native.json')
    required = ('passed', 'threat_released', 'retreated', 'original_mushroom_safe', 'returned_to_surface')
    if (outcome != 'pass' or score.get('profile') != 'marked-stair-return' or score.get('deaths') != 0
            or not all(score.get(key) is True for key in required)):
        raise ValueError('The marked return did not demonstrate interruption and safe recovery')


def check_recording(report):
    frames = sorted((report / 'progress-screenshots').glob('95-deep-*.png'))
    if len(frames) < 2:
        raise ValueError('The fixture did not answer successive frame requests')
    for path in frames:
        if path.is_symlink():
            raise ValueError('Unexpected frame link')
        try:
            frame_data(path)
        except ValueError as error:
            raise ValueError(f'Invalid gameplay recording frame {path.name}: {error}') from error


def check_frame(report, mode, revision, walking_digest):
    if not clean_source_build(report, revision, walking_digest):
        raise ValueError('The frame report lacks the exact native source witness')
    if not (report / 'live-view-enabled').is_file():
        raise ValueError('The launcher did not write the native live view marker')
    if mode in RECORDINGS or mode in DEDICATED_MODES or mode in SURVIVAL:
        check_recording(report)
        return
    frame = (report / 'progress-screenshots' / '00-launcher-frame-smoke.png').read_bytes()
    if not frame.startswith(PNG) or not frame.endswith(PNG_END):
        raise ValueError('The native frame request did not produce a complete PNG')
    if (report / 'campaign-progress-view').exists():
        raise ValueError('The native client left its frame request pending')
    if mode == 'gate' and ((report / 'bridge.json').exists() or not (report / 'watcher-disabled').is_file()):
        raise ValueError('The scored launcher must keep the watcher disabled')


def camp_interrupted(report):
    """5bxrla lost the bed when a mineshaft scent interrupted chest restocking."""
    import json
    notice = report / 'scent-follow-notice'
    if not notice.is_file():
        return False
    parts = notice.read_text().splitlines()
    if len(parts) != 2 or parts[1] != 'structure.mushroom_yorkie.mineshaft':
        return False
    when = int(parts[0]) / 1000
    before = None
    with (report / 'actions.jsonl').open() as trace:
        for line in trace:
            event = json.loads(line)
            if event.get('action') != 'get_container':
                continue
            view = event.get('observation') or {}
            window = view.get('containerId')
            if not view.get('open') or view.get('title') != 'Chest' or window is None:
                before = None
            elif datetime.fromisoformat(event['at'].replace('Z', '+00:00')).timestamp() <= when:
                before = window
            else:
                return before == window
    return False


def native_report(root, report):
    if report == root:
        candidates = list(root.glob('expedition-survival.*')) + list(root.glob('reports/expedition-survival.*'))
        if len(candidates) == 1:
            report = candidates[0]
    if not report.resolve().is_relative_to(root.resolve()):
        raise ValueError('The frame report is outside its launched trial')
    return report


def run_lane(home, output, host, revision, modes):
    pool = home / 'dads-beast'
    profile = installed_walk_profile(home, host)
    walking_digest = profile.get('baritone_sha256')
    if host == 'mac':
        bridge = native_bridge(home, profile.get('bridge_sha256'))
        if bridge is None:
            raise ValueError('The mac production bridge is unavailable')
    archive, digest = snapshot(revision, home / 'bench' / 'snapshots')
    settings = read_json(pool / 'pool-config.json').get('linux_benchmark')
    if host == 'linux':
        prepare_linux_revisions(home, production_pin(home, host), [revision])
    results = {}
    for mode in modes:
        root = output / f'{host}-{mode}'
        receipt = {'frame': 'fail'}
        try:
            segment, case, visible = scenario(home, host, mode, revision)
            stop = Event()
            role = segment['work_type']
            demand = (queue_gate_trials(pool, host, 1200, stop) if role == 'exam'
                      else request_work(pool, host, role))
            with demand:
                (slot, lease), = admit_workers(pool, 1, 1200, host, work_type=role, defer_to_gate=mode in DEDICATED_MODES)
            with lease:
                if host == 'linux':
                    result = launch_linux_trial(pool, digest, None, revision, root,
                                                segment, case, slot, 20, stop, settings=settings, watch=visible)
                else:
                    if walking_digest:
                        segment['baritone_sha256'] = walking_digest
                        segment['environment'].update(
                            MUSHROOM_EXPEDITION_BARITONE_JAR=str(home / 'mac-runtime' / f'baritone-{walking_digest}.jar'),
                            MUSHROOM_EXPEDITION_WALK_DRIVER='baritone')
                    with TemporaryDirectory(prefix='mushroom-frame-smoke-', dir='/private/tmp') as directory:
                        source = Path(directory)
                        unpack(archive, digest, source, revision)
                        result = launch_trial(home / 'mac-runtime', bridge, revision, source, root, segment,
                                              case, slot, lease, 20, stop)
            report = native_report(root, Path(result['report']))
            receipt.update(report=str(report), trial_outcome=result['outcome'])
            check_frame(report, mode, revision, walking_digest)
            if mode == 'marked-stair-return':
                check_marked_return(report, result['outcome'])
            if mode == 'camp-recording':
                receipt['mineshaft_during_chest'] = camp_interrupted(report)
            receipt['frame'] = 'pass'
        except (OSError, RuntimeError, SubprocessError, ValueError) as error:
            receipt['error'] = str(error)
        results[mode] = receipt
        write_json(output / f'{host}.json', results)
        print(host, mode, f"frame={receipt['frame']}", f"trial={receipt.get('trial_outcome', 'unavailable')}", flush=True)
    return results


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--hosts', nargs='+', choices=('mac', 'linux'), default=['mac', 'linux'])
    parser.add_argument('--modes', nargs='+', choices=(*MODES, *RECORDINGS, *DEDICATED_MODES, *SURVIVAL), default=list(MODES))
    args = parser.parse_args()
    revision = git('rev-parse', '--verify', args.revision + '^{commit}')
    clock = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    output = args.qa_home / 'feature-evidence' / 'launcher-frame-regression' / clock
    output.mkdir(parents=True)
    print(output, flush=True)
    with ThreadPoolExecutor() as workers:
        receipts = list(workers.map(
            lambda host: run_lane(args.qa_home, output, host, revision, dict.fromkeys(args.modes)),
            dict.fromkeys(args.hosts)))
    return int(any(not probe_passed(mode, result) for lane in receipts for mode, result in lane.items()))


def probe_passed(mode, result):
    if result['frame'] != 'pass':
        return False
    if mode in SURVIVAL:
        return result['trial_outcome'] == 'pass'
    if mode == 'camp-recording':
        return result['trial_outcome'] == 'pass' and result['mineshaft_during_chest'] is True
    return True


if __name__ == '__main__':
    raise SystemExit(main())
