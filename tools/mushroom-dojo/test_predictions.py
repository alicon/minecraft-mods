import json
from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

for folder in ('mushroom-watcher', 'mushroom-bench'):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / folder))

import cortisol
import curriculum
import postmortem
import sleep


class PredictionTest(unittest.TestCase):
    def test_recommendation_checks_report_privacy_before_opening_or_voting(self):
        now = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp, sqlite3.connect(':memory:') as db:
            home = Path(temp).resolve()
            root = home / 'Library/Application Support/MushroomQA/bench/runs'
            public = root / 'seed-1' / 'trial'
            private = root / 'seed-2' / 'trial'
            text_only = root / 'seed-3' / 'trial'
            held_out = root / 'held-out' / 'seed-4' / 'trial'
            outside = home / 'other' / 'seed-5' / 'trial'
            linked = root / 'seed-6' / 'trial'
            linked_file = root / 'seed-7' / 'trial'
            variants = [root / kind / 'seed-8' / 'trial' for kind in ('Private', 'heldout', 'Sealed', 'text_only')]
            for report in (public, private, text_only, held_out, outside, linked_file, *variants):
                report.mkdir(parents=True)
            private.parent.joinpath('.mushroom-private-benchmark').touch()
            text_only.parent.joinpath('.mushroom-text-only').symlink_to('missing-flag-target')
            linked.parent.symlink_to(public.parent, target_is_directory=True)
            linked_file.joinpath('postmortem.json').symlink_to(public / 'postmortem.json')
            public.joinpath('postmortem.json').write_text(json.dumps({'skill_predictions': {'go_to': [1, 2]}}))
            db.execute('CREATE TABLE run (id, revision, source, outcome, category, finished_at, segment, report)')
            db.execute('CREATE TABLE run_postmortem (revision, segment, finished_at, report)')
            for n, report in enumerate((public, private, text_only, held_out, outside, linked, linked_file, *variants)):
                for delta in range(11 if n else 1):
                    db.execute("INSERT INTO run VALUES (?,'pin','bench',?,?,?,'S1-stone',?)",
                               (n * 20 + delta, 'fail-mushroom' if n else 'pass',
                                'companion-drowning' if n else None, now.isoformat(), str(report)))
                db.execute("INSERT INTO run_postmortem VALUES ('pin','S1-stone',?,?)", (now.isoformat(), str(report)))
            for n in range(65):
                later = private.parent / str(n)
                later.mkdir()
                db.execute("INSERT INTO run_postmortem VALUES ('pin','S1-stone',?,?)", (now.isoformat(), str(later)))
            read = Path.read_text

            def checked_read(path, *args, **kwargs):
                self.assertEqual(path, public / 'postmortem.json')
                return read(path, *args, **kwargs)

            with patch.object(Path, 'home', return_value=home), patch.object(Path, 'read_text', checked_read):
                item, = curriculum.recommend(db, now, pins=('pin',))
            self.assertEqual(item['drill'], 'walk')
            self.assertEqual(item['skill_error_rates'], {'go_to': 0.5})
            self.assertEqual(item['failure_kinds'], [])

    def test_matched_and_failed_walk_feed_learning(self):
        now = datetime.now(timezone.utc)
        rows = [dict(at=now.isoformat(), action='prediction_error', name='go_to', mismatch=m)
                for m in (False, True, None)]
        self.assertGreater(cortisol.level(rows, now.timestamp())[0], cortisol.level(rows[:1], now.timestamp())[0])
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp, sqlite3.connect(':memory:') as db:
            report = Path(temp).resolve()
            (report / 'actions.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in rows))
            (report / 'status').write_text('finished')
            result = postmortem.review(report)
            self.assertEqual(result['skill_predictions']['go_to'], [1, 2])
            (report / 'postmortem.json').write_text(json.dumps(result))
            self.assertEqual(sleep.digest(report)['skill_misses'], {'go_to': 1})
            db.execute('CREATE TABLE run (id, revision, source, outcome, category, finished_at, segment, report)')
            db.execute("INSERT INTO run VALUES (1,'pin','bench','pass',NULL,?,'S1-stone',?)", (now.isoformat(), str(report)))
            item, = curriculum.recommend(db, now, pins=('pin',), public_runs=report)
            self.assertEqual(item['drill'], 'walk')
            self.assertEqual(item['skill_error_rates'], {'go_to': 0.5})
            self.assertFalse(curriculum.recommend(db, now, pins=('other',), public_runs=report))
            db.execute('DELETE FROM run')
            db.execute('CREATE TABLE run_postmortem (revision, segment, finished_at, report)')
            db.execute("INSERT INTO run_postmortem VALUES ('pin', 'S1-stone', ?, ?)", (now.isoformat(), str(report)))
            self.assertEqual(curriculum.recommend(db, now, pins=('pin',), public_runs=report), [item])

    def test_sequence_recurrence_needs_two_different_starts_and_a_matching_exercise(self):
        now = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp, sqlite3.connect(':memory:') as db:
            root = Path(temp).resolve()
            db.execute('CREATE TABLE run (id, revision, source, outcome, category, finished_at, segment, report)')
            for i, seed in enumerate([1, 1, 2]):
                path = Path(root) / f'seed-{seed}' / str(i)
                path.mkdir(parents=True)
                chunk = dict(sequence=['mine_block', 'go_to'], situation='watcher', objective='approach', gain=3)
                (path / 'postmortem.json').write_text(json.dumps({'skill_chunks': [chunk, chunk]}))
                db.execute("INSERT INTO run VALUES (?,'pin','bench','pass',NULL,?,'S1-stone',?)",
                           (i, now.isoformat(), str(path)))
                ranking = curriculum.recommend(db, now, pins=('pin',), public_runs=root)
                if i < 2:
                    self.assertEqual(ranking, [])
            item, = ranking
            self.assertEqual(item['drill'], 'tunnel')
            self.assertEqual(item['skill_chunks'][0]['starts'], 2)
            self.assertFalse(curriculum.recommend(db, now, pins=('other',), public_runs=root))

    def test_weekly_recommendation_does_not_pool_one_start_from_each_build(self):
        now = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp, sqlite3.connect(':memory:') as db:
            root = Path(temp).resolve()
            db.execute('CREATE TABLE run (id, revision, source, outcome, category, finished_at, segment, report)')
            for seed, pin in enumerate(('linux-pin', 'mac-pin', 'linux-pin')):
                path = Path(root) / f'seed-{seed}' / 'trial'
                path.mkdir(parents=True)
                chunk = dict(sequence=['mine_block', 'go_to'], situation='watcher', objective='approach', gain=2)
                (path / 'postmortem.json').write_text(json.dumps({'skill_chunks': [chunk]}))
                db.execute("INSERT INTO run VALUES (?,?,'bench','pass',NULL,?,'S1-stone',?)",
                           (seed, pin, now.isoformat(), str(path)))
                ranking = curriculum.recommend(db, now, pins=('linux-pin', 'mac-pin'), public_runs=root)
                if seed < 2:
                    self.assertEqual(ranking, [])
            item, = ranking
            chunk, = item['skill_chunks']
            self.assertEqual((chunk['revision'], chunk['starts']), ('linux-pin', 2))

    def test_matching_wood_pickup_nominates_only_after_two_distinct_starts(self):
        now = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp, sqlite3.connect(':memory:') as db:
            root = Path(temp).resolve()
            db.execute('CREATE TABLE run (id, revision, source, outcome, category, finished_at, segment, report)')
            for seed, (situation, objective) in enumerate((('watcher', 'approach'), ('watcher', 'approach'),
                                                          ('skills', 'starter-wood'), ('skills', 'starter-wood'))):
                path = root / f'seed-{seed}' / 'trial'
                path.mkdir(parents=True)
                chunk = dict(sequence=['go_to', 'mine_block', 'go_to'], situation=situation,
                             objective=objective, gain=4)
                (path / 'postmortem.json').write_text(json.dumps({'skill_chunks': [chunk]}))
                db.execute("INSERT INTO run VALUES (?,'same-pin','bench-linux','pass',NULL,?,'S0-skill-practice',?)",
                           (seed, now.isoformat(), str(path)))
                ranking = curriculum.recommend(db, now, pins=('same-pin',), public_runs=root)
                if seed < 3:
                    self.assertEqual(ranking, [])
            item, = ranking
            self.assertEqual(item['drill'], 'log')
            self.assertEqual(item['skill_chunks'][0]['starts'], 2)
