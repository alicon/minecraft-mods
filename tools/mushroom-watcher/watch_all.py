"""Keep a live watcher on running Mac or Linux Java clients (#311).

Every --scan seconds it looks for client reports whose status is 'ready' and starts one watch.py per report
that isn't already watched. A watcher exits by itself when its run finishes.

  watch_all.py [--scan 3] [--max 12] [--every 12] [--model gpt-5-mini]
"""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time

LINUX = sys.platform == 'linux'
QA_HOME = (Path(os.getenv('XDG_DATA_HOME') or Path.home() / '.local/share') / 'MushroomQA'
           if LINUX else Path.home() / 'Library/Application Support/MushroomQA')
HERE = Path(__file__).resolve().parent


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
            yield from (qa_home / root).glob('**/status')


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


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--scan', type=float, default=3)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    parser.add_argument('--max', type=int, default=12, help='most watchers at once')
    parser.add_argument('--every', default='12')
    parser.add_argument('--model', default='gpt-5-mini')
    args = parser.parse_args()
    watching = {}
    while True:
        for report, process in list(watching.items()):
            if process.poll() is not None:
                del watching[report]
        for report in running_reports(args.qa_home):
            if report in watching or len(watching) >= args.max:
                continue
            with (report / 'watcher.out').open('a') as log:
                process = subprocess.Popen([sys.executable, str(HERE / 'watch.py'), '--report', str(report),
                                            '--every', args.every, '--model', args.model],
                                           stdout=log, stderr=subprocess.STDOUT)
            watching[report] = process
            print(f'watching {report.name} ({len(watching)} live)', flush=True)
        time.sleep(args.scan)


if __name__ == '__main__':
    main()
