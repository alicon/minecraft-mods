#!/usr/bin/env python3
"""Stage and promote exact Mushroom Multiverse revisions from the shared Mac."""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import hashlib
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
QA_HOME = Path.home() / 'Library/Application Support/MushroomQA'
SOURCE = Path('tools/mushroom-multiverse')
WEB_SERVICES = ('multiverse-web', 'multiverse-origin', 'multiverse-telemetry')
TARGETS = ('web', 'mac-java', 'windows-java')
QUEUE_ID = re.compile(r'(web|mac-java|windows-java)-[a-f0-9]{40}')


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


def request_check(port, state, source):
    token = (state / 'lan-token').read_text().strip()
    root = f'http://127.0.0.1:{port}/{token}/'
    for endpoint in ('', 'app.js', 'style.css'):
        expected = source / 'web' / (endpoint or 'index.html')
        with urlopen(root + endpoint, timeout=4) as reply:
            if hashlib.sha256(reply.read()).hexdigest() != sha(expected):
                raise RuntimeError(f'The HTTP response differs from the staged {expected.name}.')
    for endpoint in ('overview', 'live-views', 'qa/jobs', 'qa/agent-browser'):
        with urlopen(root + 'api/' + endpoint, timeout=4) as reply:
            if not isinstance(json.load(reply), (dict, list)):
                raise RuntimeError(f'Multiverse returned invalid JSON for {endpoint}.')


def stage_web(source, work, qa_home, log):
    stage = work / 'state'
    state = stage / 'multiverse'
    state.mkdir(parents=True, exist_ok=True)
    live_db = qa_home / 'multiverse/audit.sqlite3'
    if live_db.is_file():
        with sqlite3.connect(live_db.as_uri() + '?mode=ro', uri=True) as live:
            with sqlite3.connect(state / 'audit.sqlite3') as copy:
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
        except (URLError, FileNotFoundError, ConnectionError, TimeoutError):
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


def stage_candidate(candidate, work, qa_home, production):
    revision = candidate['revision']
    base = production.get('revision')
    if base and subprocess.run(['git', '-C', str(REPO), 'merge-base', '--is-ancestor', base, revision],
                               check=False).returncode:
        raise RuntimeError('Bring the current production revision into the candidate and submit the new commit.')
    source = work / 'source'
    if source.exists():
        shutil.rmtree(source)
    source.mkdir()
    archive = work / f'expedition-{revision[:8]}.zip'
    atomic(archive, git('archive', '--format=zip', revision))
    with zipfile.ZipFile(archive) as zipped:
        zipped.extractall(source)
    candidate['based_on'] = base
    candidate['artifact'] = archive.name
    candidate['sha256'] = sha(archive)
    if candidate['target'] == 'web':
        web = source / SOURCE
        files = sorted(set(deployment_files(web)) | set(production.get('files', {})))
        live = qa_home / 'multiverse'
        candidate.update(files=files, before=fingerprints(live, files), staged_files=fingerprints(web, files))
        with (work / 'stage.log').open('wb') as log:
            stage_web(web, work, qa_home, log)
        candidate['status'] = 'staged'
    else:
        candidate['status'] = 'awaiting-native-canary'


def submit(args, queue):
    revision = git('rev-parse', '--verify', f'{args.revision}^{{commit}}', text=True).strip()
    candidate_id = f'{args.target}-{revision}'
    work = queue / candidate_id
    with lock(queue / 'submit.lock'):
        work.mkdir(exist_ok=True)
        path = work / 'release.json'
        if not path.exists():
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
        if args.action == 'cancel':
            if candidate['status'] == 'live':
                parser.error('The current release cannot be canceled.')
            candidate['status'] = 'canceled'
        elif args.action == 'stage':
            if candidate['status'] in {'live', 'canceled'}:
                parser.error('Submit a new commit for staging.')
            candidate['status'] = 'staging'
            save(path, candidate)
            try:
                stage_candidate(candidate, work, args.qa_home, load(production, {}))
            except Exception:
                candidate['status'] = 'staging-failed'
                save(path, candidate)
                raise
        elif candidate['target'] == 'web' and candidate['status'] == 'staged':
            if production.with_suffix('.pending').exists():
                parser.error('Recover the interrupted web promotion first.')
            promote_web(candidate, work, args.qa_home, production)
            candidate['status'] = 'live'
        else:
            parser.error('Only a staged web release can use promote-web.')
        candidate['updated_at'] = timestamp()
        save(path, candidate)
        print(f"{candidate['id']} {candidate['status']}")


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error)) from error
