"""Owner-only Java live frames through the native playtest screenshot inbox."""
from __future__ import annotations

from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
from threading import Lock
import time
from uuid import uuid4


RUN = re.compile(r"expedition-survival\.[A-Za-z0-9]{6,32}\Z")
WINDOWS_RUN = re.compile(r"expedition-survival\.win-[0-9]{8}-[0-9]{6}-[a-f0-9]{8}\Z")
LINUX_RUN = re.compile(r"linux-[0-9a-f]{24}\Z")
WORKER = re.compile(r"mushroom-pool-[a-f0-9]{7,40}-client-[0-9]+\Z")
ASSISTED = re.compile(r"mushroom-fortress-watch\.[A-Za-z0-9]{6,32}\Z")
PNG_HEADER = b"\x89PNG\r\n\x1a\n"
PNG_END = b"IEND\xaeB\x60\x82"
MAX_FRAME = 4 * 1024 * 1024
REMOTE_FRAME_INTERVAL = 10
REMOTE_FRAME_TTL = 25


@dataclass(frozen=True)
class LiveView:
    report: Path
    stage: str
    activity: float
    remote_run: str | None = None
    remote_lines: tuple[str, ...] = ()
    frame_available: bool = True
    host: str = "Mac"

    @property
    def run(self):
        return self.remote_run or self.report.name

    def summary(self):
        title = {"assisted": "Assisted campaign", "benchmark": "Survival benchmark"}.get(self.stage, "Survival campaign")
        return {"id": self.run, "platform": f"{self.host} · Java", "title": title,
                "frame_available": self.frame_available, "debug_lines": self.debug_lines()}

    def debug_lines(self):
        if self.remote_run:
            return list(self.remote_lines)
        path = self.report / "debug-view.json"
        try:
            if path.is_symlink():
                return []
            with path.open("rb") as stream:
                data = stream.read(2049)
            if len(data) > 2048:
                return []
            lines = json.loads(data)
            if isinstance(lines, list) and len(lines) <= 4 and all(isinstance(line, str) for line in lines):
                return lines
        except (OSError, ValueError):
            pass
        return []


def _fresh_report(report, now, allow_assisted, benchmark=False):
    if report.is_symlink() or not report.is_dir() or not RUN.fullmatch(report.name):
        return None
    if benchmark and (report.parent / ".mushroom-private-benchmark").is_file():
        return None
    try:
        if (report / "status").read_text().strip() != "ready":
            return None
        setup = dict(line.split("=", 1) for line in (report / "campaign-launch").read_text().splitlines())
        stage = setup.get("stage")
        frame_available = True
        if benchmark and (report / "debug-view.json").is_file():
            stage, marker, ttl = "benchmark", "actions.jsonl", 180
            frame_available = ((report / "live-view-enabled").is_file()
                               or (report / "restored-checkpoint.json").is_file())
        elif stage == "assisted" and allow_assisted:
            marker, ttl = "assisted-runner-heartbeat", 35
        elif stage == "expedition":
            marker, ttl = "actions.jsonl", 180
        else:
            return None
        activity = (report / marker).stat().st_mtime
        if now - ttl <= activity <= now + 5:
            return LiveView(report, stage, activity, frame_available=frame_available)
    except (OSError, ValueError):
        return None
    return None


def _remote_benchmark(projection, now, run_pattern, host):
    try:
        if projection.is_symlink():
            return None
        info = projection.stat()
        if not now - REMOTE_FRAME_TTL <= info.st_mtime <= now + 5 or info.st_size > 8192:
            return None
        data = json.loads(projection.read_text(encoding="utf-8"))
        run, lines = data["run"], data["lines"]
        if run_pattern.fullmatch(run) and isinstance(lines, list) and len(lines) <= 4 and all(
                isinstance(line, str) for line in lines):
            return LiveView(projection.parent, "benchmark", info.st_mtime, run, tuple(lines),
                            data.get("frame_available") is True, host=host)
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return None


def list_views(qa_home, temp_root=Path("/private/tmp")):
    """Return eligible native clients without taking a screenshot."""
    now = time.time()
    folders = [(qa_home / "mac-java-reports", False)]
    for worker in temp_root.glob("mushroom-*"):
        if worker.is_symlink():
            continue
        if ASSISTED.fullmatch(worker.name):
            folders.append((worker / "build/playtest-reports", True))
        elif WORKER.fullmatch(worker.name):
            folders.append((worker / "build/playtest-reports", False))
    feeds = {}
    for folder, allow_assisted in folders:
        for report in folder.glob("expedition-survival.*"):
            if view := _fresh_report(report, now, allow_assisted):
                existing = feeds.get(view.run)
                if existing is None or view.activity > existing.activity:
                    feeds[view.run] = view
    runs = qa_home / "bench" / "runs"
    for report in runs.glob("*/*/*/*/expedition-survival.*"):
        if view := _fresh_report(report, now, False, benchmark=True):
            feeds.setdefault(view.run, view)
    for projection in runs.glob("*/*/*/*/windows-debug-view.json"):
        if view := _remote_benchmark(projection, now, WINDOWS_RUN, "Windows"):
            feeds.setdefault(view.run, view)
    for projection in (qa_home / "bench/linux-live").glob("*/linux-debug-view.json"):
        if not projection.parent.is_symlink() and (view := _remote_benchmark(projection, now, LINUX_RUN, "Linux")):
            feeds.setdefault(view.run, view)
    return sorted(feeds.values(), key=lambda view: (view.stage == "assisted", view.activity), reverse=True)


def fleet_hosts(qa_home):
    """Expose the pool's observed lane state without any transport credentials."""
    try:
        pool = json.loads((qa_home / 'dads-beast/pool-state.json').read_text(encoding='utf-8'))
        slots = pool.get('bench_slots', {})
        hosts = []
        linux = pool.get('linux')
        if isinstance(linux, dict):
            available = linux.get('available_bytes')
            hosts.append({'platform': 'linux', 'label': "Dad's Beast · Linux Java",
                          'status': linux.get('status', 'unknown'), 'slots': slots.get('linux', 0),
                          'active': linux.get('bench_active_count'), 'starting': linux.get('starting_count'),
                          'available_gib': round(available / 1024**3, 1) if isinstance(available, int) else None})
        if pool.get('windows', {}).get('reason') == 'booted on demand':
            hosts.append({'platform': 'windows', 'label': "Dad's Beast · Windows",
                          'status': 'offline', 'reason': 'booted on demand', 'slots': 0})
        return hosts
    except (OSError, ValueError, AttributeError):
        return []


def capture_native_frame(report, timeout):
    """Request a frame through the same inbox used by the in-game watcher."""
    label = "99-live-multiverse-" + uuid4().hex[:16]
    request = report / "campaign-progress-view"
    temporary = report / ("." + label)
    frames = report / "progress-screenshots"
    shot = frames / (label + ".png")
    if frames.is_symlink():
        return None
    try:
        temporary.write_text(label + "\n")
        os.link(temporary, request)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if shot.is_file() and not shot.is_symlink():
                with shot.open("rb") as stream:
                    pixels = stream.read(MAX_FRAME + 1)
                if len(pixels) > MAX_FRAME:
                    return None
                if pixels.startswith(PNG_HEADER) and pixels.endswith(PNG_END):
                    return pixels if (report / "status").read_text().strip() == "ready" else None
            time.sleep(0.025)
    except OSError:
        return None
    finally:
        # Avoid consuming a different viewer's request when the game moves our marker.
        try:
            if request.samefile(temporary):
                request.unlink()
        except OSError:
            pass
        temporary.unlink(missing_ok=True)
        shot.unlink(missing_ok=True)
    return None


def _remote_frame(report, host):
    """Let the benchmark collector service demand on its existing poll."""
    request = report / f"{host}-live-view-request"
    now = time.time()
    try:
        if not request.exists() or now - request.stat().st_mtime >= REMOTE_FRAME_INTERVAL:
            label = "99-live-multiverse-" + uuid4().hex[:16]
            pending = report / ("." + label)
            try:
                pending.write_text(label, encoding="ascii")
                pending.replace(request)
            finally:
                pending.unlink(missing_ok=True)
        frame = report / f"{host}-live-frame.png"
        if not frame.is_symlink() and 0 <= now - frame.stat().st_mtime <= REMOTE_FRAME_TTL:
            with frame.open("rb") as stream:
                pixels = stream.read(MAX_FRAME + 1)
            if len(pixels) <= MAX_FRAME and pixels.startswith(PNG_HEADER) and pixels.endswith(PNG_END):
                return pixels
    except OSError:
        pass
    return None


class LiveCapture:
    """Share frame requests between viewers of the same dashboard process."""

    def __init__(self, timeout=1.4):
        self.timeout = timeout
        self._lock = Lock()
        self._recent = {}

    def frame(self, view):
        if not view.frame_available:
            return None
        if not self._lock.acquire(blocking=False):
            return None
        try:
            if view.remote_run:
                return _remote_frame(view.report, view.host.lower())
            now = time.monotonic()
            self._recent = {path: cached for path, cached in self._recent.items() if cached[0] + 0.35 > now}
            cached = self._recent.get(view.report)
            if cached is not None:
                return cached[1]
            pixels = capture_native_frame(view.report, self.timeout)
            if pixels:
                self._recent[view.report] = (time.monotonic(), pixels)
            return pixels
        finally:
            self._lock.release()
