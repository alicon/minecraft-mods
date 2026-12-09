#!/usr/bin/env python3
"""Install the chief-of-staff keeper as a launchd agent (starts at login, restarts if killed)."""
import os
from pathlib import Path
import plistlib
import shutil
import subprocess

LABEL = 'com.alicon.mushroom-chief-of-staff'
SOURCE = Path(__file__).resolve().parent
HERE = Path.home() / 'Library/Application Support/MushroomQA/chief-of-staff'


def main():
    HERE.mkdir(parents=True, exist_ok=True)
    for name in ('keeper.py', 'session.py', 'charter.md', 'trial_wake.py'):
        shutil.copy2(SOURCE / name, HERE / name)
    plist = Path.home() / 'Library/LaunchAgents' / f'{LABEL}.plist'
    plist.write_bytes(plistlib.dumps({
        'Label': LABEL,
        'ProgramArguments': ['/usr/bin/python3', '-I', str(HERE / 'keeper.py'), 'run'],
        'RunAtLoad': True,
        'KeepAlive': True,
        'ProcessType': 'Interactive',
        'StandardOutPath': str(HERE / 'keeper.out'),
        'StandardErrorPath': str(HERE / 'keeper.err'),
    }))
    domain = f'gui/{os.getuid()}'
    subprocess.run(['/bin/launchctl', 'bootout', f'{domain}/{LABEL}'], capture_output=True)
    subprocess.run(['/bin/launchctl', 'bootstrap', domain, str(plist)], check=True)
    print(f'installed {LABEL}')


if __name__ == '__main__':
    main()
