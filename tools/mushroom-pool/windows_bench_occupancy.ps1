function Get-MushroomBenchOccupancy($TcpListeners, [int] $ReservedSlots) {
    $nativeClients = [System.Collections.Generic.HashSet[int]]::new()
    foreach ($process in (Get-CimInstance Win32_Process -Filter "Name='java.exe' OR Name='javaw.exe'")) {
        if ([string]$process.CommandLine -match 'net\.fabricmc\.devlaunchinjector\.Main|net\.minecraft\.client\.main\.Main') {
            $null = $nativeClients.Add([int]$process.ProcessId)
        }
    }

    $nativeSlots = [System.Collections.Generic.HashSet[int]]::new()
    $listeningSlots = [System.Collections.Generic.HashSet[int]]::new()
    foreach ($connection in $TcpListeners) {
        $slot = [int]$connection.LocalPort - 28130
        if ($slot -lt 0 -or $slot -ge $ReservedSlots) { continue }
        $null = $listeningSlots.Add($slot)
        if ($nativeClients.Contains([int]$connection.OwningProcess)) {
            $null = $nativeSlots.Add($slot)
        }
    }

    $startingSlots = @()
    foreach ($task in (Get-ScheduledTask -TaskName 'MushroomQA-Bench-*' -ErrorAction SilentlyContinue)) {
        if ($task.State -notin @('Running', 'Queued') -or $task.TaskName -notmatch '^MushroomQA-Bench-(?<slot>[0-9]+)$') { continue }
        $slot = [int]$Matches.slot
        if ($slot -lt $ReservedSlots -and !$nativeSlots.Contains($slot)) { $startingSlots += $slot }
    }

    [pscustomobject]@{
        bench_active_slots = @($nativeSlots | Sort-Object)
        bench_starting_slots = @($startingSlots | Sort-Object)
        bench_listening_slots = @($listeningSlots | Sort-Object)
    }
}
