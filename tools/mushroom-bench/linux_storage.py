"""Retain Linux native evidence and discard scored job workspaces."""

import argparse
from contextlib import contextmanager, suppress
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

from fixtures import now, read_json

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-pool'))
from mac_disk import volume_has_room  # noqa: E402


DISK_CEILING_PERCENT = 85
# Leave room for the next build and evidence writes before reaching the 70% workload target.
RETENTION_TARGET_PERCENT = 68
REPORT_TRANSFER_GRACE_SECONDS = 600
# The Mac keeps every collected report. Linux keeps its own copy long enough for its sleep and triage to read it.
RELEASE_AFTER_SECONDS = 3 * 3600
# Pins can advance several times a day. Prepared runtimes with no recent jobs can be rebuilt on demand.
RUNTIME_IDLE_SECONDS = 12 * 3600
# Under pressure, compiled runtimes idle for an hour can be rebuilt on demand.
PRESSURE_RUNTIME_IDLE_SECONDS = 3600
EMERGENCY_RUNTIME_IDLE_SECONDS = 10 * 60
MIN_WARM_RUNTIMES = 2
FIXTURE_SOURCE_IDLE_SECONDS = 4 * 3600
FIXTURE = re.compile(r'[a-f0-9]{64}-[a-f0-9]{64}')
FIXTURE_UNIT = re.compile(r'mushroom-qa-[a-z-]+-fixtures-[a-f0-9]{12}')
DISPOSABLE = ('work', 'fixture-world', 'reports/fixture-world')
MAPPED_JARS = Path('source/.gradle/loom-cache/minecraftMaven')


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


def file_sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def reuse_mapped_jars(bench, runtime, classpath):
    """Share exact, read-only Minecraft JARs across finished native runtimes."""
    mapped = runtime / MAPPED_JARS
    with storage_lock(bench):
        completed = [p.parent / MAPPED_JARS for p in (bench / 'runtime').glob('*/runtime.json')
                     if p.parent != runtime and not p.parent.is_symlink() and not p.is_symlink()
                     and not p.with_name('runtime.pending.json').exists()]
        for jar in map(Path, classpath):
            if jar.suffix != '.jar' or not jar.is_relative_to(mapped) or jar.resolve() != jar:
                continue
            with suppress(OSError):
                local = jar.stat()
                digest = file_sha256(jar)
                relative = jar.relative_to(mapped)
                jar.chmod(stat.S_IMODE(local.st_mode) & ~0o222)
                for other in completed:
                    source = other / relative
                    if source.resolve() != source or not source.is_file():
                        continue
                    previous = source.stat()
                    if previous.st_mode & 0o222 or previous.st_size != local.st_size:
                        continue
                    if file_sha256(source) != digest:
                        continue
                    if not os.path.samestat(local, previous):
                        with tempfile.TemporaryDirectory(dir=jar.parent, prefix='.mapped-jar-') as stage:
                            link = Path(stage) / jar.name
                            os.link(source, link)
                            link.replace(jar)
                    break


def release_verified(bench, job_id, files, now_seconds=None):
    """Delete this job's report files that the Mac holds byte-identical copies of (path -> SHA-256).

    Call with the storage lock held. Only regular files under reports/ of a job scored at least
    RELEASE_AFTER_SECONDS ago are touched; anything that differs from the Mac's digest stays."""
    job = bench / 'jobs' / job_id
    marker = job / 'scored.json'
    released = {'job': job_id, 'files': 0, 'bytes': 0, 'kept': 0}
    if job.is_symlink() or marker.is_symlink() or not marker.is_file():
        return {**released, 'reason': 'not scored'}
    if (now_seconds or time.time()) - marker.stat().st_mtime < RELEASE_AFTER_SECONDS:
        return {**released, 'reason': 'too recent'}
    root = job.resolve()
    for relative, expected in sorted(files.items()):
        path = job / relative
        parts = Path(relative).parts
        if (not parts or parts[0] != 'reports' or Path(relative).is_absolute() or '..' in parts
                or path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(root)):
            released['kept'] += 1
            continue
        before = path.stat()
        if file_sha256(path) != expected or (path.stat().st_ino, path.stat().st_size) != (before.st_ino, before.st_size):
            released['kept'] += 1
            continue
        path.unlink()
        released['files'] += 1
        released['bytes'] += before.st_size
    for directory in sorted((job / 'reports').rglob('*'), key=lambda item: -len(item.parts)):
        if directory.is_dir() and not directory.is_symlink():
            with suppress(OSError):
                directory.rmdir()  # only empty ones
    if released['files']:
        with (bench / 'linux-retention.jsonl').open('a') as log:
            log.write(json.dumps({'at': now(), 'job': job_id, 'removed': 'reports verified on the Mac',
                                  'files': released['files'], 'logical_bytes': released['bytes']}) + '\n')
    return released


def job_activity(bench, identity):
    """Latest use of each cached input. An unscored job keeps its inputs in use."""
    latest = {}
    for request in (bench / 'jobs').glob('*/request.json'):
        with suppress(OSError, ValueError):
            data = read_json(request)
            key = identity(data) if isinstance(data, dict) else None
            if isinstance(key, str):
                marker = request.parent / 'scored.json'
                activity = max(request.stat().st_mtime, marker.stat().st_mtime) if marker.is_file() else float('inf')
                latest[key] = max(latest.get(key, 0), activity)
    return latest


def prune_fixture_cache(bench):
    """Drop idle copies uploaded by the Mac, oldest first. Caller holds the storage lock."""
    cache = bench / 'fixtures'
    if not cache.is_dir() or cache.is_symlink():
        return
    cutoff = time.time() - RUNTIME_IDLE_SECONDS
    activity = job_activity(bench, lambda row: f"{row.get('fixture_sha256')}-{row.get('restore_sha256')}")
    for key, last in sorted(activity.items(), key=lambda item: item[1]):
        if last >= cutoff or volume_has_room(bench, RETENTION_TARGET_PERCENT):
            break
        if not FIXTURE.fullmatch(key):
            continue
        folder = cache / key
        with suppress(OSError, ValueError):
            if folder.is_symlink() or folder.stat().st_mtime >= cutoff:
                continue
            entries = list(folder.iterdir())
            if (any(p.is_symlink() for p in entries) or not (folder / 'world').is_dir()
                    or {p.name for p in entries} != {'fixture.json', 'restore.json', 'world'}):
                continue
            frozen = read_json(folder / 'fixture.json')
            if isinstance(frozen, dict) and key == f"{frozen.get('sha256_of_tar')}-{frozen.get('restore_sha256')}":
                discard_tree(bench, cache, key)


def prune_runtimes(bench, now_seconds=None, *, idle_seconds=RUNTIME_IDLE_SECONDS,
                   keep_newest=0, stop_when_room=False):
    """Remove prepared runtimes idle for at least `idle_seconds`. Call with the storage lock held."""
    now_ts = now_seconds if now_seconds is not None else time.time()
    since = now_ts - idle_seconds
    latest = job_activity(bench, lambda row: row.get('revision'))
    candidates = []
    for runtime in sorted((bench / 'runtime').glob('*')):
        if runtime.is_symlink() or not runtime.is_dir() or (runtime / 'runtime.pending.json').exists():
            continue
        with suppress(OSError):
            prepared = max(runtime.stat().st_mtime, (runtime / 'runtime.json').stat().st_mtime)
            candidates.append((prepared, runtime))
    candidates.sort()
    protected_newest = {runtime for _, runtime in candidates[-keep_newest:]} if keep_newest else set()
    oldest_first = sorted((max(prepared, latest.get(runtime.name, 0)), runtime)
                          for prepared, runtime in candidates)
    removed = 0
    for activity, runtime in oldest_first:
        if stop_when_room and volume_has_room(bench, RETENTION_TARGET_PERCENT):
            break
        if runtime in protected_newest or activity >= since:
            continue
        with suppress(OSError):
            discard_tree(bench, bench / 'runtime', runtime.name)
            removed += 1
    return removed


def reclaim_fixture_sources(bench):
    """Discard idle, exported builder saves and report whether the disk has room."""
    cutoff = time.time() - FIXTURE_SOURCE_IDLE_SECONDS
    for work in sorted((bench / 'calibration').glob('mushroom-qa-*-fixtures-*')):
        if not FIXTURE_UNIT.fullmatch(work.name) or work.is_symlink() or (work / 'game').is_symlink():
            continue
        saves = work / 'game/saves'
        exports = work / 'exports'
        if not saves.is_dir() or saves.is_symlink() or not exports.is_dir() or exports.is_symlink():
            continue
        with suppress(OSError, subprocess.SubprocessError):
            if max(work.stat().st_mtime, saves.stat().st_mtime) >= cutoff:
                continue
            if not any(receipt.is_file() for receipt in exports.glob('*/seed-*/restore.json')):
                continue
            state = subprocess.run(['/usr/bin/systemctl', 'show', '--property=ActiveState', '--value',
                                    f'{work.name}.service'],
                                   capture_output=True, text=True, timeout=5).stdout.strip()
            if state in ('inactive', 'failed'):
                discard_tree(bench, work, 'game/saves')
                if volume_has_room(bench, RETENTION_TARGET_PERCENT):
                    return True
    return False


def reclaim(bench):
    """Bring the volume back toward RETENTION_TARGET_PERCENT. Call with the storage lock held."""
    scored = sorted(scored_jobs(bench))
    if not volume_has_room(bench, RETENTION_TARGET_PERCENT):
        for _, job, _ in scored:
            if volume_has_room(bench, RETENTION_TARGET_PERCENT):
                break
            discard_job_workspace(bench, job)
        if not volume_has_room(bench, RETENTION_TARGET_PERCENT):
            prune_fixture_cache(bench)
    if not volume_has_room(bench, RETENTION_TARGET_PERCENT) and not reclaim_fixture_sources(bench):
        prune_runtimes(bench, idle_seconds=PRESSURE_RUNTIME_IDLE_SECONDS,
                       keep_newest=MIN_WARM_RUNTIMES, stop_when_room=True)
        if not linux_disk_has_room(bench):
            prune_runtimes(bench, idle_seconds=EMERGENCY_RUNTIME_IDLE_SECONDS,
                           keep_newest=MIN_WARM_RUNTIMES, stop_when_room=True)
    cutoff = time.time() - REPORT_TRANSFER_GRACE_SECONDS
    for _, job, score in scored:
        with suppress(OSError):
            if (job / 'scored.json').stat().st_mtime <= cutoff:
                discard_passed_world(bench, job, score)
    return linux_disk_has_room(bench)


def sweep(bench):
    with storage_lock(bench):
        return reclaim(bench)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bench', type=Path)
    args = parser.parse_args()
    if not sweep(args.bench):
        sys.exit('Linux benchmark admission is paused at 85% disk usage')
