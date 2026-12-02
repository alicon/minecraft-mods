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
$env:MUSHROOM_EXPEDITION_TIMING = '1'
$env:MUSHROOM_EXPEDITION_CLIENT_STARTUP_LOCK = Join-Path $qa 'side-quest-native-client-startup.lock'
Remove-Item Env:OPENROUTER_API_KEY -ErrorAction SilentlyContinue

$bridge = Join-Path $qa 'mc-agent-mcp-stay-pose-dev.jar'
$bridgeHash = '8b48bfd000951d7d8603fc5be044d6d961ebb894469c0feb0f977966eb68c44b'
if (!(Test-Path -LiteralPath $bridge) -or (Get-FileHash -LiteralPath $bridge -Algorithm SHA256).Hash -ne $bridgeHash) {
    throw 'The pinned side quest bridge must report both sitting and sleeping poses.'
}
$sharedGradleHome = if ($env:GRADLE_USER_HOME) { $env:GRADLE_USER_HOME } else { Join-Path $env:USERPROFILE '.gradle' }
$privateGradleHome = Join-Path $PSScriptRoot 'side-quest-gradle'
# Give Loom and Gradle generated artifacts a single writer. Seed dependency
# downloads and the wrapper, but let Loom build its own mappings and jars.
foreach ($cache in @('wrapper\dists', 'caches\modules-2')) {
    $source = Join-Path $sharedGradleHome $cache
    if (!(Test-Path -LiteralPath $source -PathType Container)) { continue }
    $target = Join-Path $privateGradleHome $cache
    & robocopy.exe $source $target /E /XJ /R:1 /W:1 /XF '*.lock' '*.lck' /NJH /NJS /NFL /NDL /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Could not seed disposable Gradle cache $cache" }
}
$env:GRADLE_USER_HOME = $privateGradleHome
$privateNativeHome = Join-Path $PSScriptRoot 'side-quest-native'
$nativeOption = '-Dorg.lwjgl.system.SharedLibraryExtractPath="{0}"' -f $privateNativeHome
$env:JAVA_TOOL_OPTIONS = "$($env:JAVA_TOOL_OPTIONS) $nativeOption".Trim()

$nativeLauncher = Join-Path $work 'scripts\run-mushroom-java-survival.ps1'
$statusPath = Join-Path $PSScriptRoot 'side-quest-status.json'
$historyPath = Join-Path $PSScriptRoot 'side-quest-history.jsonl'
$stopPath = Join-Path $PSScriptRoot 'stop-side-quests'
$startupSchedule = Join-Path $qa 'side-quest-startup-schedule'
$queueTool = Join-Path $work 'tools\playtest-harness\src\side-quest-queue.mjs'
$campRoot = Join-Path $qa 'side-quest-earned-camps'
. (Join-Path $work 'tools\mushroom-pool\windows-side-quest-camps.ps1')
$queueState = Join-Path $qa "side-quest-queue-$revision.json"
$queueLock = "$queueState.lock"
$startupSpacing = 18
$failures = 0
$passed = 0
$iteration = 0
$lastResult = $null
$quest = $null

function Publish-SideQuestStatus($state) {
    $receipt = [ordered]@{
        at = [DateTime]::UtcNow.ToString('o'); state = $state; stage = $stage; seed = $seed
        port = $port; iteration = $iteration; passed = $passed; failures = $failures
        last_result = $lastResult; gradle_cache = 'private'; native_cache = 'private'
        revision = $revision; playlist = $stages; startup_spacing_seconds = $startupSpacing
        scenario_id = $quest.id; scenario_label = $scenarioLabel
        active_seconds = $timing.active_seconds; elapsed_seconds = $timing.elapsed_seconds
        target_seconds = $quest.target_seconds; avg_solve_seconds = $quest.avg_solve_seconds
        avg_play_session_seconds = $quest.avg_play_session_seconds; solve_samples = $quest.solve_samples
        bridge_sha256 = $bridgeHash; serialized_startup = $true
    }
    $temp = "$statusPath.pending"
    [IO.File]::WriteAllText($temp, ($receipt | ConvertTo-Json -Depth 4 -Compress))
    if ([IO.File]::Exists($statusPath)) { [IO.File]::Replace($temp, $statusPath, [NullString]::Value) }
    else { [IO.File]::Move($temp, $statusPath) }
}

function Wait-SideQuestStartup {
    $deadline = [DateTime]::UtcNow.AddMinutes(2)
    while (!(Test-Path -LiteralPath $stopPath) -and [DateTime]::UtcNow -lt $deadline) {
        $schedule = $null
        try { $schedule = [IO.File]::Open($startupSchedule, 'OpenOrCreate', 'ReadWrite', 'None') }
        catch [IO.IOException] { }
        if ($schedule) {
            try {
                $now = [DateTime]::UtcNow.Ticks
                $next = 0L
                if ($schedule.Length -eq 8) {
                    $bytes = New-Object byte[] 8
                    if ($schedule.Read($bytes, 0, 8) -eq 8) { $next = [BitConverter]::ToInt64($bytes, 0) }
                }
                if ($now -ge $next) {
                    $schedule.Position = 0
                    $bytes = [BitConverter]::GetBytes([long]($now + $startupSpacing * [TimeSpan]::TicksPerSecond))
                    $schedule.Write($bytes, 0, $bytes.Length)
                    $schedule.SetLength(8)
                    return $true
                }
            } finally { $schedule.Dispose() }
        }
        Start-Sleep -Seconds 1
    }
    return $false
}

function Invoke-SideQuestQueue {
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    $lease = $null
    while (!$lease -and [DateTime]::UtcNow -lt $deadline) {
        try { $lease = [IO.File]::Open($queueLock, 'OpenOrCreate', 'ReadWrite', 'None') }
        catch [IO.IOException] { Start-Sleep -Milliseconds 100 }
    }
    if (!$lease) { throw 'Could not acquire the shared side quest queue.' }
    try {
        $response = & $runtime.nodeExe $queueTool $queueState @args
        if ($LASTEXITCODE -ne 0) { throw 'The shared side quest queue transaction failed.' }
        return $response | ConvertFrom-Json
    } finally { $lease.Dispose() }
}

function Get-CurrentSideQuestReport($started) {
    Get-ChildItem (Join-Path $work 'build\playtest-reports') -Directory -Filter 'expedition-survival.win-*' -ErrorAction SilentlyContinue |
        Where-Object CreationTimeUtc -ge $started |
        Sort-Object CreationTimeUtc -Descending | Select-Object -First 1
}

function Read-SideQuestTiming($report) {
    if (!$report) { return }
    $path = Join-Path $report.FullName 'side-quest-timing.json'
    try { return [IO.File]::ReadAllText($path) | ConvertFrom-Json }
    catch [IO.IOException] { return }
}

function Get-SideQuestGameplayFailure($report) {
    $controller = Join-Path $report.FullName 'controller.log'
    $verdict = Join-Path $report.FullName 'controller-exit-code'
    $trace = Join-Path $report.FullName 'playtest.log'
    if (![IO.File]::Exists($controller) -or ![IO.File]::Exists($verdict) -or ![IO.File]::Exists($trace)) { return }
    if ([IO.File]::ReadAllText($verdict).Trim() -ne '1' -or
        !(Select-String -LiteralPath $controller -Pattern 'AssertionError \[ERR_ASSERTION\]' -Quiet)) { return }
    $last = Select-String -LiteralPath $trace -Pattern 'Result \| Run stopped\. (.+)$' | Select-Object -Last 1
    if ($last) { return [string]$last.Matches[0].Groups[1].Value }
}

# Allow even a long attempt to finish before Task Scheduler enforces its twelve-hour limit.
$until = [DateTime]::UtcNow.AddHours(12).AddMinutes(-120)
$queueMode = if ($adaptiveTrips) { 'adaptive' } else { 'trail' }
$child = $null
try {
    while ([DateTime]::UtcNow -lt $until -and !(Test-Path -LiteralPath $stopPath)) {
        if (!(Wait-SideQuestStartup)) {
            if (Test-Path -LiteralPath $stopPath) { break }
            throw 'Could not reserve a staggered Windows side quest startup.'
        }
        $iteration += 1
        $playlist = if ($stages.Count) { $stages -join ',' } else { '-' }
        $camps = if ($adaptiveTrips) { Get-EarnedCampChoices $campRoot } else { '-' }
        $quest = Invoke-SideQuestQueue claim $revision $playlist ($seeds -join ',') $queueMode $camps
        $timing = $null
        $stage = $quest.stage
        $seed = $quest.seed
        $scenario = $quest | ConvertTo-Json -Depth 8 -Compress
        $scenarioLabel = if ($quest.label) { $quest.label }
            elseif ($quest.route) { ($quest.route | ForEach-Object { $_.kind }) -join ', ' }
        $env:MUSHROOM_EXPEDITION_SIDE_TRIP = if ($quest.target_seconds) { '1' } else { '0' }
        $env:MUSHROOM_EXPEDITION_SIDE_TRIP_ORIGIN = [string]$quest.origin
        if ($quest.source_run) { $env:MUSHROOM_EXPEDITION_RESTORE_MANIFEST = Copy-EarnedCampForTrip $campRoot $work $quest }
        else { Remove-Item Env:MUSHROOM_EXPEDITION_RESTORE_MANIFEST -ErrorAction SilentlyContinue }
        if ($quest.route) { $env:MUSHROOM_EXPEDITION_TRAIL = $scenario }
        else { Remove-Item Env:MUSHROOM_EXPEDITION_TRAIL -ErrorAction SilentlyContinue }
        $env:MUSHROOM_EXPEDITION_STAGE = $stage
        $env:MUSHROOM_EXPEDITION_SEED = [string]$seed
        $env:MUSHROOM_EXPEDITION_QUARRY_WAKE_MID_ASCENT = if ($stage -eq 'quarry-wake') { '1' } else { '0' }
        Publish-SideQuestStatus 'running'

        $started = [DateTime]::UtcNow
        $arguments = '-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "{0}" -BridgeJar "{1}"' -f $nativeLauncher, $bridge
        $child = Start-Process powershell.exe -ArgumentList $arguments -WorkingDirectory $work -NoNewWindow -PassThru
        $null = $child.Handle
        $budget = if ($quest.timeout_minutes) { [int]$quest.timeout_minutes } else { 12 }
        $deadline = $started.AddMinutes($budget)
        $report = $null
        while (!$report -and !$child.HasExited -and [DateTime]::UtcNow -lt $deadline) {
            $report = Get-CurrentSideQuestReport $started
            if (!$report) { $null = $child.WaitForExit(1000) }
        }
        if ($report) {
            [IO.File]::WriteAllText((Join-Path $report.FullName 'side-quest-scenario.json'), $scenario)
            if ($stage -ne 'feeding') {
                $mode = if ($quest.source_run) { 'restore' } else { 'staged' }
                [IO.File]::WriteAllLines((Join-Path $report.FullName 'campaign-launch'), @("mode=$mode", "stage=$stage"))
            }
        }
        while (!$child.HasExited -and [DateTime]::UtcNow -lt $deadline) {
            $remaining = [Math]::Max(0, [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds)
            if ($child.WaitForExit([Math]::Min(25000, $remaining))) { break }
            $timing = Read-SideQuestTiming $report
            Publish-SideQuestStatus 'running'
        }
        $timedOut = !$child.HasExited
        if ($timedOut) {
            & taskkill.exe /PID $child.Id /T /F 2>&1 | Out-Null
            if (!$child.WaitForExit(15000)) { throw 'Timed out waiting for the owned side quest launcher to exit.' }
        }

        if (!$report) { $report = Get-CurrentSideQuestReport $started }
        $clientStartup = if ($report) {
            $eventPath = Join-Path $report.FullName 'client-startup-lock'
            if ([IO.File]::Exists($eventPath)) { [IO.File]::ReadAllText($eventPath) }
        }
        $outcome = if ($timedOut) { 'timeout' } elseif ($child.ExitCode -eq 0 -and $clientStartup) { 'passed' } else { 'failed' }
        if ($report -and !(Test-Path -LiteralPath (Join-Path $report.FullName 'side-quest-scenario.json'))) {
            [IO.File]::WriteAllText((Join-Path $report.FullName 'side-quest-scenario.json'), $scenario)
        }
        $timing = Read-SideQuestTiming $report
        $gameplayFailure = if ($adaptiveTrips -and $outcome -eq 'failed' -and $clientStartup -and $timing.active_seconds -gt 0) {
            Get-SideQuestGameplayFailure $report
        }
        $lastResult = [ordered]@{
            at = [DateTime]::UtcNow.ToString('o'); stage = $stage; seed = $seed; outcome = $outcome
            run = $report.Name; exit_code = $child.ExitCode
            scenario_id = $quest.id; scenario_label = $scenarioLabel; revision = $revision
            source_run = $quest.source_run
            elapsed_seconds = $timing.elapsed_seconds; active_seconds = $timing.active_seconds
            native_startup_at = $clientStartup; bridge_sha256 = $bridgeHash
            gameplay_failure = $gameplayFailure
        }
        $line = $lastResult | ConvertTo-Json -Compress
        [IO.File]::AppendAllText($historyPath, $line + "`n")
        Write-Output $line
        if (!(Invoke-SideQuestQueue finish $quest.token $outcome ([int]$timing.active_seconds) ([int]$timing.elapsed_seconds))) {
            throw "The side quest queue lost reservation $($quest.token)."
        }
        if ($adaptiveTrips -and $outcome -eq 'passed' -and $stage -eq 'stone') {
            try { Save-EarnedSideQuestCamp $campRoot $work $report $seed }
            catch { Write-Warning "Could not archive the passed Survival camp: $($_.Exception.Message)" }
        }
        if ($outcome -eq 'passed') { $passed += 1 }
        if ($outcome -eq 'passed' -or $gameplayFailure) { $failures = 0 }
        else { $failures += 1 }
        Publish-SideQuestStatus 'between-attempts'
        if ($failures -ge 3) { exit 1 }
        if ($outcome -ne 'passed') { Start-Sleep -Seconds 20 }
    }
    Publish-SideQuestStatus 'finished'
} finally {
    if (!$child -or $child.HasExited) {
        foreach ($cache in @($privateGradleHome, $privateNativeHome)) {
            if (Test-Path -LiteralPath $cache) {
                Remove-Item -LiteralPath $cache -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    }
}
exit 0
