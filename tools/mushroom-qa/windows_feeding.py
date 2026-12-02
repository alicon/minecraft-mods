"""Ingest the Windows pool's staged feeding receipt with the shared native verifier."""

import argparse
import base64
import binascii
import io
import json
from pathlib import Path
import re
import subprocess
import tempfile
import time
import zipfile

from incident_candidates import git
from incidents import read_packet
import java_feeding as feeding
from supervisor import APPLICATION_PAUSE, QA_HOME, write_json
from control import application_control

REPORT = re.compile(r'expedition-survival\.win-[0-9]{8}-[0-9]{6}-[0-9a-f]{8}')
FILES = ('campaign-launch', 'feeding-companion', 'feeding-fixture-build', 'status',
         'client-exit-code', 'controller-exit-code', 'game.log', 'game-stderr.log', 'bridge-jar-sha256',
         'feeding-fixture-config')
LIMIT = 512_000
MANAGED = 'native-feeding-request.json'
REQUEST_LIMIT = 7200
WINDOWS_LAUNCHERS = {
    'windows-feeding-launcher.ps1': 'scripts/run-mushroom-java-survival.ps1',
    'windows-feeding-runner.ps1': 'tools/mushroom-pool/run-native-qa.ps1',
    feeding.ISOLATION_INIT_INSTALLED: feeding.ISOLATION_INIT,
}


def request(home, staged=None):
    pool = home / 'dads-beast'
    managed = read_packet(pool / MANAGED) if staged is None else staged
    job = managed or read_packet(pool / 'pool-config.json').get('windows_native_feeding_once')
    if not isinstance(job, dict):
        return None
    revision, archive, seed = (job.get(key) for key in ('revision', 'sha256', 'seed'))
    if (not isinstance(revision, str) or not feeding.REVISION.fullmatch(revision)
            or not isinstance(archive, str) or not feeding.DIGEST.fullmatch(archive)
            or type(seed) is not int or not -2**63 <= seed < 2**63):
        return None
    dispatched = read_packet(pool / 'ratchet-ledger.json').get('windows_native_feeding', {})
    key = f'{revision}:{seed}:{archive}' if managed else f'{revision}:{seed}'
    reservation = dispatched.get(key) if isinstance(dispatched, dict) else None
    port = reservation.get('port') if managed and isinstance(reservation, dict) else reservation
    if type(port) is not int or not 1024 <= port <= 65535:
        return None
    log = pool / 'pool-logs' / f'win-{port}-rules-staged-feeding-{revision}.log'
    if f'MushroomQA-Pool-{port} submitted.' not in feeding.text(log, 32_768):
        return None
    return {'revision': revision, 'archive_sha256': archive, 'seed': seed, 'port': port,
            **({'managed': True, 'launchers': managed.get('launchers'),
                'fixture_config_sha256': managed.get('fixture_config_sha256')} if managed else {})}


def receipt_path(home, job):
    return (home / 'meta-supervisor/windows-native-feeding'
            / f"{job['revision']}-{job['seed']}-{job['port']}" / 'receipt.json')


def registration_exhausted(home, staged, now):
    revision, seed, digest = (staged.get(key) for key in ('revision', 'seed', 'sha256'))
    ledger = read_packet(home / 'dads-beast/ratchet-ledger.json')
    reservation = (ledger.get('windows_native_feeding') or {}).get(f'{revision}:{seed}:{digest}')
    return (isinstance(reservation, dict) and reservation.get('attempts', 0) >= 3
            and now >= reservation.get('retry_at', now))


def keep_queued(home, staged, now):
    """Refresh the same queued snapshot without uploading it again."""
    pool = home / 'dads-beast'
    inbox = pool / MANAGED
    with application_control(home):
        current = read_packet(inbox)
        if (not current or (home / APPLICATION_PAUSE).exists() or (pool / 'paused').exists()
                or any(current.get(key) != value for key, value in staged.items() if key != 'expires_at')):
            return None
        if current.get('expires_at', 0) < now + REQUEST_LIMIT / 2:
            current['expires_at'] = now + REQUEST_LIMIT
            write_json(inbox, current)
        return current


def stage(home, repo, revision, seed):
    """Put the exact revision and fixed Windows launchers in the native pool's inbox."""
    pool = home / 'dads-beast'
    inbox = pool / MANAGED
    if (home / APPLICATION_PAUSE).exists() or (pool / 'paused').exists():
        return None
    launchers = {name: (home / 'meta-supervisor' / source).read_bytes()
                 for source, name in WINDOWS_LAUNCHERS.items()}
    raw_launcher = launchers['scripts/run-mushroom-java-survival.ps1']
    if raw_launcher.count(b'$Format:%H$') != 1:
        raise ValueError('The installed Windows native launcher lacks its revision marker')
    launchers['scripts/run-mushroom-java-survival.ps1'] = raw_launcher.replace(b'$Format:%H$', revision.encode(), 1)
    identities = {name: feeding.sha(launchers[name]) for name in launchers}
    identities['scripts/run-mushroom-java-survival.ps1'] = feeding.sha(raw_launcher)
    current = read_packet(inbox)
    expected = {'revision': revision, 'seed': seed, 'launchers': identities}
    if all(current.get(key) == value for key, value in expected.items()):
        return current
    if current:
        active = request(home)
        if (not active or not receipt_path(home, active).is_file()) and current.get('expires_at', 0) > time.time():
            return None
    original = git(repo, 'archive', '--format=zip', revision).stdout
    with tempfile.TemporaryDirectory(prefix='mushroom-windows-canary-') as directory:
        bundle = Path(directory) / 'snapshot.zip'
        with zipfile.ZipFile(io.BytesIO(original)) as archive, zipfile.ZipFile(bundle, 'w') as package:
            if feeding.ISOLATION in archive.namelist():
                expected['fixture_config_sha256'] = feeding.isolation_digest(archive.read(feeding.ISOLATION))
            for entry in archive.infolist():
                if entry.filename not in launchers:
                    package.writestr(entry, archive.read(entry))
            for name, content in launchers.items():
                package.writestr(zipfile.ZipInfo(name), content)
        digest = feeding.sha(bundle.read_bytes())
        archive = bundle.rename(bundle.with_name(f'expedition-{revision}-{digest}.zip'))
        helper = pool / 'windows-qa-ssh.py'
        uploaded = subprocess.run(['/usr/bin/python3', str(helper), '--upload-feeding', str(archive)],
                                  capture_output=True, text=True, check=True, timeout=125)
        if uploaded.stdout.strip() != digest:
            raise ValueError('The Windows archive hash differs from the submitted archive')
    with application_control(home):
        if ((home / APPLICATION_PAUSE).exists() or (pool / 'paused').exists()
                or read_packet(inbox) != current):
            return None
        expected['sha256'] = digest
        expected['expires_at'] = time.time() + REQUEST_LIMIT
        write_json(inbox, expected)
    return expected


def remote_receipt(home, job):
    helper = home / 'dads-beast/windows-qa-ssh.py'
    revision, port = job['revision'], job['port']
    archive_name = f"expedition-{revision}-{job['archive_sha256']}.zip" if job.get('managed') else f'expedition-{revision}.zip'
    files = ', '.join(f"'{name}'" for name in FILES)
    script = rf'''
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$qa = Join-Path $env:USERPROFILE 'MushroomQA'
$work = Join-Path $qa 'expedition-{revision}-client-{port}'
$reports = Join-Path $work 'build\playtest-reports'
if (!(Test-Path -LiteralPath $reports)) {{ exit 0 }}
$found = @(Get-ChildItem -LiteralPath $reports -Directory | Where-Object {{ $_.Name -match '^{REPORT.pattern}$' }})
if ($found.Count -ne 1) {{ exit 0 }}
$report = $found[0]
if (!(Test-Path -LiteralPath (Join-Path $report.FullName 'client-exit-code'))) {{ exit 0 }}
$archive = Join-Path $qa 'native-canaries\{archive_name}'
$receipt = @{{ run = $report.Name; sha256 = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant(); files = @{{}} }}
foreach ($name in ({files})) {{
    $path = Join-Path $report.FullName $name
    if (!(Test-Path -LiteralPath $path)) {{ continue }}
    $stream = [IO.File]::OpenRead($path)
    try {{
        if ($stream.Length -gt {LIMIT}) {{ $stream.Position = $stream.Length - {LIMIT} }}
        $bytes = [IO.MemoryStream]::new()
        try {{
            $stream.CopyTo($bytes)
            $receipt.files[$name] = [Convert]::ToBase64String($bytes.ToArray())
        }} finally {{ $bytes.Dispose() }}
    }} finally {{ $stream.Dispose() }}
}}
$receipt | ConvertTo-Json -Depth 4 -Compress
'''
    result = subprocess.run(['/usr/bin/python3', str(helper)], input=script, text=True, capture_output=True,
                            check=True, timeout=20)
    return json.loads(result.stdout) if result.stdout.strip() else None


def tick(home, *, fetch=remote_receipt):
    if (home / APPLICATION_PAUSE).exists() or (home / 'dads-beast/paused').exists():
        return
    job = request(home)
    if job is None:
        return
    meta = home / 'meta-supervisor'
    revision = job['revision']
    receipt_file = receipt_path(home, job)
    if receipt_file.is_file():
        return
    try:
        archive = fetch(home, job)
    except (subprocess.SubprocessError, OSError, ValueError):
        return  # Windows can be asleep or compiling; leave the request intact.
    if not isinstance(archive, dict):
        return
    run = archive.get('run')
    data = archive.get('files')
    if (archive.get('sha256') != job['archive_sha256'] or not isinstance(run, str) or not REPORT.fullmatch(run)
            or not isinstance(data, dict) or not set(data) <= set(FILES)):
        return
    report = receipt_file.parent / run
    try:
        decoded = {name: base64.b64decode(payload, validate=True) for name, payload in data.items()
                   if isinstance(payload, str) and len(payload) <= 4 * ((LIMIT + 2) // 3)}
        code = int(decoded['client-exit-code'])
        source = git(meta / 'incident-sources/repo.git', 'show', f'{revision}:{feeding.FIXTURE}').stdout
    except (binascii.Error, KeyError, OSError, ValueError, subprocess.SubprocessError):
        return
    report.mkdir(parents=True, exist_ok=True)
    for name, content in decoded.items():
        (report / name).write_bytes(content)
    verdict = feeding.proof(report, seed=job['seed'], revision=revision, digest=feeding.sha(source), code=code)
    bridge = decoded.get('bridge-jar-sha256', b'').decode(errors='replace').strip()
    if (verdict and (not job.get('managed') or (feeding.DIGEST.fullmatch(bridge)
                    and verdict.get('fixture_config_sha256') == job.get('fixture_config_sha256')))
            and (verdict['outcome'] != 'passed' or decoded.get('controller-exit-code', b'').strip() == b'0')):
        if bridge:
            verdict['bridge_sha256'] = bridge
        result = {'state': 'verified', 'native': verdict}
    else:
        result = {'state': 'withheld', 'reason': 'The rendered Windows report did not prove the native assertion.'}
    write_json(receipt_file, {**job, **result, 'report': str(report.relative_to(home)), 'client_exit_code': code})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    tick(parser.parse_args().qa_home)


if __name__ == '__main__':
    main()
