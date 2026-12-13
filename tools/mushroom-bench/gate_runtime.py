"""Prepare the pinned Linux runtimes required by the existing Java gate."""

import json
import re
from pathlib import Path

from display_profile import runtime_groups
from fixture_adapters import assisted_comparison
from fixtures import read_json
from worker import LinuxBenchmark, snapshot


DEFINITIONS = Path(__file__).with_name('segments.json')


def prepare_linux(qa_home, repo, base, candidate):
    definitions = {entry['id']: entry for entry in read_json(DEFINITIONS)}
    adapter = assisted_comparison(repo, 'linux', base, candidate, definitions, definitions)
    revisions = [candidate]
    for side, revision in (('base', base), ('candidate', candidate)):
        revisions.extend(runtime_groups(repo, revision, definitions, adapter, side, chat=True))
    prepare_linux_revisions(qa_home, base, revisions)


def prepare_linux_revisions(qa_home, bridge_source, revisions, *, bridge_sha256=None):
    config = read_json(qa_home / 'dads-beast/pool-config.json')['linux_benchmark']
    worker = LinuxBenchmark(config)
    manifest = json.loads(worker.command('cat', worker.root / 'runtime' / bridge_source / 'runtime.json'))
    if bridge_sha256 is not None and bridge_sha256 != manifest['bridge_sha256']:
        if not re.fullmatch('[0-9a-f]{64}', bridge_sha256):
            raise ValueError('Invalid staged bridge digest')
        # linux_prepare verifies these exact bytes before creating a runtime.
        manifest['bridge'] = str(worker.root / 'bin' / f'mc-agent-mcp-{bridge_sha256}.jar')
        manifest['bridge_sha256'] = bridge_sha256
    for revision in dict.fromkeys(revisions):
        archive, digest = snapshot(revision, qa_home / 'bench/snapshots')
        installed = worker.worker('runtime', revision)
        if not installed:
            profile = []
            if manifest.get('baritone'):
                profile = ['--baritone', manifest['baritone'], '--baritone-sha256', manifest['baritone_sha256']]
            with archive.open('rb') as source:
                worker.command('/usr/bin/python3', '-B', worker.runner.with_name('linux_prepare.py'), worker.root,
                               '--revision', revision, '--archive', '-', '--archive-sha256', digest,
                               '--bridge', manifest['bridge'], '--bridge-sha256', manifest['bridge_sha256'],
                               '--node', manifest['node'], '--node-sha256', manifest['node_sha256'], *profile,
                               stdin=source, timeout=180 + 900)
            installed = worker.worker('runtime', revision)
        if (not installed or installed['archive_sha256'] != digest
                or installed['bridge_sha256'] != manifest['bridge_sha256']
                or installed.get('baritone_sha256') != manifest.get('baritone_sha256')):
            raise ValueError(f'Linux runtime does not match the pinned inputs for {revision}')
