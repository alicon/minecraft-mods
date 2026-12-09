# Run with the reaper in the same script scope. All process queries and stops are mocked.
$ErrorActionPreference = 'Stop'
if (!(Get-Command Clear-MushroomQAStaleSshSessions -ErrorAction SilentlyContinue)) {
    . (Join-Path $PSScriptRoot 'windows_sshd_reaper.ps1')
}
$script:now = [DateTime]::UtcNow
$servicePid = 401
function New-TestProcess($id, $parent, $name, $age) {
    [pscustomobject]@{ ProcessId = $id; ParentProcessId = $parent; Name = $name; CreationDate = $script:now.AddMinutes(-$age) }
}

$script:processes = @(
    (New-TestProcess 401 8 'sshd.exe' 200)
    (New-TestProcess 402 401 'sshd.exe' 100)
    (New-TestProcess 403 402 'sshd-session.exe' 100)
    (New-TestProcess 404 403 'cmd.exe' 99)
    (New-TestProcess 405 404 'powershell.exe' 99)
    (New-TestProcess 406 401 'sshd.exe' 100)
    (New-TestProcess 407 406 'cmd.exe' 99)
    (New-TestProcess 408 407 'java.exe' 10)
    (New-TestProcess 409 401 'sshd.exe' 100)
    (New-TestProcess 410 409 'javaw.exe' 10)
    (New-TestProcess 411 401 'sshd.exe' 59)
    (New-TestProcess 412 401 'sshd.exe' 60)
    (New-TestProcess 413 999 'sshd.exe' 100)
    (New-TestProcess 414 401 'powershell.exe' 100)
    (New-TestProcess 415 401 'sshd.exe' 100)
    (New-TestProcess $PID 415 'powershell.exe' 1)
    (New-TestProcess 416 401 'sshd-session.exe' 100)
    (New-TestProcess 417 416 'cmd.exe' 99)
    (New-TestProcess 418 401 'sshd.exe' 100)
    (New-TestProcess 419 418 'cmd.exe' 99)
    (New-TestProcess 420 401 'sshd.exe' 100)
)
$script:stops = [Collections.Generic.List[int]]::new()
$script:refreshes = 0
$script:addJavaAfterPlan = $false

function Get-CimInstance($ClassName, $Filter, $Property) {
    switch ($ClassName) {
        'Win32_Service' { return [pscustomobject]@{ State = 'Running'; ProcessId = 401 } }
        'Win32_Process' {
            if (!$Filter) {
                $script:refreshes++
                if ($script:addJavaAfterPlan -and $script:refreshes -eq 2) {
                    $script:processes += New-TestProcess 421 417 'java.exe' 0
                }
                return $script:processes
            }
            if ($Filter -match '^ProcessId=(\d+)$') {
                return $script:processes | Where-Object ProcessId -eq ([int]$Matches[1])
            }
            if ($Filter -match '^ParentProcessId=(\d+)$') {
                $id = [int]$Matches[1]
                if ($script:addJavaAfterPlan -and $id -eq 419 -and 422 -notin $script:processes.ProcessId) {
                    $script:processes += New-TestProcess 422 419 'javaw.exe' 0
                }
                return $script:processes | Where-Object ParentProcessId -eq $id
            }
        }
    }
    throw "Unexpected process query: $ClassName $Filter"
}

function Stop-Process($Id, [switch]$Force) {
    $script:stops.Add([int]$Id)
    $script:processes = @($script:processes | Where-Object ProcessId -ne $Id)
}

$plan = Clear-MushroomQAStaleSshSessions $now -PlanOnly
if (($plan.Candidates -join ',') -ne '402,416,418,420' -or $script:stops.Count -ne 0) {
    throw "Unexpected dry-run SSH roots: $($plan.Candidates -join ',')"
}
$script:refreshes = 0
$script:addJavaAfterPlan = $true
$result = Clear-MushroomQAStaleSshSessions $now
if (($script:stops -join ',') -ne '405,404,403,402,420' -or $result.Sessions -ne 2 -or $result.Processes -ne 5) {
    throw "Unexpected SSH cleanup order: $($script:stops -join ',')"
}
if (@(401,406,408,409,410,411,412,413,414,415,416,417,418,419,421,422 |
        Where-Object { $_ -notin $script:processes.ProcessId }).Count -ne 0) {
    throw 'A protected process was removed'
}
Write-Output 'SSH reaper passed native PowerShell checks for age, ancestry, Java, dry run, and process-tree changes.'
