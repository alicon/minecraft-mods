"""Independently qualify reviewed QA candidates using their real native runner."""

import argparse
import fcntl
import io
from pathlib import Path
import subprocess
import tempfile
import time
import zipfile

from incident_candidates import INCIDENT_ID, git, write_artifact
from incidents import read_packet
import java_feeding as feeding
from supervisor import QA_HOME, epoch, write_json
from control import APPLICATION_PAUSE, application_control

TRIALS = ('baseline', 'candidate', 'guard')
TERMINAL = {'promoted', 'withheld', 'superseded', 'rolled_back'}
GUARD_INTERVAL = 6 * 60 * 60
CONFIRM_REGRESSION_INTERVAL = 60


def recipe(item):
    latest = item.get('latest', {}).get('native_trial') or {}
    if (item.get('platform') == 'Mac · Java' and latest.get('recipe') == feeding.RECIPE
            and latest.get('failure_kind') == 'fixture' and latest.get('assertion') == feeding.CHASE_MISSING
            and type(latest.get('seed')) is int and -2**63 <= latest['seed'] < 2**63
            and feeding.REVISION.fullmatch(latest.get('revision', ''))
            and feeding.DIGEST.fullmatch(latest.get('fixture_sha256', ''))):
        return latest
    return None


def read_job(meta, path):
    artifact = read_packet(path)
    ident = path.name.removesuffix('.pr.json')
    item = read_packet(meta / 'incidents.json').get('incidents', {}).get(ident, {})
    candidate = artifact.get('candidate_revision', '')
    evidence = [item.get('latest', {}), *item.get('history', [])]
    sources = [recipe({'platform': item.get('platform'), 'latest': event}) for event in evidence]
    source = next((item for item in sources if item and item['revision'] == artifact.get('base_revision')), None)
    if (source and INCIDENT_ID.fullmatch(ident) and feeding.REVISION.fullmatch(candidate)
            and review_ready(artifact)
            and artifact.get('base_revision') == source['revision']
            and artifact.get('branch') == f'codex/qa-incident-{ident}'
            and feeding.DIGEST.fullmatch(artifact.get('patch_sha256', ''))):
        return {'incident': ident, 'failure_run': source['run'], 'recipe': source['recipe'],
                'seed': source['seed'], 'baseline': source['revision'], 'candidate': candidate,
                'baseline_fixture': source['fixture_sha256'], 'patch_sha256': artifact['patch_sha256']}
    return None


def review_ready(artifact):
    review = artifact.get('review')
    return isinstance(review, dict) and review.get('decision') == 'ready_for_native'


def still_reviewed(artifact, job):
    return (review_ready(artifact)
            and artifact.get('base_revision') == job.get('baseline')
            and artifact.get('candidate_revision') == job.get('candidate')
            and artifact.get('branch') == f'codex/qa-incident-{job["incident"]}'
            and artifact.get('patch_sha256') == job.get('patch_sha256'))


def pin_pair(meta, proposal, job, scratch):
    """Verify the exact reviewed delta before any source is executed natively."""
    repo = scratch / 'repo.git'
    git(scratch, 'init', '--bare', '--quiet', str(repo))
    baseline, candidate = job['baseline'], job['candidate']
    git(repo, 'fetch', '--quiet', '--no-tags', str(meta / 'incident-sources/repo.git'), baseline)
    bundle = proposal.with_name(job['incident'] + '.bundle')
    git(repo, 'fetch', '--quiet', '--no-tags', str(bundle), proposal_data_branch(job))
    if git(repo, 'rev-parse', 'FETCH_HEAD', text=True).stdout.strip() != candidate:
        raise ValueError('The bundle does not contain the reviewed candidate')
    parents = git(repo, 'rev-list', '--parents', '-n1', candidate, text=True).stdout.split()
    if parents != [candidate, baseline]:
        raise ValueError('The candidate is not an exact one-commit change on the baseline')
    diff = git(repo, 'diff', '--binary', '--no-ext-diff', baseline, candidate).stdout
    if feeding.sha(diff) != job['patch_sha256']:
        raise ValueError('The reviewed patch digest differs from the bundle')
    names = git(repo, 'diff', '--name-only', '-z', baseline, candidate, text=True).stdout.split('\0')[:-1]
    test = read_packet(proposal).get('test', '')
    if feeding.FIXTURE not in names or any(name not in (feeding.FIXTURE, test) for name in names):
        raise ValueError('The feeding trial supports the reviewed fixture and its offline regression')
    if test and test != feeding.FIXTURE and ('..' in Path(test).parts or not (
            Path(test).parent == Path('scripts/tests') and Path(test).name.startswith('test_') and test.endswith('.py')
            or Path(test).parent == Path('tools/playtest-harness/src') and test.endswith(('.test.js', '.test.mjs', '.test.cjs')))):
        raise ValueError('The additional candidate path is not an offline test')
    old = git(repo, 'show', f'{baseline}:{feeding.FIXTURE}').stdout
    new = git(repo, 'show', f'{candidate}:{feeding.FIXTURE}').stdout
    if feeding.sha(old) != job['baseline_fixture']:
        raise ValueError('The recorded fixture digest differs from the pinned baseline')
    offsets = feeding.offsets_only(old, new)
    git(meta / 'incident-sources/repo.git', 'fetch', '--quiet', '--no-tags', str(repo),
        f'+{candidate}:refs/qa/native/{job["incident"]}/{candidate}')
    return repo, offsets


def proposal_data_branch(job):
    return f'refs/heads/codex/qa-incident-{job["incident"]}'


def eligible(home, now):
    if (home / APPLICATION_PAUSE).exists() or (home / 'dads-beast/paused').exists() or not feeding.ready(home):
        return False
    usage = read_packet(home / 'dads-beast/pool-state.json')
    mac = usage.get('mac') or {}
    return (0 <= now - epoch(usage.get('at_utc')) <= 300
            and mac.get('avail_gib', 0) >= 8 and mac.get('memory_pressure') == 1)


def run_variant(home, meta, proposal, job, stage, folder, lease, *, runner=feeding.run, guard_seed=None):
    launcher = (meta / 'native-java-launcher.sh').read_bytes()
    if launcher.count(b'$Format:%H$') != 1:
        raise ValueError('The installed native launcher lacks its revision marker')
    seed = job['seed'] if guard_seed is None else guard_seed
    revision = job['baseline'] if stage == 'baseline' else job['candidate']
    with tempfile.TemporaryDirectory(prefix='mushroom-native-replay-') as directory:
        scratch = Path(directory).resolve()
        repo, positions = pin_pair(meta, proposal, job, scratch)
        checkout = scratch / 'source'
        archive = git(repo, 'archive', '--format=zip', revision).stdout
        with zipfile.ZipFile(io.BytesIO(archive)) as package:
            package.extractall(checkout)
        (checkout / 'gradlew').chmod(0o755)
        driver = checkout / 'scripts/run-mushroom-java-survival.sh'
        driver.write_bytes(launcher.replace(b'$Format:%H$', revision.encode(), 1))
        result = runner(home, checkout, folder, revision, seed, lease)
    if result:
        result.update(launcher_sha256=feeding.sha(launcher), fixture_offsets=positions,
                      report=str(folder.relative_to(home)))
    return result


def qualified(job, stage, result):
    if stage == 'baseline':
        return (result['outcome'] == 'failed' and result.get('failure_kind') == 'fixture'
                and result.get('assertion') == feeding.CHASE_MISSING)
    baseline = job['trials']['baseline']
    return (result['outcome'] == 'passed' and result['owner'] == baseline['owner']
            and result['bridge_sha256'] == baseline['bridge_sha256']
            and result['launcher_sha256'] == baseline['launcher_sha256'])


def promote(home, job, path, now):
    release = path.parents[1] / 'java-feeding-release.json'
    with application_control(home):
        if (home / APPLICATION_PAUSE).exists() or (home / 'dads-beast/paused').exists():
            return
        old = read_packet(release)
        if old.get('job') == str(path.relative_to(home)):
            job.update(state='promoted', monitored_at=old.get('at', now))
        elif (old.get('active') not in (None, job['baseline'])
              and old.get('rolled_back_revision') != job['baseline']):
            job.update(state='superseded', reason='A different Java feeding recipe is active')
        else:
            write_json(release, {'active': job['candidate'], 'previous': old.get('active'),
                                 'job': str(path.relative_to(home)), 'at': now,
                                 'recipe': job['recipe'], 'baseline': job['baseline']})
            job.update(state='promoted', monitored_at=now - GUARD_INTERVAL)
        write_json(path, job)


def step(home, meta, proposal, job, path, now, lease, *, run=run_variant):
    trials = job['trials']
    stage = next((phase for phase in TRIALS if phase not in trials), None)
    if stage is None:
        promote(home, job, path, now)
        return
    folder = Path(tempfile.mkdtemp(prefix=f'{stage}-', dir=path.parent))
    guard = (job['seed'] + 1 + 2**63) % 2**64 - 2**63 if stage == 'guard' else None
    result = None
    try:
        result = run(home, meta, proposal, job, stage, folder, lease, guard_seed=guard)
    except (OSError, subprocess.SubprocessError):
        result = None
    except ValueError as error:
        job.update(state='withheld', reason=str(error))
    else:
        if result is not None:
            trials[stage] = result
            if not qualified(job, stage, result):
                job.update(state='withheld', reason=f'{stage} did not meet the independent native assertion')
            else:
                job.update(state='verified' if stage == 'guard' else 'comparing', retry_at=0)
                job.pop('reason', None)
    if result is None and job['state'] != 'withheld':
        failures = job.setdefault('incomplete', {})
        failures[stage] = failures.get(stage, 0) + 1
        job.update(state='waiting' if failures[stage] < 3 else 'withheld',
                   reason=f'{stage} did not produce a native verdict', retry_at=now + 300 * failures[stage])
    write_json(path, job)
    if job['state'] == 'verified':
        promote(home, job, path, now)


def monitor(home, meta, directory, now, lease):
    release = directory / 'java-feeding-release.json'
    active = read_packet(release)
    rel = active.get('job', '')
    if not isinstance(rel, str) or not rel:
        return
    path = (home / rel).resolve()
    if path.parent.parent != directory.resolve() or path.name != 'evaluation.json':
        return
    job = read_packet(path)
    observations = job.get('monitoring', [])
    recent = observations[-1] if observations else {}
    interval = (CONFIRM_REGRESSION_INTERVAL
                if recent.get('outcome') == 'failed' and recent.get('failure_kind') == 'fixture'
                else GUARD_INTERVAL)
    if (job.get('state') != 'promoted' or active.get('active') != job.get('candidate')
            or now < job.get('monitored_at', 0) + interval):
        return
    proposal = path.with_name(job['incident'] + '.pr.json')
    if not still_reviewed(read_packet(proposal), job):
        return
    index = job.get('monitor_count', 0)
    seed = (job['seed'] + index + 2 + 2**63) % 2**64 - 2**63
    folder = Path(tempfile.mkdtemp(prefix='monitor-', dir=path.parent))
    try:
        result = run_variant(home, meta, proposal, job, 'monitor', folder, lease, guard_seed=seed)
    except (OSError, ValueError, subprocess.SubprocessError):
        result = None
    job.update(monitored_at=now, monitor_count=index + 1)
    accepted = (job.get('trials') or {}).get('candidate') or {}
    if result and all(result.get(key) == accepted.get(key) for key in (
            'owner', 'bridge_sha256', 'launcher_sha256', 'fixture_sha256')):
        observations = [*observations, result][-8:]
        job['monitoring'] = observations
        regressions = observations[-2:]
        if len({item['seed'] for item in regressions
                if item['outcome'] == 'failed' and item.get('failure_kind') == 'fixture'}) == 2:
            with application_control(home):
                if read_packet(release) == active:
                    write_json(release, dict(active, active=active['previous'] or job['baseline'],
                                            rolled_back_at=now, rolled_back_revision=job['candidate']))
                    job.update(state='rolled_back', reason='The native fixture failure returned on two seeds')
    write_json(path, job)


def tick(home, now=None):
    now = time.time() if now is None else now
    meta = home / 'meta-supervisor'
    if not eligible(home, now) or not (meta / 'native-java-launcher.sh').is_file():
        return
    directory = meta / 'native-evaluations'
    directory.mkdir(mode=0o700, exist_ok=True)
    with (directory / 'runner.lock').open('a') as lease:
        try:
            fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        for proposal in sorted((meta / 'incident-receipts').glob('*.pr.json')):
            ident = proposal.name.removesuffix('.pr.json')
            artifact = read_packet(proposal)
            candidate = artifact.get('candidate_revision', '')
            if not INCIDENT_ID.fullmatch(ident) or not feeding.REVISION.fullmatch(candidate):
                continue
            root = directory / (ident + '-' + candidate)
            path = root / 'evaluation.json'
            state = read_packet(path)
            if not state:
                match = read_job(meta, proposal)
                if match is None:
                    continue
                state = dict(match, state='queued', trials={})
            if (not still_reviewed(artifact, state) or state['state'] in TERMINAL or state.get('retry_at', 0) > now):
                continue
            root.mkdir(mode=0o700, exist_ok=True)
            pinned = root / proposal.name
            if not pinned.is_file():
                try:
                    write_artifact(root / (ident + '.bundle'), (proposal.parent / (ident + '.bundle')).read_bytes())
                    write_json(pinned, artifact)
                except OSError:
                    continue
            write_json(path, state)
            step(home, meta, pinned, state, path, now, lease.fileno())
            return
        monitor(home, meta, directory, now, lease.fileno())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    tick(parser.parse_args().qa_home)
