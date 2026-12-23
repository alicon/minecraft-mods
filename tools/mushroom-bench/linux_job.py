"""Run one native benchmark job using the pinned Linux client runtime."""

import argparse
from contextlib import suppress
import errno
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import time
from tempfile import TemporaryDirectory

from fixtures import now, prepare_restore, read_json, set_qa_brightness, sha256, tar_digest, write_json
from linux_client import RUN_DIRECTORY
from linux_storage import (FIXTURE, discard_job_workspace, discard_passed_world, linux_disk_has_room, reclaim,
                           release_verified, storage_lock, sweep)
from results import classify, crashed_client, record_native_proof, wall_timeout_seconds


JOB_ID = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9-]{0,79}')
LIVE_JOB = re.compile(r'linux-[a-f0-9]{24}')
NATIVE_REPORT = re.compile(r'expedition-survival\.[A-Za-z0-9]{6,32}')
REVISION = re.compile(r'[a-f0-9]{40}')


def fixture_key(world_digest, restore_digest):
    key = f'{world_digest}-{restore_digest}'
    if not FIXTURE.fullmatch(key):
        raise ValueError('Linux frozen fixture requires exact world and restore digests')
    return key


FEEDING_FIXTURE = Path('mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest/java/'
                       'dev/alicon/mushroomyorkie/entity/ExpeditionFeedingClientScenario.java')


def stage_workspace(bench, job, revision, stage):
    source = bench / 'runtime' / revision / 'source'
    work = job / 'work'
    work.mkdir()
    launcher = Path('scripts/run-mushroom-java-survival.sh')
    (work / launcher.parent).mkdir()
    shutil.copyfile(source / launcher, work / launcher)
    if stage == 'feeding':
        # The launcher hashes this source into the native feeding receipt.
        (work / FEEDING_FIXTURE.parent).mkdir(parents=True)
        shutil.copyfile(source / FEEDING_FIXTURE, work / FEEDING_FIXTURE)
    harness = Path('tools/playtest-harness')
    # The pinned controller resolves the game directory from its module path.
    shutil.copytree(source / harness, work / harness, symlinks=True)
    client = Path(__file__).with_name('linux_client.py').resolve()
    wrapper = work / 'gradlew'
    wrapper.write_text('#!/bin/sh\nexec /usr/bin/python3 "$MUSHROOM_LINUX_RUNNER" "$MUSHROOM_LINUX_MANIFEST" "$@"\n')
    wrapper.chmod(0o700)
    target = work / RUN_DIRECTORY
    target.mkdir(parents=True)
    eula = source / RUN_DIRECTORY / 'eula.txt'
    (target / eula.name).write_bytes(eula.read_bytes())
    set_qa_brightness(target)
    return work, client


CRASH_POLL_SECONDS = 5


def wait_for_launcher(command, work, env, log, timeout):
    with subprocess.Popen(command, cwd=work, env=env, stdin=subprocess.DEVNULL, stdout=log,
                          stderr=subprocess.STDOUT, start_new_session=True) as process:
        reports = Path(env['MUSHROOM_EXPEDITION_REPORT_ROOT'])
        deadline = time.monotonic() + timeout
        while True:
            try:
                return process.wait(timeout=min(CRASH_POLL_SECONDS, deadline - time.monotonic())), False
            except subprocess.TimeoutExpired:
                expired = time.monotonic() >= deadline
                if expired or crashed_client(reports):
                    break
        # Use the launcher's normal teardown so it archives the closed save and screenshots.
        with suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGTERM)
        try:
            return process.wait(timeout=45), expired
        except subprocess.TimeoutExpired:
            with suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
            return process.wait(), expired


def bridge_ports(slot, count):
    # ZDn2s7: the JVM starts long after the probes close. Keep both listeners in the
    # leased slot's own range, below the Linux worker's ephemeral ports.
    width = 32
    first = 20000 + slot * width
    if slot < 0 or first + width > 32768:
        raise ValueError('Invalid Linux benchmark bridge slot')
    ports = []
    for port in range(first, first + width):
        with socket.socket() as probe:
            try:
                probe.bind(('127.0.0.1', port))
            except OSError as error:
                if error.errno != errno.EADDRINUSE:
                    raise
                continue
        ports.append(port)
        if len(ports) == count:
            return ports
    raise RuntimeError(f'No free bridge ports for Linux benchmark slot {slot}')


def run_job(bench, job_id):
    if JOB_ID.fullmatch(job_id) is None:
        raise ValueError('Invalid Linux benchmark job ID')
    job = bench / 'jobs' / job_id
    if job.is_symlink() or not job.is_dir():
        raise ValueError('The staged Linux job is missing')
    request = read_json(job / 'request.json')
    revision = request['revision']
    if REVISION.fullmatch(revision) is None:
        raise ValueError('Linux benchmark requires an exact revision')
    runtime = bench / 'runtime' / revision / 'runtime.json'
    manifest = read_json(runtime)
    if (manifest['revision'] != revision or sha256(runtime) != request['runtime_sha256']
            or sha256(Path(manifest['bridge'])) != request['bridge_sha256']
            or sha256(Path(manifest['node'])) != manifest['node_sha256']):
        raise ValueError('Linux runtime, controller executable, or native bridge differs from the admitted inputs')
    display = request['display']
    if display not in ('nvidia', 'xvfb') or (display == 'nvidia' and not os.environ.get('DISPLAY')):
        raise ValueError('The requested Linux display is unavailable')
    with storage_lock(bench):
        if not linux_disk_has_room(bench) and not reclaim(bench):
            raise ValueError('Linux benchmark admission is paused at 85% disk usage')
        work, client = stage_workspace(bench, job, revision, request['stage'])
    reports = job / 'reports'
    reports.mkdir()
    env = {
        **os.environ, **request.get('environment', {}),
        'MUSHROOM_LINUX_MANIFEST': str(runtime), 'MUSHROOM_LINUX_RUNNER': str(client),
        'MUSHROOM_LINUX_HEAP_MIB': str(request['heap_mib']),
        'MUSHROOM_EXPEDITION_REVISION': revision, 'MUSHROOM_EXPEDITION_REPORT_ROOT': str(reports),
        'MUSHROOM_EXPEDITION_NODE': manifest['node'], 'MUSHROOM_EXPEDITION_POLICY': 'rules',
        'MUSHROOM_EXPEDITION_STAGE': request['stage'], 'MUSHROOM_EXPEDITION_SEED': str(request['seed']),
        'MUSHROOM_EXPEDITION_SEGMENT': request.get('segment', request['stage']),
        'MUSHROOM_EXPEDITION_TICK_RATE': str(request['tick_rate']), 'MUSHROOM_EXPEDITION_SPAWN_RADIUS': '0',
        'MUSHROOM_EXPEDITION_CLIENT_FPS': str(request['fps_cap']),
        'MUSHROOM_EXPEDITION_CHAT_DEBUG': request.get('environment', {}).get('MUSHROOM_EXPEDITION_CHAT_DEBUG', '1'),
        'MUSHROOM_EXPEDITION_LANE': 'Linux',
        'MUSHROOM_EXPEDITION_HUD_DEBUG': request.get('environment', {}).get('MUSHROOM_EXPEDITION_HUD_DEBUG', '1'),
        'MUSHROOM_EXPEDITION_LIVE_VIEW': '1',
    }
    if request.get('owner_live_view') is not True or env.get('MUSHROOM_EXPEDITION_PRIVATE_RUN') == '1':
        env['MUSHROOM_EXPEDITION_WATCHER'] = '0'
    if request['stage'] == 'dojo':
        options = request.get('environment', {})
        for name in ('MUSHROOM_DOJO_DRILL', 'MUSHROOM_DOJO_LEVEL', 'MUSHROOM_DOJO_TRIES', 'MUSHROOM_DOJO_SEED'):
            if name in options:
                env[name] = options[name]
    if request.get('fixture_sha256'):
        key = fixture_key(request['fixture_sha256'], request['restore_sha256'])
        fixture = bench / 'fixtures' / key
        frozen = read_json(fixture / 'fixture.json')
        if frozen['sha256_of_tar'] != request['fixture_sha256'] or frozen['restore_sha256'] != request['restore_sha256']:
            raise ValueError('The Linux frozen fixture differs from the admitted inputs')
        restore = prepare_restore(fixture, reports)
        env.update(MUSHROOM_EXPEDITION_RESTORE_MANIFEST=str(restore),
                   MUSHROOM_EXPEDITION_CHECKPOINTS='1', MUSHROOM_EXPEDITION_CHECKPOINT_CHILD='1')
    baritone = manifest.get('baritone')
    ports = bridge_ports(request['slot'], 2 if baritone else 1)
    env['MUSHROOM_EXPEDITION_BRIDGE_PORT'] = str(ports[0])
    if baritone:
        if sha256(Path(baritone)) != manifest.get('baritone_sha256'):
            raise ValueError('Linux Baritone artifact differs from the pinned runtime')
        env.update(MUSHROOM_EXPEDITION_BARITONE_JAR=baritone,
                   MUSHROOM_EXPEDITION_BARITONE_PORT=str(ports[1]),
                   MUSHROOM_EXPEDITION_BARITONE_RENDER_DEBUG='1',
                   MUSHROOM_EXPEDITION_WALK_DRIVER='baritone')
    command = ['/bin/sh', 'scripts/run-mushroom-java-survival.sh', manifest['bridge']]
    if display == 'xvfb':
        command = ['/usr/bin/xvfb-run', '-a', '-s', '-screen 0 1280x720x24 -nolisten tcp', *command]
    started = now()
    timeout = wall_timeout_seconds(request['max_ticks'], request['tick_rate'], startup_seconds=120)
    projector = work / 'tools/playtest-harness/src/expedition-debug-view.mjs'
    launcher = work / 'scripts/run-mushroom-java-survival.sh'
    with (job / 'launcher.log').open('x') as log:
        viewer = None
        try:
            if projector.is_file() and projector.name not in launcher.read_text():
                viewer = subprocess.Popen([manifest['node'], str(projector), '--benchmark-root', str(reports),
                                           str(timeout)], env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
            returncode, timed_out = wait_for_launcher(command, work, env, log, timeout)
        finally:
            if viewer is not None and viewer.poll() is None:
                viewer.terminate()
                viewer.wait(timeout=5)
    native = sorted(reports.glob('expedition-survival.*'))
    if len(native) > 1:
        raise ValueError('Linux benchmark returned multiple native reports')
    report = native[0] if native else job
    record_native_proof(report, request['pass'], returncode)
    outcome, category = classify(report, request['pass'], returncode, timed_out)
    finished = now()
    score = {**request, 'job': job_id, 'host': 'linux', 'platform': 'linux', 'started_at': started, 'finished_at': finished,
             'report': str(report.relative_to(job)), 'returncode': returncode, 'timed_out': timed_out,
             'outcome': outcome, 'category': category}
    with storage_lock(bench):
        # The collector can start reading native evidence as soon as scored.json exists,
        # so finish removing disposable workspaces before publishing the receipt.
        with suppress(OSError):
            discard_passed_world(bench, job, score)
        with suppress(OSError):
            discard_job_workspace(bench, job)
        write_json(job / 'scored.json', score)
    return score


def watched_report(job, report):
    if (job.is_symlink() or report is None or report.is_symlink() or not report.is_dir()
            or not LIVE_JOB.fullmatch(job.name) or not NATIVE_REPORT.fullmatch(report.name)):
        return None
    request = job / 'request.json'
    if request.is_symlink() or not request.is_file():
        return None
    options = read_json(request)
    if options.get('environment', {}).get('MUSHROOM_EXPEDITION_PRIVATE_RUN') == '1':
        return None
    if options.get('owner_live_view') is not True and options.get('owner_thought_view') is not True:
        return None
    return report


def owner_view(report):
    projection = report / 'debug-view.json'
    lines = []
    if not projection.is_symlink():
        try:
            with projection.open('rb') as stream:
                value = json.loads(stream.read(2049))
            if isinstance(value, list) and len(value) <= 5 and all(
                    isinstance(line, str) and len(line) <= 220 for line in value):
                lines = value
        except (OSError, ValueError):
            pass
    return {'lines': lines, 'frame_available': (report / 'live-view-enabled').is_file()}


def inspect_job(bench, job_id):
    job = bench / 'jobs' / job_id
    if not job.is_dir():
        return {'state': 'missing'}
    score = job / 'scored.json'
    if score.is_file():
        return {'state': 'scored', 'receipt': read_json(score)}
    result = subprocess.run(['systemctl', 'is-active', f'mushroom-qa-{job_id}.service'],
                            capture_output=True, text=True, check=False)
    state = result.stdout.strip()
    if state in ('active', 'activating'):
        report = next((job / 'reports').glob('expedition-survival.*'), None)
        marker = report / 'status' if report else None
        native = marker.read_text().strip() if marker and marker.is_file() else None
        view = watched_report(job, report) if native == 'ready' else None
        if view is None:
            return {'state': 'running', 'native': native}
        projection = owner_view(view)
        request = read_json(job / 'request.json')
        projection['frame_available'] = projection['frame_available'] and request.get('owner_live_view') is True
        return {'state': 'running', 'native': native, 'owner_view': projection}
    return {'state': 'staged' if not (job / 'launcher.log').exists() else 'interrupted'}


def owner_frame(bench, job_id):
    if not LIVE_JOB.fullmatch(job_id) or not inspect_job(bench, job_id).get('owner_view', {}).get('frame_available'):
        return None
    report = watched_report(bench / 'jobs' / job_id,
                            next((bench / 'jobs' / job_id / 'reports').glob('expedition-survival.*'), None))
    if report is None:
        return None
    # The remote runner uses the same native capture inbox as the Multiverse API.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-multiverse'))
    from live_views import capture_native_frame
    return capture_native_frame(report, timeout=1.4)


def stage_job(bench, job_id, request):
    with storage_lock(bench):
        if not linux_disk_has_room(bench) and not reclaim(bench):
            raise ValueError('Linux benchmark admission is paused at 85% disk usage')
        directory = bench / 'jobs' / job_id
        directory.mkdir(exist_ok=True)
        path = directory / 'request.json'
        if path.exists() and read_json(path) != request:
            raise ValueError('A different request already exists for this Linux job ID')
        if not path.exists():
            write_json(path, request)
        return inspect_job(bench, job_id)


def host_capacity(bench):
    available = next(int(line.split()[1]) * 1024 for line in Path('/proc/meminfo').read_text().splitlines()
                     if line.startswith('MemAvailable:'))
    active, starting = 0, 0
    native_jobs = []
    for job in (bench / 'jobs').glob('*'):
        if not JOB_ID.fullmatch(job.name) or (job / 'scored.json').is_file():
            continue
        status = inspect_job(bench, job.name)
        if status['state'] == 'running':
            native = status.get('native')
            if native in ('ready', 'resuming', 'held', 'victory'):
                active += 1
            else:
                starting += 1
            if LIVE_JOB.fullmatch(job.name):
                native_jobs.append({'job': job.name, 'native': native})
    volume = os.statvfs(bench)
    used_blocks = volume.f_blocks - volume.f_bfree
    disk = {'used_bytes': used_blocks * volume.f_frsize, 'available_bytes': volume.f_bavail * volume.f_frsize}
    return {'available_bytes': available, 'bench_active_count': active, 'starting_count': starting, 'disk': disk,
            'disk_admission': linux_disk_has_room(bench), 'native_jobs': sorted(native_jobs, key=lambda row: row['job'])}


def runtime_receipt(bench, revision):
    manifest = bench / 'runtime' / revision / 'runtime.json'
    if not manifest.is_file():
        return {}
    data = read_json(manifest)
    receipt = {'revision': data['revision'], 'runtime_sha256': sha256(manifest),
               'archive_sha256': data['archive_sha256'], 'bridge_sha256': data['bridge_sha256']}
    if digest := data.get('baritone_sha256'):
        receipt.update(baritone_sha256=digest, walk_driver='baritone')
    return receipt


def has_fixture(bench, key):
    # Protect a cache hit until stage_job publishes the next request under the same lock.
    with storage_lock(bench):
        directory = bench / 'fixtures' / key
        if directory.is_symlink() or not directory.is_dir():
            return False
        os.utime(directory, None)
        return True


def install_fixture(bench, key, stream):
    fixtures = bench / 'fixtures'
    fixtures.mkdir(exist_ok=True)
    destination = fixtures / key
    if has_fixture(bench, key):
        return
    if not linux_disk_has_room(bench) and not sweep(bench):
        raise ValueError('Linux benchmark admission is paused at 85% disk usage')
    with TemporaryDirectory(dir=fixtures, prefix='.incoming-') as incoming:
        temporary = Path(incoming)
        with tarfile.open(fileobj=stream, mode='r|') as archive:
            for entry in archive:
                name = Path(entry.name)
                if not (name.parts and not name.is_absolute() and '..' not in name.parts
                        and (name.parts[0] == 'world' or name.name in ('fixture.json', 'restore.json') and len(name.parts) == 1)
                        and (entry.isfile() or entry.isdir())):
                    raise ValueError('Unexpected Linux frozen fixture archive member')
                archive.extract(entry, temporary, filter='data')
        frozen = read_json(temporary / 'fixture.json')
        if (key != fixture_key(frozen['sha256_of_tar'], frozen['restore_sha256'])
                or sha256(temporary / 'restore.json') != frozen['restore_sha256']
                or tar_digest(temporary / 'world') != frozen['sha256_of_tar']):
            raise ValueError('Transferred Linux fixture fails the archived input digests')
        with storage_lock(bench):
            if not destination.exists():
                temporary.rename(destination)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bench', type=Path)
    parser.add_argument('operation', help='Run a job by ID, stage, inspect, or capacity')
    parser.add_argument('job', nargs='?')
    argv = parser.parse_args()
    bench = argv.bench.resolve()
    if argv.operation == 'capacity' and argv.job is None:
        print(json.dumps(host_capacity(bench)))
    elif argv.operation == 'runtime' and argv.job and REVISION.fullmatch(argv.job):
        print(json.dumps(runtime_receipt(bench, argv.job)))
    elif argv.operation == 'has-fixture' and argv.job and FIXTURE.fullmatch(argv.job):
        print(json.dumps(has_fixture(bench, argv.job)))
    elif argv.operation == 'install-fixture' and argv.job and FIXTURE.fullmatch(argv.job):
        install_fixture(bench, argv.job, sys.stdin.buffer)
    elif argv.operation == 'owner-frame' and argv.job and LIVE_JOB.fullmatch(argv.job):
        frame = owner_frame(bench, argv.job)
        if frame:
            sys.stdout.buffer.write(frame)
    elif argv.operation == 'release' and argv.job and JOB_ID.fullmatch(argv.job):
        with storage_lock(bench):
            print(json.dumps(release_verified(bench, argv.job, json.load(sys.stdin))))
    elif argv.operation in ('stage', 'inspect') and argv.job and JOB_ID.fullmatch(argv.job):
        result = (stage_job(bench, argv.job, json.load(sys.stdin)) if argv.operation == 'stage'
                  else inspect_job(bench, argv.job))
        print(json.dumps(result))
    elif argv.job is None:
        run_job(bench, argv.operation)
    else:
        parser.error('A Linux benchmark operation needs a valid job ID')
