"""Grow the creative suite from repeated native failures and live verdicts."""

from __future__ import annotations

from contextlib import closing
from dataclasses import dataclass, field
import hashlib
from pathlib import Path
import sqlite3
import sys

from file_violations import filing_lock
from fixtures import read_json, sha256, write_json
from fix_attempts import ARCHITECTURE_LABEL
from replay import STAGES, freeze_replay, replay_metadata

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-multiverse'))
from creative_catalog import MAC_JAVA, REPLAY_ADAPTER, REPLAY_CATALOG, generated_case  # noqa: E402


DATABASE = Path('knowledge/knowledge.sqlite3')


@dataclass
class RepeatEvidence:
    priority: int
    fixture: str | None = None
    revisions: set = field(default_factory=set)
    reports: dict = field(default_factory=dict)

    def add(self, revision, run, report):
        self.revisions.add(revision)
        self.reports.setdefault(report, run)


def eligible_report(home, name):
    report = Path(name).resolve()
    if (not report.is_relative_to(home) or not report.name.startswith('expedition-survival.')
            or report.name.startswith('expedition-survival.win-') or not (report / 'game.log').is_file()):
        return False
    return not any(part in ('held-out', 'heldout') for part in report.relative_to(home).parts) and not any(
        (path / '.mushroom-private-benchmark').is_file() for path in (report, *report.parents) if path.is_relative_to(home)
    )


def candidates(home):
    with closing(sqlite3.connect((home / DATABASE).as_uri() + '?mode=ro', uri=True)) as db:
        native = db.execute('''SELECT c.key, c.kind, c.status, c.replay_fixture, r.revision, r.id, r.report
            FROM category c JOIN run r ON r.category=c.key
            WHERE (r.source='bench' OR c.status=?) AND r.report IS NOT NULL AND length(r.revision)=40
              AND r.finished_at IS NOT NULL AND r.outcome IN ('fail-bot', 'fail-mushroom')
            ORDER BY r.finished_at DESC, r.id''', (ARCHITECTURE_LABEL,)).fetchall()
        observer = db.execute('''SELECT DISTINCT w.kind, w.revision, w.run, r.report
            FROM wtf w JOIN run r ON r.revision=w.revision AND
                (r.report=w.run OR (instr(w.run, '/')=0 AND substr(r.report, -length(w.run)-1)='/' || w.run))
            WHERE w.purpose='live' AND w.score>=2 AND length(w.revision)=40 AND r.finished_at IS NOT NULL
              AND r.source<>'creative' ORDER BY w.kind, w.revision, w.run''').fetchall()
    grouped = {}
    for key, kind, status, fixture, revision, run, report in native:
        if eligible_report(home, report):
            priority = 0 if status == ARCHITECTURE_LABEL else {'mushroom': 2}.get(kind, 3)
            grouped.setdefault(key, RepeatEvidence(priority, fixture)).add(revision, run, report)
    for kind, revision, run, report in observer:
        if eligible_report(home, report):
            grouped.setdefault(f'wtf:{kind}', RepeatEvidence(1)).add(revision, run, report)
    for key, evidence in sorted(grouped.items(), key=lambda entry: (entry[1].priority, -len(entry[1].reports), entry[0])):
        if len(evidence.reports) >= 2 and (evidence.priority == 0 or len(evidence.revisions) >= 2):
            yield key, evidence


def generate(home):
    """Add one newly supported replay per convergence check, preserving prior cases."""
    home = home.resolve()
    root = home / REPLAY_CATALOG
    with filing_lock(root / '.generate.lock'):
        for key, evidence in candidates(home):
            identity = 'creative-replay-' + hashlib.sha256(key.encode()).hexdigest()[:24]
            target = root / identity
            if generated_case(home, identity) is not None:
                continue
            fixture = Path(evidence.fixture).resolve() if evidence.fixture else None
            archive_root = home / 'knowledge/replay-fixtures'
            if fixture is None or not fixture.is_relative_to(archive_root) or not (fixture / 'world').is_dir():
                fixture = freeze_replay(archive_root / 'creative', key,
                                        [(run, report) for report, run in evidence.reports.items()])
            if fixture is None:
                continue
            metadata = replay_metadata(fixture)
            if (metadata['category'] != key or metadata['stage'] not in STAGES | {'feeding'}
                    or not eligible_report(home, metadata['source_report'])
                    or not (fixture / 'restore.json').is_file() or not metadata.get('sha256_of_tar')):
                continue
            label = ' '.join(key.split())
            write_json(target / 'replay.json', {
                'fixture': str(fixture), 'fixture_receipt_sha256': sha256(fixture / 'fixture.json'),
                'source_run': metadata['source_run'], 'distinct_runs': len(evidence.reports),
                'distinct_revisions': len(evidence.revisions),
            })
            write_json(target / 'scenario.json', {
                'id': identity, 'title': f'Replay: {label}'[:100], 'suite': 'creative',
                'player_goal': 'Continue the saved Survival scenario with the original Mushroom.',
                'checks': [f'Check whether the same failure recurs: {label}'[:480]],
                'creative': {'failure_kind': label, 'capability': 'Saved Survival failure replay'},
                'variations': [{'id': 'saved-checkpoint', 'terrain': 'saved Survival checkpoint'}],
                'lanes': {MAC_JAVA: {'adapter': REPLAY_ADAPTER, 'variants': ['saved-checkpoint']}},
            })
            return identity
    return None


def fixture_for(home, scenario):
    if generated_case(home, scenario) is None:
        raise ValueError('No generated creative case for that ID')
    record = read_json(home / REPLAY_CATALOG / scenario / 'replay.json')
    fixture = Path(record['fixture']).resolve()
    if (not fixture.is_relative_to(home / 'knowledge/replay-fixtures')
            or sha256(fixture / 'fixture.json') != record['fixture_receipt_sha256']):
        raise ValueError(f'The original fixture receipt has changed for {scenario}')
    return fixture, replay_metadata(fixture)
