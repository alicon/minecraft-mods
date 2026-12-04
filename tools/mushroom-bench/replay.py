"""Freeze a failure lineage and replay it through normal Java admission."""

from argparse import Namespace
import errno
import gzip
import hashlib
from pathlib import Path, PureWindowsPath
import re
import tempfile
from uuid import UUID

from fixtures import copy_fixture, now, read_json, protect_fixture, sha256, write_json
from results import NATIVE_ERROR, normalize_category, read_log


STAGES = {'adoption', 'stone', 'iron', 'nether', 'nether-powder', 'stronghold', 'expedition'}
SEGMENT = 'category-replay'
SEED_MODES = {'fresh-seed': 'fresh', 'staged-seed': 'staged'}
NATIVE_READY = re.compile(r'Expedition Survival ready: seed=(-?\d+) world=.* owner=([\da-f-]{36})\s*$', re.MULTILINE)
SIDE_TRIP_ORIGIN = re.compile(r'Expedition side trip origin: ((?:village|wilderness) [^\r\n]+)\r?$', re.MULTILINE)
BARITONE_SOURCE = re.compile(r'Baritone \S+ SHA-256 ([a-f0-9]{64})')


def matches_archive(raw_source, manifest, world, report):
    local = Path(raw_source)
    if (manifest.parent / local).resolve() == world.resolve():
        return True
    windows = PureWindowsPath(raw_source)
    original = windows if windows.is_absolute() else local
    suffix = world.relative_to(report.parent).parts
    return original.is_absolute() and original.parts[-len(suffix):] == suffix and '..' not in original.parts


def read_checkpoint(manifest, world, report):
    if (not manifest.is_file() or manifest.is_symlink() or world.is_symlink()
            or not (world / 'level.dat').is_file() or (world / 'session.lock').exists()
            or not any((world / 'region').glob('*.mca'))):
        return None
    if not manifest.resolve().is_relative_to(report.resolve()) or not world.resolve().is_relative_to(report.resolve()):
        return None
    try:
        data = read_json(manifest)
        matches = matches_archive(data['source'], manifest, world, report)
        stage = data['campaign']['stage']
        int(data['seed'])
        UUID(data['owner'])
        UUID(data['dog'])
        if not isinstance(data['inventory']['slots'], list):
            return None
    except (KeyError, OSError, TypeError, AttributeError, ValueError):
        return None
    if (matches and isinstance(stage, str) and stage in STAGES and not data.get('continuation')
            and data['campaign'].get('dog') == data['dog']):
        return data
    return None


def checkpoint_for(report):
    failed = report / 'saved-world'
    paths = [(report / 'saved-world.restore.json', failed, 'failure-save'),
             (failed / 'restore.json', failed, 'failure-save')]
    paths.extend((path, path.parent / 'world', 'preceding-checkpoint')
                 for path in sorted(report.glob('campaign-checkpoint-*/restore.json'), reverse=True))
    for manifest, world, start in paths:
        data = read_checkpoint(manifest, world, report)
        if data is not None:
            return manifest, world, start, data
    return None


def external_checkpoint(manifest, report):
    world = manifest.parent / 'world'
    data = read_checkpoint(manifest, world, manifest.parent.parent)
    if data is None:
        raise ValueError(f'No usable closed campaign checkpoint at {manifest}')
    try:
        native_campaign = read_json(report / 'restored-checkpoint.json').get('campaign')
    except (OSError, ValueError, AttributeError):
        return None
    ready = f'Expedition Survival ready: seed={int(data["seed"])} world='
    if (native_campaign == data['campaign']
            and f' owner={data["owner"]}' in next((line for line in read_log(report, 'game.log').splitlines()
                                                   if ready in line), '')):
        return manifest, world, 'native-reopen-checkpoint', data
    return None


def archived_spawn_radius(level):
    # Current Java saves encode this game rule as a named NBT TAG_Int.
    key = b'minecraft:respawn_radius'
    tag = b'\x03' + len(key).to_bytes(2, 'big') + key
    with gzip.open(level, 'rb') as stream:
        data = stream.read()
    if data.count(tag) != 1:
        return None
    start = data.index(tag) + len(tag)
    if len(data) < start + 4:
        return None
    return int.from_bytes(data[start:start + 4], 'big', signed=True)


def side_trip_origin(game):
    origins = set(SIDE_TRIP_ORIGIN.findall(game))
    if len(origins) > 1:
        raise ValueError('The native game log records multiple side-trip starts')
    return next(iter(origins), None)


def native_baritone_digest(report):
    lines = [line for line in read_log(report, 'source-build.txt').splitlines() if line.startswith('Baritone ')]
    if not lines:
        return None
    match = BARITONE_SOURCE.fullmatch(lines[0])
    if len(lines) != 1 or match is None:
        raise ValueError(f'Invalid Baritone source attestation in {report}')
    return match[1]


def seed_start(report):
    launch = dict(line.split('=', 1) for line in read_log(report, 'campaign-launch').splitlines() if '=' in line)
    stage, mode = launch.get('stage'), launch.get('mode')
    fresh = mode == 'fresh' and stage in STAGES
    staged = mode == 'staged' and stage == 'feeding'
    if not (fresh or staged):
        return None
    if fresh and f'Stage {stage}, policy rules.' not in read_log(report, 'playtest.log'):
        return None
    game = read_log(report, 'game.log')
    match = NATIVE_READY.search(game)
    source = read_log(report, 'source-build.txt').splitlines()
    revision = re.fullmatch(r'Revision ([a-f0-9]{40})', source[0]) if source else None
    level = report / 'saved-world/level.dat'
    if not match or not revision or not level.is_file() or level.is_symlink():
        return None
    radius = archived_spawn_radius(level)
    if radius is None or radius < 0:
        return None
    side_trip = side_trip_origin(game) if fresh else None
    return {'seed': int(match[1]), 'stage': stage, 'start': 'fresh-seed' if fresh else 'staged-seed',
            'origin': 'assisted' if staged or (side_trip and side_trip.startswith('village ')) else 'natural',
            'side_trip_origin': side_trip, 'spawn_radius': radius,
            'source_revision': revision[1], 'source_level_sha256': sha256(level),
            'source_game_log_sha256': sha256(report / 'game.log')}


def replay_metadata(fixture):
    data = read_json(fixture / 'fixture.json')
    if data['start'] == 'fresh-seed' and 'side_trip_origin' not in data:
        # Old fixtures already pin the source log. Recover its start without
        # rewriting the frozen directory or trusting a changed archive.
        game = (Path(data['source_report']) / 'game.log').read_bytes()
        if hashlib.sha256(game).hexdigest() != data['source_game_log_sha256']:
            raise ValueError('The source game log no longer matches the frozen replay')
        data['side_trip_origin'] = side_trip_origin(game.decode('utf-8', errors='replace'))
        if data['side_trip_origin'] and data['side_trip_origin'].startswith('village '):
            data['origin'] = 'assisted'
    return data


def freeze_replay(root, category, sources, *, checkpoint_path=None, use_seed=False):
    target = root / hashlib.sha256(category.encode()).hexdigest()
    if target.exists():
        return target
    for run_id, report_name in sources:
        if not report_name:
            continue
        report = Path(report_name)
        seed = seed_start(report) if use_seed else None
        checkpoint = None if use_seed else (
            external_checkpoint(checkpoint_path, report) if checkpoint_path else checkpoint_for(report))
        if seed is None and checkpoint is None:
            continue
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='.freeze-', dir=root) as work:
            pending = Path(work) / 'fixture'
            evidence = {'category': category, 'source_report': str(report), 'source_run': run_id}
            digest = native_baritone_digest(report)
            if digest is not None:
                evidence['baritone_sha256'] = digest
            if seed is not None:
                write_json(pending / 'fixture.json', {**evidence, **seed, 'created_at': now()})
            else:
                manifest, world, start, data = checkpoint
                copy_fixture(manifest, pending, data, data.get('origin', 'natural'), {
                    **evidence, 'start': start, 'stage': data['campaign']['stage'],
                }, world=world)
            try:
                pending.rename(target)
            except OSError as error:
                if error.errno not in (errno.EEXIST, errno.ENOTEMPTY) or not target.is_dir():
                    raise
            else:
                protect_fixture(target)
        return target
    return None


def reproduction(fixture, category, result):
    trials = result['segments'][SEGMENT]['runs']
    if len(trials) != 1:
        raise ValueError('The replay did not return its single scheduled trial')
    row = trials[0]
    report = Path(row['report'])
    metadata = replay_metadata(fixture)
    source = read_log(report, 'source-build.txt').strip().splitlines()
    actual_revision = source[0].split(',', 1)[0] if source else ''
    game = read_log(report, 'game.log')
    ready = NATIVE_READY.search(game)
    baritone_digest = result.get('baritone_sha256')
    recorded_digest = metadata.get('baritone_sha256')
    try:
        verified_artifact = (native_baritone_digest(report) == baritone_digest
                             and (recorded_digest is None or recorded_digest == baritone_digest))
    except ValueError:
        verified_artifact = False
    verified = (row.get('seed') == metadata['seed'] and actual_revision == f'Revision {result["revision"]}'
                and verified_artifact and ready is not None and int(ready[1]) == metadata['seed'])
    mode = SEED_MODES.get(metadata['start'])
    restored = None
    if mode:
        launch = read_log(report, 'campaign-launch').splitlines()
        verified = verified and f'mode={mode}' in launch and f'stage={metadata["stage"]}' in launch
        verified = verified and side_trip_origin(game) == metadata.get('side_trip_origin')
    else:
        manifest = read_json(fixture / 'restore.json')
        try:
            native_campaign = read_json(report / 'restored-checkpoint.json').get('campaign')
        except (OSError, ValueError, AttributeError):
            native_campaign = None
        restored = (verified and row.get('fixture_sha256') == metadata['sha256_of_tar']
                    and native_campaign == manifest['campaign'] and ready[2] == manifest['owner'])
        verified = restored
    observed = row.get('category')
    evidence = 'trial-classification'
    # A staged scenario can throw before it lets the controller take over.
    # Windows keeps that case out of the benchmark and reports missing readiness.
    if (verified and mode == 'staged' and row.get('host') == 'windows' and not row.get('ready_receipt')
            and row['outcome'] == 'fail-harness' and (row.get('returncode') or 0) > 0 and not row.get('timed_out')):
        terminal = next((line.strip() for line in reversed(game.splitlines()) if NATIVE_ERROR.search(line)), None)
        if terminal and normalize_category(terminal) == normalize_category(category):
            observed = normalize_category(terminal)
            evidence = 'native-terminal-log'
    matches = bool(observed and normalize_category(observed) == normalize_category(category))
    if not verified or row.get('timed_out'):
        reproduced = None
    elif row['outcome'] in ('fail-harness', 'timeout') and not matches:
        reproduced = None
    else:
        reproduced = matches
    return {'category': category, 'reproduced': reproduced, 'native_start_verified': verified,
            'native_restore_verified': restored, 'start': metadata['start'],
            'side_trip_origin': metadata.get('side_trip_origin'),
            'baritone_sha256': baritone_digest, 'recorded_baritone_sha256': recorded_digest,
            'observed_category': observed, 'category_evidence': evidence,
            'outcome': row['outcome'], 'revision': result['revision'],
            'fixture': str(fixture), 'report': str(report), 'run_id': result['run_id']}


def run_replay(fixture, category, qa_home, revision, host, max_ticks, slot_wait, *, baritone_jar=None):
    from bench import pathfinder_profile, run

    if max_ticks <= 0:
        raise ValueError('--max-ticks must be positive')
    data = replay_metadata(fixture)
    if data['category'] != category or data['stage'] not in STAGES | {'feeding'}:
        raise ValueError(f'The frozen replay fixture does not identify {category}')
    baritone_jar, digest = pathfinder_profile(baritone_jar, host)
    if data.get('baritone_sha256') and data['baritone_sha256'] != digest:
        raise ValueError(f'Use --baritone-jar with the recorded Baritone artifact {data["baritone_sha256"]}')
    seed = data['seed']
    from_seed = data['start'] in SEED_MODES
    definition = {SEGMENT: {'id': SEGMENT, 'stage': data['stage'], 'max_ticks': max_ticks,
                            'start': {'origin': data['origin']},
                            'pass': {'status': 'finished', 'log_markers': [], 'native_markers': []}}}
    if from_seed:
        environment = {'MUSHROOM_EXPEDITION_SPAWN_RADIUS': str(data['spawn_radius'])}
        if data.get('side_trip_origin'):
            environment.update(MUSHROOM_EXPEDITION_SIDE_TRIP='1', MUSHROOM_EXPEDITION_SIDE_TRIP_ORIGIN='village')
        definition[SEGMENT]['environment'] = environment
    args = Namespace(revision=revision, host=host, segments=[SEGMENT], k=1, tick_rate=20,
                     baseline=False, slot_wait=slot_wait, resume=[], reattach=[], reattach_mac=[],
                     baritone_jar=baritone_jar)
    result = run(args, qa_home, definition, replay_case=(f'seed-{seed}', seed, None if from_seed else fixture))
    if result.get('baritone_sha256') != digest:
        raise ValueError('The benchmark did not record the requested Baritone condition')
    summary = reproduction(fixture, category, result)
    path = qa_home / 'knowledge/replays/results' / result['revision'] / f'{result["run_id"]}-reproduction.json'
    write_json(path, summary)
    return {**summary, 'receipt': str(path)}
