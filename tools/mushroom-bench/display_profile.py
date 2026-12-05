"""Supply the default QA thought HUD when a benchmark source lacks it."""

from functools import lru_cache
from pathlib import Path
import os
import subprocess
from tempfile import TemporaryDirectory

from fixture_adapters import git
from java_information import HUD_SOURCE


ENTITY = str(Path(HUD_SOURCE).parent)
LIFECYCLE = f'{ENTITY}/ExpeditionClientLifecycle.java'
SCENARIO = f'{ENTITY}/ExpeditionSurvivalClientGameTest.java'
PROJECTOR = 'tools/playtest-harness/src/expedition-debug-view.mjs'
WORLD_VARIETY = f'{ENTITY}/ExpeditionWorldVariety.java'
CHAT_LAUNCH = {
    'scripts/run-mushroom-java-survival.sh': (('[ "$expedition_mode" != staged ] && ', ''),),
    'scripts/run-mushroom-java-survival.ps1': (("$campaignMode -ne 'staged' -and ", ''),),
    'tools/playtest-harness/src/expedition-chat-debug.mjs': (
        ('mode=(assisted|fresh|restore)', 'mode=(assisted|fresh|restore|staged)'),
        ('Buffer.alloc(65_536)', 'Buffer.alloc(262_144)'),
    ),
}
WORLD_HOOK = '\t\t\t\tExpeditionWorldVariety.prepare(owner);\n'
READY_MARKER = '\t\t\t\tSystem.out.printf("Expedition Survival ready:'
INSTALL = 'ExpeditionDebugHud.install({report}, !"0".equals(System.getenv("MUSHROOM_EXPEDITION_HUD_DEBUG")));'
LIVE_VIEW = '"1".equals(System.getenv("MUSHROOM_EXPEDITION_LIVE_VIEW"))'
READY_STATUS = '\t\t\t\tFiles.writeString(status, "ready", StandardOpenOption.CREATE_NEW);'
LEGACY_CAPTURE = '\t\t\t\t\tif (campaignCheckpoints != null && "ready".equals(result)) {'
FRAMERATE = '\t\t\tclient.options.framerateLimit().set(framerate);'
AUTHOR = {'GIT_AUTHOR_NAME': 'Mushroom QA', 'GIT_COMMITTER_NAME': 'Mushroom QA',
          'GIT_AUTHOR_EMAIL': 'qa@invalid', 'GIT_COMMITTER_EMAIL': 'qa@invalid',
          'GIT_AUTHOR_DATE': '2026-12-04T00:00:00Z', 'GIT_COMMITTER_DATE': '2026-12-04T00:00:00Z'}


def runtime_groups(repo, revision, names, fixture_adapter, side, *, hud=True, chat=False):
    groups = {}
    for name in names:
        assisted = fixture_adapter and name in fixture_adapter['segments']
        source = fixture_adapter['runtime_revisions'][side] if assisted else revision
        runtime = display_runtime(repo, source, hud=hud, chat=chat) if hud or chat else source
        groups.setdefault(runtime, []).append(name)
    return groups


def checkout_blobs(repo):
    return {path: git(repo, 'rev-parse', f'HEAD:{path}') for path in (HUD_SOURCE, PROJECTOR, WORLD_VARIETY)}


def body(repo, revision, path):
    return subprocess.check_output(['git', 'show', f'{revision}:{path}'], cwd=repo).decode('utf-8')


def chat_compatibility(repo, revision):
    # Exact source validation belongs to admission and snapshotting. This optional
    # adapter can only identify a legacy launcher if its tree is locally readable.
    listing = subprocess.run(['git', 'ls-tree', '-r', '--name-only', revision, '--', *CHAT_LAUNCH],
                             cwd=repo, capture_output=True, text=True)
    blobs = {}
    if listing.returncode:
        return blobs
    for path in listing.stdout.splitlines():
        script = body(repo, revision, path)
        adapted = script
        for old, new in CHAT_LAUNCH[path]:
            adapted = adapted.replace(old, new, 1)
        if adapted != script:
            blobs[path] = git(repo, 'hash-object', '-w', '--stdin', input=adapted)
    return blobs


def hud_compatibility(repo, revision):
    fallback = checkout_blobs(repo)
    present = set(git(repo, 'ls-tree', '-r', '--name-only', revision, '--', *fallback).splitlines())
    blobs = {path: digest for path, digest in fallback.items() if path not in present}
    hook_path, report = LIFECYCLE, 'report'
    if 'static void configureClient(' not in body(repo, revision, hook_path):
        hook_path, report = SCENARIO, 'status.getParent()'
    old = body(repo, revision, hook_path)
    install = INSTALL.replace('{report}', report)
    new = old
    if 'ExpeditionDebugHud.install(' not in old:
        if old.count(FRAMERATE) != 1:
            raise ValueError('The pinned native client lacks a verified QA display hook')
        new = old.replace(FRAMERATE, FRAMERATE + '\n\t\t\t' + install, 1)
    scenario = new if hook_path == SCENARIO else body(repo, revision, SCENARIO)
    previous_scenario = scenario
    if WORLD_HOOK not in scenario and READY_MARKER in scenario:
        scenario = scenario.replace(READY_MARKER, WORLD_HOOK + READY_MARKER, 1)
    if 'live-view-enabled' not in scenario and READY_STATUS in scenario and LEGACY_CAPTURE in scenario:
        scenario = scenario.replace(
            READY_STATUS, f'\t\t\t\tif ({LIVE_VIEW}) Files.writeString(status.resolveSibling("live-view-enabled"), "1");\n'
            + READY_STATUS, 1)
        scenario = scenario.replace(
            LEGACY_CAPTURE, f'\t\t\t\t\tif (campaignCheckpoints == null && "ready".equals(result) && {LIVE_VIEW}) {{\n'
            '\t\t\t\t\t\tExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());\n'
            '\t\t\t\t\t}\n' + LEGACY_CAPTURE, 1)
    if scenario != previous_scenario:
        if hook_path == SCENARIO:
            new = scenario
        else:
            blobs[SCENARIO] = git(repo, 'hash-object', '-w', '--stdin', input=scenario)
    if new != old:
        blobs[hook_path] = git(repo, 'hash-object', '-w', '--stdin', input=new)
    return blobs


@lru_cache(maxsize=128)
def display_runtime(repo, revision, *, hud=True, chat=False):
    blobs = hud_compatibility(repo, revision) if hud else {}
    if chat:
        blobs.update(chat_compatibility(repo, revision))
    if not blobs:
        return revision
    with TemporaryDirectory(prefix='mushroom-qa-display-index-') as scratch:
        env = {**os.environ, 'GIT_INDEX_FILE': str(Path(scratch) / 'index')}
        git(repo, 'read-tree', revision, env=env)
        for path, digest in blobs.items():
            git(repo, 'update-index', '--add', '--cacheinfo', f'100644,{digest},{path}', env=env)
        tree = git(repo, 'write-tree', env=env)
    if tree == git(repo, 'rev-parse', revision + '^{tree}'):
        return revision
    changed = set(git(repo, 'diff', '--no-renames', '--name-only', revision, tree, '--').splitlines())
    if changed - blobs.keys():
        raise ValueError('The shared Java display changed paths outside its QA runtime')
    return git(repo, '-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', revision,
               env={**os.environ, **AUTHOR}, input=('Install the shared Java QA display and chat\n' if chat
                                                   else 'Install the shared Java QA thought HUD\n'))
