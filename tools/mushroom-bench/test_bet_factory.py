from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import bet_queue
from bet_factory import assign
from bet_selection import confirmed_pass, private_roster
from fixtures import sha256, write_json
from kb import KNOWLEDGE_DATABASE, record_gate_result, writer


BASE = 'a' * 40
CANDIDATE = 'b' * 40


class BetFactoryTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.database = self.home / KNOWLEDGE_DATABASE

    def register(self, db, issue, **changes):
        bet_queue.register(db, {'target': 'wood', 'hypothesis': f'Proposal {issue}', 'segment': 'S0-adopt',
                                'success': 'Reach stone', 'refuted': 'Still stuck', **changes}, issue)

    def test_admission_respects_existing_gates_and_paused_windows(self):
        with writer(self.database) as db:
            for number in range(1, 5):
                self.register(db, number)
            bet_queue.begin_gate(db, 1, CANDIDATE, BASE, 'mac')
            rows = assign(db, {'mac': BASE, 'linux': BASE, 'windows': BASE}, {'mac': 8, 'linux': 11, 'windows': 0})
            self.assertEqual([(row['issue'], row['lane'], row['state']) for row in rows],
                             [(1, 'mac', 'gating'), (2, 'linux', 'building'), (3, None, 'queued'), (4, None, 'queued')])
            with self.assertRaisesRegex(ValueError, 'another base or lane'):
                bet_queue.begin_gate(db, 2, CANDIDATE, BASE, 'windows')
            self.assertEqual(rows, assign(db, {'mac': BASE, 'linux': BASE}, {'mac': 8, 'linux': 11}))

    def test_current_pass_must_match_the_generation_and_exact_host(self):
        with writer(self.database) as db:
            self.register(db, 1)
            bet_queue.begin_gate(db, 1, CANDIDATE, BASE, 'mac')
        path = self.home / 'bench/gates' / f'{CANDIDATE}.json'
        receipt = {'version': 1, 'candidate': CANDIDATE, 'base': BASE, 'host': 'mac', 'verdict': 'PASS',
                   'at': '2026-12-05T04:00:00+00:00', 'reason': 'Declared improvement measured',
                   'measured_scope': ['S0-adopt']}
        write_json(path, receipt)
        with self.assertRaisesRegex(ValueError, 'currently installed private roster'):
            confirmed_pass(self.home, {'candidate': CANDIDATE, 'lane': 'mac'})
        roster = private_roster(self.home, 'mac')
        write_json(roster, {'version': 1})
        roster.parent.chmod(0o700)
        roster.chmod(0o600)
        receipt.update(held_out={'verdict': 'PASS', 'segments': ['S0-adopt']},
                       held_out_roster={'sha256': sha256(roster)}, overfit_suspect=[], scope=['S0-adopt'])
        record_gate_result(self.home, path, receipt)
        with writer(self.database) as db:
            row, = bet_queue.inventory(db)
        write_json(path, receipt)
        self.assertEqual(confirmed_pass(self.home, row), receipt)
        write_json(path, {**receipt, 'reason': 'different result'})
        with self.assertRaisesRegex(ValueError, 'same measured PASS'):
            confirmed_pass(self.home, row)
        with self.assertRaisesRegex(ValueError, 'currently installed private roster'):
            confirmed_pass(self.home, {**row, 'lane': 'linux'})

    def test_recombined_proposals_reference_existing_retired_lineage(self):
        with writer(self.database) as db:
            self.register(db, 1)
            with self.assertRaisesRegex(ValueError, 'not a scored retired candidate'):
                self.register(db, 2, lineage_issue=1)
            db.execute("UPDATE candidate_bet SET state='retired' WHERE issue=1")
            self.register(db, 2, lineage_issue=1)
            self.assertEqual(bet_queue.inventory(db)[1]['lineage'], 1)
