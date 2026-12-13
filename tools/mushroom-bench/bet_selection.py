"""Promote exact native passes through the existing release coordinator."""

import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import subprocess
import sys

from bench_mix import request_work
from fixtures import cases, read_json, sha256
from forward_pass import ForwardCheckFailed, land_on_main, promote as promote_forward, promotion_matches
from kb import KNOWLEDGE_DATABASE, writer
from linux_worker import launch_linux_trial
from worker import admit_workers, clean_source_build, launch_trial, snapshot, unpack
from pool_supervisor import ROSTER_NAME, benchmark_host_receipts, prepared_roster_version, require_benchmark_pass


def exact_java_canary(home, root, lane, revision, gate, definition, profile_path=None, *,
                      case=None, release_smoke=False, slot_wait=3600, cancelled=None):
    from bench import native_bridge

    runtime = home / 'mac-runtime'
    bridge = native_bridge(home, gate['bridge_sha256'])
    if not gate['bridge_sha256'] or bridge is None:
        raise ValueError('The exact bridge from the gate is unavailable for the canary')
    archive, digest = snapshot(revision, home / 'bench/snapshots')
    if case is None:
        case, = cases(home / 'bench/fixtures', definition, 1)
    definition = {**definition, 'environment': {**definition.get('environment', {}),
                                                'MUSHROOM_EXPEDITION_POLICY': 'rules' if gate.get('prepared_ladder') else 'fleet-hybrid',
                                                'MUSHROOM_EXPEDITION_LIVE_VIEW': '0',
                                                'MUSHROOM_EXPEDITION_WATCHER': '0'}}
    if profile_path:
        profile_digest = gate['baritone_sha256']['candidate']
        if sha256(profile_path) != profile_digest:
            raise ValueError('The Baritone canary needs the exact gated pathfinder artifact')
        definition['baritone_sha256'] = profile_digest
        definition['environment'].update(MUSHROOM_EXPEDITION_BARITONE_JAR=str(profile_path),
                                          MUSHROOM_EXPEDITION_BARITONE_RENDER_DEBUG='1',
                                          MUSHROOM_EXPEDITION_WALK_DRIVER='baritone')
    pool = home / 'dads-beast'
    if lane == 'linux':
        from gate_runtime import prepare_linux_revisions

        prepare_linux_revisions(home, gate['base'], [revision], bridge_sha256=gate['bridge_sha256'] if release_smoke else None)
    with request_work(pool, lane, 'exploration', enabled=release_smoke), \
         request_work(pool, lane, 'release', enabled=release_smoke):
        (slot, lease), = admit_workers(pool, 1, slot_wait, lane, defer_to_gate=True,
                                       gate_priority=release_smoke, release_smoke=release_smoke, cancelled=cancelled)
    with lease:
        if lane == 'linux':
            result = launch_linux_trial(pool, digest, gate['bridge_sha256'], revision, root, definition, case, slot, 20,
                                        Event())
        else:
            with TemporaryDirectory(prefix='mushroom-release-canary-', dir='/private/tmp') as source:
                work = Path(source)
                unpack(archive, digest, work, revision)
                result = launch_trial(runtime, bridge, revision, work, root, definition, case, slot, lease, 20, Event())
    if result['outcome'] != 'pass':
        failure = ForwardCheckFailed if release_smoke and result['outcome'] != 'fail-harness' else RuntimeError
        raise failure(f'The release canary needs a scored native pass. Evidence {result["report"]}')
    return Path(result['report'])


def gate_canary(home, lane, revision, gate):
    prepared = gate.get('prepared_ladder')
    results = (home / 'bench/ladders' / lane / f"v{prepared['version']}" / 'results' if prepared
               else home / 'bench/results')
    profile = (gate.get('baritone_sha256') or {}).get('candidate')
    origin = 'assisted' if prepared else 'natural'
    for attempt in gate['attempts'].get(revision, []):
        for path in results.glob(f'*/{attempt}.json'):
            receipt = read_json(path)
            if (receipt.get('revision') != revision or receipt.get('hosts') != [lane]
                    or receipt.get('bridge_sha256') != gate['bridge_sha256']
                    or prepared and receipt.get('ladder_roster') != prepared):
                continue
            for segment in receipt.get('segments', {}).values():
                for case in segment.get('runs', []):
                    if (case.get('origin') != origin or case.get('outcome') != 'pass'
                            or case.get('returncode') != 0):
                        continue
                    report = Path(case['report'])
                    if clean_source_build(report, revision, profile):
                        return report
    raise RuntimeError(f'The {lane} pass needs an exact {origin} public canary from the same bridge')


def linux_canary(home, revision, gate):
    return gate_canary(home, 'linux', revision, gate)



def prepared_version(home, lane):
    version = prepared_roster_version(home / 'bench/ladders' / lane)
    return version if version >= 2 else None


def private_roster(home, lane, version=None, manifest='roster.json'):
    if not isinstance(manifest, str) or not ROSTER_NAME.fullmatch(manifest):
        raise ValueError('Invalid prepared gate roster name')
    location = home / 'bench' / 'held-out' / lane
    version = version if version is not None else prepared_version(home, lane)
    return (location / f'prepared-v{version}' if version is not None else location) / manifest


def needs_private_recheck(home, row):
    path = home / 'bench' / 'gates' / f'{row["candidate"]}.json'
    try:
        gate = benchmark_host_receipts(path, row['candidate']).get(row['lane'], {})
    except FileNotFoundError:
        return True
    prepared = gate.get('prepared_ladder') or {}
    roster = private_roster(home, row['lane'], prepared.get('version'), prepared.get('manifest', 'roster.json'))
    return (not roster.is_file() or gate.get('held_out', {}).get('verdict') != 'PASS'
            or gate.get('held_out_roster', {}).get('sha256') != sha256(roster))


def confirmed_pass(home, row):
    if needs_private_recheck(home, row):
        raise ValueError('Autonomous release requires a PASS on the currently installed private roster')
    gate = require_benchmark_pass(home, row['candidate'], host=row['lane'], base=row['base'], frozen_roster=True)
    digest = hashlib.sha256(json.dumps(gate, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    with writer(home / KNOWLEDGE_DATABASE) as db:
        expected = db.execute('SELECT receipt_sha256 FROM gate_generation WHERE generation=? AND verdict=?',
                              (row['generation'], 'PASS')).fetchone()
    declared = row.get('profile_sha256') or (gate.get('baritone_sha256') or {}).get('base')
    if (gate.get('baritone_sha256') or {}).get('candidate') != declared:
        raise ValueError('The promoted walk driver differs from the exact tracked candidate profile')
    if expected != (digest,) or gate.get('override') or not gate.get('measured_scope'):
        raise ValueError('Autonomous release requires the same measured PASS recorded for this generation')
    return gate


def deploy(home, repo, directory, row, definitions):
    from bench import installed_walk_profile, production_pin

    revision, lane = row['candidate'], row['lane']
    release = home / 'releases' / f'production-{lane}-java.json'
    pin = read_json(release) if release.is_file() else {}
    live = production_pin(home, lane)
    gate = confirmed_pass(home, row)
    already_live = pin.get('revision') == live and promotion_matches(pin, row, gate)
    if not already_live and live != row['base']:
        pin = promote_forward(home, repo, directory, row, gate, definitions, live)
    elif not already_live:
        tool = [sys.executable, str(repo / 'tools/mushroom-release/release.py'), '--qa-home', str(home)]

        def coordinate(*args):
            return subprocess.check_output([*tool, *args], cwd=repo, stdin=subprocess.DEVNULL, text=True).strip()

        existing = home / 'releases' / f'{lane}-java-{revision}' / 'release.json'
        release_id = f'{lane}-java-{revision}'
        if not existing.exists():
            release_id = coordinate('submit', f'{lane}-java', revision, '--owner', '#290 autonomous selection',
                                    '--issue', f'#{row["issue"]}')
        if read_json(existing)['status'] in ('queued', 'staging', 'staging-failed'):
            coordinate('stage', release_id)
        if gate.get('prepared_ladder'):
            digest = (gate.get('baritone_sha256') or {}).get('candidate')
            profile = (Path(row['profile_path']) if row.get('profile_path') else
                       home / 'mac-runtime' / f'baritone-{digest}.jar')
            profile_args = ['--baritone-jar', str(profile)] if lane == 'mac' and digest else []
            adapter = gate.get('fixture_adapter', {})
            if adapter.get('runtime_revisions', {}).get('candidate', revision) == revision:
                report = gate_canary(home, lane, revision, gate)
            else:
                # The fixture overlay never enters the release. Exercise the
                # original commit with the same native bridge before installing it.
                for attempt in range(1, 3):
                    canary = directory / f'{lane}-exact-release-canary-{attempt}'
                    if canary.exists():
                        continue
                    report = exact_java_canary(home, canary, lane, revision, gate, definitions['S1-stone'],
                                               profile if profile_args else None)
                    break
                else:
                    raise RuntimeError('Exact release canary retries exhausted')
        elif lane == 'mac':
            attempt = next((index for index in range(1, 3)
                            if not (directory / f'native-canary-{index}').exists()), None)
            if attempt is None:
                raise RuntimeError('Release canary retries exhausted')
            digest = (gate.get('baritone_sha256') or {}).get('candidate')
            profile = None
            if digest:
                profile = (Path(row['profile_path']) if row.get('profile_path') else
                           home / 'mac-runtime' / f'baritone-{digest}.jar')
            report = exact_java_canary(home, directory / f'native-canary-{attempt}', lane, revision, gate,
                                       definitions['S0-adopt'], profile)
            profile_args = ['--baritone-jar', str(profile)] if profile else []
        else:
            report = linux_canary(home, revision, gate)
            profile_args = []
        land_on_main(home, repo, row, live, revision)
        coordinate(f'promote-{lane}-java', release_id, '--native-report', str(report), *profile_args)
        pin = read_json(release)
        if pin.get('revision') != revision or pin.get('benchmark_gate') != gate:
            raise RuntimeError('The release coordinator did not confirm the exact production pin')
    if production_pin(home, lane) != pin['revision']:
        raise RuntimeError('The configured pool pin and the release receipt disagree')
    if (pin.get('qualified_release') or {}).get('forwarded_gate'):
        expected_walking = pin['pin'].get('walking_profile', {}).get('baritone_sha256')
    else:
        expected_walking = (gate.get('baritone_sha256') or {}).get('candidate')
    if installed_walk_profile(home, lane).get('baritone_sha256') != expected_walking:
        raise RuntimeError('The configured walking profile and the native release receipt disagree')
    with writer(home / KNOWLEDGE_DATABASE) as db:
        db.execute("""UPDATE candidate_bet SET state='promoted', updated_at=?
            WHERE issue=? AND state='passed' AND candidate=? AND generation=?""",
                   (pin['at'], row['issue'], revision, row['generation']))


def rebaseline(home, repo, row):
    from bench import installed_walk_profile, production_pin

    lane, revision = row['lane'], row['candidate']
    if prepared_version(home, lane) is not None:
        # The measured public prepared runs are already the new scoreboard baseline.
        return
    start = 'linux-' if lane == 'linux' else ''
    path = home / 'bench/results' / f'baseline-{start}{revision}.json'
    if path.is_file() or production_pin(home, lane) != revision:
        return
    profile_args = []
    if digest := installed_walk_profile(home, lane).get('baritone_sha256'):
        artifact = home / 'mac-runtime' / f'baritone-{digest}.jar'
        profile_args = ['--baritone-jar', str(artifact)]
    subprocess.run([sys.executable, str(Path(__file__).with_name('bench.py')), '--qa-home', str(home),
                    'run', '--host', lane, '--revision', revision, '--baseline', '--after-promotion', '--slot-wait', '3600',
                    *profile_args],
                   cwd=repo, check=True, stdin=subprocess.DEVNULL)
    if not path.is_file():
        raise RuntimeError('The production re-baseline ended without a baseline receipt')
