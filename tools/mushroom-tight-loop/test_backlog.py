import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import backlog as b


def issue(n, **kwargs):
    item = dict(id=f'i{n}', number=n, state='OPEN', title=f'case {n}', body='',
                labels={'nodes': []}, assignees={'nodes': []}, comments={'nodes': []},
                createdAt='2026-11-01T00:00:00Z', updatedAt='2026-12-01T00:00:00Z')
    return dict(item, **kwargs)


def page(nodes, count=None, cursor=None, name='issues'):
    return {'data': {'repository': {name: dict(totalCount=len(nodes) if count is None else count,
                                                pageInfo=dict(hasNextPage=bool(cursor), endCursor=cursor),
                                                nodes=nodes)}}}


class Inventory(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.out = self.home / 'inventory'
        mock = patch.object(b, 'workspace', return_value=['codex/2-working', 'tl/job'])
        mock.start()
        self.addCleanup(mock.stop)
        self.now = 1797051761

    def refresh(self, *responses):
        stream = iter(responses)
        return b.refresh(self.home, self.out, self.home, lambda *args: next(stream), self.now, force=True)

    def test_complete_paginated_inventory_pr_ownership_and_receipts(self):
        claims = self.home / 'tight-loop/claims'
        claims.mkdir(parents=True)
        b.atomic(claims / 'job.json', dict(state='claimed', bug=dict(number=2), queued=2, id='test'))
        pr = issue(4, body='Refs #1, #3', closingIssuesReferences={'nodes': [
            dict(number=2, repository=dict(nameWithOwner='another/repo'))]})
        r = self.refresh(page([issue(1)], 3, 'page2'), page([issue(2), issue(3)], 3),
                         page([pr], name='pullRequests'))
        self.assertEqual((3, 1), (r['issues'], r['prs']))
        rows = {row['number']: row for row in r['items']}
        self.assertEqual([4], rows[1]['prs'])
        self.assertEqual([], rows[2]['prs'])
        self.assertEqual('working', rows[2]['state'])
        self.assertTrue(rows[2]['claims'][0]['checkout'])
        self.assertEqual(1, rows[2]['checkouts'])
        self.assertEqual([], r['review_order'])

    def test_partial_fetch_preserves_last_good_snapshot_and_backs_off(self):
        self.refresh(page([issue(1)]), page([], name='pullRequests'))
        original = (self.out / 'snapshot.json').read_bytes()
        for responses in [(page([], 1),), ({'errors': ['secret details']},),
                          (page([issue(1)], 2, 'a'), page([issue(1)], 2)),
                          (page([], 1, 'a'), page([], 2, 'b')),
                          (page([], 1, 'a'), page([], 1, 'a'))]:
            with self.assertRaises(ValueError):
                self.refresh(*responses)
            self.assertEqual(original, (self.out / 'snapshot.json').read_bytes())
        status = b.read(self.out / 'status.json')
        self.assertEqual(5, status['failures'])
        self.assertNotIn('secret', json.dumps(status))
        self.assertIsNone(b.refresh(self.home, self.out, self.home, self.fail, self.now + 180))
        with self.assertRaises(TimeoutError):
            b.refresh(self.home, self.out, self.home, lambda *args: self.timeout(), self.now + 5000)
        self.assertEqual(original, (self.out / 'snapshot.json').read_bytes())

    def timeout(self):
        raise TimeoutError()

    def test_closed_duplicate_transfer_and_reopen(self):
        empty = page([], name='pullRequests')
        self.refresh(page([issue(1), issue(2)]), empty)
        row = dict(node_id='i1', state='open', url=f'https://api.github.com/repos/{b.PROJECT}/issues/1',
                   updated_at='2026-12-03T02:22:00Z')
        with self.assertRaisesRegex(ValueError, 'Missing open'):
            self.refresh(page([]), empty, row)
        with self.assertRaisesRegex(ValueError, 'identity'):
            self.refresh(page([]), empty, dict(row, node_id='i3'))
        r = self.refresh(page([]), empty, dict(row, state='closed', state_reason='duplicate'),
                         dict(row, node_id='i2', url='https://api.github.com/repos/example/project/issues/9'))
        self.assertEqual(['duplicate', 'transferred'], [c['reason'] for c in r['history']])
        after = issue(1, timelineItems={'nodes': [{'createdAt': row['updated_at']}]})
        reopened = self.refresh(page([after]), empty)
        self.assertEqual(r['history'], reopened['history'])
        self.assertEqual(row['updated_at'], reopened['items'][0]['reopened_at'])

    def test_edits_do_not_reset_review_holds_or_bypass_specialists(self):
        visual = self.home / 'meta-supervisor/visual-classes'
        visual.mkdir(parents=True)
        b.atomic(visual / 'stuck.json', dict(issue=4, slug='stuck', status='measuring'))
        issues = [issue(1, body='Depends on #2'), issue(2, labels={'nodes': [{'name': 'paused'}]}),
                  issue(3, assignees={'nodes': [{'login': 'owner'}]}), issue(4),
                  issue(5, title='Epic goals', body='- [ ] verify #4\n- [x] complete')]
        first = self.refresh(page(issues), page([], name='pullRequests'))
        self.now += 90000
        issues[0]['body'] += ' and more'
        second = self.refresh(page(issues), page([], name='pullRequests'))
        self.assertEqual([i['review_at'] for i in first['items']], [i['review_at'] for i in second['items']])
        rows = {i['number']: i for i in second['items']}
        self.assertEqual('blocked', rows[1]['state'])
        self.assertEqual(self.now, rows[1]['changed_at'])
        self.assertEqual('held', rows[2]['state'])
        self.assertEqual('owner', rows[3]['owner'])
        self.assertEqual('visual', rows[4]['kind'])
        self.assertEqual(('verify #4', 1, [4]), (rows[5]['acceptance'], rows[5]['unmet'], rows[5]['open_links']))
        self.assertEqual({4, 5}, set(second['review_order']))

    def test_older_work_gets_a_turn(self):
        issues = [issue(1, createdAt='2026-10-31T00:00:00Z')]
        issues.extend(issue(n, title='companion death') for n in range(2, 9))
        result = self.refresh(page(issues), page([], name='pullRequests'))
        self.assertEqual(1, result['review_order'][4])
