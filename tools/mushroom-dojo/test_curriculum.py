from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from curriculum import DRILLS, board, recommend


class CurriculumTest(unittest.TestCase):
    def test_mastery_uses_distinct_current_production_courses(self):
        with TemporaryDirectory(dir=Path.cwd()) as path:
            root = Path(path).resolve()
            folder = root / 'eat'
            folder.mkdir()
            revision = 'a' * 40
            native = [dict(drill='eat', platform='mac', origin='assisted', source_revision=revision,
                           level=1, score=95, completed=n < 11, fingerprint=f'{n:016x}', arm='fixed',
                           committed_profile=True)
                      for n in range(12)]
            file = folder / 'results.jsonl'
            file.write_text(''.join(json.dumps(row) + '\n' for row in native[:11] * 3))
            self.assertEqual(board(root, {'mac': revision})[0]['level'], 1)
            file.write_text(''.join(json.dumps(row) + '\n' for row in native))
            grade, = board(root, {'mac': revision})
            self.assertEqual((grade['level'], grade['mastered'], grade['belt']), (2, 1, 'black'))
            with file.open('a') as output:
                for n, row in enumerate(native):
                    output.write(json.dumps({**row, 'fingerprint': f'{n + 20:016x}', 'completed': False}) + '\n')
            self.assertEqual(board(root, {'mac': revision})[0]['mastered'], 1)
            self.assertEqual(board(root, {'mac': 'b' * 40}), [])
            for fields in ({'scope': 'heldout'}, {'origin': 'Private'}, {'scope': 'TEXT_ONLY'},
                           {'scope': 'sealed'}, {'report': {}}, {'report': None}, {'report': ''},
                           {'environment': {'MUSHROOM_EXPEDITION_PRIVATE_RUN': True}},
                           {'environment': {'MUSHROOM_EXPEDITION_PRIVATE_RUN': 'TRUE'}}):
                with self.subTest(fields=fields):
                    file.write_text(''.join(json.dumps({**row, **fields}) + '\n' for row in native))
                    self.assertEqual(board(root, {'mac': revision}), [])
            (folder / '.mushroom-text-only').touch()
            self.assertEqual(board(root, {'mac': revision}), [])

    def test_real_failures_route_to_lessons_by_pin(self):
        with TemporaryDirectory(dir=Path.cwd()) as path, sqlite3.connect(':memory:') as db:
            root = Path(path).resolve()
            db.execute('CREATE TABLE run (id, revision, source, outcome, category, finished_at, segment, report)')
            for n, (pin, category) in enumerate([('base', 'companion-drowning'), ('old', 'crab-walk')]):
                report = root / str(n)
                report.mkdir()
                db.execute('INSERT INTO run VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                           (n, pin, 'bench', 'fail-mushroom', category, '2026-12-05T08:00:00+00:00', 'S2-iron', str(report)))
            as_of = datetime(2026, 12, 5, 12, tzinfo=timezone.utc)
            focus = recommend(db, as_of, pins=('base',), public_runs=root)
        self.assertEqual(focus[0]['drill'], 'pet-water')
        self.assertEqual(focus[0]['failure_kinds'], ['companion-drowning'])
        self.assertTrue({'walk', 'log', 'survive', 'ledge', 'hole', 'safe-descent', 'gap'} <= DRILLS.keys())
