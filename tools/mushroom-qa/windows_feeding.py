"""Ingest the Windows pool's staged feeding receipt with the shared native verifier."""

import argparse
import base64
import binascii
import json
from pathlib import Path
import re
import subprocess

from incident_candidates import git
from incidents import read_packet
import java_feeding as feeding
from supervisor import APPLICATION_PAUSE, QA_HOME, write_json

REPORT = re.compile(r'expedition-survival\.win-[0-9]{8}-[0-9]{6}-[0-9a-f]{8}')
FILES = ('campaign-launch', 'feeding-companion', 'feeding-fixture-build', 'status',
         'client-exit-code', 'controller-exit-code', 'game.log', 'game-stderr.log')
LIMIT = 512_000


def request(home):
    pool = home / 'dads-beast'
    job = read_packet(pool / 'pool-config.json').get('windows_native_feeding_once')
    if not isinstance(job, dict):
        return None
    revision, archive, seed = (job.get(key) for key in ('revision', 'sha256', 'seed'))
    if (not isinstance(revision, str) or not feeding.REVISION.fullmatch(revision)
            or not isinstance(archive, str) or not feeding.DIGEST.fullmatch(archive)
            or type(seed) is not int or not -2**63 <= seed < 2**63):
        return None
    dispatched = read_packet(pool / 'ratchet-ledger.json').get('windows_native_feeding', {})
    port = dispatched.get(f'{revision}:{seed}') if isinstance(dispatched, dict) else None
    if type(port) is not int or not 1024 <= port <= 65535:
        return None
    log = pool / 'pool-logs' / f'win-{port}-rules-staged-feeding-{revision}.log'
    if f'MushroomQA-Pool-{port} submitted.' not in feeding.text(log, 32_768):
        return None
    return {'revision': revision, 'archive_sha256': archive, 'seed': seed, 'port': port}


def remote_receipt(home, job):
    helper = home / 'dads-beast/windows-qa-ssh.py'
    revision, port = job['revision'], job['port']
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
$archive = Join-Path $qa 'native-canaries\expedition-{revision}.zip'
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
    output = meta / 'windows-native-feeding' / f"{revision}-{job['seed']}-{job['port']}"
    receipt_file = output / 'receipt.json'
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
    report = output / run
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
    if verdict and (verdict['outcome'] != 'passed' or decoded.get('controller-exit-code', b'').strip() == b'0'):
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
