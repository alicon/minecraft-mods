"""Validate archived native replay passes for the tight-loop plateau ledger."""
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import re

from visual_review import MARKERS, SLUG, public_trial

VERIFY = re.compile(r'^\[([^\]]+)\] Verification \| The native game test passed\.$', re.M)
START = re.compile(r'^\[([^\]]+)\] Run \| Started the Survival controller\.', re.M)
FIXTURE = re.compile(r'seed-(-?[0-9]+)-[a-f0-9]{16}')
REVISION = re.compile(r'[a-f0-9]{40}')


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def completed_time(row):
    try:
        value = row.get('completed_at') or row['at']
        if value.endswith('Z'):
            value = value[:-1] + '+00:00'
        return datetime.fromisoformat(value).timestamp()
    except (AttributeError, KeyError, TypeError, ValueError, OverflowError):
        return 0


def public_path(root, path):
    if root.is_symlink() or not path.is_relative_to(root) or path.resolve() != root.resolve() / path.relative_to(root):
        return False
    folders = (path, *(p for p in path.parents if p.is_relative_to(root)))
    return all(p.name != 'held-out' and not any((p / marker).exists() for marker in MARKERS) for p in folders)


def public_fixture(home, rung, fixture, seed):
    root = home / 'bench/ladders'
    for path in root.glob(f'*/v*/practice/{rung}/{fixture}/fixture.json'):
        manifest = read_json(path)
        tag = sha256((manifest['restore_sha256'] + manifest['sha256_of_tar']).encode()).hexdigest()[:16]
        if (public_path(root, path) and manifest.get('origin') == 'assisted'
                and fixture == f'seed-{seed}-{tag}' and manifest.get('seed') == seed
                and manifest.get('cohort') not in ('sealed', 'held-out')):
            yield path, manifest


def restore_identity(path):
    data = read_json(path)
    data.pop('source', None)  # The same save has a different extraction path for each client.
    return data


def native_receipt(home, evidence, archive, data, markers):
    report = Path(data['report'])
    revision = data['revision']
    if (not REVISION.fullmatch(revision) or not public_path(evidence, report)
            or not report.is_relative_to(archive.parent) or not report.name.startswith('expedition-survival.')):
        return None
    status = (report / 'status').read_text().strip()
    source = (report / 'source-build.txt').read_text().splitlines()
    if status != 'finished' or not source or source[0] != f'Revision {revision}':
        return None
    playtest = (report / 'playtest.log').read_text(errors='replace')
    verification = VERIFY.search(playtest)
    if not verification:
        return None

    source_trial = None
    if data.get('host') == 'linux':
        root = report.parent.parent
        score = read_json(root / 'scored.json')
        request = read_json(root / 'request.json')
        fields = ('revision', 'segment', 'seed', 'fixture', 'fixture_sha256', 'restore_sha256')
        if (score.get('host') != 'linux' or score['outcome'] != 'pass' or score['returncode'] != 0
                or score['timed_out'] or root / score['report'] != report
                or any(score[key] != request[key] for key in fields)
                or request['revision'] != revision or request['fixture'] != data['fixture']
                or request['environment'].get('MUSHROOM_EXPEDITION_PRIVATE_RUN') == '1'):
            return None
        host, rung, fixture, seed = 'linux', score['segment'], score['fixture'], score['seed']
        started_at = score['started_at']
    else:
        # Historical Mac feature replays link the standing dispatch of the original failure.
        stamp = data['source_receipt']
        if not re.fullmatch(r'[0-9]{8}T[0-9]{6}(?:\.[0-9]+)?Z', stamp) or data['outcome'] != 'pass':
            return None
        source = read_json(evidence / 'deep-dive-mode-191' / f'{stamp}.complete.json')
        launch = read_json(report.parent / 'launch.json')
        if source['rung'] != data['rung'] or launch['revision'] != revision:
            return None
        host, rung, fixture, seed = 'mac', data['rung'], source['fixture'], launch['seed']
        source_trial = source['report']
        start = START.search(playtest)
        started_at = start[1] if start else None
    if not re.fullmatch(SLUG, rung) or not (match := FIXTURE.fullmatch(fixture)) or int(match[1]) != seed:
        return None
    marker = markers.get(rung)
    if not marker or f'Benchmark native | {marker}' not in playtest.splitlines():
        return None
    fixtures = public_fixture(home, rung, fixture, seed)
    if host == 'linux':
        if not any(manifest['sha256_of_tar'] == score['fixture_sha256']
                   and manifest['restore_sha256'] == score['restore_sha256'] for _, manifest in fixtures):
            return None
    else:
        restored = restore_identity(report.parent / 'restore.json')
        if not any(restore_identity(path.with_name('restore.json')) == restored for path, _ in fixtures):
            return None
    return dict(report=str(report), host=host, rung=rung, fixture=fixture, revision=revision,
                completed_at=verification[1], started_at=started_at, source_trial=source_trial)


def discover_replays(home, runs, rows, failed_statuses):
    """Yield each public replay once. Keep the original trial and replay as separate events."""
    originals = {}
    existing = {row.get('report') for row in rows if row.get('event') == 'native-replay-pass'}
    for row in rows:
        if row.get('event') != 'trial' or row.get('status') not in failed_statuses:
            continue
        trial = Path(row['trial'])
        if trial.is_relative_to(runs) and len(trial.relative_to(runs).parts) == 5:
            revision, rung, fixture, _, _ = trial.relative_to(runs).parts
            if FIXTURE.fullmatch(fixture) and row.get('rung') == rung and row.get('revision') == revision:
                originals.setdefault((rung, fixture), []).append(row)
    evidence = home / 'feature-evidence'
    if not originals or not evidence.is_dir():
        return
    catalog = Path(__file__).with_name('ladders-v3.json')
    if not catalog.is_file():
        catalog = Path(__file__).resolve().parents[1] / 'mushroom-bench/ladders-v3.json'
    markers = {row['id']: row.get('native_marker') for row in read_json(catalog)['rungs']}
    pins = {}
    for host in ('mac', 'linux'):
        try:
            pins[host] = read_json(home / 'releases' / f'production-{host}-java.json')
        except (OSError, ValueError):
            pins[host] = {}
    for archive in sorted(path for pattern in ('*/complete.json', '*/*/complete.json', '*/*/*/complete.json')
                          for path in evidence.glob(pattern)):
        try:
            if archive.is_symlink() or not public_path(evidence, archive.parent):
                continue
            data = read_json(archive)
            if data.get('report') in existing:
                continue
            entry = native_receipt(home, evidence, archive, data, markers)
            if not entry:
                continue
            completed = completed_time(entry)
            source_trial = entry.pop('source_trial')
            candidates = originals.get((entry['rung'], entry['fixture']), ())
            original = max((row for row in candidates if 0 < completed_time(row) < completed
                            and (not source_trial or row['trial'] == source_trial)
                            and public_trial(runs, Path(row['trial']))), key=completed_time, default=None)
            if original is None:
                continue
            pin = pins[entry['host']]
            promoted_at = completed_time(pin)
            started_at = completed_time({'at': entry.pop('started_at')})
            on_pin = entry['revision'] == pin.get('revision') and 0 < promoted_at <= started_at
            existing.add(entry['report'])
            yield dict(event='native-replay-pass', original_trial=original['trial'],
                       original_revision=original['revision'], production_pin=pin.get('revision'),
                       production_verified=on_pin, **entry)
        except (OSError, KeyError, ValueError, TypeError, AttributeError, RuntimeError):
            # Several archive producers share this directory. Only accept complete native receipts.
            continue
