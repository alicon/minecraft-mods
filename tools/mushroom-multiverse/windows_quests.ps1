function Read-CampaignProgress($path) {
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        try {
            $manifest = Get-Content -LiteralPath $path -Raw -Encoding utf8 | ConvertFrom-Json
            $campaign = $manifest.campaign
            if ($campaign) {
                $itemIds = @($manifest.inventory.slots | ForEach-Object { $_.id })
                [pscustomobject]@{
                    stage = $campaign.stage
                    phase = $campaign.phase
                    firstIronHome = [bool]$campaign.firstIronHome
                    earnedIronPickaxe = ([bool]$campaign.earnedIronPickaxe -or ($itemIds -contains 'minecraft:iron_pickaxe'))
                    hasWaterBucket = ([bool]$campaign.hasWaterBucket -or ($itemIds -contains 'minecraft:water_bucket'))
                }
            }
        } catch {
            # A native save may still be publishing its checkpoint.
        }
    }
}

$qa = Join-Path $env:USERPROFILE 'MushroomQA'
foreach ($row in $worker.runs) {
    $work = Join-Path $qa ("expedition-{0}-client-{1}" -f $row.revision,$row.port)
    $report = Join-Path (Join-Path $work 'build\playtest-reports') $row.run
    $launch = @{}
    $launchPath = Join-Path $report 'campaign-launch'
    if (Test-Path -LiteralPath $launchPath -PathType Leaf) {
        foreach ($line in Get-Content -LiteralPath $launchPath) {
            $field, $value = $line -split '=', 2
            if ($field) { $launch[$field] = $value }
        }
    }
    $restored = $null
    $points = @()
    $rotation = $null
    $pace = $null
    if ($row.worker_running -and $launch.stage -and $launch.stage -ne 'expedition') {
        $statusPath = Join-Path $qa ("pool-jobs\MushroomQA-Pool-{0}\side-quest-status.json" -f $row.port)
        if (Test-Path -LiteralPath $statusPath -PathType Leaf) {
            try {
                $slot = [IO.File]::ReadAllText($statusPath) | ConvertFrom-Json
                $last = $slot.last_result
                $spec = Join-Path $report 'side-quest-scenario.json'
                if ($slot.revision -eq $row.revision -and (Test-Path -LiteralPath $spec -PathType Leaf)) {
                    $recipe = [IO.File]::ReadAllText($spec) | ConvertFrom-Json
                    if ($recipe.target_seconds) {
                        $timingPath = Join-Path $report 'side-quest-timing.json'
                        $timing = if (Test-Path -LiteralPath $timingPath -PathType Leaf) {
                            [IO.File]::ReadAllText($timingPath) | ConvertFrom-Json
                        }
                        $pace = @{
                            target_seconds = $recipe.target_seconds
                            avg_solve_seconds = $recipe.avg_solve_seconds
                            solve_samples = $recipe.solve_samples
                            active_seconds = $timing.active_seconds
                        }
                    }
                }
                if ($slot.revision -eq $row.revision -and $last -and $slot.state -in @('running','between-attempts')) {
                    $rotation = @{
                        passed = [int]$slot.passed
                        outcome = [string]$last.outcome
                        stage = [string]$last.stage
                        at = [DateTimeOffset]::Parse([string]$last.at).ToUnixTimeSeconds()
                    }
                }
            } catch {
                # The worker can be publishing its next result during this sample.
            }
        }
    }
    if ($launch.stage -eq 'expedition' -and !$launch.drill) {
        $restored = Read-CampaignProgress (Join-Path $report 'restored-checkpoint.json')
        $points = @(foreach ($saved in Get-ChildItem -LiteralPath $report -Directory -Filter 'campaign-checkpoint-*' -ErrorAction SilentlyContinue) {
            if (Test-Path -LiteralPath (Join-Path $saved.FullName 'world\level.dat') -PathType Leaf) {
                Read-CampaignProgress (Join-Path $saved.FullName 'restore.json')
            }
        })
    }
    $row | Add-Member -NotePropertyName quest_source -NotePropertyValue @{
        launch = $launch
        restored = $restored
        saved = $points
        rotation = $rotation
        pace = $pace
    }
}
$worker | ConvertTo-Json -Depth 8 -Compress
