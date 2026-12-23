"""Offer closed public checkpoints for recurring native Creative replays."""

from collections import defaultdict
from contextlib import closing
from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import re
import sqlite3

from file_violations import filing_lock
from fixtures import read_json, sha256, write_json
from history import mac_report
from kb import public_creative_path, public_creative_report
from replay import STAGES, checkpoint_for, freeze_replay


DATABASE = Path('knowledge/knowledge.sqlite3')
CASES = Path('knowledge/creative-scenarios')
ARCHIVES = Path('knowledge/replay-fixtures/creative')
ADAPTER = 'java:category-replay'
SCENARIO = re.compile(r'creative-replay-[a-f0-9]{24}\Z')
PRIVATE_PARTS = {'held-out', 'heldout', 'sealed', 'private'}


@dataclass(frozen=True)
class ReplayCase:
    description: dict
    fixture: Path
    metadata: dict


def public_replay_path(path, root):
    path, root = path.absolute(), root.absolute()
    try:
        resolved = (path.resolve(), root.resolve())
    except (OSError, RuntimeError):
        return False
    for target, boundary in ((path, root), resolved):
        if not target.is_relative_to(boundary) or PRIVATE_PARTS.intersection(target.relative_to(boundary).parts):
            return False
    return public_creative_path(path)


def public_png(frame, report):
    if not public_replay_path(frame, report) or not frame.is_file():
        return False
    with frame.open('rb') as data:
        return data.read(8) == b'\x89PNG\r\n\x1a\n'


def public_native_report(home, report):
    if not public_replay_path(report, home / 'bench/runs') or not public_creative_report(report):
        return False
    trace = report / 'actions.jsonl'
    return (public_replay_path(trace, report) and trace.is_file() and trace.stat().st_size > 0
            and any(public_png(frame, report)
                    for folder in ('screenshots', 'progress-screenshots')
                    if public_replay_path(report / folder, report)
                    for frame in (report / folder).glob('*.png')))


def public_world(world, root):
    if not public_replay_path(world, root) or not world.is_dir():
        return False
    def failed(error):
        raise error
    try:
        for parent, dirs, files in os.walk(world, onerror=failed):
            if any(not public_replay_path(Path(parent) / name, world) for name in (*dirs, *files)):
                return False
    except OSError:
        return False
    return True


def public_checkpoint(home, manifest, world):
    root = home / 'bench/runs'
    return public_replay_path(manifest, root) and public_world(world, root)


def native_failures(home, db):
    grouped = defaultdict(list)
    # The index supplies completed report locations. Re-read the native verdict
    # because an earlier warning can differ from the actual terminal failure.
    rows = db.execute("""
        WITH candidates AS (
            SELECT category, revision, report FROM run
            WHERE source='bench' AND outcome IN ('fail-bot', 'fail-mushroom')
              AND finished_at IS NOT NULL AND report LIKE ?
        )
        SELECT DISTINCT revision, report FROM candidates
        WHERE category IN (SELECT category FROM candidates GROUP BY category HAVING COUNT(DISTINCT revision) >= 2)
        ORDER BY revision, report
    """, (str(home / 'bench/runs') + '/%',))
    for revision, name in rows:
        report = Path(name)
        if not public_native_report(home, report):
            continue
        native = mac_report(report)
        if (native and native.revision == revision and native.finished_at and native.segment in STAGES
                and native.outcome in ('fail-bot', 'fail-mushroom') and native.category):
            grouped[native.segment, native.category].append(native)
    for key, natives in grouped.items():
        if len({Path(run.report).resolve() for run in natives}) >= 2 and len({run.revision for run in natives}) >= 2:
            yield key, sorted(natives, key=lambda run: (run.finished_at, run.report))


def replay_case(home, scenario):
    if not isinstance(scenario, str) or not SCENARIO.fullmatch(scenario):
        return None
    home = home.resolve()
    file = home / CASES / scenario / 'replay.json'
    if not public_replay_path(file, home / CASES) or not file.is_file():
        return None
    record = read_json(file)
    if not isinstance(record, dict) or record.get('version') != 2 or not isinstance(record.get('fixture'), str):
        return None
    fixture = Path(record['fixture'])
    if (not all(public_replay_path(path, home / ARCHIVES) for path in
                (fixture, fixture / 'fixture.json', fixture / 'restore.json'))
            or not public_world(fixture / 'world', home / ARCHIVES)
            or sha256(fixture / 'fixture.json') != record['fixture_receipt_sha256']
            or sha256(fixture / 'restore.json') != record['restore_sha256']):
        raise ValueError(f'The frozen Creative checkpoint changed for {scenario}')
    metadata = read_json(fixture / 'fixture.json')
    if (not isinstance(metadata, dict) or not isinstance(metadata.get('source_report'), str)
            or not isinstance(metadata.get('source_manifest'), str)):
        raise ValueError(f'The frozen Creative checkpoint has invalid provenance for {scenario}')
    source = Path(metadata['source_report'])
    if (metadata.get('stage') not in STAGES or not public_native_report(home, source)
            or metadata.get('start') not in ('failure-save', 'preceding-checkpoint')
            or not public_replay_path(Path(metadata['source_manifest']), source)
            or metadata['restore_sha256'] != record['restore_sha256']):
        raise ValueError(f'The Creative checkpoint is not backed by a public native report: {scenario}')
    label = metadata['category']
    description = {'id': scenario, 'title': f'Creative replay: {label}'[:100],
                   'player_goal': 'Continue the saved Survival stage with the original Mushroom.',
                   'checks': [f'Check whether the same native failure recurs: {label}'[:480]],
                   'creative': {'failure_kind': label, 'capability': 'Saved Survival checkpoint'},
                   'lanes': {'Mac · Java': {'adapter': ADAPTER, 'variants': ['saved-checkpoint']}}}
    return ReplayCase(description, fixture, metadata)


def next_replay(home):
    """Reuse an unanswered case, or freeze one qualifying closed checkpoint."""
    home = home.resolve()
    database = home / DATABASE
    database_files = (database, database.with_name(database.name + '-wal'), database.with_name(database.name + '-shm'))
    if not all(public_replay_path(path, home) for path in database_files) or not database.is_file():
        return None
    lock = home / CASES / '.generate.lock'
    if not public_replay_path(lock, home):
        return None
    with filing_lock(lock):
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as db:
            completed = {row[0] for row in db.execute('SELECT scenario FROM creative_evidence')}
            for path in sorted((home / CASES).glob('creative-replay-*')):
                if path.name in completed:
                    continue
                try:
                    case = replay_case(home, path.name)
                except (OSError, ValueError, KeyError):
                    continue
                if case:
                    return case.description
            findings = list(native_failures(home, db))
        for (stage, kind), reports in sorted(findings, key=lambda item: (-len(item[1]), item[0])):
            key = hashlib.sha256(f'native-v2/{stage}/{kind}'.encode()).hexdigest()
            scenario = 'creative-replay-' + key[:24]
            manifest = home / CASES / scenario / 'replay.json'
            if scenario in completed or not public_replay_path(manifest, home) or manifest.is_file():
                continue
            def permitted(manifest, world):
                return public_checkpoint(home, manifest, world)
            sources = []
            for run in reports:
                checkpoint = checkpoint_for(Path(run.report), permitted=permitted)
                if checkpoint is not None and checkpoint[3]['campaign']['stage'] == stage:
                    sources.append((run.id, run.report))
            if not sources:
                continue
            if not public_replay_path(home / ARCHIVES / key, home):
                continue
            fixture = freeze_replay(home / ARCHIVES / key, kind, sources, permitted=permitted)
            if fixture is None or not public_replay_path(fixture / 'fixture.json', home / ARCHIVES):
                continue
            metadata = read_json(fixture / 'fixture.json')
            if not public_replay_path(fixture / 'restore.json', home / ARCHIVES):
                continue
            write_json(manifest, {
                'version': 2, 'fixture': str(fixture),
                'fixture_receipt_sha256': sha256(fixture / 'fixture.json'),
                'restore_sha256': metadata['restore_sha256'],
                'native_reports': [run.id for run in reports],
            })
            return replay_case(home, scenario).description
    return None
