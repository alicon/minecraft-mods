import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tools/mushroom-qa'))
from class_outcomes import API, REPO, linked_fix, outcomes, advance, cohort, frame_proofs, publish_result, step, verified_pin
from visual_review import REVIEW_PROTOCOL, measurement_claim, measurement_reference, opportunity

BASE = 'a' * 40
LIVE = 'b' * 40
FIX = 'c' * 40
NEWER = 'f' * 40
FRAME = '95-deep-0001.png'
SLUG = 'example-class'


def reference(number, **overrides):
    pr = dict(number=number, repository={'nameWithOwner': REPO}, baseRefName='main',
              mergedAt='2026-12-19T01:00:00Z', mergeCommit={'oid': FIX},
              body=f'Refs #42\n\n<!-- mushroom-visual-fix:{SLUG} -->')
    return {'source': dict(pr, **overrides)}


def page(nodes, cursor=None):
    info = {'hasNextPage': bool(cursor), 'endCursor': cursor}
    return {'data': {'repository': {'issue': {'timelineItems': {'nodes': nodes, 'pageInfo': info}}}}}


class LinkedFixTest(unittest.TestCase):
    def test_reads_only_cross_references_and_selects_the_latest_qualified_merge_across_pages(self):
        github = Mock()
        github.call.side_effect = [
            page([reference(4, mergedAt='2026-12-18T01:00:00Z'), {'source': {}}, reference(5, mergedAt=None),
                  reference(6, baseRefName='feature'), reference(7, repository={'nameWithOwner': 'another/fork'}),
                  reference(8, mergeCommit=None), reference(9, mergeCommit={'oid': 'bad'})], 'next'),
            page([reference(10, body=f'quote <!-- mushroom-visual-fix:{SLUG} -->'), reference(11, body=None),
                  reference(12, body='<!-- mushroom-visual-fix:other -->'),
                  reference(13, mergedAt='2026-12-18T19:00:00Z', mergeCommit={'oid': NEWER}),
                  reference(4, mergedAt='2026-12-18T01:00:00Z')])]
        self.assertEqual(linked_fix(github, 42, SLUG),
                         dict(number=13, merged_at='2026-12-18T19:00:00Z', merge_commit_sha=NEWER))
        self.assertEqual(github.call.call_count, 2)
        for call, cursor in zip(github.call.call_args_list, [None, 'next']):
            route, body = call.args
            self.assertEqual(route, '/graphql')
            self.assertIn('CROSS_REFERENCED_EVENT', body['query'])
            self.assertEqual(body['variables']['cursor'], cursor)
            self.assertEqual(body['variables']['issue'], 42)

    def test_rejects_incomplete_results_even_after_finding_a_fix(self):
        for second in (page(None), page([None]), dict(page([]), errors=[{'message': 'partial'}]), page([], 'next'),
                       {'data': {'repository': {'issue': None}}}):
            github = Mock()
            github.call.side_effect = [page([reference(1)], 'next'), second]
            with self.subTest(response=second), self.assertRaises(ValueError):
                linked_fix(github, 42, SLUG)


class GitHub:
    def __init__(self):
        self.issue = None
        self.comments = []
        self.commits = 0
        self.fix = None
        self.compare = 'ahead'
        self.writes = []

    def call(self, route, body=None, method=None):
        if route == '/user':
            return {'login': 'example'}
        route = route.split('?')[0].removeprefix(API + '/')
        if route == 'issues' and body is None:
            return [self.issue] if self.issue else []
        if route == 'issues':
            self.issue = dict(body, number=42, state='open')
            return self.issue
        if route.startswith('git/ref/'):
            raise HTTPError(route, 404, 'Missing ref', {}, None)
        if route in ('git/blobs', 'git/trees', 'git/refs'):
            return {'sha': 'd' * 40}
        if route == 'git/commits':
            self.commits += 1
            return {'sha': 'e' * 40}
        if route == '/graphql' and body['variables']['issue'] == 42:
            if not self.fix:
                return page([])
            return page([reference(self.fix['number'], mergedAt=self.fix['merged_at'], body=self.fix['body'],
                                   baseRefName=self.fix['base']['ref'], mergeCommit={'oid': self.fix['merge_commit_sha']})])
        if route in (f'compare/{FIX}...{LIVE}', f'compare/{FIX}...{NEWER}'):
            return {'status': self.compare}
        if route == 'issues/42/comments':
            if body:
                self.comments.append(dict(body, user={'login': 'example'}))
            return self.comments
        if route == 'issues/42':
            if body:
                self.issue.update(body)
                self.writes.append(body['state'])
            return self.issue
        raise AssertionError(route)


class OutcomesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.runs = self.home / 'bench/runs'
        self.path = self.home / 'meta-supervisor/visual-classes' / (SLUG + '.json')
        self.github = GitHub()
        self.factory = Mock(return_value=self.github)

    def save(self, path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value))

    def trial(self, rev, number, at, *, status='passed', stage='prepared-stronghold', rung='reach-portal-room'):
        trial = self.runs / rev / rung / f'seed-{number}-ace' / 'stamp' / f'expedition-survival.run{number}'
        (trial / 'progress-screenshots').mkdir(parents=True)
        (trial / 'progress-screenshots' / FRAME).write_bytes(b'\x89PNG\r\n\x1a\nfixture')
        for name, value in [('status', status), ('start', ''), ('source-build.txt', f'Revision {rev}\n'),
                            ('campaign-launch', f'mode=restore\nstage={stage}\nwalk_driver=baritone\n'),
                            ('playtest.log', f'Started the Survival controller. Stage {stage}, policy rules.\n')]:
            path = trial / name
            path.write_text(value)
            time = at - 5 if name == 'start' else at
            os.utime(path, (time, time))
        return trial

    def incident(self, trials):
        history = []
        for trial in trials:
            path = trial / 'visual-review.json'
            self.save(path, {'class': SLUG, 'rule': 'Example rule', 'player_would': 'Example action',
                             'confidence': 1, 'evidence_frames': [FRAME]})
            history.append({'report': str(path.relative_to(self.home)), 'run': trial.name,
                            'at': (trial / 'status').stat().st_mtime})
        return {'scenario': SLUG, 'scope': 'visual', 'history': history}

    def review(self, trial, index, result, protocol=REVIEW_PROTOCOL):
        claim = measurement_claim({'id': SLUG, 'protocol': protocol}, trial)
        folder = self.home / 'tight-loop/workers' / claim
        self.save(folder / 'receipt.json', {'result': f'https://github.com/alicon/minecraft-mods/issues/553#issuecomment-{index}'})
        self.save(folder / 'measurement.json', {'class': SLUG, 'outcome': result,
                                                 'evidence_frames': [FRAME] if result != 'unclear' else []})

    def test_measurement_follows_the_workers_public_thread_after_rollover(self):
        trial = self.natural(BASE, 1, 120)
        self.review(trial, 72, 'present')
        request = dict(id=SLUG, slug=SLUG, protocol=REVIEW_PROTOCOL)
        rows = [opportunity(self.home / 'bench/runs', trial)]
        worker = self.home / 'tight-loop/workers' / measurement_claim(request, trial)
        self.assertEqual(len(outcomes(self.home, request, rows)), 1)
        for issue in (2598, 3001):
            url = f'https://github.com/alicon/minecraft-mods/issues/{issue}#issuecomment-72'
            self.save(worker / 'receipt.json', dict(result=url))
            self.assertFalse(outcomes(self.home, request, rows))
            self.save(worker / 'review-issue.json', dict(issue=issue))
            self.assertEqual(outcomes(self.home, request, rows)[0]['url'], url)
            self.save(worker / 'receipt.json', dict(result=url.replace('alicon/', 'another/')))
            self.assertFalse(outcomes(self.home, request, rows))

    def pin(self, revision=LIVE, at='1970-01-01T00:06:40Z'):
        self.github.fix = {'number': 43, 'merged_at': '1970-01-01T00:05:00Z', 'merge_commit_sha': FIX,
                           'base': {'ref': 'main'}, 'body': f'Refs #42\n\n<!-- mushroom-visual-fix:{SLUG} -->'}
        live = {'enabled': True, 'exact_revision': revision}
        self.save(self.home / 'releases/production-mac-java.json',
                  {'revision': revision, 'at': at, 'pin': live,
                   'native': {'verified': True, 'run': 'smoke-123'}})
        self.save(self.home / 'dads-beast/pool-config.json', {'fleet_campaign_rollout': {'mac': live}})

    def check(self, now, item=None):
        step(self.home, {'incident': item} if item else {}, now, github_factory=self.factory)
        return json.loads(self.path.read_text())

    def test_public_natural_seed_without_archive_suffix_is_a_fresh_opportunity(self):
        def unsuffixed(number, mode):
            trial = self.trial(BASE, number, 120 + number, stage='stone', rung='S1-stone')
            seed_dir = trial.parents[1]
            natural_dir = seed_dir.with_name(f'seed-{number}')
            seed_dir.rename(natural_dir)
            trial = natural_dir / trial.parent.name / trial.name
            (trial / 'campaign-launch').write_text(f'mode={mode}\nstage=stone\nwalk_driver=baritone\n')
            return trial

        natural = unsuffixed(-42, 'fresh')
        self.assertEqual(opportunity(self.runs, natural)['seed'], '-42')
        self.assertIsNone(opportunity(self.runs, unsuffixed(42, 'restore')))

    def natural(self, rev, number, at):
        trial = self.trial(rev, number, at, stage='stone', rung='S1-stone')
        (trial / 'campaign-launch').write_text('mode=fresh\nstage=stone\nwalk_driver=baritone\n')
        return trial

    def test_request_only_missing_natural_starts_then_match_baseline_on_verified_source(self):
        anchor = self.natural(BASE, 1, 120)
        other = [self.natural(NEWER, n, 100 + n) for n in (2, 3)]
        self.assertNotIn('replay', self.check(200, self.incident([*other, anchor])))
        self.pin()
        pending = self.check(500)['replay']
        self.assertEqual((pending['side'], pending['revision']), ('before', BASE))
        first, second = pending['seeds']
        self.assertEqual(len({'1', first, second}), 3)
        self.natural(BASE, first, 510)
        self.assertEqual(self.check(800)['replay']['seeds'], [second])
        self.natural(BASE, second, 810)
        self.github.compare = 'diverged'
        self.assertNotIn('replay', self.check(1100))
        self.github.compare = 'ahead'
        after = self.check(1400)['replay']
        self.assertEqual((after['side'], after['revision']), ('after', LIVE))
        self.assertEqual(set(after['seeds']), {'1', first, second})
        self.natural(LIVE, first, 1410)
        self.pin(NEWER, '1970-01-01T00:25:00Z')
        remaining = self.check(1700)['replay']
        self.assertEqual(remaining['revision'], LIVE)
        self.assertEqual(set(remaining['seeds']), {'1', second})
        self.natural(LIVE, second, 1710)
        self.natural(LIVE, 1, 1720)
        case = self.check(2000)
        self.assertNotIn('replay', case)
        self.assertEqual(case['status'], 'waiting for explicit frame reviews')
        self.assertEqual(self.github.writes, [])

    def test_cannot_replay_an_anchor_newer_than_its_linked_fix_as_a_baseline(self):
        other = [self.natural(NEWER, n, 300 + n) for n in (2, 3)]
        anchor = self.natural(BASE, 1, 320)
        self.pin()
        self.assertNotIn('replay', self.check(500, self.incident([*other, anchor])))

    def test_prepared_starts_are_never_filled_with_fresh_worlds(self):
        anchor = self.trial(BASE, 1, 120)
        other = [self.trial(NEWER, n, 100 + n) for n in (2, 3)]
        self.pin()
        pending = self.check(500, self.incident([*other, anchor]))['replay']
        self.assertEqual((pending['side'], pending['revision'], pending['seeds']), ('before', BASE, []))

    def test_files_three_public_proofs_once_and_recovers_after_local_acknowledgment_loss(self):
        trials = [self.trial(BASE, n, 100 + n) for n in range(4)]
        (trials[0] / '.mushroom-private-benchmark').touch()
        item = self.incident(trials)
        self.assertEqual(len(frame_proofs(self.home, item)), 3)
        self.assertEqual(self.check(200, item)['issue'], 42)
        self.factory.assert_called_once_with(self.home)
        body = self.github.issue['body']
        self.assertEqual(body.count('https://raw.githubusercontent.com/'), 3)
        self.assertNotIn('run0', body)
        self.assertIn('3 distinct public trial occurrences', body)
        self.path.unlink()
        self.assertEqual(self.check(201, item)['issue'], 42)
        self.assertEqual(self.github.commits, 1)

    def test_live_evidence_closes_then_reopens_same_issue(self):
        before = [self.trial(BASE, n, 100 + n) for n in range(3)]
        self.check(200, self.incident(before))
        for i, trial in enumerate(before):
            self.review(trial, i, 'absent' if i == 0 else 'present')
        self.pin()
        first = self.trial(LIVE, 3, 453)
        self.review(first, 3, 'absent')
        collecting = self.check(500)
        self.assertEqual(collecting['status'], 'waiting for comparable live opportunities')
        self.assertEqual(collecting['available_live_opportunities'], 1)
        self.assertEqual(next(iter(collecting['collecting'].values()))['trials'][0]['trial'], str(first))
        after = [first, *(self.trial(LIVE, n, 600 + n) for n in range(4, 6))]
        self.trial(LIVE, 6, 450, stage='other')
        self.trial(LIVE, 7, 390)
        self.trial(LIVE, 8, 450, status='blocked')
        case = self.check(800)
        self.assertEqual(case['status'], 'waiting for explicit frame reviews')
        self.assertEqual(case['verified_pin']['revision'], LIVE)
        self.assertEqual(len(case['batches'][0]['after']), 1)
        self.assertEqual(self.github.writes, [])
        for i, trial in enumerate(after):
            self.review(trial, i + 3, 'absent')
        self.assertEqual(self.check(1100)['status'], 'measured; issue closed')
        # Public baseline reviews remain measurable after the original native frames age out.
        for trial in before:
            (trial / 'progress-screenshots' / FRAME).unlink()
        later = [self.trial(LIVE, n, 1200 + n) for n in range(9, 12)]
        for i, trial in enumerate(later):
            self.review(trial, i + 9, 'present')
        self.assertEqual(self.check(88_000)['status'], 'measured; issue open')
        self.assertEqual(self.github.writes, ['closed', 'open'])
        self.assertIn('**2/3**', self.github.comments[0]['body'])
        self.assertIn('**0/3**', self.github.comments[0]['body'])
        self.assertIn('**3/3**', self.github.comments[1]['body'])

    def test_unverified_pin_and_inconclusive_evidence_do_not_change_issue(self):
        before = [self.trial(BASE, n, 100 + n) for n in range(3)]
        case = self.check(200, self.incident(before))
        self.pin()
        self.github.compare = 'diverged'
        self.assertIsNone(verified_pin(self.github, self.home, self.github.fix))
        for missing in ('unclear', 'absent'):
            rows = [{'run': n, 'outcome': missing, 'url': 'proof'} for n in range(3)]
            self.assertIsNone(publish_result(self.github, case, {'before': rows, 'after': rows}, 'example'))
        self.assertEqual(self.github.writes, [])

    def test_exact_baseline_can_finish_after_a_fast_fix_without_switching_source(self):
        baseline = self.trial(BASE, 1, 120)
        other = [self.trial(LIVE, n, 100 + n) for n in (2, 3)]
        self.check(200, self.incident([*other, baseline]))
        self.pin()
        first = self.trial(BASE, 4, 410)
        second = self.trial(BASE, 5, 420)
        self.trial(BASE, 6, 430, stage='another-stage')
        self.trial(LIVE, 7, 440)
        case = self.check(500)
        self.assertEqual([row['trial'] for row in case['baseline']], list(map(str, (baseline, second, first))))
        self.assertEqual(case['baseline_after_merge'], 2)
        self.assertEqual((case['replay']['side'], case['replay']['revision']), ('after', LIVE))
        self.assertEqual(set(case['replay']['seeds']), {'1', '5'})

    def test_exact_after_replays_can_finish_after_the_live_pin_advances(self):
        before = [self.trial(BASE, n, 100 + n) for n in range(3)]
        self.check(200, self.incident(before))
        self.pin()
        self.assertEqual(self.check(500)['available_live_opportunities'], 0)

        self.pin(NEWER, '1970-01-01T00:10:00Z')
        first = self.trial(LIVE, 3, 650)
        newer = self.trial(NEWER, 4, 660)
        collecting = self.check(800)
        self.assertEqual(collecting['verified_pin']['revision'], NEWER)
        self.assertEqual(collecting['available_live_opportunities'], 1)
        self.assertEqual(collecting['batches'], [])

        remaining = [self.trial(LIVE, 5, 900), self.trial(LIVE, 6, 910)]
        case = self.check(1100)
        batch = case['batches'][0]
        self.assertEqual(batch['pin']['revision'], LIVE)
        self.assertEqual([row['trial'] for row in batch['trials']], list(map(str, [first, *remaining])))
        self.assertNotIn(str(newer), case['request']['trials'])

    def test_inconclusive_batch_can_close_when_unclear_frames_cannot_change_direction(self):
        before = [self.trial(BASE, n, 100 + n) for n in range(3)]
        self.check(200, self.incident(before))
        self.pin()
        for n, (trial, result) in enumerate(zip(before, ['present', 'present', 'unclear'])):
            self.review(trial, n, result)
        case = self.check(500)
        after = [self.trial(LIVE, n, 550 + n) for n in range(3, 6)]
        after_rows = [{'run': trial.name, 'outcome': result, 'url': f'https://github.com/alicon/minecraft-mods/issues/553#issuecomment-{n+10}'}
                      for n, (trial, result) in enumerate(zip(after, ['present', 'absent', 'unclear']))]
        batch = {'id': 'earlier-batch', 'pin': case['verified_pin'], 'finished': 600, 'disposition': 'inconclusive',
                 'before': case['baseline_reviews'], 'after': after_rows,
                 'trials': [opportunity(self.runs, trial) for trial in after]}
        case['batches'] = [batch]
        self.save(self.path, case)
        self.assertEqual(self.check(800)['status'], 'inconclusive frame evidence')
        self.assertEqual(self.github.writes, [])

        after_rows[0]['outcome'] = 'absent'
        case['check_after'] = 900
        self.save(self.path, case)
        self.assertEqual(self.check(1100)['status'], 'measured; issue closed')
        self.assertEqual(self.github.writes, ['closed'])
        self.assertIn('**2–3/3**', self.github.comments[0]['body'])
        self.assertIn('**0–1/3**', self.github.comments[0]['body'])
        self.assertIn('· unclear ·', self.github.comments[0]['body'])

    def test_reopens_inconclusive_legacy_cohort_once_and_keeps_its_proof(self):
        baseline = [self.trial(BASE, n, 100 + n) for n in range(3)]
        case = self.check(200, self.incident(baseline))
        action, frames = measurement_reference(self.runs, baseline[-1], SLUG)
        self.assertEqual((action, frames), ('Example action', (baseline[-1] / 'progress-screenshots' / FRAME,)))
        self.pin()
        live = [self.trial(LIVE, n, 450 + n) for n in range(3, 6)]
        rows = [{'run': trial.name, 'outcome': 'unclear', 'url': 'legacy', 'frames': []}
                for trial in baseline + live]
        case.pop('request')
        case['baseline_reviews'] = rows[:3]
        case['batches'] = [dict(id='legacy', trials=[opportunity(self.runs, trial) for trial in live],
                                pin=verified_pin(self.github, self.home, self.github.fix),
                                before=rows[:3], after=rows[3:], disposition='inconclusive', finished=499)]
        self.save(self.path, case)
        reopened = self.check(500)
        self.assertEqual(reopened['request']['trials'], [row['trial'] for row in case['baseline']] + list(map(str, live)))
        self.assertEqual(reopened['request']['protocol'], REVIEW_PROTOCOL)
        self.assertEqual(reopened['batches'][0], case['batches'][0])
        self.assertEqual(reopened['batches'][1]['after'], [])
        for i, trial in enumerate(baseline + live):
            self.review(trial, i, 'unclear')
        self.assertEqual(self.check(800)['status'], 'inconclusive frame evidence')
        subsequent = self.check(1100)
        self.assertEqual(subsequent['status'], 'inconclusive frame evidence')
        self.assertEqual(len(subsequent['batches']), 2)
        self.assertEqual(self.github.writes, [])

    def test_comparable_cohort_excludes_wrong_source_and_linked_metadata(self):
        good = self.trial(BASE, 1, 100)
        wrong = self.trial(BASE, 2, 101)
        (wrong / 'source-build.txt').write_text(f'Revision {LIVE}\n')
        linked = self.trial(BASE, 3, 102)
        (linked / 'status').unlink()
        (linked / 'status').symlink_to(good / 'status')
        different_policy = self.trial(BASE, 4, 103)
        (different_policy / 'playtest.log').write_text(
            'Started the Survival controller. Stage prepared-stronghold, policy fleet-hybrid.')
        anchor = opportunity(self.runs, good)
        self.assertEqual(cohort(self.home, anchor, BASE), [anchor])


if __name__ == '__main__':
    unittest.main()
