# This body runs inside an isolated MushroomQA-Pool scheduled task, after the
# dispatcher has verified and extracted the pinned snapshot.
$runtime = Get-Content -Raw -LiteralPath (Join-Path $qa 'runtime.json') | ConvertFrom-Json
$env:JAVA_HOME = $runtime.javaHome
$env:PATH = "$($runtime.javaHome)\bin;$(Split-Path $runtime.nodeExe);$env:PATH"
$env:MUSHROOM_EXPEDITION_NODE = $runtime.nodeExe
$env:MUSHROOM_EXPEDITION_REVISION = $revision
$env:MUSHROOM_EXPEDITION_BRIDGE_PORT = [string]$port
$env:MUSHROOM_EXPEDITION_POLICY = 'rules'
$env:MUSHROOM_EXPEDITION_SPAWN_RADIUS = '0'
$env:MUSHROOM_EXPEDITION_CHECKPOINTS = '0'
Remove-Item Env:OPENROUTER_API_KEY -ErrorAction SilentlyContinue

$nativeLauncher = Join-Path $work 'scripts\run-mushroom-java-survival.ps1'
$bridge = Join-Path $qa 'mc-agent-mcp-3285f04-sleep-dev.jar'
$statusPath = Join-Path $PSScriptRoot 'side-quest-status.json'
$historyPath = Join-Path $PSScriptRoot 'side-quest-history.jsonl'
$stopPath = Join-Path $PSScriptRoot 'stop-side-quests'
$failures = 0
$passed = 0
$iteration = 0
$lastResult = $null
$random = [System.Random]::new($port)

function Publish-SideQuestStatus($state) {
    $receipt = [ordered]@{
        at = [DateTime]::UtcNow.ToString('o'); state = $state; stage = $stage; seed = $seed
        port = $port; iteration = $iteration; passed = $passed; failures = $failures
        last_result = $lastResult
    }
    $temp = "$statusPath.pending"
    [IO.File]::WriteAllText($temp, ($receipt | ConvertTo-Json -Depth 4 -Compress))
    if ([IO.File]::Exists($statusPath)) { [IO.File]::Replace($temp, $statusPath, [NullString]::Value) }
    else { [IO.File]::Move($temp, $statusPath) }
}

function Get-CurrentSideQuestReport($started) {
    Get-ChildItem (Join-Path $work 'build\playtest-reports') -Directory -Filter 'expedition-survival.win-*' -ErrorAction SilentlyContinue |
        Where-Object CreationTimeUtc -ge $started |
        Sort-Object CreationTimeUtc -Descending | Select-Object -First 1
}

# Finish the last attempt well before the scheduler's twelve-hour limit.
$until = [DateTime]::UtcNow.AddHours(11)
while ([DateTime]::UtcNow -lt $until -and !(Test-Path -LiteralPath $stopPath)) {
    $iteration += 1
    if (($iteration - 1) % $stages.Count -eq 0) { $order = @($stages | Sort-Object { $random.Next() }) }
    $stage = $order[($iteration - 1) % $order.Count]
    $seed = $seeds[$random.Next($seeds.Count)]
    $env:MUSHROOM_EXPEDITION_STAGE = $stage
    $env:MUSHROOM_EXPEDITION_SEED = [string]$seed
    Publish-SideQuestStatus 'running'

    $started = [DateTime]::UtcNow
    $arguments = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "{0}" -BridgeJar "{1}"' -f $nativeLauncher, $bridge
    $child = Start-Process powershell.exe -ArgumentList $arguments -WorkingDirectory $work -NoNewWindow -PassThru
    $null = $child.Handle
    $deadline = $started.AddMinutes(12)
    $report = $null
    while (!$report -and !$child.HasExited -and [DateTime]::UtcNow -lt $deadline) {
        $report = Get-CurrentSideQuestReport $started
        if (!$report) { $null = $child.WaitForExit(1000) }
    }
    if ($report -and $stage -ne 'feeding') {
        [IO.File]::WriteAllLines((Join-Path $report.FullName 'campaign-launch'), @('mode=staged', "stage=$stage"))
    }
    $remaining = [Math]::Max(0, [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds)
    $timedOut = !$child.WaitForExit($remaining)
    if ($timedOut) {
        & taskkill.exe /PID $child.Id /T /F 2>&1 | Out-Null
        if (!$child.WaitForExit(15000)) { throw 'Timed out waiting for the owned side quest launcher to exit.' }
    }

    if (!$report) { $report = Get-CurrentSideQuestReport $started }
    $outcome = if ($timedOut) { 'timeout' } elseif ($child.ExitCode -eq 0 -and $report) { 'passed' } else { 'failed' }
    $lastResult = [ordered]@{
        at = [DateTime]::UtcNow.ToString('o'); stage = $stage; seed = $seed; outcome = $outcome
        run = $report.Name; exit_code = $child.ExitCode
    }
    $line = $lastResult | ConvertTo-Json -Compress
    [IO.File]::AppendAllText($historyPath, $line + "`n")
    Write-Output $line
    if ($outcome -eq 'passed') { $passed += 1; $failures = 0 }
    else { $failures += 1 }
    Publish-SideQuestStatus 'between-attempts'
    if ($failures -ge 3) { exit 1 }
    if ($failures) { Start-Sleep -Seconds 20 }
}
Publish-SideQuestStatus 'finished'
