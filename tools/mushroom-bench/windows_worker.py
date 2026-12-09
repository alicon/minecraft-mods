"""Dispatch benchmark trials through the Dad's Beast QA Windows account."""

import base64
from contextlib import suppress
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import time

from java_information import hud_debug_value
from fixtures import prepare_restore, read_json, sha256, write_json
from results import classify, native_scenario_score, record_creative_kit, record_native_proof, violation_counts
from worker import DEBUG_VIEW, QA_BRIGHTNESS_HOOK, REPO, ssh_base_cmd, wall_timeout_seconds
from windows_ssh import incomplete_powershell_payload, powershell_stdin


SCRIPT = Path(__file__).with_name('windows-trial.ps1')
FRAME_LABEL = re.compile(r'99-live-multiverse-[a-f0-9]{16}\Z')
MAX_FRAME = 4 * 1024 * 1024
PNG_HEADER = b'\x89PNG\r\n\x1a\n'
PNG_END = b'IEND\xaeB\x60\x82'
PS = r"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$bench = Join-Path $env:USERPROFILE 'MushroomQA\bench'
"""


def benchmark_ssh_cmd():
    socket = os.environ.get('MUSHROOM_BENCH_SSH_CONTROL_PATH')
    command = ssh_base_cmd(shared=not socket)
    if socket:
        command[-1:-1] = ['-o', f'ControlPath={socket}', '-o', 'ControlMaster=no']
    return command


def run_ssh(command, *, timeout, powershell_loader=False, **options):
    deadline = time.monotonic() + timeout
    for delay in (1, 2, None):
        result = subprocess.run(command, timeout=max(0, deadline - time.monotonic()), **options)
        error = result.stderr or ''
        if isinstance(error, bytes):
            error = error.decode('utf-8', errors='replace')
        # Retry only receipts that prove the command body never started.
        before_auth = (result.returncode == 255 and error.startswith('kex_exchange_identification:')
                       and ('Connection reset' in error or 'Connection closed' in error))
        loader_exit = powershell_loader and incomplete_powershell_payload(result.returncode, error)
        if not (before_auth or loader_exit) or delay is None or time.monotonic() + delay >= deadline:
            return result
        time.sleep(delay)


def remote(script, timeout=40, stdout=None):
    encoded, payload = powershell_stdin(PS + script)
    command = [*benchmark_ssh_cmd(), 'powershell.exe', '-NoProfile', '-NonInteractive',
               '-EncodedCommand', encoded]
    result = run_ssh(command, input=payload, stdout=subprocess.PIPE if stdout is None else stdout,
                     stderr=subprocess.PIPE, timeout=timeout, powershell_loader=True)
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
        command = ['/usr/bin/sftp', '-q', '-b', '-', *benchmark_ssh_cmd()[1:]]
        quoted = str(path).replace('\\', '\\\\').replace('"', '\\"')
        batch = f'put "{quoted}" "MushroomQA/bench/incoming/{pending}"\n'
        result = run_ssh(command, input=batch, text=True, capture_output=True, timeout=180)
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
    brightness64 = base64.b64encode(QA_BRIGHTNESS_HOOK.read_bytes()).decode('ascii')
    debug_view64 = base64.b64encode((REPO / DEBUG_VIEW).read_bytes()).decode('ascii')
    remote(f"""
$job = Join-Path $bench 'jobs\\{job_id}'
$taskName = 'MushroomQA-Bench-{slot}'
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($task -and $task.State -in @('Running', 'Queued')) {{ throw 'The Windows benchmark slot already has a live task' }}
New-Item -ItemType Directory -Path $job -ErrorAction Stop | Out-Null
[IO.File]::WriteAllBytes((Join-Path $job 'request.json'), [Convert]::FromBase64String('{request64}'))
[IO.File]::WriteAllBytes((Join-Path $job 'qa-brightness.init.gradle'), [Convert]::FromBase64String('{brightness64}'))
[IO.File]::WriteAllBytes((Join-Path $job 'expedition-debug-view.mjs'), [Convert]::FromBase64String('{debug_view64}'))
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


def inspect(job_id, slot, frame_request=None):
    label = frame_request if frame_request and FRAME_LABEL.fullmatch(frame_request) else ''
    value = remote(f"""
$job = Join-Path $bench 'jobs\\{job_id}'
$exitPath = Join-Path $job 'exit.json'
$readyPath = Join-Path $job 'ready.json'
$task = Get-ScheduledTask -TaskName 'MushroomQA-Bench-{slot}' -ErrorAction SilentlyContinue
$result = if ([IO.File]::Exists($exitPath)) {{ [IO.File]::ReadAllText($exitPath) }}
$ready = if ([IO.File]::Exists($readyPath)) {{ [IO.File]::ReadAllText($readyPath) }}
$debug = $null
$captureAvailable = $false
$frame = $null
$label = {ps_string(label)}
if ($ready -and !$result -and $task.State -eq 'Running') {{
    try {{
        $receipt = $ready | ConvertFrom-Json
        $report = Split-Path -Leaf $receipt.report
        if ($report -match '^expedition-survival\\.win-[0-9]{{8}}-[0-9]{{6}}-[a-f0-9]{{8}}$') {{
            $directory = Join-Path (Join-Path $job 'reports') $report
            $status = Join-Path $directory 'status'
            $view = Get-Item -LiteralPath (Join-Path $directory 'debug-view.json') -ErrorAction SilentlyContinue
            if ($view -and $view.Length -le 2048 -and [IO.File]::ReadAllText($status).Trim() -eq 'ready') {{
                $debug = [IO.File]::ReadAllText($view.FullName)
                $captureAvailable = [IO.File]::Exists((Join-Path $directory 'live-view-enabled')) -or
                    [IO.File]::Exists((Join-Path $directory 'restored-checkpoint.json'))
                if ($captureAvailable -and $label) {{
                    $output = Join-Path (Join-Path $directory 'progress-screenshots') ($label + '.png')
                    $image = Get-Item -LiteralPath $output -ErrorAction SilentlyContinue
                    if ($image) {{
                        if ($image.Length -ge 16 -and $image.Length -le {MAX_FRAME}) {{
                            $bytes = [IO.File]::ReadAllBytes($output)
                            if ($bytes.Length -ge 16 -and $bytes.Length -le {MAX_FRAME} -and
                                [BitConverter]::ToString($bytes, 0, 8) -eq '89-50-4E-47-0D-0A-1A-0A' -and
                                [BitConverter]::ToString($bytes, $bytes.Length - 8, 8) -eq '49-45-4E-44-AE-42-60-82') {{
                                $frame = [Convert]::ToBase64String($bytes)
                                [IO.File]::Delete($output)
                            }}
                        }} elseif ($image.Length -gt {MAX_FRAME}) {{
                            [IO.File]::Delete($output)
                        }}
                    }} else {{
                        $inbox = Join-Path $directory 'campaign-progress-view'
                        if (![IO.File]::Exists($inbox)) {{
                            $pending = Join-Path $directory ('.' + $label + '.pending')
                            try {{
                                [IO.File]::WriteAllText($pending, $label)
                                [IO.File]::Move($pending, $inbox)
                            }} catch [IO.IOException] {{
                                if (![IO.File]::Exists($inbox)) {{ throw }}
                            }} finally {{ [IO.File]::Delete($pending) }}
                        }}
                    }}
                }}
            }}
        }}
    }} catch {{ }}
}}
[pscustomobject]@{{result=$result; ready=$ready; task=[string]$task.State;
    debug_view=$debug; capture_available=$captureAvailable; frame=$frame;
    submitted=(Test-Path -LiteralPath (Join-Path $job "submitted"))}} | ConvertTo-Json -Compress
""")
    return json.loads(value.splitlines()[-1])


def fetch_report(job_id, root):
    command = f"""
$job = Join-Path $bench 'jobs\\{job_id}'
& tar.exe -cf - --exclude=session.lock --exclude=fixture-world -C $job .
exit $LASTEXITCODE
"""
    # The job is terminal. Reading its report again cannot repeat the trial.
    for final_attempt in (False, True):
        with tempfile.TemporaryFile() as payload:
            try:
                remote(command, timeout=180, stdout=payload)
            except (OSError, subprocess.TimeoutExpired):
                if final_attempt:
                    raise
                continue
            payload.seek(0)
            with tarfile.open(fileobj=payload) as archive:
                for member in archive.getmembers():
                    path = Path(member.name)
                    if path.is_absolute() or '..' in path.parts or '\\' in member.name or not (member.isfile() or member.isdir()):
                        raise ValueError(f'Invalid Windows report member {member.name}')
                archive.extractall(root)
            return


def launch_windows_trial(archive, digest, jar, bridge_digest, revision, root, segment,
                         case, slot, tick_rate, stop):
    fixture_id, seed, fixture = case
    root.mkdir(parents=True, exist_ok=False)
    job_id = hashlib.sha256(str(root).encode()).hexdigest()[:24]
    dog = None
    fixture_digest = None
    request = {
        'revision': revision, 'stage': segment['stage'], 'segment': segment['id'], 'fixture': fixture_id,
        'seed': str(seed), 'slot': slot, 'port': 28130 + slot, 'tick_rate': tick_rate,
        'environment': {'MUSHROOM_EXPEDITION_HUD_DEBUG': hud_debug_value(revision, segment), **segment.get('environment', {})},
        'snapshot_sha256': digest,
        'bridge_sha256': bridge_digest,
        'wall_timeout_seconds': wall_timeout_seconds(segment['max_ticks'], tick_rate, startup_seconds=720),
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
        request['windows_job'] = job_id
        write_json(root / 'launch.json', request)
        try:
            submit(job_id, slot, request)
        except (OSError, subprocess.TimeoutExpired):
            # A response can expire after Windows accepted the exact job.
            observed = inspect(job_id, slot)
            if not observed['ready'] and not observed['result'] and not observed.get('submitted'):
                raise
        return collect_windows_trial(root, segment, case, request, stop)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError, tarfile.TarError) as error:
        write_setup_error(root, error)
        return trial_result(root, root, segment, case, fixture_digest, None, False, False)


def read_native_receipt(value):
    if not isinstance(value, str):
        raise ValueError('The Windows task returned an invalid receipt')
    data = json.loads(value)
    if not isinstance(data, dict):
        raise ValueError('The Windows task returned an invalid receipt')
    return data


def publish_debug_view(path, receipt, raw, capture_available):
    report = receipt.get('report')
    if not isinstance(report, str) or not isinstance(raw, str) or len(raw.encode('utf-8')) > 2048:
        return
    with suppress(OSError, ValueError):
        lines = json.loads(raw)
        if isinstance(lines, list) and len(lines) <= 5 and all(isinstance(line, str) for line in lines):
            write_json(path, {'run': report.rsplit('\\', 1)[-1], 'lines': lines,
                              'frame_available': capture_available is True})


def pending_frame(root, previous):
    path = root / 'windows-live-view-request'
    with suppress(OSError, ValueError):
        if not path.is_symlink() and 0 <= time.time() - path.stat().st_mtime <= 16:
            with path.open('r', encoding='ascii') as stream:
                label = stream.read(80).strip()
            if label != previous and FRAME_LABEL.fullmatch(label):
                return label
    return None


def publish_frame(root, payload):
    if not isinstance(payload, str) or len(payload) > (MAX_FRAME + 2) // 3 * 4:
        return False
    with suppress(OSError, ValueError):
        pixels = base64.b64decode(payload, validate=True)
        if len(pixels) <= MAX_FRAME and pixels.startswith(PNG_HEADER) and pixels.endswith(PNG_END):
            with tempfile.NamedTemporaryFile(dir=root, delete=False) as file:
                pending = Path(file.name)
                try:
                    file.write(pixels)
                    file.flush()
                    pending.replace(root / 'windows-live-frame.png')
                finally:
                    pending.unlink(missing_ok=True)
            return True
    return False


def collect_windows_trial(root, segment, case, request, stop):
    """Collect a known task without relaunching its disposable native client."""
    job_id = request['windows_job']
    slot = request['slot']
    fixture_id = case[0]
    fixture_digest = request.get('fixture_sha256')
    report = root
    ready = False
    returncode = None
    timed_out = False
    debug_path = root / 'windows-debug-view.json'
    previous_frame = None
    environment = request.get('environment', {})
    live_view = environment.get('MUSHROOM_EXPEDITION_LIVE_VIEW') != '0'
    thought_view = (environment.get('MUSHROOM_EXPEDITION_PRIVATE_RUN') != '1'
                    and (live_view or environment.get('MUSHROOM_EXPEDITION_OWNER_THOUGHT_VIEW') == '1'))
    try:
        deadline = time.monotonic() + request['wall_timeout_seconds'] + 180
        start_limit = time.monotonic() + 45
        observed = None
        inactive_without_receipt = False
        while time.monotonic() < deadline and not stop.is_set():
            frame_request = pending_frame(root, previous_frame) if ready and live_view else None
            try:
                observed = inspect(job_id, slot, frame_request)
            except (OSError, subprocess.TimeoutExpired):
                stop.wait(5)
                continue
            if observed['ready'] and not ready:
                receipt = read_native_receipt(observed['ready'])
                keys = ('revision', 'stage', 'seed', 'fixture', 'dog', 'fixture_sha256')
                if any(receipt.get(key) != request.get(key) for key in keys):
                    raise ValueError('Windows native readiness receipt has a different fixture or revision')
                write_json(root / 'windows-ready.json', receipt)
                if live_view:
                    print(f'Windows ready {segment["id"]} {fixture_id} {root / "windows-ready.json"}', flush=True)
                else:
                    print(f'Windows ready {segment["id"]}', flush=True)
                ready = True
            if observed['result']:
                break
            if ready and thought_view and observed.get('debug_view'):
                publish_debug_view(debug_path, receipt, observed['debug_view'], live_view and observed.get('capture_available'))
            if frame_request and observed.get('frame') and publish_frame(root, observed['frame']):
                previous_frame = frame_request
            inactive = observed['task'] not in ('Running', 'Queued') and time.monotonic() >= start_limit
            if inactive and inactive_without_receipt:
                raise ValueError('Windows benchmark task stopped without an exit receipt')
            inactive_without_receipt = inactive
            stop.wait(4)
        if not observed or not observed['result']:
            remote(f"New-Item -ItemType File -Force (Join-Path $bench 'jobs\\{job_id}\\stop') | Out-Null")
            ready = ready and not stop.is_set()
            raise ValueError('The Windows benchmark task did not return a verified terminal receipt')
        result = read_native_receipt(observed['result'])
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
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError, tarfile.TarError) as error:
        write_setup_error(report, error)
    finally:
        with suppress(OSError):
            debug_path.unlink(missing_ok=True)
    return trial_result(root, report, segment, case, fixture_digest, returncode, timed_out, ready)


def write_setup_error(report, error):
    detail_path = report / 'benchmark-setup-error'
    if not detail_path.exists():
        detail_path.write_text(f'{type(error).__name__}: {error}\n', encoding='utf-8')


def trial_result(root, report, segment, case, fixture_digest, returncode, timed_out, ready):
    timed_out = timed_out and ready
    outcome, category = classify(report, segment['pass'], returncode, timed_out)
    result = {
        'fixture': case[0], 'seed': case[1], 'origin': segment['start']['origin'], 'host': 'windows',
        **native_scenario_score(report, segment.get('stage')),
        'mushroom_violations': violation_counts(report),
        'player_violations': violation_counts(report, subject='player'),
        'outcome': outcome, 'category': category, 'report': str(report), 'returncode': returncode,
        'timed_out': timed_out,
        'fixture_sha256': fixture_digest, 'ready_receipt': str(root / 'windows-ready.json') if ready else None,
    }
    return record_creative_kit(result, report, segment.get('stage'), segment.get('environment', {}))
