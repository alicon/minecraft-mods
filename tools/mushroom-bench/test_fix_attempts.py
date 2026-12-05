from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from fix_attempts import ARCHITECTURE_LABEL, repeated_patching, sync_architecture
from kb import KNOWLEDGE_DATABASE, brief, record_gate_result
from test_file_violations import FakeGithub


class FixAccountingTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.database = self.root / KNOWLEDGE_DATABASE
        self.category = 'Error: Could not find a dry route'

    def record(self, revision, **changes):
        claim = f'category:{self.category}'
        receipt = {'version': 1, 'candidate': revision, 'base': 'a' * 40, 'host': 'mac', 'verdict': 'REJECT',
                   'reason': 'no measurable effect for the declared fix', 'tick_rate': 20, 'suite_sha256': 'b' * 64,
                   'bridge_sha256': 'e' * 64,
                   'at': '2026-12-04T04:00:00+00:00', 'scope': ['S3-portal'], 'measured_scope': ['S3-portal'],
                   'attempts': {'a' * 40: ['baseline'], revision: ['candidate']}, 'claims': {claim: 1.0},
                   'category_counts': {claim: {'base': 4, 'candidate': 4}},
                   'category_trial_totals': {'base': 8, 'candidate': 10}, 'invalid_segments': []}
        path = self.root / 'bench/gates' / f'{revision}.json'
        return record_gate_result(self.root, path, receipt | changes)

    def test_two_ineffective_revisions_file_one_issue_with_the_measured_history(self):
        first, second = ('c' * 40, 'd' * 40)
        self.assertFalse(self.record(first))
        self.assertFalse(self.record(first))
        self.assertFalse(self.record(first, host='windows'))
        self.assertFalse(self.record(second, invalid_segments=['S3-portal']))
        self.assertTrue(self.record(second))
        self.assertTrue(self.record(second))
        with sqlite3.connect(self.database) as db:
            self.assertEqual(db.execute('SELECT fix_attempts, status FROM category').fetchall(),
                             [(2, ARCHITECTURE_LABEL)])
            self.assertEqual(db.execute('SELECT rate_before, rate_after, effective FROM fix_attempt').fetchall(),
                             [(0.5, 0.4, 0)] * 3)
            self.assertEqual(db.execute('SELECT count(*) FROM decision').fetchone(), (0,))
        self.assertIn(self.category, brief(self.database))

        github = FakeGithub()
        github.label = ARCHITECTURE_LABEL
        with patch.dict('os.environ', {'GH_TOKEN': 'test-token'}), patch('fix_attempts.Github', return_value=github):
            self.assertEqual(sync_architecture(self.root, self.database),
                             [('created', 123), ('updated', 123), ('updated', 123)])
            self.assertEqual(sync_architecture(self.root, self.database), [('unchanged', 123)] * 3)
        self.assertEqual(len(github.records), 1)
        self.assertEqual(github.records[0]['labels'], [ARCHITECTURE_LABEL])
        self.assertEqual(len(github.writes), 3)
        for line in (first, second, '50.00% → 40.00%', '#198'):
            self.assertIn(line, github.records[0]['body'])

    def test_segment_only_results_register_a_generation_once_per_receipt(self):
        candidate = 'c' * 40
        self.record(candidate, category_counts={}, claims={'S3-portal': 1.0})
        self.record(candidate, category_counts={}, claims={'S3-portal': 1.0})
        self.record(candidate, host='linux', category_counts={}, claims={'S3-portal': 0.05},
                    verdict='PASS', reason='Measured improvement')
        with sqlite3.connect(self.database) as db:
            self.assertEqual(db.execute('SELECT generation,host,verdict,reason FROM gate_generation '
                                        'ORDER BY generation').fetchall(),
                             [(1, 'mac', 'REJECT', 'no measurable effect for the declared fix'),
                              (2, 'linux', 'PASS', 'Measured improvement')])

    def test_three_revision_rule_uses_only_comparable_rates_and_counts_the_boundary(self):
        rows = [('a', 'mac', 20, 'suite', 'bridge', 0.8, 0.6, 1), ('b', 'mac', 20, 'suite', 'bridge', 0.6, 0.5, 1)]
        self.assertEqual(repeated_patching([*rows, ('c', 'windows', 20, 'suite', 'bridge', 0.5, 0.4, 1)]), (3, False))
        self.assertEqual(repeated_patching([*rows, ('c', 'mac', 40, 'suite', 'bridge', 0.5, 0.4, 1)]), (3, False))
        self.assertEqual(repeated_patching([*rows, ('c', 'mac', 20, 'suite', 'new', 0.5, 0.4, 1)]), (3, False))
        self.assertEqual(repeated_patching([*rows, ('c', 'mac', 20, 'suite', 'bridge', 0.5, 0.3, 1)]), (3, False))
        self.assertEqual(repeated_patching([*rows, ('c', 'mac', 20, 'suite', 'bridge', 0.5, 0.4, 1)]), (3, True))
