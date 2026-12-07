"""Prepare the pinned Linux runtimes required by the existing Java gate."""

import json
from pathlib import Path
import subprocess

from display_profile import runtime_groups
from fixture_adapters import assisted_comparison
from fixtures import read_json
from worker import LinuxBenchmark, snapshot


RECEIVE = """
from pathlib import Path
import hashlib, os, shutil, sys, tempfile

path = Path(sys.argv[1])
with tempfile.NamedTemporaryFile(dir=path.parent) as out:
    shutil.copyfileobj(sys.stdin.buffer, out)
    out.flush()
    with open(out.name, 'rb') as data:
        digest = hashlib.file_digest(data, 'sha256').hexdigest()
    if digest != sys.argv[2]:
        raise ValueError('Pinned Java archive failed verification')
    if not path.is_file():
        try:
            os.link(out.name, path)
        except FileExistsError:
            pass
"""
DEFINITIONS = Path(__file__).with_name('segments.json')


def prepare_linux(qa_home, repo, base, candidate):
    definitions = {entry['id']: entry for entry in read_json(DEFINITIONS)}
    adapter = assisted_comparison(repo, 'linux', base, candidate, definitions, definitions)
    revisions = [candidate]
    for side, revision in (('base', base), ('candidate', candidate)):
        revisions.extend(runtime_groups(repo, revision, definitions, adapter, side, chat=True))
    prepare_linux_revisions(qa_home, base, revisions)


def prepare_linux_revisions(qa_home, bridge_source, revisions):
    config = read_json(qa_home / 'dads-beast/pool-config.json')['linux_benchmark']
    worker = LinuxBenchmark(config)
    manifest = json.loads(worker.command('cat', worker.root / 'runtime' / bridge_source / 'runtime.json'))
    upload = worker.root.parent / 'qa-bootstrap' / 'selection-snapshots'
    worker.command('mkdir', '-p', upload)
    for revision in dict.fromkeys(revisions):
        archive, digest = snapshot(revision, qa_home / 'bench/snapshots')
        installed = worker.worker('runtime', revision)
        if not installed:
            remote = upload / archive.name
            try:
                cached = worker.command('sha256sum', remote).split()[0].decode()
            except subprocess.CalledProcessError:
                with archive.open('rb') as source:
                    worker.command('/usr/bin/python3', '-c', RECEIVE, remote, digest, stdin=source, timeout=180)
                cached = worker.command('sha256sum', remote).split()[0].decode()
            if cached != digest:
                raise ValueError(f'Linux archive does not match the pinned source for {revision}')
            profile = []
            if manifest.get('baritone'):
                profile = ['--baritone', manifest['baritone'], '--baritone-sha256', manifest['baritone_sha256']]
            worker.command('/usr/bin/python3', '-B', worker.runner.with_name('linux_prepare.py'), worker.root,
                           '--revision', revision, '--archive', remote, '--archive-sha256', digest,
                           '--bridge', manifest['bridge'], '--bridge-sha256', manifest['bridge_sha256'],
                           '--node', manifest['node'], '--node-sha256', manifest['node_sha256'], *profile, timeout=900)
            installed = worker.worker('runtime', revision)
        if (not installed or installed['archive_sha256'] != digest
                or installed['bridge_sha256'] != manifest['bridge_sha256']
                or installed.get('baritone_sha256') != manifest.get('baritone_sha256')):
            raise ValueError(f'Linux runtime does not match the pinned inputs for {revision}')
