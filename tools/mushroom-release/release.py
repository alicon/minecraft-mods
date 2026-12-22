#!/usr/bin/env python3
"""Stage and promote exact Mushroom Multiverse revisions from the shared Mac."""

import argparse
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import fcntl
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import urlopen
import zipfile

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / 'tools/mushroom-pool'))
from pool_supervisor import recorded_java_pin, require_benchmark_pass
from linux_benchmark import LinuxBenchmark
from java_policy import qualified, verify_java_content

QA_HOME = Path.home() / 'Library/Application Support/MushroomQA'
SOURCE = Path('tools/mushroom-multiverse')
WEB_SERVICES = ('multiverse-web', 'multiverse-origin', 'multiverse-telemetry')
BEDROCK_TARGETS = ('background-bedrock', 'mac-bedrock', 'switch-bedrock')
TARGETS = ('web', 'mac-java', 'windows-java', 'linux-java', *BEDROCK_TARGETS)
QUEUE_ID = re.compile(
    r'(web|mac-java|windows-java|linux-java|background-bedrock|mac-bedrock|switch-bedrock)-[a-f0-9]{40}'
)


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec='microseconds')


def git(*args, **kwargs):
    return subprocess.check_output(['git', '-C', str(REPO), *args], **kwargs)


def load(path, default=None):
    return json.loads(path.read_text()) if path.exists() else default


def atomic(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as pending:
        name = Path(pending.name)
        try:
            pending.write(value)
            pending.flush()
            os.fsync(pending.fileno())
            name.replace(path)
        finally:
            name.unlink(missing_ok=True)


def save(path, record):
    atomic(path, (json.dumps(record, indent=2) + '\n').encode())


@contextmanager
def lock(path):
    with path.open('a') as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        yield


def fetch_lock():
    """Java and Bedrock update the same remote refs, including across worktrees."""
    common = git('rev-parse', '--git-common-dir', text=True).strip()
    return lock(REPO / common / 'mushroom-release-fetch.lock')


def sha(path):
    with path.open('rb') as stream:
        digest = hashlib.sha256()
        for data in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(data)
        return digest.hexdigest()


def fingerprints(root, files):
    return {name: sha(root / name) if (root / name).is_file() else None for name in files}


def deployment_files(source):
    return sorted(path.relative_to(source).as_posix() for path in source.rglob('*')
                  if path.is_file() and (path.relative_to(source).parts[0] == 'web'
                  or path.parent == source and path.suffix in {'.py', '.json', '.ps1'}
                  and not path.name.startswith('test_')))


def bundle_dojo_curriculum(source, web):
    curriculum = source / 'tools/mushroom-dojo/curriculum.py'
    if curriculum.is_file():
        shutil.copyfile(curriculum, web / 'dojo_curriculum.py')
        shutil.copyfile(source / 'tools/playtest-harness/src/dojo-curriculum.json', web / 'dojo-curriculum.json')


def request_check(port, state, source):
    token = (state / 'lan-token').read_text().strip()
    root = f'http://127.0.0.1:{port}/{token}/'
    for endpoint in ('', 'app.js', 'style.css'):
        expected = source / 'web' / (endpoint or 'index.html')
        with urlopen(root + endpoint, timeout=4) as reply:
            if hashlib.sha256(reply.read()).hexdigest() != sha(expected):
                raise RuntimeError(f'The HTTP response differs from the staged {expected.name}.')
    # Cold API reads can scan report directories or load the live audit database.
    endpoints = ['overview', 'live-views', 'qa/jobs', 'qa/agent-browser']
    if (source / 'architecture.py').is_file():
        endpoints.append('architecture')
    for endpoint in endpoints:
        timeout = 25 if endpoint == 'live-views' else 12
        with urlopen(root + 'api/' + endpoint, timeout=timeout) as reply:
            if not isinstance(json.load(reply), (dict, list)):
                raise RuntimeError(f'Multiverse returned invalid JSON for {endpoint}.')
    if (source / 'dojo_curriculum.py').is_file():
        expected = set(load(source / 'dojo-curriculum.json')['drills'])
        with urlopen(root + 'api/qa/dojo', timeout=12) as reply:
            visible = {row['drill'] for row in json.load(reply).get('curriculum', [])}
        if not expected or visible != expected:
            raise RuntimeError('The Multiverse Dojo API does not expose its staged curriculum.')


def stage_web(source, work, qa_home, log):
    # Keep the receipt, source and rollback files, but never reuse a smoke database or LAN token.
    with tempfile.TemporaryDirectory(prefix='web-smoke-', dir=work) as stage:
        check_staged_web(source, Path(stage), qa_home, log)


def check_staged_web(source, stage, qa_home, log):
    state = stage / 'multiverse'
    state.mkdir(parents=True, exist_ok=True)
    live_db = qa_home / 'multiverse/audit.sqlite3'
    if live_db.is_file():
        with closing(sqlite3.connect(live_db.as_uri() + '?mode=ro', uri=True)) as live:
            with closing(sqlite3.connect(state / 'audit.sqlite3')) as copy:
                live.backup(copy)
    env = dict(os.environ, MUSHROOM_QA_HOME=str(stage), MUSHROOM_MULTIVERSE_STATE=str(state),
               PYTHONDONTWRITEBYTECODE='1')
    unit_env = dict(env, MUSHROOM_MULTIVERSE_STATE=str(stage / 'test-state'))
    subprocess.run([sys.executable, '-m', 'unittest', 'discover', '-s', str(source)],
                   check=True, env=unit_env, stdout=log, stderr=subprocess.STDOUT, timeout=180)
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    with subprocess.Popen([sys.executable, str(source / 'server.py'), '--port', str(port)],
                          env=env, stdout=log, stderr=subprocess.STDOUT) as server:
        try:
            wait_for_web(port, state, source)
        finally:
            server.terminate()
            server.wait(timeout=10)


def wait_for_web(port, state, source):
    deadline = time.monotonic() + 25
    while True:
        try:
            request_check(port, state, source)
            return
        except (URLError, FileNotFoundError, ConnectionError, TimeoutError, socket.timeout):
            if time.monotonic() >= deadline:
                raise RuntimeError('The Multiverse HTTP smoke timed out.')
            time.sleep(0.5)


def restart_web():
    for service in WEB_SERVICES:
        subprocess.run(['launchctl', 'kickstart', '-k', f'gui/{os.getuid()}/com.alicon.mushroom-{service}'],
                       check=True, timeout=20)


def check_production(live, source):
    wait_for_web(8764, live, source)
    try:
        urlopen('http://127.0.0.1:8765/', timeout=5).close()
    except HTTPError as error:
        if error.code == 403:
            return
        raise
    raise RuntimeError('The Cloudflare origin accepted an unauthenticated request.')


def replace_files(source, live, files):
    for name in files:
        path = source / name
        if path.is_file():
            atomic(live / name, path.read_bytes())
        else:
            (live / name).unlink(missing_ok=True)


def promote_web(candidate, work, qa_home, production_path):
    live = qa_home / 'multiverse'
    source = work / 'source' / SOURCE
    production = load(production_path, {})
    files = candidate['files']
    if production.get('revision') != candidate.get('based_on') or fingerprints(live, files) != candidate['before']:
        raise RuntimeError('Production changed since staging. Stage this commit again against the current release.')
    if fingerprints(source, files) != candidate['staged_files']:
        raise RuntimeError('The staged package changed after testing.')
    backup = work / 'rollback'
    for name in files:
        if (live / name).is_file():
            atomic(backup / name, (live / name).read_bytes())
    journal = production_path.with_suffix('.pending')
    save(journal, {'candidate': candidate['id'], 'files': files})
    try:
        replace_files(source, live, files)
        restart_web()
        check_production(live, source)
        save(production_path, {'revision': candidate['revision'], 'candidate': candidate['id'],
                               'at': timestamp(), 'files': candidate['staged_files']})
    except BaseException:
        replace_files(backup, live, files)
        restart_web()
        check_production(live, backup)
        journal.unlink()
        raise
    journal.unlink()


def pool_config(qa_home):
    return qa_home / 'dads-beast/pool-config.json'


def java_lane(target):
    return target.removesuffix('-java')


def check_native_java(candidate, report, *, policy='fleet-hybrid', baritone_sha256=None):
    revision = (report / 'source-build.txt').read_text().splitlines()
    expected = [f"Revision {candidate['revision']}"]
    if baritone_sha256:
        expected.append(f'Baritone 1.17.0 SHA-256 {baritone_sha256}')
        if 'walk_driver=baritone' not in (report / 'campaign-launch').read_text().splitlines():
            raise RuntimeError('The native canary did not use the tested Baritone walk driver.')
    if revision != expected:
        raise RuntimeError('The native report must come from the exact clean staged commit.')
    game = (report / 'game.log').read_text(errors='replace')
    play = (report / 'playtest.log').read_text(errors='replace')
    if (f'policy {policy}' not in play or 'World loading finished' not in game
            or not any('] Result | ' in line or '] Action | Crafted ' in line for line in play.splitlines())):
        raise RuntimeError(f'The canary needs native world load, the {policy} policy and observed Survival progress.')
    return {'run': report.name, 'verified_at': timestamp()}


def require_main_ancestry(revision):
    if subprocess.run(['git', '-C', str(REPO), 'merge-base', '--is-ancestor', revision, 'origin/main'],
                      check=False).returncode:
        raise ValueError('The release revision must already be on origin/main.')


def promote_mac_java(candidate, work, qa_home, production_path, report, baritone_jar=None, *,
                     owner_cutover=None, native_bridge_jar=None):
    return promote_java(candidate, work, qa_home, production_path, report, 'mac', baritone_jar=baritone_jar,
                        owner_cutover=owner_cutover, native_bridge_jar=native_bridge_jar)


def promote_java(candidate, work, qa_home, production_path, report, lane, *,
                 baritone_jar=None, owner_cutover=None, native_bridge_jar=None, qualification=None):
    if native_bridge_jar is not None and (lane != 'mac' or not (owner_cutover or qualification) or baritone_jar is None):
        raise ValueError('An explicit native bridge is supported for a Mac owner cutover with Baritone.')
    config = pool_config(qa_home)
    with lock(config.with_name('pool-supervisor.lock')):
        state = load(config)
        lanes = state.setdefault('fleet_campaign_rollout', {})
        previous = lanes.get(lane)
        if previous != candidate['before_pin']:
            raise RuntimeError(f'The {lane} Java pin changed since staging. Restage against the current configuration.')
        current = recorded_java_pin(qa_home, state, lane)
        base = current if len(current) == 40 else git('rev-parse', '--verify', current + '^{commit}', text=True).strip()
        forward = None
        if qualification:
            witness = qualified(candidate, qualification, sha)
            forward = qualification.get('forwarded_gate')
            if forward:
                if forward['live_base'] != base:
                    raise RuntimeError('The live pin advanced. Forward-port the measured change onto the new pin.')
                gate_home = Path(qualification['forward_gate_home']).resolve()
                if not gate_home.is_relative_to(qa_home.resolve()):
                    raise ValueError('Forwarded gate evidence must be in the QA workspace')
                gate = require_benchmark_pass(gate_home, forward['candidate'], host=lane, base=forward['base'],
                                              frozen_roster=True)
                digest = hashlib.sha256(json.dumps(gate, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
                if digest != forward['receipt_sha256']:
                    raise ValueError('The measured gate changed after this forward release was qualified')
                merged = git('merge-tree', '--write-tree', f'--merge-base={forward["base"]}', base,
                             forward['candidate'], text=True).splitlines()[0]
                if git('rev-parse', f"{candidate['revision']}^{{tree}}", text=True).strip() != merged:
                    raise ValueError('The release source must contain the exact change from the measured PASS')
            authority = {'qualified_release': {**witness, 'base': base, 'stages': qualification['stages']}}
            if forward:
                authority['qualified_release']['forwarded_gate'] = forward
        elif owner_cutover is None:
            authority = {'benchmark_gate': require_benchmark_pass(qa_home, candidate['revision'], host=lane, base=base)}
        else:
            if not owner_cutover.strip():
                raise ValueError('An owner cutover requires a reason.')
            authority = {'owner_cutover': {'reason': owner_cutover.strip(), 'base': base}}
        require_main_ancestry(candidate['revision'])
        gate_receipt = authority.get('benchmark_gate', {})
        archive = work / candidate['artifact']
        if sha(archive) != candidate['sha256']:
            raise RuntimeError('The native package changed after staging.')
        verify_java_content(archive)
        walking_profile = {}
        selected_digest = sha(baritone_jar) if (owner_cutover or qualification) and baritone_jar else None
        if qualification and selected_digest != qualification['baritone_sha256']:
            raise ValueError('The installed Baritone differs from the qualified runtime')
        prepared = gate_receipt.get('prepared_ladder')
        if prepared and lane == 'linux':
            selected_digest = (gate_receipt.get('baritone_sha256') or {}).get('candidate')
        if selected_digest:
            walking_profile = {'driver': 'baritone', 'baritone_sha256': selected_digest}
        if lane == 'mac':
            driver = (gate_receipt.get('walk_driver') or {}).get('candidate')
            if driver == 'baritone':
                digest = (gate_receipt.get('baritone_sha256') or {}).get('candidate')
                if baritone_jar is None or not digest or sha(baritone_jar) != digest:
                    raise RuntimeError('The exact Baritone artifact from the gate is required.')
                private = qa_home / 'bench/held-out/mac'
                if prepared:
                    private /= f"prepared-v{prepared['version']}"
                manifest = prepared.get('manifest', 'roster.json') if prepared else 'roster.json'
                if not re.fullmatch(r'roster(?:-[a-f0-9]{16})?\.json', manifest):
                    raise RuntimeError('Invalid prepared gate roster name')
                roster = private / manifest
                if not roster.is_file() or (gate_receipt.get('held_out') or {}).get('verdict') != 'PASS':
                    raise RuntimeError('The promoted walking profile requires the measured private PASS.')
                bridge = gate_receipt['bridge_sha256']
                walking_profile = {'driver': driver, 'baritone_sha256': digest, 'bridge_sha256': bridge}
            elif baritone_jar is not None and not selected_digest:
                raise RuntimeError('The gate did not authorize a Baritone walk driver.')
            evidence = (witness.copy() if qualification else
                        check_native_java(candidate, report, policy='rules' if owner_cutover or prepared else 'fleet-hybrid',
                                          baritone_sha256=walking_profile.get('baritone_sha256')))
            if walking_profile:
                digest = walking_profile['baritone_sha256']
                native_jar = qa_home / 'mac-runtime' / f'baritone-{digest}.jar'
                if not native_jar.exists():
                    atomic(native_jar, baritone_jar.read_bytes())
                if sha(native_jar) != digest:
                    raise RuntimeError('The installed Baritone artifact differs from the winning receipt.')
            if native_bridge_jar is not None:
                bridge = sha(native_bridge_jar)
                if qualification and bridge != qualification['bridge_sha256']:
                    raise ValueError('The installed bridge differs from the qualified runtime')
                installed_bridge = qa_home / 'mac-runtime' / f'mc-agent-mcp-{bridge}.jar'
                if not installed_bridge.exists():
                    atomic(installed_bridge, native_bridge_jar.read_bytes())
                if sha(installed_bridge) != bridge:
                    raise RuntimeError('The installed bridge differs from the native canary artifact.')
                if walking_profile:
                    walking_profile['bridge_sha256'] = bridge
                evidence['bridge_sha256'] = bridge
            live_archive = qa_home / 'mac-runtime' / archive.name
            if live_archive.exists() and sha(live_archive) != candidate['sha256']:
                raise RuntimeError('A different archive already uses the candidate name.')
            if not live_archive.exists() and not clone_verified_archive(archive, live_archive, candidate['sha256']):
                atomic(live_archive, archive.read_bytes())
        else:
            runtime = LinuxBenchmark(state['linux_benchmark']).worker('runtime', candidate['revision'])
            request = (qualification['smoke']['runtime'] if qualification else
                       load(report.parent.parent / 'linux-job.json', {}).get('request', {}))
            expected_bridge = (qualification['bridge_sha256'] if qualification else
                               request.get('bridge_sha256') if owner_cutover else gate_receipt['bridge_sha256'])
            if (not runtime or runtime['bridge_sha256'] != expected_bridge
                    or runtime.get('archive_sha256') != candidate['sha256']
                    or request.get('revision') != candidate['revision']
                    or request.get('runtime_sha256') != runtime['runtime_sha256']):
                raise RuntimeError('The live Linux runtime does not match its exact native canary and tested bridge.')
            if (runtime.get('baritone_sha256') != selected_digest
                    or request.get('baritone_sha256') != selected_digest):
                raise RuntimeError('The Linux runtime and canary need the exact Baritone artifact selected for release.')
            evidence = (witness.copy() if qualification else
                        check_native_java(candidate, report, policy='rules', baritone_sha256=selected_digest))
            evidence['runtime_sha256'] = runtime['runtime_sha256']
            if walking_profile:
                walking_profile['bridge_sha256'] = expected_bridge
        pin = {'enabled': previous.get('enabled', True) if previous else True,
               'revision': candidate['revision'][:8], 'exact_revision': candidate['revision']}
        if walking_profile:
            pin['walking_profile'] = walking_profile
        lanes[lane] = pin
        save(work / f'{lane}-pin-before.json', previous)
        save(config, state)
        try:
            save(production_path, {'revision': candidate['revision'], 'at': timestamp(),
                                   'candidate': candidate['id'], 'previous_pin': previous,
                                   'pin': pin, 'native': evidence, **authority})
        except BaseException:
            if previous is None:
                lanes.pop(lane)
            else:
                lanes[lane] = previous
            save(config, state)
            raise


def clone_verified_archive(source, destination, digest):
    if sys.platform != 'darwin' or source.is_symlink() or not source.is_file():
        return False
    destination.parent.mkdir(parents=True, exist_ok=True)
    # APFS clones remain independently writable after the source is replaced or evicted.
    with tempfile.TemporaryDirectory(dir=destination.parent) as directory:
        clone = Path(directory) / destination.name
        copied = subprocess.run(['/bin/cp', '-c', str(source), str(clone)], capture_output=True)
        if copied.returncode or sha(clone) != digest:
            return False
        clone.chmod(0o600)
        with clone.open('rb') as stream:
            os.fsync(stream.fileno())
        clone.replace(destination)
        return True


def stage_archive(archive, packaged, snapshots, revision):
    digest = hashlib.sha256(packaged).hexdigest()
    snapshot = snapshots / f'{revision}-{digest}.zip'
    if not clone_verified_archive(snapshot, archive, digest):
        atomic(archive, packaged)


def stage_candidate(candidate, work, qa_home, production):
    revision = candidate['revision']
    base = production.get('revision')
    if base and subprocess.run(['git', '-C', str(REPO), 'merge-base', '--is-ancestor', base, revision],
                               check=False).returncode:
        raise RuntimeError('Bring the current production revision into the candidate and submit the new commit.')
    packaged = git('archive', '--format=zip', revision)
    if candidate['target'] in ('mac-java', 'linux-java'):
        verify_java_content(BytesIO(packaged))
    archive = work / f'expedition-{revision[:8]}.zip'
    stage_archive(archive, packaged, qa_home / 'bench/snapshots', revision)
    candidate['based_on'] = base
    candidate['artifact'] = archive.name
    candidate['sha256'] = sha(archive)
    if candidate['target'] == 'web':
        source = work / 'source'
        if source.exists():
            shutil.rmtree(source)
        source.mkdir()
        with zipfile.ZipFile(archive) as zipped:
            zipped.extractall(source)
        web = source / SOURCE
        bundle_dojo_curriculum(source, web)
        files = sorted(set(deployment_files(web)) | set(production.get('files', {})))
        live = qa_home / 'multiverse'
        candidate.update(files=files, before=fingerprints(live, files), staged_files=fingerprints(web, files))
        with (work / 'stage.log').open('wb') as log:
            stage_web(web, work, qa_home, log)
        candidate['status'] = 'staged'
    elif candidate['target'] in BEDROCK_TARGETS:
        candidate['before_pin'] = base
        candidate['status'] = 'awaiting-native-canary'
    else:
        lane = java_lane(candidate['target'])
        config = load(pool_config(qa_home), {})
        candidate['before_pin'] = config.get('fleet_campaign_rollout', {}).get(lane)
        candidate['status'] = 'awaiting-native-canary'


def submit(args, queue):
    revision = git('rev-parse', '--verify', f'{args.revision}^{{commit}}', text=True).strip()
    candidate_id = f'{args.target}-{revision}'
    work = queue / candidate_id
    with lock(queue / 'submit.lock'):
        work.mkdir(exist_ok=True)
        path = work / 'release.json'
        if not path.exists():
            active = next((row for row in read_queue(queue)
                           if row['target'] == args.target and row['issue'] == args.issue
                           and row['status'] not in {'live', 'canceled'}), None)
            if active:
                raise RuntimeError(f"{active['owner']} owns {active['id']} for this issue and target. "
                                   "Coordinate the handoff or cancel the superseded candidate.")
            save(path, {'id': candidate_id, 'revision': revision, 'target': args.target, 'owner': args.owner,
                        'issue': args.issue, 'submitted_at': timestamp(), 'status': 'queued'})
    print(candidate_id)


def read_queue(queue):
    rows = [load(path) for path in queue.glob('*/release.json')]
    return sorted(rows, key=lambda row: (row['submitted_at'], row['id']))


def recover(queue):
    production_path = queue / 'production-web.json'
    journal = production_path.with_suffix('.pending')
    pending = load(journal)
    if not pending:
        raise RuntimeError('There is no interrupted web promotion.')
    if load(production_path, {}).get('candidate') != pending['candidate']:
        backup = queue / pending['candidate'] / 'rollback'
        live = queue.parent / 'multiverse'
        replace_files(backup, live, pending['files'])
        restart_web()
        check_production(live, backup)
    if load(production_path, {}).get('candidate') == pending['candidate']:
        candidate_path = queue / pending['candidate'] / 'release.json'
        candidate = load(candidate_path)
        candidate.update(status='live', updated_at=timestamp())
        save(candidate_path, candidate)
    journal.unlink()


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    commands = parser.add_subparsers(dest='action', required=True)
    add = commands.add_parser('submit')
    add.add_argument('target', choices=TARGETS)
    add.add_argument('revision')
    add.add_argument('--owner', required=True)
    add.add_argument('--issue', required=True)
    commands.add_parser('status')
    commands.add_parser('stage-next')
    commands.add_parser('recover-web')
    hold = commands.add_parser('hold')
    hold.add_argument('candidate')
    hold.add_argument('--reason', required=True)
    for lane in ('mac', 'linux'):
        java = commands.add_parser(f'promote-{lane}-java')
        java.add_argument('candidate')
        java.add_argument('--native-report', type=Path, required=True)
        java.add_argument('--owner-cutover', metavar='REASON', help='record explicit owner approval for a native-verified cutover')
        java.add_argument('--baritone-jar', type=Path)
        if lane == 'mac':
            java.add_argument('--native-bridge-jar', type=Path,
                              help='exact bridge used by the Mac owner canary')
    for action in ('stage', 'promote-web', 'cancel'):
        commands.add_parser(action).add_argument('candidate')
    args = parser.parse_args()
    queue = args.qa_home / 'releases'
    queue.mkdir(parents=True, exist_ok=True)
    if args.action == 'submit':
        submit(args, queue)
        return
    if args.action == 'status':
        live = {target: load(queue / f'production-{target}.json') for target in TARGETS}
        print(json.dumps({'production': live, 'candidates': read_queue(queue)}, indent=2))
        return
    with lock(queue / 'release.lock'):
        if args.action == 'recover-web':
            recover(queue)
            return
        if args.action == 'stage-next':
            next_release = next((row for row in read_queue(queue) if row['status'] == 'queued'), None)
            if not next_release:
                print('The staging queue is empty.')
                return
            args.candidate = next_release['id']
            args.action = 'stage'
        if not QUEUE_ID.fullmatch(args.candidate):
            parser.error('Use a candidate ID returned by submit.')
        work = queue / args.candidate
        path = work / 'release.json'
        candidate = load(path)
        if not candidate:
            parser.error('Candidate is not in the queue.')
        production = queue / f"production-{candidate['target']}.json"
        if args.action == 'hold':
            if candidate['status'] in {'live', 'canceled'}:
                parser.error('Only an active candidate can be held.')
            candidate.update(status='blocked', reason=args.reason)
        elif args.action == 'cancel':
            if candidate['status'] == 'live':
                parser.error('The current release cannot be canceled.')
            candidate['status'] = 'canceled'
        elif args.action == 'stage':
            if candidate['status'] in {'live', 'canceled'}:
                parser.error('Submit a new commit for staging.')
            candidate['status'] = 'staging'
            candidate.pop('reason', None)
            save(path, candidate)
            try:
                stage_candidate(candidate, work, args.qa_home, load(production, {}))
            except Exception:
                candidate['status'] = 'staging-failed'
                save(path, candidate)
                raise
        elif args.action == 'promote-mac-java' and candidate['target'] == 'mac-java' and candidate['status'] == 'awaiting-native-canary':
            promote_mac_java(candidate, work, args.qa_home, production, args.native_report, args.baritone_jar,
                             owner_cutover=args.owner_cutover, native_bridge_jar=args.native_bridge_jar)
            candidate['status'] = 'live'
        elif (args.action == 'promote-linux-java' and candidate['target'] == 'linux-java'
              and candidate['status'] == 'awaiting-native-canary'):
            promote_java(candidate, work, args.qa_home, production, args.native_report, 'linux',
                         baritone_jar=args.baritone_jar, owner_cutover=args.owner_cutover)
            candidate['status'] = 'live'
        elif args.action == 'promote-web' and candidate['target'] == 'web' and candidate['status'] == 'staged':
            if production.with_suffix('.pending').exists():
                parser.error('Recover the interrupted web promotion first.')
            promote_web(candidate, work, args.qa_home, production)
            candidate['status'] = 'live'
        else:
            parser.error('Choose the promotion command for this staged target.')
        candidate['updated_at'] = timestamp()
        save(path, candidate)
        print(f"{candidate['id']} {candidate['status']}")


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error)) from error
