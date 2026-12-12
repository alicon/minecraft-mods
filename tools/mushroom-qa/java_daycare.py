#!/usr/bin/env python3
"""Run a pinned two-client Java guest rejoin assignment under the QA application."""

import argparse
from contextlib import ExitStack
import fcntl
import hashlib
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import time
import uuid

from control import APPLICATION_PAUSE
import mission
from supervisor import QA_HOME, read_json, write_json

PLATFORM = 'Mac · Java'
CASE = 'guest-rejoin'
PORT = 57341
OWNER_READY = 'Daycare owner client is waiting for the disposable server'
READY = 'Daycare ready for DaycareGuest at 127.0.0.1:57341'
PROOF = re.compile(
    r'Daycare guest rejoin passed: dog=([a-f0-9-]{36}) owner=([a-f0-9-]{36}) '
    r'guest=([a-f0-9-]{36}) route=loopback-dedicated-server'
)
WALK_TIMING = re.compile(r'Daycare verified walk duration: dog=([a-f0-9-]{36}) elapsedNs=([0-9]{1,12})\s*$',
                         re.MULTILINE)
TASK = ':mushroom-the-yorkie:runClientGameTest'
VERSION = '1.21.11'
RUNTIME_SECONDS = 600


def pinned_workspace(path, revision):
    for args, expected in ((['rev-parse', 'HEAD'], revision), (['status', '--porcelain', '--untracked-files=no'], '')):
        result = subprocess.run(['/usr/bin/git', '-C', str(path), *args], text=True,
                                capture_output=True, timeout=15)
        if result.returncode or result.stdout.strip() != expected:
            return False
    return True


def port_owned():
    with socket.socket() as port:
        port.settimeout(2)
        return port.connect_ex(('127.0.0.1', PORT)) == 0


def log_text(path):
    try:
        return path.read_text(errors='replace')
    except FileNotFoundError:
        return ''


def verified_cupcake(output, dog, owner, guest):
    markers = re.findall(r'^Cupcake (?:water crossing|chase reopened:).*$', output, re.M)
    if len(markers) != 5:
        return {}
    last = re.fullmatch(r'Cupcake chase reopened: dog=([a-f0-9-]{36}) owner=([a-f0-9-]{36}) '
                        r'guest=([a-f0-9-]{36}) sheep=([a-f0-9-]{36}) crossings=4', markers[-1])
    if not last or last.groups()[:3] != (dog, owner, guest) or len(set(last.groups())) != 4:
        return {}
    sheep = last[4]
    if markers[:4] != [f'Cupcake water crossing {i} dog={dog} sheep={sheep}' for i in range(1, 5)]:
        return {}
    return dict(cupcake=sheep, water_crossings=4, reopened=True)


def verified_walk_timing(output, dog):
    records = WALK_TIMING.findall(output)
    if len(records) != 1 or records[0][0] != dog:
        return {}
    nanoseconds = int(records[0][1])
    if not 0 < nanoseconds <= RUNTIME_SECONDS * 1_000_000_000:
        return {}
    seconds = round(nanoseconds / 1_000_000_000, 3)
    return {'verified_gameplay_seconds': seconds, 'longest_verified_play_seconds': seconds}


def start_client(checkout, log, env, leases, owner=False):
    command = ['./gradlew', '--no-daemon', '--offline', '--max-workers=2', TASK, f'-Ptarget_minecraft_version={VERSION}',
               '-Pclient_game_tests']
    if owner:
        command.append('-Pyorkie_daycare_owner_test')
    with log.open('xb') as out:
        return subprocess.Popen(command, cwd=checkout, env=env, stdout=out, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, start_new_session=True, pass_fds=tuple(lease.fileno() for lease in leases))


def terminate(process):
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        process.wait(timeout=12)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait(timeout=8)


def run_clients(root, config, leases):
    env = dict(os.environ, JAVA_HOME=config['java_home'], MUSHROOM_DAYCARE_ACTIVE_OWNER='1',
               MUSHROOM_DAYCARE_GUEST_REJOIN='1', MUSHROOM_DAYCARE_SOAK_SECONDS='0',
               MUSHROOM_DAYCARE_CUPCAKE='1' if config.get('cupcake') is True else '0')
    # Two rendered clients and the integrated dedicated server share the host
    # with the normal QA fleet. Let each JVM size its pools for that allocation.
    env['JAVA_TOOL_OPTIONS'] = (env.get('JAVA_TOOL_OPTIONS', '') + ' -XX:ActiveProcessorCount=4').strip()
    guest_log, owner_log = root / 'guest.log', root / 'owner.log'
    children = []
    guest = owner = None
    deadline = time.monotonic() + RUNTIME_SECONDS
    def ready(process, log, marker, peer=None):
        while process.poll() is None and (peer is None or peer.poll() is None) and time.monotonic() < deadline:
            if marker in log_text(log):
                return True
            time.sleep(0.5)
        return False

    try:
        ready_signal = root / 'server-ready'
        env['MUSHROOM_DAYCARE_SERVER_READY'] = str(ready_signal)
        owner = start_client(config['owner_checkout'], owner_log, env, leases, owner=True)
        children.append(owner)
        if not ready(owner, owner_log, OWNER_READY):
            return 'blocked', 'The owner client did not become ready to join the disposable server.', {}
        guest = start_client(config['guest_checkout'], guest_log, env, leases)
        children.append(guest)
        if not ready(guest, guest_log, READY, peer=owner):
            return 'blocked', 'The owner or guest stopped before the disposable server was ready.', {
                'failure_kind': 'client or fixture',
            }
        ready_signal.touch(exist_ok=False)
        guest.wait(timeout=max(0.01, deadline - time.monotonic()))
        if guest.returncode:
            terminate(owner)
        else:
            owner.wait(timeout=max(0.01, deadline - time.monotonic()))
        guest_output, owner_output = log_text(guest_log), log_text(owner_log)
        markers = PROOF.findall(guest_output)
        if (guest.returncode, owner.returncode) == (0, 0) and len(markers) == 1:
            dog, dog_owner, guest_id = markers[0]
            if dog_owner != guest_id and 'Daycare owner rejoin passed' in guest_output:
                extra = {}
                if config.get('cupcake') is True:
                    extra = verified_cupcake(guest_output, dog, dog_owner, guest_id)
                    if not extra:
                        return 'blocked', 'Missing the Cupcake crossings or saved family after restart.', {}
                return 'passed', 'Both Java clients exited successfully after native owner and guest rejoin.', {
                    **extra,
                    'original_dog': dog, 'owner': dog_owner, 'guest': guest_id,
                    **verified_walk_timing(guest_output, dog),
                }
        if ('DaycareGuest did not join the disposable server' in guest_output
                or 'Daycare owner did not send native ready input' in guest_output):
            return 'blocked', 'The owner client did not join and send its native ready input in time.', {
                'failure_kind': 'fixture setup',
            }
        if 'server will forcibly shutdown' in guest_output:
            return 'blocked', 'The Java server watchdog interrupted the native fixture.', {
                'failure_kind': 'server runtime',
            }
        if 'AssertionError' in guest_output:
            return 'failed', 'The guest fixture reported a native daycare assertion failure.', {
                'failure_kind': 'native assertion',
            }
        return 'blocked', 'The paired Java clients exited without the required rejoin proof.', {
            'failure_kind': 'client or fixture',
        }
    except (OSError, subprocess.TimeoutExpired) as error:
        return 'blocked', f'Paired Java fixture stopped with {type(error).__name__}.', {}
    finally:
        for process in reversed(children):
            terminate(process)


def preserve_client_evidence(root, config, started_at):
    evidence = {}
    for role in ('guest', 'owner'):
        paths = [root / f'{role}.log']
        screenshots = Path(config[f'{role}_checkout']) / (
            'mods/mushroom-the-yorkie/build/run/clientGameTest/screenshots')
        for image in [*screenshots.glob('*daycare*.png'), *screenshots.glob('*cupcake*.png')]:
            if image.stat().st_mtime < started_at:
                continue
            destination = root / f'{role}-{image.name}'
            shutil.copyfile(image, destination)
            paths.append(destination)
        evidence[role] = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in paths if path.is_file()}
    return evidence


def read_receipt(root, run, job, scenario):
    if Path(run).name != run or scenario != CASE:
        return None
    path = root / run / 'receipt.json'
    result = read_json(path)
    if (result.get('run'), result.get('job_id'), result.get('disposable')) != (run, job, True):
        return None
    if result.get('status') not in ('passed', 'failed', 'blocked'):
        return None
    return dict(result, path=str(path), sha256=hashlib.sha256(path.read_bytes()).hexdigest())


def tick(home):
    config = read_json(home / 'meta-supervisor/config.json').get('java_daycare')
    if not isinstance(config, dict):
        return
    root = home / 'java-daycare'
    root.mkdir(mode=0o700, exist_ok=True)

    def status(state, reason):
        write_json(root / 'status.json', {'state': state, 'reason': reason, 'observed': time.time()})

    with ExitStack() as resources:
        lease = resources.enter_context((root / 'runner.lock').open('a'))
        leases = [lease]
        try:
            fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        if port_owned():
            status('deferred', 'The dedicated Java fixture port is busy.')
            return
        def recover():
            mission.recover_attempts(home, PLATFORM, lambda *keys: read_receipt(root, *keys), time.time())
        recover()
        pool = read_json(home / 'dads-beast/pool-state.json').get('mac', {})
        if pool.get('avail_gib', 0) < 6 or pool.get('memory_pressure', 5) >= 4:
            status('deferred', 'Waiting for Mac capacity for two native Java clients.')
            return
        if any((home / path).exists() for path in (APPLICATION_PAUSE, 'dads-beast/paused')):
            status('paused', 'The operator paused Java QA dispatch.')
            return
        revision = config.get('revision', '')
        if not re.fullmatch(r'[a-f0-9]{40}', revision):
            status('blocked', 'The native Java fixture needs a pinned revision.')
            return
        guest = Path(config.get('guest_checkout', '')).resolve()
        owner = Path(config.get('owner_checkout', '')).resolve()
        if (guest == owner or not (Path(config.get('java_home', '')) / 'bin/java').is_file()
                or not all(pinned_workspace(path, revision) for path in (guest, owner))):
            status('blocked', 'The two pinned client checkouts or JDK are unavailable to the application.')
            return
        retail = home / 'mac-bedrock'
        if retail.is_dir():
            retail_lease = resources.enter_context((retail / 'runner.lock').open('a'))
            try:
                fcntl.flock(retail_lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                status('deferred', 'The retail Bedrock runner is using the Mac for a native test.')
                return
            leases.append(retail_lease)
        attempt = mission.claim_attempt(home, PLATFORM, {CASE: RUNTIME_SECONDS + 30},
                                        lambda _: 'daycare-' + uuid.uuid4().hex, time.time())
        if not attempt:
            status('ready', 'Waiting for a guest rejoin assignment that fits the remaining window.')
            return
        status('running', attempt['run'])
        directory = root / attempt['run']
        directory.mkdir(mode=0o700)
        started = time.monotonic()
        started_at = time.time()
        status_name, reason, proof = run_clients(directory, config, leases)
        write_json(directory / 'receipt.json', {
            **attempt, **proof, 'status': status_name, 'reason': reason, 'disposable': True,
            'revision': revision, 'client_version': VERSION, 'platform': PLATFORM,
            'input': 'Fabric native client GameTest keyboard and Use bindings',
            'route': 'Two separate Java clients on a loopback dedicated test server',
            'save_lineage': attempt['run'], 'elapsed_seconds': round(time.monotonic() - started, 2),
            'guest_log': str(directory / 'guest.log'), 'owner_log': str(directory / 'owner.log'),
            'client_evidence': preserve_client_evidence(directory, config, started_at),
        })
        recover()
        status(status_name, reason)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    args = parser.parse_args()
    tick(args.qa_home)


if __name__ == '__main__':
    main()
