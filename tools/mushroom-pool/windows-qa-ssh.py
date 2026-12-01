#!/usr/bin/python3

import base64
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys


def resolve_ssh_target():
    env_target = os.environ.get('MUSHROOM_WINDOWS_SSH_TARGET', '').strip()
    if env_target:
        return env_target
    cfg_path = Path(__file__).with_name('pool-config.json')
    try:
        cfg = json.loads(cfg_path.read_text(encoding='utf-8'))
        if isinstance(cfg, dict) and cfg.get('windows_ssh_target'):
            return str(cfg['windows_ssh_target']).strip()
    except (OSError, ValueError):
        pass
    return 'dads-beast.local'


ssh = Path.home() / '.ssh'
args = [
    '/usr/bin/ssh', '-i', str(ssh/'id_ed25519_dads_beast'),
    '-o', 'HostKeyAlias=dads-beast.local', '-o', 'IdentitiesOnly=yes',
    '-o', f'UserKnownHostsFile={ssh / "known_hosts_dads_beast"}',
    '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6',
    resolve_ssh_target(),
]
parser = argparse.ArgumentParser()
parser.add_argument('--jev', action='store_true')
parser.add_argument('--port', type=int)
parser.add_argument('--seed', type=int)
options = parser.parse_args()
secret = None
if options.jev:
    if options.port is None or not 1024 <= options.port <= 65535 or options.seed is None or not -2**63 <= options.seed < 2**63:
        parser.error('--jev requires a valid --port and a signed 64-bit --seed')
    key_result = subprocess.run(
        ['/usr/bin/security', 'find-generic-password', '-a', Path.home().name,
         '-s', 'mushroom-qa-openrouter', '-w'],
        capture_output=True, text=True, check=True, timeout=8,
    )
    secret = key_result.stdout.strip()
    if not secret:
        raise SystemExit('The configured Mushroom QA credential is empty.')
    script = (
        "$env:OPENROUTER_API_KEY = [Console]::In.ReadToEnd().Trim()\n"
        "$p = Join-Path $env:USERPROFILE 'MushroomQA\\run-native-qa.ps1'\n"
        f"& ([ScriptBlock]::Create((Get-Content -Raw $p))) -Stage expedition -Policy jev -Port {options.port} -Seed '{options.seed}'\n"
    )
else:
    script = sys.stdin.read()
script = "$ProgressPreference = 'SilentlyContinue'\n" + script
stdin = secret
if not options.jev:
    # Windows OpenSSH starts PowerShell through a command line with a fixed size.
    stdin = base64.b64encode(script.encode('utf-8')).decode('ascii')
    script = (
        '$payload = [Convert]::FromBase64String([Console]::In.ReadToEnd())\n'
        '& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($payload)))'
    )
encoded = base64.b64encode(script.encode('utf-16le')).decode()
sys.exit(subprocess.run([*args, 'powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
                        input=stdin, text=True).returncode)
