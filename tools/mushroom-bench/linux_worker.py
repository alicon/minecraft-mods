"""Submit and collect a Linux trial through the pool's native benchmark lease."""

import hashlib
from pathlib import Path
import tarfile
import tempfile
import time

from fixtures import read_json, write_json
from linux_job import fixture_key
from results import read_log, violation_counts, wall_timeout_seconds
from worker import LinuxBenchmark


def fetch_report(worker, job_id, root):
    with tempfile.TemporaryFile() as payload:
        worker.command('tar', '-cf', '-', '--exclude=fixture-world', '--exclude=work', '--exclude=session.lock',
                       '-C', worker.root / 'jobs' / job_id, '.', stdout=payload, timeout=120)
        payload.seek(0)
        with tarfile.open(fileobj=payload) as archive:
            for member in archive.getmembers():
                path = Path(member.name)
                if path.is_absolute() or '..' in path.parts or not (member.isfile() or member.isdir()):
                    raise ValueError('The Linux report contains an unexpected archive member')
            archive.extractall(root)


def launch_linux_trial(pool, archive_digest, bridge_digest, revision, root, segment, case, slot, tick_rate, stop,
                       *, settings=None):
    if settings is None:
        settings = read_json(pool / 'pool-config.json')['linux_benchmark']
    worker = LinuxBenchmark(settings)
    runtime = worker.worker('runtime', revision)
    if (runtime.get('revision') != revision or runtime.get('archive_sha256') != archive_digest
            or runtime.get('bridge_sha256') != bridge_digest):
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
        'max_ticks': segment['max_ticks'], 'pass': segment['pass'], 'tick_rate': tick_rate,
        'environment': segment.get('environment', {}), 'origin': segment['start']['origin'],
        'fixture_sha256': manifest.get('sha256_of_tar'), 'restore_sha256': manifest.get('restore_sha256'),
    }
    job_id = 'linux-' + hashlib.sha256(str(root).encode()).hexdigest()[:24]
    unit = f'mushroom-qa-{job_id}.service'
    root.mkdir(parents=True, exist_ok=False)
    write_json(root / 'linux-job.json', {'job': job_id, 'slot': slot, 'request': request})
    state = worker.worker('stage', job_id, inputs=request)
    if state['state'] == 'staged':
        environment = []
        if settings['display'] == 'nvidia':
            environment = [f"--setenv=DISPLAY={settings['display_name']}", f"--setenv=XAUTHORITY={settings['xauthority']}"]
        worker.command('sudo', '-n', 'systemd-run', '--quiet', '--collect', f'--unit={unit}',
                       f'--uid={worker.user}', '--property=UMask=0077', '--property=KillMode=control-group',
                       *environment, '/usr/bin/python3', '-B', worker.runner, worker.root, job_id)
    return collect_linux_trial(worker, job_id, request, root, stop)


def collect_linux_trial(worker, job_id, request, root, stop):
    unit = f'mushroom-qa-{job_id}.service'
    deadline = time.monotonic() + wall_timeout_seconds(request['max_ticks'], request['tick_rate'], startup_seconds=185)
    state = worker.worker('inspect', job_id)
    while state['state'] not in ('scored', 'interrupted') and time.monotonic() < deadline and not stop.is_set():
        state = worker.worker('inspect', job_id)
        if state['state'] in ('scored', 'interrupted'):
            break
        stop.wait(3)
    if state['state'] != 'scored':
        worker.command('sudo', '-n', 'systemctl', 'stop', unit, timeout=60)
        state = worker.worker('inspect', job_id)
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
    if (result['outcome'] != 'fail-harness'
            and read_log(local, 'source-build.txt').strip() != f"Revision {request['revision']}"):
        raise ValueError('Linux benchmark receipt is missing exact native source evidence')
    return {**result, 'report': str(local), 'mushroom_violations': violation_counts(local),
            'player_violations': violation_counts(local, subject='player')}


def recover_linux_trial(pool, root, stop):
    identity = read_json(root / 'linux-job.json')
    worker = LinuxBenchmark(read_json(pool / 'pool-config.json')['linux_benchmark'])
    return collect_linux_trial(worker, identity['job'], identity['request'], root, stop)
