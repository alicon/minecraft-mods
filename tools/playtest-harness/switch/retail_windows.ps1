param([Parameter(Mandatory=$true)][string]$Run)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($Run -cnotmatch '^supervised-retail-lead-rejoin-\d{8}T\d{12}Z$') {
    throw 'Invalid retail run ID.'
}
$Root = Join-Path $env:USERPROFILE 'MushroomQA\retail-bedrock'
$Directory = Join-Path $Root $Run
$Request = Get-Content -Raw -LiteralPath (Join-Path $Directory 'request.json') | ConvertFrom-Json
if ($Request.run -cne $Run -or $Request.title -cnotmatch '^Mushroom QA \d{10}$') {
    throw 'The retail request identity is invalid.'
}

Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;

public static class RetailGame {
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct Point { public int X, Y; }
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr hwnd, ref Point origin);
    [DllImport("user32.dll")] private static extern void keybd_event(byte key, byte scan, uint flags, IntPtr extra);
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, int x, int y, uint data, IntPtr extra);

    public static bool RequestForeground(IntPtr hwnd) {
        if (hwnd == IntPtr.Zero) return false;
        if (hwnd == GetForegroundWindow()) return true;
        SetForegroundWindow(hwnd);
        return hwnd == GetForegroundWindow();
    }

    private static Rectangle Bounds(IntPtr hwnd) {
        Rect rect;
        Point origin = new Point();
        // Capture the client in physical pixels on scaled remote displays.
        IntPtr perMonitorV2 = new IntPtr(-4);
        if (SetThreadDpiAwarenessContext(perMonitorV2) == IntPtr.Zero || hwnd == IntPtr.Zero
                || hwnd != GetForegroundWindow() || !GetClientRect(hwnd, out rect)
                || !ClientToScreen(hwnd, ref origin) || rect.Right <= 0 || rect.Bottom <= 0) {
            throw new InvalidOperationException("The owned retail Minecraft window is not foreground.");
        }
        return new Rectangle(origin.X, origin.Y, rect.Right, rect.Bottom);
    }

    public static void Capture(IntPtr hwnd, string path) {
        Rectangle area = Bounds(hwnd);
        using (Bitmap image = new Bitmap(area.Width, area.Height)) {
            using (Graphics graphics = Graphics.FromImage(image)) {
                graphics.CopyFromScreen(area.Location, System.Drawing.Point.Empty, area.Size);
            }
            image.Save(path, ImageFormat.Jpeg);
        }
    }

    public static void Key(IntPtr hwnd, byte key, int duration) {
        Bounds(hwnd);
        keybd_event(key, 0, 0, IntPtr.Zero);
        try { Thread.Sleep(duration); }
        finally { keybd_event(key, 0, 2, IntPtr.Zero); }
    }

    public static void Use(IntPtr hwnd) {
        Bounds(hwnd);
        mouse_event(8, 0, 0, 0, IntPtr.Zero);
        try { Thread.Sleep(130); }
        finally { mouse_event(16, 0, 0, 0, IntPtr.Zero); }
    }

    public static void Look(IntPtr hwnd, int x, int y) {
        Bounds(hwnd);
        mouse_event(1, x, y, 0, IntPtr.Zero);
    }
}
'@

function Write-Receipt($Name, $Value) {
    $Path = Join-Path $Directory $Name
    $Pending = "$Path.pending"
    [IO.File]::WriteAllText($Pending, ($Value | ConvertTo-Json -Depth 6 -Compress))
    if ([IO.File]::Exists($Path)) { [IO.File]::Replace($Pending, $Path, [NullString]::Value) }
    else { [IO.File]::Move($Pending, $Path) }
}

function Get-OwnedGame($GamePid, $Started) {
    $Game = Get-Process -Id $GamePid -ErrorAction SilentlyContinue
    if (!$Game -or $Game.ProcessName -ne 'Minecraft.Windows' -or $Game.StartTime.Ticks -ne $Started) {
        throw 'The owned retail client exited or changed.'
    }
    return $Game
}

$Lease = $null
$OwnedPid = $null
$OwnedStart = $null
try {
    $Lease = [IO.File]::Open((Join-Path $Root 'host.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
    if ((Get-Process -Id $PID).SessionId -eq 0 -or (Get-Process Minecraft.Windows -ErrorAction SilentlyContinue)) {
        throw 'Retail QA needs an interactive Windows session and no open retail Minecraft client.'
    }
    $Package = Get-AppxPackage -Name Microsoft.MinecraftUWP
    if (!$Package) { throw 'Minecraft for Windows is unavailable.' }
    $Worlds = Join-Path $env:APPDATA 'Minecraft Bedrock\Users\*\games\com.mojang\minecraftWorlds\*\levelname.txt'
    $Reference = @(Get-ChildItem -Path $Worlds -File -ErrorAction SilentlyContinue | Where-Object {
        (Get-Content -Raw -LiteralPath $_.FullName).Trim() -ceq $Request.reference_world
    })
    if ($Reference.Count -ne 1) { throw 'The designated retail profile has no unique reference fixture.' }
    # Retail pack paths can exceed Windows PowerShell's extraction path limit.
    $Save = Join-Path $Reference[0].Directory.Parent.FullName ('qa-' + $Request.title.Substring(12))
    $Zip = Join-Path $Directory 'fixture.zip'
    if ((Get-FileHash -LiteralPath $Zip).Hash.ToLowerInvariant() -ne $Request.archive_sha256) {
        throw 'The copied world did not match the registered archive digest.'
    }
    if (Test-Path -LiteralPath $Save) { throw 'This attempt already has a world copy.' }
    Expand-Archive -LiteralPath $Zip -DestinationPath $Save
    if ((Get-Content -Raw -LiteralPath (Join-Path $Save 'levelname.txt')).Trim() -cne $Request.title) {
        throw 'The imported test world has the wrong identity.'
    }
    Start-Process explorer.exe -ArgumentList ('shell:AppsFolder\' + $Package.PackageFamilyName + '!Game')
    $StartupDeadline = [DateTime]::UtcNow.AddSeconds(60)
    do {
        Start-Sleep -Milliseconds 500
        $Candidates = @(Get-Process Minecraft.Windows -ErrorAction SilentlyContinue)
        if ($Candidates.Count -eq 1 -and $Candidates[0].MainWindowHandle -ne 0) { break }
    } while ([DateTime]::UtcNow -lt $StartupDeadline)
    if ($Candidates.Count -ne 1 -or $Candidates[0].MainWindowHandle -eq 0) {
        throw 'The installed retail client did not open a window.'
    }
    $OwnedPid = $Candidates[0].Id
    $OwnedStart = $Candidates[0].StartTime.Ticks
    # Windows can launch the game behind the current app on the QA console.
    # Request focus for this child before reporting readiness. Capture and input
    # still verify the exact foreground window after every command.
    $FocusDeadline = [DateTime]::UtcNow.AddSeconds(6)
    do {
        $Game = Get-OwnedGame $OwnedPid $OwnedStart
        $Focused = [RetailGame]::RequestForeground($Game.MainWindowHandle)
        if ($Focused) { break }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $FocusDeadline)
    if (!$Focused) {
        [void]$Game.CloseMainWindow()
        throw 'Windows did not bring the owned retail client to the foreground.'
    }
    Write-Receipt 'host.json' @{ status = 'ready'; pid = $OwnedPid; package = $Package.Version.ToString() }

    $Last = 0
    $Frame = 0
    $Keys = @{ enter=13; escape=27; down=40; up=38; one=49; three=51; forward=87; back=83; chat=84 }
    $Deadline = [DateTime]::UtcNow.AddSeconds(120)
    while ([DateTime]::UtcNow -lt $Deadline) {
        Start-Sleep -Milliseconds 100
        $Next = $Last + 1
        $CommandPath = Join-Path $Directory "command-$Next.json"
        if (!(Test-Path -LiteralPath $CommandPath)) { continue }
        $Command = Get-Content -Raw -LiteralPath $CommandPath | ConvertFrom-Json
        if ($Command.id -ne $Next) { throw 'The retail command sequence does not match its receipt path.' }
        $Last = $Command.id
        $Deadline = [DateTime]::UtcNow.AddSeconds(120)
        $Response = @{ id = $Last; status = 'ok' }
        try {
            if ($Command.action -eq 'finish') {
                $Data = Get-Item -LiteralPath (Join-Path $Save 'level.dat')
                $Response.saved_at = $Data.LastWriteTimeUtc.ToString('o')
                Write-Receipt "response-$Last.json" $Response
                return
            }
            $Game = Get-OwnedGame $OwnedPid $OwnedStart
            if ($Command.action -eq 'capture') {
                $Image = Join-Path $Directory "frame-$Last.jpg"
                [RetailGame]::Capture($Game.MainWindowHandle, "$Image.pending")
                [IO.File]::Move("$Image.pending", $Image)
                $Frame = $Last
            } elseif ($Command.frame -ne $Frame -or !$Frame) {
                throw 'An input requires the current observed retail frame.'
            } elseif ($Command.action -eq 'key' -and $Keys.ContainsKey($Command.key)) {
                $Duration = [int]$Command.duration
                if ($Duration -lt 80 -or $Duration -gt 1200) { throw 'Unsupported key duration.' }
                [RetailGame]::Key($Game.MainWindowHandle, $Keys[$Command.key], $Duration)
            } elseif ($Command.action -eq 'use') {
                [RetailGame]::Use($Game.MainWindowHandle)
            } elseif ($Command.action -eq 'look' -and [Math]::Abs([int]$Command.x) -le 160 `
                        -and [Math]::Abs([int]$Command.y) -le 160) {
                [RetailGame]::Look($Game.MainWindowHandle, [int]$Command.x, [int]$Command.y)
            } else { throw 'Unsupported native retail action.' }
        } catch { $Response.status = 'blocked'; $Response.reason = $_.Exception.Message }
        Write-Receipt "response-$Last.json" $Response
    }
    $Game = Get-OwnedGame $OwnedPid $OwnedStart
    $CloseRequested = $Game.CloseMainWindow()
    $Closed = $CloseRequested -and $Game.WaitForExit(10000)
    Write-Receipt 'interruption.json' @{ run = $Run; pid = $OwnedPid; reason = 'Command lease expired';
        native_exit = $Closed; save_and_quit_verified = $false; utc = [DateTime]::UtcNow.ToString('o') }
    throw 'The host lease stopped receiving commands.'
} catch {
    Write-Receipt 'host.json' @{ status = 'blocked'; pid = $OwnedPid; reason = $_.Exception.Message }
} finally {
    if ($Lease) { $Lease.Dispose() }
}
