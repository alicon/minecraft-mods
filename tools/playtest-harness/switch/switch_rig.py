"""Drive a stock Switch with SwitchNet input and a Pi HDMI capture feed."""

import contextlib
import fcntl
import ipaddress
import os
from pathlib import Path
import socket
import struct
import subprocess
import threading
import time
import zlib

_BUTTONS = {
    "a": 1, "b": 2, "x": 4, "y": 8, "l": 16, "r": 32,
    "minus": 64, "plus": 128, "home": 1024, "capture": 2048,
}
_HATS = {"up": 0, "right": 2, "down": 4, "left": 6}
_STICKS = {
    "strafe-left": (-18000, 0, 0, 0), "strafe-right": (18000, 0, 0, 0),
    "forward": (0, -22000, 0, 0), "back": (0, 22000, 0, 0),
    "look-left": (0, 0, -22000, 0), "look-right": (0, 0, 22000, 0),
    "look-up": (0, 0, 0, 22000), "look-down": (0, 0, 0, -22000),
}
ACTIONS = _BUTTONS.keys() | _HATS.keys() | _STICKS.keys() | {"use", "mine"}
_HEADER = struct.Struct("<IBBHHHIII")
_STATE = struct.Struct("<IhhhhHHB3xhhhhhhI")
_CAPTURE_COMMAND = (
    "exec ffmpeg -nostdin -loglevel error -f v4l2 -input_format mjpeg "
    "-framerate 30 -video_size 1280x720 -i /dev/video0 "
    "-vf fps=4 -an -c:v mjpeg -q:v 3 -f image2pipe pipe:1"
)


def packet(session, sequence, timestamp, slot, actions=(), disconnect=False):
    """Encode a SwitchNet v3 report. All actions in a report apply together."""
    mask = 0
    hat = 8
    sticks = [0, 0, 0, 0]
    for action in actions:
        if action in _HATS:
            if hat != 8:
                raise ValueError("A report can select only one D-pad direction")
            hat = _HATS[action]
        elif action in _STICKS:
            for axis, value in enumerate(_STICKS[action]):
                if value and sticks[axis]:
                    raise ValueError("Conflicting stick actions")
                sticks[axis] += value
        elif action in _BUTTONS:
            mask |= _BUTTONS[action]
        elif action not in {"use", "mine"}:
            raise ValueError(f"Unknown Switch action {action}")
    flags = (0x100 if slot == 2 else 0) | (2 if disconnect else 0)
    header = _HEADER.pack(0x544E5753, 3, 1, _HEADER.size, _STATE.size, flags,
                          session, sequence, timestamp)
    state = _STATE.pack(mask, *sticks, 65535 if "use" in actions else 0,
                        65535 if "mine" in actions else 0, hat,
                        0, 0, 4096, 0, 0, 0, timestamp)
    data = header + state
    return data + struct.pack("<I", zlib.crc32(data))


@contextlib.contextmanager
def rig_lock():
    # The Switch is shared across Codex worktrees. flock releases on process exit.
    directory = Path.home() / "Library/Application Support/MushroomQA"
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / "switch-input.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError("Another harness process holds the Switch") from error
        yield


class Controller:
    """Send neutral heartbeat reports and finite input pulses to one controller slot."""

    def __init__(self, host, slot):
        address = socket.gethostbyname(host)
        if not ipaddress.IPv4Address(address).is_private:
            raise ValueError("Use the local address of the QA controller")
        self._target = (address, 5454)
        self._slot = slot
        self._socket = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self._session = int.from_bytes(os.urandom(4), "little")
        self._sequence = 0
        self._origin = time.monotonic()
        self._pending = (0, ())
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._stream, daemon=True)
        self._error = None

    def _send(self, actions=(), disconnect=False):
        timestamp = int((time.monotonic() - self._origin) * 1_000_000) & 0xFFFFFFFF
        data = packet(self._session, self._sequence, timestamp, self._slot, actions, disconnect)
        self._socket.sendto(data, self._target)
        self._sequence = (self._sequence + 1) & 0xFFFFFFFF

    def _stream(self):
        try:
            while not self._stop.is_set():
                deadline, actions = self._pending
                self._send(actions if time.monotonic() < deadline else ())
                self._stop.wait(1 / 120)
        except OSError as error:
            self._error = error

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *_):
        self._stop.set()
        self._thread.join()
        with self._socket:
            for _ in range(3):
                with contextlib.suppress(OSError):
                    self._send(disconnect=True)
                time.sleep(.01)

    def press(self, *actions, duration=None):
        if self._error:
            raise RuntimeError("SwitchNet input failed") from self._error
        if duration is None:
            duration = .09 if any(action in _HATS for action in actions) else .22
        if not .05 <= duration <= 3:
            raise ValueError("Switch input duration must be between 0.05 and 3 seconds")
        packet(0, 0, 0, self._slot, actions)
        self._pending = (time.monotonic() + duration, actions)
        time.sleep(duration + .15)
        if self._error:
            raise RuntimeError("SwitchNet input failed") from self._error


class Capture:
    def __init__(self, host, directory, *, ssh_config=None):
        self._host = host
        self._directory = directory
        self._ssh_options = ["-F", str(ssh_config)] if ssh_config else []
        self._error_log = (directory / "capture.log").open("wb")
        try:
            self._start_capture()
        except BaseException:
            self._error_log.close()
            raise

    def _start_capture(self):
        self._process = subprocess.Popen(
            ["ssh", *self._ssh_options, "-o", "BatchMode=yes", "-o", "ConnectTimeout=5",
             "-o", "ServerAliveInterval=5", "--", self._host, _CAPTURE_COMMAND],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=self._error_log,
            start_new_session=True,
        )
        self._latest = None
        self._reader = threading.Thread(target=self._read, args=(self._process.stdout,), daemon=True)
        self._reader.start()

    def _read(self, stream):
        buffer = bytearray()
        for chunk in iter(lambda: stream.read1(65536), b""):
            buffer.extend(chunk)
            while (end := buffer.find(b"\xff\xd9")) >= 0:
                start = buffer.rfind(b"\xff\xd8", 0, end)
                if start >= 0:
                    self._latest = (time.monotonic(), bytes(buffer[start:end + 2]))
                del buffer[:end + 2]
            if len(buffer) > 2_000_000:
                buffer.clear()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        try:
            self._stop_capture()
        finally:
            self._error_log.close()

    def _stop_capture(self):
        if self._process.poll() is None:
            self._process.terminate()
            try:
                self._process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self._process.kill()
                self._process.wait()
        self._reader.join(timeout=3)
        self._process.stdout.close()

    def next_frame(self, after, timeout):
        """Return the newest JPEG and its Mac receipt timestamp."""
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            frame = self._latest
            if frame and frame[0] > after:
                return frame
            if self._process.poll() is not None:
                break
            time.sleep(.005)
        return None

    def frame(self, path, timeout=8):
        frame = self.next_frame(time.monotonic(), timeout)
        if frame is None:
            self._error_log.write(b"No fresh HDMI frame. Reconnecting capture.\n")
            self._error_log.flush()
            self._stop_capture()
            self._start_capture()
            frame = self.next_frame(time.monotonic(), timeout)
        if frame is None:
            raise RuntimeError(f"No fresh Switch HDMI frame after reconnecting. See {self._directory / 'capture.log'}.")
        path.write_bytes(frame[1])
