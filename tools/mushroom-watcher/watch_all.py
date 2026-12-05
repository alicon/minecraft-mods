"""Keep a live watcher on every running Mac Java client (#311).

Every --scan seconds it looks for client reports whose status is 'ready' and starts one watch.py per report
that isn't already watched. A watcher exits by itself when its run finishes.

  watch_all.py [--scan 20] [--max 12] [--every 12] [--model gpt-5-mini]
"""

import argparse
from pathlib import Path
import subprocess
import sys
import time

QA_HOME = Path.home() / 'Library/Application Support/MushroomQA'
ROOTS = ('bench/runs', 'mac-java-reports', 'dojo')
HERE = Path(__file__).resolve().parent


def running_reports(max_age=86400):
    now = time.time()
    for root in ROOTS:
        for status in (QA_HOME / root).glob('**/status'):
            try:
                if now - status.stat().st_mtime > max_age:  # skip long-dead runs quickly
                    continue
                if status.read_text().strip() in ('ready', 'starting'):
                    yield status.parent
            except OSError:
                continue


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--scan', type=float, default=20)
    parser.add_argument('--max', type=int, default=12, help='most watchers at once')
    parser.add_argument('--every', default='12')
    parser.add_argument('--model', default='gpt-5-mini')
    args = parser.parse_args()
    watching = {}
    while True:
        for report, process in list(watching.items()):
            if process.poll() is not None:
                del watching[report]
        for report in running_reports():
            if report in watching or len(watching) >= args.max:
                continue
            log = open(report / 'watcher.out', 'a')
            process = subprocess.Popen([sys.executable, str(HERE / 'watch.py'), '--report', str(report),
                                        '--every', args.every, '--model', args.model],
                                       stdout=log, stderr=subprocess.STDOUT)
            watching[report] = process
            print(f'watching {report.name} ({len(watching)} live)', flush=True)
        time.sleep(args.scan)


if __name__ == '__main__':
    main()
