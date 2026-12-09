param([string] $Revision = '5856690')
$ErrorActionPreference = 'Stop'
$qa = Join-Path $env:USERPROFILE 'MushroomQA'
$runtime = Get-Content (Join-Path $qa 'runtime.json') -Raw | ConvertFrom-Json
$work = Join-Path $qa "expedition-$Revision"
$run = Join-Path $qa ('runs\server-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force $run | Out-Null
Write-Output "Report: $run"

if (!(Test-Path (Join-Path $work 'gradlew.bat'))) {
    New-Item -ItemType Directory -Force "$work.pending" | Out-Null
    tar.exe -xf (Join-Path $qa "expedition-$Revision.zip") -C "$work.pending"
    if ($LASTEXITCODE -ne 0) { throw 'Snapshot extraction failed' }
    Move-Item "$work.pending" $work
}

$env:JAVA_HOME = $runtime.javaHome
$env:PATH = "$($runtime.javaHome)\bin;$(Split-Path $runtime.nodeExe);$env:PATH"
Push-Location $work
try {
    $runLog = Join-Path $run 'game.log'
    $build = Start-Process $env:ComSpec -ArgumentList '/d','/c','gradlew.bat :mushroom-the-yorkie:runGameTestServer -Ptarget_minecraft_version=1.21.11 --no-daemon' `
        -WorkingDirectory $work -RedirectStandardOutput $runLog `
        -RedirectStandardError (Join-Path $run 'stderr.log') -NoNewWindow -PassThru -Wait
    Set-Content -Encoding ascii (Join-Path $run 'exit-code') $build.ExitCode
    Get-Content $runLog -Tail 30
    exit $build.ExitCode
} finally {
    Pop-Location
}
