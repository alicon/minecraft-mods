"""Sample Windows memory and benchmark occupancy between full fleet ticks."""

import fcntl
import json
import subprocess
import time

from fixtures import read_json, write_json
from windows_ssh import benchmark_occupancy_script, powershell_stdin


SAMPLE_TTL_SECONDS = 8


def query_windows_admission(command, reserved):
    script = r"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
""" + benchmark_occupancy_script() + f"""
$ports = 28130..{28129 + reserved}
$listeners = @(Get-NetTCPConnection -LocalPort $ports -State Listen -ErrorAction SilentlyContinue |
    Where-Object LocalAddress -eq '127.0.0.1')
$occupancy = Get-MushroomBenchOccupancy $listeners {reserved}
$memory = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
if ($null -eq $memory.AvailableMBytes) {{ throw 'Windows available memory is missing' }}
[pscustomobject]@{{
    available_gib = $memory.AvailableMBytes / 1024
    commit_headroom_gib = ($memory.CommitLimit - $memory.CommittedBytes) / 1GB
    bench_active_slots = $occupancy.bench_active_slots
    bench_starting_slots = $occupancy.bench_starting_slots
    bench_listening_slots = $occupancy.bench_listening_slots
}} | ConvertTo-Json -Depth 3 -Compress
"""
    encoded, payload = powershell_stdin(script, timeout_ms=8_000)
    args = [*command, 'powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded]
    result = subprocess.run(args, input=payload, capture_output=True, check=True, timeout=10)
    sample = json.loads(result.stdout.decode('utf-8-sig'))
    for metric in ('available_gib', 'commit_headroom_gib'):
        if type(sample.get(metric)) not in (int, float):
            raise ValueError(f'Invalid Windows benchmark memory field: {metric}')
    for field in ('bench_active_slots', 'bench_starting_slots', 'bench_listening_slots'):
        slots = sample.get(field)
        if not isinstance(slots, list) or any(type(slot) is not int or not 0 <= slot < reserved for slot in slots):
            raise ValueError(f'Invalid Windows benchmark slots: {field}')
    return sample


def read_recent_sample(path, target, reserved):
    try:
        receipt = read_json(path)
        if (receipt['target'] == target and receipt['reserved'] == reserved
                and 0 <= time.time() - receipt['at'] <= SAMPLE_TTL_SECONDS):
            return receipt
    except (KeyError, OSError, TypeError, ValueError):
        pass
    return None


def live_windows_bench_sample(pool, command, reserved):
    """Share a short-lived, read-only sample across Mac benchmark dispatchers."""
    path = pool / 'bench-windows-admission.json'
    target = command[-1]
    cached = read_recent_sample(path, target, reserved)
    if cached is not None:
        return cached['sample']
    with path.with_suffix('.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            # A peer is reading Windows. The next admission pass can use that result.
            return None
        cached = read_recent_sample(path, target, reserved)
        if cached is not None:
            return cached['sample']
        try:
            sample = query_windows_admission(command, reserved)
        except (AttributeError, OSError, TypeError, ValueError, subprocess.SubprocessError):
            sample = None
        write_json(path, {'at': time.time(), 'target': target, 'reserved': reserved, 'sample': sample})
        return sample
