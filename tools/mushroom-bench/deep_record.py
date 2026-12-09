"""Deep-dive mode recorder: ask the running trial's client for an in-game screenshot every PERIOD seconds.

It uses the trial's own `campaign-progress-view` request file, so frames land in
progress-screenshots/95-deep-NNNN.png. It never replaces a pending request, and stops once `status`
reaches a final state. The postmortem then tiles the frames into contact-sheet.png (contact_sheet.py).
Started by scripts/run-mushroom-java-survival.sh unless MUSHROOM_DEEP_DIVE=0.
"""
import os
import sys
import time
from pathlib import Path

PERIOD = float(os.environ.get('MUSHROOM_DEEP_DIVE_PERIOD', '1.5'))
FINAL = ('finished', 'failed', 'passed', 'interrupted', 'blocked')


def finished(report):
    try:
        return (report / 'status').read_text().strip() in FINAL
    except OSError:
        return False


def record(report):
    request = report / 'campaign-progress-view'
    (report / 'deep-dive-recording').write_text(f'{os.getpid()}\n')
    count = 0
    while report.is_dir() and not finished(report):
        if not request.exists():
            label = f'95-deep-{count:04d}'
            temporary = report / f'.{label}'
            temporary.write_text(label + '\n')
            try:
                os.link(temporary, request)
                count += 1
            except FileExistsError:
                pass
            finally:
                temporary.unlink(missing_ok=True)
        time.sleep(PERIOD)
    return count


if __name__ == '__main__':
    print(record(Path(sys.argv[1])))
