param(
    [Parameter(Mandatory)][string] $BridgeJar
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$bridge = (Get-Item -LiteralPath $BridgeJar).FullName
$node = if ($env:MUSHROOM_EXPEDITION_NODE) { $env:MUSHROOM_EXPEDITION_NODE } else { (Get-Command node.exe).Source }
$env:MUSHROOM_EXPEDITION_NODE = $node
$root = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root

if (!$env:MUSHROOM_EXPEDITION_LIVE_VIEW) { $env:MUSHROOM_EXPEDITION_LIVE_VIEW = '1' }
if (!$env:MUSHROOM_EXPEDITION_STAGE) { $env:MUSHROOM_EXPEDITION_STAGE = 'adoption' }
if (!$env:MUSHROOM_EXPEDITION_SMOOTH_LOOK) { $env:MUSHROOM_EXPEDITION_SMOOTH_LOOK = '1' }
if (!$env:MUSHROOM_EXPEDITION_SEED) { $env:MUSHROOM_EXPEDITION_SEED = '1' }
if (!$env:MUSHROOM_EXPEDITION_SPAWN_RADIUS) { $env:MUSHROOM_EXPEDITION_SPAWN_RADIUS = '0' }
$assisted = $env:MUSHROOM_EXPEDITION_STAGE -eq 'assisted'
if ($assisted) {
    if (!$env:MUSHROOM_EXPEDITION_ASSISTED_DRIVER -or ![IO.Path]::IsPathRooted($env:MUSHROOM_EXPEDITION_ASSISTED_DRIVER) -or
        !(Test-Path -LiteralPath $env:MUSHROOM_EXPEDITION_ASSISTED_DRIVER -PathType Leaf) -or
        !$env:MUSHROOM_EXPEDITION_RESTORE_MANIFEST -or !(Test-Path -LiteralPath $env:MUSHROOM_EXPEDITION_RESTORE_MANIFEST -PathType Leaf)) {
        throw 'An assisted job requires an absolute script path and a closed save manifest.'
    }
    $env:MUSHROOM_EXPEDITION_CHECKPOINTS = '0'
}
$checkpoints = $env:MUSHROOM_EXPEDITION_CHECKPOINTS -eq '1'
if (!$env:MUSHROOM_EXPEDITION_RECOVER_OWNER -and $env:MUSHROOM_EXPEDITION_SIDE_TRIP -eq '1') {
    $env:MUSHROOM_EXPEDITION_RECOVER_OWNER = '1'
} elseif (!$env:MUSHROOM_EXPEDITION_RECOVER_OWNER -and $checkpoints -and $env:MUSHROOM_EXPEDITION_STAGE -eq 'expedition' `
        -and !$env:MUSHROOM_EXPEDITION_RECOVERY_DRILL -and !$env:MUSHROOM_EXPEDITION_CHECKPOINT_DRILL) {
    $env:MUSHROOM_EXPEDITION_RECOVER_OWNER = '1'
}
if ($checkpoints -and $env:MUSHROOM_EXPEDITION_CHECKPOINT_CHILD -ne '1') {
    if ($env:MUSHROOM_EXPEDITION_STAGE -notin @('stone','iron','nether','nether-powder','stronghold','expedition')) {
        throw 'Campaign checkpoints require a stage that continues after adoption.'
    }
    & $node 'tools/playtest-harness/src/expedition-recovery.mjs' $bridge
    exit $LASTEXITCODE
}

$token = [Guid]::NewGuid().ToString('N').Substring(0, 8)
$reportRoot = Join-Path $root 'build\playtest-reports'
if ($env:MUSHROOM_EXPEDITION_REPORT_ROOT) {
    $reportRoot = $env:MUSHROOM_EXPEDITION_REPORT_ROOT
    if (![IO.Path]::IsPathRooted($reportRoot)) { throw 'Use an absolute native report path.' }
}
$run = Join-Path $reportRoot ("expedition-survival.win-{0}-{1}" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $token)
New-Item -ItemType Directory -Force $run | Out-Null
Write-Output "Report: $run"
$start = New-Item -ItemType File (Join-Path $run 'start')
Set-Content -Encoding ascii (Join-Path $run 'source-build.txt') "Revision $env:MUSHROOM_EXPEDITION_REVISION, $env:COMPUTERNAME, Windows native client"
$env:MUSHROOM_EXPEDITION_STATUS = Join-Path $run 'status'
$feedingInit = ''
$campaignMode = if ($assisted) { 'assisted' } elseif ($env:MUSHROOM_EXPEDITION_RESTORE_MANIFEST) { 'restore' } elseif (
    $env:MUSHROOM_EXPEDITION_STAGE -in @('feeding', 'scouted-trail')
) { 'staged' } else { 'fresh' }
if ($assisted) {
    Set-Content -Encoding ascii (Join-Path $run 'campaign-launch') @('mode=assisted', 'stage=assisted')
} elseif ($env:MUSHROOM_EXPEDITION_STAGE -eq 'feeding') {
    Set-Content -Encoding ascii (Join-Path $run 'campaign-launch') @('mode=staged', 'stage=feeding')
    $profile = Join-Path $root 'tools\playtest-harness\fixtures\java-feeding-isolation.json'
    if (Test-Path -LiteralPath $profile) {
        $feedingInit = ' --init-script scripts/mushroom-feeding-config.init.gradle'
    }
    $bridgeDigest = (Get-FileHash -LiteralPath $bridge -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -Encoding ascii (Join-Path $run 'bridge-jar-sha256') $bridgeDigest
    $revision = '$Format:%H$'
    $fixturePath = 'mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest/java/dev/alicon/mushroomyorkie/entity/ExpeditionFeedingClientScenario.java'
    if ($revision -notmatch '^[0-9a-f]{40}$') {
        if ((Get-Command git.exe -ErrorAction SilentlyContinue) -and !(git.exe status --porcelain -- $fixturePath 2>$null) -and $LASTEXITCODE -eq 0) {
            $revision = git.exe rev-parse HEAD
        }
    }
    if ($revision -match '^[0-9a-f]{40}$') {
        $fixtureDigest = (Get-FileHash -LiteralPath (Join-Path $root $fixturePath) -Algorithm SHA256).Hash.ToLowerInvariant()
        Set-Content -Encoding ascii (Join-Path $run 'feeding-fixture-build') "$revision $fixtureDigest"
    }
} else {
    $drill = if ($env:MUSHROOM_EXPEDITION_RECOVERY_DRILL) { $env:MUSHROOM_EXPEDITION_RECOVERY_DRILL } else { $env:MUSHROOM_EXPEDITION_CHECKPOINT_DRILL }
    Set-Content -Encoding ascii (Join-Path $run 'campaign-launch') @(
        "mode=$campaignMode", "stage=$env:MUSHROOM_EXPEDITION_STAGE", "reason=$env:MUSHROOM_EXPEDITION_RECOVERY_REASON", "drill=$drill"
    )
}
[IO.File]::AppendAllText((Join-Path $run 'campaign-launch'), "chat_debug=$(if ($env:MUSHROOM_EXPEDITION_CHAT_DEBUG -eq '0') { '0' } else { '1' })`r`n")

$client = $null
$controller = $null
$debugView = $null
$chat = $null
$owner = "windows-$PID"
$ownerFile = Join-Path $run 'controller-owner'
$env:MUSHROOM_EXPEDITION_CONTROLLER_OWNER = $owner
Set-Content -NoNewline -Encoding ascii $ownerFile $owner
$deepRecord = $null
$python = Get-Command python.exe, py.exe, python3.exe -CommandType Application -ErrorAction SilentlyContinue |
    Where-Object { $_.Source -notlike '*\WindowsApps\*' } | Select-Object -First 1
$pythonArgs = @()
if ($python -and $python.Name -eq 'py.exe') { $pythonArgs += '-3' }
$key = $env:OPENROUTER_API_KEY
Remove-Item Env:OPENROUTER_API_KEY -ErrorAction SilentlyContinue
try {
    $gradle = "gradlew.bat :mushroom-the-yorkie:runClientGameTest -Pclient_game_tests -Pyorkie_expedition_survival `"-Pyorkie_expedition_agent_jar=$bridge`" --no-daemon$feedingInit"
    $client = Start-Process $env:ComSpec -ArgumentList '/d','/c',$gradle -WorkingDirectory $root `
        -RedirectStandardOutput (Join-Path $run 'game.log') -RedirectStandardError (Join-Path $run 'game-stderr.log') `
        -NoNewWindow -PassThru
    # Keep the process handle open so Windows PowerShell can read the exit code after termination.
    $null = $client.Handle
    $deadline = (Get-Date).AddMinutes(12)
    $status = $env:MUSHROOM_EXPEDITION_STATUS
    while (!(Test-Path -LiteralPath $status) -and !$client.HasExited -and (Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 1
    }
    $controllerExit = 0
    if (Test-Path -LiteralPath $status) {
        try {
            $debugView = Start-Process $node -ArgumentList 'tools/playtest-harness/src/expedition-debug-view.mjs', ('"{0}"' -f $run) `
                -WorkingDirectory $root -NoNewWindow -PassThru `
                -RedirectStandardOutput (Join-Path $run 'debug-view.log') `
                -RedirectStandardError (Join-Path $run 'debug-view-stderr.log')
            $null = $debugView.Handle
        } catch {
            Write-Warning "Could not start the expedition debug view. See $run"
        }
        if ($env:MUSHROOM_DEEP_DIVE -ne '0' -and $env:MUSHROOM_EXPEDITION_LIVE_VIEW -eq '1' -and $python -and
            $env:MUSHROOM_EXPEDITION_PRIVATE_RUN -ne '1' -and
            (Test-Path -LiteralPath 'tools/mushroom-bench/deep_record.py' -PathType Leaf)) {
            try {
                $deepRecord = Start-Process -FilePath $python.Source `
                    -ArgumentList (@($pythonArgs) + @('-I', 'tools/mushroom-bench/deep_record.py', ('"{0}"' -f $run))) `
                    -WorkingDirectory $root -NoNewWindow -PassThru `
                    -RedirectStandardOutput (Join-Path $run 'deep-record.log') `
                    -RedirectStandardError (Join-Path $run 'deep-record-stderr.log')
            } catch {
                Write-Warning "Could not start the expedition frame recorder. See $run"
            }
        }
        if ($env:MUSHROOM_EXPEDITION_CHAT_DEBUG -ne '0') {
            if ($env:MUSHROOM_EXPEDITION_NARRATOR_MODEL) { $env:OPENROUTER_API_KEY = $key }
            try {
                $chat = Start-Process $node -ArgumentList 'tools/playtest-harness/src/expedition-chat-debug.mjs', ('"{0}"' -f $run) `
                    -WorkingDirectory $root -NoNewWindow -PassThru `
                    -RedirectStandardOutput (Join-Path $run 'chat-debug.log') `
                    -RedirectStandardError (Join-Path $run 'chat-debug-stderr.log')
            } catch {
                Write-Warning "Could not start expedition chat. See $run"
            } finally {
                Remove-Item Env:OPENROUTER_API_KEY -ErrorAction SilentlyContinue
            }
        }
        $env:OPENROUTER_API_KEY = $key
        try {
            if ($env:MUSHROOM_EXPEDITION_STAGE -eq 'dojo') {
                $controller = Start-Process $node -ArgumentList 'tools/playtest-harness/src/dojo.mjs' `
                    -WorkingDirectory $root -NoNewWindow -PassThru `
                    -RedirectStandardOutput (Join-Path $run 'actions.jsonl') -RedirectStandardError (Join-Path $run 'controller.log')
            } elseif ($assisted -or $env:MUSHROOM_EXPEDITION_LIVE -eq '1' -or $env:MUSHROOM_EXPEDITION_RECOVER_OWNER -eq '1') {
                $controller = Start-Process $node -ArgumentList 'tools/playtest-harness/src/expedition-live-controller.mjs' `
                    -WorkingDirectory $root -NoNewWindow -PassThru
            } else {
                $controller = Start-Process $node -ArgumentList 'tools/playtest-harness/src/expedition-supplies.mjs' -WorkingDirectory $root `
                    -RedirectStandardOutput (Join-Path $run 'actions.jsonl') -RedirectStandardError (Join-Path $run 'controller.log') `
                    -NoNewWindow -PassThru
            }
            $null = $controller.Handle
        } finally {
            Remove-Item Env:OPENROUTER_API_KEY -ErrorAction SilentlyContinue
        }
        $controller.WaitForExit()
        $controllerExit = $controller.ExitCode
        if ($null -eq $controllerExit) { $controllerExit = 1 }
        Set-Content -Encoding ascii (Join-Path $run 'controller-exit-code') $controllerExit
        if ($controllerExit -ne 0 -and (Get-Content -Raw $status) -eq 'ready' -and (Get-Content -Raw $ownerFile) -eq $owner) {
            $pending = Join-Path $run 'controller-failed'
            $backup = Join-Path $run 'controller-status-before-failure'
            [IO.File]::WriteAllText($pending, 'failed')
            [IO.File]::Replace($pending, $status, $backup)
            Remove-Item -LiteralPath $backup
        }
    } elseif (!$client.HasExited) {
        throw "The native client did not become ready within twelve minutes. See $run"
    }
    $client.WaitForExit()
    $clientExit = $client.ExitCode
    if ($null -eq $clientExit) { $clientExit = 1 }
    Set-Content -Encoding ascii (Join-Path $run 'client-exit-code') $clientExit
} finally {
    foreach ($child in @($debugView, $deepRecord, $chat, $controller, $client)) {
        if ($child -and !$child.HasExited) {
            & taskkill.exe /PID $child.Id /T /F 2>&1 | Out-Null
        }
    }
}

$runtime = Join-Path $root 'mods\mushroom-the-yorkie\build\run\clientGameTest'
$nativeStatus = if (Test-Path -LiteralPath $status) { Get-Content -LiteralPath $status -Raw }
if ($env:MUSHROOM_POSTMORTEM_BENCH -ne '1' -and $python -and
    (Test-Path -LiteralPath (Join-Path $run 'actions.jsonl') -PathType Leaf) -and
    (Test-Path -LiteralPath 'tools/mushroom-bench/postmortem.py' -PathType Leaf)) {
    $reviewArgs = @($pythonArgs) + @('tools/mushroom-bench/postmortem.py', $run, '--write')
    try {
        & $python.Source @reviewArgs *> (Join-Path $run 'postmortem.log')
    } catch {
        Write-Warning "Could not write the expedition postmortem. See $run"
    }
}
$screens = @(Get-ChildItem -LiteralPath (Join-Path $runtime 'screenshots') -Filter '*expedition-survival-*' -File -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTimeUtc -gt $start.LastWriteTimeUtc })
if ($screens.Count) {
    $destination = (New-Item -ItemType Directory (Join-Path $run 'screenshots')).FullName
    foreach ($file in $screens) { Copy-Item -LiteralPath $file.FullName -Destination $destination }
}
if ($assisted) {
    if (!(Test-Path (Join-Path $run 'assisted-save-closed')) -or !(Test-Path (Join-Path $run 'saved-world\level.dat'))) {
        throw "The native client did not confirm a closed assisted save. See $run"
    }
    Add-Content -Encoding UTF8 (Join-Path $run 'playtest.log') "[$([DateTime]::UtcNow.ToString('o'))] Archive | Preserved the closed Survival save in saved-world."
} elseif ($nativeStatus -and ($nativeStatus -ne 'finished' -or $clientExit -ne 0 -or $controllerExit -ne 0)) {
    if (Test-Path -LiteralPath (Join-Path $run 'contact-sheet.png') -PathType Leaf) {
        Add-Content -Encoding UTF8 (Join-Path $run 'playtest.log') "[$([DateTime]::UtcNow.ToString('o'))] Archive | Failure contact sheet: contact-sheet.png"
    }
    $save = Join-Path $runtime 'saves\Codex Expedition Survival'
    $level = Join-Path $save 'level.dat'
    if (Test-Path -LiteralPath $level) {
        $pending = Join-Path $run 'saved-world.pending'
        & robocopy.exe $save $pending /E /XJ /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "The closed Survival save could not be copied (robocopy code $LASTEXITCODE). See $run" }
        if ((Get-FileHash -LiteralPath $level).Hash -ne (Get-FileHash -LiteralPath (Join-Path $pending 'level.dat')).Hash) {
            throw "The closed Survival archive did not verify. See $run"
        }
        [IO.Directory]::Move($pending, (Join-Path $run 'saved-world'))
        Add-Content -Encoding UTF8 (Join-Path $run 'playtest.log') "[$([DateTime]::UtcNow.ToString('o'))] Archive | Preserved the closed Survival save in saved-world."
    }
}
if ($clientExit -ne 0) { exit $clientExit }
if ($controllerExit -ne 0) { exit $controllerExit }
if ($nativeStatus -ne 'finished') {
    throw "The native client exited before finishing the expedition. See $run"
}
Add-Content -Encoding UTF8 (Join-Path $run 'playtest.log') "[$([DateTime]::UtcNow.ToString('o'))] Verification | The native game test passed."
exit 0
