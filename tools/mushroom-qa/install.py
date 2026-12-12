#!/usr/bin/env python3
"""Install the Minecraft QA supervisor under the current Mac login."""

import fcntl
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import time

from application import LABEL
from supervisor import (JAVA_JOB, NOELLE_JOB, QA_HOME, RETAIL_JOB, SERVER_JOB, SWITCH_JOB, WATCHER_JOB,
                        WATCHER_SCRIPT, inspect_job, write_json)
from incident_candidates import stage_sources

JUDGMENT_JOB = 'com.alicon.mushroom-tight-loop'
LEGACY_JOBS = {
    JUDGMENT_JOB: 'standalone-tight-loop.plist',
    'com.alicon.mushroom-qa-incidents': 'standalone-incidents.plist',
    'com.alicon.mushroom-strategy-research': 'standalone-strategy-research.plist',
}


def install_file(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as pending:
        pending.write(content)
    os.replace(pending.name, path)


def application_plist(home):
    return plistlib.dumps({
        'Label': LABEL,
        'ProgramArguments': ['/usr/bin/python3', '-B', str(home / 'application.py')],
        'WorkingDirectory': str(home), 'RunAtLoad': True, 'KeepAlive': True, 'ThrottleInterval': 15,
        'ExitTimeOut': 360,
        'StandardOutPath': str(home / 'application.log'), 'StandardErrorPath': str(home / 'application.err'),
    })


def bootstrap_job(domain, plist):
    command = ['/bin/launchctl', 'bootstrap', domain, str(plist)]
    deadline = time.monotonic() + 20
    while True:
        try:
            subprocess.run(command, timeout=15, check=True, capture_output=True, text=True)
            return
        except subprocess.CalledProcessError as error:
            # A booted-out service can still be retiring when the installer requests another bootstrap.
            if error.returncode != 5 or time.monotonic() >= deadline:
                raise RuntimeError((error.stderr or "").strip() or str(error)) from error
            time.sleep(1)


def install_job(agents, home):
    domain = f'gui/{os.getuid()}'
    plist = agents / f'{LABEL}.plist'
    old_jobs = [(label, agents / f'{label}.plist', inspect_job(label)) for label in (LABEL, *LEGACY_JOBS)]
    for label, path, running in old_jobs[1:]:
        if label == JUDGMENT_JOB and (path.exists() or running is not None):
            lane = home.parent / 'tight-loop/app'
            if not all((lane / name).is_file() for name in ('phase-ready', 'tight_loop.py')):
                raise RuntimeError('Stage tools/mushroom-tight-loop/install.sh before retiring trial judgment.')
        if running:
            raise RuntimeError(f'{label} is still finishing its work.')
    installed = application_plist(home)
    app_source = Path(__file__).with_name('application.py').read_bytes()
    app_path = home / 'application.py'
    app_matches = app_path.is_file() and app_path.read_bytes() == app_source
    legacy_loaded = any(previous is not None for _, _, previous in old_jobs[1:])
    if app_matches and plist.is_file() and plist.read_bytes() == installed and not legacy_loaded:
        if old_jobs[0][2] is None:
            bootstrap_job(domain, plist)
    else:
        paths = [app_path, *(path for _, path, _ in old_jobs)]
        prior = {path: path.read_bytes() for path in paths if path.is_file()}
        unloaded = []
        try:
            for label, path, previous in reversed(old_jobs):
                if previous is not None:
                    subprocess.run(['/bin/launchctl', 'bootout', f'{domain}/{label}'], timeout=15, check=True)
                    unloaded.append((label, path))
            install_file(app_path, app_source)
            install_file(plist, installed)
            bootstrap_job(domain, plist)
        except (OSError, RuntimeError, subprocess.SubprocessError):
            for path, content in prior.items():
                install_file(path, content)
            for path in (app_path, plist):
                if path not in prior:
                    path.unlink(missing_ok=True)
            for _, path in unloaded:
                if path.is_file():
                    bootstrap_job(domain, path)
            raise
    for label, backup in LEGACY_JOBS.items():
        legacy = agents / f'{label}.plist'
        if legacy.is_file():
            os.replace(legacy, home / backup)


def fold_switch_timer(agents, home):
    fold_experiment_timer(agents, home, SWITCH_JOB, 'switch-supervisor/supervisor.lock',
                          'standalone-switch.plist', {'ProcessType': 'Interactive'})


def fold_java_timer(agents, home):
    fold_experiment_timer(agents, home, JAVA_JOB, 'dads-beast/pool-supervisor.lock',
                          'standalone-java.plist', {'AbandonProcessGroup': True})


def fold_server_timer(agents, home):
    runner = home.parent / 'background-bedrock/runner.py'
    fold_experiment_timer(agents, home, SERVER_JOB, 'background-bedrock/runner.lock',
                          'standalone-server.plist', {'ProgramArguments': ['/usr/bin/python3', str(runner)]})


def fold_retail_timer(agents, home):
    lane = home.parent / 'mac-bedrock'
    fold_experiment_timer(agents, home, RETAIL_JOB, 'mac-bedrock/runner.lock',
                          'standalone-retail.plist', {'WorkingDirectory': str(lane),
                                                      'ProgramArguments': ['/usr/bin/python3', str(lane / 'runner.py')]})


def fold_noelle_timer(agents, home):
    lane = home.parent / 'noelle-lane/source/tools/mushroom-bench'
    fold_experiment_timer(agents, home, NOELLE_JOB, 'noelle-lane/runner.lock',
                          'standalone-noelle.plist', {'WorkingDirectory': str(lane),
                                                      'ProgramArguments': ['/usr/bin/python3', '-uB',
                                                                           str(lane / 'noelle_lane.py')]})


def fold_watcher_timer(agents, home):
    """Move discovery to the same deployed source as watcher lessons, preserving the launch budget."""
    plist = agents / f'{WATCHER_JOB}.plist'
    if not plist.is_file():
        return
    current = plistlib.loads(plist.read_bytes())
    script = home.parent / WATCHER_SCRIPT
    replacement = {'WorkingDirectory': str(script.parent),
                   'ProgramArguments': ['/usr/bin/python3', '-u', str(script), '--until-idle']}
    if current.get('ProgramArguments') == replacement['ProgramArguments']:
        required = replacement
    else:
        old = Path(current.get('WorkingDirectory', ''))
        if (not old.is_relative_to(home.parent / 'releases')
                or not old.relative_to(home.parent / 'releases').match('watcher-*/source/tools/mushroom-watcher')
                or '..' in old.parts):
            raise RuntimeError(f'Unexpected launch settings for {WATCHER_JOB}.')
        required = {'WorkingDirectory': str(old), 'ProgramArguments': ['/usr/bin/python3', '-u', str(old / 'watch_all.py')]}
    if not script.is_file() or '--until-idle' not in script.read_text():
        raise RuntimeError('Deploy the app-aware watcher before retiring the old launch job.')
    fold_experiment_timer(agents, home, WATCHER_JOB, 'brain/watch-all.lock', 'standalone-watch-all.plist',
                          required, replacement=replacement)


def fold_experiment_timer(agents, home, label, lease, backup, required, *, replacement=None):
    """Keep the native job available on demand. Only the app owns its schedule."""
    plist = agents / f'{label}.plist'
    if not plist.is_file():
        return
    prior = plist.read_bytes()
    config = plistlib.loads(prior)
    if config.get('Label') != label or any(config.get(k) != v for k, v in required.items()):
        raise RuntimeError(f'Unexpected launch settings for {label}.')
    domain = f'gui/{os.getuid()}'
    if not any(key in config for key in ('StartInterval', 'RunAtLoad', 'KeepAlive')) and not (
            replacement and any(config.get(k) != v for k, v in replacement.items())):
        if inspect_job(label) is None:
            bootstrap_job(domain, plist)
        return
    for key in ('StartInterval', 'RunAtLoad', 'KeepAlive'):
        config.pop(key, None)
    if replacement:
        config.update(replacement)
    with (home.parent / lease).open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError(f'{label} is still running.') from error
        loaded = inspect_job(label)
        if loaded:
            raise RuntimeError(f'{label} is still running.')
        install_file(home / backup, prior)
        if loaded is not None:
            subprocess.run(['/bin/launchctl', 'bootout', f'{domain}/{label}'], timeout=15, check=True)
        try:
            install_file(plist, plistlib.dumps(config))
            bootstrap_job(domain, plist)
        except (OSError, RuntimeError, subprocess.SubprocessError):
            install_file(plist, prior)
            if loaded is not None:
                bootstrap_job(domain, plist)
            raise


def main():
    home = QA_HOME / 'meta-supervisor'
    home.mkdir(parents=True, exist_ok=True)
    for label in LEGACY_JOBS:
        if inspect_job(label):
            raise RuntimeError(f'{label} is still finishing its work.')
    for name in ('agy_harness.py', 'live_telemetry.py', 'java_feeding.py', 'providers.py', 'assisted_watchdog.py', 'visual_review.py', 'incidents.py', 'supervisor.py', 'bedrock_results.py',
                 'class_outcomes.py', 'visual_replay.py', 'incident_candidates.py', 'incident_worker.py', 'bedrock_canary.py', 'native_replay.py', 'windows_feeding.py',
                 'measure.py', 'measure_visual.py', 'java_daycare.py', 'scenario_scout.py', 'campaign_stalls.py', 'strategy_research.py', 'steward.py'):
        install_file(home / name, Path(__file__).with_name(name).read_bytes())
    with tempfile.TemporaryDirectory(dir=home) as directory:
        executable = Path(directory) / 'quit-background-java'
        subprocess.run(['/usr/bin/xcrun', 'swiftc', str(Path(__file__).with_name('QuitBackgroundJava.swift')),
                        '-o', str(executable)], timeout=60, check=True)
        os.replace(executable, home / executable.name)
    multiverse = Path(__file__).resolve().parents[1] / 'mushroom-multiverse'
    for name in ('control.py', 'mission.py', 'approvals.py', 'qa_team.py', 'scenarios.json'):
        install_file(home / name, (multiverse / name).read_bytes())
    repo = Path(__file__).resolve().parents[2]
    for name in ('results.py', 'idle_score.py'):
        install_file(home / name, (repo / 'tools/mushroom-bench' / name).read_bytes())
    for name in ('triage.py', 'sleep.py'):
        install_file(home / name, (repo / 'tools/mushroom-watcher' / name).read_bytes())
    switch = repo / 'tools/playtest-harness/switch/lane_trial.py'
    install_file(home / switch.name, switch.read_bytes())
    install_file(home / 'native-java-launcher.sh', (repo / 'scripts/run-mushroom-java-survival.sh').read_bytes())
    from windows_feeding import WINDOWS_LAUNCHERS
    for installed, source in WINDOWS_LAUNCHERS.items():
        install_file(home / installed, (repo / source).read_bytes())
    stage_sources(home, repo)
    config = home / 'config.json'
    if not config.exists():
        write_json(config, {'carbon_model': 'gemini-4-carbon-medium', 'adapters': {}})

    agents = Path.home() / 'Library/LaunchAgents'
    agents.mkdir(parents=True, exist_ok=True)
    install_job(agents, home)
    fold_switch_timer(agents, home)
    fold_java_timer(agents, home)
    fold_server_timer(agents, home)
    fold_retail_timer(agents, home)
    fold_noelle_timer(agents, home)
    fold_watcher_timer(agents, home)
    print(home)


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
