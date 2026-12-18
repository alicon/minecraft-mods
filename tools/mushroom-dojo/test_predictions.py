import json
from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

for folder in ('mushroom-watcher', 'mushroom-bench'):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / folder))

import cortisol
import curriculum
import postmortem
import sleep


class PredictionTest(unittest.TestCase):
    def test_matched_and_failed_walk_feed_learning(self):
        now = datetime.now(timezone.utc)
        rows = [dict(at=now.isoformat(), action='prediction_error', name='go_to', mismatch=m)
                for m in (False, True, None)]
        self.assertGreater(cortisol.level(rows, now.timestamp())[0], cortisol.level(rows[:1], now.timestamp())[0])
        with tempfile.TemporaryDirectory() as temp, sqlite3.connect(':memory:') as db:
            report = Path(temp)
            (report / 'actions.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in rows))
            (report / 'status').write_text('finished')
            result = postmortem.review(report)
            self.assertEqual(result['skill_predictions']['go_to'], [1, 2])
            (report / 'postmortem.json').write_text(json.dumps(result))
            self.assertEqual(sleep.digest(report)['skill_misses'], {'go_to': 1})
            db.execute('CREATE TABLE run (id, revision, source, outcome, category, finished_at, segment, report)')
            db.execute("INSERT INTO run VALUES (1,'pin','bench','pass',NULL,?,'S1-stone',?)", (now.isoformat(), temp))
            item, = curriculum.recommend(db, now, pins=('pin',))
            self.assertEqual(item['drill'], 'walk')
            self.assertEqual(item['skill_error_rates'], {'go_to': 0.5})
            self.assertFalse(curriculum.recommend(db, now, pins=('other',)))
            db.execute('DELETE FROM run')
            db.execute('CREATE TABLE run_postmortem (revision, segment, finished_at, report)')
            db.execute("INSERT INTO run_postmortem VALUES ('pin', 'S1-stone', ?, ?)", (now.isoformat(), temp))
            self.assertEqual(curriculum.recommend(db, now, pins=('pin',)), [item])
