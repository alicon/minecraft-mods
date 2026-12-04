#!/usr/bin/python3

import base64
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid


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
parser.add_argument('--upload-feeding', type=Path)
parser.add_argument('--retail-control')
parser.add_argument('--retail-staging', action='store_true')
parser.add_argument('--retail-session', action='store_true')
parser.add_argument('--retail-socket', type=Path)
options = parser.parse_args()


def session_channels(socket):
    # A lost socket must not fall back to a fresh connection during a command.
    return [*args[:-1], '-o', f'ControlPath={socket}', '-o', 'ControlMaster=no', '-o', 'ProxyCommand=/usr/bin/false']


@contextmanager
def open_retail_session(socket):
    master = subprocess.Popen(
        [*args[:-1], '-S', str(socket), '-o', 'ControlMaster=yes', '-o', 'ControlPersist=no',
         '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=2', '-N', args[-1]],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
    )
    try:
        deadline = time.monotonic() + 12
        while not socket.is_socket():
            if master.poll() is not None or time.monotonic() >= deadline:
                raise TimeoutError('The authenticated Windows QA connection did not become ready.')
            time.sleep(.1)
        yield session_channels(socket)
    finally:
        if master.poll() is None:
            master.terminate()
            try:
                master.wait(timeout=2)
            except subprocess.TimeoutExpired:
                master.kill()
                master.wait()


if options.retail_session:
    if options.retail_socket or options.retail_control or options.retail_staging or options.upload_feeding or options.jev:
        parser.error('--retail-session must run on its own.')
    with tempfile.TemporaryDirectory(prefix='mushroom-win-qa-', dir='/tmp') as directory:
        for attempt, delay in enumerate((3, 7, 0)):
            socket = Path(directory) / f'ssh-{attempt}'
            try:
                with open_retail_session(socket):
                    print(socket, flush=True)
                    sys.stdin.buffer.read()
                break
            except TimeoutError:
                if not delay:
                    raise
                time.sleep(delay)
    sys.exit(0)


@contextmanager
def retail_channels(socket):
    if options.retail_socket:
        yield session_channels(options.retail_socket)
    else:
        with open_retail_session(socket) as connection:
            yield connection


if options.retail_staging:
    if options.jev or options.upload_feeding or options.retail_control:
        parser.error('--retail-staging must run on its own.')
    payload = ("$ProgressPreference = 'SilentlyContinue'\n" + sys.stdin.read()).encode('utf-8')
    digest = hashlib.sha256(payload).hexdigest()
    loader = rf"""
$ErrorActionPreference = 'Stop'
$File = Join-Path $env:USERPROFILE 'STAGED_SCRIPT_PATH'
$Bytes = [IO.File]::ReadAllBytes($File)
$Actual = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($Bytes)).Replace('-', '')
if ($Actual -ne '{digest}') {{ throw 'The transferred Windows QA staging script has a different hash.' }}
Remove-Item -LiteralPath $File
& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($Bytes)))
"""
    # Keep the file transfer and execution on the same authenticated connection.
    with tempfile.TemporaryDirectory(prefix='mushroom-stage-', dir='/tmp') as directory:
        path = Path(directory)
        local = path / 'staging.ps1'
        local.write_bytes(payload)
        target = args[-1]
        # Retry connection setup or upload with a fresh socket and filename.
        # Once PowerShell is invoked, an ambiguous response never repeats it.
        for attempt in range(2):
            socket = path / f'ssh-{attempt}'
            relative_path = f'MushroomQA/retail-stage-{uuid.uuid4().hex}.ps1'
            dispatch_started = False
            try:
                with retail_channels(socket) as connection:
                    transfer = ['/usr/bin/sftp', *connection[1:], '-q', '-b', '-', target]
                    try:
                        subprocess.run(transfer, input=f'put "{local}" "{relative_path}"\n',
                                       text=True, stdout=subprocess.DEVNULL, check=True, timeout=42)
                        source = loader.replace('STAGED_SCRIPT_PATH', relative_path)
                        encoded = base64.b64encode(source.encode('utf-16le')).decode()
                        dispatch_started = True
                        subprocess.run([*connection, target, 'powershell.exe', '-NoProfile', '-NonInteractive',
                                        '-EncodedCommand', encoded], stdin=subprocess.DEVNULL, check=True, timeout=50)
                    except (OSError, subprocess.SubprocessError):
                        if not dispatch_started:
                            try:
                                subprocess.run(transfer, input=f'-rm "{relative_path}"\n', text=True,
                                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=8)
                            except (OSError, subprocess.SubprocessError):
                                pass
                        raise
                break
            except (OSError, subprocess.SubprocessError):
                if attempt or dispatch_started:
                    raise
    sys.exit(0)
if options.retail_control:
    run_id = options.retail_control
    if not re.fullmatch(r'supervised-retail-lead-rejoin-\d{8}T\d{12}Z', run_id):
        parser.error('--retail-control requires a registered retail run ID.')
    script = r'''
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Directory = Join-Path $env:USERPROFILE 'MushroomQA\retail-bedrock\RUN_ID'
if (!(Test-Path -LiteralPath (Join-Path $Directory 'request.json'))) { throw 'Unknown retail run.' }
$Line = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('REQUEST_JSON'))
    $Id = 0
    try {
        $Command = ConvertFrom-Json -InputObject $Line
        $Id = [int]$Command.id
        if ($Id -lt 1 -or $Id -gt 5000) { throw 'Invalid retail command sequence.' }
        $File = Join-Path $Directory "command-$Id.json"
        $Pending = "$File.pending"
        [IO.File]::WriteAllText($Pending, $Line)
        [IO.File]::Move($Pending, $File)
        $Response = Join-Path $Directory "response-$Id.json"
        $Until = [DateTime]::UtcNow.AddSeconds(8)
        while (!(Test-Path -LiteralPath $Response) -and [DateTime]::UtcNow -lt $Until) {
            Start-Sleep -Milliseconds 40
        }
        if (!(Test-Path -LiteralPath $Response)) { throw 'The native Windows worker did not acknowledge the command.' }
        # The published receipt can be briefly locked by another Windows reader.
        # Only retry its read, since the worker may have already applied the command.
        for ($ReadAttempt = 0; ; $ReadAttempt++) {
            try {
                $ReceiptText = [IO.File]::ReadAllText($Response)
                break
            } catch {
                $Code = $_.Exception.GetBaseException().HResult -band 0xffff
                if ($ReadAttempt -ge 9 -or $Code -notin @(32, 33)) { throw }
                Start-Sleep -Milliseconds 60
            }
        }
        $Receipt = $ReceiptText | ConvertFrom-Json
        if ($Receipt.id -ne $Id) { throw 'The native receipt has another sequence.' }
        if ($Command.action -eq 'capture' -and $Receipt.status -eq 'ok') {
            $Frame = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $Directory "frame-$Id.jpg")))
            $Receipt | Add-Member -NotePropertyName frame -NotePropertyValue $Frame
        }
        [Console]::Out.WriteLine(($Receipt | ConvertTo-Json -Compress))
    } catch {
        $Failure = @{ id=$Id; status='blocked'; reason=$_.Exception.Message } | ConvertTo-Json -Compress
        [Console]::Out.WriteLine($Failure)
    }
'''.replace('RUN_ID', run_id)
    # Use separate SSH channels. Windows OpenSSH can stop relaying stdin after
    # the first response on a long-running PowerShell session.
    with tempfile.TemporaryDirectory(prefix='mushroom-retail-', dir='/tmp') as directory:
        target = args[-1]
        with retail_channels(Path(directory) / 'ssh') as control:
            for line in sys.stdin:
                request = base64.b64encode(line.strip().encode()).decode()
                source = script.replace('REQUEST_JSON', request)
                encoded = base64.b64encode(source.encode('utf-16le')).decode()
                try:
                    result = subprocess.run(
                        [*control, target, 'powershell.exe', '-NoProfile', '-NonInteractive',
                         '-EncodedCommand', encoded],
                        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, check=True, timeout=10,
                    )
                except (OSError, subprocess.SubprocessError):
                    raise SystemExit('The Windows QA command channel did not return a receipt.')
                sys.stdout.buffer.write(result.stdout)
                sys.stdout.buffer.flush()
    sys.exit(0)
if options.upload_feeding:
    archive = options.upload_feeding.resolve()
    match = re.fullmatch(r'expedition-[0-9a-f]{40}-([0-9a-f]{64})\.zip', archive.name)
    if not match or hashlib.sha256(archive.read_bytes()).hexdigest() != match[1]:
        parser.error('The feeding archive filename must match the SHA-256 of its contents.')
    target = f'MushroomQA/native-canaries/{archive.name}'
    pending = target + '.' + uuid.uuid4().hex + '.pending'
    upload_script = rf'''
$ErrorActionPreference = 'Stop'
$target = Join-Path $env:USERPROFILE '{target}'
$pending = Join-Path $env:USERPROFILE '{pending}'
if (Test-Path -LiteralPath $target) {{
    if ((Get-FileHash -LiteralPath $target).Hash -ne '{match[1]}') {{ throw 'The existing archive hash differs' }}
}} else {{
    if (!(Test-Path -LiteralPath $pending)) {{ exit 42 }}
    if ((Get-FileHash -LiteralPath $pending).Hash -ne '{match[1]}') {{ throw 'The uploaded archive hash differs' }}
    Move-Item -LiteralPath $pending -Destination $target
}}
if (Test-Path -LiteralPath $pending) {{ Remove-Item -LiteralPath $pending }}
Write-Output '{match[1]}'
'''
    encoded = base64.b64encode(upload_script.encode('utf-16le')).decode()
    command = [*args, 'powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded]
    result = subprocess.run(command, capture_output=True, text=True, timeout=15)
    if result.returncode == 42:
        local = str(archive).replace('\\', '\\\\').replace('"', '\\"')
        subprocess.run(['/usr/bin/sftp', '-q', '-b', '-', *args[1:]],
                       input=f'-mkdir MushroomQA/native-canaries\nput "{local}" "{pending}"\n',
                       text=True, check=True, timeout=90, stdout=subprocess.DEVNULL)
        result = subprocess.run(command, capture_output=True, text=True, timeout=15)
    if result.returncode or result.stdout.strip() != match[1]:
        raise SystemExit('Windows could not verify the staged feeding archive.')
    print(match[1])
    sys.exit(0)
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
connection = [*session_channels(options.retail_socket), args[-1]] if options.retail_socket else args
command = [*connection, 'powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded]
# Replace the wrapper so a caller timing out reaps SSH itself.
with tempfile.TemporaryFile() as payload:
    payload.write(stdin.encode('utf-8'))
    payload.seek(0)
    os.dup2(payload.fileno(), 0)
    os.execv(command[0], command)
