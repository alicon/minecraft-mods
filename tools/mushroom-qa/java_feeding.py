"""Fixed native assertion and disposable runner for the Java feeding fixture."""

import hashlib
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess

FIXTURE = ('mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest/java/'
           'dev/alicon/mushroomyorkie/entity/ExpeditionFeedingClientScenario.java')
RECIPE = 'java-feeding-v1'
ISOLATION = 'tools/playtest-harness/fixtures/java-feeding-isolation.json'
ISOLATION_INIT = 'scripts/mushroom-feeding-config.init.gradle'
ISOLATION_INIT_INSTALLED = 'mushroom-feeding-config.init.gradle'
SCENARIO = 'Recall and feed Mushroom at camp'
CHASE_MISSING = 'Feeding fixture never observed Mushroom chasing the sheep'
FAILED_ASSERTIONS = (
    CHASE_MISSING,
    'Expected the original dog to heal and exactly one portion of mutton to be consumed',
    'The owner chased the dog instead of bringing him back to camp',
    'The controller did not complete native feeding at camp',
)
REVISION = re.compile(r'[0-9a-f]{40}')
DIGEST = re.compile(r'[0-9a-f]{64}')
UUID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
READY = re.compile(r'Expedition Survival ready: seed=(-?\d+) world=Codex Expedition Survival owner=(' + UUID + r')')
HEALED = re.compile(r'Expedition native feeding passed: dog=(' + UUID + r') health=(\d+\.\d+) mutton=(\d+)')
SPAWN = re.compile(r'\b(dog|sheep)\.setPos\(Vec3\.atBottomCenterOf\(camp\.east\((\d+)\)\)\);')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def isolation_digest(data):
    profile = json.loads(data)
    if (not isinstance(profile, dict) or set(profile) != {'structureScentingEnabled'}
            or profile['structureScentingEnabled'] is not False):
        raise ValueError('Feeding isolation can only disable incidental structure scenting in the fixture')
    return sha(data)


def offsets_only(baseline, candidate):
    """The proposal can move the animals within the pen, leaving all checks identical."""
    def normalize(source):
        if b'\\u' in source:
            raise ValueError('Feeding source cannot hide code in Unicode escapes')
        text = '\n'.join(line.strip() for line in source.decode().splitlines()
                         if line.strip() and not line.lstrip().startswith('//'))
        offsets = SPAWN.findall(text)
        if [animal for animal, _ in offsets] != ['dog', 'sheep']:
            raise ValueError('Feeding fixture must have exactly two reviewed spawn calls')
        return SPAWN.sub(lambda hit: hit[0].replace(f'({hit[2]})', '(OFFSET)'), text), [int(n) for _, n in offsets]
    original, before = normalize(baseline)
    changed, after = normalize(candidate)
    dog, sheep = after
    if original != changed or before == after or not 2 <= dog < sheep <= 8:
        raise ValueError('Feeding candidate can only adjust bounded spawn offsets')
    return {'baseline': before, 'candidate': after}


def text(path, limit=512_000):
    try:
        with path.open('rb') as stream:
            stream.seek(max(0, path.stat().st_size - limit))
            return stream.read(limit).decode(errors='replace').strip()
    except OSError:
        return ''


def proof(report, *, seed=None, revision=None, digest=None, code=None):
    """Read the native verifier and require the exact staged build and original dog."""
    build = text(report / 'feeding-fixture-build', 140).split()
    launch = text(report / 'campaign-launch', 1000).splitlines()
    if (len(build) != 2 or not REVISION.fullmatch(build[0]) or not DIGEST.fullmatch(build[1])
            or revision is not None and build[0] != revision
            or digest is not None and build[1] != digest
            or 'mode=staged' not in launch or 'stage=feeding' not in launch):
        return None
    log = '\n'.join(text(report / name) for name in ('game.log', 'game-stderr.log'))
    ready = READY.findall(log)
    if len(ready) != 1 or (seed is not None and int(ready[0][0]) != seed):
        return None
    fixed = {'recipe': RECIPE, 'seed': int(ready[0][0]), 'revision': build[0], 'fixture_sha256': build[1],
             'owner': ready[0][1], 'run': report.name}
    isolation = text(report / 'feeding-fixture-config', 100)
    if isolation:
        if isolation.startswith('gradle-v1 '):
            fixed['fixture_config_stage'] = 'gradle-v1'
            isolation = isolation.removeprefix('gradle-v1 ')
        if not DIGEST.fullmatch(isolation):
            return None
        fixed['fixture_config_sha256'] = isolation
    verdicts = re.findall(r'^BUILD (SUCCESSFUL|FAILED) in ', log, re.M)
    checks = HEALED.findall(log)
    if checks and len(checks) == 1 and verdicts == ['SUCCESSFUL'] and code in (None, 0):
        dog, health, mutton = checks[0]
        if (dog == text(report / 'feeding-companion', 80) and 7 < float(health) <= 20
                and mutton == '1' and text(report / 'status', 80) == 'finished'):
            return dict(fixed, outcome='passed', dog=dog, health=float(health), mutton=int(mutton))
    if not checks and verdicts == ['FAILED'] and code != 0:
        matched = [message for message in FAILED_ASSERTIONS if f'AssertionError: {message}' in log]
        if len(matched) == 1:
            kind = ('fixture' if matched[0] == CHASE_MISSING else
                    'controller' if matched[0] in FAILED_ASSERTIONS[2:] else 'gameplay')
            return dict(fixed, outcome='failed', assertion=matched[0], failure_kind=kind)
    return None


def ready(home):
    runtime = home / 'mac-runtime'
    return all((runtime / name).is_file() for name in (
        'jdk21/Contents/Home/bin/java', 'bin/node', 'mc-agent-mcp-stay-pose-dev.jar', 'mushroom-background.jar'))


def run(home, checkout, output, revision, seed, lease):
    """Use the ordinary rendered Java launcher in a fresh QA checkout."""
    if not ready(home):
        raise OSError('The Mac native QA runtime is unavailable')
    runtime = home / 'mac-runtime'
    java = runtime / 'jdk21/Contents/Home'
    jar = runtime / 'mc-agent-mcp-stay-pose-dev.jar'
    port_socket = socket.socket()
    with port_socket:
        port_socket.bind(('127.0.0.1', 0))
        port = port_socket.getsockname()[1]
    env = {
        'PATH': f'{java}/bin:{runtime}/bin:/usr/bin:/bin:/usr/sbin:/sbin', 'HOME': str(Path.home()),
        'JAVA_HOME': str(java), 'GRADLE_USER_HOME': str(runtime / 'gradle'),
        'GRADLE_OPTS': '-Dorg.gradle.daemon=false -Dorg.gradle.workers.max=2',
        'MUSHROOM_EXPEDITION_STAGE': 'feeding', 'MUSHROOM_EXPEDITION_SEED': str(seed),
        'MUSHROOM_EXPEDITION_BRIDGE_PORT': str(port), 'MUSHROOM_EXPEDITION_NODE': str(runtime / 'bin/node'),
        'MUSHROOM_EXPEDITION_REPORT_ROOT': str(output / 'reports'),
    }
    with (output / 'launcher.log').open('w') as log:
        process = subprocess.Popen(['/bin/sh', 'scripts/run-mushroom-java-survival.sh', str(jar)],
                                   cwd=checkout, env=env, stdout=log, stderr=subprocess.STDOUT,
                                   start_new_session=True, pass_fds=(lease,))
        try:
            code = process.wait(timeout=240)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait(timeout=8)
            raise
    with (output / 'launcher.log').open() as log:
        lines = log.readline(4096).strip()
    report = Path(lines).resolve() if lines else None
    if report is None or report.parent != (output / 'reports').resolve():
        return None
    digest = sha((checkout / FIXTURE).read_bytes())
    verdict = proof(report, seed=seed, revision=revision, digest=digest, code=code)
    profile = checkout / ISOLATION
    configured = isolation_digest(profile.read_bytes()) if profile.is_file() else None
    if verdict and (verdict.get('fixture_config_sha256') != configured
                    or configured and verdict.get('fixture_config_stage') != 'gradle-v1'):
        return None
    return dict(verdict, bridge_sha256=sha(jar.read_bytes()), exit_code=code) if verdict else None
