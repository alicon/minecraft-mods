"""Apply a measured Java PASS to the current production source and smoke it."""

import argparse
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory, mkdtemp

from convergence_filing import github_client, post_memo
from file_violations import filing_lock
from fixtures import practice_cases, read_json, sha256, write_json
from ladders import load_practice_catalog


class ForwardConflict(ValueError):
    """A review PR has been filed and this bet no longer holds the lane."""


class ForwardCheckFailed(RuntimeError):
    """Build, tests, or the scored native smoke failed on the applied change."""


class ProductionMoved(RuntimeError):
    """Retry the measured change on the pin that took over during release."""


def git(repo, *args):
    return subprocess.check_output(['git', *map(str, args)], cwd=repo, text=True,
                                   stdin=subprocess.DEVNULL).strip()


def merge_tree(repo, live, candidate, *, base=None):
    args = ['git', 'merge-tree', '--write-tree']
    if base:
        args.append(f'--merge-base={base}')
    result = subprocess.run([*args, live, candidate], cwd=repo, capture_output=True, text=True)
    if result.returncode == 1:
        return None
    result.check_returncode()
    return result.stdout.splitlines()[0]


def gate_digest(gate):
    return hashlib.sha256(json.dumps(gate, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def conflict_pr(home, repo, row, live, head):
    branch = f'codex/forward-pass-{row["issue"]}-{row["candidate"][:12]}-{live[:12]}'
    github = github_client(home)
    owner = github.repository.split('/')[0]
    existing = github.request('GET', f'/pulls?state=open&base=main&head={owner}:{branch}')
    if existing:
        return existing[0]['html_url']
    git(repo, 'push', 'origin', f'{head}:refs/heads/{branch}')
    pr = github.request('POST', '/pulls', {
        'title': f'Resolve forward port of the measured PASS for #{row["issue"]}',
        'head': branch, 'base': 'main', 'draft': True,
        'body': (f'The measured candidate `{row["candidate"]}` passed against `{row["base"]}`. '
                 f'The current {row["lane"]} pin is `{live}`. Resolve the overlap, then run '
                 'the build, tests, and the feature’s native smoke before pinning. '
                 f'The frozen gate receipt is on #{row["issue"]}.'),
    })
    return pr['html_url']


def land_on_main(home, repo, row, live, revision):
    for _ in range(3):
        git(repo, 'fetch', 'origin', 'main')
        main = git(repo, 'rev-parse', 'FETCH_HEAD')
        if subprocess.run(['git', 'merge-base', '--is-ancestor', revision, main], cwd=repo).returncode == 0:
            return
        tree = merge_tree(repo, main, revision)
        if not tree:
            raise ForwardConflict(f'Forward port conflicts with main. Review {conflict_pr(home, repo, row, live, revision)}')
        tip = git(repo, 'commit-tree', tree, '-p', main, '-p', revision,
                  '-m', f"Integrate forward promotion for #{row['issue']}")
        if subprocess.run(['git', 'push', 'origin', f'{tip}:refs/heads/main'], cwd=repo).returncode == 0:
            git(repo, 'fetch', 'origin', 'main')
            subprocess.run(['git', 'merge-base', '--is-ancestor', revision, 'FETCH_HEAD'], cwd=repo, check=True)
            return
    raise RuntimeError('Could not integrate the forward port into main')


def evidence(log, marker):
    if marker not in log.read_text(errors='replace'):
        raise RuntimeError(f'Required pass marker missing from {log}')
    return {'log': str(log), 'sha256': sha256(log), 'marker': marker, 'exit_code': 0}


def check_source(home, repo, directory, revision):
    runtime = home / 'mac-runtime'
    env = {**os.environ, 'JAVA_HOME': str(runtime / 'jdk21/Contents/Home'),
           'GRADLE_USER_HOME': str(runtime / 'gradle')}
    with TemporaryDirectory(prefix='mushroom-forward-') as scratch:
        source = Path(scratch) / 'source'
        git(repo, 'worktree', 'add', '--detach', source, revision)
        try:
            checks = (
                ('build', ['./gradlew', ':mushroom-the-yorkie:build', '--no-daemon', '--max-workers=2',
                           '-Ptarget_minecraft_version=1.21.11', '-Pclient_game_tests'], source, 'BUILD SUCCESSFUL'),
                ('harness', [str(runtime / 'bin/node'), '--test', '--test-reporter=tap', *map(str, sorted(
                    (source / 'tools/playtest-harness/src').glob('*.test.js')))],
                 source / 'tools/playtest-harness', '# fail 0'),
            )
            proof = {}
            for name, command, cwd, marker in checks:
                path = directory / f'{name}.log'
                with path.open('wb') as log:
                    result = subprocess.run(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                            stdout=log, stderr=subprocess.STDOUT, timeout=1200)
                if result.returncode:
                    raise ForwardCheckFailed(f'Forward port {name} failed. See {path}')
                proof[name] = evidence(path, marker)
            return proof
        finally:
            git(repo, 'worktree', 'remove', '--force', source)


def smoke_case(home, row, gate, definitions):
    scope = gate['measured_scope']
    claimed = (claim.rsplit(':', 1)[-1] for claim in gate.get('claims', ()))
    rung = row.get('smoke_rung') or next((name for name in claimed if name in scope), scope[0])
    fixture = row.get('smoke_fixture')
    if not gate.get('prepared_ladder'):
        if fixture:
            raise ValueError('A named public smoke fixture requires a prepared gate')
        return definitions[rung], None
    version = gate['prepared_ladder']['version']
    catalog = load_practice_catalog(home, 'mac', version, definitions)
    definition = catalog.definitions[rung]
    case = next((case for case in practice_cases(catalog.root / 'practice', definition)
                 if fixture is None or case[0] == fixture), None)
    if case is None:
        raise ValueError(f'The public {rung} smoke fixture is unavailable')
    return definition, case


def promotion_matches(pin, row, gate):
    forward = (pin.get('qualified_release') or {}).get('forwarded_gate') or {}
    return (not pin.get('owner_cutover') and
            (pin.get('revision') == row['candidate'] and pin.get('benchmark_gate') == gate
             or (forward.get('candidate'), forward.get('base'), forward.get('receipt_sha256')) ==
             (row['candidate'], row['base'], gate_digest(gate))))


def promote(home, repo, directory, row, gate, definitions, live):
    from bench import installed_walk_profile, native_bridge, production_pin
    from bet_selection import exact_java_canary

    candidate, base, lane = row['candidate'], row['base'], row['lane']
    tree = merge_tree(repo, live, candidate, base=base)
    if not tree:
        url = conflict_pr(home, repo, row, live, candidate)
        raise ForwardConflict(f'The measured change conflicts with the current {lane} pin. Review {url}')

    directory = directory / 'forward-release' / live
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    plan = directory / 'revision.json'
    if plan.is_file():
        revision = read_json(plan)['revision']
    else:
        revision = git(repo, 'commit-tree', tree, '-p', live,
                       '-m', f"Forward port measured PASS {candidate[:12]} onto {live[:12]}",
                       '-m', f"Gate control {base}\nGate receipt SHA-256 {gate_digest(gate)}")
        write_json(plan, {'revision': revision})
    if (git(repo, 'rev-parse', f'{revision}^{{tree}}'), git(repo, 'rev-parse', f'{revision}^')) != (tree, live):
        raise ValueError('Saved forward port differs from the measured change and current pin')

    release_dir = Path(__file__).resolve().parents[1] / 'mushroom-release'
    sys.path.insert(0, str(release_dir))
    from java_autopilot import promote as install, production_path, release

    archive = subprocess.check_output(['git', 'archive', '--format=zip', revision], cwd=repo)
    try:
        release.verify_java_content(BytesIO(archive))
    except RuntimeError as error:
        raise ForwardCheckFailed(str(error)) from error

    profile = installed_walk_profile(home, lane)
    walking = gate.get('baritone_sha256') or {}
    digest = walking.get('candidate') if walking.get('base') != walking.get('candidate') else profile.get('baritone_sha256')
    bridge = native_bridge(home, profile.get('bridge_sha256'))
    if bridge is None:
        raise ValueError('The current bridge is unavailable for the forward release')
    proof_file = directory / 'qualification.json'
    if not proof_file.is_file():
        proof = check_source(home, repo, directory, revision)
        definition, case = smoke_case(home, row, gate, definitions)
        smoke_gate = {**gate, 'base': live, 'bridge_sha256': sha256(bridge),
                      'baritone_sha256': {'candidate': digest}}
        jar = Path(row['profile_path']) if row.get('profile_path') else home / 'mac-runtime' / f'baritone-{digest}.jar'
        scratch = Path(mkdtemp(prefix='smoke-', dir=directory))
        report = exact_java_canary(home, scratch / 'run', lane, revision, smoke_gate, definition,
                                   jar if digest else None, case=case, release_smoke=True)
        log = report / 'playtest.log'
        native_log = log.read_text(errors='replace')
        marker = next((marker for marker in definition['pass']['log_markers'] if marker in native_log), None)
        if marker is None:
            raise ForwardCheckFailed(f'The required native smoke marker is missing in {log}')
        smoke = {**evidence(log, marker),
                 'name': row.get('smoke_name', definition['id'])}
        if lane == 'linux':
            smoke['runtime'] = read_json(report.parent.parent / 'linux-job.json')['request']
        write_json(proof_file, {'revision': revision, 'target': f'{lane}-java', 'build': proof['build'],
                                'tests': [proof['harness']], 'smoke': smoke,
                                'bridge_sha256': sha256(bridge), 'baritone_sha256': digest,
                                'stages': gate['measured_scope'],
                                'forward_gate_home': str(row.get('gate_home', home).resolve()),
                                'forwarded_gate': {'candidate': candidate, 'base': base, 'live_base': live,
                                                   'receipt_sha256': gate_digest(gate)}})
    if production_pin(home, lane) != live:
        raise ProductionMoved('The live pin advanced during the forward release checks')
    land_on_main(home, repo, row, live, revision)
    command = [sys.executable, str(release_dir / 'release.py'), '--qa-home', str(home)]
    release_id = subprocess.check_output(
        [*command, 'submit', f'{lane}-java', revision, '--owner', '#290 autonomous selection',
         '--issue', f'#{row["issue"]} forward from {live[:12]}'], cwd=repo, text=True).strip()
    work = home / 'releases' / release_id
    with release.lock(home / 'releases/release.lock'):
        job = release.load(work / 'release.json')
        qualification = read_json(proof_file)
        try:
            install(home, job, work, qualification)
        except (ValueError, RuntimeError) as error:
            if production_pin(home, lane) != live:
                raise ProductionMoved('The live pin advanced during installation') from error
            raise
        release.save(work / 'qualification.json', qualification)
        release.save(work / 'release.json', {**job, 'status': 'live', 'updated_at': release.timestamp()})
        pin = release.load(production_path(home, job))
    if pin.get('revision') != revision or not promotion_matches(pin, row, gate):
        raise RuntimeError('The release coordinator did not confirm the exact forward port')
    return pin


def main():
    """Adopt a completed gate from an isolated evidence home without rerunning it."""
    from bench import DEFINITIONS, production_pin
    from bet_selection import confirmed_pass
    from gate_transfer import wait_for_exit
    from kb import KNOWLEDGE_DATABASE, writer
    from pool_supervisor import benchmark_host_receipts

    parser = argparse.ArgumentParser(description=main.__doc__)
    parser.add_argument('home', type=Path)
    parser.add_argument('gate_home', type=Path)
    parser.add_argument('directory', type=Path)
    parser.add_argument('issue', type=int)
    parser.add_argument('lane', choices=('mac', 'linux'))
    parser.add_argument('candidate')
    parser.add_argument('base')
    parser.add_argument('smoke_rung')
    parser.add_argument('smoke_fixture')
    parser.add_argument('smoke_name')
    parser.add_argument('--wait-pid', type=int)
    args = parser.parse_args()
    if args.wait_pid:
        wait_for_exit(args.wait_pid)
    path = args.gate_home / 'bench/gates' / f'{args.candidate}.json'
    with filing_lock(args.directory / 'forward.lock'):
        gate = benchmark_host_receipts(path, args.candidate).get(args.lane, {})
        if not gate.get('completed_at'):
            raise RuntimeError(f"The gate exited without a scored receipt. {gate.get('reason')}")
        if gate.get('verdict') != 'PASS':
            print(f"Forward release prerequisite: {gate.get('verdict')} · {gate.get('reason')}", flush=True)
            return
        digest = gate_digest(gate)
        with writer(args.gate_home / KNOWLEDGE_DATABASE) as db:
            generation, = db.execute('SELECT generation FROM gate_generation WHERE receipt_sha256=? AND verdict=?',
                                     (digest, 'PASS')).fetchone()
        row = {**vars(args), 'generation': generation, 'profile_sha256': (gate.get('baritone_sha256') or {}).get('candidate')}
        gate = confirmed_pass(args.gate_home, row)
        definitions = {item['id']: item for item in read_json(DEFINITIONS)}
        repo = Path(__file__).resolve().parents[2]
        github = github_client(args.home)
        path = args.home / 'releases' / f'production-{args.lane}-java.json'
        while True:
            live = production_pin(args.home, args.lane)
            pin = read_json(path)
            try:
                if not promotion_matches(pin, row, gate) or pin.get('revision') != live:
                    pin = promote(args.home, repo, args.directory, row, gate, definitions, live)
            except ProductionMoved as error:
                print(error, flush=True)
                continue
            except (ForwardConflict, ForwardCheckFailed) as error:
                print(error, flush=True)
                post_memo(github, args.directory / 'forward-blocked', digest, str(error),
                          marker_namespace='mushroom-forward-blocked', issue=args.issue)
                return
            break
        post_memo(github, args.directory / 'forward-promotion', digest,
                  f"Automatically promoted the measured candidate `{args.candidate}` as `{pin['revision']}` "
                  f"on {args.lane}, carried forward onto `{live}`. The build, harness tests and "
                  f"native {args.smoke_name} smoke passed. Gate receipt SHA-256 `{digest}`.",
                  marker_namespace='mushroom-forward-promotion', issue=args.issue)
        if args.issue == 301 and github.request('GET', '/issues/301')['state'] == 'open':
            github.request('PATCH', '/issues/301', {'state': 'closed', 'state_reason': 'completed'})


if __name__ == '__main__':
    sys.modules['forward_pass'] = sys.modules[__name__]
    main()
