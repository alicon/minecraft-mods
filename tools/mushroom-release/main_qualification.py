"""Qualify recent first-parent main revisions on the existing Java release queue."""

import argparse
from concurrent.futures import CancelledError, ThreadPoolExecutor, wait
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
MAIN_REFRESH_SECONDS = 45
# A backlog of queued builds can fill a short window before either host gets a smoke.
MAIN_WINDOW = 100
CHECKS = {'build (1.21.11, build)': 'build', 'harness': 'harness'}
BEDROCK_CHECKS = {'harness': 'harness', 'bedrock-smoke': 'bedrock-smoke'}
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


def ship_draining(home):
    """Only the stopping application can retire its own active ship phase."""
    status = release.load(home / 'meta-supervisor/application-status.json', {})
    return (status.get('state') == 'draining' and status.get('pid') == os.getppid()
            and status.get('workers', {}).get('ship') == os.getpid())


def main_tip():
    with release.fetch_lock():
        release.git('fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main',
                    stdin=subprocess.DEVNULL, timeout=30)
        tip = release.git('rev-parse', '--verify', 'origin/main^{commit}', text=True).strip()
    if not REVISION.fullmatch(tip):
        raise ValueError('The main release needs a full Git commit')
    return tip


def workflow_request(home, *arguments):
    gh = shutil.which('gh') or home / 'hourly-review/gh'
    result = subprocess.check_output([str(gh), 'run', *arguments, '--repo', REPOSITORY],
                                     stdin=subprocess.DEVNULL, text=True, timeout=30)
    return json.loads(result)


def advancing(base, revision):
    if not base or not REVISION.fullmatch(base) or base == revision:
        return False
    result = subprocess.run(['git', '-C', str(release.REPO), 'merge-base', '--is-ancestor', base, revision],
                            check=False)
    return result.returncode == 0


def qualified_source(home, queue, pins, revision=None, *, checks=CHECKS):
    tip = revision or main_tip()
    if pins and not any(advancing(base, tip) for base in pins):
        return None
    history = [tip] if revision else release.git(
        'rev-list', '--first-parent', f'--max-count={MAIN_WINDOW}', tip, text=True).splitlines()
    commit_filter = ['--commit', revision] if revision else []
    runs = workflow_request(home, 'list', '--branch', 'main', '--event', 'push', '--workflow', 'build.yml',
                            *commit_filter, '--limit', str(MAIN_WINDOW), '--json', 'databaseId,headSha,status')
    latest = {}
    for run in runs:  # gh returns newest first, including runs whose rerun is still pending.
        latest.setdefault(run['headSha'], run)
    for sha in history:
        if sha != tip and pins and not any(advancing(base, sha) for base in pins):
            break  # No earlier first parent can advance either host.
        # Deduplicate first so a queued rerun hides any older result for that SHA.
        if sha not in latest or latest[sha].get('status') == 'queued':
            continue
        run_id = latest[sha]['databaseId']
        run = workflow_request(home, 'view', str(run_id), '--json', 'headSha,status,attempt,jobs')
        if run['headSha'] != sha:
            raise ValueError('The release checks belong to a different commit')
        jobs = {job['name']: job for job in run['jobs']}
        conclusions = [jobs.get(name, {}).get('conclusion') for name in checks]
        if all(result == 'success' for result in conclusions):
            directory = queue / 'main-qualification' / sha
            # Reruns must not overwrite evidence already registered for the other host.
            attempt = directory / f"ci-{run_id}-{run['attempt']}"
            return sha, directory, record_source_checks(sha, attempt, jobs, checks=checks)
        if sha == tip and (run['status'] == 'completed' or any(
                result and result != 'success' for result in conclusions)):
            break  # Only a pending tip permits fallback.
    return None


def record_source_checks(revision, directory, jobs, *, checks=CHECKS):
    records = {}
    for name, kind in checks.items():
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


# Prepared comparisons run after promotion. An earned Survival victory is tracked separately.
END_PRACTICE = {
    'expedition-end-cage.mjs': ('clear-caged-crystals',),
    'expedition-end-crystals.mjs': ('clear-end-crystals',),
    'expedition-dragon-fight.mjs': ('defeat-ender-dragon',),
    'expedition-end-camp.mjs': ('clear-end-crystals', 'defeat-ender-dragon'),
    'expedition-end-water.mjs': ('clear-end-crystals', 'defeat-ender-dragon'),
    'ExpeditionEndVictoryClientScenario.java': ('defeat-ender-dragon',),
    'ExpeditionEndShelterClientScenario.java': ('clear-end-crystals', 'defeat-ender-dragon'),
    'ExpeditionEndCrystalClientScenario.java': ('clear-end-crystals', 'defeat-ender-dragon'),
}


def comparison_stages(files, definitions, smoke):
    affected = {stage for path in files for stage in END_PRACTICE.get(Path(path).name, ())}
    prepared = sorted(affected.intersection(definitions))
    if missing := sorted(affected.difference(definitions)):
        print(f'End practice missing from the public catalog: {missing}', flush=True)
    # Retain a second targeted comparison for a mixed release. An unrelated default smoke
    # already has a native receipt and need not consume eight more pairs before End practice.
    if not prepared or smoke != DEFAULT_SMOKE:
        prepared.append(smoke)
    return prepared


def smoke_case(home, cases, rung, base):
    cases = {case[0]: case for case in cases}
    if rung in ('reach-portal-room', 'locate-stronghold'):
        # #584: a historic pass can predate the torch kit. Keep long concealed routes for the paired runs.
        def equipped(case):
            manifest = release.load(case[2] / 'restore.json')
            slots = manifest['inventory']['slots']
            return not manifest.get('practice', {}).get('approach') and any(
                slot.get('id') == 'minecraft:torch' and slot.get('count', 0) > 0 for slot in slots)

        cases = {key: case for key, case in cases.items() if equipped(case)} or cases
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


def bridge_digest(revision, files, installed):
    """A new patch stack needs a staged build bound to the candidate's exact Git tree."""
    patches = 'tools/playtest-harness/patches'
    lock = 'tools/playtest-harness/bridge.json'
    if lock not in files:
        if any(path.startswith(f'{patches}/mc-agent-mcp-') for path in files):
            raise ValueError('Rebuild the native bridge and update bridge.json for the changed patches')
        return installed
    build = json.loads(release.git('show', f'{revision}:{lock}', text=True))
    tree = release.git('rev-parse', f'{revision}:{patches}', text=True).strip()
    digest = build.get('jar_sha256') if isinstance(build, dict) else None
    if not isinstance(digest, str) or not re.fullmatch('[a-f0-9]{64}', digest) or build.get('patch_tree') != tree:
        raise ValueError('bridge.json must identify the exact patch tree and compiled JAR')
    return digest


def qualify_native(home, directory, lane, base, revision, files, checks):
    from bench import DEFINITIONS, installed_walk_profile, native_bridge
    from bet_selection import exact_java_canary
    from fixtures import practice_cases
    from forward_pass import evidence
    from ladders import load_practice_catalog

    catalog = load_practice_catalog(home, 'mac', 3,
                                    {row['id']: row for row in release.load(DEFINITIONS)})
    rung = smoke_rung(files, catalog.definitions)
    definition = catalog.definitions[rung]
    case = smoke_case(home, practice_cases(catalog.root / 'practice', definition), rung, base)
    if case is None:
        raise ValueError(f'No prepared public start for {rung}')
    profile = installed_walk_profile(home, lane)
    digest = bridge_digest(revision, files, profile.get('bridge_sha256'))
    bridge = native_bridge(home, digest)
    if bridge is None:
        raise ValueError(f'The native bridge {digest} is missing or does not match its checksum')
    baritone = profile.get('baritone_sha256')
    jar = home / 'mac-runtime' / f'baritone-{baritone}.jar' if baritone else None
    gate = {'base': base, 'prepared_ladder': {'version': 3}, 'bridge_sha256': release.sha(bridge),
            'baritone_sha256': {'candidate': baritone}}
    with native_slot(home, lane):
        report = exact_java_canary(home, directory / 'run', lane, revision, gate, definition,
                                   jar, case=case, release_smoke=True, slot_wait=900,
                                   cancelled=lambda: ship_draining(home) or application_paused(home))
    log = report / 'playtest.log'
    text = log.read_text(errors='replace')
    marker = next((marker for marker in definition['pass']['log_markers'] if marker in text), None)
    if marker is None:
        raise ValueError(f'The {rung} smoke needs its native pass marker')
    smoke = {**evidence(log, marker), 'name': f'{rung} on {lane}'}
    if lane == 'linux':
        smoke['runtime'] = release.load(report.parent.parent / 'linux-job.json')['request']
    elif case[2] is not None:
        smoke['fixture_sha256'] = release.load(case[2] / 'fixture.json')['sha256_of_tar']
    return {'source': 'main', 'revision': revision, 'target': f'{lane}-java', 'build': checks['build'],
            'tests': [checks['harness']], 'smoke': smoke, 'bridge_sha256': gate['bridge_sha256'],
            'baritone_sha256': baritone, 'stages': comparison_stages(files, catalog.definitions, rung)}


def qualify_main(home, register, *, revision=None):
    """Save per-host receipts for the exact green main commit. The queue owns promotion."""
    queue = home / 'releases'
    clear_interrupted_hold(home)
    if application_paused(home):
        return
    lanes = ('linux', 'mac')

    def live_pins():
        return {lane: release.load(queue / f'production-{lane}-java.json', {}).get('revision', '') for lane in lanes}

    initial = live_pins()
    active = {}
    attempted = set()
    refresh = None if revision else MAIN_REFRESH_SECONDS
    with ThreadPoolExecutor(max_workers=len(lanes)) as executor:
        while True:
            idle = [lane for lane in lanes if lane not in active]
            live = live_pins()
            pins = {live[lane] for lane in idle}
            # A busy main can keep the two hosts alternating forever. After
            # both ship, drain in-flight work so the app can load their common
            # pin, run retention and pick up changes to the release code.
            shipped = all(live[lane] and live[lane] != initial[lane] for lane in lanes)
            start = idle and not shipped and not application_paused(home) and not ship_draining(home)
            selected = qualified_source(home, queue, pins, revision) if start else None
            if selected and not ship_draining(home):
                candidate, directory, checks = selected
                for lane in idle:
                    if (lane, candidate) not in attempted:
                        attempted.add((lane, candidate))
                        active[lane] = executor.submit(qualify_lane, home, register, lane, candidate, directory, checks)
            if not active:
                return
            # The application already owns the ship phase. Refresh an idle host
            # here while the other canary retains its worker and native seat.
            done, _ = wait(active.values(), timeout=refresh)
            for lane, attempt in list(active.items()):
                if attempt in done:
                    attempt.result()
                    del active[lane]
            if not active:
                return


def qualify_lane(home, register, lane, revision, directory, checks):
    from forward_pass import ForwardCheckFailed

    if application_paused(home):
        return
    queue = home / 'releases'
    base = release.load(queue / f'production-{lane}-java.json', {}).get('revision', '')
    if not advancing(base, revision):
        return
    candidate_id = f'{lane}-java-{revision}'
    work = queue / candidate_id
    candidate = release.load(work / 'release.json', {})
    if (work / 'qualification.json').is_file() or candidate.get('status') in {'live', 'blocked', 'canceled'}:
        return
    status_path = directory / f'{lane}.json'
    state = release.load(status_path, {})
    if state.get('base') == base and (state.get('state') == 'failed' or state.get('retry_at', 0) > time.time()):
        return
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
    except CancelledError as error:
        # Only queued requests can withdraw. Keep prior failures and allow immediate retry.
        print(f'{candidate_id}: {error}', flush=True)
    except ForwardCheckFailed as error:
        # Retry once before final failure. A native canary can fail in setup before the player acts.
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
        smoke = evidence.get('smoke', {})
        if lane == 'mac' and smoke.get('fixture_sha256'):
            from mac_retention import discard_mac_fixture_copy

            discard_mac_fixture_copy(Path(attempt) / 'run', {
                'host': lane, 'returncode': smoke['exit_code'], 'report': str(Path(smoke['log']).parent),
                'fixture_sha256': smoke['fixture_sha256'],
            }, home / 'bench/retention.jsonl')
