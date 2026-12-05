"""Retain Linux native evidence and discard scored job workspaces."""

import argparse
from contextlib import contextmanager, suppress
import fcntl
import json
import os
from pathlib import Path
import shutil
import stat
import sys
import time

from fixtures import now, read_json

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-pool'))
from mac_disk import volume_has_room  # noqa: E402


DISK_CEILING_PERCENT = 85
RETENTION_TARGET_PERCENT = 70
REPORT_TRANSFER_GRACE_SECONDS = 600
DISPOSABLE = ('work', 'fixture-world', 'reports/fixture-world')


@contextmanager
def storage_lock(bench):
    with (bench / 'linux-storage.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def linux_disk_has_room(bench):
    return volume_has_room(bench, DISK_CEILING_PERCENT)


def scored_jobs(bench):
    for job in (bench / 'jobs').glob('*'):
        marker = job / 'scored.json'
        if job.is_symlink() or marker.is_symlink() or not marker.is_file():
            continue
        with suppress(OSError, ValueError):
            score = read_json(marker)
            if isinstance(score, dict) and score.get('job') == job.name and isinstance(score.get('finished_at'), str):
                yield score['finished_at'], job, score


def discard_tree(bench, job, relative):
    path = job / relative
    if not path.is_dir() or path.is_symlink() or not path.resolve().is_relative_to(job.resolve()):
        return
    size = 0
    # World copies can inherit read-only permissions from frozen inputs.
    for _, _, files, fd in os.fwalk(path):
        mode = os.fstat(fd).st_mode
        if not mode & stat.S_IWUSR:
            os.fchmod(fd, stat.S_IMODE(mode) | stat.S_IWUSR)
        for name in files:
            size += os.stat(name, dir_fd=fd, follow_symlinks=False).st_size
    shutil.rmtree(path)
    with (bench / 'linux-retention.jsonl').open('a') as log:
        log.write(json.dumps({'at': now(), 'job': job.name, 'removed': str(relative), 'logical_bytes': size}) + '\n')


def discard_passed_world(bench, job, score):
    report_path = score.get('report')
    if score.get('outcome') != 'pass' or not isinstance(report_path, str):
        return
    report = Path(report_path)
    if (len(report.parts) == 2 and report.parts[0] == 'reports'
            and report.parts[1].startswith('expedition-survival.') and not (job / report).is_symlink()):
        discard_tree(bench, job, report / 'saved-world')


def discard_job_workspace(bench, job):
    for relative in DISPOSABLE:
        discard_tree(bench, job, relative)


def sweep(bench):
    with storage_lock(bench):
        scored = sorted(scored_jobs(bench))
        if not volume_has_room(bench, RETENTION_TARGET_PERCENT):
            for _, job, _ in scored:
                if volume_has_room(bench, RETENTION_TARGET_PERCENT):
                    break
                discard_job_workspace(bench, job)
        cutoff = time.time() - REPORT_TRANSFER_GRACE_SECONDS
        for _, job, score in scored:
            with suppress(OSError):
                if (job / 'scored.json').stat().st_mtime <= cutoff:
                    discard_passed_world(bench, job, score)
        return linux_disk_has_room(bench)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bench', type=Path)
    args = parser.parse_args()
    if not sweep(args.bench):
        sys.exit('Linux benchmark admission is paused at 85% disk usage')
