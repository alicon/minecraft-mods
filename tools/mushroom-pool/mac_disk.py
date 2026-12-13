"""Disk admission based on the space available to the worker."""

import json
import os
import shutil
import stat
import subprocess
import time
from pathlib import Path


MAC_DISK_CEILING_PERCENT = 85
RECLAIM_EVERY_SECONDS = 3600
_last_reclaim = 0.0


def volume_has_room(path, ceiling=MAC_DISK_CEILING_PERCENT):
    usage = os.statvfs(path)
    used = usage.f_blocks - usage.f_bfree
    return used * 100 < (used + usage.f_bavail) * ceiling


def settled_world_files(world, cutoff):
    # APFS sharing replaces unchanged region files and touches the directory.
    # Date the data by its files. A new empty directory may still be a writer.
    for path in world.rglob('*'):
        entry = path.lstat()
        if stat.S_ISDIR(entry.st_mode):
            if entry.st_mtime >= cutoff and not any(path.iterdir()):
                return False
        elif not stat.S_ISREG(entry.st_mode) or entry.st_mtime >= cutoff:
            return False
    return True


def expired_trial_worlds(qa_home, cutoff):
    runs = Path(qa_home, 'bench', 'runs')
    root = Path(qa_home).resolve() / 'bench' / 'runs'
    if runs.resolve() != root:
        return
    # The Mac writes its report in the trial. Linux returns one more reports/
    # level. Only reclaim a returned copy if the score ties it to a frozen start.
    for pattern in ('*/*/*/*/*/saved-world',
                    '*/*/*/*-standing-linux/reports/expedition-survival.*/saved-world'):
        for world in runs.glob(pattern):
            try:
                report = world.parent
                if (world.stat().st_mtime >= cutoff or world.resolve() != root / world.relative_to(runs)
                        or not world.is_dir() or (report / 'saved-world.restore.json').exists()
                        or (world / 'restore.json').exists()):
                    continue
                if report.parent.name == 'reports':
                    job = report.parent.parent
                    marker = job / 'scored.json'
                    if marker.is_symlink() or marker.stat().st_mtime >= cutoff:
                        continue
                    score = json.loads(marker.read_bytes())
                    if (not isinstance(score, dict) or score.get('host') != 'linux'
                            or not score.get('fixture_sha256') or not score.get('finished_at')
                            or score.get('report') != str(report.relative_to(job))
                            or not settled_world_files(world, cutoff)):
                        continue
                yield world
            except (OSError, ValueError, RuntimeError):
                continue


def reclaim_trial_space(qa_home, older_than_days=2):
    """Drop saved worlds from trials older than two days (their logs, traces and sheets stay), then let macOS
    thin local snapshots so the deleted space really returns. On 2026-12-07 the disk sat at the 85% ceiling and
    paused all Mac qualification for 40 minutes while 537 old saved worlds held 13 GB."""
    cutoff = time.time() - older_than_days * 86400
    for world in expired_trial_worlds(qa_home, cutoff):
        try:
            if world.stat().st_mtime < cutoff:
                trial = world.parent.stat()
                shutil.rmtree(world, ignore_errors=True)
                # Keep the trial folder's time: watchers pick up recently modified trial folders as fresh runs.
                os.utime(world.parent, ns=(trial.st_atime_ns, trial.st_mtime_ns))
        except OSError:
            pass
    try:
        # On APFS the writable QA data can live on a different volume from /.
        usage = subprocess.check_output(['/bin/df', '-P', os.fspath(qa_home)], text=True, timeout=10)
        fields = usage.splitlines()[-1].split(maxsplit=5)
        if len(fields) == 6 and Path(fields[5]).is_absolute():
            subprocess.run(['tmutil', 'thinlocalsnapshots', fields[5], str(60 * 10**9), '4'],
                           capture_output=True, timeout=600, check=False)
    except (OSError, subprocess.SubprocessError, IndexError):
        pass


def mac_disk_has_room(qa_home, workspace):
    global _last_reclaim
    if volume_has_room(qa_home) and volume_has_room(workspace):
        return True
    if time.time() - _last_reclaim < RECLAIM_EVERY_SECONDS or not Path(qa_home, 'bench', 'runs').is_dir():
        return False
    _last_reclaim = time.time()
    reclaim_trial_space(qa_home)
    return volume_has_room(qa_home) and volume_has_room(workspace)
