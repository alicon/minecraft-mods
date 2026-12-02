#!/usr/bin/env python3
"""Install the Minecraft QA supervisor under the current Mac login."""

import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile

from supervisor import QA_HOME, write_json

LABEL = 'com.alicon.mushroom-qa-supervisor'


def install_file(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as pending:
        pending.write(content)
    os.replace(pending.name, path)


def main():
    home = QA_HOME / 'meta-supervisor'
    home.mkdir(parents=True, exist_ok=True)
    for name in ('supervisor.py', 'providers.py', 'assisted_watchdog.py'):
        install_file(home / name, Path(__file__).with_name(name).read_bytes())
    with tempfile.TemporaryDirectory(dir=home) as directory:
        executable = Path(directory) / 'quit-background-java'
        subprocess.run(['/usr/bin/xcrun', 'swiftc', str(Path(__file__).with_name('QuitBackgroundJava.swift')),
                        '-o', str(executable)], timeout=60, check=True)
        os.replace(executable, home / executable.name)
    contract = Path(__file__).resolve().parents[1] / 'mushroom-multiverse/control.py'
    install_file(home / 'control.py', contract.read_bytes())
    config = home / 'config.json'
    if not config.exists():
        write_json(config, {'carbon_model': 'gemini-4-carbon-medium', 'adapters': {}})

    agents = Path.home() / 'Library/LaunchAgents'
    agents.mkdir(parents=True, exist_ok=True)
    plist = agents / f'{LABEL}.plist'
    install_file(plist, plistlib.dumps({
        'Label': LABEL,
        'ProgramArguments': ['/usr/bin/python3', str(home / 'supervisor.py')],
        'WorkingDirectory': str(home), 'RunAtLoad': True, 'StartInterval': 30,
        'StandardOutPath': str(home / 'supervisor.log'), 'StandardErrorPath': str(home / 'supervisor.err'),
    }))
    domain = f'gui/{os.getuid()}'
    service = f'{domain}/{LABEL}'
    check = subprocess.run(['/bin/launchctl', 'print', service], capture_output=True)
    command = ['kickstart', service] if check.returncode == 0 else ['bootstrap', domain, str(plist)]
    subprocess.run(['/bin/launchctl', *command], timeout=15, check=True)
    print(home)


if __name__ == '__main__':
    try:
        main()
    except (OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
