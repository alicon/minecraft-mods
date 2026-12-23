"""Versioned ladder rosters and comparable native results for the gate and memo."""

from dataclasses import dataclass
from datetime import datetime, timezone
from hashlib import sha256 as hash_bytes
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from typing import Optional

from fixtures import (K, cases, multiverse_route, practice_cases, read_json, sha256,
                      verify_prepared_manifest, write_json)
from java_priority import ROOT, learning_weight
from results import OUTCOMES, classify, read_log, summarize


SPEC = Path(__file__).with_suffix('.json')
CORE = Path(__file__).with_name('segments.json')
HASH = re.compile(r'[a-f0-9]{64}\Z')
REVISION = re.compile(r'[a-f0-9]{40}\Z')
HOSTS = ('mac', 'linux', 'windows')
WINDOW = 10
MAINTENANCE_INTERVAL = 20


def rung_progress(outcomes):
    """Replay the rolling ten-run rule so a 6/10 or 7/10 keeps its prior state."""
    recent = []
    parked = False
    ever_passed = False
    for outcome in outcomes:
        if outcome not in ('pass', 'fail'):
            continue
        recent = (recent + [outcome])[-WINDOW:]
        wins = recent.count('pass')
        ever_passed |= outcome == 'pass'
        if len(recent) == WINDOW:
            if wins >= 8:
                parked = True
            elif wins < 6:
                parked = False
    wins = recent.count('pass')
    return {'parked': parked, 'passed_once': ever_passed, 'wins': wins, 'tries': len(recent),
            'rate': wins / len(recent) if recent else 0.0}


def rung_weights(progress, since_maintenance, *, idle_heartbeat=False):
    maintenance = {
        name for name, state in progress.items()
        if state['parked'] or (state['tries'] >= WINDOW and state['rate'] == 0)
    }
    active = {name: learning_weight((state['wins'] + 1) / (state['tries'] + 2))
              for name, state in progress.items() if name not in maintenance}
    if maintenance and (since_maintenance >= MAINTENANCE_INTERVAL - 1 or (not active and idle_heartbeat)):
        return 'rung-maintenance', {name: 1.0 for name in progress if name in maintenance}
    return 'rung', active


@dataclass(frozen=True)
class LadderRoster:
    root: Path
    host: str
    version: int
    digest: str
    core_digest: str
    definitions_digest: str
    definitions: dict
    starts: dict
    calibration_revision: Optional[str] = None
    manifest: str = 'roster.json'
    cohort_size: int = K

    @property
    def identity(self):
        identity = {'version': self.version, 'sha256': self.digest, 'core_sha256': self.core_digest,
                    'definitions_sha256': self.definitions_digest}
        if self.manifest != 'roster.json':
            identity['manifest'] = self.manifest
        return identity


def definition_file(version):
    return SPEC if version == 1 else SPEC.with_name(f'ladders-v{version}.json')


def expedition_milestones():
    return tuple(name for name, _ in multiverse_route()['MILESTONES'])


def expedition_transitions():
    phases = expedition_milestones()
    return set(zip(phases, phases[1:]))


def roster_manifest(scope):
    if scope is None:
        return 'roster.json'
    key = hash_bytes(json.dumps(sorted(set(scope))).encode()).hexdigest()[:16]
    return f'roster-{key}.json'


def require_prepared_route(ladder, core, *, scope=None):
    _, required = rung_specs(core, ladder.version)
    wanted = set(required if scope is None else scope)
    if not wanted or not wanted <= required.keys() or ladder.definitions.keys() != wanted:
        raise ValueError('The promotion roster must cover exactly its declared rungs')
    if scope is None:
        validate_route_rungs(ladder.definitions)
    for name, definition in ladder.definitions.items():
        if (definition['start']['origin'] != 'assisted' or definition['start']['kind'] != 'archive'
                or not ladder.starts.get(name) or any(fixture is None for _, _, fixture in ladder.starts[name])):
            raise ValueError(f'The promotion roster needs a prepared save for every start of {name}')


def validate_route_rungs(definitions):
    covered = set()
    route = expedition_transitions()
    for name, definition in definitions.items():
        edge = definition.get('transition')
        if (not isinstance(edge, (list, tuple)) or len(edge) != 2
                or not all(isinstance(phase, str) for phase in edge) or tuple(edge) not in route):
            raise ValueError(f'{name} must identify the route transition it measures')
        if definition.get('milestone_pass') is True:
            edge = tuple(edge)
            if edge in covered:
                raise ValueError(f'Duplicate milestone pass check for {edge[0]} → {edge[1]}')
            covered.add(edge)
    missing = route - covered
    if missing:
        raise ValueError('The promotion roster is missing milestone pass checks: '
                         + ', '.join(f'{start} → {finish}' for start, finish in sorted(missing)))


def prior_ladder_revisions(roster, pin):
    """Only walk the pin's first-parent history, never an unmerged experiment."""
    results = roster.root / 'results'
    if not REVISION.fullmatch(pin) or not results.is_dir() or results.is_symlink():
        return []
    available = {path.name for path in results.iterdir()
                 if REVISION.fullmatch(path.name) and path.name != pin and path.is_dir() and not path.is_symlink()}
    if not available:
        return []
    try:
        history = subprocess.run(['git', 'rev-list', '--first-parent', pin], cwd=ROOT, text=True,
                                 capture_output=True, check=True, timeout=15).stdout.splitlines()
    except (OSError, subprocess.SubprocessError):
        return []
    return [revision for revision in history if revision in available]


def frozen_passes(home, host, version, core, missing):
    """Look for native passes on this host's public roster in production history."""
    root = home / 'bench/ladders' / host / f'v{version}'
    if (root.is_symlink() or (root / 'roster.json').is_symlink()
            or not (root / 'roster.json').is_file() or not (root / 'results').is_dir()):
        return set()
    try:
        release = read_json(home / 'releases' / f'production-{host}-java.json')
        pin = release['revision']
        if (not REVISION.fullmatch(pin) or release['pin']['exact_revision'] != pin
                or release['native']['verified'] is not True):
            return set()
        roster = load_roster(home, host, version, core)
        require_prepared_route(roster, core)
    except (OSError, KeyError, TypeError, ValueError):
        return set()

    passed = set()
    now = datetime.now(timezone.utc)
    for revision in [pin, *prior_ladder_revisions(roster, pin)]:
        try:
            for name, _, score in baseline_results(roster, revision, now, names=missing - passed, exact_source=True):
                if score['pass']:
                    passed.add(name)
        except (OSError, KeyError, TypeError, ValueError):
            continue
        if passed >= missing:
            break
    return passed


def from_scratch_ready(home, ladder, core):
    try:
        require_prepared_route(ladder, core)
    except ValueError:
        return False
    passed = set()
    for host in ('mac', 'linux'):
        path = home / 'bench/ladders' / f'progress-{host}.json'
        if path.is_file():
            progress = read_json(path)
            if progress.get('version') == ladder.version:
                passed.update(name for name, score in progress['rungs'].items() if score.get('passed_once') is True)
    # A frozen cohort does not write to practice history. A native success there
    # satisfies the same one-time prerequisite, without changing practice weights.
    for host in ('mac', 'linux'):
        missing = ladder.definitions.keys() - passed
        if not missing:
            return True
        passed.update(frozen_passes(home, host, ladder.version, core, missing))
    return ladder.definitions.keys() <= passed


def rung_specs(definitions, version=1):
    spec = read_json(definition_file(version))
    rungs = {rung['id']: rung for rung in spec['rungs']}
    if len(rungs) != len(spec['rungs']) or any(rung['parent'] not in definitions for rung in rungs.values()):
        raise ValueError('Every ladder rung needs its own ID and a frozen core parent')
    if version >= 3:
        validate_route_rungs(rungs)
    return spec['version'], rungs


def native_rung(spec, start):
    proof = spec['native_marker']
    return {**spec, 'rung': spec['id'], 'start': start, 'pass': {'status': 'finished', 'native_markers': [proof],
                                                             'log_markers': ['Benchmark native | ' + proof]}}


def load_practice_catalog(home, host, version, core):
    if version < 3 or host not in HOSTS:
        raise ValueError('Public practice pools require a prepared route and a native lane')
    _, specs = rung_specs(core, version)
    root = home / 'bench/ladders' / host / f'v{version}'
    definitions = {name: native_rung(spec, spec['start']) for name, spec in specs.items()}
    digest = sha256(definition_file(version))
    return LadderRoster(root, host, version, digest, sha256(CORE), digest, definitions, {})


def publish_prepared_roster(home, host, version, core, *, sealed=False, fixture_revision=None, scope=None,
                            cohort_size=None):
    _, rungs = rung_specs(core, version)
    if scope is not None:
        wanted = set(scope)
        if not wanted or not wanted <= rungs.keys():
            raise ValueError('The scoped roster must name registered rungs')
        rungs = {name: rung for name, rung in rungs.items() if name in wanted}
    if version < 3 or any(rung['start']['kind'] != 'archive' for rung in rungs.values()):
        raise ValueError('Every route rung needs an archived native verifier before the roster can be published')
    if fixture_revision and (sealed or not REVISION.fullmatch(fixture_revision)):
        raise ValueError('A fixture reference must be an exact commit on the public prepared roster')
    public = None
    if sealed:
        public = load_roster(home, host, version, core, scope=scope)
        require_prepared_route(public, core, scope=scope)
        if cohort_size is not None and cohort_size != public.cohort_size:
            raise ValueError('The sealed roster size must match the public roster')
        cohort_size = public.cohort_size
        from heldout import configured_holdout

        root = home / 'bench/held-out' / host / f'prepared-v{version}'
        if (not root.is_dir() or root.is_symlink() or root.parent.is_symlink() or root.stat().st_mode & 0o077):
            raise ValueError('The sealed prepared roster requires a private fixture directory')
        fixtures = root / f'v{version}' / 'fixtures'
    else:
        root = home / 'bench/ladders' / host / f'v{version}'
        fixtures = root / 'fixtures'
        cohort_size = K if cohort_size is None else cohort_size
    if type(cohort_size) is not int or cohort_size < K:
        raise ValueError(f'A prepared roster requires at least {K} starts')

    target = root / roster_manifest(scope)
    if target.exists() or target.is_symlink():
        raise FileExistsError('A frozen roster already exists at this version')
    entries = {}
    visible_seeds = {seed for rows in public.starts.values() for _, seed, _ in rows} if public else set()
    visible_worlds = {read_json(path / 'fixture.json')['sha256_of_tar']
                      for rows in public.starts.values() for _, _, path in rows} if public else set()
    if sealed:
        for pool in (home / 'bench/ladders').glob(f'*/v{version}/practice'):
            for definition in rungs.values():
                for _, seed, archive in practice_cases(pool, definition):
                    visible_seeds.add(seed)
                    visible_worlds.add(read_json(archive / 'fixture.json')['sha256_of_tar'])
    for name, rung in rungs.items():
        definition = {**rung, 'start': {**rung['start'], 'fixture': f'{name}/fixtures.json'}}
        rows = []
        for _, seed, fixture in cases(fixtures, definition, cohort_size, cohort_size=cohort_size):
            if not fixture.resolve().is_relative_to(fixtures.resolve()) or fixture.is_symlink():
                raise ValueError(f'{name} must use fixtures under its own roster')
            manifest = read_json(fixture / 'fixture.json')
            restore = fixture / 'restore.json'
            verify_prepared_manifest(restore, rung, seed)
            world_digest = manifest['sha256_of_tar']
            restore_digest = sha256(restore)
            if (seed in visible_seeds or world_digest in visible_worlds or not HASH.fullmatch(world_digest)
                    or restore_digest != manifest['restore_sha256']):
                raise ValueError(f'{name} has an invalid or non-disjoint fixture')
            rows.append({'seed': seed, 'sha256_of_tar': world_digest, 'restore_sha256': restore_digest})
        if len({row['seed'] for row in rows}) != cohort_size:
            raise ValueError(f'{name} needs {cohort_size} distinct starts')
        entries[name] = rows

    payload = {'version': version, 'host': host}
    if public:
        payload.update(public_roster=public.identity, segments=entries)
    else:
        payload.update(core_sha256=sha256(CORE), definitions_sha256=sha256(definition_file(version)), rungs=entries)
        if cohort_size != K:
            payload['cohort_size'] = cohort_size
        if fixture_revision:
            payload['calibration_revision'] = fixture_revision
    with TemporaryDirectory(dir=root, prefix='.roster-') as temporary:
        pending = Path(temporary) / target.name
        write_json(pending, payload)
        if public:
            configured_holdout(home, host, public.definitions, ladder=public, manifest=pending)
        os.link(pending, target)
    return target


def load_roster(qa_home, host, version, core, *, scope=None):
    if type(version) is not int or version < 1 or not definition_file(version).is_file():
        raise ValueError('Unknown ladder roster version')
    spec_version, rungs = rung_specs(core, version)
    if type(version) is not int or version != spec_version or host not in HOSTS:
        raise ValueError('Unknown ladder roster version or host')
    root = qa_home / 'bench/ladders' / host / f'v{version}'
    manifest = root / roster_manifest(scope)
    body = manifest.read_bytes()
    data = json.loads(body)
    core_digest = sha256(CORE)
    definitions_digest = sha256(definition_file(version))
    if (data.get('version') != version or data.get('host') != host
            or data.get('core_sha256') != core_digest or data.get('definitions_sha256') != definitions_digest):
        raise ValueError('The ladder roster does not match the frozen rung definitions')
    cohort_size = data.get('cohort_size', K)
    if type(cohort_size) is not int or cohort_size < K or (version < 3 and cohort_size != K):
        raise ValueError('Invalid frozen prepared cohort size')
    calibration = data.get('calibration_revision')
    if calibration is not None and (not isinstance(calibration, str) or not REVISION.fullmatch(calibration)):
        raise ValueError('The calibration revision must be an exact commit SHA')
    entries = data['rungs']
    if not isinstance(entries, dict) or not entries or not entries.keys() <= rungs.keys():
        raise ValueError('The roster must identify known rungs')
    if scope is not None and entries.keys() != set(scope):
        raise ValueError('The prepared roster does not match the declared scope')
    definitions, starts, paired = {}, {}, {}
    for name, rows in entries.items():
        spec = rungs[name]
        if spec['start']['kind'] not in ('staged', 'archive'):
            raise ValueError(f'{name} needs a native prepared start and pass check before installation')
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise ValueError(f'{name} has invalid start entries')
        seeds = [row['seed'] for row in rows]
        if (len(seeds) != cohort_size or any(type(seed) is not int or not -(2**63) <= seed < 2**63 for seed in seeds)
                or len(set(seeds)) != cohort_size):
            raise ValueError(f'{name} requires {cohort_size} distinct frozen Java seeds')
        if version < 3:
            profile = [(row['seed'], row.get('sha256_of_tar'), row.get('restore_sha256')) for row in rows]
            if profile != paired.setdefault(spec['parent'], profile):
                raise ValueError(f'{name} must use the same ordered starting worlds as the other rungs of its parent')
        start = {**spec['start']}
        if start['kind'] == 'staged':
            if any(row.keys() != {'seed'} for row in rows):
                raise ValueError(f'{name} expects staged seed starts')
            start['seeds'] = seeds
        else:
            start['fixture'] = f'{name}/fixtures.json'
        definition = native_rung(spec, start)
        cases_for_rung = cases(root / 'fixtures', definition, cohort_size, cohort_size=cohort_size)
        for row, (_, actual_seed, fixture) in zip(rows, cases_for_rung):
            if fixture is not None:
                hashes = ('sha256_of_tar', 'restore_sha256')
                pinned = read_json(fixture / 'fixture.json')
                if (row['seed'] != actual_seed or any(not HASH.fullmatch(str(row.get(key))) or row[key] != pinned[key]
                                                      for key in hashes)
                        or sha256(fixture / 'restore.json') != row['restore_sha256']):
                    raise ValueError(f'The saved start does not match the frozen ladder roster for {name}')
                if version >= 3:
                    verify_prepared_manifest(fixture / 'restore.json', definition, actual_seed)
        definitions[name] = definition
        starts[name] = cases_for_rung
    return LadderRoster(root, host, version, hash_bytes(body).hexdigest(), core_digest,
                        definitions_digest, definitions, starts, calibration, manifest.name, cohort_size)


def verified_trials(ladder, revision, name, trials):
    expected = {fixture_id: (seed, read_json(fixture / 'fixture.json')['sha256_of_tar'] if fixture else None)
                for fixture_id, seed, fixture in ladder.starts[name]}
    observed = {trial['fixture']: (trial['seed'], trial.get('fixture_sha256')) for trial in trials}
    if len(trials) != len(expected) or observed != expected:
        return False
    reports_root = (ladder.root / 'runs').resolve()
    criteria = ladder.definitions[name]['pass']
    for trial in trials:
        if trial.get('host') != ladder.host or trial.get('outcome') not in OUTCOMES:
            return False
        if trial['outcome'] == 'fail-harness':
            return False
        report = Path(trial['report']).resolve()
        source_lines = read_log(report, 'source-build.txt').splitlines()
        if (not report.is_relative_to(reports_root)
                or not source_lines or source_lines[0].split(',', 1)[0] != f'Revision {revision}'):
            return False
        verdict, _ = classify(report, criteria, trial.get('returncode'), trial.get('timed_out', False))
        if verdict != trial['outcome']:
            return False
    return True


def baseline_results(ladder, revision, at, *, bridge=None, live_view=False, names=None, exact_source=False):
    """Yield complete, independently verified native cohorts at matching conditions."""
    results = ladder.root / 'results' / revision
    identity = ladder.identity
    if results.is_symlink() or results.parent.is_symlink():
        return
    for path in sorted(results.glob('*.json')):
        if path.is_symlink():
            continue
        attempt = read_json(path)
        stamp = attempt.get('finished_at')
        if exact_source and attempt.get('native_revision', revision) != revision:
            continue
        if (attempt.get('revision') != revision or attempt.get('scope') != 'ladder'
                or attempt.get('ladder_roster') != identity or attempt.get('suite_sha256') != ladder.core_digest
                or attempt.get('hosts') != [ladder.host]
                or attempt.get('hud_debug') is not True or attempt.get('live_view') != live_view
                or attempt.get('watcher_enabled') is True
                or attempt.get('chat_debug') is not True or attempt.get('tick_rate') != 20
                or not attempt.get('bridge_sha256') or (bridge and attempt['bridge_sha256'] != bridge) or not stamp):
            continue
        when = datetime.fromisoformat(stamp.replace('Z', '+00:00'))
        if when > at:
            continue
        for name, segment in attempt['segments'].items():
            if name not in ladder.starts or (names is not None and name not in names):
                continue
            trials = segment['runs']
            if exact_source and len({Path(row['report']).resolve() for row in trials}) != len(trials):
                continue
            if not verified_trials(ladder, attempt.get('native_revision', revision), name, trials):
                continue
            summary = summarize(trials)
            if not summary['invalid'] and summary['pass_rate'] is not None:
                yield name, when, {'pass': summary['pass'], 'scored': len(trials),
                                   'attempt': path.name, 'sha256': sha256(path),
                                   'bridge_sha256': attempt['bridge_sha256']}


def baseline_scores(ladder, revision, at, *, bridge=None, live_view=False):
    """Select the latest complete score per rung at matching native conditions."""
    newest = {}
    for name, when, score in baseline_results(ladder, revision, at, bridge=bridge, live_view=live_view):
        if name not in newest or when > newest[name][0]:
            newest[name] = when, score
    return {name: result for name, (_, result) in newest.items()}


def available_roster(qa_home, host, core):
    if host not in HOSTS:
        return None
    root = qa_home / 'bench/ladders' / host
    versions = [int(manifest.parent.name[1:]) for manifest in root.glob('v*/roster.json')
                if re.fullmatch(r'v[1-9][0-9]*', manifest.parent.name)]
    if versions:
        return load_roster(qa_home, host, max(versions), core)
    return None


def gate_scoreboard(ladder, revisions, at, *, bridge):
    scores = {side: baseline_scores(ladder, revision, at, bridge=bridge)
              for side, revision in revisions.items()}
    rows = []
    for name, rung in ladder.definitions.items():
        base, candidate = (scores[side].get(name) for side in ('base', 'candidate'))
        if base and candidate and base['bridge_sha256'] != candidate['bridge_sha256']:
            count = 'Different bridge conditions'
        else:
            count = ' → '.join(f'{item["pass"]}/{item["scored"]}' if item else 'Unmeasured'
                               for item in (base, candidate))
        rows.append(f'- {rung["parent"]} rung {rung["level"]}, {rung["label"]} · {count}')
    return {'roster': ladder.identity, 'scores': scores}, '\n\n**Ladder scores**\n' + '\n'.join(rows)
