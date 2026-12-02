function Get-EarnedCampChoices($root) {
    $choices = @(Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue |
        Where-Object Name -match '^expedition-survival\.win-\d{8}-\d{6}-[a-f0-9]{8}$' |
        Sort-Object @{Expression={
            $stamp = Get-Item -LiteralPath (Join-Path $_.FullName 'last-allocated') -ErrorAction SilentlyContinue
            if ($stamp) { $stamp.LastWriteTimeUtc.Ticks } else { 0L }
        }}, @{Expression='Name';Descending=$true} |
        Select-Object -First 12 |
        ForEach-Object {
            $manifest = Join-Path $_.FullName 'restore.json'
            if ((Test-Path -LiteralPath (Join-Path $_.FullName 'world\level.dat')) -and (Test-Path -LiteralPath $manifest)) {
                $info = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json
                if ($info.seed -match '^-?\d+$') { "$($_.Name):$($info.seed)" }
            }
        })
    if ($choices.Count) { $choices -join ',' } else { '-' }
}

function Copy-EarnedCampWorld($source, $destination) {
    & robocopy.exe $source $destination /E /XJ /XF session.lock /R:1 /W:1 /NJH /NJS /NFL /NDL /NP | Out-Null
    if ($LASTEXITCODE -ge 8 -or
        (Get-FileHash -LiteralPath (Join-Path $source 'level.dat')).Hash -ne
        (Get-FileHash -LiteralPath (Join-Path $destination 'level.dat')).Hash) {
        throw "The copied Survival world did not verify ($LASTEXITCODE)."
    }
}

function Save-EarnedSideQuestCamp($root, $work, $report, $seed) {
    $save = Join-Path $work 'mods\mushroom-the-yorkie\build\run\clientGameTest\saves\Codex Expedition Survival'
    $checkpoint = Get-Content -Raw -LiteralPath (Join-Path $report.FullName 'controller-checkpoint.json') | ConvertFrom-Json
    $ready = Select-String -LiteralPath (Join-Path $report.FullName 'game.log') `
        -Pattern '^Expedition Survival ready: seed=(-?\d+) world=Codex Expedition Survival owner=([a-f0-9-]{36})$' |
        Select-Object -Last 1
    if (!$ready -or $ready.Matches[0].Groups[1].Value -cne [string]$seed -or
        $checkpoint.stage -ne 'stone' -or $checkpoint.phase -ne 'iron' -or
        $checkpoint.dog -notmatch '^[a-f0-9-]{36}$' -or !$checkpoint.camp.bed -or !$checkpoint.camp.table) {
        throw 'The report lacks a verified stone-stage camp.'
    }
    if ((Get-Content -Raw -LiteralPath (Join-Path $report.FullName 'status')) -ne 'finished' -or
        !(Test-Path -LiteralPath (Join-Path $report.FullName 'client-startup-lock'))) {
        throw 'Expected a completed native Survival run.'
    }
    $target = Join-Path $root $report.Name
    if (Test-Path -LiteralPath $target) { return }
    $pending = "$target.pending-$PID"
    $null = New-Item -Path $pending -ItemType Directory -Force
    try {
        Copy-EarnedCampWorld $save (Join-Path $pending 'world')
        $manifest = @{
            source = (Join-Path $target 'world'); source_run = $report.Name; seed = [string]$seed
            owner = $ready.Matches[0].Groups[2].Value; dog = $checkpoint.dog; camp = $checkpoint.camp
        }
        if ($checkpoint.fedDog -eq $true -and $null -ne $checkpoint.lastDogMealAt -and $checkpoint.lastDogMealAt -ge 0) {
            $manifest.lastDogMealAt = [long]$checkpoint.lastDogMealAt
        }
        [IO.File]::WriteAllText((Join-Path $pending 'restore.json'), ($manifest | ConvertTo-Json -Depth 8 -Compress))
        [IO.Directory]::Move($pending, $target)
    } finally {
        if (Test-Path -LiteralPath $pending) { Remove-Item -LiteralPath $pending -Recurse -Force }
    }
}

function Copy-EarnedCampForTrip($root, $work, $quest) {
    if ($quest.source_run -notmatch '^expedition-survival\.win-\d{8}-\d{6}-[a-f0-9]{8}$') {
        throw 'Expected a native side quest report ID for the source camp.'
    }
    $source = Join-Path $root $quest.source_run
    $manifest = Get-Content -Raw -LiteralPath (Join-Path $source 'restore.json') | ConvertFrom-Json
    if ([string]$manifest.seed -cne [string]$quest.seed -or $manifest.source_run -cne $quest.source_run) {
        throw 'The archived camp does not match the assigned scenario.'
    }
    $target = Join-Path $work "build\playtest-reports\earned-camps\$($quest.source_run)"
    $world = Join-Path $target 'world'
    Copy-EarnedCampWorld (Join-Path $source 'world') $world
    $manifest.source = $world
    $path = Join-Path $target 'restore.json'
    [IO.File]::WriteAllText($path, ($manifest | ConvertTo-Json -Depth 8 -Compress))
    [IO.File]::WriteAllText((Join-Path $source 'last-allocated'), [DateTime]::UtcNow.ToString('o'))
    return $path
}
