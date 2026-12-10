import time
import json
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


class ReviewTest(unittest.TestCase):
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
                    tl.reclaim_completed_checkout(tree, public_only=False)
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

    def test_open_bugs_become_one_job_each_and_never_repeat(self):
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
                self.assertIn('Fixes #886', prompt)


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


if __name__ == '__main__':
    unittest.main()
