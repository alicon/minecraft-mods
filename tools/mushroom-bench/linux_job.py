"""Run one native benchmark job using the pinned Linux client runtime."""

import argparse
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess

from fixtures import now, prepare_restore, read_json, sha256, write_json
from linux_client import RUN_DIRECTORY
from linux_storage import discard_job_workspace, linux_disk_has_room, storage_lock
from results import classify, record_native_proof, wall_timeout_seconds


JOB_ID = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9-]{0,79}')
REVISION = re.compile(r'[a-f0-9]{40}')


def stage_workspace(bench, job, revision):
    source = bench / 'runtime' / revision / 'source'
    work = job / 'work'
    work.mkdir()
    launcher = Path('scripts/run-mushroom-java-survival.sh')
    (work / launcher.parent).mkdir()
    shutil.copyfile(source / launcher, work / launcher)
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
    return work, client


def wait_for_launcher(command, work, env, log, timeout):
    with subprocess.Popen(command, cwd=work, env=env, stdin=subprocess.DEVNULL, stdout=log,
                          stderr=subprocess.STDOUT, start_new_session=True) as process:
        try:
            return process.wait(timeout=timeout), False
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGTERM)
            try:
                return process.wait(timeout=45), True
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                return process.wait(), True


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
        if not linux_disk_has_room(bench):
            raise ValueError('Linux benchmark admission is paused at 85% disk usage')
        work, client = stage_workspace(bench, job, revision)
    reports = job / 'reports'
    env = {
        **os.environ, **request.get('environment', {}),
        'MUSHROOM_LINUX_MANIFEST': str(runtime), 'MUSHROOM_LINUX_RUNNER': str(client),
        'MUSHROOM_LINUX_HEAP_MIB': str(request['heap_mib']),
        'MUSHROOM_EXPEDITION_REVISION': revision, 'MUSHROOM_EXPEDITION_REPORT_ROOT': str(reports),
        'MUSHROOM_EXPEDITION_NODE': manifest['node'], 'MUSHROOM_EXPEDITION_POLICY': 'rules',
        'MUSHROOM_EXPEDITION_STAGE': request['stage'], 'MUSHROOM_EXPEDITION_SEED': str(request['seed']),
        'MUSHROOM_EXPEDITION_TICK_RATE': str(request['tick_rate']), 'MUSHROOM_EXPEDITION_SPAWN_RADIUS': '0',
        'MUSHROOM_EXPEDITION_CLIENT_FPS': str(request['fps_cap']), 'MUSHROOM_EXPEDITION_CHAT_DEBUG': '0',
        'MUSHROOM_EXPEDITION_HUD_DEBUG': '0', 'MUSHROOM_EXPEDITION_LIVE_VIEW': '0',
    }
    if request.get('fixture_sha256'):
        fixture = bench / 'fixtures' / request['fixture_sha256']
        frozen = read_json(fixture / 'fixture.json')
        if frozen['sha256_of_tar'] != request['fixture_sha256'] or frozen['restore_sha256'] != request['restore_sha256']:
            raise ValueError('The Linux frozen fixture differs from the admitted inputs')
        restore = prepare_restore(fixture, job)
        env.update(MUSHROOM_EXPEDITION_RESTORE_MANIFEST=str(restore),
                   MUSHROOM_EXPEDITION_CHECKPOINTS='1', MUSHROOM_EXPEDITION_CHECKPOINT_CHILD='1')
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        env['MUSHROOM_EXPEDITION_BRIDGE_PORT'] = str(probe.getsockname()[1])
    command = ['/bin/sh', 'scripts/run-mushroom-java-survival.sh', manifest['bridge']]
    if display == 'xvfb':
        command = ['/usr/bin/xvfb-run', '-a', '-s', '-screen 0 1280x720x24 -nolisten tcp', *command]
    started = now()
    timeout = wall_timeout_seconds(request['max_ticks'], request['tick_rate'], startup_seconds=120)
    with (job / 'launcher.log').open('x') as log:
        returncode, timed_out = wait_for_launcher(command, work, env, log, timeout)
    native = sorted(reports.glob('expedition-survival.*'))
    if len(native) > 1:
        raise ValueError('Linux benchmark returned multiple native reports')
    report = native[0] if native else job
    record_native_proof(report, request['pass'], returncode)
    outcome, category = classify(report, request['pass'], returncode, timed_out)
    finished = now()
    score = {**request, 'job': job_id, 'host': 'linux', 'started_at': started, 'finished_at': finished,
             'report': str(report.relative_to(job)), 'returncode': returncode, 'timed_out': timed_out,
             'outcome': outcome, 'category': category}
    write_json(job / 'scored.json', score)
    with storage_lock(bench):
        discard_job_workspace(bench, job)
    return score


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bench', type=Path)
    parser.add_argument('job')
    argv = parser.parse_args()
    run_job(argv.bench.resolve(), argv.job)
