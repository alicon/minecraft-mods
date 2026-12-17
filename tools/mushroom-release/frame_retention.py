"""Thin intermediate captures only after a public standing pass clears judgment."""

from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import stat
from time import time

from visual_review import FRAME, public_trial


def rows(path):
    with path.open('rb') as ledger:
        for line in ledger:
            if not line.endswith(b'\n'):
                break
            row = json.loads(line)
            if isinstance(row, dict):
                yield row


def intact(path):
    with path.open('rb') as image:
        if path.stat().st_size < 1024 or image.read(8) != b'\x89PNG\r\n\x1a\n':
            return False
        image.seek(-12, os.SEEK_END)
        return image.read() == bytes.fromhex('0000000049454e44ae426082')


def cold(path, cutoff):
    info = path.lstat()
    return stat.S_ISREG(info.st_mode) and info.st_mtime < cutoff and info.st_nlink == 1


def cleared(home, report, revision, released, cutoff):
    run = report.parent.parent
    root = run.parents[3]
    if (root not in (home / 'bench/creative', home / 'bench/runs') or report.parent.name != 'reports'
            or not run.name.endswith('-standing-linux') or run.parents[2].name != revision
            or not re.fullmatch('[0-9a-f]{40}', revision) or root.resolve() != root
            or re.search('private|held-out|sealed', str(run.relative_to(root)), re.I)
            or not public_trial(root, report)):
        return False
    key = hashlib.sha256(os.fsencode(report)).hexdigest()[:24]
    if (home / 'tight-loop/claims' / (key + '.json')).exists() or any(
            (report / name).exists() for name in ('visual-review.json', 'mushroom-violations.jsonl',
            'mushroom-violation.json', 'saved-world', 'saved-world.restore.json', 'preserve', 'KEEP')):
        return False
    result = run / 'scored.json'
    if not cold(result, cutoff) or not all(cold(report / name, cutoff) for name in (
            'contact-sheet.png', 'status', 'postmortem.json', 'actions.jsonl', 'playtest.log')):
        return False
    score = json.loads(result.read_bytes())
    post = json.loads((report / 'postmortem.json').read_bytes())
    return (isinstance(score, dict) and isinstance(post, dict)
            and score.get('host') == 'linux' and score.get('job') in released
            and score.get('revision') == revision and score.get('report') == 'reports/' + report.name
            and score.get('segment') == run.parents[1].name and f"seed-{score.get('seed')}" == run.parent.name
            and score.get('outcome') == 'pass' and score.get('returncode') == 0 and score.get('timed_out') is False
            and post.get('run') == report.name and post.get('findings') == []
            and post.get('contact_sheet') == 'contact-sheet.png' and intact(report / 'contact-sheet.png')
            and (report / 'status').read_text().strip() == 'finished'
            and 'Verification | The native game test passed.' in (report / 'playtest.log').read_text(errors='replace'))


def thin(report, cutoff):
    directory = report / 'progress-screenshots'
    if directory.resolve() != directory:
        return
    with os.scandir(directory) as files:
        frames = sorted((f.name, f.stat(follow_symlinks=False)) for f in files if re.fullmatch(FRAME, f.name))
    if len(frames) <= 3 or any(not stat.S_ISREG(s.st_mode) or s.st_mtime >= cutoff or s.st_nlink != 1
                               for _, s in frames):
        return
    keep = [frames[i][0] for i in (0, len(frames) // 2, -1)]
    if not all(intact(directory / name) for name in keep):
        return
    digest = hashlib.sha256((report / 'contact-sheet.png').read_bytes()).hexdigest()
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        if any(os.stat(name, dir_fd=fd, follow_symlinks=False) != info for name, info in frames):
            return
        for name, _ in frames:
            if name not in keep:
                os.unlink(name, dir_fd=fd)
    finally:
        os.close(fd)
    return dict(at=time(), original=len(frames), kept=keep, removed=len(frames) - len(keep),
                bytes=sum(s.st_blocks * 512 for name, s in frames if name not in keep), sheet_sha256=digest)


def trim_cleared_passes(home, limit, stop):
    """Use the judgment ledger, never a recursive scan of the Mac or an unscored job."""
    bench = home / 'bench'
    audit = bench / 'public-frame-retention.jsonl'
    if audit.is_symlink():
        return
    cutoff = time() - 86400
    released = {r['job'] for r in rows(bench / 'linux-collected.jsonl')
                if r.get('released') is True and r.get('files', 0) > 0 and r.get('at', cutoff) < cutoff}
    done = {str(home / r['report']) for r in rows(audit)} if audit.exists() else set()
    for row in rows(home / 'tight-loop/ledger.jsonl'):
        if limit <= 0:
            break
        if (row.get('event') != 'trial' or row.get('status') != 'finished' or row.get('outcome') != 'pass'
                or row.get('reason') != 'quick pass' or row.get('why', True) is not None):
            continue
        try:
            if row['trial'] in done or datetime.fromisoformat(row['completed_at']).timestamp() >= cutoff:
                continue
            report = Path(row['trial'])
            if not cleared(home, report, row['revision'], released, cutoff):
                continue
            if stop():
                break
            with audit.open('a') as log:
                entry = thin(report, cutoff)
                if entry:
                    entry['report'] = str(report.relative_to(home))
                    log.write(json.dumps(entry) + '\n')
                    done.add(str(report))
                    limit -= 1
        except (KeyError, ValueError, TypeError, IndexError, FileNotFoundError):
            continue
