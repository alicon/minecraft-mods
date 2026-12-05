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

from fixtures import now, read_json

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-pool'))
from mac_disk import volume_has_room  # noqa: E402


DISK_CEILING_PERCENT = 85
RETENTION_TARGET_PERCENT = 70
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
                yield score['finished_at'], job


def discard_job_workspace(bench, job):
    for name in DISPOSABLE:
        path = job / name
        if not path.is_dir() or path.is_symlink() or not path.resolve().is_relative_to(job.resolve()):
            continue
        size = 0
        # Archive copies can inherit read-only permissions from the frozen input.
        for _, _, files, fd in os.fwalk(path):
            mode = os.fstat(fd).st_mode
            if not mode & stat.S_IWUSR:
                os.fchmod(fd, stat.S_IMODE(mode) | stat.S_IWUSR)
            for name in files:
                size += os.stat(name, dir_fd=fd, follow_symlinks=False).st_size
        shutil.rmtree(path)
        with (bench / 'linux-retention.jsonl').open('a') as log:
            log.write(json.dumps({'at': now(), 'job': job.name, 'removed': name, 'logical_bytes': size}) + '\n')


def sweep(bench):
    with storage_lock(bench):
        if not volume_has_room(bench, RETENTION_TARGET_PERCENT):
            for _, job in sorted(scored_jobs(bench)):
                if volume_has_room(bench, RETENTION_TARGET_PERCENT):
                    break
                discard_job_workspace(bench, job)
        return linux_disk_has_room(bench)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bench', type=Path)
    args = parser.parse_args()
    if not sweep(args.bench):
        sys.exit('Linux benchmark admission is paused at 85% disk usage')
