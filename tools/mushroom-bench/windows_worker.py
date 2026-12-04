"""Dispatch benchmark trials through the Dad's Beast QA Windows account."""

import base64
import hashlib
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import time

from fixtures import prepare_restore, read_json, sha256, write_json
from results import classify, record_native_proof
from worker import ssh_base_cmd


SCRIPT = Path(__file__).with_name('windows-trial.ps1')
BOOTSTRAP = base64.b64encode(
    ("$code = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()));"
     "& ([ScriptBlock]::Create($code))").encode('utf-16le'),
).decode('ascii')
PS = r"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$bench = Join-Path $env:USERPROFILE 'MushroomQA\bench'
"""


def remote(script, timeout=40, stdout=None):
    command = [*ssh_base_cmd(), 'powershell.exe', '-NoProfile', '-NonInteractive',
               '-EncodedCommand', BOOTSTRAP]
    payload = base64.b64encode((PS + script).encode('utf-8')) + b'\n'
    result = subprocess.run(command, input=payload,
                            stdout=subprocess.PIPE if stdout is None else stdout,
                            stderr=subprocess.PIPE, timeout=timeout)
    if result.returncode:
        raise OSError(result.stderr.decode('utf-8', errors='replace').strip()
                      or f'Windows benchmark SSH exited with {result.returncode}')
    return result.stdout.decode('utf-8-sig', errors='replace').strip() if result.stdout is not None else None


def ps_string(value):
    return "'" + str(value).replace("'", "''") + "'"


def stage_file(path, label, digest):
    name = f'{label}-{digest}{path.suffix}'
    path_string = ps_string(name)
    present = remote(f"""
$incoming = Join-Path $bench 'incoming'
New-Item -ItemType Directory -Path $incoming -Force | Out-Null
$target = Join-Path $incoming {path_string}
if (Test-Path -LiteralPath $target) {{
    if ((Get-FileHash -LiteralPath $target).Hash -ne '{digest}') {{ throw 'Invalid cached upload' }}
    'cached'
}}
""")
    if present != 'cached':
        pending = name + f'.{time.time_ns()}.pending'
        command = ['/usr/bin/sftp', '-q', '-b', '-', *ssh_base_cmd()[1:]]
        quoted = str(path).replace('\\', '\\\\').replace('"', '\\"')
        batch = f'put "{quoted}" "MushroomQA/bench/incoming/{pending}"\n'
        result = subprocess.run(command, input=batch, text=True, capture_output=True, timeout=180)
        if result.returncode:
            raise OSError(result.stderr.strip() or 'Windows benchmark upload failed')
        remote(f"""
$incoming = Join-Path $bench 'incoming'
$source = Join-Path $incoming {ps_string(pending)}
$target = Join-Path $incoming {path_string}
if ((Get-FileHash -LiteralPath $source).Hash -ne '{digest}') {{ throw 'Invalid Windows upload' }}
if (Test-Path -LiteralPath $target) {{
    if ((Get-FileHash -LiteralPath $target).Hash -ne '{digest}') {{ throw 'Invalid cached upload' }}
    Remove-Item -LiteralPath $source
}} else {{
    try {{ [IO.File]::Move($source, $target) }}
    catch [IO.IOException] {{
        if (!(Test-Path -LiteralPath $target) -or
            (Get-FileHash -LiteralPath $target).Hash -ne '{digest}') {{ throw }}
        Remove-Item -LiteralPath $source
    }}
}}
""")
    return name


def submit(job_id, slot, request):
    request64 = base64.b64encode(json.dumps(request).encode('utf-8')).decode('ascii')
    script64 = base64.b64encode(SCRIPT.read_bytes()).decode('ascii')
    remote(f"""
$job = Join-Path $bench 'jobs\\{job_id}'
$taskName = 'MushroomQA-Bench-{slot}'
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($task -and $task.State -in @('Running', 'Queued')) {{ throw 'The Windows benchmark slot already has a live task' }}
New-Item -ItemType Directory -Path $job -ErrorAction Stop | Out-Null
[IO.File]::WriteAllBytes((Join-Path $job 'request.json'), [Convert]::FromBase64String('{request64}'))
$script = Join-Path $job 'windows-trial.ps1'
[IO.File]::WriteAllBytes($script, [Convert]::FromBase64String('{script64}'))
$arguments = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "' + $script + '" -Job "' + $job + '"'
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Argument $arguments -WorkingDirectory $job
$principal = New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\\$env:USERNAME" -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Hours 12) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
[IO.File]::WriteAllText((Join-Path $job 'submitted'), [string]$PID)
""")


def inspect(job_id, slot):
    value = remote(f"""
$job = Join-Path $bench 'jobs\\{job_id}'
$result = Get-Content -Raw -LiteralPath (Join-Path $job 'exit.json') -ErrorAction SilentlyContinue
$ready = Get-Content -Raw -LiteralPath (Join-Path $job 'ready.json') -ErrorAction SilentlyContinue
$task = Get-ScheduledTask -TaskName 'MushroomQA-Bench-{slot}' -ErrorAction SilentlyContinue
[pscustomobject]@{{result=$result; ready=$ready; task=[string]$task.State;
    submitted=(Test-Path -LiteralPath (Join-Path $job "submitted"))}} | ConvertTo-Json -Compress
""")
    return json.loads(value.splitlines()[-1])


def fetch_report(job_id, root):
    with tempfile.TemporaryFile() as payload:
        remote(f"""
$job = Join-Path $bench 'jobs\\{job_id}'
& tar.exe -cf - --exclude=session.lock --exclude=fixture-world -C $job .
exit $LASTEXITCODE
""", timeout=180, stdout=payload)
        payload.seek(0)
        with tarfile.open(fileobj=payload) as archive:
            for member in archive.getmembers():
                path = Path(member.name)
                if path.is_absolute() or '..' in path.parts or '\\' in member.name or not (member.isfile() or member.isdir()):
                    raise ValueError(f'Invalid Windows report member {member.name}')
            archive.extractall(root)


def launch_windows_trial(archive, digest, jar, bridge_digest, revision, root, segment,
                         case, slot, tick_rate, stop):
    fixture_id, seed, fixture = case
    root.mkdir(parents=True, exist_ok=False)
    job_id = hashlib.sha256(str(root).encode()).hexdigest()[:24]
    dog = None
    fixture_digest = None
    report = root
    returncode = None
    ready = False
    timed_out = False
    request = {
        'revision': revision, 'stage': segment['stage'], 'fixture': fixture_id,
        'seed': str(seed), 'slot': slot, 'port': 28130 + slot, 'tick_rate': tick_rate,
        'environment': segment.get('environment', {}), 'snapshot_sha256': digest,
        'bridge_sha256': bridge_digest, 'wall_timeout_seconds': 720 + segment['max_ticks'] / tick_rate * 2,
    }
    try:
        request['archive'] = stage_file(archive, 'source', digest)
        request['bridge'] = stage_file(jar, 'bridge', bridge_digest)
        if fixture:
            with tempfile.TemporaryDirectory(prefix='bench-fixture-', dir=root) as scratch:
                scratch = Path(scratch)
                manifest = read_json(prepare_restore(fixture, scratch))
                dog = manifest['dog']
                fixture_digest = read_json(fixture / 'fixture.json')['sha256_of_tar']
                manifest['source'] = 'fixture-world'
                write_json(scratch / 'restore.json', manifest)
                tar_path = scratch / 'fixture.tar'
                with tarfile.open(tar_path, 'w') as tar:
                    tar.add(scratch / 'restore.json', 'restore.json')
                    tar.add(scratch / 'fixture-world', 'fixture-world')
                request['fixture_archive_sha256'] = sha256(tar_path)
                request['fixture_archive'] = stage_file(tar_path, 'fixture', request['fixture_archive_sha256'])
        request.update(dog=dog, fixture_sha256=fixture_digest)
        write_json(root / 'launch.json', {**request, 'windows_job': job_id})
        try:
            submit(job_id, slot, request)
        except (OSError, subprocess.TimeoutExpired):
            # A response can expire after Windows accepted the exact job.
            observed = inspect(job_id, slot)
            if not observed['ready'] and not observed['result'] and not observed.get('submitted'):
                raise
        deadline = time.monotonic() + request['wall_timeout_seconds'] + 180
        start_limit = time.monotonic() + 45
        observed = None
        while time.monotonic() < deadline and not stop.is_set():
            try:
                observed = inspect(job_id, slot)
            except (OSError, subprocess.TimeoutExpired):
                stop.wait(5)
                continue
            if observed['ready'] and not ready:
                receipt = json.loads(observed['ready'])
                keys = ('revision', 'stage', 'seed', 'fixture', 'dog', 'fixture_sha256')
                if any(receipt.get(key) != request.get(key) for key in keys):
                    raise ValueError('Windows native readiness receipt has a different fixture or revision')
                write_json(root / 'windows-ready.json', receipt)
                print(f'Windows ready {segment["id"]} {fixture_id} {root / "windows-ready.json"}', flush=True)
                ready = True
            if observed['result']:
                break
            if observed['task'] not in ('Running', 'Queued') and time.monotonic() >= start_limit:
                raise ValueError('Windows benchmark task stopped without an exit receipt')
            stop.wait(4)
        if not observed or not observed['result']:
            remote(f"New-Item -ItemType File -Force (Join-Path $bench 'jobs\\{job_id}\\stop') | Out-Null")
            ready = ready and not stop.is_set()
            raise ValueError('The Windows benchmark task did not return a verified terminal receipt')
        result = json.loads(observed['result'])
        returncode = result['returncode']
        timed_out = result['timed_out']
        fetch_report(job_id, root)
        reports = sorted((root / 'reports').glob('expedition-survival.*'))
        if reports:
            report = reports[0]
        if not ready:
            if root != report and (root / 'benchmark-setup-error').is_file():
                detail = (root / 'benchmark-setup-error').read_text(encoding='utf-8', errors='replace')
                raise ValueError(detail)
            raise ValueError('Windows client never confirmed readiness on the expected fixture')
        record_native_proof(report, segment['pass'], returncode)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError, tarfile.TarError) as error:
        detail_path = report / 'benchmark-setup-error'
        if not detail_path.exists():
            detail_path.write_text(f'{type(error).__name__}: {error}\n', encoding='utf-8')
    outcome, category = classify(report, segment['pass'], returncode, timed_out and ready)
    return {
        'fixture': fixture_id, 'seed': seed, 'origin': segment['start']['origin'], 'host': 'windows',
        'outcome': outcome, 'category': category, 'report': str(report), 'returncode': returncode,
        'fixture_sha256': fixture_digest, 'ready_receipt': str(root / 'windows-ready.json') if ready else None,
    }
