$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$qa = Join-Path $env:USERPROFILE 'MushroomQA'
$now = [DateTime]::UtcNow
function Read-TraceTail($path) {
    try {
        $stream = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite, Delete')
        try {
            $size = [int][math]::Min($stream.Length, 180000)
            $offset = $stream.Length - $size
            $stream.Position = $offset
            $reader = [IO.BinaryReader]::new($stream)
            try {
                $lines = [Text.Encoding]::UTF8.GetString($reader.ReadBytes($size)) -split '\r?\n'
                if ($offset) { $lines | Select-Object -Skip 1 } else { $lines }
            } finally {
                $reader.Dispose()
            }
        } finally {
            $stream.Dispose()
        }
    } catch {
        # A closing worker may rotate its trace during this sample.
    }
}
function Get-TimelineCapture($report, $traceAge, $status, $log) {
    $folder = Join-Path $report.FullName 'progress-screenshots'
    $last = Get-ChildItem -LiteralPath $folder -Filter '*.png' -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    $age = if ($last) { ($now - $last.LastWriteTimeUtc).TotalSeconds } else { ($now - $report.CreationTimeUtc).TotalSeconds }
    $pending = Join-Path $report.FullName 'campaign-progress-view'
    $milestone = $false
    if ($age -ge 60 -and $traceAge -le 75 -and $status -eq 'ready' -and (Test-Path -LiteralPath $log)) {
        $recent = Get-Content -LiteralPath $log -Encoding utf8 -Tail 12 | Select-String -Pattern '^\[(?<at>[^\]]+)\]\s*(Result|Milestone|Verification)\s*\|.*\b(adopted|reunited|portal lit|entered the (Nether|End)|checkpoint saved|dragon defeated)\b' | Select-Object -Last 1
        $when = [DateTime]::MinValue
        if ($recent -and [DateTime]::TryParse($recent.Matches[0].Groups['at'].Value, [ref]$when)) {
            $delta = ($now - $when.ToUniversalTime()).TotalSeconds
            $milestone = $delta -ge 0 -and $delta -le [math]::Min(60, $age)
        }
        if (($milestone -or !$last -or $age -ge 240) -and !(Test-Path -LiteralPath $pending)) {
            $kind = if ($milestone) { 'milestone' } else { 'gameplay' }
            $label = '90-timeline-{0}-{1}' -f $kind, [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            try {
                $out = [IO.File]::Open($pending, 'CreateNew', 'Write', 'None')
                try {
                    $bytes = [Text.Encoding]::ASCII.GetBytes($label)
                    $out.Write($bytes, 0, $bytes.Length)
                } finally { $out.Dispose() }
            } catch [IO.IOException] {}
        }
    }
    if (!$last -or $age -gt 600) { return }
    try {
        Add-Type -AssemblyName System.Drawing
        $image = [Drawing.Image]::FromFile($last.FullName)
        try {
            $height = [math]::Max(1, [int]($image.Height * 560 / $image.Width))
            $thumb = [Drawing.Bitmap]::new($image, 560, $height)
            try {
                $stream = [IO.MemoryStream]::new()
                try {
                    $thumb.Save($stream, [Drawing.Imaging.ImageFormat]::Jpeg)
                    if ($stream.Length -le 250000) {
                        @{ at = $last.LastWriteTimeUtc.ToString("yyyy-MM-ddTHH:mm:ss.fff'Z'")
                            jpeg = [Convert]::ToBase64String($stream.ToArray())
                            milestone = $last.Name -like '*-milestone-*' }
                    }
                } finally { $stream.Dispose() }
            } finally { $thumb.Dispose() }
        } finally { $image.Dispose() }
    } catch {
        # A client can be writing or rotating its frame when the sampler reads it.
    }
}
$listeners = @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
    Where-Object { $_.Address.Equals([Net.IPAddress]::Loopback) } | Select-Object -ExpandProperty Port)
$workerPorts = [System.Collections.Generic.HashSet[int]]::new()
foreach ($process in (Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='java.exe' OR Name='node.exe'")) {
    if ($process.CommandLine -match 'expedition-[a-fA-F0-9]+-client-(?<port>[0-9]+)' -or
        $process.CommandLine -match 'run-native-qa\.ps1.*-Port\s+(?<port>[0-9]+)') {
        $null = $workerPorts.Add([int]$Matches.port)
    }
}
foreach ($task in (Get-ScheduledTask -TaskName 'MushroomQA-Pool-*' -ErrorAction SilentlyContinue)) {
    if ($task.State -in @('Running','Queued') -and $task.TaskName -match '^MushroomQA-Pool-(?<port>[0-9]+)$') {
        $null = $workerPorts.Add([int]$Matches.port)
    }
}
$reports = @(foreach ($work in Get-ChildItem $qa -Directory -Filter 'expedition-*-client-*') {
    if ($work.Name -notmatch '^expedition-(?<revision>[a-fA-F0-9]+)-client-(?<port>[0-9]+)$') { continue }
    $port = [int] $Matches.port
    $revision = $Matches.revision
    if (($includeTimeline -or $liveTelemetryOnly) -and !$workerPorts.Contains($port) -and $listeners -notcontains $port) { continue }
    $report = Get-ChildItem (Join-Path $work.FullName 'build\playtest-reports') -Directory -Filter 'expedition-survival.*' -ErrorAction SilentlyContinue |
        Where-Object Name -ne 'expedition-survival.promoted' |
        Sort-Object CreationTimeUtc -Descending | Select-Object -First 1
    if (!$report) { continue }
    $log = Join-Path $report.FullName 'playtest.log'
    $status = Join-Path $report.FullName 'status'
    $clientExit = Join-Path $report.FullName 'client-exit-code'
    $gameLog = Join-Path $report.FullName 'game.log'
    $trace = Get-Item (Join-Path $report.FullName 'actions.jsonl') -ErrorAction SilentlyContinue
    $traceAge = if ($trace) { [math]::Max(0, [math]::Round(($now - $trace.LastWriteTimeUtc).TotalSeconds)) }
    $timelineActions = @(if ($includeTimeline -and $listeners.Contains($port) -and $trace -and $traceAge -le 150) {
        Read-TraceTail $trace.FullName |
            Where-Object { $_ -match '"action":"(?:stationary_activity|observe|go_to|craft|mine|break_block|place|place_block|attack|interact|use_item|eat|sleep|feed|use|attack_entity)"' -and
                $_ -match '"ok":true\s*}$' } |
            Select-Object -Last 24 | ForEach-Object {
                try {
                    $action = $_ | ConvertFrom-Json -ErrorAction Stop
                    $observation = $action.observation | Select-Object inWorld,position,dimension,screen,success,placed,broken,crafted,consumed,slept,hit,arrived,ticks
                    [pscustomobject]@{ at = $action.at; action = $action.action; ok = $action.ok
                        observation = $observation; activity = $action.activity; gameTime = $action.gameTime }
                } catch {
                    # The controller can be writing the final line while it is read.
                }
            }
    })
    $launch = @{}
    $launchPath = Join-Path $report.FullName 'campaign-launch'
    if (Test-Path $launchPath) {
        foreach ($line in Get-Content $launchPath) {
            $field, $value = $line -split '=', 2
            if ($field) { $launch[$field] = $value }
        }
    }
    $terminalBuildFailure = !$listeners.Contains($port) -and !(Test-Path $status) -and
        (Test-Path $gameLog) -and [bool](Get-Content $gameLog -Tail 30 |
            Select-String -Pattern '^BUILD FAILED\b|^> Task .*:runClientGameTest FAILED\b' |
            Select-Object -First 1)
    $runState = if (Test-Path (Join-Path $report.FullName 'retired-for-capacity')) { 'stopped' }
        elseif (Test-Path $status) { (Get-Content $status -Raw).Trim() }
        elseif ((Test-Path $clientExit) -or $terminalBuildFailure) { 'launch_failed' } else { 'starting' }
    $terminal = $null
    $finished = $null
    if (!$includeTimeline -and !$liveTelemetryOnly -and $runState -in @('failed','launch_failed','error')) {
        $evidence = Get-Item -LiteralPath $clientExit,$gameLog -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
        if ($evidence -and ($now - $evidence.LastWriteTimeUtc).TotalHours -lt 2) {
            $finished = $evidence.LastWriteTimeUtc.ToString('o')
            $assertion = Get-Content -LiteralPath $gameLog -Tail 100 -ErrorAction SilentlyContinue |
                Where-Object { $_ -match 'AssertionError:' -and $_ -notmatch 'The Survival controller reported a failure' } |
                Select-Object -Last 1
            $terminal = if ($assertion) { $assertion.Substring(0, [Math]::Min(500, $assertion.Length)) }
                elseif ($runState -eq 'launch_failed') { 'Java client exited before native gameplay started. See game.log.' }
                else { 'The Java client exited unsuccessfully. See game.log.' }
        }
    }
    $frame = if ($includeTimeline -and $listeners.Contains($port) -and $null -ne $traceAge) {
        Get-TimelineCapture $report $traceAge $runState $log
    }
    [pscustomobject]@{
        run = $report.Name
        revision = $revision
        port = $port
        report_age_seconds = [int]($now - $report.CreationTimeUtc).TotalSeconds
        bridge_listening = ($listeners -contains $port)
        worker_running = $workerPorts.Contains($port)
        action_age_seconds = $traceAge
        status = $runState
        finished_utc = $finished
        terminal_reason = $terminal
        timeline_capture = $frame
        controller = $(if (Test-Path $log) { (Get-Content $log -Encoding utf8 -First 1).ToString() })
        latest = @(if (Test-Path $log) {
            Get-Content $log -Encoding utf8 -Tail $(if ($includeTimeline) { 48 } else { 4 }) |
                ForEach-Object { $_.ToString() }
        })
        timeline_actions = $timelineActions
        checkpoints = @(Get-ChildItem $report.FullName -Directory -Filter 'campaign-checkpoint-*').Count
        campaign_mode = $launch.mode
        rewind_reason = $launch.reason
        recovery_drill = $launch.drill
        restored_checkpoint_verified = (Test-Path (Join-Path $report.FullName 'restored-checkpoint.json'))
        closed_failure_archived = (Test-Path (Join-Path $report.FullName 'saved-world\level.dat'))
    }
})
$os = Get-CimInstance Win32_OperatingSystem
@{
    worker = "Dad's Beast"
    platform = 'Windows native Java'
    free_memory_gib = [math]::Round($os.FreePhysicalMemory / 1MB, 2)
    runs = @($reports | Sort-Object @{Expression={if($_.bridge_listening){0}else{1}}},
        @{Expression={if($_.worker_running -and $_.status -in @('starting','resuming')){0}else{1}}},
        @{Expression={if($null -eq $_.action_age_seconds){[double]::PositiveInfinity}else{$_.action_age_seconds}}} |
        Select-Object -First 14)
} | ConvertTo-Json -Depth 6 -Compress
