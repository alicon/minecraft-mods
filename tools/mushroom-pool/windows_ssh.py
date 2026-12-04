"""Shared SSH channel and bounded PowerShell stdin transport for Dad's Beast."""

import base64
from pathlib import Path


STDIN_TIMEOUT = 'MushroomQA SSH stdin timed out.'
STDIN_INCOMPLETE = 'MushroomQA SSH stdin ended before the full payload.'


def benchmark_occupancy_script():
    return Path(__file__).with_name('windows_bench_occupancy.ps1').read_text(encoding='utf-8')


LEGACY_LOADERS = (
    '$payload = [Convert]::FromBase64String([Console]::In.ReadToEnd())\n'
    '& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($payload)))',
    '$line = [Console]::In.ReadLine()\n'
    '& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))))',
    '$code = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()));'
    '& ([ScriptBlock]::Create($code))',
)


def incomplete_powershell_payload(returncode, error):
    """Recognize an exit from the loader, before it could execute the script."""
    receipt = {124: STDIN_TIMEOUT, 65: STDIN_INCOMPLETE}.get(returncode)
    return receipt is not None and error.strip() == receipt


def shared_connection(command):
    socket = Path.home() / '.ssh' / 'mushroom-qa-%C'
    return [*command[:-1], '-o', f'ControlPath={socket}', '-o', 'ControlMaster=auto',
            '-o', 'ControlPersist=45', '-o', 'ServerAliveInterval=10',
            '-o', 'ServerAliveCountMax=2', command[-1]]


def powershell_stdin(script, *, secret=None, timeout_ms=15_000):
    """Send a known-length payload. A dropped channel must never require EOF."""
    if secret is None:
        payload = base64.b64encode(script.encode('utf-8'))
        execute = (
            '$encoded = [Text.Encoding]::ASCII.GetString($payload)\n'
            '$script = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))\n'
            '& ([ScriptBlock]::Create($script))'
        )
    else:
        payload = secret.encode('utf-8')
        execute = '$env:OPENROUTER_API_KEY = [Text.Encoding]::UTF8.GetString($payload).Trim()\n' + script
    if type(timeout_ms) is not int or timeout_ms <= 0:
        raise ValueError('The Windows SSH stdin timeout must be a positive integer')
    loader = rf'''
# MushroomQA bounded stdin loader
$pipe = [Console]::OpenStandardInput()
$payload = [byte[]]::new({len(payload)})
$received = 0
$elapsed = [Diagnostics.Stopwatch]::StartNew()
while ($received -lt $payload.Length) {{
    $read = $pipe.BeginRead($payload, $received, $payload.Length - $received, $null, $null)
    $remaining = {timeout_ms} - $elapsed.ElapsedMilliseconds
    if ($remaining -le 0 -or !$read.AsyncWaitHandle.WaitOne([int]$remaining)) {{
        [Console]::Error.WriteLine('{STDIN_TIMEOUT}')
        exit 124
    }}
    $count = $pipe.EndRead($read)
    if ($count -le 0) {{
        [Console]::Error.WriteLine('{STDIN_INCOMPLETE}')
        exit 65
    }}
    $received += $count
}}
$pipe.Dispose()
'''
    return base64.b64encode((loader + execute).encode('utf-16le')).decode('ascii'), payload


def legacy_reaper_script():
    signatures = ', '.join(
        "'" + base64.b64encode(loader.encode('utf-16le')).decode('ascii') + "'"
        for loader in LEGACY_LOADERS
    )
    return rf"""
$legacyQaLoaders = @({signatures})
function Stop-MushroomQAStaleLoader($item, $now) {{
    if ($item.Name -ne 'powershell.exe' -or $item.ProcessId -eq $PID -or
        !$item.CreationDate -or ($now - $item.CreationDate.ToUniversalTime()).TotalMinutes -lt 30) {{ return $false }}
    if ($item.CommandLine -notmatch '(?i)(?:^|\s)-EncodedCommand\s+"?(?<loader>[A-Za-z0-9+/=]+)' -or
        $legacyQaLoaders -cnotcontains $Matches.loader) {{ return $false }}
    try {{
        $record = Invoke-CimMethod -InputObject $item -MethodName GetOwner -ErrorAction Stop
        if ($record.ReturnValue -ne 0 -or "$($record.Domain)\$($record.User)" -ne
            [Security.Principal.WindowsIdentity]::GetCurrent().Name) {{ return $false }}
        $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($item.ParentProcessId)" -ErrorAction Stop
        if ($parent -and $parent.CreationDate -lt $item.CreationDate) {{
            if ($parent.Name -ne 'cmd.exe') {{ return $false }}
            $grandparent = Get-CimInstance Win32_Process -Filter "ProcessId=$($parent.ParentProcessId)" -ErrorAction Stop
            if ($grandparent -and $grandparent.CreationDate -lt $parent.CreationDate) {{ return $false }}
        }}
        if (Get-CimInstance Win32_Process -Filter "ParentProcessId=$($item.ProcessId)" -ErrorAction Stop) {{ return $false }}
        $current = Get-CimInstance Win32_Process -Filter "ProcessId=$($item.ProcessId)" -ErrorAction Stop
        if (!$current -or $current.CreationDate -ne $item.CreationDate -or
            $current.CommandLine -cne $item.CommandLine) {{ return $false }}
        Stop-Process -Id $item.ProcessId -Force -ErrorAction Stop
        return $true
    }} catch {{ return $false }}
}}
"""


def session_reaper_script():
    return Path(__file__).with_name('windows_sshd_reaper.ps1').read_text(encoding='utf-8')
