from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import bet_queue
from kb import KNOWLEDGE_DATABASE, record_gate_result, record_structural_bet, writer


BASE, CANDIDATE = 'a' * 40, 'b' * 40
PROPOSAL = {
    'hypothesis': 'Conserve the first iron ingot',
    'experiment': 'Start at the iron fixture',
    'expected_change': 'More smelted iron',
    'target': 'iron wasted',
    'mechanism': 'defer  bucket crafting',
    'lens': 'failure-analyst',
    'novelty': 'tweak',
    'success': 'More iron reaches the next stage',
    'refuted': 'No improvement in iron progression',
}


class CandidateQueueTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.database = self.home / KNOWLEDGE_DATABASE

    def queue(self, issue, **fields):
        return record_structural_bet(self.database, {**PROPOSAL, **fields}, issue, f'example/{issue}')

    def gate(self, **fields):
        receipt = {'version': 1, 'candidate': CANDIDATE, 'base': BASE, 'host': 'mac', 'verdict': 'REJECT',
                   'at': '2026-12-05T04:00:00+00:00', 'reason': 'No improvement', 'measured_scope': ['iron'],
                   **fields}
        return record_gate_result(self.home, self.home / 'bench/gates' / f'{CANDIDATE}.json', receipt)

    def test_closed_issue_frees_capacity_once_without_retiring_an_unscored_gate(self):
        from converge import reconcile_queue
        from unittest.mock import Mock

        for issue in (351, 358, 454):
            self.queue(issue, hypothesis=str(issue), target=str(issue), mechanism=str(issue), novelty='structural')
        client = Mock()
        client.repository = 'alicon/minecraft-mods'

        def lookup(method, route):
            self.assertEqual(method, 'GET')
            number = int(route.split('/')[-1])
            # A builder can claim work between the snapshot and the response.
            if number == 358:
                with writer(self.database) as db:
                    bet_queue.begin_gate(db, number, CANDIDATE, BASE, 'mac')
            return dict(number=number, state='open' if number == 454 else 'closed')

        client.request.side_effect = lookup
        self.assertEqual(reconcile_queue(self.database, client), [351])
        self.assertEqual(reconcile_queue(self.database, client), [])
        with writer(self.database) as db:
            rows = bet_queue.inventory(db)
        self.assertEqual([row['state'] for row in rows], ['blocked', 'gating', 'queued'])
        self.assertIsNone(rows[0]['generation'])
        self.assertIn('closed', rows[0]['worker_reason'])
        self.assertEqual(client.request.call_count, 4)

    def test_no_queue_change_without_an_exact_issue_response(self):
        from converge import reconcile_queue
        from unittest.mock import Mock

        self.queue(351)
        client = Mock(repository='alicon/minecraft-mods')
        client.request.side_effect = [TimeoutError(), {}, dict(state='closed', number=358),
                                      dict(state='closed', number=351, pull_request={})]
        for _ in range(4):
            self.assertEqual(reconcile_queue(self.database, client), [])
        with writer(self.database) as db:
            self.assertEqual(bet_queue.inventory(db)[0]['state'], 'queued')

    def test_identity_survives_retry_and_rejects_duplicate_cross_lens(self):
        issue = self.queue(10)
        self.assertEqual(self.queue(10), issue)
        with self.assertRaisesRegex(ValueError, 'mechanism already proposed'):
            self.queue(11, hypothesis='Another wording', lens='expert', mechanism='Defer bucket crafting')
        with self.assertRaisesRegex(ValueError, 'parameter tweak already'):
            self.queue(12, hypothesis='Another parameter', mechanism='raise iron reserve')
        with writer(self.database) as db:
            self.assertEqual([row['issue'] for row in bet_queue.inventory(db)], [10])

    def test_only_exact_completed_gate_retires_the_candidate(self):
        self.queue(10)
        with writer(self.database) as db:
            self.assertTrue(bet_queue.begin_gate(db, 10, CANDIDATE, BASE, 'mac'))
        self.gate(host='linux')
        self.gate(bet_issue=11)
        self.gate(measured_scope=[], reason='Benchmark evaluation in progress')
        with writer(self.database) as db:
            self.assertTrue(bet_queue.begin_gate(db, 10, CANDIDATE, BASE, 'mac'))
            self.assertEqual(bet_queue.inventory(db)[0]['state'], 'gating')
            self.assertEqual(db.execute('SELECT count(*) FROM gate_generation').fetchone()[0], 2)
        self.gate(bet_issue=10)
        self.gate(bet_issue=10)
        with writer(self.database) as db:
            row, = bet_queue.inventory(db)
            self.assertEqual((row['state'], row['gate_reason']), ('retired', 'No improvement'))
            self.assertIsNotNone(row['generation'])
            with self.assertRaisesRegex(ValueError, 'already retired'):
                bet_queue.begin_gate(db, 10, CANDIDATE, BASE, 'mac')
        with self.assertRaisesRegex(ValueError, 'next bet .* structural'):
            self.queue(12, hypothesis='Another parameter', mechanism='raise iron reserve')
        self.queue(13, hypothesis='Secure a private furnace', mechanism='furnace ownership', novelty='structural')

    def test_unscorable_gate_is_a_blocker_and_pass_awaits_release(self):
        self.queue(10)
        with writer(self.database) as db:
            bet_queue.begin_gate(db, 10, CANDIDATE, BASE, 'mac')
        self.gate(invalid_segments=['iron'])
        with writer(self.database) as db:
            self.assertEqual(bet_queue.inventory(db)[0]['state'], 'blocked')
        self.queue(20, target='wood', hypothesis='Mark trees', mechanism='tree tracking')
        with writer(self.database) as db:
            bet_queue.begin_gate(db, 20, CANDIDATE, BASE, 'linux')
        self.gate(host='linux', verdict='PASS', reason='Measured improvement')
        with writer(self.database) as db:
            self.assertEqual(bet_queue.inventory(db)[1]['state'], 'passed')
