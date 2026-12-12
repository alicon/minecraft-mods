import json
from pathlib import Path
import tempfile
import unittest

from backlog_view import backlog


class BacklogTest(unittest.TestCase):
    def test_missing_partial_stale_and_fresh(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            folder = home / 'tight-loop/backlog'
            self.assertFalse(backlog(home)['available'])
            folder.mkdir(parents=True)
            snapshot = folder / 'snapshot.json'
            status = folder / 'status.json'
            status.write_text('{}')
            row = dict(number=42, state='awaiting-replay', reopened_at='yesterday', review_at=23,
                       report='secret', claims=[dict(run='ABC', trial='secret')])
            data = dict(issues=2, observed_at=25, items=[row])
            snapshot.write_text(json.dumps(data))
            self.assertFalse(backlog(home)['available'])
            data['issues'] = 1
            data['effort'] = {'mixed routes': dict(retries=2, raw='secret')}
            snapshot.write_text(json.dumps(data))
            result = backlog(home, now=50)
            self.assertTrue(result['available'])
            self.assertFalse(result['stale'])
            self.assertEqual(2, result['effort']['mixed routes']['retries'])
            self.assertNotIn('secret', json.dumps(result))
            self.assertEqual(['overdue', 'unowned', 'replay', 'reopened'], result['items'][0]['filters'])
            self.assertTrue(backlog(home, now=1300)['stale'])
            status.write_text('{"failures":1}')
            self.assertTrue(backlog(home, now=50)['stale'])
