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

    def test_unlabelled_gameplay_ideas_go_to_feature_planning(self):
        items = [issue(1815, title="Gameplay idea — Ability to carry Mushroom"),
                 issue(1816, title="Gameplay idea - scoop up a pet in multiplayer")]
        snapshot = self.refresh(page(items), page([], name='pullRequests'))
        for row in snapshot['items']:
            self.assertEqual(('feature', 'Chief of staff'), (row['kind'], row['owner']))

    def test_sampler_reports_verified_application_even_after_judgment_exits(self):
        local = b.local_state(self.home, [])
        pin = local['pins']['mac-supervisor'] = dict(pid=7321)
        with patch.object(b, 'local_state', return_value=local), patch.object(b.os, 'getppid', return_value=1):
            def sample():
                self.now += 1
                return self.refresh(page([]), page([], name='pullRequests'))['samples'][-1]
            self.assertEqual(7321, sample()['supervisor'])
            pin['pid'] = 9132
            self.assertEqual(9132, sample()['supervisor'])
            pin['pid'] = None
            self.assertIsNone(sample()['supervisor'])

    def test_unlabelled_failure_reports_rank_distinct_runs_without_storing_comment_text(self):
        root = 'https://github.com/alicon/minecraft-mods/actions/runs/'
        body = f'[Baseline failure archive]({root}101/artifacts/3) and [candidate failure archive]({root}102)'
        comments = [f'[Job]({root}102/job/1) reproduced the failure.',
                    f'[Smoke]({root}103/job/2) failed after 80 ticks. Private detail.',
                    f'[Retry]({root}103/attempts/2) reproduced this.',
                    f'[Clean run]({root}104) passed. [External](https://github.com/test/a/actions/runs/105) failed.',
                    f'[Candidate]({root}106) did not fail. [CI]({root}107) was not reproduced.']
        rows = [issue(1, title='Bedrock smoke'), issue(9, title='Bedrock smoke', body=body,
                comments=dict(nodes=[dict(url='public', body=c) for c in comments]))]
        report = self.refresh(page(rows), page([], name='pullRequests'))
        top, other = report['items']
        self.assertEqual((9, 3), (top['number'], top['sightings']))
        self.assertGreater(top['priority'], other['priority'])
        self.assertEqual('triage', top['state'])
        self.assertNotIn('Private detail', json.dumps(report))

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

    def test_active_routes_due_unlabelled_work_and_keeps_held_work_out(self):
        self.out.mkdir()
        b.atomic(self.out / 'settings.json', dict(mode='active'))
        issues = [issue(1), issue(2), issue(3, labels=dict(nodes=[dict(name='paused')])),
                  issue(4, assignees=dict(nodes=[dict(login='tester')]))]
        def scan():
            return self.refresh(page(issues), page([], name='pullRequests'))
        first = scan()
        self.assertFalse(first['handoffs'])
        self.now += 90000
        due = scan()
        task, = due['handoffs']
        self.assertEqual(1, task['number'])
        b.record_review(self.out, 1, task['key'], 'Test the owner join', 'captured reproduction', 3, self.now)
        reviewed = scan()
        self.assertFalse(reviewed['handoffs'])
        row = next(r for r in reviewed['items'] if r['number'] == 1)
        self.assertEqual(self.now + 10800, row['review_at'])
        self.assertEqual('Test the owner join', row['next_action'])
        self.assertEqual(['captured reproduction'], row['evidence'])
        with self.assertRaises(ValueError):
            b.record_review(self.out, 1, task['key'], 'Overwrite', 'old', 3, self.now)
        self.now += 11000
        self.assertNotEqual(task['key'], scan()['handoffs'][0]['key'])
        b.atomic(self.out / 'settings.json', dict(mode='observe'))
        self.assertFalse(scan()['handoffs'])

    def test_busy_queue_surfaces_unsent_review_and_clears_without_resetting_deadline(self):
        from datetime import datetime, timezone
        import digest
        self.out.mkdir()
        b.atomic(self.out / 'settings.json', dict(mode='active'))
        def scan():
            return self.refresh(page([issue(1)]), page([], name='pullRequests'))
        initial = scan()['items'][0]
        self.now = initial['review_at'] + 1900
        now = datetime.fromtimestamp(self.now, timezone.utc)
        chief = self.home / 'chief-of-staff'
        chief.mkdir()
        state = dict(queue_blocked=True, queue_depth=1, observed_at=now.isoformat())
        b.atomic(chief / 'trial-wake.json', state)
        data = scan()
        row = data['items'][0]
        key = data['handoffs'][0]['key']
        self.assertIn('chief queue', row['blocker'] or '')
        self.assertEqual((initial['owner'], initial['review_at']), (row['owner'], row['review_at']))
        self.assertIn('1 overdue review waiting for delivery', digest.compose([], [], [], [], [], now, data))
        for update in (dict(reviews_sent=[key]), dict(queue_blocked=False), dict(observed_at='bad'),
                       dict(observed_at='2000-01-01T00:00:00Z')):
            b.atomic(chief / 'trial-wake.json', dict(state, **update))
            data = scan()
            self.assertFalse(data['items'][0]['blocker'])
            self.assertEqual(key, data['handoffs'][0]['key'])
        b.record_review(self.out, 1, key, 'Review replay', 'new evidence', 3, self.now)
        self.assertFalse(scan()['handoffs'])

    def test_lost_review_twice_escalates_but_still_accepts_one_late_result(self):
        self.out.mkdir()
        b.atomic(self.out / 'settings.json', dict(mode='active'))
        def scan():
            return self.refresh(page([issue(1)]), page([], name='pullRequests'))
        scan()
        self.now += 22000
        task, = scan()['handoffs']
        key = task['key']
        chief = self.home / 'chief-of-staff'
        chief.mkdir()
        b.atomic(chief / 'trial-wake.json', dict(reviews_sent=[key, key], review_sent_at={key: self.now}))
        self.assertEqual('triage', scan()['items'][0]['state'])
        self.now += 7300
        for _ in range(2):
            row = scan()['items'][0]
            self.assertEqual(('escalated', 'Chief of staff'), (row['state'], row['owner']))
            self.assertIn('two', row['blocker'])
        pause = self.out.parent / 'PAUSE'
        pause.touch()
        with self.assertRaises(ValueError):
            b.record_review(self.out, 1, key, 'Paused', 'late receipt', 2, self.now)
        pause.unlink()
        b.record_review(self.out, 1, key, 'Replay', 'late receipt', 2, self.now)
        result = scan()
        self.assertEqual('triage', result['items'][0]['state'])
        self.assertFalse(result['handoffs'])

    def test_live_pr_formats_block_a_collision_without_claiming_every_mention(self):
        bodies = [
            ("Codex for @alicon. Refs #891 and #1534. Compare the fossil detour to #748.", {891, 1534}),
            ("Part of #191. Related to #823. Codex for @alicon.", {191, 823}),
            ("Tracks #141. This draft also mentions #191.", {141}),
            ("Refs #214, #887 & #889; unrelated to #891", {214, 887, 889}),
            ("A different owner/repo#112. Refs another/repo#113.", set()),
            ("The pilot on #891 cannot establish #214.", set()),
        ]
        for body, expected in bodies:
            with self.subTest(body=body):
                self.assertEqual(expected, b.references(issue(1596, body=body,
                    closingIssuesReferences=dict(nodes=[]))))
        pr = issue(1596, headRefName='codex/891-landing', body='No keywords', closingIssuesReferences=dict(nodes=[]))
        data = self.refresh(page([issue(891)]), page([pr], name='pullRequests'))
        self.assertEqual([1596], data['items'][0]['prs'])
        self.assertEqual('in-review', data['items'][0]['state'])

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

    def test_automatic_closure_goes_to_chief_with_the_unmet_criterion(self):
        pr = issue(8, closingIssuesReferences={'nodes': [dict(number=1, repository=dict(nameWithOwner=b.PROJECT))]})
        self.refresh(page([issue(1, body='- [ ] confirm trigger')]), page([pr], name='pullRequests'))
        closed = dict(node_id='i1', state='closed', state_reason='completed',
                      url=f'https://api.github.com/repos/{b.PROJECT}/issues/1', updated_at='2026-12-04T00:00:00Z')
        result = self.refresh(page([]), page([], name='pullRequests'), closed)
        event, = result['history']
        self.assertEqual((8, 'Chief of staff', 'confirm trigger'),
                         (event['check_pr'], event['owner'], event['acceptance']))

        self.assertFalse(result['handoffs'])
        b.atomic(self.out / 'settings.json', dict(mode='active'))
        def scan():
            return self.refresh(page([]), page([], name='pullRequests'))
        active = scan()
        task, = active['handoffs']
        self.assertEqual(8, task['check_pr'])
        self.assertEqual(0, active['issues'])
        self.assertEqual(task, scan()['handoffs'][0])
        b.record_review(self.out, 1, task['key'], 'Check Linux', 'Waiting for deploy', 1, self.now)
        self.assertFalse(scan()['handoffs'])
        self.now += 3700
        ticket, = scan()['handoffs']
        self.assertNotEqual(ticket['key'], task['key'])
        b.record_review(self.out, 1, ticket['key'], 'Keep closed', 'Owner confirmed', 1, self.now,
                        closure='intentional')
        self.now += 3700
        final = scan()
        self.assertFalse(final['handoffs'])
        self.assertEqual('intentional', final['history'][-1]['decision'])

    def test_closure_review_retires_on_reopen_or_late_verdict(self):
        self.out.mkdir()
        b.atomic(self.out / 'settings.json', dict(mode='active'))
        pr = issue(8, closingIssuesReferences={'nodes': [
            dict(number=n, repository=dict(nameWithOwner=b.PROJECT)) for n in (1, 2)]})
        self.refresh(page([issue(1), issue(2)]), page([pr], name='pullRequests'))
        def closed(n):
            return dict(node_id=f'i{n}', state='closed', state_reason='completed',
                        url=f'https://api.github.com/repos/{b.PROJECT}/issues/{n}', updated_at='2026-12-04T00:00:00Z')
        empty = page([], name='pullRequests')
        result = self.refresh(page([]), empty, closed(1), closed(2))
        self.assertEqual(2, len(result['handoffs']))
        (self.out / 'verdicts').mkdir(exist_ok=True)
        b.atomic(self.out / 'verdicts/case.json', dict(node='i2', updated_at=closed(2)['updated_at'],
                                                       sent=self.now, state='closed'))
        after = self.refresh(page([issue(1)]), empty)
        self.assertFalse(after['handoffs'])
        self.assertEqual(['reopened', 'verified'], [r['decision'] for r in after['history']])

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


class Pilot(unittest.TestCase):
    def setUp(self):
        import tight_loop as tl
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.qa = Path(temp.name).resolve()
        self.state = self.qa / 'tight-loop'
        self.out = self.state / 'backlog'
        self.out.mkdir(parents=True)
        root = self.qa / 'bench/runs'
        self.trial = root / ('a' * 40) / 'stage/seed-1/stamp/expedition-survival.Foo'
        self.trial.mkdir(parents=True)
        patcher = patch.multiple(tl, STATE=self.state, RUNS=root, QA=self.qa)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.loop = tl.Loop()
        self.now = 1797051761
        self.item = dict(number=887, title='Mushroom injury', labels=['mushroom-bug'],
                         state='needs-replay', prs=[], checkouts=0, report=str(self.trial),
                         review_at=self.now+500, next_action='Check the active pursuer')
        self.config = dict(mode='pilot', issues=[887], daily_attempts=2, timeout_s=1800)
        self.write()

    def write(self):
        b.atomic(self.out / 'snapshot.json', dict(items=[self.item], observed_at=self.now))
        b.atomic(self.out / 'settings.json', self.config)

    def test_queued_is_not_claimed_and_eligibility_matches_the_rolling_budget(self):
        self.item.update(id="i887", body_hash="prior")
        self.write()
        self.loop.scan_bugs(now=self.now)
        pending, = self.loop.queue
        # Closed issues still consume slots. A retry occupies its own slot.
        self.loop.put(dict(claim='closed', state='done', id='older', queued=1, bug=dict(number=1),
                           attempts=2, attempt_times=[self.now-600, self.now-60]))
        item = issue(887, body=f'- Report `{self.trial}`', labels={'nodes': [dict(name='mushroom-bug')]})
        b.atomic(self.out / 'plans.json', {'887': dict(acceptance='original dog alive', owner='QA',
            merge='a'*40, next_action=self.item['next_action'], review_at=self.now-1, evidence=['trigger'])})

        def refresh():
            replies = iter([page([item]), page([], name='pullRequests')])
            targets = {'linux': dict(state='present', revision='a'*40, files=['file'])}
            with patch.object(b, 'workspace', return_value=[]), patch.object(b, 'check_deployments', return_value=targets):
                return b.refresh(self.qa, self.out, self.qa, lambda *a: next(replies), self.now, force=True)['items'][0]

        row = refresh()
        self.assertEqual('queued', row['state'])
        self.assertEqual(self.now - 1, row['review_at'])
        self.assertEqual('trigger', row['evidence'][0])
        self.assertIn('rolling', row['evidence'][-1])
        self.assertEqual(self.now + 85800, row['eligible_at'])
        self.assertFalse(self.loop.can_run_bug(pending, self.now))
        self.now += 85800
        self.assertEqual('queued', refresh()['state'])
        self.assertTrue(self.loop.can_run_bug(pending, self.now))
        self.loop.scan_bugs(now=self.now)
        self.assertEqual([pending['claim']], [j['claim'] for j in self.loop.queue])
        self.loop.put(pending, state='claimed', attempts=1, attempt_times=[self.now])
        row = refresh()
        self.assertEqual('working', row['state'])
        self.assertEqual(['trigger'], row['evidence'])

    def test_unplanned_queue_preserves_the_assignment_and_disabled_budget(self):
        self.config['daily_attempts'] = 0
        self.write()
        self.loop.scan_bugs(now=self.now)
        job, = self.loop.queue
        row = b.describe(issue(887), b.local_state(self.qa, []), [], {}, self.now)
        self.assertEqual(job['assignment'], row['next_action'])
        self.assertFalse(self.loop.can_run_bug(job, self.now))
        self.assertIsNone(b.bug_slot([], 0, self.now))

    def test_observe_freshness_other_owners_and_pause(self):
        for key, val in [('state', 'held'), ('state', 'assigned'), ('prs', [8]), ('checkouts', 1),
                         ('number', 889)]:
            with patch.dict(self.item, {key: val}):
                self.write()
                self.loop.scan_bugs(now=self.now)
                self.assertFalse(self.loop.queue)
        for mode in ('observe', 'unknown'):
            with patch.dict(self.config, mode=mode):
                self.write()
                self.loop.scan_bugs(now=self.now)
                self.assertFalse(self.loop.queue)
        self.write()
        self.loop.scan_bugs(now=self.now+3600)
        self.assertFalse(self.loop.queue)
        self.loop.scan_bugs(now=self.now)
        job, = self.loop.queue
        self.assertEqual('gpt-6.2-sol', job['model'])
        self.assertEqual(1800, job['timeout_s'])
        self.assertIn('Check the active pursuer', job['assignment'])
        self.assertTrue(self.loop.can_run_bug(job, self.now))
        self.config.update(mode='observe')
        self.write()
        self.assertFalse(self.loop.can_run_bug(job, self.now))

    def test_due_review_and_relevant_build_deduplicate(self):
        self.loop.scan_bugs(now=self.now)
        job, = self.loop.queue
        self.loop.put(job, state='done')
        self.loop.scan_bugs(now=self.now+1)
        self.assertEqual([], self.loop.queue)
        self.item.update(replay_build='b'*40)
        self.write()
        self.loop.scan_bugs(now=self.now+10)
        second, = self.loop.queue
        self.assertNotEqual(second['claim'], job['claim'])
        self.loop.put(second, state='done')
        self.loop.scan_bugs(now=self.now+20)
        self.assertEqual([], self.loop.queue)
        self.loop.scan_bugs(now=self.now+510)
        third, = self.loop.queue
        self.loop.put(third, state='done')
        self.loop.scan_bugs(now=self.now+520)
        self.assertEqual([], self.loop.queue)

    def test_abandoned_attempts_escalate_without_launching_again(self):
        self.loop.scan_bugs(now=self.now)
        job, = self.loop.queue
        job = self.loop.put(job, state='claimed', attempts=2, attempt_times=[1, 2])
        with patch('tight_loop.subprocess.Popen') as popen:
            self.loop.launch(job, True)
            popen.assert_not_called()
        self.assertEqual('escalated', self.loop.jobs[job['claim']]['state'])
        self.assertEqual('Chief of staff', self.loop.jobs[job['claim']]['owner'])

    def test_unavailable_network_and_spending_limit_stop_launch(self):
        self.loop.scan_bugs(now=self.now)
        job, = self.loop.queue
        b.atomic(self.out / 'status.json', dict(failures=1))
        self.assertFalse(self.loop.can_run_bug(job, self.now))
        b.atomic(self.out / 'status.json', dict(failures=0))
        self.loop.put(job, attempt_times=[self.now - 60, self.now - 32])
        self.assertFalse(self.loop.can_run_bug(job, self.now))

    def test_two_completed_reviews_same_evidence_escalate_then_allow_changed_experiment(self):
        self.item.update(content_id='same-files')
        self.write()
        for delta in (0, 510):
            self.loop.scan_bugs(now=self.now+delta)
            job, = self.loop.queue
            self.loop.put(job, state='done', attempts=1, result='inconclusive')
        self.item.update(review_at=self.now+511)
        self.write()
        for _ in range(2):
            self.loop.scan_bugs(now=self.now+512)
        self.assertFalse(self.loop.queue)
        self.assertEqual(1, len(list((self.state / 'escalations').glob('*.json'))))
        self.assertEqual(2, len([j for j in self.loop.jobs.values() if j['state'] == 'done']))
        self.item.update(next_action='Force the missing pursuer in a fixture')
        self.write()
        self.loop.scan_bugs(now=self.now+513)
        next_job, = self.loop.queue
        self.assertIn('Force', next_job['assignment'])

    def test_stale_pending_assignment_is_replaced_even_with_same_deadline(self):
        self.loop.scan_bugs(now=self.now)
        job, = self.loop.queue
        self.item.update(next_action='Stage two pursuers')
        self.write()
        self.assertFalse(self.loop.can_run_bug(job, self.now))
        self.loop.scan_bugs(now=self.now+1)
        replacement, = self.loop.queue
        self.assertNotEqual(job['claim'], replacement['claim'])
        self.assertEqual('superseded', self.loop.jobs[job['claim']]['state'])
        self.assertTrue(self.loop.can_run_bug(replacement, self.now+1))

    def test_reviewed_non_exposure_creates_one_detector_claim_instead_of_replaying_the_old_task(self):
        import verdict
        self.item.update(id='node', updated='stamp')
        self.write()
        self.loop.scan_bugs(now=self.now)
        previous, = self.loop.queue
        self.loop.put(previous, state='done', attempts=1)
        plan = dict(owner='Mushroom QA', next_action=self.item['next_action'], review_at=self.now+500,
                    acceptance='The dog remains safe during active pursuit')
        b.atomic(self.out / 'plans.json', {'887': plan})
        packet = dict(action='coverage', number=887, updated_at='stamp', reviewed=True, exposed=False,
                      public=True, run='missed', revision='b'*40, trigger='active pursuit',
                      evidence='No pursuit', experiment='Stage the pursuer', fault='Remove the pursuer')
        self.assertEqual('queued', verdict.coverage(self.out, packet, now=self.now+1))
        self.item['state'] = 'needs-replay'
        b.apply_plan(self.item, b.read(self.out/'plans.json')['887'], None, {}, {}, self.now+2)
        self.write()
        self.loop.scan_bugs(now=self.now+3)
        self.loop.scan_bugs(now=self.now+3)
        job, = self.loop.queue
        self.assertIn('Remove the pursuer', job['assignment'])
        self.assertNotEqual(previous['claim'], job['claim'])
        self.assertTrue(self.loop.can_run_bug(job, self.now+4))

    def test_cli_usage_is_evidence_without_a_price(self):
        log = self.qa / 'worker.log'
        log.write_text('model: gpt-6.2-sol\nreasoning effort: high\nuser\nsecret\ntokens used\n105,449\n')
        self.assertEqual(b.usage(log), dict(model='gpt-6.2-sol', effort='high', tokens=105449))

    def test_background_bedrock_requires_verified_package_smoke_and_live_reader(self):
        import hashlib
        import subprocess
        def git(*args):
            return subprocess.check_output(['git', '-C', str(self.qa), '-c', 'user.name=test',
                                            '-c', 'user.email=test@example.org', *args], text=True).strip()
        host = 'background-bedrock'
        path = 'tools/mushroom-qa/background-bedrock/runner.py'
        (self.qa / path).parent.mkdir(parents=True)
        (self.qa / path).write_bytes(b'paired')
        git('init', '-q')
        git('add', path)
        git('commit', '-qm', 'paired')
        rev = git('rev-parse', 'HEAD')
        lane = self.qa / host
        lane.mkdir()
        for name in ('runner.py', 'gameplay.py', 'rejoin.py'):
            (lane / name).write_bytes(b'paired')
        smoke = self.qa / 'releases/main-qualification/smoke.log'
        smoke.parent.mkdir(parents=True)
        smoke.write_bytes(b'ok')
        sha = hashlib.sha256(b'ok').hexdigest()
        bundle = lane / f'bundle-{sha}.zip'
        bundle.write_bytes(b'ok')
        config = dict(bundle_sha256=sha, linux_gameplay=dict(revision=rev, addon_sha256=sha))
        b.atomic(lane / 'config.json', config)
        receipt = dict(revision=rev, addon_sha256=sha, bundle_sha256=sha,
                       native=dict(verified=True, log=str(smoke), evidence_sha256=sha))
        pin = self.qa / 'releases/production-background-bedrock.json'
        b.atomic(pin, receipt)
        def state():
            pins = b.local_state(self.qa, [])['pins']
            plan = dict(merge=rev, targets=[host], checks={path: 'paired'})
            return b.check_deployments(self.qa, pins, plan)[host]['state']
        self.assertEqual('present', state())
        (lane / 'runner.py').write_text('older reader')
        self.assertEqual('changed', state())
        (lane / 'runner.py').write_bytes(b'paired')
        for file in (smoke, bundle):
            file.write_bytes(b'bad')
            self.assertEqual('unverified', state())
            file.write_bytes(b'ok')
        b.atomic(lane / 'config.json', dict(config, linux_gameplay=dict(revision='b'*40, addon_sha256=sha)))
        self.assertEqual('unverified', state())
        b.atomic(lane / 'config.json', config)
        b.atomic(pin, dict(receipt, pin=dict(exact_revision=rev), native=dict(verified=False)))
        self.assertEqual('unverified', state())

    def test_pin_receipt_requires_fix_ancestry_and_current_content_on_each_host(self):
        import subprocess
        def git(*args):
            return subprocess.check_output(['git', '-C', str(self.qa), '-c', 'user.name=test',
                                            '-c', 'user.email=test@example.org', *args], text=True).strip()

        def commit(contents):
            (self.qa / 'test.js').write_text(contents)
            git('add', 'test.js')
            git('commit', '-qm', 'fixture')
            return git('rev-parse', 'HEAD')

        git('init', '-q')
        original = commit('original')
        fix = commit('guard')
        reverted = commit('removed')
        plan = dict(owner='QA', next_action='Try it', review_at=self.now, acceptance='See recovery',
                    merge=fix, targets=['mac', 'linux'], checks={'test.js': 'guard'})
        pins = dict(mac=dict(revision=fix, installed=fix))
        for rev, installed, state in [(original, original, 'missing'), (reverted, reverted, 'changed'),
                                      (fix, original, 'unverified'), (fix, fix, 'present')]:
            pins['linux'] = dict(revision=rev, installed=installed)
            row = dict(state='triage')
            b.apply_plan(row, plan, self.qa, pins, {}, self.now)
            self.assertEqual(state, row['deployments']['linux']['state'])
            self.assertEqual('awaiting-replay' if state == 'present' else 'awaiting-deployment', row['state'])
        self.assertNotIn('replay_build', row)
        worker = self.qa / 'worker'
        git('clone', '-q', '--no-local', str(self.qa), str(worker))
        updated = commit('better guard')
        pins['linux'] = dict(revision=updated, installed=updated)
        newer = dict(state='triage')
        b.apply_plan(newer, plan, self.qa, pins, row, self.now)
        self.assertIn(updated, newer['replay_build'])

        # An idle worker may never have fetched the newly deployed revision.
        self.assertEqual('unverified', b.check_deployments(worker, pins, plan)['linux']['state'])
        def inspect():
            return b.check_deployments(worker, pins, plan, release_repo=self.qa)['linux']
        self.assertEqual(newer['deployments']['linux'], inspect())
        erased = commit('removed again')
        pins['linux'] = dict(revision=erased, installed=erased)
        self.assertEqual('changed', inspect()['state'])
        pins['linux'] = dict(revision=updated, installed=erased)
        self.assertEqual('unverified', inspect()['state'])
        pins['linux'] = dict(revision='f'*40, installed='f'*40)
        self.assertEqual('unverified', inspect()['state'])


class MissingCheckoutTest(unittest.TestCase):
    def test_keep_inventory_when_ownership_is_uncertain(self):
        import subprocess
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            failure = subprocess.CalledProcessError(128, ['git','worktree','list'], stderr='Operation not permitted: secret')
            with patch.object(b, 'workspace', side_effect=failure):
                stream = iter([page([issue(9)]), page([], name='pullRequests')])
                result = b.refresh(home, home/'inventory', home, lambda *args: next(stream))
            self.assertEqual(1, result['issues'])
            self.assertEqual('operation not permitted', result['unavailable']['workers']['category'])
            self.assertNotIn('secret', json.dumps(result))

class Effort(unittest.TestCase):
    def test_compare_complete_issue_histories_without_crediting_the_last_model(self):
        claims = {1: [dict(model='sol', effort='medium', attempts=1, last_tokens=30, started=100,
                           finished=130, state='done')],
                  2: [dict(model='sol', effort='medium', attempts=2, last_tokens=40, started=200,
                           finished=210, state='done'),
                      dict(model='astra', effort='high', attempts=1, last_tokens=50, started=240,
                           finished=252, state='done')],
                  3: [dict(model='sol', effort='medium', attempts=1, started=300, state='escalated')],
                  4: [dict(state='pending', attempts=0)]}
        events = [dict(number=1, state='closed', sent=160), dict(number=2, state='closed', sent=300),
                  dict(number=2, state='open', sent=320), dict(number=3, state='closed', changed='lost reply')]
        data = b.effort_summary(claims, events)
        self.assertEqual(['mixed routes', 'sol medium'], sorted(data))
        mixed = data['mixed routes']
        self.assertEqual((1, 1, 1, 100), (mixed['verified'], mixed['reopened'], mixed['retries'],
                                        mixed['median_resolution_s']))
        self.assertEqual((90, 22, 1), (mixed['reported_tokens'], mixed['worker_s'], mixed['partial_usage']))
        sol = data['sol medium']
        self.assertEqual((2, 1, 60, 1), (sol['issues'], sol['verified'], sol['median_resolution_s'], sol['escalated']))
        self.assertEqual((1, 1), (sol['partial_usage'], sol['timed']))
        self.assertNotIn('price', str(data))

    def test_never_infer_resolution_from_completion_or_an_old_verdict(self):
        data = b.effort_summary({4: [dict(model='sol', effort='medium', attempts=1, state='done',
                                          started=300, finished=320)]},
                                [dict(number=4, state='closed', sent=200)])
        row = data['sol medium']
        self.assertIsNone(row['median_resolution_s'])
        self.assertEqual(0, row['verified'])
