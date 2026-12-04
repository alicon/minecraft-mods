# Keep the listener and the session running this inspection out of every cleanup.
function Get-MushroomQASshTree($processes, $listener, $session, $now, $inspectionPid) {
    if (!$listener -or !$listener.CreationDate -or $listener.Name -ne 'sshd.exe' -or
        !$session.CreationDate -or $session.CreationDate -lt $listener.CreationDate -or
        $session.ParentProcessId -ne $listener.ProcessId -or
        $session.Name -notin @('sshd.exe', 'sshd-session.exe') -or
        ($now - $session.CreationDate.ToUniversalTime()).TotalMinutes -le 60) { return }

    $tree = [Collections.Generic.List[object]]::new()
    $seen = [Collections.Generic.HashSet[uint32]]::new()
    $tree.Add($session)
    $null = $seen.Add([uint32]$session.ProcessId)
    for ($i = 0; $i -lt $tree.Count; $i++) {
        $parent = $tree[$i]
        if ($parent.ProcessId -eq $inspectionPid -or $parent.Name -in @('java.exe', 'javaw.exe') -or
            !$parent.CreationDate) { return }
        foreach ($child in $processes) {
            if ($child.ParentProcessId -eq $parent.ProcessId -and
                (!$child.CreationDate -or $child.CreationDate -ge $parent.CreationDate)) {
                if (!$seen.Add([uint32]$child.ProcessId)) { return }
                $tree.Add($child)
            }
        }
    }
    return $tree.ToArray()
}

function Stop-MushroomQASshLeaf($process) {
    $id = [uint32]$process.ProcessId
    $current = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction Stop
    if (!$current -or $current.Name -ne $process.Name -or
        $current.ParentProcessId -ne $process.ParentProcessId -or
        $current.CreationDate -ne $process.CreationDate) { return $false }
    # A changed tree, including a newly started Java process, keeps its parent alive.
    if (Get-CimInstance Win32_Process -Filter "ParentProcessId=$id" -ErrorAction Stop) { return $false }
    $stopped = Stop-Process -Id $id -Force -PassThru -ErrorAction Stop
    if (!$stopped) { return $true }
    try {
        return $stopped.WaitForExit(1000)
    } finally {
        $stopped.Dispose()
    }
}

function Clear-MushroomQAStaleSshSessions($now, [switch]$PlanOnly) {
    $result = [pscustomobject]@{ Candidates = @(); Sessions = 0; Processes = 0 }
    try {
        $service = Get-CimInstance Win32_Service -Filter "Name='sshd'" -ErrorAction Stop
        if (!$service -or $service.State -ne 'Running' -or !$service.ProcessId) { return $result }
        $processes = @(Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,CreationDate -ErrorAction Stop)
        $listener = $processes | Where-Object ProcessId -eq $service.ProcessId
        foreach ($session in ($processes | Where-Object ParentProcessId -eq $service.ProcessId)) {
            if (@(Get-MushroomQASshTree $processes $listener $session $now $PID).Count -gt 0) {
                $result.Candidates += [uint32]$session.ProcessId
            }
        }
    } catch { return $result }
    if ($PlanOnly) { return $result }

    foreach ($id in $result.Candidates) {
        try {
            # Recheck the service and every descendant just before touching an eligible tree.
            $currentService = Get-CimInstance Win32_Service -Filter "Name='sshd'" -ErrorAction Stop
            if ($currentService.State -ne 'Running' -or $currentService.ProcessId -ne $service.ProcessId) { break }
            $fresh = @(Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,CreationDate -ErrorAction Stop)
            $freshListener = $fresh | Where-Object ProcessId -eq $service.ProcessId
            if (!$freshListener -or $freshListener.CreationDate -ne $listener.CreationDate) { break }
            $session = $processes | Where-Object ProcessId -eq $id
            $freshSession = $fresh | Where-Object ProcessId -eq $id
            if (!$freshSession -or $freshSession.CreationDate -ne $session.CreationDate) { continue }
            $tree = @(Get-MushroomQASshTree $fresh $freshListener $freshSession $now $PID)
            $stopped = 0
            for ($i = $tree.Count - 1; $i -ge 0; $i--) {
                if (Stop-MushroomQASshLeaf $tree[$i]) {
                    $result.Processes++
                    $stopped++
                }
            }
            if ($stopped -gt 0) {
                # A session may exit by itself once its last child stops.
                $remaining = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction Stop
                if (!$remaining -or $remaining.CreationDate -ne $session.CreationDate) { $result.Sessions++ }
            }
        } catch {
            # Permission failures and vanished processes are retried on the next pool inspection.
        }
    }
    return $result
}
