"""Drive the Windows retail host over the existing authenticated QA SSH route."""

import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from hashlib import sha256
from ipaddress import IPv4Address
import json
import os
from pathlib import Path
import re
import select
import subprocess
import sys
import time
import unicodedata

from PIL import Image

from realm_smoke import Blocked, contains, has_quit, near, plain
from retail_fixture import copy_fixture

WINDOWS_QA_LEASE_WAIT = 'Waiting for the previous Windows retail QA worker to release its lease.'
WINDOWS_BOOT_ON_DEMAND = 'Windows is offline (booted on demand).'
WINDOWS_CLIENT_STATE = r"""
$ClientState = 'idle'
if (Get-Process Minecraft.Windows -ErrorAction SilentlyContinue) { $ClientState = 'occupied' }
$Lock = Join-Path $env:USERPROFILE 'MushroomQA\retail-bedrock\host.lock'
if (Test-Path -LiteralPath $Lock) {
    try {
        $Lease = [IO.File]::Open($Lock, 'Open', 'Read', 'None')
        $Lease.Dispose()
    } catch [IO.IOException] {
        $ClientState = 'qa-worker-active'
    }
}
"""


def encode(value):
    return base64.b64encode(value).decode('ascii')


def control_text(value):
    return plain(''.join(ch for ch in unicodedata.normalize('NFKD', value)
                         if not unicodedata.combining(ch)))


def matches_retail_world(text, title):
    # The run number remains exact when OCR confuses the small QA lettering.
    parts = control_text(text).split()
    return (len(parts) == 3 and near(parts[0], 'mushroom') and parts[1] in {'qa', 'oa', 'or', 'da', 'on'}
            and parts[2] == title.rsplit(' ', 1)[1])


class HostScreenTimeout(Blocked):
    def __init__(self, label, screen):
        super().__init__(f'The Windows client did not verify {label}.')
        self.screen = screen


class HostTransportUnavailable(Blocked):
    pass


class HostPreAuthenticationFailure(HostTransportUnavailable):
    """The remote command could not have reached Windows."""


def storage_warning(screen):
    return any(contains(screen, message) for message in (
        'Out of storage space', 'Local storage is full', 'out of the space that Minecraft can use',
    ))


def check_storage(screen):
    if storage_warning(screen):
        raise Blocked('Minecraft for Windows reported full storage in the disposable retail run.')


def windows_boot_on_demand(home):
    try:
        config = json.loads((home / 'dads-beast/pool-config.json').read_text(encoding='utf-8'))
        return config.get('dads_beast_os') == 'linux'
    except (OSError, ValueError, AttributeError):
        return False


def windows_desktop_blocker(home):
    """Check the interactive session for the registered Windows QA user without launching a client."""
    if windows_boot_on_demand(home):
        return WINDOWS_BOOT_ON_DEMAND
    helper = home / 'dads-beast' / 'windows-qa-ssh.py'
    script = WINDOWS_CLIENT_STATE + r"""
if ($ClientState -ne 'idle') { $ClientState; return }
$Sessions = @(quser.exe $env:USERNAME 2>$null)
if ($Sessions -match '^\s*>?\S+\s+(?:console|rdp-tcp#\d+)\s+\d+\s+Active(?:\s|$)') {
    'active'
} else {
    'inactive'
}
"""
    for delay in (2, 5, None):
        try:
            probe = subprocess.run([sys.executable, str(helper)], input=script, check=True,
                                   capture_output=True, text=True, timeout=12)
            break
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            if delay is None:
                return 'The Windows QA desktop could not be verified over SSH.'
            time.sleep(delay)
        except OSError:
            return 'The Windows QA desktop could not be verified over SSH.'
    state = probe.stdout.strip()
    if state == 'active':
        return None
    if state == 'qa-worker-active':
        return WINDOWS_QA_LEASE_WAIT
    if state == 'occupied':
        return 'Minecraft is already open outside the Windows retail QA worker.'
    return 'Dad’s Beast needs an active Windows desktop for the retail Bedrock test.'


class RetailHost:
    def __init__(self, home, directory, config, check_pause):
        self.home = home
        self.directory = directory
        self.config = config
        self.run = directory.name
        self.check_pause = check_pause
        self.sequence = 0
        self.frame = 0
        self.opened = False
        self.owned = False
        self.status = {}
        self.screens = directory / 'windows'
        self.screens.mkdir(exist_ok=True)
        self.ssh_socket = None
        self.control_stream = None
        self.unconfirmed_stream_command = False

    def ssh_helper(self):
        if windows_boot_on_demand(self.home):
            raise HostTransportUnavailable(WINDOWS_BOOT_ON_DEMAND)
        helper = self.home / 'dads-beast' / 'windows-qa-ssh.py'
        command = [sys.executable, str(helper)]
        if self.ssh_socket:
            command.extend(('--retail-socket', self.ssh_socket))
        return command

    @contextmanager
    def transport(self):
        with (self.directory / 'windows-transport.log').open('ab') as log:
            process = subprocess.Popen([*self.ssh_helper(), '--retail-session'],
                                       stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log)
            try:
                if not select.select([process.stdout], [], [], 50)[0]:
                    raise HostTransportUnavailable('Timed out authenticating to the Windows QA device.')
                socket_path = process.stdout.readline().decode().strip()
                if not socket_path or not Path(socket_path).is_socket():
                    raise HostTransportUnavailable('The Windows QA connection did not become ready.')
                self.ssh_socket = socket_path
                yield
            finally:
                self.ssh_socket = None
                process.stdin.close()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    process.terminate()
                    process.wait()
                process.stdout.close()

    def remote(self, script, timeout=30, *, via_sftp=False):
        header = rf"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Run = '{self.run}'
$Directory = Join-Path $env:USERPROFILE "MushroomQA\retail-bedrock\$Run"
$Task = "MushroomQA-$Run"
"""
        try:
            command = self.ssh_helper()
            if via_sftp:
                command.append('--retail-staging')
            result = subprocess.run(command, input=header + script,
                                    check=True, capture_output=True, timeout=timeout, text=True)
        except (OSError, subprocess.SubprocessError) as error:
            if isinstance(error, subprocess.CalledProcessError):
                message = error.stderr or error.output or ''
                with (self.directory / 'windows-transport.log').open('a') as log:
                    log.write(message[-4000:] + '\n')
                if error.returncode == 255 and any(
                    line.startswith('kex_exchange_identification:') or
                    line == 'Connection timed out during banner exchange'
                    for line in message.splitlines()
                ):
                    raise HostPreAuthenticationFailure('The Windows QA SSH session failed before authentication.') from error
            if isinstance(error, subprocess.TimeoutExpired):
                with (self.directory / 'windows-transport.log').open('a') as log:
                    log.write(f'Windows QA SSH request timed out after {timeout} seconds.\n')
                raise HostTransportUnavailable(f'The Windows QA SSH request timed out after {timeout} seconds.') from error
            raise Blocked(f'The Windows QA device did not complete the native request ({type(error).__name__}).') from error
        return result.stdout.strip()

    def wait_for_idle(self):
        deadline = time.monotonic() + 135
        idle_probe = WINDOWS_CLIENT_STATE + '\n$ClientState\n'
        transport_error = None
        while time.monotonic() < deadline:
            self.check_pause()
            try:
                state = self.remote(idle_probe, timeout=min(25, max(1, deadline - time.monotonic())))
            except HostTransportUnavailable as error:
                # Only the read-only idle probe is safe to repeat after an ambiguous response.
                transport_error = error
                time.sleep(min(12, max(0, deadline - time.monotonic())))
                continue
            transport_error = None
            if state == 'idle':
                return
            if state != 'qa-worker-active':
                raise Blocked('An open Windows retail game is outside the QA worker lease.')
            time.sleep(4)
        if transport_error:
            raise transport_error
        raise Blocked('The previous Windows retail QA worker still owns its client.')

    def start(self):
        self.wait_for_idle()
        self.title, fixture = copy_fixture(Path(self.config['archive']).read_bytes(),
                                           self.config['archive_sha256'], self.run)
        self.digest = sha256(fixture).hexdigest()
        request = json.dumps({'run': self.run, 'title': self.title, 'archive_sha256': self.digest,
                              'reference_world': self.config['reference_world']}).encode()
        worker = Path(__file__).with_name('retail_windows.ps1').read_bytes()
        staging = self.remote(rf"""
if (Test-Path -LiteralPath $Directory) {{ throw 'This attempt already exists.' }}
if (Get-Process Minecraft.Windows -ErrorAction SilentlyContinue) {{ 'host-occupied'; return }}
$Volume = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($Directory))
if ($Volume.AvailableFreeSpace -eq 0) {{
    'volume-full'
    return
}}
New-Item -ItemType Directory -Path $Directory | Out-Null
[IO.File]::WriteAllBytes((Join-Path $Directory 'fixture.zip'), [Convert]::FromBase64String('{encode(fixture)}'))
[IO.File]::WriteAllBytes((Join-Path $Directory 'request.json'), [Convert]::FromBase64String('{encode(request)}'))
$Worker = Join-Path $Directory 'worker.ps1'
[IO.File]::WriteAllBytes($Worker, [Convert]::FromBase64String('{encode(worker)}'))
$Account = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$Principal = New-ScheduledTaskPrincipal -UserId $Account -LogonType Interactive -RunLevel Limited
$Loader = @'
param($Worker, $Run)
try {{
    & ([ScriptBlock]::Create([IO.File]::ReadAllText($Worker))) -Run $Run
}} catch {{
    $Status = @{{status='blocked'; reason=$_.Exception.Message}} | ConvertTo-Json -Compress
    [IO.File]::WriteAllText((Join-Path (Split-Path $Worker) 'host.json'), $Status)
}}
'@
$Bootstrap = '& {{' + $Loader + '}} ' + "'" + $Worker.Replace("'", "''") + "' '" + $Run + "'"
$Code = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Bootstrap))
$Action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ' + $Code)
$Settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 20)
Register-ScheduledTask -TaskName $Task -Action $Action -Principal $Principal -Settings $Settings | Out-Null
Start-ScheduledTask -TaskName $Task
""", timeout=195, via_sftp=True)
        if staging == 'host-occupied':
            raise Blocked('Another retail game opened before the Windows fixture could be staged.')
        if staging == 'volume-full':
            raise Blocked('The Windows QA volume has no free space for the disposable world.')
        self.owned = True
        status = self.remote(r"""
$State = Join-Path $Directory 'host.json'
$Until = [DateTime]::UtcNow.AddSeconds(68)
while (!(Test-Path -LiteralPath $State) -and [DateTime]::UtcNow -lt $Until) { Start-Sleep -Milliseconds 300 }
if (Test-Path -LiteralPath $State) { Get-Content -Raw -LiteralPath $State }
""", timeout=80)
        if not status:
            raise Blocked('The Windows interactive worker did not report readiness.')
        self.status = json.loads(status)
        if self.status['status'] != 'ready':
            raise Blocked(self.status.get('reason', 'The retail host did not start.'))

    def command(self, action, *, cleanup=False, **details):
        if not cleanup:
            self.check_pause()
        self.sequence += 1
        payload = json.dumps(dict(details, id=self.sequence, action=action, frame=self.frame)).encode()
        if self.control_stream:
            self.unconfirmed_stream_command = True
            receipt = self.stream_command(payload)
            if receipt.get('id') == self.sequence and receipt.get('status') == 'ok':
                self.unconfirmed_stream_command = False
        else:
            message = encode(payload)
            for delay in (2, 5, None):
                try:
                    receipt = self.one_shot_command(action, message)
                    break
                except HostPreAuthenticationFailure:
                    # The worker cannot see this sequence until a request authenticates.
                    self.sequence -= 1
                    if delay is None:
                        raise
                    time.sleep(delay)
                    if not cleanup:
                        self.check_pause()
                    self.sequence += 1
        if receipt.get('id') != self.sequence or receipt.get('status') != 'ok':
            raise Blocked(receipt.get('reason', f'The Windows worker did not acknowledge {action}.'))
        return receipt

    @contextmanager
    def low_latency_control(self):
        with (self.directory / 'windows-control-stream.log').open('ab') as log:
            self.control_stream = subprocess.Popen(
                [*self.ssh_helper(), '--retail-control', self.run],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, bufsize=0,
            )
            try:
                yield
            finally:
                stream, self.control_stream = self.control_stream, None
                stream.stdin.close()
                try:
                    stream.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    stream.kill()
                    stream.wait()
                stream.stdout.close()

    def stream_command(self, payload):
        stream = self.control_stream
        try:
            stream.stdin.write(payload + b'\n')
        except OSError as error:
            raise Blocked('The Windows native control stream closed.') from error
        response = bytearray()
        deadline = time.monotonic() + 12
        while len(response) < 4 * 1024 * 1024:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not select.select([stream.stdout], [], [], remaining)[0]:
                break
            chunk = os.read(stream.stdout.fileno(), 65536)
            if not chunk:
                break
            response.extend(chunk)
            if b'\n' in chunk:
                try:
                    return json.loads(response)
                except ValueError as error:
                    raise Blocked('The Windows native control stream returned an invalid receipt.') from error
        raise Blocked('The Windows native control stream did not return a bounded receipt.')

    def reconcile_stream_command(self):
        state = self.remote(rf"""
$Command = Join-Path $Directory 'command-{self.sequence}.json'
$Response = Join-Path $Directory 'response-{self.sequence}.json'
if (!(Test-Path -LiteralPath $Command)) {{ 'undelivered'; return }}
$Until = [DateTime]::UtcNow.AddSeconds(8)
while (!(Test-Path -LiteralPath $Response) -and [DateTime]::UtcNow -lt $Until) {{
    Start-Sleep -Milliseconds 100
}}
if (Test-Path -LiteralPath $Response) {{ 'acknowledged' }} else {{ 'pending' }}
""", timeout=12)
        if state == 'undelivered':
            # Cleanup will capture the current screen at the missing sequence.
            # It never repeats the original input.
            self.sequence -= 1
        elif state != 'acknowledged':
            raise Blocked('Windows has an unacknowledged native command. The worker will relinquish its lease.')
        self.unconfirmed_stream_command = False

    def one_shot_command(self, action, message):
        response = self.remote(rf"""
$File = Join-Path $Directory 'command-{self.sequence}.json'
$Pending = "$File.pending"
[IO.File]::WriteAllBytes($Pending, [Convert]::FromBase64String('{message}'))
[IO.File]::Move($Pending, $File)
$Response = Join-Path $Directory 'response-{self.sequence}.json'
$Until = [DateTime]::UtcNow.AddSeconds(8)
while ([DateTime]::UtcNow -lt $Until) {{
    if (Test-Path -LiteralPath $Response) {{
        $Receipt = Get-Content -Raw -LiteralPath $Response | ConvertFrom-Json
        if ($Receipt.id -eq {self.sequence}) {{
            if ('{action}' -eq 'capture' -and $Receipt.status -eq 'ok') {{
                $Frame = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $Directory 'frame-{self.sequence}.jpg')))
                $Receipt | Add-Member -NotePropertyName frame -NotePropertyValue $Frame
            }}
            $Receipt | ConvertTo-Json -Compress
            break
        }}
    }}
    Start-Sleep -Milliseconds 200
}}
""")
        return json.loads(response) if response else {}

    def capture(self, *, cleanup=False):
        receipt = self.command('capture', cleanup=cleanup)
        name = self.screens / f'{receipt["id"]:04}.jpg'
        name.write_bytes(base64.b64decode(receipt['frame'], validate=True))
        result = subprocess.run([self.config['layout_ocr'], '--observe', '--layout'], check=True,
                                input=f'{name}\n', capture_output=True, text=True, timeout=12)
        self.frame = receipt['id']
        value = json.loads(result.stdout)
        screen = '\n'.join(value['lines'])
        if not cleanup:
            check_storage(screen)
        return screen, value.get('targets', [])

    def wait(self, predicate, label, *, seconds=30, cleanup=False):
        deadline = time.monotonic() + seconds
        screen = ''
        while time.monotonic() < deadline:
            screen, targets = self.capture(cleanup=cleanup)
            if predicate(screen):
                return screen, targets
            time.sleep(.5)
        raise HostScreenTimeout(label, screen)

    def witness(self, predicate, label, *, seconds):
        screen, _ = self.capture()
        if predicate(screen):
            return
        # Bedrock hides chat during ordinary play after the on-screen toast fades.
        self.key('chat')
        try:
            self.wait(predicate, label, seconds=seconds)
        finally:
            self.key('escape', cleanup=True)

    def focused(self, targets, labels):
        positions = [item for item in targets if control_text(item['text']) in labels]
        if len(positions) != 1:
            return False
        position = positions[0]
        with Image.open(self.screens / f'{self.frame:04}.jpg') as image:
            frame = image.convert('RGB')
            colors = [frame.getpixel((round((position['x'] + dx) * frame.width),
                                      round((position['y'] + dy) * frame.height)))
                      for dx in (-.075, -.05, .05, .075) for dy in (-.01, 0, .01)
                      if 0 < position['x'] + dx < .99 and 0 < position['y'] + dy < .99]
        return sum(green > 85 and green > red + 45 and green > blue + 28
                   for red, green, blue in colors) >= 9

    def focused_world(self, targets):
        matches = [item for item in targets if matches_retail_world(item['text'], self.title)]
        if len(matches) != 1:
            return False
        position = matches[0]
        with Image.open(self.screens / f'{self.frame:04}.jpg') as image:
            frame = image.convert('RGB')
            samples = [round((position['x'] + offset) * frame.width) for offset in (-.08, -.04, 0, .04, .08)]
            if min(samples) < 0 or max(samples) >= frame.width:
                return False

            def white_border(start, end):
                first = max(0, round((position['y'] + start) * frame.height))
                last = min(frame.height, round((position['y'] + end) * frame.height))
                return any(all(min(frame.getpixel((x, y))) >= 230 for x in samples) for y in range(first, last))

            return white_border(-.052, -.02) and white_border(.04, .09)

    def key(self, key, duration=140, *, cleanup=False):
        self.command('key', key=key, duration=duration, cleanup=cleanup)

    def signed_in(self, screen):
        names = (self.config['host_account'], *self.config.get('host_account_ocr', ()))
        return any(contains(screen, name) for name in names)

    def title_menu(self, screen):
        return all(contains(screen, label) for label in ('Play', 'Settings')) and (
            contains(screen, 'Marketplace') or (contains(screen, 'Realms') and self.signed_in(screen))
        )

    def open_world(self):
        clear_since = None

        def ready_title(screen):
            nonlocal clear_since
            # The title can already show Play while a startup overlay takes input.
            startup_overlay = any(contains(screen, label) for label in (
                'GeForce Experience', 'in-game overlay', 'Press Alt+Z',
            ))
            if not self.title_menu(screen) or not self.signed_in(screen) or startup_overlay:
                clear_since = None
                return False
            now = time.monotonic()
            if clear_since is None:
                clear_since = now
            return now - clear_since >= 1.5

        _, targets = self.wait(ready_title, 'the registered Xbox profile at the title')
        for _ in range(8):
            if self.focused(targets, {'play', 'flay'}):
                self.key('enter')
                break
            self.key('down')
            _, targets = self.wait(lambda screen: self.title_menu(screen) and self.signed_in(screen),
                                   'the title menu after moving focus', seconds=12)
        else:
            raise Blocked('The native Windows menu did not focus Play.')
        _, targets = self.wait(self.worlds_listing, 'the disposable world in Worlds')
        for _ in range(4):
            if self.focused_world(targets):
                self.key('enter')
                self.opened = True
                return
            self.key('down')
            _, targets = self.wait(self.worlds_listing, 'the disposable world after moving focus', seconds=12)
        raise Blocked('The native Windows menu did not focus the exact disposable world.')

    def worlds_listing(self, screen):
        lines = screen.splitlines()
        if not any(matches_retail_world(line, self.title) for line in lines):
            return False
        if contains(screen, 'Create new world'):
            return True
        # Scrolling the world grid hides Create new world while leaving its tabs visible.
        heading = any(re.fullmatch(r'[wn]orlds \d+', control_text(line)) for line in lines)
        return heading and all(contains(screen, tab) for tab in ('Realms', 'Servers'))

    def advertise(self):
        address = IPv4Address(self.config['host_lan_address'])
        if not address.is_private or address.is_loopback:
            raise Blocked('The Windows host must be registered on the trusted QA LAN.')

        def probe(port):
            target = f'{address}:{port}'
            result = subprocess.run([self.config['lanprobe'], '-target', target, '-wait', '5'],
                                    text=True, capture_output=True, timeout=8)
            with (self.directory / f'windows-discovery-{port}.log').open('a') as log:
                log.write(f'{time.time():.3f} exit={result.returncode}\n{result.stdout}{result.stderr}\n')
            matches = []
            if result.returncode == 0:
                for record in re.split(r'(?m)^network ID \d+:\s*$', result.stdout)[1:]:
                    fields = dict(re.findall(r'(?m)^\s+(server name|level|protocol):[ \t]+([^\r\n]+)', record))
                    version = re.fullmatch(r'(\d+) \(([^()]+)\)', fields.get('protocol', ''))
                    if (version and fields.get('level') == self.title
                            and fields.get('server name') == self.config['host_account']):
                        matches.append({'target': target, 'host_account': fields['server name'], 'world': self.title,
                                        'protocol': int(version[1]), 'version': version[2]})
            return matches

        deadline = time.monotonic() + 70
        while time.monotonic() < deadline:
            self.check_pause()
            ports = self.remote(rf"""
$IP = '{address}'
if (!(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $IP -ErrorAction SilentlyContinue)) {{
    throw 'The registered Windows LAN address is absent.'
}}
$Ports = @(Get-NetUDPEndpoint -OwningProcess {int(self.status['pid'])} -ErrorAction SilentlyContinue |
    Where-Object {{ $_.LocalAddress -in @('0.0.0.0','::',$IP) }} | Select-Object -ExpandProperty LocalPort -Unique)
ConvertTo-Json -InputObject $Ports -Compress
""")
            with ThreadPoolExecutor(max_workers=4) as workers:
                found = [item for result in workers.map(probe, json.loads(ports)) for item in result]
            if found:
                # Endpoints owned by the same Windows process can advertise the same copied save.
                chosen = found[0]
                path = self.directory / 'windows-host-advertisement.json'
                path.write_text(json.dumps(chosen, indent=2) + '\n')
                return chosen
            self.capture()
            time.sleep(1)
        raise Blocked('No Windows advertisement matched the exact QA host and world. See the discovery logs.')

    def finish(self):
        if not self.owned:
            return None
        if self.unconfirmed_stream_command:
            self.reconcile_stream_command()
        saved_world = False
        screen, targets = self.capture(cleanup=True)
        if storage_warning(screen) and any(contains(screen, option) for option in ('Close', 'Back to menu')):
            self.key('escape', cleanup=True)
            screen, targets = self.wait(
                lambda s: self.worlds_listing(s) or self.title_menu(s),
                'the menu after closing the storage alert', cleanup=True,
            )
            self.opened = False
        elif self.worlds_listing(screen):
            self.opened = False
        if self.opened:
            def pause_menu(screen):
                return has_quit(screen) and (
                    any(contains(screen, text) for text in ('Game is paused', 'Resume Game'))
                    or all(contains(screen, text) for text in ('Settings', 'Dressing Room'))
                )

            if not pause_menu(screen):
                self.key('escape', cleanup=True)
                _, targets = self.wait(pause_menu, 'the owned host pause menu', cleanup=True)
            for _ in range(8):
                if self.focused(targets, {'save quit', 'save 4 quit', 'save duif', 'save dult'}):
                    self.key('enter', cleanup=True)
                    break
                self.key('down', cleanup=True)
                _, targets = self.wait(pause_menu, 'the host pause menu after moving focus',
                                       seconds=12, cleanup=True)
            else:
                raise Blocked('The Windows pause menu did not focus Save & Quit.')
            self.wait(self.worlds_listing, 'Save & Quit back to the exact world listing', seconds=45, cleanup=True)
            self.opened = False
            saved_world = True
        self.key('escape', cleanup=True)
        screen, _ = self.wait(lambda s: contains(s, 'Do you want to exit Minecraft') or self.title_menu(s),
                              'the game exit route', cleanup=True)
        if not contains(screen, 'Do you want to exit Minecraft'):
            self.key('escape', cleanup=True)
            self.wait(lambda s: contains(s, 'Do you want to exit Minecraft'),
                      'the exit confirmation', cleanup=True)
        # The exit dialog defaults to Cancel, below OK.
        self.key('up', cleanup=True)
        self.key('enter', cleanup=True)
        saved = self.command('finish', cleanup=True)
        closed = self.remote(r"""
$Until = [DateTime]::UtcNow.AddSeconds(10)
while ((Get-Process Minecraft.Windows -ErrorAction SilentlyContinue) -and [DateTime]::UtcNow -lt $Until) {
    Start-Sleep -Milliseconds 200
}
if (Get-Process Minecraft.Windows -ErrorAction SilentlyContinue) { throw 'The retail game is still open.' }
Unregister-ScheduledTask -TaskName $Task -Confirm:$false
'closed'
""")
        if closed != 'closed':
            raise Blocked('The Windows client exit could not be verified.')
        return saved['saved_at'] if saved_world else None
