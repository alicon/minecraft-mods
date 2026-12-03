param(
    [string] $Revision = 'af2b96d',
    [ValidateSet('adoption','expedition','feeding')] [string] $Stage = 'adoption',
    [ValidateSet('rules','jev','fleet-hybrid')] [string] $Policy = 'rules',
    [ValidateRange(1024,65535)] [int] $Port = 27970,
    [string] $Seed = '6001596423589271935',
    [string] $BridgeJar
)
$ErrorActionPreference = 'Stop'
$qa = Join-Path $env:USERPROFILE 'MushroomQA'
$runtime = Get-Content (Join-Path $qa 'runtime.json') -Raw | ConvertFrom-Json
$work = Join-Path $qa "expedition-$Revision-client-$Port"
if (!(Test-Path (Join-Path $work 'gradlew.bat'))) {
    New-Item -ItemType Directory -Force "$work.pending" | Out-Null
    tar.exe -xf (Join-Path $qa "expedition-$Revision.zip") -C "$work.pending"
    if ($LASTEXITCODE -ne 0) { throw 'Snapshot extraction failed' }
    Move-Item "$work.pending" $work
}

$env:JAVA_HOME = $runtime.javaHome
$env:PATH = "$($runtime.javaHome)\bin;$(Split-Path $runtime.nodeExe);$env:PATH"
$env:MUSHROOM_EXPEDITION_NODE = $runtime.nodeExe
$env:MUSHROOM_EXPEDITION_REVISION = $Revision
$env:MUSHROOM_EXPEDITION_STAGE = $Stage
$env:MUSHROOM_EXPEDITION_SEED = $Seed
$env:MUSHROOM_EXPEDITION_SPAWN_RADIUS = '0'
$env:MUSHROOM_EXPEDITION_BRIDGE_PORT = "$Port"
$env:MUSHROOM_EXPEDITION_POLICY = $Policy
if ($Policy -eq 'fleet-hybrid') {
    $sharedGradleHome = if ($env:GRADLE_USER_HOME) { $env:GRADLE_USER_HOME } else { Join-Path $env:USERPROFILE '.gradle' }
    $workerGradleHome = Join-Path $work '.gradle-fleet'
    # Loom rewrites its generated mappings. Seed only the wrapper and dependency downloads.
    foreach ($cache in @('wrapper\dists', 'caches\modules-2')) {
        $source = Join-Path $sharedGradleHome $cache
        if (!(Test-Path -LiteralPath $source -PathType Container)) { continue }
        $target = Join-Path $workerGradleHome $cache
        & robocopy.exe $source $target /E /XJ /R:1 /W:1 /XF '*.lock' '*.lck' /NJH /NJS /NFL /NDL /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "Could not seed disposable Gradle cache $cache" }
    }
    $env:GRADLE_USER_HOME = $workerGradleHome
}
$jevKey = $null
if ($Policy -eq 'jev') {
    $jevKey = $env:OPENROUTER_API_KEY
    if ([string]::IsNullOrWhiteSpace($jevKey)) { throw 'Jev requires its existing QA credential.' }
}
if ($Stage -eq 'expedition') { $env:MUSHROOM_EXPEDITION_CHECKPOINTS = '1' }
$jar = Join-Path $qa 'mc-agent-mcp-dev.jar'
if ($BridgeJar) { $jar = $BridgeJar }
$nativeLauncher = Join-Path $work 'scripts\run-mushroom-java-survival.ps1'
if (Test-Path -LiteralPath $nativeLauncher) {
    if (!$BridgeJar) { $jar = Join-Path $qa 'mc-agent-mcp-stay-pose-dev.jar' }
    if ($Policy -ne 'jev') { Remove-Item Env:OPENROUTER_API_KEY -ErrorAction SilentlyContinue }
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $nativeLauncher -BridgeJar $jar
    exit $LASTEXITCODE
}

if ($Stage -eq 'feeding') { throw 'This snapshot does not include the pinned native Survival launcher.' }
$run = Join-Path $work ('build\playtest-reports\expedition-survival.win-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force $run | Out-Null
Write-Output "Report: $run"
New-Item -ItemType File (Join-Path $run 'start') | Out-Null
Set-Content -Encoding ascii (Join-Path $run 'source-build.txt') "Revision $Revision, $env:COMPUTERNAME, Windows native client"
$env:MUSHROOM_EXPEDITION_STATUS = Join-Path $run 'status'
Remove-Item Env:OPENROUTER_API_KEY -ErrorAction SilentlyContinue

$gradle = "gradlew.bat :mushroom-the-yorkie:runClientGameTest -Pclient_game_tests -Pyorkie_expedition_survival `"-Pyorkie_expedition_agent_jar=$jar`" --no-daemon"
$client = Start-Process $env:ComSpec -ArgumentList '/d','/c',$gradle -WorkingDirectory $work `
    -RedirectStandardOutput (Join-Path $run 'game.log') -RedirectStandardError (Join-Path $run 'game-stderr.log') `
    -NoNewWindow -PassThru
$deadline = (Get-Date).AddMinutes(12)
while (!(Test-Path $env:MUSHROOM_EXPEDITION_STATUS) -and !$client.HasExited -and (Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 1
}
if (!(Test-Path $env:MUSHROOM_EXPEDITION_STATUS)) {
    if ($client.HasExited) {
        Set-Content -Encoding ascii (Join-Path $run 'client-exit-code') $client.ExitCode
        throw "The client closed before the controller became ready. See $run"
    }
    throw "The client has not become ready within twelve minutes. See $run"
}
$env:MUSHROOM_EXPEDITION_CONTROLLER_OWNER = "windows-$PID"
Set-Content -NoNewline -Encoding ascii (Join-Path $run 'controller-owner') $env:MUSHROOM_EXPEDITION_CONTROLLER_OWNER
$env:OPENROUTER_API_KEY = $jevKey
$controller = Start-Process $runtime.nodeExe -ArgumentList 'tools/playtest-harness/src/expedition-supplies.mjs' -WorkingDirectory $work `
    -RedirectStandardOutput (Join-Path $run 'actions.jsonl') -RedirectStandardError (Join-Path $run 'controller.log') `
    -NoNewWindow -PassThru
Remove-Item Env:OPENROUTER_API_KEY -ErrorAction SilentlyContinue
$jevKey = $null
$controller.WaitForExit()
Set-Content -Encoding ascii (Join-Path $run 'controller-exit-code') $controller.ExitCode
if ($controller.ExitCode -ne 0 -and (Get-Content -Raw $env:MUSHROOM_EXPEDITION_STATUS) -eq 'ready') {
    Set-Content -NoNewline -Encoding ascii $env:MUSHROOM_EXPEDITION_STATUS 'failed'
}
$client.WaitForExit()
Set-Content -Encoding ascii (Join-Path $run 'client-exit-code') $client.ExitCode
Get-Content (Join-Path $run 'game.log') -Tail 30
if ($controller.ExitCode -ne 0) { exit $controller.ExitCode }
exit $client.ExitCode
