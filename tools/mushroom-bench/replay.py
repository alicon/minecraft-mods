"""Freeze a failure lineage and replay it through normal Java admission."""

from argparse import Namespace
import errno
import hashlib
from pathlib import Path, PureWindowsPath
import tempfile
from uuid import UUID

from fixtures import copy_fixture, read_json, protect_fixture, write_json
from results import normalize_category, read_log


STAGES = {'adoption', 'stone', 'iron', 'nether', 'nether-powder', 'stronghold', 'expedition'}
SEGMENT = 'category-replay'


def matches_archive(raw_source, manifest, world, report):
    local = Path(raw_source)
    if (manifest.parent / local).resolve() == world.resolve():
        return True
    windows = PureWindowsPath(raw_source)
    original = windows if windows.is_absolute() else local
    suffix = world.relative_to(report.parent).parts
    return original.is_absolute() and original.parts[-len(suffix):] == suffix and '..' not in original.parts


def checkpoint_for(report):
    failed = report / 'saved-world'
    paths = [(report / 'saved-world.restore.json', failed, 'failure-save'),
             (failed / 'restore.json', failed, 'failure-save')]
    paths.extend((path, path.parent / 'world', 'preceding-checkpoint')
                 for path in sorted(report.glob('campaign-checkpoint-*/restore.json'), reverse=True))
    for manifest, world, start in paths:
        if (not manifest.is_file() or manifest.is_symlink() or world.is_symlink()
                or not (world / 'level.dat').is_file() or (world / 'session.lock').exists()
                or not any((world / 'region').glob('*.mca'))):
            continue
        if not manifest.resolve().is_relative_to(report.resolve()) or not world.resolve().is_relative_to(report.resolve()):
            continue
        try:
            data = read_json(manifest)
            matches = matches_archive(data['source'], manifest, world, report)
            stage = data['campaign']['stage']
            int(data['seed'])
            UUID(data['owner'])
            UUID(data['dog'])
            if not isinstance(data['inventory']['slots'], list):
                continue
        except (KeyError, OSError, TypeError, AttributeError, ValueError):
            continue
        if (matches and isinstance(stage, str) and stage in STAGES and not data.get('continuation')
                and data['campaign'].get('dog') == data['dog']):
            return manifest, world, start, data
    return None


def freeze_replay(root, category, sources):
    target = root / hashlib.sha256(category.encode()).hexdigest()
    if target.exists():
        return target
    for run_id, report_name in sources:
        if not report_name:
            continue
        report = Path(report_name)
        checkpoint = checkpoint_for(report)
        if checkpoint is None:
            continue
        manifest, world, start, data = checkpoint
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='.freeze-', dir=root) as work:
            pending = Path(work) / 'fixture'
            copy_fixture(manifest, pending, data, data.get('origin', 'natural'), {
                'category': category, 'source_report': str(report), 'source_run': run_id,
                'start': start, 'stage': data['campaign']['stage'],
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
    manifest = read_json(fixture / 'restore.json')
    metadata = read_json(fixture / 'fixture.json')
    receipt = report / 'restored-checkpoint.json'
    try:
        restored = read_json(receipt).get('campaign')
    except (OSError, ValueError, AttributeError):
        restored = None
    actual_revision = read_log(report, 'source-build.txt').strip().split(',', 1)[0]
    verified = (row.get('fixture_sha256') == metadata['sha256_of_tar']
                and row.get('seed') == int(manifest['seed'])
                and restored == manifest['campaign'] and actual_revision == f'Revision {result["revision"]}'
                and f'Expedition Survival ready: seed={int(manifest["seed"])} world=' in read_log(report, 'game.log'))
    observed = row.get('category')
    matches = bool(observed and normalize_category(observed) == normalize_category(category))
    if not verified or row.get('timed_out'):
        reproduced = None
    elif row['outcome'] in ('fail-harness', 'timeout') and not matches:
        reproduced = None
    else:
        reproduced = matches
    return {'category': category, 'reproduced': reproduced, 'native_restore_verified': verified,
            'observed_category': observed, 'outcome': row['outcome'], 'revision': result['revision'],
            'fixture': str(fixture), 'report': str(report), 'run_id': result['run_id']}


def run_replay(fixture, category, qa_home, revision, host, max_ticks, slot_wait):
    from bench import run

    if max_ticks <= 0:
        raise ValueError('--max-ticks must be positive')
    data = read_json(fixture / 'fixture.json')
    if data['category'] != category or data['stage'] not in STAGES:
        raise ValueError(f'The frozen replay fixture does not identify {category}')
    seed = data['seed']
    definition = {SEGMENT: {'id': SEGMENT, 'stage': data['stage'], 'max_ticks': max_ticks,
                            'start': {'origin': data['origin']},
                            'pass': {'status': 'finished', 'log_markers': [], 'native_markers': []}}}
    args = Namespace(revision=revision, host=host, segments=[SEGMENT], k=1, tick_rate=20,
                     baseline=False, slot_wait=slot_wait, resume=[], reattach=[], reattach_mac=[])
    result = run(args, qa_home, definition, replay_case=(f'seed-{seed}', seed, fixture))
    summary = reproduction(fixture, category, result)
    path = qa_home / 'knowledge/replays/results' / result['revision'] / f'{result["run_id"]}-reproduction.json'
    write_json(path, summary)
    return {**summary, 'receipt': str(path)}
