import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import fixture_runner
import java_autopilot
import release


class FixtureRecoveryTest(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.mkdtemp()
        self.home = Path(self.scratch)
        self.work = self.home / 'comparison'
        self.stage = {'id': 'find-exposed-iron', 'stage': 'prepared-iron-vein', 'before_bed': True}
        self.pool = self.work / 'fixtures' / self.stage['id']
        (self.home / 'dads-beast').mkdir()
        self.addCleanup(self.clean)
        disk = patch.object(java_autopilot, 'mac_trial_disk_has_room', return_value=True)
        disk.start()
        self.addCleanup(disk.stop)

    def clean(self):
        for entry in self.home.rglob('*'):
            if entry.is_dir():
                entry.chmod(0o700)
        shutil.rmtree(self.home)

    def manifest(self, name, seed, *, reopened=True, batch=None):
        start = (batch or self.pool / 'batch-0000') / 'generated' / self.stage['id'] / name
        region = start / 'world' / 'region'
        region.mkdir(parents=True)
        (region / 'r.0.0.mca').write_bytes(b'fixture chunks')
        (start / 'world' / 'level.dat').write_text(str(seed))
        manifest = {'origin': 'assisted', 'seed': str(seed), 'campaign': {'stage': self.stage['stage']}}
        (start / 'restore.json').write_text(json.dumps(manifest))
        if reopened:
            (start / 'restored-checkpoint.json').write_text(json.dumps({'campaign': manifest['campaign']}))
        return start

    def fresh(self, count):
        return java_autopilot.fresh_cases(self.stage, self.work, self.home, 'abc', count)

    def test_retry_collects_only_verified_planned_seeds_before_another_launch(self):
        ledger = self.pool / 'builder-seeds.json'
        release.save(ledger, [[1, 2, 3, 4]])
        self.manifest('seed-1', 1, reopened=False)
        self.manifest('seed-2', 2)
        self.manifest('seed-3', 33)  # Manifest belongs to a different seed.
        self.manifest('.fixture-pending', 4)
        self.manifest('seed-5', 5)
        self.manifest('seed-4', 4)
        with patch.object(java_autopilot, 'snapshot', side_effect=AssertionError('allocated another batch')):
            cases = self.fresh(4)
            self.assertEqual({case[1] for case in cases}, {2, 4})
            self.assertEqual(self.fresh(2), cases)
        raw = self.pool / 'batch-0000/generated' / self.stage['id']
        self.assertTrue((raw / 'seed-1/restore.json').is_file())
        self.assertFalse((raw / 'seed-2').exists())
        self.assertEqual(release.load(ledger), [[1, 2, 3, 4]])
        self.assertEqual(list(self.pool.glob('batch-*')), [self.pool / 'batch-0000'])

    def test_live_comparison_can_play_its_first_start_before_bulk_generation(self):
        def build(source, env, log, seat):
            seeds = list(map(int, env['MUSHROOM_BENCH_FIXTURE_SEEDS'].split(',')))
            for seed in seeds:
                self.manifest(f'seed-{seed}', seed, batch=Path(env['MUSHROOM_BENCH_FIXTURE_OUTPUT']).parent)
            return 'exit 0'

        def live(paired):
            return java_autopilot.fresh_cases(self.stage, self.work, self.home, 'abc', 8,
                                              paired=paired, priority=True)

        with (patch.object(java_autopilot, 'snapshot', return_value=('archive', 'digest')),
              patch.object(java_autopilot, 'unpack'),
              patch.object(java_autopilot, 'randbelow', side_effect=range(1, 9)),
              patch.object(java_autopilot, 'run_builder', side_effect=build) as builder):
            first = live(set())
            self.assertEqual([case[1] for case in first], [1])
            with java_autopilot.queue_gate_trials(self.home / 'dads-beast', 'linux', 0, java_autopilot.Event()):
                self.assertEqual(live(set()), first)  # A crash before scoring reuses that same start.
            digest = release.load(first[0][2] / 'fixture.json')['sha256_of_tar']
            self.assertEqual(sorted(case[1] for case in live({digest})), [1, 2, 3, 4, 5])
            self.assertEqual(builder.call_count, 2)
            self.assertEqual(release.load(self.pool / 'builder-seeds.json'), [[1], [2, 3, 4, 5]])

    def test_queued_linux_exam_defers_new_worlds_but_preserves_work_in_progress(self):
        pool = self.home / 'dads-beast'

        def fresh(paired, priority):
            return java_autopilot.fresh_cases(self.stage, self.work, self.home, 'abc', 8,
                                              paired=paired, priority=priority)

        with (patch.object(java_autopilot, 'fixture_seat') as seat,
              java_autopilot.queue_gate_trials(pool, 'linux', 0, java_autopilot.Event())):
            seat.return_value.__enter__.return_value = None
            for priority in (False, True):
                self.assertEqual(fresh(set(), priority), [])
            seat.assert_not_called()
            self.assertEqual(fresh({'scored-world'}, False), [])
            seat.assert_called_once_with(self.home, priority=False)

        with patch.object(java_autopilot, 'fixture_seat') as seat:
            seat.return_value.__enter__.return_value = None
            self.assertEqual(fresh(set(), True), [])
            seat.assert_called_once_with(self.home, priority=True)

    def test_fixture_builder_uses_loom_ci_mode_for_the_disposable_client(self):
        with patch.object(fixture_runner.subprocess, 'Popen') as spawn, patch.object(fixture_runner, 'drain'):
            fixture_runner.run_builder(self.home, {}, None, sys.stdout)
        args = spawn.call_args.args[0]
        self.assertIn('-Dfabric.loom.ci=true', args)
        self.assertIn('-Pyorkie_benchmark_fixtures', args)
        self.assertIn(':mushroom-the-yorkie:runClientGameTest', args)

    def test_timeout_drains_detached_writer_before_cleanup_and_keeps_three_starts(self):
        child = """
import os, signal, sys, time
from pathlib import Path
signal.signal(signal.SIGTERM, signal.SIG_IGN)
Path(sys.argv[1]).write_text(str(os.getpid()))
deadline = time.monotonic() + 12
while time.monotonic() < deadline:
    Path('region').touch()
    time.sleep(0.01)
"""
        pid_file = self.home / 'writer.pid'
        sources = []

        def unpack(_archive, _digest, source, _builder):
            sources.append(source)
            for seed in range(1, 5):
                self.manifest(f'seed-{seed}', seed, reopened=seed != 2)
            script = source / 'gradlew'
            script.write_text(f'#!{sys.executable}\n'
                              'import subprocess, sys, time\n'
                              'assert "--no-daemon" in sys.argv\n'
                              f'subprocess.Popen([sys.executable, "-c", {child!r}, {str(pid_file)!r}], '
                              'start_new_session=True)\n'
                              'time.sleep(12)\n')
            script.chmod(0o700)

        with patch.object(java_autopilot, 'snapshot', return_value=('archive', 'digest')) as snapshot, \
                patch.object(java_autopilot, 'unpack', side_effect=unpack), \
                patch.object(java_autopilot, 'randbelow', side_effect=range(1, 5)), \
                patch.object(fixture_runner, 'BUILD_SECONDS', 1), patch.object(fixture_runner, 'DRAIN_SECONDS', 0.5):
            cases = self.fresh(4)
            self.assertEqual([case[1] for case in cases], [1, 3, 4])
            self.assertFalse(sources[0].exists())
            self.assertFalse(fixture_runner.live_groups({int(pid_file.read_text())}))
            self.assertIn('timed out', (self.pool / 'batch-0000/native.log').read_text())
            self.assertEqual(java_autopilot.fresh_cases(self.stage, self.work, self.home, 'abc', 4, paired=set()), cases)
            snapshot.assert_called_once()

    def test_nonzero_builder_with_no_verified_world_records_the_failure(self):
        def unpack(_archive, _digest, source, _builder):
            script = source / 'gradlew'
            script.write_text('#!/bin/sh\nexit 42\n')
            script.chmod(0o700)
            self.manifest('seed-1', 1, reopened=False)

        with patch.object(java_autopilot, 'snapshot', return_value=('archive', 'digest')), \
                patch.object(java_autopilot, 'unpack', side_effect=unpack), \
                patch.object(java_autopilot, 'randbelow', return_value=1):
            with self.assertRaisesRegex(RuntimeError, 'exit 42'):
                self.fresh(1)
        self.assertEqual(list(self.pool.glob('seed-*')), [])

    def test_two_release_lanes_share_one_failed_batch_per_tick(self):
        queue = self.home / 'releases'
        for lane in ('mac-java', 'linux-java'):
            release.save(queue / lane / 'release.json', {'id': lane, 'target': lane, 'status': 'live',
                         'submitted_at': 'now', 'based_on': 'abc', 'revision': 'def'})
            release.save(queue / lane / 'qualification.json', {'stages': [self.stage['id']]})
        with patch.object(java_autopilot, 'compare', side_effect=RuntimeError('No fresh starts')) as compare:
            java_autopilot.reconcile(self.home, 'compare')
            compare.assert_called_once()
        for lane in ('mac-java', 'linux-java'):
            self.assertEqual(release.load(queue / lane / 'comparison-error.json')['error'], 'No fresh starts')
            self.assertFalse((queue / lane / 'post-release.json').exists())

    def test_current_pins_get_compared_before_the_older_release_backlog(self):
        queue = self.home / 'releases'
        releases = [
            ('mac-old', 'mac-java', 'a', '1'),
            ('linux-old', 'linux-java', 'b', '2'),
            ('linux-current', 'linux-java', 'c', '3'),
            ('mac-current', 'mac-java', 'd', '4'),
        ]
        for name, lane, revision, when in releases:
            release.save(queue / name / 'release.json', {'id': name, 'target': lane, 'status': 'live',
                         'submitted_at': when, 'based_on': 'base', 'revision': revision})
            release.save(queue / name / 'qualification.json', {'stages': [self.stage['id']]})
        release.save(queue / 'production-linux-java.json', {'revision': 'c'})
        release.save(queue / 'production-mac-java.json', {'revision': 'd'})

        with patch.object(java_autopilot, 'compare', return_value={}) as compare:
            java_autopilot.reconcile(self.home, 'compare')
        self.assertEqual([call.args[2]['id'] for call in compare.call_args_list],
                         ['linux-current', 'mac-current', 'mac-old', 'linux-old'])
        self.assertEqual([call.kwargs.get('priority', False) for call in compare.call_args_list],
                         [True, True, False, False])

    def test_scored_cohorts_resume_before_opening_comparisons_for_new_pins(self):
        queue = self.home / 'releases'
        stage = self.stage['id']
        evidence = {'stages': [stage]}
        for index, (revision, pairs) in enumerate([('earlier', 2), ('nearly-done', 7), ('live', 0)]):
            candidate = {'id': revision, 'target': 'linux-java', 'status': 'live',
                         'submitted_at': str(index), 'based_on': 'base', 'revision': revision}
            release.save(queue / revision / 'release.json', candidate)
            release.save(queue / revision / 'qualification.json', evidence)
            if pairs:
                check = java_autopilot.comparison_work(self.home, candidate, evidence)
                release.save(check / 'summary.json', {stage: {'pairs': pairs, 'complete': False}})
        release.save(queue / 'production-linux-java.json', {'revision': 'live'})

        with patch.object(java_autopilot, 'compare', return_value={}) as compare:
            java_autopilot.reconcile(self.home, 'compare')

        self.assertEqual([call.args[2]['id'] for call in compare.call_args_list],
                         ['nearly-done', 'earlier', 'live'])
        self.assertEqual([call.kwargs['priority'] for call in compare.call_args_list], [False, False, True])
        self.assertEqual([call.kwargs['resume'] for call in compare.call_args_list], [True, False, False])

    def test_a_single_finished_arm_gets_its_partner_before_starting_a_new_comparison(self):
        queue = self.home / 'releases'
        evidence = {'stages': [self.stage['id']]}
        for revision in ('partial', 'new'):
            candidate = {'id': revision, 'target': 'linux-java', 'status': 'live',
                         'submitted_at': revision, 'based_on': 'base', 'revision': revision}
            release.save(queue / revision / 'release.json', candidate)
            release.save(queue / revision / 'qualification.json', evidence)
            check = java_autopilot.comparison_work(self.home, candidate, evidence)
            if revision == 'partial':
                release.save(check / 'find-exposed-iron-seed-73-4de7590b721bc483-base.json',
                             {'outcome': 'pass', 'revision': 'base'})
            else:
                release.save(check / 'plan.json', {'candidate': revision})
        release.save(queue / 'production-linux-java.json', {'revision': 'new'})
        with patch.object(java_autopilot, 'compare', return_value={}) as compare:
            java_autopilot.reconcile(self.home, 'compare')
        self.assertEqual([call.args[2]['id'] for call in compare.call_args_list], ['partial', 'new'])
        self.assertEqual([call.kwargs['resume'] for call in compare.call_args_list], [True, False])
        self.assertFalse((queue / 'partial/post-release.json').exists())

    def test_a_live_cutover_interrupts_backfill_after_its_current_pair(self):
        queue = self.home / 'releases'
        linux_pin = queue / 'production-linux-java.json'
        for name, revision, when in [('old-one', 'a', '1'), ('old-two', 'b', '2'), ('new-live', 'c', '3')]:
            release.save(queue / name / 'release.json', {'id': name, 'target': 'linux-java', 'status': 'live',
                         'submitted_at': when, 'based_on': 'base', 'revision': revision})
            release.save(queue / name / 'qualification.json', {'stages': [self.stage['id']]})
        release.save(linux_pin, {'revision': 'earlier'})

        def finish_pair(*args, **kwargs):
            release.save(linux_pin, {'revision': 'c'})
            return {}

        with patch.object(java_autopilot, 'compare', side_effect=finish_pair) as compare:
            java_autopilot.reconcile(self.home, 'compare')
            self.assertEqual([call.args[2]['id'] for call in compare.call_args_list], ['old-one'])
            self.assertFalse(compare.call_args.kwargs['resume'])
            compare.reset_mock()
            java_autopilot.reconcile(self.home, 'compare')
            self.assertEqual(compare.call_args_list[0].args[2]['id'], 'new-live')
            self.assertTrue(compare.call_args_list[0].kwargs['priority'])


class ComparisonInventoryTest(unittest.TestCase):
    def test_only_the_leading_recent_pair_can_rebuild_after_cache_pressure(self):
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            queue = home / 'releases'
            stage = 'reach-portal-room'
            evidence = {'stages': [stage]}
            for name, pairs, finished in [('stale', 7, '2020-01-01T00:00:00Z'),
                                          ('leader', 6, release.timestamp()),
                                          ('later', 1, release.timestamp()), ('live', 0, None)]:
                candidate = dict(id=name, target='linux-java', status='live', submitted_at=name,
                                 based_on='base', revision=name)
                release.save(queue / name / 'release.json', candidate)
                release.save(queue / name / 'qualification.json', evidence)
                if finished:
                    check = java_autopilot.comparison_work(home, candidate, evidence)
                    release.save(check / 'summary.json', {stage: dict(pairs=pairs, complete=False)})
                    release.save(check / f'{stage}-seed-42-base.json', {'finished_at': finished})
            release.save(queue / 'production-linux-java.json', {'revision': 'live'})
            with (patch.object(java_autopilot, 'cached_comparison_revisions', return_value={'live'}),
                  patch.object(java_autopilot, 'compare', return_value={}) as compare):
                java_autopilot.reconcile(home, 'compare')
            self.assertEqual([(c.args[2]['id'], c.kwargs['resume'], c.kwargs['priority'])
                              for c in compare.call_args_list], [('leader', True, False), ('live', False, True)])

    def test_evicted_history_is_skipped_once_per_pass_while_live_and_completed_pairs_still_move(self):
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            queue = home / 'releases'
            release.save(release.pool_config(home), {'linux_benchmark': {'host': 'runner'}})
            stage = 'find-exposed-iron'
            evidence = {'stages': [stage]}
            arms = [('old-base', 'a', 'b'), ('old-candidate', 'c', 'd'), ('cached', 'c', 'b'),
                    ('live', 'd', 'e'), ('complete', 'a', 'f')]
            for index, (name, base, revision) in enumerate(arms):
                candidate = dict(id=name, target='linux-java', status='live', submitted_at=str(index),
                                 based_on=base * 40, revision=revision * 40)
                release.save(queue / name / 'release.json', candidate)
                release.save(queue / name / 'qualification.json', evidence)
                if name in ('old-candidate', 'cached'):
                    check = java_autopilot.comparison_work(home, candidate, evidence)
                    pairs = 5 if name == 'old-candidate' else 2
                    release.save(check / 'summary.json', {stage: dict(pairs=pairs, complete=False)})
                if name == 'complete':
                    check = java_autopilot.comparison_work(home, candidate, evidence)
                    release.save(check / 'summary.json', {stage: dict(pairs=8, complete=True, clear_drop=True)})
            release.save(queue / 'production-linux-java.json', {'revision': 'e' * 40})
            with (patch.object(java_autopilot, 'LinuxBenchmark') as linux,
                  patch.object(java_autopilot, 'compare', return_value={}) as compare):
                worker = linux.return_value
                worker.root = Path('/disposable')
                worker.command.return_value = ('b' * 40 + '\n' + 'c' * 40 + '\n.incoming\n').encode()
                java_autopilot.reconcile(home, 'compare')
                worker.command.assert_called_once()
                self.assertEqual([(c.args[2]['id'], c.kwargs['priority']) for c in compare.call_args_list],
                                 [('cached', False), ('live', True)])
                self.assertEqual([c.kwargs['resume'] for c in compare.call_args_list], [True, False])
                self.assertEqual(release.load(queue / 'complete/post-release.json')['fix_forward'], [stage])
                self.assertFalse((queue / 'old-base/post-release.json').exists())
                self.assertFalse((queue / 'old-candidate/post-release.json').exists())
                # Rewarming either arm on the next pass makes the historical pair eligible again.
                worker.command.return_value += ('a' * 40 + '\n').encode()
                compare.reset_mock()
                java_autopilot.reconcile(home, 'compare')
                self.assertEqual(worker.command.call_count, 2)
                self.assertIn('old-base', [c.args[2]['id'] for c in compare.call_args_list])
                worker.command.side_effect = OSError('inventory unavailable')
                compare.reset_mock()
                java_autopilot.reconcile(home, 'compare')
                self.assertEqual([c.args[2]['id'] for c in compare.call_args_list], ['live'])
