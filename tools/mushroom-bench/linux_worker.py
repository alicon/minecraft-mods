"""Submit and collect a Linux trial through the pool's native benchmark lease."""

import hashlib
from contextlib import suppress
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time

from fixtures import compact_collected_world, read_json, write_json
from gate import BARITONE_OVERLAY
from java_information import hud_debug_value
from linux_job import fixture_key
from results import native_scenario_score, read_log, record_creative_kit, violation_counts, wall_timeout_seconds, window_failure
from worker import LinuxBenchmark, clean_source_build
from linux_release import record as record_collected, release_due  # noqa: E402


def publish_owner_view(worker, job_id, root, view, last_request):
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    write_json(root / 'linux-debug-view.json', {'run': job_id, **view})
    request = root / 'linux-live-view-request'
    if not view.get('frame_available') or not request.is_file() or request.is_symlink():
        return last_request
    new_request = request.stat().st_mtime_ns
    if new_request == last_request or time.time_ns() - new_request > 25_000_000_000:
        return last_request
    with suppress(OSError, subprocess.SubprocessError):
        frame = worker.command('/usr/bin/python3', '-B', worker.runner, worker.root, 'owner-frame', job_id, timeout=3)
        if (0 < len(frame) <= 4 * 1024 * 1024 and frame.startswith(b'\x89PNG\r\n\x1a\n')
                and frame.endswith(b'IEND\xaeB\x60\x82')):
            pending = root / '.linux-live-frame.pending'
            pending.write_bytes(frame)
            pending.replace(root / 'linux-live-frame.png')
            return new_request
    return last_request


def fetch_report(worker, job_id, root):
    for attempt in range(4):
        with tempfile.TemporaryFile() as payload:
            try:
                worker.command('tar', '--hard-dereference', '-cf', '-', '--exclude=fixture-world',
                               '--exclude=reports/fixture-world', '--exclude=work', '--exclude=session.lock',
                               '-C', worker.root / 'jobs' / job_id, '.', stdout=payload, timeout=120)
                payload.seek(0)
                with tarfile.open(fileobj=payload) as archive:
                    members = archive.getmembers()
                    for member in members:
                        path = Path(member.name)
                        if path.is_absolute() or '..' in path.parts or not (member.isfile() or member.isdir()):
                            raise ValueError('The Linux report contains an unexpected archive member')
                    archive.extractall(root)
                return
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired, tarfile.TarError, EOFError):
                if attempt == 3:
                    raise
                time.sleep(attempt + 1)


def launch_linux_trial(pool, archive_digest, bridge_digest, revision, root, segment, case, slot, tick_rate, stop,
                       *, settings=None, watch=False):
    if settings is None:
        settings = read_json(pool / 'pool-config.json')['linux_benchmark']
    worker = LinuxBenchmark(settings)
    runtime = worker.worker('runtime', revision)
    # bridge_digest=None trusts the bridge the Linux runtime was prepared with: Linux builds its own bridge jar,
    # so a Mac jar digest can never match it (the Noelle lane failed 2,200 launches that way on 2026-12-09).
    if bridge_digest is None:
        bridge_digest = runtime.get('bridge_sha256')
    if (runtime.get('revision') != revision or runtime.get('archive_sha256') != archive_digest
            or not bridge_digest or runtime.get('bridge_sha256') != bridge_digest):
        raise ValueError('Prepare the exact source and bridge on Linux before scheduling this benchmark')
    fixture_id, seed, archive = case
    manifest = read_json(archive / 'fixture.json') if archive else {}
    if archive:
        key = fixture_key(manifest['sha256_of_tar'], manifest['restore_sha256'])
        if not worker.worker('has-fixture', key):
            with tempfile.TemporaryFile() as payload:
                with tarfile.open(fileobj=payload, mode='w') as fixture_bundle:
                    for name in ('fixture.json', 'restore.json', 'world'):
                        fixture_bundle.add(archive / name, arcname=name)
                payload.seek(0)
                worker.command('/usr/bin/python3', '-B', worker.runner, worker.root,
                               'install-fixture', key, stdin=payload, timeout=120)
    request = {
        'revision': revision, 'runtime_sha256': runtime['runtime_sha256'], 'bridge_sha256': bridge_digest,
        'slot': slot, 'display': settings['display'], 'heap_mib': settings.get('heap_mib', 1792),
        'fps_cap': settings.get('fps_cap', 60), 'stage': segment['stage'], 'seed': seed, 'fixture': fixture_id,
        'segment': segment['id'],
        'max_ticks': segment['max_ticks'], 'pass': segment['pass'], 'tick_rate': tick_rate,
        'environment': {'MUSHROOM_EXPEDITION_HUD_DEBUG': hud_debug_value(revision, segment), **segment.get('environment', {})},
        'origin': segment['start']['origin'],
        'fixture_sha256': manifest.get('sha256_of_tar'), 'restore_sha256': manifest.get('restore_sha256'),
    }
    public = request['environment'].get('MUSHROOM_EXPEDITION_PRIVATE_RUN') != '1'
    if runtime.get('baritone_sha256'):
        request.update(baritone_sha256=runtime['baritone_sha256'], walk_driver='baritone')
    if watch and public:
        request['owner_live_view'] = True
    if public and (request['environment'].get('MUSHROOM_EXPEDITION_OWNER_THOUGHT_VIEW') == '1'
                   or request['environment'].get('MUSHROOM_EXPEDITION_LIVE_VIEW') != '0'):
        request['owner_thought_view'] = True
    job_id = 'linux-' + hashlib.sha256(str(root).encode()).hexdigest()[:24]
    root.mkdir(parents=True, exist_ok=False)
    write_json(root / 'linux-job.json', {'job': job_id, 'slot': slot, 'request': request})
    state = worker.worker('stage', job_id, inputs=request)
    if state['state'] == 'staged':
        start_staged_job(worker, job_id, request['display'], settings)
    return collect_linux_trial(worker, job_id, request, root, stop, pool.parent / 'bench/linux-live')


def start_staged_job(worker, job_id, display, settings):
    environment = []
    if display == 'nvidia':
        environment = [f"--setenv=DISPLAY={settings['display_name']}", f"--setenv=XAUTHORITY={settings['xauthority']}"]
    worker.command('sudo', '-n', 'systemd-run', '--quiet', '--collect', f'--unit=mushroom-qa-{job_id}.service',
                   f'--uid={worker.user}', '--property=UMask=0077', '--property=KillMode=control-group',
                   *environment, '/usr/bin/python3', '-B', worker.runner, worker.root, job_id)


def inspect_linux_trial(worker, job_id):
    for attempt in range(3):
        try:
            return worker.worker('inspect', job_id)
        except (subprocess.TimeoutExpired, subprocess.CalledProcessError):
            if attempt == 2:
                raise
            time.sleep(attempt + 1)


def collect_linux_trial(worker, job_id, request, root, stop, live_root):
    unit = f'mushroom-qa-{job_id}.service'
    deadline = time.monotonic() + wall_timeout_seconds(request['max_ticks'], request['tick_rate'], startup_seconds=185)
    view_root = live_root / job_id if request.get('owner_live_view') is True or request.get('owner_thought_view') is True else None
    last_request = None
    try:
        state = inspect_linux_trial(worker, job_id)
        while state['state'] not in ('scored', 'interrupted') and time.monotonic() < deadline and not stop.is_set():
            if view_root is not None and 'owner_view' in state:
                with suppress(OSError):
                    last_request = publish_owner_view(worker, job_id, view_root, state['owner_view'], last_request)
            stop.wait(3)
            state = inspect_linux_trial(worker, job_id)
    finally:
        if view_root is not None:
            shutil.rmtree(view_root, ignore_errors=True)
    if state['state'] == 'running':
        try:
            worker.command('sudo', '-n', 'systemctl', 'stop', unit, timeout=60)
        except subprocess.CalledProcessError as error:
            # --collect can remove the unit between the inspection and stop.
            if error.returncode != 5:
                raise
            state = inspect_linux_trial(worker, job_id)
            if state['state'] not in ('scored', 'interrupted', 'staged'):
                raise
        else:
            state = inspect_linux_trial(worker, job_id)
    fetch_report(worker, job_id, root)
    if state['state'] != 'scored':
        return {**request, 'host': 'linux', 'platform': 'linux', 'outcome': 'fail-harness', 'returncode': None,
                'category': 'Linux benchmark produced no scored native receipt', 'report': str(root)}
    result = read_json(root / 'scored.json')
    if result != state['receipt'] or any(result.get(key) != value for key, value in request.items()):
        raise ValueError('Linux benchmark returned a receipt for different native inputs')
    local = (root / result['report']).resolve()
    if not local.is_relative_to(root.resolve()) or not local.is_dir():
        raise ValueError('Linux benchmark receipt names an invalid native report')
    # Plateau noelle-stay-wander (BSM2rr, BfH3yM, 2OhUUV, 59Lvwf, 6jmoBJ): the client never opened a window (GLFW 65543),
    # idled to the deadline, and the remote receipt said "timeout". Without Java-side source evidence the collector then
    # raised ValueError, which hid the host fault. A client that never played is a harness failure, whatever the receipt says.
    window = window_failure(read_log(local, 'game.log'))
    if window and result['outcome'] != 'fail-harness':
        result = {**result, 'outcome': 'fail-harness', 'category': window}
    if (result['outcome'] != 'fail-harness'
            and not clean_source_build(local, request['revision'], request.get('baritone_sha256'))):
        raise ValueError('Linux benchmark receipt is missing exact native source evidence')
    compact_collected_world(local)
    record_collected(live_root.parent, job_id, root, request=request)
    try:  # free Linux copies the Mac already holds; never let this fail the trial
        release_due(worker, live_root.parent)
    except Exception as error:  # noqa: BLE001
        print(f'Linux report release skipped: {error}', file=sys.stderr)
    collected = {**result, **native_scenario_score(local, request['stage']), 'report': str(local),
                 'mushroom_violations': violation_counts(local), 'player_violations': violation_counts(local, subject='player')}
    if request.get('baritone_sha256'):
        settings = local / 'baritone-settings.json'
        observed = read_json(settings) if settings.is_file() else {}
        collected['baritone_settings'] = observed or None
        if (result['outcome'] != 'fail-harness'
                and (not isinstance(observed, dict)
                     or any(observed.get(key) is not value for key, value in BARITONE_OVERLAY.items()))):
            collected.update(outcome='fail-harness', category='Native Baritone goal and path overlay setting differs')
    return record_creative_kit(collected, local, request['stage'], request.get('environment', {}))


def recover_linux_trial(pool, root, stop):
    identity = read_json(root / 'linux-job.json')
    job_id, request = identity['job'], identity['request']
    settings = read_json(pool / 'pool-config.json')['linux_benchmark']
    worker = LinuxBenchmark(settings)
    if not stop.is_set() and inspect_linux_trial(worker, job_id)['state'] == 'staged':
        start_staged_job(worker, job_id, request['display'], settings)
    return collect_linux_trial(worker, job_id, request, root, stop, pool.parent / 'bench/linux-live')
