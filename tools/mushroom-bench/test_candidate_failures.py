from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import bet_factory
import bet_queue
from kb import KNOWLEDGE_DATABASE, writer


class CandidateFailureTests(unittest.TestCase):
    def blocked(self, error):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            base = '1' * 40
            with writer(home / KNOWLEDGE_DATABASE) as db:
                bet_queue.register(db, {'target': 'iron', 'hypothesis': 'Gather ore', 'segment': 'S2-iron',
                                        'success': 'Earn a pickaxe', 'refuted': 'No ore'}, 77)
                db.execute("UPDATE candidate_bet SET state='building', lane='linux', base=? WHERE issue=77", (base,))
            with patch('bet_factory.production_pin', return_value=base), \
                    patch('bet_selection.prepared_version', return_value=None), \
                    patch('converge.settings', return_value={}), \
                    patch('bet_factory.build', side_effect=error), \
                    patch('bet_factory.prepare_linux') as prepare, \
                    patch('bet_queue.begin_gate') as gate, self.assertRaises(type(error)) as raised:
                bet_factory.worker(home, home, 77)
            self.assertIs(raised.exception, error)
            gate.assert_not_called()
            prepare.assert_not_called()
            row = bet_factory.current(home, 77)
            self.assertEqual(row['state'], 'blocked')
            self.assertIsNone(row['candidate'])
            with writer(home / KNOWLEDGE_DATABASE) as db:
                return db.execute('SELECT reason FROM candidate_job WHERE issue=77').fetchone()[0]

    def test_harness_timeout_retains_limit_and_discovery_without_local_paths(self):
        for seconds, expected in ((299.99973, 300), (900, 900)):
            with self.subTest(seconds=seconds):
                tests = tuple(f'/private/runner/candidate-77/src/area-{i}.test.js' for i in range(175))
                args = ('/private/runtime/bin/node', '--test', *tests, '/other/frame.test.mjs')
                reason = self.blocked(subprocess.TimeoutExpired(args, seconds, output='private output'))
                self.assertEqual(reason, f'node --test timed out after {expected} seconds (176 test files)')

    def test_nonzero_exit_and_unrelated_errors_keep_distinct_reasons(self):
        error = subprocess.CalledProcessError(1, ('node', '--test', '/some/source.test.js'), stderr='private output')
        self.assertEqual(self.blocked(error), 'node --test exited with status 1 (1 test file)')
        other = subprocess.TimeoutExpired(('git', 'fetch'), 45)
        self.assertEqual(self.blocked(other), str(other))
        self.assertEqual(self.blocked(ValueError('Production advanced')), 'Production advanced')
