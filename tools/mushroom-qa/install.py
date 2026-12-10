#!/usr/bin/env python3
"""Install the Minecraft QA supervisor under the current Mac login."""

import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile

from application import LABEL
from supervisor import QA_HOME, inspect_job, write_json
from incident_candidates import stage_sources

INCIDENT_LABEL = 'com.alicon.mushroom-qa-incidents'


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


def install_job(agents, home):
    domain = f'gui/{os.getuid()}'
    plist = agents / f'{LABEL}.plist'
    old_jobs = [(label, agents / f'{label}.plist', inspect_job(label)) for label in (LABEL, INCIDENT_LABEL)]
    if old_jobs[1][2]:
        raise RuntimeError('The current incident agent is still finishing its work.')
    installed = application_plist(home)
    if plist.is_file() and plist.read_bytes() == installed and old_jobs[1][2] is None:
        if old_jobs[0][2] is None:
            subprocess.run(['/bin/launchctl', 'bootstrap', domain, str(plist)], timeout=15, check=True)
        return
    prior = {path: path.read_bytes() for _, path, _ in old_jobs if path.is_file()}
    unloaded = []
    try:
        for label, path, previous in reversed(old_jobs):
            if previous is not None:
                subprocess.run(['/bin/launchctl', 'bootout', f'{domain}/{label}'], timeout=15, check=True)
                unloaded.append((label, path))
        install_file(plist, installed)
        subprocess.run(['/bin/launchctl', 'bootstrap', domain, str(plist)], timeout=15, check=True)
    except (OSError, subprocess.SubprocessError):
        for path, content in prior.items():
            install_file(path, content)
        if plist not in prior:
            plist.unlink(missing_ok=True)
        for label, path in unloaded:
            if path.is_file():
                subprocess.run(['/bin/launchctl', 'bootstrap', domain, str(path)], timeout=15, check=True)
        raise
    legacy = agents / f'{INCIDENT_LABEL}.plist'
    if legacy.is_file():
        os.replace(legacy, home / 'standalone-incidents.plist')


def main():
    home = QA_HOME / 'meta-supervisor'
    home.mkdir(parents=True, exist_ok=True)
    if inspect_job(INCIDENT_LABEL):
        raise RuntimeError('The current incident agent is still finishing its work.')
    for name in ('java_feeding.py', 'providers.py', 'assisted_watchdog.py', 'visual_review.py', 'incidents.py', 'supervisor.py', 'bedrock_results.py',
                 'class_outcomes.py', 'incident_candidates.py', 'incident_worker.py', 'bedrock_canary.py', 'native_replay.py', 'windows_feeding.py',
                 'measure.py', 'measure_visual.py', 'application.py', 'java_daycare.py', 'scenario_scout.py', 'campaign_stalls.py', 'steward.py'):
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
    print(home)


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
