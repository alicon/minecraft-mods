"""Thin intermediate captures only after a public pass clears judgment."""

from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import stat
from time import time

from visual_review import FRAME, MARKERS, public_trial, validate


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


def mac_score(report, revision, root, cutoff):
    """Require the exact, single-trial receipt written by the standing Mac worker."""
    run = report.parent
    creative = root.name == 'creative'
    receipt = (run / 'creative-result.json' if creative else
               root.parent / 'results' / revision / f'{run.name}.json')
    if receipt.resolve() != receipt or not cold(receipt, cutoff):
        return None
    record = json.loads(receipt.read_bytes())
    if (not isinstance(record, dict) or record.get('revision') != revision or record.get('run_id') != run.name
            or not isinstance(record.get('segments'), dict) or len(record['segments']) != 1):
        return None
    completed = datetime.fromisoformat(record['finished_at'])
    segment, summary = next(iter(record['segments'].items()))
    if (completed.utcoffset() is None or completed.timestamp() >= cutoff
            or (record.get('scenario') if creative else segment) != run.parents[1].name
            or not isinstance(summary, dict) or summary.get('k') != 1 or summary.get('pass') != 1
            or summary.get('invalid') is not False or not isinstance(summary.get('runs'), list)
            or len(summary['runs']) != 1):
        return None
    score = summary['runs'][0]
    if isinstance(score, dict) and score.get('host') == 'mac' and score.get('report') == str(report):
        return score


def cleared(home, report, revision, released, cutoff, reviewed=False):
    linux = report.parent.name == 'reports'
    run = report.parent.parent if linux else report.parent
    root = run.parents[3]
    if (root not in (home / 'bench/creative', home / 'bench/runs')
            or not run.name.endswith('-standing-linux' if linux else '-standing-mac')
            or run.parents[2].name != revision or not re.fullmatch('[0-9a-f]{40}', revision)
            or root.resolve() != root or re.search('private|held-out|sealed', str(run.relative_to(root)), re.I)
            or not public_trial(root, report)):
        return False
    digest = hashlib.sha256(os.fsencode(report)).hexdigest()
    if linux:
        result = run / 'scored.json'
        if not cold(result, cutoff):
            return False
        score = json.loads(result.read_bytes())
        if (not isinstance(score, dict) or score.get('host') != 'linux' or score.get('job') not in released
                or score.get('revision') != revision or score.get('report') != 'reports/' + report.name
                or score.get('segment') != run.parents[1].name):
            return False
    else:
        # Mac also sends quick passes to the chief for review. Leave every frame until read.
        ack = home / 'chief-of-staff/standing-reviews' / digest
        if ack.resolve() != ack or not ack.is_file():
            return False
        score = mac_score(report, revision, root, cutoff)
        if not score:
            return False
    return f"seed-{score.get('seed')}" == run.parent.name and clean_pass(home, report, score, cutoff, reviewed)


def clean_pass(home, report, score, cutoff, reviewed=False):
    digest = hashlib.sha256(os.fsencode(report)).hexdigest()
    key = digest[:24]
    if not reviewed and ((home / 'tight-loop/claims' / (key + '.json')).exists()
                         or (report / 'visual-review.json').exists()):
        return False
    if any((report / name).exists() for name in ('mushroom-violations.jsonl', 'mushroom-violation.json',
            'saved-world', 'saved-world.restore.json', 'preserve', 'KEEP', 'violation-snapshots', 'native-frame-archive.json')):
        return False
    if not all(cold(report / name, cutoff) for name in (
            'contact-sheet.png', 'status', 'postmortem.json', 'actions.jsonl', 'playtest.log')):
        return False
    post = json.loads((report / 'postmortem.json').read_bytes())
    return (isinstance(post, dict)
            and score.get('outcome') == 'pass' and score.get('returncode') == 0 and score.get('timed_out') is False
            and post.get('run') == report.name
            and (post.get('findings') == [] or reviewed and isinstance(post.get('findings'), list))
            and post.get('contact_sheet') == 'contact-sheet.png' and intact(report / 'contact-sheet.png')
            and (report / 'status').read_text().strip() == 'finished'
            and 'Verification | The native game test passed.' in (report / 'playtest.log').read_text(errors='replace'))


def reviewed_evidence(home, report, row, cutoff):
    """Keep coaching runs until the claim is done and the chief and visual reviewer have both read them."""
    digest = hashlib.sha256(os.fsencode(report)).hexdigest()
    claim = home / 'tight-loop/claims' / (digest[:24] + '.json')
    ack = home / 'chief-of-staff/standing-reviews' / digest
    review = report / 'visual-review.json'
    sheet = home / 'tight-loop/sheets' / (report.suffix[1:] + '.png')
    documents = (claim, ack, review, sheet)
    if not all(p.resolve() == p and cold(p, cutoff) for p in documents) or not intact(sheet):
        return
    stamps = {p: p.lstat() for p in documents}
    job = json.loads(claim.read_bytes())
    if (not isinstance(job, dict) or job.get('claim') != digest[:24] or job.get('state') != 'done'
            or job.get('trial') != str(report) or job.get('evidence') != str(report) or job.get('sheet') != str(sheet)
            or job.get('revision') != row['revision'] or job.get('id') != row['id'] or row['id'] != report.suffix[1:]
            or not row['rung'] or job.get('rung') != row['rung']):
        return
    proof = validate(json.loads(review.read_bytes()), report)
    directory = report / 'progress-screenshots'
    cited = {n: hashlib.sha256((directory / n).read_bytes()).hexdigest() for n in proof['evidence_frames']}
    return stamps, cited


def reviewed_sample(report, frames, cited):
    # Preserve the sources of both 12-frame sheets, with and without a final native screenshot.
    names = [name for name, _ in frames]
    count = len(names)
    kept = set(names[:2] + names[-3:]) | set(cited)
    for i in range(12):
        kept.add(names[round(i * (count - 1) / 11)])
        kept.add(names[i * (count - 1) // 11])
        if i < 11:
            kept.add(names[i * count // 11])
    for path in report.glob('*.json'):
        if path.is_symlink():
            return []
        kept.update(re.findall(FRAME, path.read_text(errors='replace')))
    return sorted(kept) if kept.issubset(names) else []


def thin(report, cutoff, earlier=None, review=None):
    directory = report / 'progress-screenshots'
    if directory.resolve() != directory:
        return
    with os.scandir(directory) as files:
        frames = sorted((f.name, f.stat(follow_symlinks=False)) for f in files if re.fullmatch(FRAME, f.name))
    if len(frames) <= 3 or any(not stat.S_ISREG(s.st_mode) or s.st_mtime >= cutoff or s.st_nlink != 1
                               for _, s in frames):
        return
    keep = [frames[i][0] for i in (0, len(frames) // 2, -1)]
    if review:
        stamps, cited = review
        if any(hashlib.sha256((directory / name).read_bytes()).hexdigest() != digest
               for name, digest in cited.items()):
            return
        keep = reviewed_sample(report, frames, cited)
    if not keep or len(keep) >= len(frames) or not all(intact(directory / name) for name in keep):
        return
    digest = hashlib.sha256((report / 'contact-sheet.png').read_bytes()).hexdigest()
    if earlier and (digest != earlier.get('sheet_sha256') or [name for name, _ in frames] != earlier['kept']):
        return
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        if any(os.stat(name, dir_fd=fd, follow_symlinks=False) != info for name, info in frames):
            return
        if review and any(path.lstat() != info for path, info in stamps.items()):
            return
        for name, _ in frames:
            if name not in keep:
                os.unlink(name, dir_fd=fd)
    finally:
        os.close(fd)
    entry = dict(at=time(), original=len(frames), kept=keep, removed=len(frames) - len(keep),
                 bytes=sum(s.st_blocks * 512 for name, s in frames if name not in keep), sheet_sha256=digest)
    if review:
        entry['evidence'] = cited
    return entry


def trim_cleared_passes(home, limit, stop):
    """Use the judgment ledger, never a recursive scan of the Mac or an unscored job."""
    bench = home / 'bench'
    audit = bench / 'public-frame-retention.jsonl'
    if audit.is_symlink():
        return
    # Match the six-hour judgment window. Keep every claimed trial regardless of age.
    now = time()
    cutoff = now - 6 * 3600
    released, collected = set(), {}
    for row in rows(bench / 'linux-collected.jsonl'):
        if row.get('at', cutoff) >= cutoff or not isinstance(row.get('job'), str):
            continue
        if row.get('released') is True and row.get('files', 0) > 0:
            released.add(row['job'])
        elif isinstance(row.get('root'), str) and row['root'].startswith(str(home / 'releases') + '/'):
            collected[Path(row['root'])] = row['job']
    # Older passes kept larger samples. Only revisit a single, settled receipt
    # that explicitly records no evidence frames and still matches the report.
    done, earlier = set(), {}
    if audit.exists():
        for row in rows(audit):
            path = str(home / row['report'])
            if (path not in earlier and path not in done and row.get('evidence') == {}
                    and type(row.get('at')) in (int, float) and 0 < row['at'] < cutoff
                    and isinstance(row.get('kept'), list) and len(row['kept']) > 3):
                earlier[path] = row
            else:
                done.add(path)

    def retain(report, before=cutoff, review=None):
        with audit.open('a') as log:
            entry = thin(report, before, earlier.get(str(report)), review)
            if not entry:
                return 0
            entry['report'] = str(report.relative_to(home))
            log.write(json.dumps(entry) + '\n')
            done.add(str(report))
            return 1

    for row in rows(home / 'tight-loop/ledger.jsonl'):
        if limit <= 0:
            break
        if row.get('event') != 'trial' or row.get('status') != 'finished' or row.get('outcome') != 'pass':
            continue
        quick = row.get('reason') == 'quick pass' and row.get('why', True) is None
        reviewed = row.get('reason') in ('slow', 'sampled pass') and row.get('why') == row['reason']
        if not (quick or reviewed):
            continue
        try:
            # Coaching material stays intact for at least three days, including the review itself.
            before = cutoff if quick else now - 72 * 3600
            if row['trial'] in done or datetime.fromisoformat(row['completed_at']).timestamp() >= before:
                continue
            report = Path(row['trial'])
            if not cleared(home, report, row['revision'], released, before, reviewed):
                continue
            proof = None
            if reviewed:
                if row['trial'] in earlier:
                    continue
                proof = reviewed_evidence(home, report, row, before)
                if not proof:
                    continue
            if stop():
                return
            limit -= retain(report, before, proof)
        except (KeyError, ValueError, TypeError, IndexError, AttributeError, FileNotFoundError):
            continue

    # The release worker has a native verdict instead of a standing judgment.
    if not collected or limit <= 0:
        return
    collected = {p: key for p, key in collected.items() if key in released}
    finished = {Path(p).parent.parent for p in done if p.startswith(str(home / 'releases') + '/')}
    for job in collected:
        if limit <= 0:
            break
        if job in finished:
            continue
        try:
            report = cleared_release(home, job, collected, cutoff)
        except (OSError, ValueError, TypeError, AttributeError, IndexError, KeyError, RuntimeError):
            continue
        if report:
            if stop():
                return
            limit -= retain(report)


def release_proof(path, cutoff):
    if path.resolve() != path or not cold(path, cutoff):
        raise ValueError('missing or unsettled release proof')
    return json.loads(path.read_bytes())


def scored_release_pass(home, job, revision, collected, cutoff):
    score = release_proof(job / 'scored.json', cutoff)
    if (not isinstance(score, dict) or score.get('host') != 'linux' or score.get('origin') != 'assisted'
            or score.get('revision') != revision or not re.fullmatch('[0-9a-f]{40}', revision)
            or not collected.get(job) or score.get('job') != collected[job]
            or not re.fullmatch(r'reports/expedition-survival\.[a-zA-Z0-9_-]+', score['report'])):
        raise ValueError('unconfirmed native trial')
    report = job / score['report']
    scope = list(report.parents)[:len(report.relative_to(home / 'releases').parts)]
    if (report.resolve() != report or any((base / flag).exists() for base in (report, *scope) for flag in MARKERS)
            or not clean_pass(home, report, score, cutoff)):
        raise ValueError('protected release evidence')
    return report, score


def cleared_release(home, job, collected, cutoff):
    """Only a qualified main smoke or both clean arms of a completed public comparison."""
    relative = str(job.relative_to(home / 'releases'))
    smoke = re.fullmatch(r'main-qualification/([a-f0-9]{40})/linux-[a-zA-Z0-9_-]+/run', relative)
    if smoke:
        revision = smoke[1]
        status = release_proof(job.parents[1] / 'linux.json', cutoff)
        proof = job.parent / 'qualification.json'
        if status.get('state') != 'qualified' or status.get('revision') != revision or status.get('receipt') != str(proof):
            return
        receipt = release_proof(proof, cutoff)
        if receipt.get('source') != 'main' or receipt.get('target') != 'linux-java' or receipt.get('revision') != revision:
            return
        report, _ = scored_release_pass(home, job, revision, collected, cutoff)
        log = report / 'playtest.log'
        check = receipt['smoke']
        if (check.get('exit_code') == 0 and check.get('log') == str(log)
                and check.get('sha256') == hashlib.sha256(log.read_bytes()).hexdigest()):
            return report
        return

    arm = re.fullmatch(r'java-comparisons/[a-f0-9]{64}/([a-z0-9-]+)-(seed--?[0-9]+-[a-f0-9]{16})-(base|candidate)',
                       relative)
    if not arm or re.search('held|private|sealed|blind|holdout', arm[1]):
        return
    stage, fixture, side = arm.groups()
    work = job.parent
    plan = release_proof(work / 'plan.json', cutoff)
    summary = release_proof(work / 'summary.json', cutoff)[stage]
    if (plan.get('host') != 'linux' or not isinstance(plan['stages'], list) or stage not in plan['stages']
            or summary.get('complete') is not True or plan['base'] == plan['candidate']):
        return
    pairs = release_proof(work / (stage + '-pairs.json'), cutoff)
    pair, = (row for row in pairs if row['fixture'] == fixture)
    if (pair['base'] != 'pass' or pair['candidate'] != 'pass' or len(pairs) != summary['pairs']
            or not re.fullmatch('[0-9a-f]{64}', pair['fixture_sha256'])
            or not fixture.startswith(f"seed-{pair['seed']}-")):
        return
    selected = restore = None
    for name in ('base', 'candidate'):
        path = work / f'{stage}-{fixture}-{name}'
        report, score = scored_release_pass(home, path, plan[name], collected, cutoff)
        if (score.get('segment') != stage or score.get('seed') != pair['seed']
                or score.get('fixture') != fixture or score.get('fixture_sha256') != pair['fixture_sha256']):
            return
        if not re.fullmatch('[0-9a-f]{64}', score['restore_sha256']) or restore and score['restore_sha256'] != restore:
            return
        restore = score['restore_sha256']
        if side == name:
            selected = report
    return selected
