#!/usr/bin/env python3
"""Qualify and promote Bedrock QA lanes from green origin/main commits."""

import argparse
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from zipfile import ZIP_DEFLATED, ZipFile

import main_qualification as main
import release

ISSUE = '#1203'
TARGET = 'background-bedrock'
SMOKE_CASE = 'owner-walk'
SMOKE_SECONDS = 45
SMOKE_SEED = 119
RUNNER_FILES = ('gameplay.py', 'rejoin.py', 'runner.py')
GAMEPLAY_TOOLS = ('tools/mushroom-bench', 'tools/mushroom-pool')
REJOIN_FILES = (
    'scripts/bedrock_smoke.py',
    'scripts/smoke-bedrock-headless.py',
    'scripts/fixtures/pickles-bedrock-walk.js',
    'scripts/fixtures/mushroom-bedrock-owner-portal-rejoin.js',
    'tools/playtest-harness/src',
    'tools/playtest-harness/bedrock',
)

BACKGROUND_BEDROCK_PATHS = (
    'mods/mushroom-the-yorkie/bedrock/',
    'mods/cops-and-robbers/bedrock/',
    'mods/narwhal-together/bedrock/',
    'scripts/bedrock_smoke.py',
    'scripts/build-bedrock-addon.py',
    'scripts/smoke-mushroom-bedrock.py',
    'scripts/smoke-bedrock-headless.py',
    'scripts/fixtures/mushroom-bedrock-',
    'scripts/fixtures/mushroom-food-cases.json',
    'scripts/fixtures/mushroom-treat-cases.json',
    'scripts/fixtures/pickles-bedrock-walk.js',
    'tools/bedrock/',
    'tools/mushroom-qa/background-bedrock/',
    'tools/playtest-harness/bedrock/',
)
REJOIN_PATHS = (
    'scripts/bedrock_smoke.py',
    'scripts/smoke-bedrock-headless.py',
    'scripts/fixtures/pickles-bedrock-walk.js',
    'scripts/fixtures/mushroom-bedrock-owner-portal-rejoin.js',
    'tools/playtest-harness/bedrock/',
)


def production_path(home, target=TARGET):
    return home / 'releases' / f'production-{target}.json'


def current_pin(home):
    production = release.load(production_path(home), {})
    revision = production.get('revision', '')
    if main.REVISION.fullmatch(revision):
        return revision
    config = release.load(home / 'background-bedrock/config.json', {})
    revision = (config.get('linux_gameplay') or {}).get('revision', '')
    return revision if main.REVISION.fullmatch(revision) else ''


def changed_files(base, revision):
    if not base or not main.REVISION.fullmatch(base):
        return None
    output = release.git('diff', '--name-only', f'{base}..{revision}', text=True, timeout=30)
    return [line.strip() for line in output.splitlines() if line.strip()]


def matches_paths(files, prefixes):
    if files is None:
        return True
    return any(path.startswith(prefix) for path in files for prefix in prefixes)


def operator_paused(lane):
    marker = lane / 'paused'
    if not marker.is_file():
        return False
    first = marker.read_text(errors='replace').partition('\n')[0].strip()
    return first != 'mushroom-qa-steward'


def load_background_modules():
    folder = release.REPO / 'tools/mushroom-qa/background-bedrock'
    folder_str = str(folder)
    if folder_str not in sys.path:
        sys.path.insert(0, folder_str)
    modules = {}
    for name in ('rejoin', 'gameplay', 'runner'):
        spec = importlib.util.spec_from_file_location(f'_bedrock_ship_{name}', folder / f'{name}.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        modules[name] = module
    return modules['rejoin'], modules['gameplay'], modules['runner']


def extract_git_paths(revision, paths, destination):
    archive = release.git('archive', revision, *paths, timeout=60)
    subprocess.run(['tar', '-xf', '-', '-C', str(destination)], input=archive, check=True, timeout=60)


def build_bundle_from_revision(revision, scratch):
    source = scratch / 'source'
    source.mkdir(parents=True, exist_ok=True)
    extract_git_paths(revision, ('mods/mushroom-the-yorkie', 'scripts'), source)
    out = scratch / 'addon-out'
    addon_path = Path(subprocess.check_output(
        [sys.executable, str(source / 'scripts/build-bedrock-addon.py'), 'mushroom-the-yorkie', '--output', str(out)],
        cwd=source, text=True, timeout=60,
    ).strip())
    addon_sha = release.sha(addon_path)
    bundle = scratch / 'bundle.zip'
    scripts = source / 'scripts'
    fixtures = scripts / 'fixtures'
    with ZipFile(bundle, 'w', ZIP_DEFLATED) as archive:
        for file in (
            scripts / 'smoke-mushroom-bedrock.py',
            scripts / 'bedrock_smoke.py',
            *sorted(fixtures.glob('mushroom*.js')),
            *sorted(fixtures.glob('mushroom*.json')),
        ):
            archive.write(file, file.relative_to(source))
        archive.write(addon_path, 'mushroom.mcaddon')
    bundle_sha = release.sha(bundle)
    return bundle, bundle_sha, addon_sha


def stage_gameplay_tools(lane, revision):
    root = lane / 'source'
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    ready = root / revision
    if ready.is_symlink():
        raise ValueError('The installed Linux gameplay source must be a local directory')
    if not ready.is_dir():
        with tempfile.TemporaryDirectory(dir=root, prefix='.gameplay-') as directory:
            extract_git_paths(revision, GAMEPLAY_TOOLS, Path(directory))
            Path(directory).replace(ready)
    return ready


def maybe_stage_rejoin(lane, revision, files, existing_rejoin):
    if not matches_paths(files, REJOIN_PATHS):
        return existing_rejoin
    rejoin, _, _ = load_background_modules()
    worker = rejoin.linux_worker(lane)
    root = worker.root / rejoin.CASE
    go_changed = files is None or any(path.startswith('tools/playtest-harness/bedrock/') for path in files)
    go_bin = shutil.which('go')
    if go_changed and not go_bin:
        raise RuntimeError('Go toolchain is required to rebuild bedrock-visit for a changed Go client')
    with tempfile.TemporaryDirectory(prefix='bedrock-rejoin-stage-') as scratch:
        source = Path(scratch)
        extract_git_paths(revision, REJOIN_FILES, source)
        if go_changed:
            subprocess.run(
                [go_bin, 'build', '-o', str(source / 'bedrock-visit'), '.'],
                cwd=source / 'tools/playtest-harness/bedrock',
                env={**os.environ, 'GOOS': 'linux', 'GOARCH': 'amd64', 'CGO_ENABLED': '0'},
                check=True, timeout=180,
            )
        with tempfile.TemporaryFile() as payload:
            subprocess.run(['tar', '-czf', '-', '-C', str(source), '.'], stdout=payload, check=True, timeout=60)
            payload.seek(0)
            if go_changed:
                script = """
                    stage=$(mktemp -d "$1/.source.XXXXXXXX")
                    trap 'rm -rf -- "$stage"' EXIT
                    tar -xzf - -C "$stage"
                    if [ ! -d "$1/$2" ]; then mv -T -- "$stage" "$1/$2"; fi
                """
                worker.command('bash', '-ceu', script, 'bedrock-rejoin', root, revision, stdin=payload, timeout=90)
            else:
                if not existing_rejoin or not main.REVISION.fullmatch(existing_rejoin):
                    raise RuntimeError('Cannot inherit bedrock-visit without an existing rejoin revision')
                script = """
                    stage=$(mktemp -d "$1/.source.XXXXXXXX")
                    trap 'rm -rf -- "$stage"' EXIT
                    tar -xzf - -C "$stage"
                    cp -f -- "$1/$3/bedrock-visit" "$stage/bedrock-visit"
                    if [ ! -d "$1/$2" ]; then mv -T -- "$stage" "$1/$2"; fi
                """
                worker.command(
                    'bash', '-ceu', script, 'bedrock-rejoin', root, revision, existing_rejoin,
                    stdin=payload, timeout=90,
                )
    return revision


def run_linux_smoke(home, revision, bundle_path, bundle_sha, addon_sha, source_root, log_path):
    rejoin, gameplay, runner = load_background_modules()
    lane = home / 'background-bedrock'
    settings = {'revision': revision, 'source_root': str(source_root), 'addon_sha256': addon_sha}
    log_path.parent.mkdir(parents=True, exist_ok=True)
    code = gameplay.run_linux(
        lane, settings, bundle_sha, SMOKE_CASE, SMOKE_SEED, SMOKE_SECONDS, log_path,
        archive_path=bundle_path, work_type='exam', gate_priority=True,
    )
    if code == gameplay.WORKER_UNAVAILABLE:
        raise gameplay.WorkerUnavailable(f'The {rejoin.WORKER} SSH connection is unavailable')
    output = log_path.read_text(errors='replace')
    proof = runner.verified_play(output, SMOKE_CASE, SMOKE_SEED) if code == 0 else None
    if not proof:
        raise RuntimeError(
            f'Background Bedrock native smoke ({SMOKE_CASE}) failed with exit {code}. See {log_path}.'
        )
    return {
        'smoke': f'{SMOKE_CASE} on {rejoin.WORKER}',
        'case': SMOKE_CASE,
        'seed': SMOKE_SEED,
        'observed_seconds': proof['observed_seconds'],
        'rounds': proof['rounds'],
        'log': str(log_path),
        'evidence_sha256': release.sha(log_path),
        'verified': True,
        'server_archive': rejoin.ARCHIVE,
        'server_sha256': rejoin.ARCHIVE_SHA256,
    }


def promote_background_bedrock(home, candidate_id, revision, bundle_path, bundle_sha, addon_sha,
                               source_root, smoke, checks, *, files=None):
    release.require_main_ancestry(revision)
    lane = home / 'background-bedrock'
    lane.mkdir(mode=0o700, parents=True, exist_ok=True)
    rejoin_rev = None
    with (lane / 'runner.lock').open('a') as lease:
        fcntl.flock(lease, fcntl.LOCK_EX)
        config_path = lane / 'config.json'
        previous_config = release.load(config_path, {})
        existing_rejoin = previous_config.get('rejoin_revision')
        rejoin_rev = maybe_stage_rejoin(lane, revision, files, existing_rejoin)

        target_bundle = lane / f'bundle-{bundle_sha}.zip'
        if not target_bundle.is_file() or release.sha(target_bundle) != bundle_sha:
            release.atomic(target_bundle, bundle_path.read_bytes())

        for name in RUNNER_FILES:
            blob = release.git('show', f'{revision}:tools/mushroom-qa/background-bedrock/{name}', timeout=15)
            release.atomic(lane / name, blob)

        updated_config = dict(previous_config)
        updated_config.pop('canary', None)
        updated_config['bundle_sha256'] = bundle_sha
        updated_config['linux_gameplay'] = {
            'revision': revision,
            'source_root': str(source_root),
            'addon_sha256': addon_sha,
        }
        if rejoin_rev:
            updated_config['rejoin_revision'] = rejoin_rev
        release.save(config_path, updated_config)

    prod_path = production_path(home)
    previous_prod = release.load(prod_path, {})
    receipt = {
        'revision': revision,
        'at': release.timestamp(),
        'candidate': candidate_id,
        'previous_pin': previous_prod.get('revision') or (previous_config.get('linux_gameplay') or {}).get('revision'),
        'bundle_sha256': bundle_sha,
        'addon_sha256': addon_sha,
        'rejoin_revision': rejoin_rev,
        'native': smoke,
        'checks': checks,
    }
    release.save(prod_path, receipt)
    return receipt


def qualify_and_promote(home, *, revision=None, force=False):
    if main.application_paused(home):
        return None
    lane = home / 'background-bedrock'
    if operator_paused(lane):
        return None
    queue = home / 'releases'
    queue.mkdir(parents=True, exist_ok=True)
    base = current_pin(home)
    has_production = production_path(home).is_file()

    selected = main.qualified_source(
        home, queue, {base} if base else {'0' * 40}, revision, checks=main.BEDROCK_CHECKS,
    ) if (base or revision) else None
    if selected is None and not base and not revision:
        tip = main.main_tip()
        selected = main.qualified_source(home, queue, {'0' * 40}, tip, checks=main.BEDROCK_CHECKS)
    if not selected:
        return None

    candidate_rev, directory, checks = selected
    if base and candidate_rev == base and has_production and not force:
        return None
    if base and not main.advancing(base, candidate_rev) and not (candidate_rev == base and not has_production):
        return None

    files = changed_files(base, candidate_rev) if base else None
    if not force and has_production and not matches_paths(files, BACKGROUND_BEDROCK_PATHS):
        return None

    status_path = directory / f'{TARGET}.json'
    state = release.load(status_path, {})
    if state.get('base') == base and (state.get('state') == 'failed' or state.get('retry_at', 0) > time.time()):
        return None

    candidate_id = f'{TARGET}-{candidate_rev}'
    work = queue / candidate_id
    with release.lock(queue / 'release.lock'):
        work.mkdir(parents=True, exist_ok=True)
        record_path = work / 'release.json'
        record = release.load(record_path)
        if record and record.get('status') in {'live', 'blocked', 'canceled'}:
            return None
        if not record:
            record = {
                'id': candidate_id,
                'revision': candidate_rev,
                'target': TARGET,
                'owner': 'bedrock-autopilot',
                'issue': ISSUE,
                'submitted_at': release.timestamp(),
                'based_on': base or None,
                'status': 'awaiting-native-canary',
            }
            release.save(record_path, record)

    attempt = Path(tempfile.mkdtemp(prefix=f'{TARGET}-', dir=directory))
    try:
        bundle_path, bundle_sha, addon_sha = build_bundle_from_revision(candidate_rev, attempt)
        source_root = stage_gameplay_tools(lane, candidate_rev)
        smoke = run_linux_smoke(
            home, candidate_rev, bundle_path, bundle_sha, addon_sha, source_root, attempt / 'smoke.log',
        )
        receipt = promote_background_bedrock(
            home, candidate_id, candidate_rev, bundle_path, bundle_sha, addon_sha,
            source_root, smoke, checks, files=files,
        )
        with release.lock(queue / 'release.lock'):
            record = release.load(work / 'release.json', {})
            record.update(status='live', updated_at=release.timestamp(),
                          bundle_sha256=bundle_sha, addon_sha256=addon_sha)
            release.save(work / 'release.json', record)
        release.save(status_path, {
            'base': base, 'revision': candidate_rev, 'state': 'qualified',
            'attempts': state.get('attempts', 0) + 1, 'receipt': str(production_path(home)),
            'at': release.timestamp(),
        })
        print(f'{candidate_id} live', flush=True)
        return receipt
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        attempts = (state.get('attempts', 0) if state.get('base') == base else 0) + 1
        failed = attempts >= 2
        release.save(status_path, {
            'base': base, 'revision': candidate_rev,
            'state': 'failed' if failed else 'retrying',
            'attempts': attempts,
            'retry_at': 0 if failed else int(time.time()) + main.RETRY_DELAY,
            'error': str(error),
            'at': release.timestamp(),
        })
        print(f'{candidate_id}: native smoke/promotion failed ({error})', file=sys.stderr, flush=True)
        return None


def main_cli(argv=None):
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=release.QA_HOME)
    parser.add_argument('--mode', choices=('promote',), default='promote')
    parser.add_argument('--revision', help='Explicit origin/main commit SHA to qualify and promote')
    parser.add_argument('--force', action='store_true', help='Qualify even if no Bedrock paths changed')
    args = parser.parse_args(argv)
    queue = args.qa_home / 'releases'
    queue.mkdir(parents=True, exist_ok=True)
    with release.lock(queue / 'bedrock-promote.lock'):
        qualify_and_promote(args.qa_home, revision=args.revision, force=args.force)


if __name__ == '__main__':
    main_cli()
