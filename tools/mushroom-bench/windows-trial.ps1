param([Parameter(Mandatory)][string] $Job)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Move-BenchmarkSourceDirectory([string] $From, [string] $To) {
    foreach ($delayMs in @(100, 250, 500, 1000, 2000)) {
        try {
            [IO.Directory]::Move($From, $To)
            return
        } catch {
            $windowsCode = $_.Exception.GetBaseException().HResult -band 65535
            # A reader can briefly prevent Windows from renaming an extracted tree.
            if ($windowsCode -notin @(5, 32, 33) -or
                ![IO.Directory]::Exists($From) -or (Test-Path -LiteralPath $To)) { throw }
            Start-Sleep -Milliseconds $delayMs
        }
    }
    [IO.Directory]::Move($From, $To)
}

$qa = Join-Path $env:USERPROFILE 'MushroomQA'
$bench = Join-Path $qa 'bench'
$request = Get-Content -Raw -LiteralPath (Join-Path $Job 'request.json') | ConvertFrom-Json
$reportRoot = Join-Path $Job 'reports'
$source = Join-Path $bench ('work\slot-{0}-{1}' -f $request.slot, $request.revision)
$launcherPath = 'scripts\run-mushroom-java-survival.ps1'
$archive = Join-Path $bench ('incoming\' + $request.archive)
$bridge = Join-Path $bench ('incoming\' + $request.bridge)
$client = $null
$debugView = $null
$exitCode = 1
$ready = $false
$timedOut = $false
try {
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $request.snapshot_sha256 -or
        (Get-FileHash -LiteralPath $bridge -Algorithm SHA256).Hash -ne $request.bridge_sha256) {
        throw 'Windows worker archive or bridge failed SHA-256 verification'
    }
    $sourceReceipt = Join-Path $source 'benchmark-snapshot-sha256'
    if ((Test-Path -LiteralPath $sourceReceipt) -and
        (Get-Content -Raw -LiteralPath $sourceReceipt) -ne $request.snapshot_sha256) {
        throw 'The disposable Windows source is from a different snapshot'
    }
    if (!(Test-Path -LiteralPath $sourceReceipt -PathType Leaf) -or
        !(Test-Path -LiteralPath (Join-Path $source $launcherPath) -PathType Leaf) -or
        !(Test-Path -LiteralPath (Join-Path $source 'gradlew.bat') -PathType Leaf)) {
        $workRoot = Split-Path -Parent $source
        $pending = Join-Path $workRoot ('.source-' + [Guid]::NewGuid().ToString('N') + '.pending')
        New-Item -ItemType Directory -Path $pending -Force | Out-Null
        & tar.exe -xf $archive -C $pending
        if ($LASTEXITCODE -ne 0) { throw 'Could not unpack the Windows source snapshot' }
        if (!(Test-Path -LiteralPath (Join-Path $pending $launcherPath) -PathType Leaf) -or
            !(Test-Path -LiteralPath (Join-Path $pending 'gradlew.bat') -PathType Leaf)) {
            throw 'The Windows source snapshot is missing the native launcher or Gradle wrapper'
        }
        [IO.File]::WriteAllText((Join-Path $pending 'benchmark-snapshot-sha256'), $request.snapshot_sha256)
        if (Test-Path -LiteralPath $source) {
            $stamp = [DateTime]::UtcNow.ToString("yyyyMMddTHHmmssfffffff'Z'")
            Move-BenchmarkSourceDirectory $source "$source.before-193-$stamp"
        }
        # Rename within the same parent to publish the whole extracted tree at once.
        Move-BenchmarkSourceDirectory $pending $source
    }
    if (Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $request.port -State Listen -ErrorAction SilentlyContinue) {
        throw 'The reserved Windows benchmark bridge port is already listening'
    }
    New-Item -ItemType Directory -Path $reportRoot -Force | Out-Null
    if ($request.fixture_archive) {
        $fixture = Join-Path $bench ('incoming\' + $request.fixture_archive)
        if ((Get-FileHash -LiteralPath $fixture -Algorithm SHA256).Hash -ne $request.fixture_archive_sha256) {
            throw 'Windows scratch fixture failed SHA-256 verification'
        }
        & tar.exe -xf $fixture -C $reportRoot
        if ($LASTEXITCODE -ne 0) { throw 'Could not unpack the Windows scratch fixture' }
        $manifest = Join-Path $reportRoot 'restore.json'
        $world = Join-Path $reportRoot 'fixture-world'
        $restore = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json
        if ([string]$restore.seed -ne $request.seed -or [string]$restore.dog -ne $request.dog -or
            $restore.campaign.stage -ne $request.stage -or !(Test-Path (Join-Path $world 'level.dat'))) {
            throw 'Windows restore seed, dog, stage or world differs from the requested fixture'
        }
        $restore.source = $world
        [IO.File]::WriteAllText($manifest, ($restore | ConvertTo-Json -Depth 64 -Compress))
        $env:MUSHROOM_EXPEDITION_RESTORE_MANIFEST = $manifest
        $env:MUSHROOM_EXPEDITION_CHECKPOINTS = '1'
        $env:MUSHROOM_EXPEDITION_CHECKPOINT_CHILD = '1'
    }
    $runtime = Get-Content -Raw -LiteralPath (Join-Path $qa 'runtime.json') | ConvertFrom-Json
    $env:JAVA_HOME = $runtime.javaHome
    $env:PATH = "$($runtime.javaHome)\bin;$(Split-Path $runtime.nodeExe);$env:PATH"
    $cache = Join-Path $source 'benchmark-gradle'
    $cacheReady = Join-Path $cache 'seeded'
    if (!(Test-Path -LiteralPath $cacheReady)) {
        $shared = if ($env:GRADLE_USER_HOME) { $env:GRADLE_USER_HOME } else { Join-Path $env:USERPROFILE '.gradle' }
        foreach ($part in @('wrapper\\dists', 'caches\\modules-2')) {
            $partSource = Join-Path $shared $part
            if (!(Test-Path -LiteralPath $partSource)) { continue }
            & robocopy.exe $partSource (Join-Path $cache $part) /E /XJ /R:1 /W:1 /XF '*.lock' '*.lck' /NJH /NJS /NFL /NDL /NP | Out-Null
            if ($LASTEXITCODE -ge 8) { throw "Could not seed the disposable Windows Gradle cache: $part" }
        }
        New-Item -ItemType Directory -Path $cache -Force | Out-Null
        [IO.File]::WriteAllText($cacheReady, 'ready')
    }
    $env:GRADLE_USER_HOME = $cache
    $nativeHome = Join-Path $source 'benchmark-native'
    $env:JAVA_TOOL_OPTIONS = ('-Dorg.lwjgl.system.SharedLibraryExtractPath="{0}"' -f $nativeHome)
    $env:MUSHROOM_EXPEDITION_NODE = $runtime.nodeExe
    $env:MUSHROOM_EXPEDITION_REPORT_ROOT = $reportRoot
    $env:MUSHROOM_EXPEDITION_REVISION = $request.revision
    $env:MUSHROOM_EXPEDITION_STAGE = $request.stage
    $env:MUSHROOM_EXPEDITION_SEED = $request.seed
    $env:MUSHROOM_EXPEDITION_SPAWN_RADIUS = '0'
    $env:MUSHROOM_EXPEDITION_BRIDGE_PORT = [string]$request.port
    $env:MUSHROOM_EXPEDITION_CLIENT_FPS = '120'
    $env:MUSHROOM_EXPEDITION_POLICY = 'rules'
    $env:MUSHROOM_EXPEDITION_TICK_RATE = [string]$request.tick_rate
    $env:MUSHROOM_EXPEDITION_CHAT_DEBUG = '0'
    $env:MUSHROOM_EXPEDITION_HUD_DEBUG = '0'
    $env:MUSHROOM_EXPEDITION_LIVE_VIEW = '1'
    $env:MUSHROOM_EXPEDITION_RECOVERY_INBOX = Join-Path $Job 'recovery-inbox'
    foreach ($entry in $request.environment.PSObject.Properties) {
        [Environment]::SetEnvironmentVariable($entry.Name, [string]$entry.Value, 'Process')
    }
    $launcher = Join-Path $source $launcherPath
    $nativeArgs = @{
        WorkingDirectory=$source; NoNewWindow=$true; PassThru=$true;
        ArgumentList=@('-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',
            ('"{0}"' -f $launcher),'-BridgeJar',('"{0}"' -f $bridge));
        RedirectStandardOutput=(Join-Path $Job 'launcher.log');
        RedirectStandardError=(Join-Path $Job 'launcher-stderr.log')
    }
    $client = Start-Process powershell.exe @nativeArgs
    $null = $client.Handle
    $deadline = [DateTime]::UtcNow.AddSeconds($request.wall_timeout_seconds)
    if (!(Test-Path -LiteralPath (Join-Path $source 'tools\playtest-harness\src\expedition-debug-view.mjs'))) {
        $projector = Join-Path $Job 'expedition-debug-view.mjs'
        $viewSeconds = [int][Math]::Ceiling($request.wall_timeout_seconds)
        try {
            $debugView = Start-Process $runtime.nodeExe -ArgumentList ('"{0}"' -f $projector), `
                '--benchmark-root', ('"{0}"' -f $reportRoot), ([string]$viewSeconds) `
                -NoNewWindow -PassThru -RedirectStandardOutput (Join-Path $Job 'debug-view-launcher.log') `
                -RedirectStandardError (Join-Path $Job 'debug-view-launcher-stderr.log')
        } catch {
            Write-Warning 'Could not start the benchmark debug view.'
        }
    }
    while (!$client.HasExited -and [DateTime]::UtcNow -lt $deadline) {
        if (Test-Path (Join-Path $Job 'stop')) { break }
        if (!$ready) {
            $report = Get-ChildItem -LiteralPath $reportRoot -Directory -Filter 'expedition-survival.*' | Select-Object -First 1
            if ($report) {
                $statusPath = Join-Path $report.FullName 'status'
                $native = Join-Path $report.FullName 'game.log'
                $marker = "Expedition Survival ready: seed=$($request.seed) world="
                $observed = (Get-Content -Raw -LiteralPath $statusPath -ErrorAction SilentlyContinue) -in @('ready','finished')
                if ($observed -and (Select-String -LiteralPath $native -SimpleMatch $marker -Quiet -ErrorAction SilentlyContinue)) {
                    if ($request.dog) {
                        $restored = Get-Content -Raw -LiteralPath (Join-Path $report.FullName 'restored-checkpoint.json') -ErrorAction SilentlyContinue
                        $observed = $restored -and ($restored | ConvertFrom-Json).campaign.dog -eq $request.dog
                    }
                    if ($observed) {
                        $receipt = [ordered]@{host=$env:COMPUTERNAME; seed=$request.seed; dog=$request.dog;
                            stage=$request.stage; revision=$request.revision; fixture=$request.fixture;
                            fixture_sha256=$request.fixture_sha256; report=$report.FullName; status='ready'}
                        [IO.File]::WriteAllText((Join-Path $Job 'ready.pending'), ($receipt | ConvertTo-Json -Compress))
                        [IO.File]::Move((Join-Path $Job 'ready.pending'), (Join-Path $Job 'ready.json'))
                        $ready = $true
                    }
                }
            }
        }
        Start-Sleep -Milliseconds 250
    }
    $timedOut = !$client.HasExited -and [DateTime]::UtcNow -ge $deadline
    if ($client.HasExited) { $exitCode = $client.ExitCode }
} catch {
    [IO.File]::WriteAllText((Join-Path $Job 'benchmark-setup-error'), $_.Exception.Message)
} finally {
    if ($debugView -and !$debugView.HasExited) { Stop-Process -InputObject $debugView -ErrorAction SilentlyContinue }
    if ($client -and !$client.HasExited) {
        & taskkill.exe /PID $client.Id /T /F 2>&1 | Out-Null
        $client.WaitForExit(10000) | Out-Null
    }
    $end = [ordered]@{returncode=$exitCode; timed_out=$timedOut; ready=$ready}
    [IO.File]::WriteAllText((Join-Path $Job 'exit.pending'), ($end | ConvertTo-Json -Compress))
    [IO.File]::Move((Join-Path $Job 'exit.pending'), (Join-Path $Job 'exit.json'))
}
