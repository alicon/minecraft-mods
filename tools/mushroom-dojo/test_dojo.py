import argparse
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

import dojo


class SummaryTest(unittest.TestCase):
    def test_each_drill_reports_its_own_outcome(self):
        rows = {
            'walk': [{'reached': True, 'score': 90, 'facingError': 4, 'biome': 'a'}],
            'log': [{'collected': False, 'score': 0, 'biome': 'b'}, {'collected': True, 'score': 80, 'biome': 'c'}],
            'survive': [{'survived': True, 'score': 88, 'biome': 'd'}],
        }
        for drill, data in rows.items():
            with tempfile.TemporaryDirectory() as folder:
                Path(folder, 'results.jsonl').write_text(''.join(json.dumps(row) + '\n' for row in data))
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    dojo.summary(argparse.Namespace(state=folder))
                summary = json.loads(out.getvalue())
                self.assertEqual(summary['tries'], len(data), drill)
        self.assertEqual(summary['survived'], '1/1')


if __name__ == '__main__':
    unittest.main()
