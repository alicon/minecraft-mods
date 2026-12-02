import sqlite3
import unittest

import approvals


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

    def test_expired_approval_cannot_be_claimed(self):
        self.decide('approved')
        self.db.execute("UPDATE approvals SET expires='2000'")
        self.assertFalse(approvals.claim(self.db, self.request)['acquired'])
        self.assertEqual(approvals.listing(self.db)['items'][0]['state'], 'expired')
