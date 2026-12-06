"""Owner-only Java live frames through the native playtest screenshot inbox."""
from __future__ import annotations

from contextlib import closing
from dataclasses import dataclass
from datetime import datetime
import json
import os
from pathlib import Path
import re
import sqlite3
from threading import Lock
import time
from uuid import uuid4

from audit import SAMPLE_TTL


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
        title = {"assisted": "Assisted campaign", "benchmark": "Survival benchmark", "creative": "Creative scenario"}.get(self.stage, "Survival campaign")
        lines = self.debug_lines()
        decision = next((line.removeprefix("Decision · ") for line in lines if line.startswith("Decision · ")), None)
        spoken = next((line for line in lines if line.startswith(('Avatar · ', 'Mushroom · '))), None)
        thinking = spoken or decision
        dojo = None
        if lines and (match := re.fullmatch(r"Dojo · ([a-z-]{2,24}) · (.+) · ([a-z]+) belt", lines[0])):
            drill, title, belt = match.groups()
            banner = next((line.split(' · ', 1)[0] for line in lines
                           if line.startswith(('NEW RECORD', 'LEVEL ')) or re.match(r'^[A-Z]+ BELT · ', line)), None)
            dojo = {'drill': drill, 'belt': belt, 'banner': banner,
                    'progress': lines[1] if len(lines) > 1 else '', 'arena': lines[3] if len(lines) > 3 else ''}
            if banner:
                thinking = f'{banner} · {thinking or "Dojo"}'
        return {"id": self.run, "platform": f"{self.host} · Java", "title": title,
                "frame_available": self.frame_available, "debug_lines": lines,
                **({"thinking": thinking} if thinking else {}), **({"dojo": dojo} if dojo else {})}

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
            if isinstance(lines, list) and len(lines) <= 5 and all(isinstance(line, str) for line in lines):
                return lines
        except (OSError, ValueError):
            pass
        return []


def _fresh_report(report, now, allow_assisted, benchmark=False, creative=False):
    if not RUN.fullmatch(report.name):
        return None
    marker = 'actions.jsonl'
    try:
        if allow_assisted and (report / 'assisted-runner-heartbeat').is_file():
            marker = 'assisted-runner-heartbeat'
        activity = (report / marker).stat().st_mtime
        ttl = 35 if marker == 'assisted-runner-heartbeat' else 180
        if not now - ttl <= activity <= now + 5 or report.is_symlink():
            return None
        if benchmark and (report.parent / '.mushroom-private-benchmark').is_file():
            return None
        if (report / 'status').read_text().strip() != 'ready':
            return None
        setup = dict(line.split("=", 1) for line in (report / 'campaign-launch').read_text().splitlines())
        stage = setup.get('stage')
        frame_available = True
        if benchmark and (report / 'debug-view.json').is_file():
            stage = 'dojo' if stage == 'dojo' else 'creative' if creative else 'benchmark'
            frame_available = (not (report.parent / '.mushroom-text-only').is_file()
                               and ((report / 'live-view-enabled').is_file()
                                    or (report / 'restored-checkpoint.json').is_file()))
        elif not (stage == 'expedition' or stage == 'assisted' and marker == 'assisted-runner-heartbeat'):
            return None
        return LiveView(report, stage, activity, frame_available=frame_available)
    except (OSError, ValueError):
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
        if run_pattern.fullmatch(run) and isinstance(lines, list) and len(lines) <= 5 and all(
                isinstance(line, str) for line in lines):
            return LiveView(projection.parent, "benchmark", info.st_mtime, run, tuple(lines),
                            data.get("frame_available") is True, host=host)
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return None


def _benchmark_entries(folder, depth=4):
    """Visit each attempt once for native reports and Windows projections."""
    try:
        with os.scandir(folder) as entries:
            for entry in entries:
                if depth:
                    if entry.is_dir(follow_symlinks=False):
                        yield from _benchmark_entries(entry.path, depth - 1)
                elif entry.name.startswith('expedition-survival.') or entry.name == 'windows-debug-view.json':
                    yield Path(entry.path)
    except OSError:
        return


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
    for directory in ('runs', 'creative'):
        for entry in _benchmark_entries(qa_home / 'bench' / directory):
            if entry.name == 'windows-debug-view.json':
                view = _remote_benchmark(entry, now, WINDOWS_RUN, 'Windows') if directory == 'runs' else None
            else:
                view = _fresh_report(entry, now, False, benchmark=True, creative=directory == 'creative')
            if view:
                feeds.setdefault(view.run, view)
    for projection in (qa_home / "bench/linux-live").glob("*/linux-debug-view.json"):
        if not projection.parent.is_symlink() and (view := _remote_benchmark(projection, now, LINUX_RUN, "Linux")):
            feeds.setdefault(view.run, view)
    return sorted(feeds.values(), key=lambda view: (view.stage == "assisted", view.activity), reverse=True)


def _pool_document(qa_home, name):
    try:
        data = json.loads((qa_home / 'dads-beast' / name).read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def windows_on_demand(qa_home, pool=None, *, config=None):
    if config is None:
        config = _pool_document(qa_home, 'pool-config.json')
    mode = config.get('dads_beast_os')
    if mode == 'linux' or mode == 'windows':
        return mode == 'linux'
    if pool is None:
        pool = _pool_document(qa_home, 'pool-state.json')
    return (pool.get('windows') or {}).get('reason') == 'booted on demand'


def fleet_health(qa_home):
    """Only expose aggregate measures. Held-out seeds and report paths stay in the knowledge store."""
    database = (qa_home / 'knowledge/knowledge.sqlite3').resolve()
    if not database.is_file():
        return []
    try:
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True, timeout=0.25)) as db:
            rows = db.execute("""SELECT host, sum(dumb_seconds), sum(span_seconds), count(*)
                FROM run_postmortem WHERE julianday(finished_at) >= julianday('now', '-1 hour')
                    AND (segment GLOB 'S[0-8]-*' OR segment='expedition') GROUP BY host""")
            health = {host: {'host': host, 'dumb_seconds_per_hour': round(3600 * dumb / span), 'runs': runs}
                      for host, dumb, span, runs in rows if span}
            if db.execute("SELECT 1 FROM sqlite_master WHERE name='run_trapped_movement'").fetchone():
                for host, trapped, movement in db.execute("""SELECT p.host, sum(t.trapped_seconds), sum(t.movement_seconds)
                       FROM run_postmortem p JOIN run_trapped_movement t USING(report)
                       WHERE julianday(p.finished_at) >= julianday('now', '-1 hour') GROUP BY p.host"""):
                    if movement:
                        health.setdefault(host, {'host': host})['trapped_share'] = trapped / movement
            return list(health.values())
    except sqlite3.Error:
        return []


def fleet_hosts(qa_home, now=None):
    """Combine configured lanes with current, credential-free pool observations."""
    pool = _pool_document(qa_home, 'pool-state.json')
    config = _pool_document(qa_home, 'pool-config.json')
    slots = {**(pool.get('bench_slots') or {}), **(config.get('bench_slots') or {})}
    now = time.time() if now is None else now
    try:
        stamp = datetime.fromisoformat(pool.get('at_utc', '').replace('Z', '+00:00')).timestamp()
        fresh = 0 <= now - stamp <= SAMPLE_TTL
    except (AttributeError, ValueError, OverflowError):
        fresh = False
    hosts = []
    linux = pool.get('linux') or {}
    if linux or config.get('linux_benchmark') or slots.get('linux'):
        available = linux.get('available_bytes') if fresh else None
        hosts.append({'platform': 'linux', 'label': "Dad's Beast · Linux Java",
                      'status': linux.get('status', 'unknown') if fresh else 'stale',
                      'slots': slots.get('linux', 0),
                      'active': linux.get('bench_active_count') if fresh else None,
                      'starting': linux.get('starting_count') if fresh else None,
                      'available_gib': round(available / 1024**3, 1) if isinstance(available, int) else None})
    if windows_on_demand(qa_home, pool, config=config):
        hosts.append({'platform': 'windows', 'label': "Dad's Beast · Windows",
                      'status': 'offline', 'reason': 'booted on demand', 'slots': 0})
    return hosts


class LiveViewIndex:
    """Share a short discovery snapshot across the listing and frame requests."""

    def __init__(self, ttl=3):
        self._lock = Lock()
        self._ttl = ttl
        self._expires = 0
        self._key = None
        self._views = ()

    def get(self, home, discover):
        key = home, discover
        with self._lock:
            if key != self._key or time.monotonic() >= self._expires:
                self._views = tuple(discover(home))
                self._key = key
                self._expires = time.monotonic() + self._ttl
            return self._views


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
