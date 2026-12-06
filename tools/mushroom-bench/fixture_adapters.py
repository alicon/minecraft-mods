"""Reproduce the approved S4/S5 setup on older Java sources, for scoring only."""

from pathlib import Path
import os
import subprocess
from tempfile import TemporaryDirectory

from fixtures import sha256


ASSISTED_SEGMENTS = frozenset(('S4-blaze', 'S5-eyes'))
ENTITY = 'mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest/java/dev/alicon/mushroomyorkie/entity'
START = f'{ENTITY}/ExpeditionBenchmarkStart.java'
START_BLOB = 'fdaaf1099d6aff2170558f2832af0c6d4a1df245'
ADAPTER_PATHS = {
    START,
    f'{ENTITY}/ExpeditionSaveRecovery.java',
    f'{ENTITY}/ExpeditionSurvivalClientGameTest.java',
    f'{ENTITY}/ExpeditionSurvivalVictory.java',
    'tools/playtest-harness/src/expedition-supplies.mjs',
}
LEGACY_ADAPTERS = {
    'mac': (
        'ba0efd4b8faa5524294e0d16e736119ba29d9b1b',
        '20351256a8e81b57ca8225a689851f3d48df3649',
        '5fac97c2d7e4d70969e93d764d8b259c0876161f6d92e9078fd97065e88ae843',
    ),
    'windows': (
        'bd91f66760b50976f4c4eaa74eb3d855fea40e68',
        '01aaeb6dad5503698eaa0d3c52ddd4f5eb4795bd',
        '83fc795f9797136bbbd28208da2b3d16cbd19c6e8cc598b8a926e7ad02897394',
    ),
}


def git(repo, *args, env=None, input=None):
    process = subprocess.run(['git', *args], cwd=repo, env=env, input=input, text=True, capture_output=True)
    if process.returncode:
        raise ValueError(process.stderr.strip() or f'Git rejected fixture adapter command {args[0]}')
    return process.stdout.strip()


def adapted_tree(repo, revision, patch):
    with TemporaryDirectory(prefix='mushroom-qa-fixture-index-') as scratch:
        environment = {**os.environ, 'GIT_INDEX_FILE': str(Path(scratch) / 'index')}
        git(repo, 'read-tree', revision, env=environment)
        git(repo, 'apply', '--cached', '--whitespace=nowarn', str(patch), env=environment)
        tree = git(repo, 'write-tree', env=environment)
    paths = set(git(repo, 'diff', '--no-renames', '--name-only', revision, tree, '--').splitlines())
    if paths != ADAPTER_PATHS or git(repo, 'rev-parse', f'{tree}:{START}') != START_BLOB:
        raise ValueError('Fixture adapter does not reproduce the approved paths and setup')
    return tree


def assisted_comparison(repo, host, base, candidate, selected, definitions):
    adapter_host = 'mac' if host == 'linux' else host
    exact_base, approved_revision, patch_digest = LEGACY_ADAPTERS[adapter_host]
    names = sorted(ASSISTED_SEGMENTS.intersection(selected))
    if base != exact_base or not names:
        return None
    if any(definitions[name]['start']['origin'] != 'assisted' for name in names):
        raise ValueError('The legacy adapter is authorized only for frozen assisted starts')

    patch = Path(__file__).resolve().parent / 'fixture-adapters' / f'{adapter_host}.patch'
    if sha256(patch) != patch_digest:
        raise ValueError(f'The {host} fixture adapter differs from the approved patch')
    if (git(repo, 'rev-parse', f'{approved_revision}^') != base
            or adapted_tree(repo, base, patch) != git(repo, 'rev-parse', f'{approved_revision}^{{tree}}')):
        raise ValueError(f'The {host} fixture adapter does not reproduce the approved commit tree')

    if candidate == base:
        candidate_runtime = approved_revision
    elif git(repo, 'ls-tree', candidate, '--', START).split()[:3] == ['100644', 'blob', START_BLOB]:
        candidate_runtime = candidate
    else:
        tree = adapted_tree(repo, candidate, patch)
        identity = {**os.environ, 'GIT_AUTHOR_NAME': 'Mushroom QA',
                    'GIT_COMMITTER_NAME': 'Mushroom QA', 'GIT_AUTHOR_EMAIL': 'qa@invalid',
                    'GIT_COMMITTER_EMAIL': 'qa@invalid', 'GIT_AUTHOR_DATE': '2026-12-04T00:00:00Z',
                    'GIT_COMMITTER_DATE': '2026-12-04T00:00:00Z'}
        candidate_runtime = git(repo, '-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', candidate,
                                env=identity, input=f'Mushroom QA {host} assisted fixture adapter {patch_digest}\n')
    return {'origin': 'assisted', 'segments': names, 'approved_adapter_sha': approved_revision,
            'diff_sha256': patch_digest, 'shared_setup_blob': START_BLOB,
            'runtime_revisions': {'base': approved_revision, 'candidate': candidate_runtime}}
