"""On-demand public trial playback, using the same original PNGs as the reviewer."""
from collections import Counter
from contextlib import closing
import hashlib
import json
import time
from pathlib import Path
import re
import sqlite3

PROGRESS = re.compile(r'(?:95-deep-\d{4,8}|90-timeline-gameplay-\d{10})\.png')
FAILURE = re.compile(r'\d{4}_expedition-survival-failure\.png')
MAX_BYTES = 8 * 1024 * 1024


def reviewed_replay(home, claim):
    """Only the public Mac visual replay worker writes this attempt layout."""
    try:
        if not available(claim) or claim.stat().st_size > 65536:
            return None
        job = json.loads(claim.read_bytes())
        if not isinstance(job, dict) or job.get('state') != 'done' or job.get('why') != 'failed':
            return None
        report = Path(job['trial'])
        key = hashlib.sha256(str(report).encode()).hexdigest()[:24]
        if job.get('claim') != key or claim.name != key + '.json':
            return None
        root = home.resolve() / 'bench/runs'
        parts = report.relative_to(root).parts
        if (len(parts) != 5 or parts[0] != job.get('revision') or parts[1] != job.get('rung')
                or not re.fullmatch(r'[a-f0-9]{40}', parts[0])
                or not re.fullmatch(r'\d{8}T\d{6}\.\d{6}Z-visual-[a-z0-9-]+', parts[3])
                or not re.fullmatch(r'expedition-survival\.[a-zA-Z0-9_-]{1,80}', report.name)):
            return None
        return checked_report(root, report)
    except (OSError, ValueError, TypeError, KeyError, RuntimeError):
        return None


def reviewer_tags(home):
    """Count completed public diagnoses separately from server-observed tags."""
    counts = Counter()
    now = time.time()
    claims = home / 'tight-loop/claims'
    if claims.is_symlink() or claims.parent.is_symlink():
        return []
    for claim in claims.glob('*.json'):
        try:
            if claim.stat().st_mtime < now - 7 * 86400 or not available(claim) or claim.stat().st_size > 65536:
                continue
            job = json.loads(claim.read_bytes())
            if not isinstance(job, dict) or job.get('state') != 'done' or job.get('why') != 'failed':
                continue
            finished = job.get('finished_at')
            if type(finished) not in (int, float) or not now - 7 * 86400 <= finished <= now:
                continue
            raw = job.get('trial')
            report = indexed_report(home, raw)
            if not report or report.relative_to(home.resolve() / 'bench').parts[2] != job.get('rung'):
                continue
            key = hashlib.sha256(raw.encode()).hexdigest()[:24]
            if job.get('claim') != key or claim.name != key + '.json':
                continue
            # Most old reviews have no film diagnosis. Avoid opening every frame directory.
            note = report / 'postmortem.json'
            if not available(note) or b'"film_review"' not in note.read_bytes():
                continue
            if finding := (manifest(home, report.name, expected=report) or {}).get('cause'):
                counts[(job['rung'], finding['tag'])] += 1
        except (OSError, ValueError, TypeError, RuntimeError):
            continue
    return [dict(drill=drill, tag=tag, count=n) for (drill, tag), n in sorted(counts.items())]


def recent_replays(home):
    cutoff = time.time() - 86400
    for claim in (home / 'tight-loop/claims').glob('*.json'):
        try:
            if claim.stat().st_mtime >= cutoff and (report := reviewed_replay(home, claim)):
                yield report
        except OSError:
            continue


def public_report(home, run):
    if not isinstance(run, str) or not re.fullmatch(r'expedition-survival\.[a-zA-Z0-9_-]{1,80}', run):
        return None
    database = home / 'knowledge/knowledge.sqlite3'
    try:
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True, timeout=.2)) as db:
            rows = db.execute("SELECT report FROM run_postmortem WHERE report GLOB ? LIMIT 2",
                              ('*/' + run,)).fetchall()
        if not rows:
            audit = home / 'multiverse/audit.sqlite3'
            with closing(sqlite3.connect(audit.as_uri() + '?mode=ro', uri=True, timeout=.2)) as db:
                rows = db.execute("SELECT source FROM imports WHERE source GLOB ? LIMIT 2",
                                  ('*/' + run,)).fetchall()
            if len(rows) != 1:
                return None
            key = hashlib.sha256(rows[0][0].encode()).hexdigest()[:24]
            return (reviewed_replay(home, home / 'tight-loop/claims' / (key + '.json'))
                    or unscored_practice(home, rows[0][0]))
        return indexed_report(home, rows[0][0]) if len(rows) == 1 else None
    except (sqlite3.Error, OSError, ValueError, RuntimeError, TypeError):
        return None


def unscored_practice(home, raw):
    """lHZYY4: a later bridge failure excluded a recorded death from scored metrics."""
    report = indexed_report(home, raw)
    base = home.resolve() / 'bench'
    if not report or not report.is_relative_to(base / 'runs'):
        return None
    revision, segment, _, attempt, *_ = report.relative_to(base / 'runs').parts
    match = re.fullmatch(r'\d{8}T\d{6}\.\d{6}Z-standing-(mac|linux)', attempt)
    if not match or not re.fullmatch(r'[0-9a-f]{40}', revision):
        return None
    receipt = base / 'results' / revision / (attempt + '.json')
    status = report / 'status'
    try:
        if (not available(receipt) or receipt.resolve(strict=True) != receipt or not available(status)
                or status.read_bytes().strip() != b'failed'):
            return None
        data = json.loads(receipt.read_bytes())
        if (not isinstance(data, dict) or data.get('revision') != revision or data.get('run_id') != attempt
                or data.get('standing_backlog') != 'prepared-practice' or data.get('scope') is not None
                or not data.get('finished_at')):
            return None
        for trial in data['segments'][segment]['runs']:
            if (isinstance(trial, dict) and trial.get('outcome') == 'fail-harness'
                    and trial.get('host') == match[1] and trial.get('report') == raw):
                return report
    except (OSError, ValueError, KeyError, TypeError, RuntimeError):
        return None
    return None


def indexed_report(home, raw):
    """Apply the same public path and privacy rules at import and playback."""
    bench = home.resolve() / 'bench'
    if not isinstance(raw, str):
        return None
    report = Path(raw)
    # macOS can spell the QA home through /var. Never resolve a link below that root.
    if report.is_relative_to(home):
        report = home.resolve() / report.relative_to(home)
    if bench.is_symlink() or not re.fullmatch(r'expedition-survival\.[a-zA-Z0-9_-]{1,80}', report.name):
        return None
    creative = bench / 'creative'
    if report.is_relative_to(creative):
        parts = report.relative_to(creative).parts
        if (len(parts) not in (5, 6) or not re.fullmatch(r'[0-9a-f]{40}', parts[0])
                or not re.fullmatch(r'seed--?\d+', parts[2])
                or not re.fullmatch(r'\d{8}T\d{6}\.\d{6}Z-standing-' + ('mac' if len(parts) == 5 else 'linux'), parts[3])):
            return None
        return checked_report(creative, report)
    return checked_report(bench / 'runs', report)


def checked_report(root, report):
    try:
        if root.is_symlink():
            return None
        relative = report.relative_to(root)
        parts = relative.parts
        linux = (len(parts) == 6 and parts[4] == 'reports'
                 and (parts[3].endswith('-standing-linux') or re.fullmatch(r'\d{8}T\d{6}\.\d{6}Z', parts[3])))
        if (len(parts) != 5 and not linux) or 'held-out' in parts or '..' in parts:
            return None
        if report.resolve(strict=True) != root.resolve() / relative:
            return None
        for directory in [report, *list(report.parents)[:len(parts)]]:
            if any((directory / flag).exists() for flag in ('.mushroom-private-benchmark', '.mushroom-text-only')):
                return None
        return report
    except (sqlite3.Error, OSError, ValueError, RuntimeError, TypeError):
        return None


def available(path):
    return (not path.parent.is_symlink() and not path.is_symlink() and path.is_file()
            and 0 < path.stat().st_size <= MAX_BYTES)


def reviewed_cause(report, frames, notes, coaching_tag):
    path = report / 'postmortem.json'
    try:
        if not available(path):
            return None
        record = json.loads(path.read_bytes())
        if not isinstance(record, dict) or record.get('run') != report.name:
            return None
        item = record.get('film_review')
        if not isinstance(item, dict):
            return None
        name, cause, tag = item.get('first_frame'), item.get('cause'), item.get('tag')
        if (not isinstance(name, str) or name not in frames or not PROGRESS.fullmatch(name)
                or not isinstance(tag, str) or len(tag) > 64 or not re.fullmatch(r'[a-z][a-z0-9]*(?:-[a-z0-9]+)*', tag)
                or not isinstance(cause, str) or not cause.strip() or len(cause.splitlines()) != 1):
            return None
        # Independent findings carry their own confidence and frame citation.
        # Older notes need a matching coaching review to establish the source.
        if 'confidence' in item:
            confidence = item['confidence']
            if type(confidence) not in (int, float) or not 0 <= confidence <= 1:
                return None
        elif not name.startswith('95-deep-') or name not in notes or tag != coaching_tag:
            return None
        result = dict(first_frame=name, cause=cause[:500], tag=tag[:100])
        seconds = item.get('seconds_from_first_frame')
        if type(seconds) in (int, float) and 0 <= seconds < 86400:
            result['seconds_from_first_frame'] = seconds
        return result
    except (OSError, ValueError, RecursionError):
        return None


def manifest(home, run, *, expected=None):
    report = public_report(home, run)
    if not report or (expected is not None and report != expected):
        return None
    try:
        folder = report / 'progress-screenshots'
        if folder.is_symlink() or not folder.is_dir():
            return None
        names = [p.name for p in folder.iterdir() if PROGRESS.fullmatch(p.name) and available(p)]
        frames = sorted((n for n in names if n.startswith('95-')), key=lambda n: int(n[8:-4])) or sorted(names)
        if not frames:
            return None
        shots = report / 'screenshots'
        if shots.is_dir() and not shots.is_symlink():
            frames.extend(sorted(p.name for p in shots.iterdir() if FAILURE.fullmatch(p.name) and available(p)))
        stamps = [(folder if PROGRESS.fullmatch(name) else shots).joinpath(name).stat().st_mtime
                  for name in frames]
        # File times are approximate, and some collected archives reset all of them.
        elapsed = [round(t - stamps[0]) for t in stamps] if (stamps == sorted(stamps)
                   and 0 < stamps[-1] - stamps[0] < 86400) else []
        notes = {}
        coaching_tag = None
        review = report / 'visual-review.json'
        if available(review) and review.stat().st_size < 16384:
            try:
                data = json.loads(review.read_bytes())
            except (ValueError, OSError):
                data = None
            if isinstance(data, dict) and isinstance(data.get('rule'), str) and isinstance(data.get('evidence_frames'), list):
                coaching_tag = data.get('class')
                notes = {name: data['rule'][:500] for name in data['evidence_frames'][:12]
                         if isinstance(name, str) and name in frames}
        result = {'frames': frames, 'notes': notes, 'elapsed': elapsed}
        if cause := reviewed_cause(report, frames, notes, coaching_tag):
            result['cause'] = cause
        return result
    except (OSError, ValueError):
        return None


def frame(home, run, name):
    folder = 'progress-screenshots' if PROGRESS.fullmatch(name) else 'screenshots' if FAILURE.fullmatch(name) else None
    if not folder or not (report := public_report(home, run)):
        return None
    path = report / folder / name
    try:
        if available(path):
            with path.open('rb') as handle:
                pixels = handle.read(MAX_BYTES + 1)
            if len(pixels) <= MAX_BYTES and pixels.startswith(b'\x89PNG\r\n\x1a\n'):
                return pixels
    except OSError:
        pass
    return None
