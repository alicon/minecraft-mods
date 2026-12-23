#!/usr/bin/env python3
"""Control one opted-in private Bedrock QA session from the Mac."""

import argparse
from concurrent.futures import CancelledError
from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import shlex
import signal
import subprocess
import sys
import threading
import time
import uuid
from zipfile import ZIP_DEFLATED, ZipFile

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / 'tools/mushroom-bench'))
sys.path.insert(0, str(REPO / 'scripts'))
from bedrock_smoke import PINNED_BDS_ARCHIVE, PINNED_BDS_SHA256
from bench_mix import request_work
from fixtures import read_json, write_json
from worker import LinuxBenchmark, admit_workers

QA_HOME = Path.home() / 'Library/Application Support/MushroomQA'
SOURCES = ('scripts/bedrock_smoke.py', 'scripts/smoke-bedrock-headless.py', 'scripts/run-bedrock-teammate.py',
           'scripts/run-bedrock-teammate-job.sh', 'scripts/fixtures/mushroom-bedrock-interactive-teammate.js')
ACTIVE = {'starting', 'ready', 'stopping', 'helper finished'}
OWNER = re.compile(r'[A-Za-z0-9_](?:[A-Za-z0-9_ ]{0,18}[A-Za-z0-9_])?')
OBSERVED_WORLDS = {'Headless teammate session', 'Headless teammate lumber session'}
OBSERVED_TASKS = {'idle', 'follow', 'gather', 'deliver', 'awaiting_pickup', 'go_to'}
TEST_OWNER = 'PoppyGuest'
TEST_OWNER_ID = '47a9ed12-565a-47d7-8750-11d7c8283936'
BYSTANDER_ROLES = ('bystander', 'watcher-visitor')
GUEST_ROLES = ('walk', 'owner-first', 'owner-return', 'watcher-owner', 'watcher-return',
               'watcher-staging-owner', 'watcher-lumber-owner', 'watcher-supervised-owner') + BYSTANDER_ROLES
WATCHER_CHAT_MESSAGES = ("I'm ready to help.", 'Say Pickles, stop whenever you want me to wait.',
                         'Ask me to gather a log from the marked oak.')
STAGING_SPOT = {'x': 64.5, 'y': 101, 'z': 51.5}

REMOTE = r'''
set -eu
umask 077
scratch=$1
unit=$2
server=$3
server_sha=$4
bundle_sha=$5
runtime=$6
shift 6
mkdir -- "$scratch"
trap 'rm -rf -- "$scratch"' EXIT
cat > "$scratch/input.zip"
printf '%s  %s\n' "$bundle_sha" "$scratch/input.zip" "$server_sha" "$server" | sha256sum --check --status
python3 -m zipfile -e "$scratch/input.zip" "$scratch"
chmod u+x "$scratch/bedrock-visit"
rc=0
sudo -n systemd-run --quiet --wait --pipe --collect --unit="$unit" --working-directory="$scratch" \
    --property=PrivateNetwork=yes --property=NoNewPrivileges=yes --property=KillMode=mixed \
    --property="RuntimeMaxSec=$runtime" --property=TimeoutStopSec=35s \
    /bin/sh scripts/run-bedrock-teammate-job.sh "$(id -u)" "$(id -g)" "$server" "$scratch/mushroom.mcaddon" \
    --helper-bin "$scratch/bedrock-visit" --artifacts-dir "$scratch/artifacts" "$@" >&2 || rc=$?
if test -f "$scratch/artifacts/status.json"; then cat "$scratch/artifacts/status.json"; fi
exit "$rc"
'''

REMOTE_GUEST = r'''
set -eu
umask 077
scratch=$1
unit=$2
pid=$3
identity=$4
shift 4
if [ "$(systemctl show --property=PrivateNetwork --value "$unit")" != yes ] ||
   [ "$(systemctl show --property=MainPID --value "$unit")" != "$pid" ]; then
    printf '%s\n' 'The private Bedrock unit changed before the guest could join.' >&2
    exit 1
fi
cd "$scratch"
exec 9>"guest-$identity.lock"
if ! flock -n 9; then
    printf '%s\n' 'This test identity already has a guest client.' >&2
    exit 1
fi
config=$(mktemp -d "$scratch/guest-config.XXXXXX")
trap 'rm -rf -- "$config"' EXIT
sudo -n nsenter --net="/proc/$pid/ns/net" --setuid="$(id -u)" --setgid="$(id -g)" \
    /usr/bin/env "XDG_CONFIG_HOME=$config" /bin/sh -ceu '
    /usr/bin/python3 -B -c "import runpy, sys; sys.path.insert(0, \"scripts\"); runpy.run_path(\"scripts/run-bedrock-teammate.py\")[\"require_loopback_network\"]()"
    exec timeout 118s "$@"
' teammate-guest "$scratch/bedrock-visit" "$@"
'''

REMOTE_ACTION = r'''
import socket, sys

with socket.socket(socket.AF_UNIX) as client:
    client.settimeout(4)
    client.connect(sys.argv[1])
    client.sendall(sys.stdin.buffer.read(256))
    client.shutdown(socket.SHUT_WR)
    with client.makefile('r', encoding='utf-8') as reader:
        sys.stdout.write(reader.readline(512))
'''


def now():
    return datetime.now(timezone.utc).isoformat()


def worker_for(home):
    return LinuxBenchmark(read_json(home / 'dads-beast/pool-config.json')['linux_benchmark'])


def session_paths(run):
    if not isinstance(run, str) or not re.fullmatch('[a-f0-9]{32}', run):
        raise ValueError('Invalid private Bedrock session identity')
    return PurePosixPath(f'/tmp/mushroom-teammate-{run}'), f'mushroom-qa-teammate-{run}.service'


def paused(home):
    if (home / 'meta-supervisor/application-paused').exists():
        return True
    try:
        marker = (home / 'background-bedrock/paused').read_text().partition('\n')[0]
    except FileNotFoundError:
        return False
    return marker != 'mushroom-qa-steward'


@contextmanager
def one_session(directory):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / 'session.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError('A private Bedrock teammate session already owns the job') from error
        yield lock


@contextmanager
def bedrock_lane(home, cancelled, seconds):
    with (home / 'background-bedrock/runner.lock').open('a') as lock:
        deadline = time.monotonic() + seconds
        while not cancelled():
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise TimeoutError('The Background Bedrock runner did not become free')
                time.sleep(0.5)
            else:
                yield lock
                return
        raise CancelledError('The operator stopped or paused the session before admission')


@contextmanager
def admit_session(home, publish, cancelled, seconds):
    pool = home / 'dads-beast'
    deadline = time.monotonic() + seconds
    while not cancelled():
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('No ordinary Linux seat admitted the private Bedrock session')
        with ExitStack() as stack:
            try:
                lane = stack.enter_context(bedrock_lane(home, cancelled, min(5, remaining)))
                with request_work(pool, 'linux', 'exploration'):
                    (_, seat), = admit_workers(pool, 1, min(8, remaining), 'linux', defer_to_gate=True,
                                               work_type='exploration', cancelled=cancelled)
                stack.enter_context(seat)
            except TimeoutError as error:
                publish('starting', str(error))
            else:
                yield lane, seat
                return
        time.sleep(2)
    raise CancelledError('The operator stopped or paused the session before admission')


def remote_state(worker, run, filename='status.json'):
    scratch, _ = session_paths(run)
    data = worker.command('/bin/sh', '-c', 'if test -f "$1"; then cat "$1"; fi', 'teammate-status',
                          scratch / 'artifacts' / filename, timeout=6)
    return json.loads(data) if data else {}


def remote_active(worker, run):
    _, unit = session_paths(run)
    state = worker.command('systemctl', 'show', '--property=ActiveState', '--value', unit, timeout=6).decode().strip()
    return state in {'activating', 'active', 'reloading', 'deactivating'}


def stop_remote(worker, run):
    _, unit = session_paths(run)
    if remote_active(worker, run):
        worker.command('sudo', '-n', 'systemctl', 'kill', '--signal=SIGTERM', '--kill-whom=main', unit, timeout=8)
        return True
    return False


def approved_asset(archive, source, name, expected):
    digest = hashlib.sha256()
    with source.open('rb') as incoming, archive.open(name, 'w') as outgoing:
        for block in iter(lambda: incoming.read(1024 * 1024), b''):
            outgoing.write(block)
            digest.update(block)
    if expected is not None and digest.hexdigest() != expected:
        raise RuntimeError(f'The approved {name} changed before it was packaged. Review and approve it again.')


def make_bundle(path, helper, addon, helper_sha=None, addon_sha=None):
    with ZipFile(path, 'w', compression=ZIP_DEFLATED) as archive:
        for source in SOURCES:
            archive.write(REPO / source, source)
        approved_asset(archive, helper, 'bedrock-visit', helper_sha)
        approved_asset(archive, addon, 'mushroom.mcaddon', addon_sha)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def stop_supervised_watch(process):
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=2)
    except ProcessLookupError:
        process.wait()
    except subprocess.TimeoutExpired:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()


def start_supervised_watch(stack, args, run, evidence):
    output = stack.enter_context((evidence / 'watcher.jsonl').open('w'))
    errors = stack.enter_context((evidence / 'watcher.stderr').open('w'))
    script = REPO / 'tools/mushroom-watcher/bedrock_session.py'
    command = [sys.executable, '-B', str(script), '--qa-home', str(args.qa_home), '--session-dir', str(evidence.parent),
               '--run', run, '--seconds', str(args.seconds)]
    process = subprocess.Popen(command, stdout=output, stderr=errors, start_new_session=True)
    stack.callback(stop_supervised_watch, process)
    return process


def run_remote(worker, base, args, evidence, locks, publish, cancelled):
    scratch, unit = session_paths(base['run'])
    bundle = evidence / 'input.zip'
    digest = make_bundle(bundle, args.helper, args.addon, args.helper_sha256, args.addon_sha256)
    archive = worker.root / 'bedrock-rejoin' / PINNED_BDS_ARCHIVE
    remote = ['bash', '-c', REMOTE, 'private-bedrock-teammate', scratch, unit, archive, PINNED_BDS_SHA256, digest,
              args.seconds + 60, '--owner', args.owner, '--owner-id', args.owner_id, '--seconds', args.seconds]
    if args.lumber:
        remote.append('--lumber')
    if args.observe:
        remote.append('--observe')
    if args.watcher_actions:
        remote.append('--watcher-actions')
    if args.supervise:
        remote.append('--supervised')
    receipt = evidence / 'native-status.json'
    with bundle.open('rb') as payload, receipt.open('wb') as output, (evidence / 'server.log').open('wb') as log:
        if cancelled() or paused(args.qa_home):
            raise CancelledError('The operator stopped or paused the session before launch')
        with subprocess.Popen([*worker.ssh, shlex.join(map(str, remote))], stdin=payload, stdout=output, stderr=log,
                              pass_fds=tuple(lock.fileno() for lock in locks)) as process, ExitStack() as children:
            signalled = False
            watcher = None
            watcher_start_failed = False
            while process.poll() is None:
                try:
                    native = remote_state(worker, base['run'])
                    if cancelled() and not signalled:
                        publish('stopping', 'Waiting for the private Bedrock server to stop')
                        if native and native.get('owner_uuid') == base['owner_uuid']:
                            signalled = stop_remote(worker, base['run'])
                    if (not cancelled() and native.get('status') in ACTIVE and native.get('owner_uuid') == base['owner_uuid']
                            and native.get('owner') == base['owner']):
                        details = {'port': native.get('port')}
                        if args.supervise:
                            if watcher_start_failed or (watcher is not None and watcher.poll() not in (None, 0)):
                                details['watcher'] = 'failed'
                            elif watcher is not None:
                                details['watcher'] = 'running' if watcher.poll() is None else 'finished'
                            else:
                                details['watcher'] = 'starting'
                        publish(native['status'], native['reason'], **details)
                        if args.observe and native['status'] == 'ready':
                            observation = remote_state(worker, base['run'], 'observation.json')
                            if observation.get('world') == native.get('world'):
                                write_json(evidence / 'observation.json', observation)
                                if args.supervise and native.get('supervised') is True and watcher is None and not watcher_start_failed:
                                    try:
                                        watcher = start_supervised_watch(children, args, base['run'], evidence)
                                    except OSError as error:
                                        watcher_start_failed = True
                                        (evidence / 'watcher.stderr').write_text(f'{error}\n')
                except (ValueError, OSError, subprocess.SubprocessError):
                    # SSH can briefly fail while the bounded worker unit still owns its network.
                    pass
                time.sleep(1)
    native = read_json(receipt) if receipt.stat().st_size else {}
    if process.returncode == 0 and native.get('status') == 'stopped' and 'Quit correctly' in (evidence / 'server.log').read_text(errors='replace'):
        return publish('stopped', native['reason'], port=native['port'])
    raise RuntimeError(f"The private worker did not verify clean shutdown. See {evidence / 'server.log'}")


def start(args, directory):
    home = args.qa_home
    coordinator = home / 'bedrock-teammate'
    if paused(home):
        raise RuntimeError('Resume the paused QA loop or Background Bedrock runner before starting')
    worker = worker_for(home)
    with one_session(coordinator) as session_lock:
        previous = status(coordinator)
        if previous.get('status') in ACTIVE | {'failed'} and remote_active(worker, previous['run']):
            raise RuntimeError('The previous private Bedrock session is still active. Stop it first')
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        run = uuid.uuid4().hex
        evidence = directory / run
        evidence.mkdir(mode=0o700)
        base = {'run': run, 'owner': args.owner, 'owner_uuid': str(args.owner_id), 'lumber': args.lumber, 'observe': args.observe,
                'watcher_actions': args.watcher_actions, 'supervised': args.supervise,
                'pid': os.getpid(), 'evidence': str(evidence), 'started_at': now()}
        interrupted = threading.Event()
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda *_: interrupted.set())

        def cancelled():
            return interrupted.is_set() or (evidence / 'stop').exists()

        def publish(state, reason, **details):
            value = {**base, 'status': state, 'reason': reason, 'observed_at': now(), **details}
            write_json(coordinator / 'status.json', value)
            if directory != coordinator:
                write_json(directory / 'status.json', value)
            return value

        publish('starting', 'Waiting for the Background Bedrock runner')
        if sys.platform == 'darwin':
            subprocess.Popen(['/usr/bin/caffeinate', '-is', '-w', str(os.getpid())])
        try:
            with admit_session(home, publish, lambda: cancelled() or paused(home), args.admission_seconds) as (lane, seat):
                try:
                    return run_remote(worker, base, args, evidence, (session_lock, lane, seat), publish, cancelled)
                finally:
                    (evidence / 'input.zip').unlink(missing_ok=True)
        except CancelledError as error:
            return publish('stopped', str(error))
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
            publish('failed', str(error))
            raise


def status(directory):
    path = directory / 'status.json'
    return read_json(path) if path.is_file() else {'status': 'idle'}


def watcher_position(value):
    if isinstance(value, dict) and all(type(value.get(axis)) in (int, float) and math.isfinite(value[axis]) for axis in 'xyz'):
        return {axis: value[axis] for axis in 'xyz'}
    raise ValueError('Invalid position in the private teammate observation')


def observe(home, directory, checked_at=None):
    current = status(directory)
    active = status(home / 'bedrock-teammate')
    unavailable = {'available': False, 'capabilities': [], 'reason': 'No fresh observation for an opted-in private session'}
    if (current.get('status') != 'ready' or active.get('status') != 'ready' or not active.get('observe')
            or current.get('run') != active.get('run')):
        return unavailable
    try:
        run = active['run']
        session_paths(run)
        evidence = Path(active['evidence'])
        if evidence.name != run:
            return unavailable
        native = read_json(evidence / 'observation.json')
        if (type(native.get('schema')) is not int or native['schema'] != 1 or native.get('world') not in OBSERVED_WORLDS
                or native.get('task') not in OBSERVED_TASKS):
            return unavailable
        moment = datetime.fromisoformat(native['observed_at'].replace('Z', '+00:00'))
        age = ((checked_at or datetime.now(timezone.utc)) - moment).total_seconds()
        if not 0 <= age <= 8:
            return unavailable
        owner = native['owner']
        mushroom = native['mushroom']
        if type(owner['present']) is not bool or type(mushroom['visible']) is not bool or type(native['lumber']) is not bool:
            return unavailable
        actor = mushroom.get('original_actor_id')
        if (mushroom['visible'] or actor is not None) and (not isinstance(actor, str) or not re.fullmatch('-?[0-9]+', actor)):
            return unavailable
        owner_position = {'position': watcher_position(owner['position'])} if owner['present'] else {}
        capabilities = ['observe']
        if active.get('watcher_actions') is True and owner['present'] and native.get('watcher_chat') is True:
            capabilities.append('chat')
        action_tools = {'chat_messages': list(WATCHER_CHAT_MESSAGES)} if 'chat' in capabilities else {}
        if ('chat' in capabilities and not native['lumber'] and native.get('staging_spot') == STAGING_SPOT):
            capabilities.append('go_to')
            action_tools['staging_spot'] = STAGING_SPOT
        if 'chat' in capabilities and active.get('lumber') is True and native['lumber'] and native.get('gather_log') is True:
            capabilities.append('gather_log')
        if active.get('supervised') is True:
            action_tools['supervised'] = True
            request = native.get('wood_request')
            if (owner['present'] and isinstance(request, dict) and type(request.get('id')) is int and 0 < request['id'] <= 2**31 - 1
                    and request.get('phase') in {'requested', 'gathering', 'ready_for_owner', 'delivered', 'failed'}):
                action_tools['wood_request'] = {'id': request['id'], 'phase': request['phase']}
        return {'available': True, 'capabilities': capabilities, 'schema': 1, 'run': run,
                'observed_at': native['observed_at'], 'world': native['world'], 'task': native['task'], 'lumber': native['lumber'],
                'avatar': {'position': watcher_position(native['avatar']), 'source': 'client prediction corrected by BDS'},
                'owner': {'present': owner['present'], **owner_position},
                'mushroom': {'visible': mushroom['visible'], 'original_actor_id': actor}, **action_tools}
    except (AttributeError, KeyError, OSError, OverflowError, TypeError, ValueError):
        return unavailable


def ready_run(home, directory, run):
    selected = status(directory)
    active = status(home / 'bedrock-teammate')
    if (selected.get('run') != run or selected.get('status') != 'ready'
            or active.get('run') != run or active.get('status') != 'ready'):
        raise RuntimeError('Select the current ready private Bedrock session')
    evidence = Path(active.get('evidence', ''))
    if evidence.name != run:
        raise ValueError('Invalid private Bedrock session receipt')
    if paused(home) or (evidence / 'stop').exists():
        raise RuntimeError('The QA loop is paused or the private Bedrock session is stopping')
    return active


def watcher_action(home, directory, run, request):
    scratch, _unit = session_paths(run)
    active = ready_run(home, directory, run)
    if active.get('watcher_actions') is not True:
        raise RuntimeError('Watcher actions were not approved for this private Bedrock session')
    worker = worker_for(home)
    native = remote_state(worker, run)
    if (native.get('status') != 'ready' or native.get('watcher_actions') is not True
            or (native.get('supervised') is True) != (active.get('supervised') is True)
            or native.get('owner_uuid') != active.get('owner_uuid') or native.get('port') != active.get('port')):
        raise RuntimeError('The worker receipt does not match the approved watcher session')
    payload = json.dumps(request).encode()
    receipt = worker.command('/usr/bin/python3', '-c', REMOTE_ACTION, scratch / 'artifacts/watcher.sock',
                             payload=payload, timeout=8)
    return {'run': run, **json.loads(receipt)}


def watcher_chat(home, directory, run, message):
    if message not in WATCHER_CHAT_MESSAGES:
        raise ValueError('Choose an approved teammate message')
    return watcher_action(home, directory, run, {'message': message})


def watcher_move(home, directory, run, position):
    if position != STAGING_SPOT:
        raise ValueError('Choose only the marked staging spot')
    return watcher_action(home, directory, run, {'go_to': position})


def guest(home, directory, run, role):
    scratch, unit = session_paths(run)
    active = ready_run(home, directory, run)
    if active.get('owner') != TEST_OWNER or active.get('owner_uuid') != TEST_OWNER_ID:
        raise RuntimeError('The scripted guest requires the dedicated PoppyGuest test profile')
    if role not in GUEST_ROLES:
        raise ValueError('Select a supported private guest role')

    worker = worker_for(home)
    native = remote_state(worker, run)
    port, pid = native.get('port'), native.get('pid')
    world = 'Headless teammate lumber session' if active.get('lumber') else 'Headless teammate session'
    if (native.get('status') != 'ready' or native.get('world') != world or native.get('address') != '127.0.0.1'
            or native.get('owner') != TEST_OWNER or native.get('owner_uuid') != TEST_OWNER_ID
            or type(port) is not int or not 1 <= port <= 65535 or port != active.get('port')
            or type(pid) is not int or pid <= 1):
        raise RuntimeError('The worker receipt does not match the selected private Bedrock session')

    arguments = ['-bds-port', port]
    if role == 'walk':
        arguments += ['-guest', '-walk-forward', '-hold-open', '12s']
    else:
        arguments += ['-session-owner', TEST_OWNER, '-session-owner-id', TEST_OWNER_ID,
                      '-session-seconds', 110, '-session-probe', role]
        if active.get('lumber'):
            arguments.append('-session-lumber')
    identity = 'bystander' if role in BYSTANDER_ROLES else 'owner'
    result = worker.command('bash', '-c', REMOTE_GUEST, 'private-bedrock-guest', scratch, unit, pid, identity,
                            *arguments, stdin=subprocess.DEVNULL, timeout=128)
    return {'run': run, 'role': role, 'client': json.loads(result)}


def stop(home, directory, expected_run=None):
    current = status(directory)
    if expected_run is not None:
        session_paths(expected_run)
        if current.get('run') != expected_run:
            raise RuntimeError('The private Bedrock run changed. Refresh before stopping it.')
    if current['status'] not in ACTIVE | {'failed'} or 'run' not in current:
        return current
    session_paths(current['run'])
    if status(home / 'bedrock-teammate').get('run') != current['run']:
        raise RuntimeError('The selected receipt does not own the active Bedrock session')
    evidence = Path(current['evidence'])
    if evidence.name != current['run'] or type(current['pid']) is not int or current['pid'] <= 1:
        raise ValueError('Invalid private Bedrock session receipt')
    if current['status'] == 'failed' and not remote_active(worker_for(home), current['run']):
        return current
    (evidence / 'stop').touch()
    try:
        os.kill(current['pid'], 0)
    except ProcessLookupError:
        # The exact run receipt identifies the transient job even after its Mac supervisor exited.
        stop_remote(worker_for(home), current['run'])
    return {**current, 'status': 'stopping', 'reason': 'Cancellation requested for the private Bedrock session'}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    parser.add_argument('--session-dir', type=Path, help='Artifact and status directory for this Mac')
    actions = parser.add_subparsers(dest='action', required=True)
    launch = actions.add_parser('start', help='hold one admitted private session until it stops')
    launch.add_argument('--owner', required=True)
    launch.add_argument('--owner-id', type=uuid.UUID, required=True)
    launch.add_argument('--helper', type=Path, required=True, help='Linux bedrock-visit built from this source')
    launch.add_argument('--addon', type=Path, required=True)
    launch.add_argument('--helper-sha256', help='SHA-256 of the approved Linux helper')
    launch.add_argument('--addon-sha256', help='SHA-256 of the approved add-on')
    launch.add_argument('--lumber', action='store_true')
    launch.add_argument('--observe', action='store_true', help='publish read-only watcher observations for this private session')
    launch.add_argument('--watcher-actions', action='store_true', help='allow owner-authorized watcher chat in this private session')
    launch.add_argument('--supervise', action='store_true', help='start the offline watcher for owner-directed wood gathering')
    launch.add_argument('--seconds', type=int, default=900)
    launch.add_argument('--admission-seconds', type=int, default=180, help='ordinary Linux seat wait, 30 to 900 seconds')
    actions.add_parser('status')
    actions.add_parser('observe')
    chat = actions.add_parser('chat', help='send an approved owner-authorized teammate message')
    chat.add_argument('--run', required=True)
    chat.add_argument('--message', required=True, choices=WATCHER_CHAT_MESSAGES)
    move = actions.add_parser('go-to', help='send the teammate to the marked staging spot')
    move.add_argument('--run', required=True)
    for axis in 'xyz':
        move.add_argument(f'--{axis}', required=True, type=float)
    gather = actions.add_parser('gather-log', help='ask the idle teammate to gather the marked QA oak')
    gather.add_argument('--run', required=True)
    gather.add_argument('--intent', type=int, default=0, help='Bind the action to this current native owner request')
    join = actions.add_parser('guest', help='join the current private run with a scripted QA client')
    join.add_argument('--run', required=True)
    join.add_argument('--role', choices=GUEST_ROLES, default='walk')
    actions.add_parser('stop').add_argument('--run', help='Stop only this private session receipt')
    args = parser.parse_args(argv)
    args.qa_home = args.qa_home.resolve()
    directory = args.session_dir.resolve() if args.session_dir else args.qa_home / 'bedrock-teammate'
    try:
        if args.action == 'start':
            if args.supervise:
                args.lumber = args.observe = args.watcher_actions = True
            if (not OWNER.fullmatch(args.owner) or args.owner.casefold() == 'picklesbot' or not args.owner_id.int
                    or not 30 <= args.seconds <= 1200 or not args.helper.is_file() or not args.addon.is_file()):
                parser.error('Supply a distinct QA owner and UUID, the Linux client and add-on files, and 30–1200 seconds')
            if not 30 <= args.admission_seconds <= 900:
                parser.error('Allow 30–900 seconds for ordinary admission')
            if args.watcher_actions and (not args.observe or args.owner != TEST_OWNER or str(args.owner_id) != TEST_OWNER_ID):
                parser.error('Watcher actions require --observe and the dedicated PoppyGuest test profile')
            digests = (args.helper_sha256, args.addon_sha256)
            if args.supervise and any(digest is None for digest in digests):
                parser.error('Supervised watching requires both approved asset SHA-256 digests')
            if any(digest is not None for digest in digests) and any(
                not isinstance(digest, str) or not re.fullmatch('[a-f0-9]{64}', digest) for digest in digests
            ):
                parser.error('Provide both approved asset SHA-256 digests together')
            result = start(args, directory)
        elif args.action == 'stop':
            result = stop(args.qa_home, directory, args.run)
        elif args.action == 'observe':
            result = observe(args.qa_home, directory)
        elif args.action == 'guest':
            result = guest(args.qa_home, directory, args.run, args.role)
        elif args.action == 'chat':
            result = watcher_chat(args.qa_home, directory, args.run, args.message)
        elif args.action == 'go-to':
            result = watcher_move(args.qa_home, directory, args.run, {axis: getattr(args, axis) for axis in 'xyz'})
        elif args.action == 'gather-log':
            if not 0 <= args.intent <= 2**31 - 1:
                parser.error('Supply a valid native owner request identity')
            result = watcher_action(args.qa_home, directory, args.run, {'gather_log': True, 'intent': args.intent})
        else:
            result = status(directory)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        parser.exit(1, f'{error}\n')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
