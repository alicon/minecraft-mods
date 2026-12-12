"""Keep a live watcher on running Mac or Linux Java clients (#311).

Every --scan seconds it looks for client reports whose status is 'ready' and starts one watch.py per report
that isn't already watched. A watcher exits by itself when its run finishes.

  watch_all.py [--scan 3] [--max 12] [--every 12] [--model MODEL]
"""

import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import time

import budget

LINUX = sys.platform == 'linux'
QA_HOME = (Path(os.getenv('XDG_DATA_HOME') or Path.home() / '.local/share') / 'MushroomQA'
           if LINUX else Path.home() / 'Library/Application Support/MushroomQA')
HERE = Path(__file__).resolve().parent

_QA_TOOLS = HERE.parent / 'mushroom-qa'
if _QA_TOOLS.is_dir() and str(_QA_TOOLS) not in sys.path:
    sys.path.insert(0, str(_QA_TOOLS))
try:
    import live_telemetry
except ImportError:
    live_telemetry = None
try:
    import watch_spend
except ModuleNotFoundError:
    _MV_TOOLS = HERE.parent / 'mushroom-multiverse'
    if _MV_TOOLS.is_dir() and str(_MV_TOOLS) not in sys.path:
        sys.path.insert(0, str(_MV_TOOLS))
    try:
        import watch_spend
    except ImportError:
        watch_spend = None


def status_paths(qa_home):
    if LINUX:
        for job in (qa_home / 'bench/jobs').glob('*'):
            if (job / 'scored.json').exists():
                continue
            try:
                request = json.loads((job / 'request.json').read_text())
            except (OSError, ValueError):
                continue
            env = request.get('environment', {})
            if env.get('MUSHROOM_EXPEDITION_PRIVATE_RUN') != '1' and env.get('MUSHROOM_EXPEDITION_WATCHER') != '0':
                yield from job.glob('reports/expedition-survival.*/status')
    else:
        for root in ('bench/runs', 'mac-java-reports', 'dojo'):
            for folder, children, files in os.walk(qa_home / root):
                if 'scored.json' in files:
                    children.clear()
                    continue
                if 'status' in files:
                    yield Path(folder) / 'status'
                if 'live-view-enabled' in files:
                    children.clear()
                # A report is a leaf. Probe its status directly without listing the recording.
                for name in children:
                    if name.startswith('expedition-survival.'):
                        report = Path(folder) / name
                        if not report.is_symlink():
                            yield report / 'status'
                children[:] = [name for name in children if not name.startswith('expedition-survival.')]


def running_reports(qa_home=QA_HOME, max_age=86400):
    now = time.time()
    for status in status_paths(qa_home):
        try:
            if now - status.stat().st_mtime > max_age:
                continue
            report = status.parent
            if ((report / 'watcher-disabled').exists() or not (report / 'live-view-enabled').is_file()
                    or not (report / 'bridge.json').is_file()):
                continue
            if status.read_text().strip() == 'ready':
                yield report
        except OSError:
            continue


def running_switch_reports(qa_home=QA_HOME, max_age=3600):
    """Discover active Switch HDMI runs (#444) for bridge-less commentary."""
    if LINUX:
        return
    root = Path(qa_home) / 'switch-evidence'
    if not root.is_dir():
        return
    now = time.time()
    for report_json in root.glob('supervised-*/report.json'):
        try:
            if now - report_json.stat().st_mtime > max_age:
                continue
            report = report_json.parent
            if ((report / 'watcher-disabled').exists() or (report / 'lane-result.json').is_file()
                    or not (report / 'latest.jpg').is_file()):
                continue
            meta = json.loads(report_json.read_text(encoding='utf-8'))
            if isinstance(meta, dict) and meta.get('status') == 'running':
                yield report
        except (OSError, ValueError):
            continue


def _budget_phase(qa_home):
    if watch_spend is None:
        return None
    try:
        return watch_spend.snapshot(qa_home).get('phase')
    except Exception:
        return None


def publish_status(qa_home, watching, started_at, *, scan_ms, max_watchers, budget_phase=None):
    """Atomically publish watch_all daemon heartbeat to $QA_HOME/brain/watch-all-status.json."""
    try:
        watched = {}
        for report, process in watching.items():
            since = started_at.get(report)
            watched[report.name] = {
                'pid': getattr(process, 'pid', None),
                'since': (live_telemetry.utc_now(since) if (since is not None and live_telemetry is not None)
                          else (time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(since)) if since is not None else None)),
                'path': str(report),
            }
        payload = {
            'pid': os.getpid(),
            'observed_at': (live_telemetry.utc_now() if live_telemetry is not None
                            else time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())),
            'scan_ms': round(float(scan_ms), 1),
            'watched': watched,
            'active_count': len(watching),
            'max': int(max_watchers),
            'budget_phase': budget_phase if budget_phase is not None else _budget_phase(qa_home),
        }
        target = Path(qa_home) / 'brain/watch-all-status.json'
        if live_telemetry is not None:
            return live_telemetry.write_json_atomic(target, payload)
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_name('.' + target.name + '.tmp')
        tmp.write_text(json.dumps(payload, indent=2) + '\n', encoding='utf-8')
        os.replace(tmp, target)
        return True
    except Exception:
        return False


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--scan', type=float, default=3)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    parser.add_argument('--max', type=int, default=12, help='most watchers at once')
    parser.add_argument('--every', default='12')
    parser.add_argument('--model', default=os.environ.get('MUSHROOM_WATCHER_MODEL', budget.FAST_MODEL))
    parser.add_argument('--until-idle', action='store_true', help='return control to the QA app when no games remain')
    args = parser.parse_args(argv)
    brain = args.qa_home / 'brain'
    brain.mkdir(parents=True, exist_ok=True)
    with (brain / 'watch-all.lock').open('a') as lease:
        try:
            fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        watch_games(args)


def watch_games(args):
    watching = {}
    started_at = {}
    while True:
        scan_started = time.monotonic()
        for report, process in list(watching.items()):
            if process.poll() is not None:
                del watching[report]
                started_at.pop(report, None)
        paused = args.until_idle and (args.qa_home / 'meta-supervisor/application-paused').is_file()
        if not paused:
            for discover, script in ((running_reports, 'watch.py'), (running_switch_reports, 'switch_watch.py')):
                for report in discover(args.qa_home):
                    if report in watching or len(watching) >= args.max:
                        continue
                    try:
                        log = (report / 'watcher.out').open('a')
                    except FileNotFoundError:
                        continue  # The completed game was archived during discovery.
                    with log:
                        process = subprocess.Popen([sys.executable, str(HERE / script), '--report', str(report),
                                                    '--every', args.every, '--model', args.model],
                                                   stdout=log, stderr=subprocess.STDOUT)
                    watching[report] = process
                    started_at[report] = time.time()
                    print(f'watching {report.name} ({len(watching)} live)', flush=True)
        scan_ms = (time.monotonic() - scan_started) * 1000.0
        publish_status(args.qa_home, watching, started_at, scan_ms=scan_ms, max_watchers=args.max)
        if args.until_idle and not watching:
            return
        time.sleep(args.scan)


if __name__ == '__main__':
    main()
