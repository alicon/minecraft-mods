import fcntl
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from unittest.mock import MagicMock, Mock, patch

import java_autopilot
import main_qualification
import release
from bench_mix import waiting
from worker import queue_gate_trials


def git(repo, *argv):
    return subprocess.run(['git', '-C', str(repo), *argv], check=True, capture_output=True, text=True).stdout.strip()


class ComparisonRuntimeTest(unittest.TestCase):
    def test_prepared_practice_is_declared_even_when_an_arm_is_unavailable(self):
        with (TemporaryDirectory() as directory,
              patch.object(java_autopilot, 'LinuxBenchmark') as benchmark,
              patch.object(java_autopilot, 'catalog')):
            home = Path(directory)
            work = home / 'comparison'
            release.save(release.pool_config(home), {'linux_benchmark': {}})
            benchmark.return_value.worker.return_value = None
            candidate = {'based_on': 'base', 'revision': 'candidate'}
            evidence = {'stages': ['defeat-ender-dragon', 'reach-portal-room']}
            self.assertFalse(java_autopilot.compare(home, work, candidate, evidence))
            plan = release.load(work / 'plan.json')
            self.assertEqual(['defeat-ender-dragon'], plan['prepared_end_practice'])
            self.assertFalse((work / 'summary.json').exists())


    def test_live_or_recent_leading_comparison_can_rebuild_an_evicted_candidate_runtime(self):
        with (TemporaryDirectory() as directory,
              patch.object(java_autopilot, 'LinuxBenchmark') as benchmark,
              patch.object(java_autopilot, 'catalog'),
              patch.object(java_autopilot, 'prepare_linux_revisions') as prepare):
            home = Path(directory)
            work = home / 'comparison'
            release.save(release.pool_config(home), {'linux_benchmark': {}})
            release.save(work / 'summary.json', {'iron': {'pairs': 1}})
            runtime = {'bridge_sha256': 'bridge', 'baritone_sha256': 'baritone'}
            benchmark.return_value.worker.side_effect = lambda _, revision: runtime if revision == 'base' else None
            candidate = {'based_on': 'base', 'revision': 'candidate'}
            evidence = {'stages': [], **runtime}
            expected = {'iron': {'pairs': 1}}
            self.assertEqual(java_autopilot.compare(home, work, candidate, evidence), expected)
            self.assertEqual(java_autopilot.compare(home, work, candidate, evidence, resume=True), expected)
            prepare.assert_not_called()
            self.assertEqual(java_autopilot.compare(home, work, candidate, evidence, priority=True), expected)
            prepare.assert_called_once_with(home, 'base', ['candidate'])

            prepare.reset_mock()
            receipt = work / 'iron-seed-42-base.json'
            for invalid in ('invalid', '2099-01-01T00:00:00Z', '2020-01-01T00:00:00Z'):
                release.save(receipt, {'finished_at': invalid})
                self.assertEqual(java_autopilot.compare(home, work, candidate, evidence, resume=True), expected)
            release.save(receipt, {'finished_at': release.timestamp()})
            self.assertEqual(java_autopilot.compare(home, work, candidate, evidence), expected)
            prepare.assert_not_called()
            self.assertEqual(java_autopilot.compare(home, work, candidate, evidence, resume=True), expected)
            prepare.assert_called_once_with(home, 'base', ['candidate'])
            self.assertEqual(release.load(work / 'summary.json'), expected)

    def test_live_comparison_recovers_evicted_arms_from_matching_inputs_only(self):
        with (TemporaryDirectory() as directory,
              patch.object(java_autopilot, 'LinuxBenchmark') as benchmark,
              patch.object(java_autopilot, 'catalog'),
              patch.object(java_autopilot, 'prepare_linux_revisions') as prepare):
            home = Path(directory)
            work = home / 'comparison'
            release.save(release.pool_config(home), {'linux_benchmark': {}})
            release.save(home / 'releases/production-linux-java.json', {'revision': 'live'})
            expected = {'portal': {'pairs': 5}}
            release.save(work / 'summary.json', expected)
            inputs = {'bridge_sha256': 'bridge', 'baritone_sha256': 'baritone'}
            installed = {'candidate': inputs, 'live': inputs}
            benchmark.return_value.worker.side_effect = lambda _, revision: installed.get(revision)
            candidate = {'based_on': 'base', 'revision': 'candidate',
                         'before_pin': {'exact_revision': 'base', 'walking_profile': inputs}}
            evidence = {'stages': [], **inputs}

            self.assertEqual(java_autopilot.compare(home, work, candidate, evidence), expected)
            prepare.assert_not_called()
            self.assertEqual(java_autopilot.compare(home, work, candidate, evidence, priority=True), expected)
            prepare.assert_called_once_with(home, 'candidate', ['base'])
            prepare.reset_mock()
            del installed['candidate']
            self.assertEqual(java_autopilot.compare(home, work, candidate, evidence, priority=True), expected)
            prepare.assert_called_once_with(home, 'live', ['base', 'candidate'])
            prepare.reset_mock()

            for key in inputs:
                installed['live'] = {**inputs, key: 'different'}
                with self.assertRaises(RuntimeError):
                    java_autopilot.compare(home, work, candidate, evidence, priority=True)
            installed['candidate'] = inputs
            for previous in ({}, {'exact_revision': 'other', 'walking_profile': inputs},
                             {'exact_revision': 'base', 'walking_profile': {**inputs, 'bridge_sha256': 'old'}}):
                with self.assertRaises(RuntimeError):
                    java_autopilot.compare(home, work, {**candidate, 'before_pin': previous}, evidence, priority=True)
            prepare.assert_not_called()
            self.assertEqual(release.load(work / 'summary.json'), expected)

    def test_restore_pair_after_bridge_cutover_without_mixing_scored_runtimes(self):
        with (TemporaryDirectory() as directory,
              patch.object(java_autopilot, 'LinuxBenchmark') as benchmark,
              patch.object(java_autopilot, 'catalog'),
              patch.object(java_autopilot, 'prepare_linux_revisions') as prepare):
            home = Path(directory)
            work = home / 'comparison'
            release.save(release.pool_config(home), {'linux_benchmark': {}})
            release.save(home / 'releases/production-linux-java.json', {'revision': 'live'})
            inputs = dict(bridge_sha256='1' * 64, baritone_sha256='2' * 64)
            installed = {'live': dict(inputs, bridge_sha256='3' * 64)}
            benchmark.return_value.worker.side_effect = lambda _, revision: installed.get(revision)
            candidate = dict(based_on='base', revision='candidate',
                             before_pin=dict(exact_revision='base', walking_profile=inputs))
            evidence = dict(inputs, stages=[])
            summary = {'portal': {'pairs': 7}}
            release.save(work / 'summary.json', summary)
            restored = {}
            for rev, code in (('base', '4'), ('candidate', '5')):
                restored[rev] = dict(inputs, runtime_sha256=code * 64)
                release.save(work / f'portal-seed-7-{rev}.json',
                             dict(restored[rev], revision=rev, finished_at=release.timestamp()))

            def rebuild(*args, **kwargs):
                installed.update(restored)

            prepare.side_effect = rebuild
            self.assertEqual(java_autopilot.compare(home, work, candidate, evidence, resume=True), summary)
            prepare.assert_called_once_with(home, 'live', ['base', 'candidate'], bridge_sha256=inputs['bridge_sha256'])
            installed['base'] = dict(restored['base'], runtime_sha256='6' * 64)
            with self.assertRaisesRegex(RuntimeError, 'scored runtime'):
                java_autopilot.compare(home, work, candidate, evidence, resume=True)
            self.assertEqual(release.load(work / 'summary.json'), summary)

            del installed['candidate']
            installed['base'] = installed['live']
            with self.assertRaises(RuntimeError):
                java_autopilot.compare(home, work, candidate, evidence, resume=True)
            del installed['base']
            installed['live']['baritone_sha256'] = '7' * 64
            with self.assertRaises(RuntimeError):
                java_autopilot.compare(home, work, candidate, evidence, resume=True)
            self.assertEqual(prepare.call_count, 1)

    def test_backfill_can_wait_for_the_other_side_of_an_open_pair(self):
        with (TemporaryDirectory() as directory,
              patch.object(java_autopilot, 'LinuxBenchmark'),
              patch.object(java_autopilot, 'catalog') as catalog,
              patch.object(java_autopilot, 'fresh_cases') as cases,
              patch.object(java_autopilot, 'launch_match_arm') as arm):
            home = Path(directory)
            work = home / 'comparison'
            release.save(release.pool_config(home), {'linux_benchmark': {}})
            release.save(home / 'start/fixture.json', {'sha256_of_tar': 'same-world'})
            cases.return_value = [('start', 5, home / 'start')]
            catalog.return_value.definitions = {'iron': {'id': 'iron'}}
            candidate = {'based_on': 'base', 'revision': 'candidate'}
            for paired, first in [([], 'base'), ([{'base': 'pass', 'candidate': 'pass',
                                                      'fixture_sha256': 'other'}], 'candidate')]:
                release.save(work / 'iron-pairs.json', paired)
                arm.reset_mock()
                arm.side_effect = [{'fixture_sha256': 'same-world', 'outcome': 'pass'}, None]
                self.assertFalse(java_autopilot.compare(home, work, candidate, {'stages': ['iron']}))
                self.assertEqual(arm.call_args_list[0].args[5], first)
                self.assertEqual([call.kwargs['priority'] for call in arm.call_args_list], [False, True])
                self.assertFalse(cases.call_args.kwargs['priority'])
                self.assertEqual(release.load(work / 'iron-pairs.json'), paired)
                self.assertFalse((work / 'summary.json').exists())

    def test_resuming_a_scored_cohort_waits_only_for_linux_and_leaves_the_pair_intact_on_timeout(self):
        with (TemporaryDirectory() as directory,
              patch.object(java_autopilot, 'LinuxBenchmark'),
              patch.object(java_autopilot, 'catalog') as catalog,
              patch.object(java_autopilot, 'fresh_cases') as cases,
              patch.object(java_autopilot, 'launch_match_arm', return_value=None) as arm):
            home = Path(directory)
            work = home / 'comparison'
            release.save(release.pool_config(home), {'linux_benchmark': {}})
            release.save(home / 'start/fixture.json', {'sha256_of_tar': 'next-start'})
            cases.return_value = [('start', 5, home / 'start')]
            catalog.return_value.definitions = {'iron': {'id': 'iron'}}
            candidate = {'based_on': 'base', 'revision': 'candidate'}
            previous = [{'base': 'pass', 'candidate': 'pass', 'fixture_sha256': str(i)} for i in (1, 2)]
            summary = {'iron': {'pairs': 2, 'complete': False}}
            release.save(work / 'iron-pairs.json', previous)
            release.save(work / 'summary.json', summary)
            for resume in (False, True):
                result = java_autopilot.compare(home, work, candidate, {'stages': ['iron']}, resume=resume)
                self.assertEqual(result, summary)
                self.assertEqual(arm.call_args.kwargs['priority'], resume)
                self.assertFalse(cases.call_args.kwargs['priority'])
                self.assertEqual(release.load(work / 'iron-pairs.json'), previous)
                self.assertEqual(release.load(work / 'summary.json'), summary)

    def test_current_pair_reserves_exam_seats_only_while_waiting_for_a_lease(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            pool = home / 'dads-beast'
            pool.mkdir()
            release.save(release.pool_config(home), dict(bench_work_mix=dict(dojo=1, exam=34, exploration=65)))
            from bench_mix import partition, seat_order
            seats = partition(10, dict(dojo=1, exam=34, exploration=65))
            worker = Mock()
            worker.worker.return_value = dict(archive_sha256='source', bridge_sha256='bridge')
            result = dict(outcome='pass', fixture_sha256='start')
            def admit(location, wanted, timeout, host, **options):
                self.assertEqual((location, wanted, host), (pool, 1, 'linux'))
                self.assertEqual(options, dict(defer_to_gate=True, work_type='exam', gate_priority=True))
                self.assertTrue(0 < timeout <= 90)
                self.assertTrue(waiting(pool, host, 'exam'))
                self.assertNotIn(0, seat_order(pool, host, seats, 'exploration'))
                return [(2, MagicMock())]

            def launch(*args, **kwargs):
                self.assertFalse(waiting(pool, 'linux', 'exam'))
                return result

            def arm(key):
                return java_autopilot.launch_match_arm(home, home / 'comparison', key, {'id': 'iron'},
                    ('fixture', 5, Path('frozen-world')), 'candidate', {}, worker, priority=True)

            with patch.object(java_autopilot, 'admit_workers', side_effect=admit) as seat, \
                    patch.object(java_autopilot, 'launch_linux_trial', side_effect=launch):
                with queue_gate_trials(pool, 'linux', 0, Event()):
                    self.assertIsNone(arm('queued'))
                    seat.assert_not_called()
                self.assertEqual(arm('current'), result)
                self.assertIn(0, seat_order(pool, 'linux', seats, 'exploration'))
                seat.side_effect = TimeoutError('Release smoke has priority')
                self.assertIsNone(arm('busy'))
                self.assertFalse(waiting(pool, 'linux', 'exam'))
                self.assertEqual(arm('current'), result)
                self.assertEqual(seat.call_count, 2)

    def test_restarts_a_missing_arm_and_keeps_the_previous_local_record(self):
        with TemporaryDirectory() as directory, \
                patch.object(java_autopilot, 'admit_workers') as admit, \
                patch.object(java_autopilot, 'collect_linux_trial',
                             side_effect=AssertionError('The worker cannot collect a missing trial')) as collect, \
                patch.object(java_autopilot, 'launch_linux_trial') as launch:
            home = Path(directory)
            pool = home / 'dads-beast'
            pool.mkdir()
            admit.return_value = [(2, MagicMock())]
            work = home / 'comparison'
            root = work / 'iron-fixture-base'
            record = {'job': 'missing-job', 'request': {'revision': 'base'}}
            release.save(root / 'linux-job.json', record)
            worker = Mock()
            runtime = {'archive_sha256': 'source', 'bridge_sha256': 'bridge'}
            worker.worker.side_effect = lambda name, *args: {
                'runtime': runtime, 'capacity': {}, 'inspect': {'state': 'missing'},
            }[name]
            result = {'outcome': 'pass', 'fixture_sha256': 'frozen-world'}
            launch.return_value = result
            segment, case, settings = {'id': 'iron'}, ('fixture', 5, Path('frozen-world')), {}

            self.assertEqual(java_autopilot.launch_match_arm(
                home, work, root.name, segment, case, 'base', settings, worker), result)

            collect.assert_not_called()
            admit.assert_called_once_with(pool, 1, 0, 'linux', defer_to_gate=True,
                                          work_type='exam', gate_priority=True)
            launch.assert_called_once()
            self.assertEqual(launch.call_args.args[:9],
                             (pool, 'source', 'bridge', 'base', root, segment, case, 2, 20))
            self.assertEqual(release.load(root.with_suffix('.json')), result)
            archived, = (work / 'recovery').glob('*/iron-fixture-base/linux-job.json')
            self.assertEqual(release.load(archived), record)

    def test_resumes_an_existing_remote_arm(self):
        with TemporaryDirectory() as directory, \
                patch.object(java_autopilot, 'admit_workers') as admit, \
                patch.object(java_autopilot, 'collect_linux_trial', return_value={'outcome': 'pass'}) as collect, \
                patch.object(java_autopilot, 'launch_linux_trial') as launch:
            home = Path(directory)
            (home / 'dads-beast').mkdir()
            work = home / 'comparison'
            root = work / 'iron-fixture-base'
            request = {'revision': 'base'}
            release.save(root / 'linux-job.json', {'job': 'running-job', 'slot': 3, 'request': request})
            worker = Mock()
            worker.worker.side_effect = lambda name, *args: {
                'runtime': {'archive_sha256': 'source'}, 'capacity': {}, 'inspect': {'state': 'running'},
            }[name]

            self.assertEqual(java_autopilot.launch_match_arm(
                home, work, root.name, {}, ('fixture', 5, None), 'base', {}, worker), {'outcome': 'pass'})

            launch.assert_not_called()
            admit.assert_not_called()
            self.assertTrue((home / 'dads-beast' / 'bench-linux-3.lock').exists())
            self.assertEqual(collect.call_args.args[:4], (worker, 'running-job', request, root))
            self.assertFalse((work / 'recovery').exists())


class ComparisonRetentionTest(unittest.TestCase):
    def test_only_cold_failed_bot_copies_with_a_reproducible_paired_start_expire(self):
        from fixtures import sha256, tar_digest
        with TemporaryDirectory() as directory:
            home = Path(directory).resolve()
            root = home / 'releases/java-comparisons'
            old = java_autopilot.time() - 3 * 86400
            stage = 'reach-portal-room'
            name = 'seed-2-' + 'b' * 16

            def trial(index, **overrides):
                work = root / f'{index:064x}'
                job = work / f'{stage}-{name}-candidate'
                report = job / 'reports/expedition-survival.ABC123'
                world = report / 'saved-world'
                world.mkdir(parents=True)
                (world / 'level.dat').write_bytes(b'played')
                (world / 'region').mkdir()
                (world / 'region/r.0.0.mca').touch()
                (report / 'status').write_text('failed')
                (report / 'actions.jsonl').write_text('trace')
                (report / 'contact-sheet.png').write_bytes(b'visual')
                archive = work / 'fixtures' / stage / name
                start = archive / 'world'
                (start / 'region').mkdir(parents=True)
                (start / 'level.dat').write_bytes(b'start')
                (start / 'region/r.0.0.mca').touch()
                release.save(archive / 'restore.json', {'source': 'world'})
                digest = tar_digest(start)
                restore = sha256(archive / 'restore.json')
                release.save(archive / 'fixture.json', dict(seed=2, origin='assisted',
                             sha256_of_tar=digest, restore_sha256=restore))
                release.save(work / (stage + '-pairs.json'), [
                    dict(fixture=name, fixture_sha256=digest, base='pass', candidate='fail-bot')])
                score = dict(host='linux', fixture=name, fixture_sha256=digest, restore_sha256=restore,
                             outcome='fail-bot', finished_at='2026-01-01', segment=stage, seed=2,
                             report=str(report.relative_to(job)))
                release.save(job / 'scored.json', {**score, **overrides})
                for path in work.rglob('*'):
                    os.utime(path, (old, old))
                return world, archive

            expired, archive = trial(1)
            stamp = expired.parent.stat().st_mtime_ns
            (expired / 'region').touch()
            protected = [trial(2, outcome='fail-mushroom'), trial(3, fixture_sha256='f' * 64),
                         trial(4, report='other'), trial(5, finished_at=None), trial(6), trial(7),
                         trial(8), trial(9), trial(10), trial(11), trial(12), trial(13), trial(14)]
            (protected[4][0] / 'level.dat').touch()
            (protected[5][1] / 'world/level.dat').write_bytes(b'changed')
            (protected[6][0].parent / 'saved-world.restore.json').touch()
            (protected[7][0].parents[3] / (stage + '-pairs.json')).unlink()
            (protected[8][1] / 'restore.json').write_text('{}')
            (protected[9][0] / 'session.lock').touch()
            (protected[11][0] / 'region/r.0.0.mca').touch()
            (protected[12][0] / 'region/r.1.1.mca').symlink_to(archive / 'world/level.dat')
            link = protected[10][0]
            link.rename(home / 'keep')
            link.symlink_to(home / 'keep', target_is_directory=True)
            with patch.object(java_autopilot, 'volume_has_room', return_value=True):
                java_autopilot.reclaim_comparison_worlds(home)
                self.assertTrue(expired.exists())
            with patch.object(java_autopilot, 'volume_has_room', return_value=False):
                java_autopilot.reclaim_comparison_worlds(home)
                java_autopilot.reclaim_comparison_worlds(home)
            self.assertFalse(expired.exists())
            self.assertEqual(expired.parent.stat().st_mtime_ns, stamp)
            self.assertEqual((expired.parent / 'actions.jsonl').read_text(), 'trace')
            self.assertTrue((expired.parent / 'contact-sheet.png').exists())
            self.assertTrue((expired.parents[2] / 'scored.json').is_file())
            self.assertEqual((archive / 'world/level.dat').read_bytes(), b'start')
            for world, _ in protected:
                self.assertTrue((world / 'level.dat').is_file(), world)


class FollowLivePinTest(unittest.TestCase):
    def setUp(self):
        self.scratch = TemporaryDirectory()
        root = Path(self.scratch.name)
        self.repo = root / 'repo'
        self.repo.mkdir()
        git(self.repo, 'init', '-q')
        git(self.repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'one')
        self.first = git(self.repo, 'rev-parse', 'HEAD')
        git(self.repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'two')
        self.second = git(self.repo, 'rev-parse', 'HEAD')
        git(self.repo, 'checkout', '-q', '--detach', self.first)
        self.home = root / 'home'
        (self.home / 'releases').mkdir(parents=True)

    def tearDown(self):
        self.scratch.cleanup()

    def pin(self, mac, linux):
        for lane, revision in (('mac', mac), ('linux', linux)):
            (self.home / 'releases' / f'production-{lane}-java.json').write_text(json.dumps({'revision': revision}))

    def test_reclaims_only_reproducible_superseded_main_archives_under_pressure(self):
        queue = self.home / 'releases'
        with patch.object(release, 'REPO', self.repo), patch.object(java_autopilot, 'volume_has_room') as room:
            def package(lane, rev, **extra):
                target = lane + '-java'
                folder = queue / f'{target}-{rev}'
                archive = folder / f'expedition-{rev[:8]}.zip'
                release.atomic(archive, release.git('archive', '--format=zip', rev))
                release.save(folder / 'release.json', dict({
                    'revision': rev, 'id': folder.name, 'target': target, 'submitted_at': release.timestamp(),
                    'artifact': archive.name, 'status': 'live', 'owner': 'Main release',
                    'sha256': release.sha(archive)}, **extra))
                return archive

            old = package('mac', self.first)
            other = package('linux', self.first)
            live = package('mac', self.second)
            self.pin(self.second, self.first)
            room.return_value = False
            java_autopilot.reclaim_superseded_archives(self.home)
            self.assertTrue(old.exists() and other.exists() and live.exists())
            self.pin(self.second, self.second)
            pin = queue / 'production-linux-java.json'
            release.save(pin, {'revision': self.second, 'previous_pin': {'exact_revision': self.first}})
            java_autopilot.reclaim_superseded_archives(self.home)
            self.assertTrue(old.exists() and other.exists())
            self.pin(self.second, self.second)
            room.return_value = True
            java_autopilot.reclaim_superseded_archives(self.home)
            self.assertTrue(old.exists())
            room.return_value = False
            digest = release.sha(old)
            other.write_bytes(b'changed after release')
            java_autopilot.reclaim_superseded_archives(self.home)
            self.assertFalse(old.exists())
            self.assertTrue(live.exists() and other.exists())
            self.assertEqual(release.sha(package('mac', self.first, status='staged')), digest)
            java_autopilot.reclaim_superseded_archives(self.home)
            self.assertTrue(old.exists())
            custom = package('mac', self.first, owner='manual')
            java_autopilot.reclaim_superseded_archives(self.home)
            self.assertTrue(custom.exists())
            old = package('mac', self.first)
            with patch.object(release, 'git', return_value=b'different Git archive'):
                java_autopilot.reclaim_superseded_archives(self.home)
            self.assertTrue(old.exists())

    def test_cold_mac_copy_needs_an_idle_verified_release_and_a_newer_install(self):
        queue = self.home / 'releases'
        runtime = self.home / 'mac-runtime'
        config = self.home / 'dads-beast/pool-config.json'
        noelle = self.home / 'noelle-lane/status.json'
        revision = self.first
        self.pin(self.second, self.second)
        pin = {'mac': {'exact_revision': self.second}}
        release.save(config, {'fleet_campaign_rollout': pin})
        with patch.object(release, 'REPO', self.repo), patch.object(java_autopilot, 'volume_has_room', return_value=False):
            folder = queue / f'mac-java-{revision}'
            old = runtime / f'expedition-{revision[:8]}.zip'
            current = runtime / f'expedition-{self.second[:8]}.zip'
            data = release.git('archive', '--format=zip', revision)
            release.atomic(old, data)
            release.save(folder / 'release.json', {
                'revision': revision, 'target': 'mac-java', 'id': folder.name, 'status': 'live',
                'owner': 'Main release', 'artifact': old.name, 'sha256': release.sha(old),
                'submitted_at': release.timestamp()})
            def keep():
                java_autopilot.reclaim_superseded_archives(self.home)
                self.assertTrue(old.exists())

            keep()
            release.atomic(current, release.git('archive', '--format=zip', self.second))
            keep()
            os.utime(old, (1, 1))
            current.rename(runtime / 'absent')
            keep()
            (runtime / 'absent').rename(current)
            release.save(config, {'fleet_campaign_rollout': None})
            keep()
            release.save(config, {'fleet_campaign_rollout': pin, 'mac_campaign_comparison': [{'revision': revision[:8]}]})
            keep()
            release.save(config, {'fleet_campaign_rollout': pin})
            release.save(noelle, {'active_revision': revision})
            keep()
            release.save(noelle, {'active_revision': self.second})
            old.write_bytes(b'not the released archive')
            os.utime(old, (1, 1))
            keep()
            old.unlink()
            outside = self.home / 'elsewhere.zip'
            outside.write_bytes(data)
            os.utime(outside, (1, 1))
            old.symlink_to(outside)
            keep()
            old.unlink()
            old.write_bytes(data)
            os.utime(old, (1, 1))
            with patch.object(release, 'git', return_value=b'not reproducible'):
                keep()
            java_autopilot.reclaim_superseded_archives(self.home)
            self.assertFalse(old.exists())
            self.assertTrue(current.is_file() and outside.is_file() and (folder / 'release.json').is_file())

    def test_ship_and_pin_refresh_lock_the_shared_refs_through_the_tip_read(self):
        remote = self.repo.parent / 'origin'
        linked = self.repo.parent / 'release'
        git(self.repo, 'init', '-q', '-b', 'main', str(remote))
        git(remote, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'remote')
        tip = git(remote, 'rev-parse', 'HEAD')
        git(self.repo, 'remote', 'add', 'origin', str(remote))
        git(self.repo, 'worktree', 'add', '-q', '--detach', str(linked))
        self.pin(tip, tip)
        checked = []
        run = subprocess.run

        def probe(argv, **kwargs):
            if argv[3] == 'fetch' or argv[-1] == 'origin/main^{commit}':
                with (self.repo / '.git/mushroom-release-fetch.lock').open('a') as other:
                    with self.assertRaises(BlockingIOError):
                        fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
                checked.append(argv[3])
            return run(argv, **kwargs)

        with patch.object(release, 'REPO', linked), patch.object(subprocess, 'run', side_effect=probe):
            # The missing pin must be fetched, but the unrelated history cannot be deployed.
            self.assertFalse(java_autopilot.follow_live_pin(self.home))
            self.assertEqual(main_qualification.main_tip(), tip)
        self.assertEqual(checked, ['fetch', 'fetch', 'rev-parse'])
        self.assertEqual(git(linked, 'status', '--porcelain'), '')

    def test_moves_to_the_shared_live_pin(self):
        self.pin(self.second, self.second)
        with patch.object(release, 'REPO', self.repo):
            self.assertTrue(java_autopilot.follow_live_pin(self.home))
        self.assertEqual(git(self.repo, 'rev-parse', 'HEAD'), self.second)

    def test_waits_when_the_slower_pin_still_matches_the_checkout(self):
        self.pin(self.second, self.first)
        with patch.object(release, 'REPO', self.repo):
            self.assertFalse(java_autopilot.follow_live_pin(self.home))
        self.assertEqual(git(self.repo, 'rev-parse', 'HEAD'), self.first)

    def test_moves_to_the_slower_live_pin_while_the_other_host_is_ahead(self):
        git(self.repo, 'checkout', '-q', '--detach', self.second)
        git(self.repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'three')
        newest = git(self.repo, 'rev-parse', 'HEAD')
        git(self.repo, 'checkout', '-q', '--detach', self.first)
        self.pin(self.second, newest)
        with patch.object(release, 'REPO', self.repo):
            self.assertTrue(java_autopilot.follow_live_pin(self.home))
        self.assertEqual(git(self.repo, 'rev-parse', 'HEAD'), self.second)

    def test_keeps_the_checkout_when_neither_pin_contains_the_other(self):
        git(self.repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'other')
        other = git(self.repo, 'rev-parse', 'HEAD')
        git(self.repo, 'checkout', '-q', '--detach', self.first)
        self.pin(self.second, other)
        with patch.object(release, 'REPO', self.repo):
            self.assertFalse(java_autopilot.follow_live_pin(self.home))
        self.assertEqual(git(self.repo, 'rev-parse', 'HEAD'), self.first)

    def test_leaves_a_dirty_checkout_alone(self):
        self.pin(self.second, self.second)
        (self.repo / 'scratch.txt').write_text('local work')
        with patch.object(release, 'REPO', self.repo):
            self.assertFalse(java_autopilot.follow_live_pin(self.home))
        self.assertEqual(git(self.repo, 'rev-parse', 'HEAD'), self.first)

    def test_never_moves_back_to_an_older_pin(self):
        git(self.repo, 'checkout', '-q', '--detach', self.second)
        self.pin(self.first, self.first)
        with patch.object(release, 'REPO', self.repo):
            self.assertFalse(java_autopilot.follow_live_pin(self.home))
        self.assertEqual(git(self.repo, 'rev-parse', 'HEAD'), self.second)


class QualificationReceiptTest(unittest.TestCase):
    def test_late_smoke_cannot_replace_a_published_witness(self):
        with TemporaryDirectory() as directory, patch.object(java_autopilot, 'qualified'):
            home = Path(directory)
            queue = home / 'releases'
            revision = 'a' * 40
            candidate_id = f'linux-java-{revision}'
            work = queue / candidate_id
            work.mkdir(parents=True)
            pin = queue / 'production-linux-java.json'
            receipt = work / 'qualification.json'
            alternate = home / 'late-smoke.json'
            original = {'smoke': {'run': 'first'}}
            later = {'smoke': {'run': 'late'}}
            release.save(alternate, later)
            for status, cutover in [('queued', False), ('awaiting-native-canary', True),
                                    ('live', True), ('live', False), ('rolled-back', False)]:
                with self.subTest(status=status, cutover=cutover):
                    release.save(work / 'release.json', {'id': candidate_id, 'target': 'linux-java',
                                                       'revision': revision, 'status': status})
                    release.save(receipt, original)
                    release.save(pin, {'candidate': candidate_id} if cutover else {})
                    java_autopilot.register(home, candidate_id, alternate)
                    self.assertEqual(release.load(receipt), later if status == 'queued' else original)


class FollowLinuxScorerTest(unittest.TestCase):
    def test_reconciles_the_scorer_as_soon_as_the_linux_pin_is_live(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            queue = home / 'releases'
            revision = 'a' * 40
            candidate_id = f'linux-java-{revision}'
            work = queue / candidate_id
            proof = home / 'native-smoke.json'
            pin = queue / 'production-linux-java.json'
            release.save(proof, {'smoke': {'run': 'linux-native-smoke'}})
            release.save(work / 'release.json', {'id': candidate_id, 'target': 'linux-java',
                                               'revision': revision, 'status': 'queued',
                                               'submitted_at': release.timestamp()})

            def publish_pin(home, candidate, work, evidence):
                release.save(pin, {'revision': candidate['revision'], 'native': {'verified': True}})

            def check_scorer_pin(home):
                self.assertEqual(release.load(pin)['revision'], revision)
                self.assertEqual(release.load(work / 'release.json')['status'], 'live')

            with patch.object(java_autopilot, 'qualified'), \
                    patch.object(java_autopilot, 'promote', side_effect=publish_pin), \
                    patch.object(java_autopilot, 'follow_linux_scorer', side_effect=check_scorer_pin) as follow:
                java_autopilot.register_and_promote(home, candidate_id, proof)
                follow.assert_called_once_with(home)
            # The second host can still be playing its smoke in the same ship pass.
            status = release.load(home / 'release-autopilot/promote-status.json')
            self.assertEqual(status['phase'], 'qualifying-main')
            self.assertEqual(status['step'], 'qualify_main')

    def test_standalone_promotion_finishes_idle(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            with patch.object(sys, 'argv', ['java_autopilot.py', '--qa-home', str(home),
                                           '--qualify', 'example', 'proof.json']), \
                    patch.object(java_autopilot, 'register'), \
                    patch.object(java_autopilot, 'follow_linux_scorer'), patch.object(os, 'umask'):
                java_autopilot.main()
            self.assertEqual(release.load(home / 'release-autopilot/promote-status.json')['phase'], 'idle')

    def test_installs_the_verified_revision_and_records_the_checked_source(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            revision = 'a' * 40
            queue = home / 'releases'
            release.save(queue / 'production-linux-java.json',
                         {'revision': revision, 'native': {'verified': True}})
            pool = release.pool_config(home)
            fleet = {'linux_benchmark': {}, 'fleet_campaign_rollout': {'linux': {'exact_revision': 'b' * 40}}}
            release.save(pool, fleet)
            target = home / 'results.py'
            target.write_bytes(b'old_scorer = True\n')
            expected = b'new_scorer = True\n'
            runner = home / 'linux_job.py'
            runner.write_bytes(b'old_runner = True\n')
            runner.chmod(0o755)
            sources = {'results.py': expected, 'linux_job.py': b'new_runner = True\n'}
            # A receipt written before runner installs must not skip the new file.
            release.save(queue / 'linux-scorer.json', {'revision': revision, 'sha256': release.sha(target)})
            with patch.object(release, 'git', side_effect=lambda _, path, timeout: sources[Path(path).name]) as git_source, \
                    patch.object(java_autopilot, 'LinuxBenchmark') as linux:
                worker = linux.return_value
                worker.runner = runner
                worker.command.side_effect = lambda _, *args, payload, timeout: subprocess.check_output(
                    [sys.executable, *args], input=payload, timeout=timeout)
                java_autopilot.follow_linux_scorer(home)
                worker.command.assert_not_called()
                fleet['fleet_campaign_rollout']['linux']['exact_revision'] = revision
                release.save(pool, fleet)
                java_autopilot.follow_linux_scorer(home)
                java_autopilot.follow_linux_scorer(home)
                self.assertEqual(git_source.call_count, 2)
                for name in sources:
                    git_source.assert_any_call('show', f'{revision}:tools/mushroom-bench/{name}', timeout=15)
                self.assertEqual(worker.command.call_count, 2)
            self.assertEqual(target.read_bytes(), expected)
            self.assertEqual(runner.read_bytes(), sources['linux_job.py'])
            self.assertEqual(runner.stat().st_mode & 0o777, 0o755)
            self.assertEqual(release.load(queue / 'linux-scorer.json'),
                             {'revision': revision, 'sha256': release.sha(target), 'runner_sha256': release.sha(runner)})


class FixtureAdmissionTest(unittest.TestCase):
    def test_only_live_fixture_builders_reclaim_disk_space(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            (home / 'dads-beast').mkdir()
            with patch.object(java_autopilot, 'mac_trial_disk_has_room', return_value=False), \
                    patch.object(java_autopilot, 'make_room_for_mac_trial', return_value=True) as reclaim:
                with java_autopilot.fixture_seat(home, priority=False) as seat:
                    self.assertIsNone(seat)
                reclaim.assert_not_called()
                with java_autopilot.fixture_seat(home, priority=True) as seat:
                    self.assertIsNotNone(seat)
                reclaim.assert_called_once_with(home)

    def test_live_fixture_builder_requests_the_next_mac_seat(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            pool = home / 'dads-beast'
            pool.mkdir()
            with (pool / 'bench-mac-0.lock').open('a') as occupied:
                java_autopilot.fcntl.flock(occupied, java_autopilot.fcntl.LOCK_EX)

                def release_current_trial(seconds):
                    self.assertTrue(waiting(pool, 'mac', 'exam'))
                    java_autopilot.fcntl.flock(occupied, java_autopilot.fcntl.LOCK_UN)

                with patch.object(java_autopilot, 'sleep', side_effect=release_current_trial), \
                        patch.object(java_autopilot, 'mac_trial_disk_has_room', return_value=True):
                    with java_autopilot.fixture_seat(home, priority=True) as seat:
                        self.assertIsNotNone(seat)
                        self.assertTrue(waiting(pool, 'mac', 'exam'))
            self.assertFalse(waiting(pool, 'mac', 'exam'))

    def test_serial_runner_drains_for_waiting_exam_and_resumes_afterwards(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            pool = home / 'dads-beast'
            deep = home / 'feature-evidence/deep-dive-mode-191'
            deep.mkdir(parents=True)
            script = deep / 'run.py'
            script.touch()
            (deep / 'pid').write_text('321')
            release.save(release.pool_config(home), {'mac_target_active': 0, 'linux_benchmark': {'reserve_gib': 1024}})
            release.save(deep / 'queue.json', {'revision': 'current'})
            release.save(home / 'releases/production-mac-java.json', {'revision': 'current'})
            with patch.object(java_autopilot.subprocess, 'run') as ps, \
                    patch.object(java_autopilot.os, 'kill') as drain, \
                    patch.object(java_autopilot.subprocess, 'Popen') as start:
                with queue_gate_trials(pool, 'mac', 0, Event()):
                    ps.return_value.stdout = str(script)
                    java_autopilot.sync_serial_mac(home)
                    drain.assert_called_once_with(321, java_autopilot.signal.SIGTERM)
                    ps.return_value.stdout = ''
                    java_autopilot.sync_serial_mac(home)
                    start.assert_not_called()
                start.return_value.pid = 456
                java_autopilot.sync_serial_mac(home)
                start.assert_called_once()
                self.assertEqual((deep / 'pid').read_text(), '456\n')

    def test_background_builder_yields_without_consuming_seeds(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            work = home / 'comparison'
            stage = {'id': 'find-exposed-iron'}
            pool = home / 'dads-beast'
            pool.mkdir()
            marker = home / java_autopilot.MAC_STOP
            marker.parent.mkdir(parents=True)
            with patch.object(java_autopilot, 'practice_cases', return_value=[]), patch.object(java_autopilot, 'snapshot') as snapshot:
                with (pool / 'bench-mac-0.lock').open('a') as seat:
                    java_autopilot.fcntl.flock(seat, java_autopilot.fcntl.LOCK_EX)
                    self.assertEqual(java_autopilot.fresh_cases(stage, work, home, 'abc', 4), [])
                marker.write_text('main release smoke 42')
                self.assertEqual(java_autopilot.fresh_cases(stage, work, home, 'abc', 4), [])
                snapshot.assert_not_called()
            self.assertFalse((work / 'fixtures' / stage['id'] / 'builder-seeds.json').exists())


class AutopilotStageHeartbeatTests(unittest.TestCase):
    def test_publish_stage_writes_mode_status_atomically(self):
        import json
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            ok = java_autopilot.publish_stage(
                home,
                'compare',
                'comparing',
                revision='a' * 40,
                target='linux-java',
                step='pairs:S0-adopt,S1-stone',
            )
            self.assertTrue(ok)
            data = json.loads((home / 'release-autopilot/compare-status.json').read_text())
            self.assertEqual(data['mode'], 'compare')
            self.assertEqual(data['phase'], 'comparing')
            self.assertEqual(data['revision'], 'a' * 40)
            self.assertEqual(data['target'], 'linux-java')
            self.assertEqual(data['step'], 'pairs:S0-adopt,S1-stone')
            self.assertTrue(data['updated_at'].endswith('Z'))


if __name__ == '__main__':
    unittest.main()
