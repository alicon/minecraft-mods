"""Attach the shared QA-only thought HUD to an immutable benchmark source."""

from functools import lru_cache
from pathlib import Path
import os
import re
import subprocess
from tempfile import TemporaryDirectory

from fixture_adapters import git
from java_information import HUD_SOURCE


ENTITY = str(Path(HUD_SOURCE).parent)
LIFECYCLE = f'{ENTITY}/ExpeditionClientLifecycle.java'
SCENARIO = f'{ENTITY}/ExpeditionSurvivalClientGameTest.java'
PROJECTOR = 'tools/playtest-harness/src/expedition-debug-view.mjs'
INSTALL = 'ExpeditionDebugHud.install({report}, !"0".equals(System.getenv("MUSHROOM_EXPEDITION_HUD_DEBUG")));'
LEGACY_INSTALL = re.compile(
    r'if \("1"\.equals\(System\.getenv\("MUSHROOM_EXPEDITION_HUD_DEBUG"\)\)\) \{\n\s*'
    r'ExpeditionDebugHud\.install\(report\);\n\s*\}'
)
FRAMERATE = '\t\t\tclient.options.framerateLimit().set(framerate);'
AUTHOR = {'GIT_AUTHOR_NAME': 'Mushroom QA', 'GIT_COMMITTER_NAME': 'Mushroom QA',
          'GIT_AUTHOR_EMAIL': 'qa@invalid', 'GIT_COMMITTER_EMAIL': 'qa@invalid',
          'GIT_AUTHOR_DATE': '2026-12-04T00:00:00Z', 'GIT_COMMITTER_DATE': '2026-12-04T00:00:00Z'}


def runtime_groups(repo, revision, names, fixture_adapter, side, *, hud=True):
    groups = {}
    for name in names:
        assisted = fixture_adapter and name in fixture_adapter['segments']
        source = fixture_adapter['runtime_revisions'][side] if assisted else revision
        runtime = display_runtime(repo, source) if hud else source
        groups.setdefault(runtime, []).append(name)
    return groups


def checkout_blobs(repo):
    return {path: git(repo, 'rev-parse', f'HEAD:{path}') for path in (HUD_SOURCE, PROJECTOR)}


def body(repo, revision, path):
    return subprocess.check_output(['git', 'show', f'{revision}:{path}'], cwd=repo).decode('utf-8')


@lru_cache(maxsize=128)
def display_runtime(repo, revision):
    shared = checkout_blobs(repo)
    hook_path, report = LIFECYCLE, 'report'
    if 'static void configureClient(' not in body(repo, revision, hook_path):
        hook_path, report = SCENARIO, 'status.getParent()'
    old = body(repo, revision, hook_path)
    install = INSTALL.replace('{report}', report)
    new = old
    if install not in old:
        if LEGACY_INSTALL.search(old):
            new = LEGACY_INSTALL.sub(lambda _: install, old, count=1)
        elif old.count(FRAMERATE) == 1 and 'ExpeditionDebugHud.install(' not in old:
            new = old.replace(FRAMERATE, FRAMERATE + '\n\t\t\t' + install, 1)
        else:
            raise ValueError('The pinned native client lacks a verified QA display hook')

    with TemporaryDirectory(prefix='mushroom-qa-display-index-') as scratch:
        env = {**os.environ, 'GIT_INDEX_FILE': str(Path(scratch) / 'index')}
        git(repo, 'read-tree', revision, env=env)
        blobs = dict(shared)
        if new != old:
            blobs[hook_path] = git(repo, 'hash-object', '-w', '--stdin', input=new)
        for path, digest in blobs.items():
            git(repo, 'update-index', '--add', '--cacheinfo', f'100644,{digest},{path}', env=env)
        tree = git(repo, 'write-tree', env=env)
    if tree == git(repo, 'rev-parse', revision + '^{tree}'):
        return revision
    changed = set(git(repo, 'diff', '--no-renames', '--name-only', revision, tree, '--').splitlines())
    if changed - blobs.keys():
        raise ValueError('The shared thought HUD changed paths outside its QA runtime')
    return git(repo, '-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', revision,
               env={**os.environ, **AUTHOR}, input='Install the shared Java QA thought HUD\n')
