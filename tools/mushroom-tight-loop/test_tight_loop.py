import time
from datetime import datetime, timezone
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

import tight_loop as tl

FAILED_LINE = ('REVIEW OlLJvj reach-portal-room  failed    span  144 trap   42 circ   0 brk 70 watch    0 eyes12>12  fr  87  '
               '| AssertionError [ERR_ASSERTION]: The stronghold route became unsafe | sheet: /tmp/sheets/OlLJvj.png')
SLOW_LINE = ('REVIEW fjn1Jw reach-portal-room  finished  span  392 trap    0 circ   0 brk 65 watch    0 eyes12>12  fr 242 '
             'hollow-arrival;hollow-arrival | no error | sheet: /tmp/sheets/fjn1Jw.png')
QUICK_LINE = ('REVIEW CzRV31 locate-stronghold  finished  span   15 trap    0 circ   0 brk  0 watch    0 eyes12>11  fr   9  '
              '| no error | sheet: /tmp/sheets/CzRV31.png')


class ProgressReviewTests(unittest.TestCase):
    def motion(self, counters, stationary=False):
        rows = []
        for section, count in enumerate(counters):
            for tick in range(30):
                at = datetime.fromtimestamp(section * 30 + tick, timezone.utc).isoformat()
                position = [0 if stationary else 6 * (tick % 2), 64, 0]
                rows.append(dict(at=at, action='go_to', observation=dict(position=position)))
            if count is not None:
                rows.append(dict(at=at, action='objective_progress', objective='walk', completed=count))
        return self.stats(rows)

    def stats(self, rows):
        with tempfile.TemporaryDirectory() as root:
            trial = Path(root, 'expedition-survival.sample')
            trial.mkdir()
            (trial / 'status').write_text('finished')
            (trial / 'actions.jsonl').write_text(''.join(json.dumps(row) + '\n' for row in rows))
            stats = subprocess.check_output([sys.executable, '-I', str(Path(__file__).with_name('sweep.py')),
                                             str(trial)], text=True)
        return tl.parse_review('REVIEW ' + stats.strip() + ' | no error | sheet: none')

    def test_first_night_wait_only_offsets_elapsed_time_when_the_bed_opens(self):
        # vxMXNy slept as soon as the sun set. Keep raw wall time in the report.
        def check(start=78, end=645, screen='InBedChatScreen', waited=True, sleep_at=625):
            def row(second, action, **fields):
                at = datetime.fromtimestamp(second, timezone.utc).isoformat()
                return dict(at=at, action=action, **fields)

            return self.stats([
                row(0, 'observe', observation=dict(timeOfDay=start, inWorld=True)),
                row(300, 'stationary_activity', activity='before-bed' if waited else 'cooking'),
                row(sleep_at, 'observe', observation=dict(timeOfDay=12565, inWorld=True)),
                row(sleep_at, 'interact_block', observation=dict(success=True, screenOpened=screen)),
                row(end, 'observe', observation=dict(timeOfDay=61, inWorld=True)),
            ])

        on_time = check()
        self.assertEqual(on_time['span'], 645)
        self.assertIsNone(tl.worth_a_look('finished', on_time))
        self.assertEqual(tl.worth_a_look('failed', on_time), 'failed')
        for signal in ['trap', 'circ']:
            self.assertEqual(tl.worth_a_look('finished', dict(on_time, **{signal: 100})), 'stuck')
        for slow in [check(start=12000), check(end=950), check(screen=None), check(waited=False),
                     check(sleep_at=305), dict(on_time, findings=['pacing'])]:
            self.assertEqual(tl.worth_a_look('finished', slow), 'slow')

    def test_outings_completed_together_do_not_add_up_to_one_stall(self):
        # TjK9aQ, BjWeDs and EGOxSg each made six verified returns with Mushroom.
        review = self.motion(range(1, 7))
        self.assertEqual(review['circ'], 30)
        self.assertIsNone(tl.worth_a_look('finished', review))
        self.assertEqual(tl.worth_a_look('failed', review), 'failed')

    def test_a_completed_outing_does_not_erase_a_long_loop_before_or_after_it(self):
        for counts in [[None, None, 1, 2], [1, 1, 1, 1], [1, 0, '2', True], [True] * 3, [None] * 3]:
            with self.subTest(counts=counts):
                review = self.motion(counts)
                self.assertEqual(review['circ'], 90)
                self.assertEqual(tl.worth_a_look('finished', review), 'stuck')

    def test_mining_new_blocks_is_progress_but_same_spot_and_failed_swings_are_not(self):
        # tqIbHp broke 78 blocks during the windows reported as trapped.
        def mine(*, broken=True, unique=True, loop=False, seconds=120):
            rows = []
            for tick in range(seconds):
                at = datetime.fromtimestamp(tick, timezone.utc).isoformat()
                x = 6 * (tick % 2) if loop else 0
                rows.append(dict(at=at, action='go_to', observation=dict(position=[x, 64, 0])))
                if tick % 10 == 0:
                    pos = [tick // 10 if unique else 0, 63, 0]
                    rows.append(dict(at=at, action='break_block', args=dict(pos=pos),
                                     observation=dict(broken=broken)))
            return self.stats(rows)

        self.assertEqual(mine()['trap'], 0)
        self.assertEqual(mine(unique=False)['trap'], 118)
        self.assertEqual(mine(broken=False)['trap'], 119)
        self.assertEqual(mine(loop=True)['circ'], 120)
        self.assertEqual(tl.worth_a_look('finished', mine(seconds=320)), 'slow')
        self.assertEqual(tl.worth_a_look('failed', mine()), 'failed')

    def test_stationary_player_still_gets_reviewed(self):
        review = self.motion([None] * 4, stationary=True)
        self.assertEqual(review['circ'], 0)
        self.assertEqual(tl.worth_a_look('finished', review), 'stuck')


class ReviewThreadTest(unittest.TestCase):
    def setUp(self):
        state = tempfile.TemporaryDirectory()
        self.addCleanup(state.cleanup)
        override = patch.object(tl, 'STATE', Path(state.name))
        override.start()
        self.addCleanup(override.stop)
        self.folder = tl.STATE / 'worker'
        self.folder.mkdir()
        self.body = self.folder / 'public.md'
        self.body.write_text('<!-- mushroom-review-abc -->')
        self.full = subprocess.CalledProcessError(1, 'gh', stderr=
            'GraphQL: Commenting is disabled on issues with more than 2500 comments (addComment)')

    def test_full_thread_opens_one_successor_and_reuses_the_same_answer(self):
        with patch.object(tl, 'gh', side_effect=[self.full, '', 'https://github.com/a/b/issues/3001',
                                                'posted', 'also posted']) as gh:
            self.assertEqual(tl.publish_review(self.body, 'tester'), 'posted')
            self.assertEqual(tl.next_review_issue(2598, 'tester'), 3001)
            self.assertEqual(tl.publish_review(self.body, 'tester'), 'also posted')
        self.assertEqual([call.args[2] for call in gh.call_args_list if call.args[:2] == ('issue', 'comment')],
                         ['2598', '3001', '3001'])
        self.assertEqual(tl.review_issue(self.folder), 3001)

    def test_retry_checks_original_destination_after_another_worker_rolls_over(self):
        with patch.object(tl, 'gh', return_value='found') as gh:
            for number in (553, 2598):
                self.assertEqual(tl.existing_review(self.folder, 'tester', 'mushroom-review-abc'), 'found')
                self.assertIn(f'/issues/{number}/comments?', gh.call_args.args[2])
                self.assertIn('index("<!-- mushroom-review-abc -->")', gh.call_args.args[-1])
                tl.save(self.folder / 'review-issue.json', dict(issue=2598))
                tl.save(tl.STATE / 'review-issue.json', dict(issue=3001))

    def test_recover_created_thread_without_creating_a_duplicate(self):
        with patch.object(tl, 'gh', side_effect=[self.full, '3001', 'posted']) as gh:
            self.assertEqual(tl.publish_review(self.body, 'tester'), 'posted')
            self.assertEqual(gh.call_args.args[2], '3001')
            self.assertEqual(gh.call_count, 3)

    def test_unrelated_errors_never_create_an_issue_or_retry_a_write(self):
        denied = subprocess.CalledProcessError(1, 'gh', stderr='rate limit exceeded')
        with patch.object(tl, 'gh', side_effect=denied) as gh:
            with self.assertRaises(subprocess.CalledProcessError):
                tl.publish_review(self.body, 'tester')
            self.assertEqual(gh.call_count, 1)
            self.assertEqual(tl.review_issue(self.folder), 2598)


class ReviewTest(unittest.TestCase):
    def test_failure_note_uses_earliest_cited_frame_and_preserves_native_tags(self):
        with tempfile.TemporaryDirectory() as root:
            trial = Path(root) / 'expedition-survival.abcdef'
            frames = trial / 'progress-screenshots'
            frames.mkdir(parents=True)
            for i in (0, 4, 8):
                shot = frames / f'95-deep-{i:04}.png'
                shot.touch()
                os.utime(shot, (100 + i, 100 + i))
            job = dict(why='failed', trial=str(trial))
            review = dict(evidence_frames=['95-deep-0008.png', '95-deep-0004.png'], confidence=0.85,
                          rule='Seek cover', player_would='Turn', **{'class': 'wrong-target'})
            path = trial / 'postmortem.json'
            native = dict(run=trial.name, verified_tags={'death:lava': {'line': 322}})
            tl.save(path, native)
            with patch.object(tl, 'trial_allowed', return_value=True):
                citation = {'cause': 'Doorway blocked.', 'class': 'blocked-door',
                            'confidence': 0.8, 'evidence_frames': ['95-deep-0004.png']}
                tl.attach_failure_note(job, None, dict(citation, evidence_frames=['95-deep-0999.png']))
                self.assertEqual(json.loads(path.read_text()), native)
                tl.attach_failure_note(job, None, citation)
                note = json.loads(path.read_text())['film_review']
                self.assertEqual((note['tag'], note['seconds_from_first_frame']), ('blocked-door', 4))
                self.assertFalse((trial / 'visual-review.json').exists())
                tl.save(path, native)
                tl.attach_failure_note(job, review, 'two\nlines')
                self.assertEqual(json.loads(path.read_text()), native)
                tl.attach_failure_note(job, review, 'The player turned into lava.')
                record = json.loads(path.read_text())
                self.assertEqual(record['verified_tags'], native['verified_tags'])
                self.assertEqual(record['film_review']['first_frame'], '95-deep-0004.png')
                self.assertEqual(record['film_review']['seconds_from_first_frame'], 4)
                self.assertEqual(record['film_review']['tag'], 'wrong-target')
                tl.save(path, native)
                (frames / '95-deep-0004.png').unlink()
                tl.attach_failure_note(job, review, 'Stale citation')
                self.assertEqual(json.loads(path.read_text()), native)
            with patch.object(tl, 'trial_allowed', return_value=False):
                tl.attach_failure_note(job, review, 'Private')
                self.assertEqual(json.loads(path.read_text()), native)

    def test_fix_capable_worker_requests_paired_frames_without_an_optional_review(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            job = dict(why='failed', claim='test', id='abc', trial=directory, revision='b' * 40,
                       public_only=False, rung='stone', review_line=FAILED_LINE)
            with patch.object(tl, 'trial_allowed', return_value=True), patch.object(tl, 'gh'), \
                    patch.object(tl, 'existing_review', return_value=None), patch.object(tl, 'worker_checkout', return_value=folder), \
                    patch.object(tl, 'worker_prompt', return_value=''), patch.object(tl, 'worker_harness', return_value='codex'), \
                    patch('visual_review.paired_frames', side_effect=InterruptedError('pair requested')), \
                    patch.object(tl.subprocess, 'run', side_effect=RuntimeError('pair skipped')), \
                    patch.object(tl.budget, 'reserve_review') as reserve:
                with self.assertRaisesRegex(InterruptedError, 'pair requested'):
                    tl.worker(job, folder, 0)
                reserve.assert_not_called()

    def test_repeat_failure_keeps_rules_receipt_without_another_model_or_post(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            job = dict(why='failed', claim='test', id='abc', trial=directory, revision='b' * 40,
                       public_only=True, rung='stone', review_line=FAILED_LINE)
            with patch.object(tl, 'trial_allowed', return_value=True), patch.object(tl, 'gh'), \
                    patch.object(tl, 'existing_review', return_value=None), patch.object(tl, 'worker_checkout', return_value=folder), \
                    patch.object(tl, 'worker_prompt', return_value=''), patch.object(tl, 'worker_harness', return_value='codex'), \
                    patch.object(tl.budget, 'reserve_review', return_value='repeat'), \
                    patch.object(tl.subprocess, 'run') as run, patch.object(tl, 'publish_review') as post:
                tl.worker(job, folder, 0)
                self.assertEqual(json.loads((folder / 'receipt.json').read_text())['result'], 'Rules only (repeat)')
                run.assert_not_called()
                post.assert_not_called()

    def test_patterns_keep_reason_drill_and_rule_evidence_but_ignore_coordinates(self):
        job = dict(why='failed', public_only=True, rung='stone', review_line=FAILED_LINE.replace('unsafe', 'unsafe at 10'))
        key = tl.review_pattern(job)
        self.assertTrue(key)
        self.assertEqual(tl.review_pattern(dict(job, review_line=job['review_line'].replace('at 10', 'at 99'))), key)
        for line in (FAILED_LINE.replace('REVIEW ', 'REVIEW verified death:lava  '), FAILED_LINE.replace('unsafe','unsafe at 10').replace('REVIEW ', 'REVIEW verified death:lava  ')):
            self.assertNotEqual(tl.review_pattern(dict(job, review_line=line)), key)
        self.assertNotEqual(tl.review_pattern(dict(job, rung='log')), key)
        self.assertIsNone(tl.review_pattern(dict(job, public_only=False)))
        self.assertIsNone(tl.review_pattern(dict(job, why='class measurement')))
        self.assertIsNone(tl.review_pattern(dict(job, why='sampled pass')))
        self.assertIsNone(tl.review_pattern(dict(job, bug={'number': 1})))
        self.assertTrue(tl.review_pattern(dict(job, why='bedrock-failed', scope='bedrock', review_line='Switch failed: lost 4')))

    def test_reads_the_review_line(self):
        review = tl.parse_review(FAILED_LINE)
        self.assertEqual((review['span'], review['trap'], review['circ']), (144, 42, 0))
        self.assertIn('became unsafe', review['error'])
        self.assertEqual(review['sheet'], '/tmp/sheets/OlLJvj.png')
        self.assertEqual(tl.parse_review(SLOW_LINE)['findings'], ['hollow-arrival', 'hollow-arrival'])

    def test_failures_and_slow_passes_get_a_worker_quick_passes_do_not(self):
        self.assertEqual(tl.worth_a_look('failed', tl.parse_review(FAILED_LINE)), 'failed')
        self.assertEqual(tl.worth_a_look('finished', tl.parse_review(SLOW_LINE)), 'slow')
        self.assertIsNone(tl.worth_a_look('finished', tl.parse_review(QUICK_LINE)))

    def test_trial_parts(self):
        path = Path('/x/bench/runs/99b6c80d/reach-portal-room/seed-1/2026/expedition-survival.fjn1Jw')
        self.assertEqual(tl.trial_parts(path), ('99b6c80d', 'reach-portal-room', 'fjn1Jw'))


class ScheduleTest(unittest.TestCase):
    def test_creative_trials_use_the_scenario_as_rung(self):
        path = tl.CREATIVE / ('a' * 40) / 'companion-feed' / 'seed--5' / '20261210T0000Z-standing-mac' / 'expedition-survival.Ab1'
        self.assertEqual(tl.root_of(path), tl.CREATIVE)
        self.assertEqual(tl.trial_parts(path), ('a' * 40, 'companion-feed', 'Ab1'))
        self.assertEqual(tl.root_of(tl.RUNS / 'x'), tl.RUNS)

    def test_one_worker_per_rung_oldest_first(self):
        queue = [dict(rung='a', queued=100, id='1'), dict(rung='b', queued=101, id='2'), dict(rung='a', queued=102, id='3')]
        item, rest = tl.pick_next(queue, {'a'}, now=200)
        self.assertEqual(item['id'], '2')
        self.assertEqual([other['id'] for other in rest], ['1', '3'])

    def test_stale_entries_are_dropped(self):
        item, rest = tl.pick_next([dict(rung='a', queued=0, id='old')], set(), now=7 * 3600)
        self.assertIsNone(item)
        self.assertEqual(rest, [])


class RestartTest(unittest.TestCase):
    def test_completed_checkouts_keep_unmerged_or_dirty_work(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            repo = root / 'repo'
            tl.command(['git', 'init', '--initial-branch=main', str(repo)])
            tl.git(repo, 'config', 'user.email', 'qa@example.invalid')
            tl.git(repo, 'config', 'user.name', 'QA')
            tl.git(repo, 'commit', '--allow-empty', '-m', 'Base')
            tl.git(repo, 'remote', 'add', 'origin', str(repo))
            merged, dirty, divergent = (root / name for name in ('merged', 'dirty', 'divergent'))
            for tree in (merged, dirty, divergent):
                tl.git(repo, 'worktree', 'add', '-b', tree.name, str(tree), 'main')
            tl.git(merged, 'commit', '--allow-empty', '-m', 'Reviewed fix')
            tl.git(repo, 'merge', '--ff-only', 'merged')
            (dirty / 'uncommitted').write_text('keep this')
            tl.git(divergent, 'commit', '--allow-empty', '-m', 'Unmerged')

            with patch.object(tl, 'REPO', repo):
                for tree in (merged, dirty, divergent):
                    tl.reclaim_completed_checkout(tree, refresh_main=True)
            self.assertFalse(merged.exists())
            self.assertEqual(tl.git(repo, 'rev-parse', 'merged'), tl.git(repo, 'rev-parse', 'main'))
            self.assertEqual((dirty / 'uncommitted').read_text(), 'keep this')
            self.assertTrue(divergent.is_dir())

    def test_discovery_survives_restart(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            runs = root / 'runs'
            trial = runs / 'rev/rung/seed/stamp/expedition-survival.sample'
            trial.mkdir(parents=True)
            (trial / 'status').write_text('failed')
            with patch.object(tl, 'STATE', root / 'state'), patch.object(tl, 'RUNS', runs), \
                    patch.object(tl, 'CREATIVE', root / 'creative'):
                loop = tl.Loop()
                with patch.object(loop, 'review', return_value=FAILED_LINE):
                    loop.scan()
                self.assertEqual([item['id'] for item in tl.Loop().queue], ['sample'])


    def test_collected_linux_report_waits_for_the_exact_score_and_is_seen_once(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            creative = root / 'creative'
            revision = 'a' * 40
            run = creative / revision / 'noelle-stay-wander/seed-88/20261211T0032Z-standing-linux'
            report = run / 'reports/expedition-survival.linux'
            report.mkdir(parents=True)
            score = run / 'scored.json'
            finished = datetime.now(timezone.utc).isoformat()
            receipt = {'host': 'linux', 'report': 'reports/expedition-survival.linux',
                       'revision': revision, 'finished_at': finished, 'outcome': 'fail-bot'}
            with patch.object(tl, 'STATE', root / 'state'), patch.object(tl, 'QA', root), \
                    patch.object(tl, 'RUNS', root / 'runs'), patch.object(tl, 'CREATIVE', creative):
                loop = tl.Loop()
                ledger = tl.STATE / 'ledger.jsonl'
                with patch.object(tl.Loop, 'review', return_value=FAILED_LINE) as review:
                    (report / 'status').write_text('failed')
                    loop.scan()
                    self.assertFalse(ledger.exists())
                    score.write_text(json.dumps(dict(receipt, report='reports/another')))
                    loop.scan()
                    self.assertFalse(ledger.exists())
                    self.assertEqual(review.call_count, 0)
                    score.write_text(json.dumps(receipt))
                    loop.scan()
                    tl.Loop().scan()
                    review.assert_called_once_with(report)

                event = json.loads(ledger.read_text())
                self.assertEqual((event['trial'], event['outcome'], event['completed_at']),
                                 (str(report), 'fail-bot', finished))
                self.assertEqual(tl.Loop().queue[0]['rung'], 'noelle-stay-wander')
                self.assertTrue(tl.public_trial(creative, report))
                marker = run / '.mushroom-private-benchmark'
                marker.touch()
                self.assertFalse(tl.public_trial(creative, report))
                marker.unlink()
                unexpected = run.with_name('20261211T0032Z-replay-linux') / 'reports' / report.name
                self.assertFalse(tl.public_trial(creative, unexpected))

    def test_standing_mac_review_waits_for_native_failure_after_controller_finishes(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            creative = root / 'bench/creative'
            revision = 'a' * 40
            run = creative / revision / 'creative-cave-expedition/seed-88/20261211T0032Z-standing-mac'
            report = run / 'expedition-survival.mac'
            report.mkdir(parents=True)
            (report / 'status').write_text('finished')
            finished = datetime.now(timezone.utc).isoformat()
            failure = 'Cave expedition missed its native objective'
            receipt = {
                'revision': revision,
                'finished_at': finished,
                'segments': {'creative-scout': {'runs': [{
                    'report': str(report), 'outcome': 'fail-bot', 'category': failure,
                }]}},
            }
            with patch.multiple(tl, STATE=root / 'state', QA=root, RUNS=root / 'bench/runs', CREATIVE=creative):
                loop = tl.Loop()
                with patch.object(tl.Loop, 'review', return_value=QUICK_LINE) as review:
                    loop.scan()
                    review.assert_not_called()
                    self.assertNotIn(str(report), loop.seen)
                    (run / 'creative-result.json').write_text(json.dumps(receipt))
                    loop.scan()
                    tl.Loop().scan()
                    review.assert_called_once_with(report)
                event = json.loads((tl.STATE / 'ledger.jsonl').read_text())
                self.assertEqual((event['status'], event['outcome'], event['why'], event['completed_at']),
                                 ('failed', 'fail-bot', 'failed', finished))
                self.assertEqual(tl.parse_review(event['review'])['error'], failure)


class StrategyTest(unittest.TestCase):
    def test_strategy_sets_worker_count(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'strategy.json'
            self.assertEqual(tl.read_strategy(path), ('tight-loop-one', 1))
            path.write_text(json.dumps({'strategy': 'tight-loop-fleet'}))
            self.assertEqual(tl.read_strategy(path)[0], 'tight-loop-fleet')
            self.assertGreater(tl.read_strategy(path)[1], 1)
            path.write_text(json.dumps({'strategy': 'off'}))
            self.assertEqual(tl.read_strategy(path), ('off', 0))
            path.write_text('nonsense')
            self.assertEqual(tl.read_strategy(path), ('tight-loop-one', 1))


class PlateauTest(unittest.TestCase):
    def rows(self, rung, statuses):
        return [dict(event='trial', rung=rung, status=s, trial=f'/q/bench/runs/{"a" * 40}/{rung}/seed/{i}/expedition-survival.t{i}')
                for i, s in enumerate(statuses)]

    def test_five_failures_in_a_row_is_a_plateau_and_a_pass_lifts_it(self):
        rows = self.rows('cast-portal-frame', ['finished'] + ['failed'] * 5) + self.rows('craft-bed', ['failed'] * 4)
        self.assertEqual(list(tl.plateaus(rows)), ['cast-portal-frame'])
        later, = self.rows('cast-portal-frame', ['finished'])
        later['trial'] += '-later'
        self.assertEqual(tl.plateaus([*rows, later]), {})

    def git_history(self, repo, *messages):
        subprocess.run(['git', 'init', '--quiet', str(repo)], check=True)
        commits = []
        for message in messages:
            tl.git(repo, '-c', 'user.name=Test', '-c', 'user.email=qa@example.test',
                   'commit', '--allow-empty', '-m', message)
            commits.append(tl.git(repo, 'rev-parse', 'HEAD'))
        return commits

    def fix(self, rung, revision, merged_at='2026-12-10T09:00:00Z'):
        return dict(event='rung-fix', rung=rung, revision=revision, merged_at=merged_at)

    def test_archived_plateau_pattern_needs_five_post_fix_failures(self):
        recorded = {'S0-adopt': ('1B1YpB', 'RQzFPX', 'qESI2X', 'pTfRiv', 'IKqYX4'),
                    'S1-stone': ('18BaSe', 'l3oaAu', 'mozTXW', 'd1TnIe', 'ncPuUD')}
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder)
            old, fix, unrelated, next_fix, updated = self.git_history(
                repo, 'Old source', 'Rung fix', 'Unrelated change', 'Later rung fix', 'Another change')
            for rung, ids in recorded.items():
                with self.subTest(rung=rung):
                    trials = self.rows(rung, ['failed'] * len(ids))
                    for index, (row, ident) in enumerate(zip(trials, ids)):
                        # The pre-fix runs can finish after a fix merged. They still ran on old source.
                        row.update(trial=row['trial'].rsplit('.', 1)[0] + '.' + ident,
                                   revision=unrelated if index == 4 else old,
                                   completed_at=f'2026-12-10T09:{index:02}:10Z')
                    floor = self.fix(rung, fix)
                    self.assertEqual(tl.plateaus(trials, repo=repo), {rung: [r['trial'] for r in trials]})
                    self.assertEqual(tl.plateaus([floor, *trials], run=1, repo=repo), {rung: [trials[-1]['trial']]})
                    self.assertEqual(tl.plateaus([floor, *trials], repo=repo), {})
                    later = [{**trials[-1], 'trial': trials[-1]['trial'] + f'-{index}',
                              'revision': fix if index < 2 else unrelated,
                              'completed_at': f'2026-12-10T09:1{index}:10Z'} for index in range(4)]
                    self.assertEqual(tl.plateaus([floor, *trials, *later], repo=repo),
                                     {rung: [r['trial'] for r in [trials[-1], *later]]})
                    newer = self.fix(rung, next_fix, '2026-12-10T09:20:00Z')
                    stale_replay = dict(event='native-replay-pass', rung=rung, revision=old,
                                        original_trial=later[0]['trial'], completed_at='2026-12-10T09:15:00Z')
                    self.assertIn(rung, tl.plateaus([floor, *trials, *later, stale_replay], repo=repo))
                    self.assertEqual(tl.plateaus([floor, *trials, *later, {**stale_replay, 'revision': unrelated}],
                                                 repo=repo), {})
                    passed = {**later[-1], 'trial': later[-1]['trial'] + '-pass', 'revision': updated,
                              'outcome': 'pass', 'completed_at': '2026-12-10T09:21:00Z'}
                    self.assertEqual(tl.plateaus([floor, *trials, *later, passed], repo=repo), {})
                    self.assertEqual(tl.plateaus([newer, floor, *trials, *later, passed], repo=repo), {})

    def test_worker_records_only_a_merged_fix_for_the_claimed_rung(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            (folder / 'answer.txt').write_text('RESULT: merged #123 - Fixed the descent.\n')
            job = dict(rung='S0-adopt', public_only=False, claim='my-claim')
            pr = dict(state='MERGED', baseRefName='main', mergeCommit={'oid': 'a' * 40},
                      mergedAt='2026-12-10T09:00:00Z',
                      body='mushroom-review-my-claim\n<!-- mushroom-rung-fix:S0-adopt -->\n')
            with patch.object(tl, 'gh', return_value=json.dumps(pr)):
                self.assertEqual(tl.worker_rung_fix(job, folder),
                                 dict(rung='S0-adopt', pr=123, revision='a' * 40, merged_at=pr['mergedAt']))
                self.assertIsNone(tl.worker_rung_fix({**job, 'rung': 'S1-stone'}, folder))
            with patch.object(tl, 'gh', return_value=json.dumps({**pr, 'state': 'OPEN'})):
                self.assertIsNone(tl.worker_rung_fix(job, folder))

    def test_recovers_archived_bootstrap_errors_and_ignores_duplicate_receipts(self):
        with tempfile.TemporaryDirectory() as folder:
            rows = self.rows('S0-adopt', ['failed'] * 5)
            for row in rows:
                row['trial'] = row['trial'].replace('/q', folder)
                Path(row['trial']).mkdir(parents=True)
            startup = Path(rows[-2]['trial'])
            (startup / 'controller.log').write_text(
                'AssertionError [ERR_ASSERTION]: Set MUSHROOM_EXPEDITION_BARITONE_PORT to the path bridge port\n')
            other = Path(rows[-1]['trial'])
            receipt = Path(folder) / 'bench' / 'results' / ('a' * 40) / '4.json'
            receipt.parent.mkdir(parents=True)
            receipt.write_text(json.dumps({'revision': 'a' * 40, 'segments': {'S0-adopt': {'runs': [
                {'report': str(other), 'outcome': 'fail-harness'},
            ]}}}))
            self.assertEqual(tl.plateaus([*rows, rows[0], rows[1]]), {})

    def test_replay_uses_completion_order_and_only_its_failed_start(self):
        rows = self.rows('earn-blaze-rod', ['failed'] * 5)
        for index, row in enumerate(rows):
            row['at'] = f'2026-12-09T12:0{index}:00+00:00'
        replay = dict(event='native-replay-pass', rung='earn-blaze-rod', original_trial=rows[1]['trial'],
                      completed_at='2026-12-09T12:03:30+00:00')
        self.assertEqual(tl.plateaus([replay, *rows, replay]), {})
        for wrong in (
            {**replay, 'completed_at': '2026-12-09T12:00:30+00:00'},
            {**replay, 'original_trial': '/unrelated/trial'},
            {**replay, 'rung': 'cast-portal-frame'},
        ):
            self.assertIn('earn-blaze-rod', tl.plateaus([*rows, wrong]))
        new_rows = [{**row, 'trial': row['trial'] + '-next', 'at': f'2026-12-09T12:1{i}:00+00:00'}
                    for i, row in enumerate(rows)]
        self.assertEqual(tl.plateaus([*rows, *new_rows, replay]), {
            'earn-blaze-rod': [row['trial'] for row in new_rows],
        })

    def test_plateau_holds_patches_and_queues_one_deep_investigation(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            runs = root / 'bench/runs'
            state = root / 'state'
            state.mkdir()
            rows = self.rows('cast-portal-frame', ['failed'] * 5)
            for row in rows:
                row['trial'] = row['trial'].replace('/q/bench/runs', str(runs))
            (state / 'ledger.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in rows))
            with patch.object(tl, 'STATE', state), patch.object(tl, 'RUNS', runs), \
                    patch.object(tl, 'read_strategy', return_value=('off', 0)):
                loop = tl.Loop()
                patch_job = dict(claim='p1', state='pending', trial=rows[-1]['trial'], id='t4', rung='cast-portal-frame',
                                 revision='a' * 40, why='failed', review_line='', queued=time.time())
                loop.put(patch_job)
                loop.dispatch()
                loop.dispatch()
                jobs = list(loop.jobs.values())
                self.assertEqual(loop.jobs['p1']['state'], 'plateau-held')
                deep = [j for j in jobs if j.get('plateau')]
                self.assertEqual(len(deep), 1)
                self.assertEqual(len(deep[0]['plateau']), 5)
                self.assertIn('PLATEAU', tl.worker_prompt(deep[0], Path('/w')))

    def test_fix_boundary_supersedes_a_pending_investigation_and_releases_a_current_trial(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            repo = root / 'repo'
            state = root / 'state'
            state.mkdir()
            old, fix = self.git_history(repo, 'Old source', 'Rung fix')
            rung = 'cast-portal-frame'
            rows = self.rows(rung, ['failed'] * 5)
            for row in rows:
                row['revision'] = old
            rows[-1]['revision'] = fix
            (state / 'ledger.jsonl').write_text(''.join(json.dumps(row) + '\n' for row in rows))
            with patch.object(tl, 'STATE', state), patch.object(tl, 'REPO', repo):
                loop = tl.Loop()
                self.assertEqual(loop.plateau_check(), {rung})
                deep, = loop.queue
                latest = dict(claim='ongoing', state='plateau-held', trial=rows[-1]['trial'],
                              rung=rung, revision=fix, queued=time.time())
                loop.put(latest)
                loop.log(**self.fix(rung, fix))
                self.assertEqual(loop.plateau_check(), set())
                self.assertEqual(loop.jobs[deep['claim']]['state'], 'superseded')
                self.assertEqual(loop.jobs['ongoing']['state'], 'pending')


class WellbeingTest(unittest.TestCase):
    def test_mushroom_death_or_left_behind_fails_a_passing_run(self):
        line = 'REVIEW ab1 defeat-ender-dragon finished span 40 trap 0 circ 0 brk 5 watch 0 mhp 0 far 0 dead 1 eyes- fr 27 | no error | sheet: none'
        review = tl.parse_review(line)
        self.assertEqual(tl.worth_a_look('finished', review), 'mushroom-died')
        self.assertEqual(tl.worth_a_look('finished', {**review, 'dead': 0, 'far': 200}), 'left-behind')
        self.assertIsNone(tl.worth_a_look('finished', {**review, 'dead': 0, 'far': 30}))
class BugTest(unittest.TestCase):
    def issue(self, number, title, reports):
        body = ''.join(f'<!-- mushroom-evidence:{i} -->\n- Report `{r}`\n' for i, r in enumerate(reports))
        return dict(number=number, title=title, body=body)

    def test_dragon_deaths_first_then_most_seen(self):
        issues = [self.issue(1, 'Mushroom M7-stay · moved', ['a'] * 9), self.issue(2, 'Mushroom M0-death · was slain by Zombie', ['a']),
                  self.issue(3, 'Mushroom M0-death · was slain by Ender Dragon', ['a'])]
        self.assertEqual([i['number'] for i in sorted(issues, key=tl.bug_priority)], [3, 2, 1])

    def test_open_bugs_become_one_job_each_per_public_report(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            runs = root / 'bench/runs'
            trial = runs / ('a' * 40) / 'defeat-ender-dragon' / 'seed-1' / 'stamp' / 'expedition-survival.Zz1'
            trial.mkdir(parents=True)
            older = trial.with_name('expedition-survival.Older')
            older.mkdir()
            private = trial.with_name('expedition-survival.Private')
            private.mkdir()
            (private / '.mushroom-private-benchmark').touch()
            outside = root / 'held-out'
            outside.mkdir()
            reports = [str(path) for path in (older, trial, private, outside)]
            issues = [self.issue(886, 'Mushroom M0-death · was slain by Ender Dragon', reports),
                      self.issue(5, 'Mushroom M7-stay · x', ['/nowhere'])]
            with patch.object(tl, 'STATE', root / 'state'), patch.object(tl, 'RUNS', runs), \
                    patch.object(tl, 'CREATIVE', root / 'bench/creative'):
                (root / 'state').mkdir()
                loop = tl.Loop()
                loop.scan_bugs(issues=issues)
                loop.scan_bugs(issues=issues)
                jobs = [j for j in loop.jobs.values() if j.get('bug')]
                self.assertEqual(len(jobs), 1)
                self.assertEqual(jobs[0]['rung'], 'mushroom-bug')
                self.assertEqual(jobs[0]['id'], 'Zz1')
                prompt = tl.worker_prompt(jobs[0], Path('/w'))
                self.assertIn('Refs #886', prompt)
                self.assertNotIn('Fixes #886', prompt)

    def test_new_public_evidence_survives_completed_job_and_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            runs = root / 'bench/runs'
            trials = [runs / ('a' * 40) / 'S8-dragon' / 'seed-1' / 'stamp' / ('expedition-survival.' + name)
                      for name in ('A', 'B', 'C')]
            for report in trials:
                report.mkdir(parents=True)
            (trials[2] / '.mushroom-private-benchmark').touch()
            def scan(loop, paths):
                issue = self.issue(214, 'Mushroom M7-stay', paths)
                loop.scan_bugs(issues=[issue, issue])
            with patch.object(tl, 'STATE', root / 'state'), patch.object(tl, 'RUNS', runs):
                loop = tl.Loop()
                scan(loop, trials[:1])
                first, = loop.queue
                loop.put(first, state='claimed')
                scan(loop, trials)
                self.assertEqual(loop.queue, [])
                loop.put(first, state='done')
                restored = tl.Loop()
                scan(restored, [trials[0], trials[2]])
                self.assertEqual(restored.queue, [])
                scan(restored, trials)
                scan(restored, trials)
                self.assertEqual([j['id'] for j in restored.queue], ['B'])
                second, = restored.queue
                self.assertNotEqual(first['claim'], second['claim'])
                restored.put(second, state='done')
                after = tl.Loop()
                scan(after, trials[::-1])
                self.assertEqual(after.queue, [])
                self.assertEqual(len(after.jobs), 2)


class JitterTest(unittest.TestCase):
    def test_jittery_passes_get_a_worker(self):
        line = 'REVIEW ab1 locate-stronghold finished span 40 trap 0 circ 0 brk 5 watch 0 jit 190 eyes- fr 27 | no error | sheet: none'
        review = tl.parse_review(line)
        self.assertEqual(review['jit'], 190)
        self.assertEqual(tl.worth_a_look('finished', review), 'jittery')
        self.assertIsNone(tl.worth_a_look('finished', {**review, 'jit': 20}))

    def test_jittery_prompt_explains_the_snaps(self):
        job = dict(trial='/t', why='jittery', rung='r', revision='a' * 40, review_line='', claim='c')
        self.assertIn('JITTERY', tl.worker_prompt(job, Path('/w')))
        self.assertIn('Antigravity (agy)', tl.worker_prompt(job, Path('/w'), harness='agy'))

    def test_worker_harness_reads_shared_inference_config(self):
        with tempfile.TemporaryDirectory() as folder:
            qa = Path(folder)
            (qa / 'inference.json').write_text(json.dumps({'harness': 'agy'}))
            with patch.object(tl, 'QA', qa), patch.object(tl, 'STRATEGY_FILE', qa / 'strategy.json'):
                self.assertEqual(tl.worker_harness(), 'agy')


class BedrockTightLoopTest(unittest.TestCase):
    def test_scan_bedrock_claims_failing_receipts_and_skips_passes_and_rig_holds(self):
        rev = 'a' * 40
        now = time.time()
        finished = datetime.fromtimestamp(now - 60, timezone.utc).isoformat()
        with tempfile.TemporaryDirectory() as folder:
            qa = Path(folder)
            ev_fail = qa / 'background-bedrock/evidence/bedrock-server-fail1'
            ev_fail.mkdir(parents=True)
            (ev_fail / 'server.log').write_text('MUSHROOM_TEST_FAIL\n')
            ev_mac = qa / 'mac-bedrock/evidence/mac-bedrock-fail2'
            ev_mac.mkdir(parents=True)
            (ev_mac / 'failure.jpg').write_bytes(b'jpg')
            ev_rig = qa / 'mac-bedrock/evidence/mac-bedrock-rig'
            ev_rig.mkdir(parents=True)
            ev_pass = qa / 'background-bedrock/evidence/bedrock-server-pass'
            ev_pass.mkdir(parents=True)

            results = qa / 'bench/results' / rev
            results.mkdir(parents=True)
            packets = [
                ('bedrock-linux-bedrock-fail1.json', {
                    'revision': rev, 'run_id': 'bedrock-server-fail1', 'platform': 'linux-bedrock',
                    'lane': 'Windows · Bedrock server', 'scope': 'bedrock', 'finished_at': finished,
                    'segments': {'owner-walk': {'runs': [{
                        'outcome': 'fail-mushroom', 'report': str(ev_fail),
                        'native_reason': 'dog stayed behind', 'category': 'dog stayed behind',
                    }]}},
                }),
                ('bedrock-mac-bedrock-fail2.json', {
                    'revision': rev, 'run_id': 'mac-bedrock-fail2', 'platform': 'mac-bedrock',
                    'lane': 'Mac · Bedrock', 'scope': 'bedrock', 'finished_at': finished,
                    'segments': {'adopt-feed-and-travel': {'runs': [{
                        'outcome': 'fail-mushroom', 'report': str(ev_mac),
                        'native_reason': 'TEST ERROR on HUD', 'category': 'test error',
                    }]}},
                }),
                ('bedrock-mac-bedrock-rig.json', {
                    'revision': rev, 'run_id': 'mac-bedrock-rig', 'platform': 'mac-bedrock',
                    'lane': 'Mac · Bedrock', 'scope': 'bedrock', 'finished_at': finished,
                    'segments': {'adopt-feed-and-travel': {'runs': [{
                        'outcome': 'fail-harness', 'failure_scope': 'rig', 'report': str(ev_rig),
                        'native_reason': 'capture stream error',
                    }]}},
                }),
                ('bedrock-linux-bedrock-pass.json', {
                    'revision': rev, 'run_id': 'bedrock-server-pass', 'platform': 'linux-bedrock',
                    'lane': 'Windows · Bedrock server', 'scope': 'bedrock', 'finished_at': finished,
                    'segments': {'owner-walk': {'runs': [{
                        'outcome': 'pass', 'report': str(ev_pass),
                    }]}},
                }),
            ]
            for name, payload in packets:
                (results / name).write_text(json.dumps(payload))

            state = qa / 'tight-loop'
            state.mkdir()
            with patch.object(tl, 'QA', qa), patch.object(tl, 'STATE', state), \
                    patch.object(tl, 'RUNS', qa / 'bench/runs'), patch.object(tl, 'CREATIVE', qa / 'bench/creative'):
                loop = tl.Loop()
                loop.scan()
                loop.scan()  # idempotent
                bedrock_jobs = sorted(
                    (j for j in loop.jobs.values() if j.get('scope') == 'bedrock'),
                    key=lambda j: j['platform'],
                )
                self.assertEqual([j['platform'] for j in bedrock_jobs], ['linux-bedrock', 'mac-bedrock'])
                self.assertEqual(bedrock_jobs[0]['rung'], 'bedrock:linux-bedrock:owner-walk')
                self.assertEqual(bedrock_jobs[1]['rung'], 'bedrock:mac-bedrock:adopt-feed-and-travel')
                self.assertTrue(tl.trial_allowed(bedrock_jobs[0]))
                self.assertTrue(tl.trial_allowed(bedrock_jobs[1]))
                prompt = tl.worker_prompt(bedrock_jobs[0], Path('/tmp/wt'))
                self.assertIn('linux-bedrock', prompt)
                self.assertIn('npm --prefix tools/bedrock run check', prompt)
                self.assertIn(f"mushroom-review-{bedrock_jobs[0]['claim']}", prompt)
                self.assertIn('<!-- mushroom-rung-fix:bedrock:linux-bedrock:owner-walk -->', prompt)
                outside = dict(bedrock_jobs[0], trial='/tmp')
                self.assertFalse(tl.trial_allowed(outside))


class ClaudeWorker(unittest.TestCase):
    def test_structured_answer_is_saved_and_errors_raise(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            fake = folder / 'claude'
            fake.write_text('#!/bin/sh\ncat >/dev/null\necho "$REPLY_JSON"\n')
            fake.chmod(0o755)
            schema, out = folder / 'schema.json', folder / 'out'
            schema.write_text('{"type":"object"}')
            with patch.object(tl, 'CLAUDE', str(fake)):
                env = dict(os.environ, REPLY_JSON='{"structured_output":{"a":1}}')
                tl.run_claude('p', folder, out, read_only=True, schema=schema, env=env)
                self.assertEqual(json.loads(out.read_text()), {'a': 1})
                env['REPLY_JSON'] = '{"is_error":true,"result":"usage limit"}'
                with self.assertRaisesRegex(RuntimeError, 'usage limit'):
                    tl.run_claude('p', folder, out, read_only=False, env=env)


CODEX_LIMIT = ("ERROR: You’ve hit your usage limit. Visit the usage page or try again tomorrow.\n"
               "Traceback (most recent call last):\n"
               '  File "tight_loop.py", line 1518, in worker\n'
               '    subprocess.run(args, check=True)\n'
               "subprocess.CalledProcessError: Command '['/opt/bin/codex', 'exec', '--', '-']' "
               "returned non-zero exit status 1.\n")


class UsageLimitTest(unittest.TestCase):
    def test_codex_limit_ends_in_a_worker_traceback(self):
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            log = folder / 'worker.log'
            for line in (CODEX_LIMIT, CODEX_LIMIT.replace('’', "'").replace('/opt/bin/codex', 'codex')):
                log.write_text(line)
                self.assertEqual(tl.out_of_usage(folder), line.splitlines()[0])
            for text in (CODEX_LIMIT + 'another attempt failed\n', CODEX_LIMIT.replace('bin/codex', 'bin/git'),
                         CODEX_LIMIT.replace('Traceback', 'unrelated output\nTraceback'),
                         CODEX_LIMIT.replace('ERROR:', 'the user pasted ERROR:'),
                         CODEX_LIMIT + CODEX_LIMIT.replace('usage limit', 'other failure')):
                log.write_text(text)
                self.assertIsNone(tl.out_of_usage(folder))

    def test_only_a_last_attempt_stopped_by_the_usage_limit_is_forgiven(self):
        with tempfile.TemporaryDirectory() as name:
            folder = Path(name)
            self.assertFalse(tl.out_of_usage(folder))
            log = folder / 'worker.log'
            log.write_text("RuntimeError: Claude failed (1): You've hit your 5-hour limit · resets 7pm\n")
            self.assertTrue(tl.out_of_usage(folder))
            log.write_text(log.read_text() + 'RuntimeError: Claude failed (1): something else\n')
            self.assertFalse(tl.out_of_usage(folder))


if __name__ == '__main__':
    unittest.main()


class CheckoutRecoveryTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.repo = self.root / 'repo'
        tl.command(['git', 'init', '--initial-branch=main', str(self.repo)])
        tl.git(self.repo, 'config', 'user.email', 'qa@example.invalid')
        tl.git(self.repo, 'config', 'user.name', 'Mushroom QA')
        tl.git(self.repo, 'commit', '--allow-empty', '-m', 'Base')
        tl.git(self.repo, 'remote', 'add', 'origin', str(self.repo))
        self.job = dict(claim='sheep', public_only=False, state='claimed', attempts=14,
                        rung='noelle-sheep-chase', id='nzpBpz', queued=1, retry_after=time.time()+300)
        self.tree = self.root / 'worktrees/sheep'
        patcher = patch.multiple(tl, STATE=self.root, REPO=self.repo, WORKTREES=self.tree.parent,
                                 trial_allowed=lambda job: True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_expiry_reclaims_only_idle_clean_checkouts_already_on_main(self):
        jobs = {}
        with patch.object(tl, 'read_strategy', return_value=('off', 0)):
            loop = tl.Loop()
            for name in ('merged', 'review', 'unpublished', 'dirty', 'ignored', 'active', 'recent'):
                claim = tl.claim_id(name)
                job = loop.put(self.job, state='pending', claim=claim, public_only=name in ('review', 'unpublished'),
                               queued=time.time() if name == 'recent' else time.time() - 7 * 3600)
                folder = self.root / 'workers' / claim
                folder.mkdir()
                (folder / 'lock').touch()
                jobs[name] = tl.worker_checkout(job)
            tl.git(jobs['unpublished'], 'commit', '--allow-empty', '-m', 'Keep even a detached commit')
            (jobs['dirty'] / 'draft').write_text('keep')
            (self.repo / '.git/info/exclude').write_text('/replay.log\n')
            (jobs['ignored'] / 'replay.log').write_text('evidence')
            tl.git(self.repo, 'remote', 'set-url', 'origin', str(self.root / 'offline'))
            with (self.root / 'workers' / tl.claim_id('active') / 'lock').open('a') as lock:
                tl.fcntl.flock(lock, tl.fcntl.LOCK_EX)
                loop.dispatch()
            saved = tl.Loop().jobs
        for name, tree in jobs.items():
            with self.subTest(name=name):
                self.assertEqual('pending' if name == 'recent' else 'expired', saved[tree.name]['state'])
                self.assertEqual(name not in ('merged', 'review'), tree.exists())
        self.assertEqual(tl.git(self.repo, 'rev-parse', 'main'),
                         tl.git(self.repo, 'rev-parse', 'tl/' + tl.claim_id('merged')))

    def test_escalation_keeps_the_evidence_and_only_releases_rebuildable_checkouts(self):
        loop = tl.Loop()
        (self.repo / '.git/info/exclude').write_text('/replay.log\n')
        for name in ('clean', 'review', 'unpublished', 'dirty', 'ignored', 'active'):
            with self.subTest(name=name):
                claim = tl.claim_id(name)
                job = loop.put(self.job, claim=claim, public_only=name in ('review', 'unpublished'))
                tree = tl.worker_checkout(job)
                folder = self.root / 'workers' / claim
                folder.mkdir()
                (folder / 'worker.log').write_text('worker stopped')
                if name == 'unpublished':
                    tl.git(tree, 'commit', '--allow-empty', '-m', 'Keep this detached change')
                if name in ('dirty', 'ignored'):
                    (tree / ('draft' if name == 'dirty' else 'replay.log')).write_text('evidence')
                with (folder / 'lock').open('a') as lock:
                    if name == 'active':
                        tl.fcntl.flock(lock, tl.fcntl.LOCK_EX)
                    loop.launch(job, allowed=True)
                self.assertEqual('claimed' if name == 'active' else 'escalated', tl.Loop().jobs[claim]['state'])
                self.assertEqual(name not in ('clean', 'review'), tree.exists())
                self.assertEqual((folder / 'worker.log').read_text(), 'worker stopped')
                if name != 'active':
                    receipt = json.loads((self.root / 'escalations' / (claim + '.json')).read_text())
                    self.assertEqual(receipt['id'], job['id'])
        self.assertEqual(tl.git(self.repo, 'rev-parse', 'main'),
                         tl.git(self.repo, 'rev-parse', 'tl/' + tl.claim_id('clean')))

    def test_resume_unique_branch_after_checkout_loss(self):
        tree = tl.worker_checkout(self.job)
        tl.git(tree, 'commit', '--allow-empty', '-m', 'Unique unpublished change')
        expected = tl.git(tree, 'rev-parse', 'HEAD')
        tl.git(self.repo, 'worktree', 'remove', str(tree))
        resumed = tl.worker_checkout(self.job)
        self.assertEqual(expected, tl.git(resumed, 'rev-parse', 'HEAD'))
        self.assertEqual('tl/sheep', tl.git(resumed, 'branch', '--show-current'))
        (resumed/'draft').write_text('preserve')
        tl.worker_checkout(self.job)
        self.assertEqual('preserve', (resumed/'draft').read_text())

    def test_leave_occupied_branch_and_detached_reviews_alone(self):
        occupied = self.root / 'another'
        tl.git(self.repo, 'worktree', 'add', '-b', 'tl/sheep', str(occupied))
        (occupied/'new').write_text('keep')
        with self.assertRaises(subprocess.CalledProcessError):
            tl.worker_checkout(self.job)
        self.assertEqual('keep', (occupied/'new').read_text())
        tree = tl.worker_checkout(dict(self.job, public_only=True, claim='other'))
        self.assertEqual('', tl.git(tree, 'branch', '--show-current'))

    def test_codex_quota_traceback_backs_off_instead_of_escalating_the_review(self):
        loop = tl.Loop()
        job = loop.put(dict(self.job, attempts=2, retry_after=0, measurement='idle', public_only=True))
        folder = self.root / 'workers/sheep'
        folder.mkdir()
        log = folder / 'worker.log'
        log.write_text(CODEX_LIMIT)
        with patch.object(tl, 'worker_harness', return_value='codex'), \
                patch.object(tl.subprocess, 'Popen') as run, patch.object(tl, 'live_telemetry', None):
            loop.launch(job, allowed=True)
            saved = tl.Loop().jobs['sheep']
            self.assertEqual('claimed', saved['state'])
            self.assertEqual(log.stat().st_mtime + 3600, saved['quota_retry_at'])
            tl.Loop().launch(saved, allowed=True)
            run.assert_not_called()
            os.utime(log, (time.time() - 3601,) * 2)
            tl.Loop().launch(saved, allowed=True)
            run.assert_called_once()
            self.assertEqual(1, tl.Loop().jobs['sheep']['attempts'])
            self.assertIsNone(tl.Loop().jobs['sheep']['quota_retry_at'])

    def test_weekly_limit_survives_restart_but_releases_on_provider_change(self):
        loop = tl.Loop()
        job = loop.put(dict(self.job, attempts=1, retry_after=0))
        folder = self.root / 'workers/sheep'
        folder.mkdir()
        log = folder / 'worker.log'
        log.write_text("RuntimeError: Claude failed (1): You've hit your weekly limit · resets Dec 20 at 4am")
        with patch.object(tl, 'worker_harness', return_value='claude') as provider, \
                patch.object(tl.subprocess, 'Popen') as run, patch.object(tl, 'live_telemetry', None):
            loop.launch(job, allowed=True)
            tl.Loop().launch(tl.Loop().jobs['sheep'], allowed=True)
            run.assert_not_called()
            provider.return_value = 'codex'
            tl.Loop().launch(tl.Loop().jobs['sheep'], allowed=True)
            run.assert_called_once()
            self.assertEqual(1, tl.Loop().jobs['sheep']['attempts'])

    def test_weekly_limit_retries_after_an_hour(self):
        loop = tl.Loop()
        job = loop.put(dict(self.job, attempts=1, retry_after=0))
        folder = self.root / 'workers/sheep'
        folder.mkdir()
        log = folder / 'worker.log'
        log.write_text("RuntimeError: Claude failed (1): You've hit your weekly limit")
        os.utime(log, (time.time() - 3601,) * 2)
        with patch.object(tl, 'worker_harness', return_value='claude'), \
                patch.object(tl.subprocess, 'Popen') as run, patch.object(tl, 'live_telemetry', None):
            loop.launch(job, allowed=True)
            run.assert_called_once()

    def test_legacy_slot_gets_one_new_recovery_then_yields_to_chief(self):
        tl.git(self.repo, 'branch', 'tl/sheep')
        loop = tl.Loop()
        loop.put(self.job)
        with patch.object(tl, 'git', return_value='tl/sheep'), patch.object(tl.subprocess, 'Popen') as run, \
                patch.object(tl, 'live_telemetry', None):
            loop.launch(self.job, allowed=True)
            resumed = loop.jobs['sheep']
            self.assertEqual((15,14), (resumed['attempts'],resumed['checkout_recovery_after']))
            tl.Loop().launch(resumed, allowed=True)
            self.assertEqual('escalated', tl.Loop().jobs['sheep']['state'])
            run.assert_called_once()
            self.assertEqual('nzpBpz', json.loads((self.root/'escalations/sheep.json').read_text())['id'])


class AppPassScheduleTest(unittest.TestCase):
    def test_background_jobs_keep_cadence_when_each_pass_has_a_new_process(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(tl, 'STATE', Path(tmp)), \
                patch.object(tl, 'FILER', Path(__file__)), patch.object(tl.subprocess, 'Popen') as launch:
            for now in (1_000, 1_015, 1_060, 1_299, 1_300):
                current = tl.Loop.__new__(tl.Loop)
                current.file_violations(now)
                with patch.object(tl.time, 'time', return_value=now):
                    current.observe_backlog()
            commands = [call.args[0] for call in launch.call_args_list]
            self.assertEqual(sum('--sweep' in c for c in commands), 2)
            self.assertEqual(sum('--output' in c for c in commands), 3)

class BedrockFilmTest(unittest.TestCase):
    def test_public_native_review_cites_only_supplied_frames_and_rechecks_links(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            trial = root / 'switch-evidence' / 'public'
            trial.mkdir(parents=True)
            image = trial / 'rejoined.jpg'
            image.touch()
            (trial / 'other.jpg').touch()
            review = dict(evidence_frames=[image.name], player_would='Wait for Mushroom',
                          rule='Confirm a reunion before leaving', confidence=0.8, **{'class': 'lost-companion'})
            schema = tl.bedrock_schema([image])
            self.assertEqual(tl.validate_bedrock(review, trial, schema), review)
            for frame in ('other.jpg', '../rejoined.jpg', 'missing.jpg'):
                with self.assertRaises(ValueError):
                    tl.validate_bedrock(dict(review, evidence_frames=[frame]), trial, schema)
            image.unlink()
            image.symlink_to(trial / 'other.jpg')
            with self.assertRaises(ValueError):
                tl.validate_bedrock(review, trial, schema)
            self.assertIsNone(tl.bedrock_schema([]))
            self.assertNotIn('rejoined.jpg', json.dumps(tl.ANSWER_SCHEMA))

    def test_private_parent_or_text_only_marker_excludes_nested_bedrock_frames(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            trial = root / 'mac-bedrock/evidence' / 'private' / 'frames'
            trial.mkdir(parents=True)
            self.assertTrue(tl.public_bedrock_evidence(trial, root))
            for flag in ('.mushroom-private-benchmark', '.mushroom-text-only'):
                marker = trial.parent / flag
                marker.touch()
                self.assertFalse(tl.public_bedrock_evidence(trial, root))
                marker.unlink()
