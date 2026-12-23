"""Let Linux delete job reports the Mac already holds, after checking every file's SHA-256.

The Mac collects each scored Linux job (everything but scratch) into its run folder, and record() notes it in
QA_HOME/bench/linux-collected.jsonl. Private trial roots go in a separate owner-only index
beside a .mushroom-private-benchmark marker. After every collection, release_due() takes the oldest unreleased jobs
collected more than RELEASE_AFTER_SECONDS ago (Linux's sleep and triage read reports in that window), sends Linux
a digest per report file, and Linux deletes only the files whose bytes match (linux_job.py release). The collector
periodically recovers scores written before an interrupted index update. A failure never affects the trial.

  linux_release.py backfill   note jobs collected before this existed (scans run folders for linux-job.json)
  linux_release.py release    release everything due now
"""
import argparse
from contextlib import suppress
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
import time

from worker import LinuxBenchmark

RELEASE_AFTER_SECONDS = 3 * 3600
BATCH = 20
INDEX_RECOVERY_SECONDS = 3600


def ledger(bench):
    return bench / 'linux-collected.jsonl'


def private_ledger(bench):
    return bench / '.linux-private' / 'linux-collected.jsonl'


def private_root(root, request):
    if not isinstance(request, dict) or not isinstance(request.get('environment', {}), dict):
        return True
    return ('held-out' in root.parts or request.get('environment', {}).get('MUSHROOM_EXPEDITION_PRIVATE_RUN') == '1'
            or any((parent / flag).exists() for parent in (root, *root.parents)
                   for flag in ('.mushroom-private-benchmark', '.mushroom-text-only')))


def append_row(path, row):
    # Older collectors may already have placed held-out paths in the ordinary ledger.
    # Keep both files owner-only, including when another collector created one first.
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid():
            raise OSError('Expected an owned collection index')
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'a', closefd=False) as log:
            log.write(json.dumps(row) + '\n')
    finally:
        os.close(fd)


def note(bench, row, private):
    if private:
        path = private_ledger(bench)
        path.parent.mkdir(mode=0o700, exist_ok=True)
        info = path.parent.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise OSError('Expected a private collection directory')
        marker = path.parent / '.mushroom-private-benchmark'
        os.close(os.open(marker, os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_WRONLY, 0o600))
    else:
        path = ledger(bench)
    append_row(path, row)


def record(bench, job_id, root, *, request=None):
    with suppress(OSError):
        note(bench, {'job': job_id, 'root': str(root), 'at': time.time()}, private_root(root, request or {}))


def entries(bench):
    for path in (private_ledger(bench), ledger(bench)):
        if path.parent.is_symlink() or path.is_symlink():
            continue
        with suppress(OSError):
            for line in path.read_text().splitlines():
                with suppress(ValueError):
                    row = json.loads(line)
                    if isinstance(row, dict) and isinstance(row.get('job'), str) and row['job']:
                        yield row, path == private_ledger(bench)


def pending(bench, now_seconds=None):
    """Collected jobs not yet released, oldest first, that are due."""
    due, released = {}, set()
    for row, private in entries(bench):
        if row.get('released'):
            released.add(row['job'])
        elif row.get('root'):
            due.setdefault(row['job'], {**row, 'private': private})
    cutoff = (now_seconds or time.time()) - RELEASE_AFTER_SECONDS
    return sorted((row for job, row in due.items() if job not in released and row.get('at', 0) <= cutoff),
                  key=lambda row: row['at'])


def digests(root):
    """report path relative to the job -> SHA-256, for every regular file the Mac holds under reports/."""
    out = {}
    for path in sorted((root / 'reports').rglob('*')):
        if path.is_file() and not path.is_symlink():
            state = hashlib.sha256()
            with path.open('rb') as source:
                while chunk := source.read(1024 * 1024):
                    state.update(chunk)
            out[str(path.relative_to(root))] = state.hexdigest()
    return out


def release_due(worker, bench, batch=BATCH):
    with (bench / 'linux-release.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return []  # another collector is already releasing
        marker = bench / 'linux-collection-recovery'
        if not marker.exists() or time.time() - marker.stat().st_mtime >= INDEX_RECOVERY_SECONDS:
            backfill(bench, retention_roots(bench))
            marker.touch()
        results = []
        for row in pending(bench)[:batch]:
            root = Path(row['root'])
            files = digests(root) if root.is_dir() else {}
            if not files:
                outcome = {'job': row['job'], 'files': 0, 'bytes': 0, 'reason': 'no Mac copy'}
            else:
                outcome = worker.worker('release', row['job'], inputs=files, timeout=300)
            if outcome.get('reason') == 'too recent':
                continue
            note(bench, {'job': row['job'], 'released': True, 'at': time.time(), **outcome}, row['private'])
            results.append(outcome)
        return results


def retention_roots(bench):
    home = bench.parent
    return (bench, home / 'feature-evidence', home / 'releases/main-qualification', home / 'knowledge/replays')


def job_identities(runs_roots):
    for root in runs_roots:
        for path, directories, files in os.walk(root):
            if 'linux-job.json' in files:
                yield Path(path) / 'linux-job.json'
                directories.clear()  # Reports and disposable worlds belong to this job.
            elif '.git' in files or '.git' in directories:
                directories.clear()  # Source worktrees are not native job archives.


def backfill(bench, runs_roots):
    known = {row['job'] for row, _ in entries(bench)}
    added = 0
    for identity in job_identities(runs_roots):
        with suppress(OSError, TypeError, ValueError, KeyError):
            data = json.loads(identity.read_text())
            job = data['job']
            if job not in known:
                score = identity.with_name('scored.json')
                if json.loads(score.read_text())['job'] != job:
                    continue
                note(bench, {'job': job, 'root': str(identity.parent), 'at': score.stat().st_mtime},
                     private_root(identity.parent, data.get('request', {})))
                known.add(job)
                added += 1
    return added


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('operation', choices=('backfill', 'release'))
    parser.add_argument('--qa-home', type=Path, default=Path.home() / 'Library/Application Support/MushroomQA')
    parser.add_argument('--batch', type=int, default=200)
    args = parser.parse_args()
    bench = args.qa_home / 'bench'
    if args.operation == 'backfill':
        print(f'noted {backfill(bench, retention_roots(bench))} collected Linux jobs')
        return 0
    worker = LinuxBenchmark(json.loads((args.qa_home / 'dads-beast/pool-config.json').read_text())['linux_benchmark'])
    total = files = 0
    while results := release_due(worker, bench, args.batch):
        total += sum(result.get('bytes', 0) for result in results)
        files += sum(result.get('files', 0) for result in results)
        print(f'released {files} files, {total / 1024 ** 3:.2f} GiB so far', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
