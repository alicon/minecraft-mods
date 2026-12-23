from collections import Counter
from concurrent.futures import CancelledError
import fcntl
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from bench_mix import TRAINING_FIRST, demand_path, mix, partition, request_work, seat_order, waiting
from bet_selection import exact_java_canary
from dojo_jobs import DRILLS, SCHEDULES, portfolio_profiles, profiles_for, store_portfolio
from dojo_order import FIRST_DRILLS, FOUNDATIONS, wave
from fixtures import now, sha256, write_json
from worker import admit_workers


class WorkMixTest(unittest.TestCase):
    def test_staging_a_new_bridge_does_not_change_the_default_or_trust_a_filename(self):
        from bench import native_bridge

        with TemporaryDirectory() as folder:
            home = Path(folder)
            runtime = home / 'mac-runtime'
            (runtime / 'staged').mkdir(parents=True)
            installed = runtime / 'mc-agent-mcp-installed.jar'
            installed.write_bytes(b'live')
            candidate = runtime / 'staged/mc-agent-mcp-candidate.jar'
            candidate.write_bytes(b'candidate')
            digest = sha256(candidate)
            self.assertEqual(native_bridge(home), installed)
            self.assertEqual(native_bridge(home, digest), candidate)
            candidate.write_bytes(b'different')
            self.assertIsNone(native_bridge(home, digest))

    def test_linux_smoke_uses_the_exact_staged_bridge_and_rejects_an_old_runtime(self):
        from gate_runtime import prepare_linux_revisions

        current, staged = 'a' * 64, 'b' * 64
        base = dict(bridge='/bin/installed.jar', bridge_sha256=current, node='/node', node_sha256='c' * 64)
        original = dict(archive_sha256='zip', bridge_sha256=current)
        with TemporaryDirectory() as folder, patch('gate_runtime.LinuxBenchmark') as linux, \
                patch('gate_runtime.snapshot') as snapshot:
            home = Path(folder)
            write_json(home / 'dads-beast/pool-config.json', {'linux_benchmark': {}})
            archive = home / 'source.zip'
            archive.write_bytes(b'zip')
            snapshot.return_value = archive, 'zip'
            worker = linux.return_value
            worker.root = Path('/bench')
            worker.runner = worker.root / 'linux_job.py'
            worker.command.return_value = json.dumps(base)
            worker.worker.side_effect = [None, {**original, 'bridge_sha256': staged}, original, original]
            prepare_linux_revisions(home, 'live', ['candidate'], bridge_sha256=staged)
            args = worker.command.call_args.args
            self.assertEqual(args[args.index('--bridge') + 1], f'/bench/bin/mc-agent-mcp-{staged}.jar')
            self.assertEqual(args[args.index('--bridge-sha256') + 1], staged)
            with self.assertRaisesRegex(ValueError, 'pinned inputs'):
                prepare_linux_revisions(home, 'live', ['stale'], bridge_sha256=staged)
            prepare_linux_revisions(home, 'live', ['ordinary'])

    def test_mac_admission_waits_for_a_complete_sample_after_inspection_timeout(self):
        with TemporaryDirectory() as folder:
            pool = Path(folder)
            slots = {'mac': 1}
            write_json(pool / 'pool-config.json', {'bench_slots': slots, 'mac_target_active': 3})
            state = {'at_utc': now(), 'bench_slots': slots, 'mac': {'inspection_error': 'TimeoutExpired'}}
            write_json(pool / 'pool-state.json', state)

            def next_sample(_seconds):
                self.assertFalse((pool / 'bench-mac-0.lock').exists())
                write_json(pool / 'pool-state.json', {**state, 'mac': {'active_count': 2}})

            with patch('worker.make_room_for_mac_trial', return_value=True), \
                 patch('worker.mac_trial_disk_has_room', return_value=True), \
                 patch('worker.mac_available_memory_gib', return_value=(64, 0)), \
                 patch('worker.time.sleep', side_effect=next_sample) as wait:
                ((slot, lease),) = admit_workers(pool, 1, 2, 'mac')
                with lease:
                    self.assertEqual(slot, 0)
                wait.assert_called_once()

    def test_withdraw_queued_canary_releases_demand_before_taking_a_slot(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            pool = home / 'dads-beast'
            pool.mkdir()
            bridge = home / 'mac-runtime/mc-agent-mcp-test.jar'
            bridge.parent.mkdir()
            bridge.write_bytes(b'bridge')
            gate = {'bridge_sha256': sha256(bridge)}
            slots = {'mac': 1}
            write_json(pool / 'pool-config.json', {'bench_slots': slots, 'mac_target_active': 1})
            state = {'at_utc': now(), 'bench_slots': slots, 'mac': {'active_count': 1}}
            write_json(pool / 'pool-state.json', state)
            stopping = []

            def drain(_seconds):
                self.assertTrue(waiting(pool, 'mac', 'release'))
                self.assertFalse(stopping)
                stopping.append(True)
                write_json(pool / 'pool-state.json', {**state, 'mac': {'active_count': 0}})

            with (patch('bet_selection.snapshot', return_value=(home / 'source.zip', 'digest')),
                  patch('bet_selection.launch_trial') as launch,
                  patch('worker.time.sleep', side_effect=drain),
                  patch('worker.make_room_for_mac_trial', return_value=True),
                  patch('worker.mac_trial_disk_has_room', return_value=True),
                  patch('worker.mac_available_memory_gib', return_value=(64, 0))):
                with self.assertRaises(CancelledError):
                    exact_java_canary(home, home / 'run', 'mac', 'candidate', gate, {},
                                      case=('public-start',), release_smoke=True, cancelled=lambda: bool(stopping))
                launch.assert_not_called()
                self.assertFalse(waiting(pool, 'mac', 'release'))
                self.assertFalse(waiting(pool, 'mac', 'exploration'))
                (_, lease), = admit_workers(pool, 1, 0, 'mac', defer_to_gate=True)
                lease.close()

    def test_delayed_bedrock_keeps_one_safe_exploration_opening_until_admission(self):
        with TemporaryDirectory() as folder:
            pool = Path(folder)
            config = {'bench_slots': {'linux': 11}, 'linux_benchmark': {'reserve_gib': 6.5, 'startup_gib': 2.5},
                      'bench_work_mix': {'dojo': 1, 'exam': 34, 'exploration': 65}}
            write_json(pool / 'pool-config.json', config)
            write_json(pool / 'pool-state.json', {'at_utc': now(), 'bench_slots': config['bench_slots']})
            sample = {'bench_active_count': 0, 'starting_count': 0, 'disk_admission': True,
                      'available_bytes': 10 * 1024**3}

            def seats(wanted=1, **options):
                slots = admit_workers(pool, wanted, 0, 'linux', defer_to_gate=True, **options)
                for _, handle in slots:
                    handle.close()
                return len(slots)

            with patch('worker.LinuxBenchmark') as worker:
                worker.return_value.worker.return_value = sample
                with request_work(pool, 'linux', 'exploration'), request_work(pool, 'linux', 'bedrock'):
                    with self.assertRaises(TimeoutError):
                        seats()
                    self.assertEqual(seats(bedrock_waiter=True), 1)
                    self.assertEqual(seats(work_type='exam', gate_priority=True), 1)
                    self.assertEqual(seats(release_smoke=True), 1)
                    with request_work(pool, 'linux', 'release'), self.assertRaisesRegex(TimeoutError, 'release smoke'):
                        seats(bedrock_waiter=True)
                    sample['starting_count'] = 1
                    with self.assertRaises(TimeoutError):
                        seats(bedrock_waiter=True)
                    sample.update(starting_count=0, disk_admission=False)
                    with self.assertRaises(TimeoutError):
                        seats(bedrock_waiter=True)
                    sample.update(available_bytes=15 * 1024**3, disk_admission=True)
                    self.assertEqual(seats(5), 2)
                    self.assertEqual(seats(), 1)
                self.assertEqual(seats(5), 3)

    def test_waiting_mac_release_gets_next_seat_ahead_of_background_trials(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            pool = home / 'dads-beast'
            pool.mkdir()
            bridge = home / 'mac-runtime/mc-agent-mcp-test.jar'
            bridge.parent.mkdir()
            bridge.write_bytes(b'bridge')
            gate = {'bridge_sha256': sha256(bridge)}
            write_json(pool / 'pool-config.json', {'bench_slots': {'mac': 8}, 'mac_target_active': 2,
                                                 'bench_work_mix': TRAINING_FIRST})
            write_json(pool / 'pool-state.json', {'at_utc': now(), 'bench_slots': {'mac': 8},
                                                 'mac': {'active_count': 1, 'bench_active_count': 1}})

            def admit_release(*args, **kwargs):
                with self.assertRaisesRegex(TimeoutError, 'Mac release smoke'):
                    (_, unexpected), = admit_workers(pool, 1, 0, 'mac', defer_to_gate=True)
                    unexpected.close()
                return admit_workers(*args, **kwargs)

            with patch('bet_selection.snapshot', return_value=(home / 'source.zip', 'digest')), \
                 patch('bet_selection.unpack'), \
                 patch('bet_selection.launch_trial', return_value={'outcome': 'pass', 'report': str(home / 'finished')}), \
                 patch('bet_selection.admit_workers', side_effect=admit_release), \
                 patch('worker.make_room_for_mac_trial', return_value=True), \
                 patch('worker.mac_trial_disk_has_room', return_value=True), \
                 patch('worker.mac_available_memory_gib', return_value=(64, 0)):
                self.assertEqual(exact_java_canary(home, home / 'run', 'mac', 'candidate', gate, {},
                                                   case=('public-start',), release_smoke=True), home / 'finished')
                (_, lease), = admit_workers(pool, 1, 0, 'mac', defer_to_gate=True)
                lease.close()

    def test_mac_release_restores_its_exact_archive_if_the_wait_outlasts_the_cache(self):
        with TemporaryDirectory() as folder:
            qa = Path(folder)
            (qa / 'dads-beast').mkdir()
            bridge = qa / 'mac-runtime/mc-agent-mcp-test.jar'
            bridge.parent.mkdir()
            bridge.write_bytes(b'bridge')
            revision = 'a' * 40
            rebuilt = qa / 'rebuilt.zip'
            with ZipFile(rebuilt, 'w') as archive:
                archive.writestr('gradlew', '')
                archive.writestr('scripts/run-mushroom-java-survival.sh', f"expedition_archive_revision='{revision}'")
            digest = sha256(rebuilt)
            original = qa / 'source.zip'
            original.write_bytes(rebuilt.read_bytes())

            def admit(*args, **kwargs):
                original.unlink()
                return [(0, (qa / 'seat').open('w'))]

            gate = {'bridge_sha256': sha256(bridge)}
            with patch('bet_selection.snapshot', return_value=(original, digest)), \
                 patch('worker.snapshot', return_value=(rebuilt, digest)) as restore, \
                 patch('bet_selection.admit_workers', side_effect=admit), \
                 patch('bet_selection.launch_trial', return_value={'outcome': 'pass', 'report': str(qa / 'passed')}):
                self.assertEqual(exact_java_canary(qa, qa / 'run', 'mac', revision, gate, {},
                                                   case=('public-start',), release_smoke=True), qa / 'passed')
            restore.assert_called_once_with(revision, original.parent)

    def test_release_smoke_keeps_its_seats_from_being_loaned_while_waiting(self):
        with TemporaryDirectory() as folder:
            qa = Path(folder)
            pool = qa / 'dads-beast'
            pool.mkdir()
            bridge = qa / 'mac-runtime/mc-agent-mcp-test.jar'
            bridge.parent.mkdir()
            bridge.write_bytes(b'bridge')
            gate = {'base': 'control', 'bridge_sha256': sha256(bridge)}
            seats = partition(11, TRAINING_FIRST)
            write_json(pool / 'pool-config.json', {'bench_slots': {'linux': 11}, 'linux_benchmark': {},
                                                 'bench_work_mix': TRAINING_FIRST})
            write_json(pool / 'pool-state.json', {'at_utc': now(), 'bench_slots': {'linux': 11}})

            def admit(*args, **kwargs):
                self.assertNotIn(9, seat_order(pool, 'linux', seats, 'exam'))
                self.assertNotIn(10, seat_order(pool, 'linux', seats, 'exam'))
                with self.assertRaisesRegex(TimeoutError, 'Linux release smoke'):
                    for _, lease in admit_workers(pool, 1, 0, 'linux', defer_to_gate=True):
                        lease.close()
                (_, release_lease), = admit_workers(*args, **kwargs)
                release_lease.close()
                raise TimeoutError('No release seat became available')

            with patch('bet_selection.snapshot', return_value=(qa / 'source.zip', 'digest')), \
                 patch('gate_runtime.prepare_linux_revisions'), \
                 patch('worker.LinuxBenchmark'), \
                 patch('worker.linux_gate_budget', return_value=1), \
                 patch('bet_selection.admit_workers', side_effect=admit), \
                 self.assertRaisesRegex(TimeoutError, 'No release seat'):
                exact_java_canary(qa, qa / 'run', 'linux', 'candidate', gate, {},
                                  case=('public-start',), release_smoke=True)

            self.assertIn(9, seat_order(pool, 'linux', seats, 'exam'))
            self.assertIn(10, seat_order(pool, 'linux', seats, 'exam'))
            self.assertFalse(waiting(pool, 'linux', 'release'))

    def test_targets_and_movement_curriculum_order(self):
        self.assertEqual(Counter(partition(8, TRAINING_FIRST)), {'dojo': 5, 'exam': 2, 'exploration': 1})
        self.assertEqual(Counter(partition(11, TRAINING_FIRST)), {'dojo': 6, 'exam': 3, 'exploration': 2})
        self.assertIsNone(mix({'bench_work_mix': TRAINING_FIRST}, 'windows'))
        first = wave(DRILLS, {}, ['eat'], 5, 12, 4, 0)
        self.assertEqual(tuple(name for name, _ in first[:3]), FOUNDATIONS)
        self.assertEqual(len(first), 9)
        known = {name: {'baseline_count': 12} for name in FOUNDATIONS}
        next_phase = wave(DRILLS, known, ['zombie'], 5, 12, 4, 0)
        self.assertEqual(tuple(name for name, _ in next_phase[:len(FIRST_DRILLS)]), FIRST_DRILLS)

    def test_annealing_workers_have_independent_seeds_and_adaptive_budgets(self):
        with TemporaryDirectory() as folder:
            qa = Path(folder)
            plan = {'lane': 'linux', 'revision': 'a' * 40, 'preview': True}
            profiles = profiles_for([('walk', 1), ('log', 1)], 20)
            first = portfolio_profiles(qa, plan, profiles)
            self.assertEqual(len(first), 6)
            self.assertEqual([row['drill'] for row in list(first.values())[:2]], ['walk', 'log'])
            self.assertEqual(len({row['seeds'][0] for row in first.values()}), 6)
            self.assertEqual({row['tries'] for row in first.values()}, {16})
            for index, name in enumerate(SCHEDULES):
                chain = {'name': name, 'pairs': 6, 'reward': index / 2}
                state = {'chains': [chain], 'round': 1, 'level': 1, 'best': {'score': 72 + index}}
                store_portfolio(qa, plan, 'walk', {name: state})
            next_wave = portfolio_profiles(qa, plan, profiles)
            self.assertEqual(next_wave['dojo-walk-L1-high-reheat']['tries'], 22)
            self.assertEqual(next_wave['dojo-walk-L1-fast-cool']['tries'], 12)
            self.assertEqual(next_wave['dojo-log-L1-fast-cool']['tries'], 16)

    def test_training_admits_own_seats_while_an_exam_waits(self):
        with TemporaryDirectory() as folder:
            pool = Path(folder)
            write_json(pool / 'pool-config.json', {'bench_slots': {'mac': 8}, 'bench_work_mix': TRAINING_FIRST})
            write_json(pool / 'pool-state.json', {'at_utc': now(), 'bench_slots': {'mac': 8},
                                                 'mac': {'active_count': 0, 'bench_active_count': 0}})
            with demand_path(pool, 'mac', 'exam').open('a') as gate:
                fcntl.flock(gate, fcntl.LOCK_EX)
                with request_work(pool, 'mac', 'exploration'):
                    with patch('worker.make_room_for_mac_trial', return_value=True), \
                         patch('worker.mac_trial_disk_has_room', return_value=True), \
                         patch('worker.mac_available_memory_gib', return_value=(64, 0)):
                        claims = admit_workers(pool, 8, 0, 'mac', defer_to_gate=True, work_type='dojo')
                        self.assertEqual([slot for slot, _ in claims], [2, 3, 4, 5, 6])
                        for _, handle in claims:
                            handle.close()
                    with patch('worker.make_room_for_mac_trial', return_value=True), \
                         patch('worker.mac_trial_disk_has_room', return_value=True), \
                         patch('worker.mac_available_memory_gib', return_value=(8.1, 0)):
                        claims = admit_workers(pool, 8, 0, 'mac', defer_to_gate=True, work_type='dojo')
                        self.assertEqual(len(claims), 1)
                        claims[0][1].close()
            with request_work(pool, 'mac', 'dojo'):
                with patch('worker.make_room_for_mac_trial', return_value=True), \
                     patch('worker.mac_trial_disk_has_room', return_value=True), \
                     patch('worker.mac_available_memory_gib', return_value=(64, 0)):
                    claims = admit_workers(pool, 8, 0, 'mac', defer_to_gate=True, work_type='exploration')
                    self.assertEqual([slot for slot, _ in claims], [7, 0, 1])
                    for _, handle in claims:
                        handle.close()
