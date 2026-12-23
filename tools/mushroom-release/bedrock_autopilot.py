#!/usr/bin/env python3
"""Qualify and promote Bedrock QA lanes from green origin/main commits."""

import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import importlib.util
from io import BytesIO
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

_QA_TOOLS = release.REPO / 'tools/mushroom-qa'
if _QA_TOOLS.is_dir() and str(_QA_TOOLS) not in sys.path:
    sys.path.insert(0, str(_QA_TOOLS))
_BENCH_TOOLS = release.REPO / 'tools/mushroom-bench'
if _BENCH_TOOLS.is_dir() and str(_BENCH_TOOLS) not in sys.path:
    sys.path.insert(0, str(_BENCH_TOOLS))
try:
    import live_telemetry
except ImportError:
    live_telemetry = None
try:
    import bedrock_gate
except ImportError:
    bedrock_gate = None


def publish_stage(home, phase, *, revision=None, target=None, step=None, started_at=None):
    """Atomically write $QA_HOME/release-autopilot/bedrock-promote-status.json."""
    try:
        now_iso = live_telemetry.utc_now() if live_telemetry is not None else release.timestamp()
        payload = {
            'pid': os.getpid(),
            'mode': 'bedrock-promote',
            'phase': str(phase),
            'revision': revision,
            'target': target or TARGET,
            'step': step,
            'started_at': started_at or now_iso,
            'updated_at': now_iso,
        }
        status_file = Path(home) / 'release-autopilot/bedrock-promote-status.json'
        if live_telemetry is not None:
            return live_telemetry.write_json_atomic(status_file, payload)
        status_file.parent.mkdir(parents=True, exist_ok=True)
        release.save(status_file, payload)
        return True
    except Exception:
        return False

ISSUE = '#1203'
RETAIL_ISSUE = '#1204'
TARGET = 'background-bedrock'
MAC_TARGET = 'mac-bedrock'
SWITCH_TARGET = 'switch-bedrock'
TARGET_PLATFORM = {
    TARGET: 'linux-bedrock',
    MAC_TARGET: 'mac-bedrock',
    SWITCH_TARGET: 'switch',
}
SMOKE_CASE = 'owner-walk'
SMOKE_SECONDS = 45
SMOKE_SEED = 119
RUNNER_FILES = ('gameplay.py', 'rejoin.py', 'runner.py')
MAC_RUNNER_FILES = ('runner.py', 'ocr.py', 'retail_scenarios.py', 'companion-trail.js')
GAMEPLAY_TOOLS = ('tools/mushroom-bench', 'tools/mushroom-pool')
REJOIN_FILES = (
    'scripts/bedrock_smoke.py',
    'scripts/smoke-bedrock-headless.py',
    'scripts/fixtures/pickles-bedrock-walk.js',
    # Older candidates have just the portal probe. Archive every rejoin probe present at the pin.
    'scripts/fixtures/mushroom-bedrock-*rejoin.js',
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
MAC_BEDROCK_PATHS = (
    'mods/mushroom-the-yorkie/bedrock/',
    'scripts/build-bedrock-addon.py',
    'tools/mushroom-qa/mac-bedrock/',
    'tools/mushroom-qa/bedrock_source.py',
)
SWITCH_BEDROCK_PATHS = (
    'mods/mushroom-the-yorkie/bedrock/',
    'scripts/build-bedrock-addon.py',
    'tools/playtest-harness/switch/',
    'tools/mushroom-qa/bedrock_source.py',
)
REJOIN_PATHS = (
    'scripts/bedrock_smoke.py',
    'scripts/smoke-bedrock-headless.py',
    'scripts/fixtures/pickles-bedrock-walk.js',
    'scripts/fixtures/mushroom-bedrock-owner-portal-rejoin.js',
    'scripts/fixtures/mushroom-bedrock-guest-rejoin.js',
    'scripts/fixtures/mushroom-bedrock-carry-rejoin.js',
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


def go_tool(lane):
    # The application runs without the developer's login shell.
    binary = lane / 'go/bin/go'
    return shutil.which('go') or (str(binary) if binary.is_file() and os.access(binary, os.X_OK) else None)


def maybe_stage_rejoin(lane, revision, files, existing_rejoin):
    if not matches_paths(files, REJOIN_PATHS):
        return existing_rejoin
    rejoin, _, _ = load_background_modules()
    worker = rejoin.linux_worker(lane)
    root = worker.root / rejoin.CASE
    go_changed = files is None or any(path.startswith('tools/playtest-harness/bedrock/') for path in files)
    go_bin = go_tool(lane)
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


@contextmanager
def staged_benchmark_imports(source_root):
    """Keep a staged worker separate from the single-threaded coordinator's gate."""
    folders = ('mushroom-bench', 'mushroom-pool')
    installed = {release.REPO / 'tools' / name for name in folders}
    staged = [Path(source_root) / 'tools' / name for name in folders]
    original_path = sys.path[:]

    def local_modules(roots):
        return {name: module for name, module in tuple(sys.modules.items())
                if getattr(module, '__file__', None) and Path(module.__file__).parent in roots}

    # bedrock_gate has already loaded results, gate and their dependencies. A
    # sys.path change alone leaves those cached at the installed revision.
    cached = local_modules(installed | set(staged))
    try:
        for name in cached:
            del sys.modules[name]
        sys.path[:] = [str(p) for p in staged] + [p for p in original_path if Path(p) not in installed]
        yield
    finally:
        sys.path[:] = original_path
        for name in local_modules(staged):
            del sys.modules[name]
        sys.modules.update(cached)


def run_linux_smoke(home, revision, bundle_path, bundle_sha, addon_sha, source_root, log_path):
    rejoin, gameplay, runner = load_background_modules()
    lane = home / 'background-bedrock'
    settings = {'revision': revision, 'source_root': str(source_root), 'addon_sha256': addon_sha}
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with staged_benchmark_imports(source_root):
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


def verify_promotion_gate(home, target, revision, *, base=None, addon_sha256=None, change_origin='owner', smoke=None):
    """Apply the two-path Bedrock promotion rule (#443): owner smoke vs agent rung gate."""
    platform = TARGET_PLATFORM[target]
    if change_origin == 'agent':
        if bedrock_gate is None:
            raise RuntimeError('bedrock_gate module is required to verify agent-found Bedrock promotions')
        return bedrock_gate.require_bedrock_gate_pass(
            home, revision, platform=platform, base=base or None, addon_sha256=addon_sha256,
        )
    if change_origin != 'owner':
        raise ValueError(f'Unknown change_origin: {change_origin!r}')
    if smoke is not None and bedrock_gate is not None:
        decision = bedrock_gate.evaluate_owner_smoke(
            home, platform=platform, candidate=revision, addon_sha256=addon_sha256, smoke_receipt=smoke,
        )
        if decision['verdict'] != 'PASS':
            raise RuntimeError(f'Owner native smoke gate rejected {revision}: {decision["reason"]}')
        return decision
    return {'scope': 'bedrock', 'path': 'owner-smoke', 'change_origin': 'owner', 'platform': platform, 'verdict': 'PASS'}


def promote_background_bedrock(home, candidate_id, revision, bundle_path, bundle_sha, addon_sha,
                               source_root, smoke, checks, *, files=None, change_origin='owner', gate_receipt=None):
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
        'change_origin': change_origin,
        'native': smoke,
        'checks': checks,
    }
    if gate_receipt is not None:
        receipt['gate'] = {
            'path': gate_receipt.get('path'),
            'platform': gate_receipt.get('platform'),
            'verdict': gate_receipt.get('verdict'),
            'reason': gate_receipt.get('reason'),
        }
    release.save(prod_path, receipt)
    return receipt


def qualify_and_promote(home, *, revision=None, force=False, change_origin='owner'):
    if main.application_paused(home):
        return None
    lane = home / 'background-bedrock'
    if operator_paused(lane):
        return None
    queue = home / 'releases'
    queue.mkdir(parents=True, exist_ok=True)
    base = current_pin(home)
    has_production = production_path(home).is_file()

    if not base and not revision:
        revision = main.main_tip()
    selected = main.qualified_source(
        home, queue, {base} if base else set(), revision, checks=main.BEDROCK_CHECKS,
    )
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
    started_at = live_telemetry.utc_now() if live_telemetry is not None else release.timestamp()
    try:
        publish_stage(home, 'building-bundle', revision=candidate_rev, target=TARGET,
                      step='build_bundle_from_revision', started_at=started_at)
        bundle_path, bundle_sha, addon_sha = build_bundle_from_revision(candidate_rev, attempt)
        source_root = stage_gameplay_tools(lane, candidate_rev)
        publish_stage(home, 'linux-smoke', revision=candidate_rev, target=TARGET,
                      step=SMOKE_CASE, started_at=started_at)
        smoke = run_linux_smoke(
            home, candidate_rev, bundle_path, bundle_sha, addon_sha, source_root, attempt / 'smoke.log',
        )
        gate_receipt = verify_promotion_gate(
            home, TARGET, candidate_rev, base=base or None, addon_sha256=addon_sha,
            change_origin=change_origin, smoke=smoke,
        )
        publish_stage(home, 'promoting', revision=candidate_rev, target=TARGET,
                      step='promote_background_bedrock', started_at=started_at)
        receipt = promote_background_bedrock(
            home, candidate_id, candidate_rev, bundle_path, bundle_sha, addon_sha,
            source_root, smoke, checks, files=files, change_origin=change_origin, gate_receipt=gate_receipt,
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
        publish_stage(home, 'live', revision=candidate_rev, target=TARGET,
                      step=candidate_id, started_at=started_at)
        if live_telemetry is not None:
            live_telemetry.record_handoff(
                home,
                entity_type='release_pin',
                entity_id=candidate_id,
                from_node='release-pipeline',
                to_node='background-bedrock',
                status='live',
                lane='Windows · Bedrock server',
                revision=candidate_rev,
                summary=f'Promoted {TARGET} to {candidate_rev[:12]}',
            )
        print(f'{candidate_id} live', flush=True)
        return receipt
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        # A worker that could not start a smoke supplies its own retry delay. No test ran.
        delay = getattr(error, 'retry_seconds', None)
        attempts = state.get('attempts', 0) if state.get('base') == base else 0
        if delay is None:
            attempts += 1
        failed = attempts >= 2
        release.save(status_path, {
            'base': base, 'revision': candidate_rev,
            'state': 'failed' if failed else 'retrying',
            'attempts': attempts,
            'retry_at': 0 if failed else int(time.time()) + (delay or main.RETRY_DELAY),
            'error': str(error),
            'at': release.timestamp(),
        })
        publish_stage(home, 'failed' if failed else 'retrying', revision=candidate_rev, target=TARGET,
                      step=str(error)[:120], started_at=started_at)
        reason = 'waiting for Linux worker' if delay else 'native smoke/promotion failed'
        print(f'{candidate_id}: {reason} ({error})', file=sys.stderr, flush=True)
        return None


def refresh_mcworld_addon(source_mcworld, addon_path, destination, *, probe_script=None):
    """Replace the bundled Mushroom behavior/resource packs inside a .mcworld while preserving LevelDB."""
    packs = {}
    with ZipFile(addon_path) as addon_zip:
        for entry in addon_zip.namelist():
            if not entry.endswith('.mcpack'):
                continue
            raw = addon_zip.read(entry)
            with ZipFile(BytesIO(raw)) as pack_zip:
                manifest = json.loads(pack_zip.read('manifest.json').decode('utf-8'))
                types = {module.get('type') for module in manifest.get('modules', [])}
                kind = 'behavior' if 'data' in types else 'resource' if 'resources' in types else None
                if not kind:
                    continue
                files = {
                    name: pack_zip.read(name)
                    for name in pack_zip.namelist()
                    if not name.endswith('/')
                }
                packs[kind] = {
                    'uuid': manifest['header']['uuid'],
                    'version': manifest['header']['version'],
                    'files': files,
                }
    if set(packs) != {'behavior', 'resource'}:
        raise ValueError('The .mcaddon must contain both behavior and resource packs')

    prefixes = ('behavior_packs/mushroom_the_yorkie/', 'resource_packs/mushroom_the_yorkie/')
    probe_entry = 'behavior_packs/bedrock_smoke_test/scripts/probe.js'
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, suffix='.mcworld', delete=False) as pending:
        staged = Path(pending.name)
    try:
        with ZipFile(source_mcworld) as original, ZipFile(staged, 'w', ZIP_DEFLATED) as updated:
            for info in original.infolist():
                name = info.filename
                if name.startswith(prefixes):
                    continue
                content = original.read(name)
                if name == 'world_behavior_packs.json':
                    links = json.loads(content.decode('utf-8'))
                    for link in links:
                        if link.get('pack_id') == packs['behavior']['uuid']:
                            link['version'] = packs['behavior']['version']
                    content = (json.dumps(links, indent=2) + '\n').encode('utf-8')
                elif name == 'world_resource_packs.json':
                    links = json.loads(content.decode('utf-8'))
                    for link in links:
                        if link.get('pack_id') == packs['resource']['uuid']:
                            link['version'] = packs['resource']['version']
                    content = (json.dumps(links, indent=2) + '\n').encode('utf-8')
                elif name == probe_entry and probe_script is not None:
                    content = probe_script
                updated.writestr(name, content)
            for name, content in sorted(packs['behavior']['files'].items()):
                updated.writestr(f'behavior_packs/mushroom_the_yorkie/{name}', content)
            for name, content in sorted(packs['resource']['files'].items()):
                updated.writestr(f'resource_packs/mushroom_the_yorkie/{name}', content)
        staged.replace(destination)
    finally:
        staged.unlink(missing_ok=True)
    return release.sha(destination)


def build_addon_from_revision(revision, scratch):
    source = scratch / 'addon-src'
    source.mkdir(parents=True, exist_ok=True)
    extract_git_paths(revision, ('mods/mushroom-the-yorkie', 'scripts/build-bedrock-addon.py'), source)
    out = scratch / 'addon-out'
    addon_path = Path(subprocess.check_output(
        [sys.executable, str(source / 'scripts/build-bedrock-addon.py'), 'mushroom-the-yorkie', '--output', str(out)],
        cwd=source, text=True, timeout=60,
    ).strip())
    return addon_path, release.sha(addon_path)


def current_mac_pin(home):
    production = release.load(production_path(home, MAC_TARGET), {})
    revision = production.get('revision', '')
    if main.REVISION.fullmatch(revision):
        return revision
    manifest = release.load(home / 'mac-bedrock/bench-source.json', {})
    revision = manifest.get('revision', '')
    return revision if main.REVISION.fullmatch(revision) else ''


def promote_mac_bedrock(home, revision, files, checks, *, force=False, change_origin='owner'):
    lane = home / 'mac-bedrock'
    config_path = lane / 'config.json'
    if not config_path.is_file() or operator_paused(lane):
        return None
    base = current_mac_pin(home)
    has_production = production_path(home, MAC_TARGET).is_file()
    if base and revision == base and has_production and not force:
        return None
    if base and not main.advancing(base, revision) and not (revision == base and not has_production):
        return None
    if not force and has_production and not matches_paths(files, MAC_BEDROCK_PATHS):
        return None

    gate_receipt = verify_promotion_gate(
        home, MAC_TARGET, revision, base=base or None, change_origin=change_origin,
    )
    release.require_main_ancestry(revision)
    previous = release.load(production_path(home, MAC_TARGET), {})
    addon_changed = force or not previous.get('addon_sha256') or matches_paths(
        files, ('mods/mushroom-the-yorkie/bedrock/', 'scripts/build-bedrock-addon.py'))
    trail_changed = addon_changed or matches_paths(files, ('tools/mushroom-qa/mac-bedrock/companion-trail.js',))
    window_changed = matches_paths(files, ('tools/mushroom-qa/mac-bedrock/Window.swift',))

    with (lane / 'runner.lock').open('a') as lease:
        fcntl.flock(lease, fcntl.LOCK_EX)
        config = release.load(config_path, {})
        installed_hashes = {}
        for name in MAC_RUNNER_FILES:
            blob = release.git('show', f'{revision}:tools/mushroom-qa/mac-bedrock/{name}', timeout=15)
            release.atomic(lane / name, blob)
            installed_hashes[name] = hashlib.sha256(blob).hexdigest()
        helper = release.git('show', f'{revision}:tools/mushroom-qa/bedrock_source.py', timeout=15)
        release.atomic(lane / 'bedrock_source.py', helper)
        installed_hashes['bedrock_source.py'] = hashlib.sha256(helper).hexdigest()
        release.save(lane / 'bench-source.json', {'revision': revision, 'files': installed_hashes})

        # A runner update still ships a specific pack and set of worlds. Keep their verified identities.
        refreshed = {}
        addon_sha = previous.get('addon_sha256')
        for key, digest in previous.get('fixtures', {}).items():
            if addon_changed or (trail_changed and key != 'fixture'):
                continue
            entry = config if key == 'fixture' else config.get('scenario_fixtures', {}).get(key, {})
            path = Path(entry['fixture']) if entry.get('fixture') else None
            if not path or not path.is_file() or release.sha(path) != digest:
                raise ValueError(f'Installed Mac world differs from its release receipt: {key}')
            refreshed[key] = digest
        if trail_changed:
            with tempfile.TemporaryDirectory(prefix='mac-bedrock-addon-') as scratch:
                addon_path, addon_sha = build_addon_from_revision(revision, Path(scratch))
                base_fixture = Path(config['fixture']) if config.get('fixture') else None
                if base_fixture and base_fixture.is_file() and addon_changed:
                    digest = refresh_mcworld_addon(base_fixture, addon_path, base_fixture)
                    config['fixture_sha256'] = digest
                    refreshed['fixture'] = digest
                trail_bytes = (lane / 'companion-trail.js').read_bytes() if (lane / 'companion-trail.js').is_file() else None
                for key, entry in (config.get('scenario_fixtures') or {}).items():
                    path = Path(entry['fixture'])
                    if not path.is_file():
                        continue
                    probe = trail_bytes if key == 'mac-bedrock:companion-trail' and trail_changed else None
                    digest = refresh_mcworld_addon(path, addon_path, path, probe_script=probe)
                    entry['sha256'] = digest
                    refreshed[key] = digest

        if window_changed and (lane / 'Mushroom Mac QA.app').exists():
            with tempfile.TemporaryDirectory(prefix='mac-bedrock-app-') as scratch:
                swift = Path(scratch) / 'Window.swift'
                swift.write_bytes(release.git('show', f'{revision}:tools/mushroom-qa/mac-bedrock/Window.swift', timeout=15))
                sys.path.insert(0, str(release.REPO / 'tools/mushroom-qa/mac-bedrock'))
                import install as mac_install
                mac_install.install_app(swift, lane)

        release.save(config_path, config)

    prod_path = production_path(home, MAC_TARGET)
    receipt = {
        'revision': revision,
        'at': release.timestamp(),
        'candidate': f'{MAC_TARGET}-{revision}',
        'previous_pin': base or None,
        'addon_sha256': addon_sha,
        'change_origin': change_origin,
        'gate': {
            'path': gate_receipt.get('path'),
            'platform': gate_receipt.get('platform'),
            'verdict': gate_receipt.get('verdict'),
        },
        'fixtures': refreshed,
        'bench_source': installed_hashes,
        'checks': checks,
    }
    release.save(prod_path, receipt)
    print(f'{MAC_TARGET}-{revision} live', flush=True)
    return receipt


def current_switch_pin(home):
    production = release.load(production_path(home, SWITCH_TARGET), {})
    revision = production.get('revision', '')
    if main.REVISION.fullmatch(revision):
        return revision
    manifest = release.load(home / 'switch-supervisor/source/bench-source.json', {})
    revision = manifest.get('revision', '')
    return revision if main.REVISION.fullmatch(revision) else ''


def promote_switch_bedrock(home, revision, files, checks, *, force=False, change_origin='owner'):
    lane = home / 'switch-supervisor'
    source_dir = lane / 'source'
    config_path = lane / 'config.json'
    if not source_dir.is_dir() or not config_path.is_file():
        return None
    base = current_switch_pin(home)
    has_production = production_path(home, SWITCH_TARGET).is_file()
    if base and revision == base and has_production and not force:
        return None
    if base and not main.advancing(base, revision) and not (revision == base and not has_production):
        return None
    if not force and has_production and not matches_paths(files, SWITCH_BEDROCK_PATHS):
        return None

    gate_receipt = verify_promotion_gate(
        home, SWITCH_TARGET, revision, base=base or None, change_origin=change_origin,
    )
    release.require_main_ancestry(revision)
    sys.path.insert(0, str(release.REPO / 'tools/mushroom-qa'))
    import bedrock_source

    tree_switch = release.git('ls-tree', '--name-only', revision, 'tools/playtest-harness/switch/', text=True, timeout=15).splitlines()
    switch_files = sorted(
        Path(entry).name for entry in tree_switch
        if (entry.endswith('.py') and not Path(entry).name.startswith('test_')) or Path(entry).name == 'retail_windows.ps1'
    )
    installed_hashes = {}
    for name in switch_files:
        blob = release.git('show', f'{revision}:tools/playtest-harness/switch/{name}', timeout=15)
        release.atomic(source_dir / name, blob)
        installed_hashes[name] = hashlib.sha256(blob).hexdigest()
    for name in sorted(bedrock_source.SWITCH_BENCH_HELPERS):
        blob = release.git('show', f'{revision}:tools/mushroom-bench/{name}', timeout=15)
        release.atomic(source_dir / name, blob)
        installed_hashes[name] = hashlib.sha256(blob).hexdigest()
    helper = release.git('show', f'{revision}:{bedrock_source.HELPER}', timeout=15)
    release.atomic(source_dir / 'bedrock_source.py', helper)
    installed_hashes['bedrock_source.py'] = hashlib.sha256(helper).hexdigest()
    bedrock_source.write_manifest(source_dir, revision, installed_hashes)

    # Source-only updates must name the actual pack too, including after an older null receipt.
    with tempfile.TemporaryDirectory(prefix='switch-bedrock-addon-') as scratch:
        addon_path, addon_sha = build_addon_from_revision(revision, Path(scratch))
        installed = lane / 'addons' / f'mushroom-{addon_sha}.mcaddon'
        if not installed.is_file() or release.sha(installed) != addon_sha:
            installed.parent.mkdir(parents=True, exist_ok=True)
            release.atomic(installed, addon_path.read_bytes())
    config = release.load(config_path, {})
    changed = False
    for scenario in config.get('scenarios', []):
        lan = scenario.get('lan')
        if isinstance(lan, dict) and 'addon_sha256' in lan and lan['addon_sha256'] != addon_sha:
            lan['addon_sha256'] = addon_sha
            changed = True
    if changed:
        release.save(config_path, config)

    prod_path = production_path(home, SWITCH_TARGET)
    receipt = {
        'revision': revision,
        'at': release.timestamp(),
        'candidate': f'{SWITCH_TARGET}-{revision}',
        'previous_pin': base or None,
        'addon_sha256': addon_sha,
        'change_origin': change_origin,
        'gate': {
            'path': gate_receipt.get('path'),
            'platform': gate_receipt.get('platform'),
            'verdict': gate_receipt.get('verdict'),
        },
        'paused_preserved': (lane / 'paused').exists(),
        'bench_source': installed_hashes,
        'checks': checks,
    }
    release.save(prod_path, receipt)
    print(f'{SWITCH_TARGET}-{revision} live', flush=True)
    return receipt


def qualify_retail_lanes(home, *, revision=None, force=False, target=None, change_origin='owner'):
    if main.application_paused(home):
        return {}
    queue = home / 'releases'
    queue.mkdir(parents=True, exist_ok=True)
    lanes = {
        MAC_TARGET: (current_mac_pin(home), promote_mac_bedrock),
        SWITCH_TARGET: (current_switch_pin(home), promote_switch_bedrock),
    }
    if target:
        lanes = {target: lanes[target]}
    pins = {base for base, _ in lanes.values() if base}
    selected = main.qualified_source(home, queue, pins, revision, checks=main.BEDROCK_CHECKS)
    if not selected:
        return {}
    candidate_rev, _, checks = selected
    results = {}
    for lane, (base, promote) in lanes.items():
        files = changed_files(base, candidate_rev) if base else None
        try:
            if change_origin == 'owner':
                receipt = promote(home, candidate_rev, files, checks, force=force)
            else:
                receipt = promote(home, candidate_rev, files, checks, force=force, change_origin=change_origin)
            if receipt:
                results[lane] = receipt
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
            print(f'{lane}-{candidate_rev}: promotion failed ({error})', file=sys.stderr, flush=True)
    return results


def main_cli(argv=None):
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=release.QA_HOME)
    parser.add_argument('--mode', choices=('promote',), default='promote')
    parser.add_argument('--revision', help='Explicit origin/main commit SHA to qualify and promote')
    parser.add_argument('--force', action='store_true', help='Qualify even if no Bedrock paths changed')
    parser.add_argument('--target', choices=('all', TARGET, MAC_TARGET, SWITCH_TARGET), default='all')
    parser.add_argument('--change-origin', choices=('owner', 'agent'), default='owner')
    args = parser.parse_args(argv)
    queue = args.qa_home / 'releases'
    queue.mkdir(parents=True, exist_ok=True)
    with release.lock(queue / 'bedrock-promote.lock'):
        if args.target in ('all', TARGET):
            if args.change_origin == 'owner':
                qualify_and_promote(args.qa_home, revision=args.revision, force=args.force)
            else:
                qualify_and_promote(
                    args.qa_home, revision=args.revision, force=args.force, change_origin=args.change_origin,
                )
        if args.target in ('all', MAC_TARGET, SWITCH_TARGET):
            target = None if args.target == 'all' else args.target
            if args.change_origin == 'owner':
                qualify_retail_lanes(args.qa_home, revision=args.revision, force=args.force, target=target)
            else:
                qualify_retail_lanes(
                    args.qa_home, revision=args.revision, force=args.force, target=target,
                    change_origin=args.change_origin,
                )


if __name__ == '__main__':
    main_cli()
