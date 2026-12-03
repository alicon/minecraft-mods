from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sqlite3
import tempfile
import time
import unittest

import approvals
import mission


class PermissionTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.request = dict(id='request-123', agent='test runner', boundary='worker limit',
                            action='Start one extra worker', scope='disposable world 123', reason='Compare two builds')
        approvals.submit(self.db, self.request)

    def decide(self, state):
        return approvals.decide(self.db, {'id': self.request['id'], 'state': state}, 'owner')

    def test_immutable_and_claim_once(self):
        key = self.request['id']
        self.assertFalse(approvals.claim(self.db, self.request)['acquired'])
        with self.assertRaises(ValueError):
            approvals.submit(self.db, dict(self.request, scope='all worlds'))
        self.assertEqual(approvals.submit(self.db, self.request)['state'], 'pending')
        self.decide('approved')
        with self.assertRaisesRegex(ValueError, 'scope differs'):
            approvals.claim(self.db, dict(self.request, scope='all worlds'))
        self.assertTrue(approvals.claim(self.db, self.request)['acquired'])
        self.assertFalse(approvals.claim(self.db, self.request)['acquired'])
        self.assertEqual(approvals.listing(self.db)['items'][0]['decided_by'], 'owner')

    def test_denial_cannot_be_overwritten(self):
        self.decide('denied')
        self.decide('denied')
        with self.assertRaises(ValueError):
            self.decide('approved')
        self.assertFalse(approvals.claim(self.db, self.request)['acquired'])

    def test_execution_status_requires_claim_and_preserves_terminal_outcome(self):
        key = self.request['id']
        self.decide('approved')
        with self.assertRaisesRegex(ValueError, 'claim'):
            approvals.record_execution(self.db, key, 'executed', 'No evidence')
        approvals.claim(self.db, self.request)
        self.assertNotIn('execution', approvals.get(self.db, key))
        approvals.record_execution(self.db, key, 'running', 'Native run started')
        approvals.record_execution(self.db, key, 'executed', 'Native run verified')
        approvals.record_execution(self.db, key, 'blocked', 'Late result')
        self.assertEqual(approvals.get(self.db, key)['execution']['summary'], 'Native run verified')

    def test_expired_approval_cannot_be_claimed(self):
        self.decide('approved')
        self.db.execute("UPDATE approvals SET expires='2000'")
        self.assertFalse(approvals.claim(self.db, self.request)['acquired'])
        self.assertEqual(approvals.listing(self.db)['items'][0]['state'], 'expired')

    def test_two_executors_and_restart_consume_one_grant(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'decisions.sqlite3'

            def connect():
                db = sqlite3.connect(path, timeout=5)
                db.row_factory = sqlite3.Row
                return db

            db = connect()
            with db:
                approvals.submit(db, self.request)
                approvals.decide(db, {'id': self.request['id'], 'state': 'approved'}, 'owner')
            db.close()

            def acquire(_):
                db = connect()
                try:
                    with db:
                        return approvals.claim(db, self.request)['acquired']
                finally:
                    db.close()

            with ThreadPoolExecutor(max_workers=2) as workers:
                self.assertCountEqual(workers.map(acquire, range(2)), [True, False])
            self.assertFalse(acquire(3))

    def test_budget_executor_waits_for_owner_and_rejects_stale_scope(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            (home / 'multiverse').mkdir()
            db = sqlite3.connect(home / 'multiverse/audit.sqlite3')
            self.addCleanup(db.close)
            db.row_factory = sqlite3.Row
            now = time.time()
            plan = dict(request_id='test-job', objective='Disposable guest rejoin', platforms=['Mac · Java'],
                        scenarios=['guest-rejoin'], duration_seconds=3600, max_attempts=3,
                        required_passes=1, priority_seconds=0)
            mission.submit(home, plan, 'test', now)

            def apply():
                approvals.execute_approved_budgets(home, time.time())
                return mission.inspect_job(home, 'test-job')['effective_max_attempts']

            def request(key, cap):
                with db:
                    return approvals.request_budget(db, home, dict(id=key, job_id='test-job', max_attempts=cap,
                                                                  reason='Need another disposable attempt',
                                                                  agent='test runner'))

            def decide(key, state):
                with db:
                    approvals.decide(db, dict(id=key, state=state), 'owner')

            request('approved-1', 5)
            request('stale-cap', 6)
            request('denied-cap', 8)
            self.assertEqual(apply(), 3)
            pending = mission.inspect_job(home, 'test-job')['owner_requests']
            self.assertEqual(len(pending), 3)
            self.assertEqual({row['state'] for row in pending}, {'pending'})
            decide('denied-cap', 'denied')
            self.assertEqual(apply(), 3)
            decide('approved-1', 'approved')
            self.assertEqual(apply(), 5)
            decide('stale-cap', 'approved')
            self.assertEqual(apply(), 5)
            self.assertEqual(approvals.get(db, 'approved-1')['state'], 'claimed')
            self.assertEqual(request('approved-1', 5)['state'], 'claimed')
            with self.assertRaises(ValueError):
                request('approved-1', 8)

            consumed = request('lost-claim', 7)
            decide('lost-claim', 'approved')
            with db:
                self.assertTrue(approvals.claim(db, {key: consumed[key] for key in ('id', *approvals.FIELDS)})['acquired'])
            self.assertEqual(apply(), 5)
            self.assertEqual(approvals.get(db, 'lost-claim')['execution']['status'], 'blocked')
            self.assertEqual(mission.inspect_job(home, 'test-job')['plan']['max_attempts'], 3)

            committed = request('lost-receipt', 9)
            decide('lost-receipt', 'approved')
            with db:
                self.assertTrue(approvals.claim(db, {key: committed[key] for key in ('id', *approvals.FIELDS)})['acquired'])
            scope = mission.budget_scope(home, 'test-job', 9)
            self.assertEqual(mission.apply_budget(home, scope, 'lost-receipt', now), 'applied')
            self.assertEqual(apply(), 9)
            self.assertEqual(approvals.get(db, 'lost-receipt')['execution']['status'], 'executed')
            self.assertEqual(apply(), 9)
            job = mission.inspect_job(home, 'test-job')
            self.assertEqual(sum(event['kind'] == 'budget_raised' for event in job['events']), 2)
