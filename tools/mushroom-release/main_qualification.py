"""Qualify the current main snapshot on the existing Java release queue."""

import argparse
from contextlib import closing, contextmanager, suppress
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
from tempfile import mkdtemp
import time

import release

REPOSITORY = 'alicon/minecraft-mods'
ISSUE = '#564'
REVISION = re.compile(r'[0-9a-f]{40}')
RETRY_DELAY = 300
CHECKS = {'build (1.21.11, build)': 'build', 'harness': 'harness'}
SMOKE_PATHS = {
    'expedition-eye-route.mjs': 'locate-stronghold',
    'expedition-home.mjs': 'reach-portal-room',
    'expedition-nether.mjs': 'cross-nether-portal',
}
DEFAULT_SMOKE = 'find-exposed-iron'
MAC_STOP = 'feature-evidence/deep-dive-mode-191/stop'
MAC_STOP_OWNER = 'main release smoke '


def application_paused(home):
    return (home / 'meta-supervisor/application-paused').exists()


def main_tip():
    release.git('fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main',
                stdin=subprocess.DEVNULL, timeout=30)
    tip = release.git('rev-parse', '--verify', 'origin/main^{commit}', text=True).strip()
    if not REVISION.fullmatch(tip):
        raise ValueError('The main release needs a full Git commit')
    return tip


def source_checks(home, revision, directory):
    gh = shutil.which('gh') or home / 'hourly-review/gh'

    def request(*arguments):
        result = subprocess.check_output([str(gh), 'run', *arguments, '--repo', REPOSITORY],
                                         stdin=subprocess.DEVNULL, text=True, timeout=30)
        return json.loads(result)

    runs = request('list', '--branch', 'main', '--commit', revision, '--event', 'push',
                   '--workflow', 'build.yml', '--limit', '10', '--json', 'databaseId,headSha')
    if not runs or runs[0]['headSha'] != revision:
        return None
    run = request('view', str(runs[0]['databaseId']), '--json', 'headSha,jobs')
    if run['headSha'] != revision:
        raise ValueError('The release checks belong to a different commit')
    jobs = {job['name']: job for job in run['jobs']}
    if any(jobs.get(name, {}).get('conclusion') != 'success' for name in CHECKS):
        return None
    records = {}
    for name, kind in CHECKS.items():
        job = jobs[name]
        path = directory / f'{kind}.log'
        marker = f'PASS {name}'
        release.atomic(path, f'Revision {revision}\n{marker}\n{job["url"]}\n'.encode())
        records[kind] = {'log': str(path), 'sha256': release.sha(path), 'marker': marker, 'exit_code': 0}
    return records


def smoke_rung(files, definitions):
    for path in files:
        rung = SMOKE_PATHS.get(path.rsplit('/', 1)[-1])
        if rung in definitions:
            return rung
    return DEFAULT_SMOKE


def smoke_case(home, cases, rung, base):
    cases = {case[0]: case for case in cases}
    database = home / 'knowledge/knowledge.sqlite3'
    if cases and database.is_file():
        with suppress(sqlite3.Error), closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as db:
            recent = db.execute("""SELECT fixture FROM run WHERE segment=? AND outcome='pass'
                ORDER BY (revision=?) DESC, finished_at DESC LIMIT 100""", (rung, base))
            for fixture, in recent:
                if fixture in cases:
                    return cases[fixture]
    return next(iter(cases.values()), None)


def clear_interrupted_hold(home):
    # The caller holds the exclusive main qualification lock. Any marker
    # owned by this phase survived an interrupted invocation.
    marker = home / MAC_STOP
    if marker.is_file() and marker.read_text().startswith(MAC_STOP_OWNER):
        marker.unlink()


@contextmanager
def native_slot(home, lane):
    """Let any current Mac deep dive finish before claiming its usual seat."""
    marker = home / MAC_STOP
    if lane != 'mac' or not marker.parent.is_dir():
        yield
        return
    try:
        with marker.open('x') as hold:
            owner = f'{MAC_STOP_OWNER}{os.getpid()}\n'
            hold.write(owner)
    except FileExistsError:
        raise OSError('The Mac deep-dive seat is already paused by another operator')
    try:
        yield
    finally:
        if marker.is_file() and marker.read_text() == owner:
            marker.unlink()


def qualify_native(home, directory, lane, base, revision, files, checks):
    from bench import DEFINITIONS, installed_walk_profile, native_bridge
    from bet_selection import exact_java_canary
    from fixtures import practice_cases
    from forward_pass import evidence
    from ladders import load_practice_catalog

    # The launcher uses a separately compiled MCP jar. Ordinary main changes
    # inherit it. A patch-stack change needs matching native bridge evidence.
    if any(path.startswith('tools/playtest-harness/patches/mc-agent-mcp-') for path in files):
        raise ValueError('A changed external MCP patch stack needs a qualified native bridge artifact')
    catalog = load_practice_catalog(home, 'mac', 3,
                                    {row['id']: row for row in release.load(DEFINITIONS)})
    rung = smoke_rung(files, catalog.definitions)
    definition = catalog.definitions[rung]
    case = smoke_case(home, practice_cases(catalog.root / 'practice', definition), rung, base)
    if case is None:
        raise ValueError(f'No prepared public start for {rung}')
    profile = installed_walk_profile(home, lane)
    bridge = native_bridge(home, profile.get('bridge_sha256'))
    if bridge is None:
        raise ValueError('The installed native bridge is missing')
    baritone = profile.get('baritone_sha256')
    jar = home / 'mac-runtime' / f'baritone-{baritone}.jar' if baritone else None
    gate = {'base': base, 'prepared_ladder': {'version': 3}, 'bridge_sha256': release.sha(bridge),
            'baritone_sha256': {'candidate': baritone}}
    with native_slot(home, lane):
        report = exact_java_canary(home, directory / 'run', lane, revision, gate, definition,
                                   jar, case=case, release_smoke=True, slot_wait=900)  # a deep-dive trial holds the Mac seat up to ~15 min
    log = report / 'playtest.log'
    text = log.read_text(errors='replace')
    marker = next((marker for marker in definition['pass']['log_markers'] if marker in text), None)
    if marker is None:
        raise ValueError(f'The {rung} smoke needs its native pass marker')
    smoke = {**evidence(log, marker), 'name': f'{rung} on {lane}'}
    if lane == 'linux':
        smoke['runtime'] = release.load(report.parent.parent / 'linux-job.json')['request']
    return {'source': 'main', 'revision': revision, 'target': f'{lane}-java', 'build': checks['build'],
            'tests': [checks['harness']], 'smoke': smoke, 'bridge_sha256': gate['bridge_sha256'],
            'baritone_sha256': baritone, 'stages': [rung]}


def qualify_main(home, register, *, revision=None):
    """Save per-host receipts for the exact green main commit. The queue owns promotion."""
    from forward_pass import ForwardCheckFailed

    queue = home / 'releases'
    clear_interrupted_hold(home)
    if application_paused(home):
        return
    revision = revision or main_tip()
    # Linux first: the Mac smoke may wait a whole deep-dive trial for its seat.
    lanes = ('linux', 'mac')
    production = {lane: release.load(queue / f'production-{lane}-java.json', {}) for lane in lanes}
    if all(production[lane].get('revision') == revision for lane in lanes):
        return
    directory = queue / 'main-qualification' / revision
    directory.mkdir(parents=True, exist_ok=True)
    checks = source_checks(home, revision, directory)
    if not checks:
        return
    for lane in lanes:
        if application_paused(home):
            return
        base = production[lane].get('revision', '')
        if not REVISION.fullmatch(base) or base == revision:
            continue
        candidate_id = f'{lane}-java-{revision}'
        work = queue / candidate_id
        candidate = release.load(work / 'release.json', {})
        if (work / 'qualification.json').is_file() or candidate.get('status') in {'live', 'blocked', 'canceled'}:
            continue
        if subprocess.run(['git', '-C', str(release.REPO), 'merge-base', '--is-ancestor', base, revision],
                          check=False).returncode != 0:
            release.save(directory / f'{lane}.json', {'state': 'blocked', 'reason': 'Main must contain the current pin',
                                                      'base': base, 'revision': revision})
            continue
        status_path = directory / f'{lane}.json'
        state = release.load(status_path, {})
        if state.get('base') == base and (state.get('state') == 'failed' or state.get('retry_at', 0) > time.time()):
            continue
        if not candidate:
            release.submit(argparse.Namespace(revision=revision, target=f'{lane}-java',
                                              owner='Main release', issue=f'{ISSUE} {revision[:12]}'), queue)
        files = release.git('diff', '--name-only', base, revision, text=True).splitlines()
        status = {'base': base, 'revision': revision}
        attempt = mkdtemp(prefix=f'{lane}-', dir=directory)
        try:
            evidence = qualify_native(home, Path(attempt), lane, base, revision, files, checks)
            proof = Path(attempt) / 'qualification.json'
            release.save(proof, evidence)
            register(home, candidate_id, proof)
        except ForwardCheckFailed as error:
            # One retry before a failed smoke is final: a native run can fail in setup before the player acts
            # (78ecde71 on Linux: 'Expected the find-exposed-iron goal and the same living Mushroom' at 1.3 s).
            failures = (state.get('failures', 0) if state.get('base') == base else 0) + 1
            final = failures >= 2
            release.save(status_path, {**status, 'state': 'failed' if final else 'waiting', 'reason': str(error),
                                        'failures': failures, **({} if final else {'retry_at': time.time()})})
            print(f'{candidate_id}: native smoke failed{"" if final else " (retrying once)"}', flush=True)
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
            release.save(status_path, {**status, 'state': 'waiting', 'reason': str(error),
                                        'retry_at': time.time() + RETRY_DELAY})
            print(f'{candidate_id}: waiting for native qualification ({type(error).__name__})', flush=True)
        else:
            release.save(status_path, {**status, 'state': 'qualified', 'receipt': str(proof)})
