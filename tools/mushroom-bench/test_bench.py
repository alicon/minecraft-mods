from argparse import Namespace
import base64
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import tarfile
import tempfile
from threading import Event
import unittest
from unittest.mock import Mock, patch
from uuid import UUID
import zipfile

from bench import import_trials, mac_reattach_requests, result_path, run as run_benchmark
from fixtures import freeze_segment, now, prepare_restore, read_json, set_qa_brightness, sha256, tar_digest, write_json
from heldout import HeldOut
from ladders import LadderRoster
from mac_retention import (discard_idle_source_archives, discard_mac_fixture_copy, mac_trial_disk_has_room,
                           make_room_for_mac_trial)
from results import classify, compare, fisher_exact, headline, native_scenario_score, record_native_proof, summarize, violation_counts, wilson95
from windows_worker import collect_windows_trial, fetch_report, pending_frame, publish_frame, read_native_receipt, remote
from worker import (OBSERVER_HANDOFF, admit_workers, close_trial, collect_mac_trial,
                    launch_trial, legacy_debug_view, snapshot, unpack, wall_timeout_seconds)
from pool_supervisor import mac_bench_client_active


PASS = {
    'status': 'finished',
    'native_markers': ['Native milestone'],
    'log_markers': ['Benchmark native | Native milestone'],
}


class SnapshotRecoveryTests(unittest.TestCase):
    def test_standing_unpack_repairs_a_bad_or_evicted_snapshot(self):
        revision = '1' * 40
        launcher = 'scripts/run-mushroom-java-survival.sh'

        def build(args, **kwargs):
            archive = Path(args[-1]) / 'worker.zip'
            with zipfile.ZipFile(archive, 'w') as bundle:
                bundle.writestr(zipfile.ZipInfo('gradlew'), '#!/bin/sh\n')
                bundle.writestr(zipfile.ZipInfo(launcher), f"expedition_archive_revision='{revision}'\n")
            return str(archive)

        with tempfile.TemporaryDirectory() as directory, patch('worker.subprocess.check_output', side_effect=build) as builder:
            root = Path(directory)
            archive, digest = snapshot(revision, root / 'snapshots')
            for problem in ('corrupt', 'evicted'):
                with self.subTest(problem=problem):
                    if problem == 'corrupt':
                        archive.write_bytes(b'bad bytes')
                    else:
                        archive.unlink()
                    source = root / problem
                    unpack(archive, digest, source, revision)
                    self.assertEqual(sha256(archive), digest)
                    self.assertIn(revision, (source / launcher).read_text())
            unexpected = root / 'unexpected'
            with self.assertRaisesRegex(ValueError, 'differs from the declared SHA-256'):
                unpack(archive, '0' * 64, unexpected, revision)
            self.assertFalse(unexpected.exists())
            self.assertEqual(builder.call_count, 4)


class BenchmarkCloseTests(unittest.TestCase):
    def test_damaged_player_receipts_count_native_damage_without_guessing_for_older_runs(self):
        with tempfile.TemporaryDirectory() as directory:
            report = Path(directory)
            self.assertEqual(native_scenario_score(report, 'explore'), {})
            ledger = report / 'combat-damage.jsonl'
            ledger.write_text('{"damage_dealt":0,"damage_taken_from_mobs":0}\n'
                              '{"damage_dealt":4.5,"damage_taken_from_mobs":0}\n'
                              '{"damage_dealt":0,"damage_taken_from_mobs":3.5}\n')
            self.assertEqual(native_scenario_score(report, 'explore'),
                             {'damage_dealt': 4.5, 'damage_taken_from_mobs': 3.5})
            ledger.write_text('{"damage_dealt":0,')
            self.assertEqual(native_scenario_score(report, 'explore'), {})

    def test_native_close_preserves_the_save_without_treating_it_as_a_pass(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            report = root / 'expedition-survival.fixture'
            report.mkdir()
            status = report / 'status'
            status.write_text('ready')

            def launcher_exit(*, timeout):
                self.assertEqual(status.read_text(), 'failed')
                world = report / 'saved-world'
                world.mkdir()
                (world / 'level.dat').write_bytes(b'closed world')
                return 1

            launcher = Mock()
            launcher.wait.side_effect = launcher_exit
            with patch('worker.stop_group') as force:
                result = close_trial(launcher, root, 'wall-clock-deadline')
                self.assertEqual(result, 1)
                force.assert_not_called()
            self.assertEqual(read_json(report / 'benchmark-stop.json'), {
                'reason': 'wall-clock-deadline', 'method': 'launcher-exit', 'saved_world': True,
            })
            self.assertEqual(classify(report, PASS, result, timed_out=True)[0], 'timeout')

    def test_terminal_status_is_unchanged_and_unresponsive_launcher_is_stopped(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            report = root / 'expedition-survival.fixture'
            report.mkdir()
            status = report / 'status'
            status.write_text('finished')
            launcher = Mock()
            launcher.wait.side_effect = subprocess.TimeoutExpired('gradle', 45)
            with patch('worker.stop_group') as force:
                self.assertIsNone(close_trial(launcher, root, 'stop-requested'))
                force.assert_called_once_with(launcher)
            self.assertEqual(status.read_text(), 'finished')
            self.assertEqual(read_json(report / 'benchmark-stop.json')['method'], 'forced')


class AdmissionTests(unittest.TestCase):
    def test_waiting_gate_gets_the_next_slot_and_standing_resumes_during_play(self):
        with tempfile.TemporaryDirectory() as directory:
            qa = Path(directory)
            pool = qa / 'dads-beast'
            runtime = qa / 'mac-runtime'
            runtime.mkdir()
            (runtime / 'mc-agent-mcp-test.jar').write_bytes(b'bridge')
            slots = {'mac': 1, 'windows': 2}
            write_json(pool / 'pool-config.json', {'bench_slots': slots})
            write_json(pool / 'pool-state.json', {'at_utc': now(), 'bench_slots': slots, 'mac': {},
                                                 'windows': {'available_gib': 13, 'commit_headroom_gib': 20}})
            revision = 'a' * 40
            args = Namespace(revision=revision, segments=None, k=1, tick_rate=20, baseline=False,
                             host='windows', slot_wait=1, resume=[], reattach=[], reattach_mac=[], gate_priority=True)
            definitions = {'S4': {'id': 'S4', 'stage': 'nether-supplies',
                                  'start': {'kind': 'staged', 'origin': 'assisted'}, 'max_ticks': 200}}

            def admit(*arguments, **options):
                self.assertFalse(options['defer_to_gate'])
                with self.assertRaisesRegex(TimeoutError, 'gate is first'):
                    admit_workers(pool, 1, 0, 'windows', defer_to_gate=True)
                mac_slot, mac_lease = admit_workers(pool, 1, 0, 'mac', defer_to_gate=True)[0]
                with mac_lease:
                    self.assertEqual(mac_slot, 0)
                return admit_workers(*arguments, **options)

            def launch(_archive, _digest, _jar, _bridge, _revision, root, _segment, case, gate_slot, _rate, _stop):
                self.assertEqual(_segment['environment']['MUSHROOM_EXPEDITION_WATCHER'], '0')
                standing_slot, standing_lease = admit_workers(pool, 1, 0, 'windows', defer_to_gate=True)[0]
                with standing_lease:
                    self.assertEqual((gate_slot, standing_slot), (0, 1))
                return {'fixture': case[0], 'outcome': 'pass', 'category': None, 'report': str(root)}

            with patch('bench.git', return_value=revision), \
                    patch('bench.snapshot', return_value=(qa / 'archive.zip', 'digest')), \
                    patch('bench.cases', return_value=[('seed-1', 1, None)]), \
                    patch('worker.mac_available_memory_gib', return_value=(12, 1)), \
                    patch('mac_retention.mac_disk_has_room', return_value=True), \
                    patch('bench.admit_workers', side_effect=admit), \
                    patch('bench.launch_windows_trial', side_effect=launch):
                result = run_benchmark(args, qa, definitions)
            self.assertEqual(result['segments']['S4']['pass'], 1)

    def setUp(self):
        probe = patch('worker.live_windows_bench_sample', return_value=None)
        self.probe = probe.start()
        self.addCleanup(probe.stop)

    def test_windows_refills_after_a_stale_fleet_sample(self):
        with tempfile.TemporaryDirectory() as directory:
            pool = Path(directory)
            write_json(pool / 'pool-config.json', {'bench_slots': {'windows': 4}})
            older = datetime.now(timezone.utc) - timedelta(seconds=110)
            write_json(pool / 'pool-state.json', {
                'at_utc': older.isoformat(), 'bench_slots': {'windows': 4},
                'windows': {'available_gib': 7, 'commit_headroom_gib': 20,
                            'bench_active_slots': [0, 1, 2], 'bench_starting_slots': []},
            })
            with self.assertRaises(TimeoutError):
                admit_workers(pool, 4, 0, 'windows')
            self.probe.return_value = {'available_gib': 11.4, 'commit_headroom_gib': 20,
                                       'bench_active_slots': [1], 'bench_starting_slots': [],
                                       'bench_listening_slots': [1]}
            claims = admit_workers(pool, 4, 0, 'windows')
            for _, handle in claims:
                self.addCleanup(handle.close)
            self.assertEqual([slot for slot, _ in claims], [0, 2])

    def test_nonpositive_worker_limit_stops_before_dispatch(self):
        for limit in (0, -1):
            with self.subTest(limit=limit), self.assertRaisesRegex(ValueError, '--max-workers'):
                run_benchmark(Namespace(slot_wait=1, max_workers=limit), None, {})

    def test_windows_cohort_checks_memory_again_before_replacing_a_trial(self):
        with tempfile.TemporaryDirectory() as directory:
            qa = Path(directory)
            pool = qa / 'dads-beast'
            runtime = qa / 'mac-runtime'
            runtime.mkdir()
            (runtime / 'mc-agent-mcp-test.jar').write_bytes(b'bridge')
            slots = {'windows': 2}
            write_json(pool / 'pool-config.json', {'bench_slots': slots})
            write_json(pool / 'pool-state.json', {'at_utc': now(), 'bench_slots': slots, 'windows': {}})
            sample = {'available_gib': 9, 'commit_headroom_gib': 20, 'bench_active_slots': [],
                      'bench_starting_slots': [], 'bench_listening_slots': []}
            self.probe.return_value = sample
            revision = 'a' * 40
            args = Namespace(revision=revision, segments=None, k=2, tick_rate=20, baseline=False,
                             host='windows', max_workers=1, slot_wait=10, resume=[], reattach=[], reattach_mac=[])
            definitions = {'S0': {'id': 'S0', 'stage': 'adoption',
                                  'start': {'kind': 'fresh', 'origin': 'natural'}, 'max_ticks': 200}}
            roster = [('seed-1', 1, None), ('seed-2', 2, None)]
            events = []

            def admit(*arguments, **options):
                self.assertTrue(options['defer_to_gate'])
                self.assertEqual(arguments[1], 1, 'keep the second seat free across both starts')
                if sample['available_gib'] == 7:
                    with self.assertRaises(TimeoutError):
                        admit_workers(*arguments)
                    events.append('launch deferred for memory')
                    sample['available_gib'] = 9
                    raise TimeoutError('Waiting for sufficient Windows memory')
                return admit_workers(*arguments)

            def launch(_archive, _digest, _jar, _bridge, _revision, root, _segment, case, _slot, _rate, _stop):
                events.append(case[0])
                if case[0] == 'seed-1':
                    sample['available_gib'] = 7
                return {'fixture': case[0], 'outcome': 'pass', 'category': None, 'report': str(root)}

            with patch('bench.git', return_value=revision), \
                    patch('bench.snapshot', return_value=(qa / 'archive.zip', 'digest')), \
                    patch('bench.cases', return_value=roster), \
                    patch('bench.admit_workers', side_effect=admit), \
                    patch('bench.launch_windows_trial', side_effect=launch):
                result = run_benchmark(args, qa, definitions)
            self.assertEqual(events, ['seed-1', 'launch deferred for memory', 'seed-2'])
            self.assertEqual(result['segments']['S0']['pass'], 2)
            self.assertTrue((qa / 'bench' / 'results' / revision / f'{result["run_id"]}.json').is_file())
            self.assertFalse((qa / 'bench' / 'results' / f'{revision}.json').exists(), 'HUD-off evidence is attempt-only')

    def test_windows_blocks_live_ports_and_holds_budget_for_an_unseen_startup(self):
        with tempfile.TemporaryDirectory() as directory:
            pool = Path(directory)
            write_json(pool / 'pool-config.json', {'bench_slots': {'windows': 4}})
            write_json(pool / 'pool-state.json', {'at_utc': now(), 'bench_slots': {'windows': 4},
                                                 'windows': {}})
            self.probe.return_value = {'available_gib': 11.4, 'commit_headroom_gib': 20,
                                       'bench_active_slots': [1], 'bench_starting_slots': [2],
                                       'bench_listening_slots': [0, 1]}
            claims = admit_workers(pool, 4, 0, 'windows')
            for _, handle in claims:
                self.addCleanup(handle.close)
            self.assertEqual([slot for slot, _ in claims], [3])

    def test_windows_uses_available_memory_without_bypassing_commit_reserve(self):
        with tempfile.TemporaryDirectory() as directory:
            pool = Path(directory)
            write_json(pool / 'pool-config.json', {'bench_slots': {'windows': 4}})
            sample = {'free_gib': 7, 'available_gib': 11.5, 'commit_headroom_gib': 20}

            def claim_count():
                write_json(pool / 'pool-state.json', {'at_utc': now(), 'bench_slots': {'windows': 4},
                                                     'windows': sample})
                claims = admit_workers(pool, 4, 0, 'windows')
                for _, handle in claims:
                    handle.close()
                return len(claims)

            self.assertEqual(claim_count(), 2)
            sample['commit_headroom_gib'] = 4
            with self.assertRaises(TimeoutError):
                claim_count()
            sample['commit_headroom_gib'] = 20
            sample.pop('available_gib')
            with self.assertRaises(TimeoutError):
                claim_count()

    def test_windows_reserves_remote_tasks_even_without_local_leases(self):
        with tempfile.TemporaryDirectory() as directory:
            pool = Path(directory)
            write_json(pool / 'pool-config.json', {'bench_slots': {'windows': 4}})
            sample = {'available_gib': 11.5, 'commit_headroom_gib': 20,
                      'bench_active_count': 2, 'bench_active_slots': [0, 2],
                      'bench_starting_count': 1, 'bench_starting_slots': [1]}
            write_json(pool / 'pool-state.json', {'at_utc': now(), 'bench_slots': {'windows': 4},
                                                 'windows': sample})
            claims = admit_workers(pool, 4, 0, 'windows')
            self.addCleanup(claims[0][1].close)
            self.assertEqual([slot for slot, _ in claims], [3])

    def test_windows_accounts_for_work_between_polls_and_remote_startup(self):
        with tempfile.TemporaryDirectory() as directory:
            pool = Path(directory)
            write_json(pool / 'pool-config.json', {'bench_slots': {'windows': 4}})
            sample = {'available_gib': 11.5, 'commit_headroom_gib': 20,
                      'bench_active_count': 1, 'bench_active_slots': [0],
                      'bench_starting_count': 0, 'bench_starting_slots': []}
            state = {'at_utc': now(), 'bench_slots': {'windows': 4}, 'windows': sample}
            write_json(pool / 'pool-state.json', state)
            claims = admit_workers(pool, 1, 0, 'windows')
            self.addCleanup(claims[0][1].close)
            self.assertEqual(claims[0][0], 1)
            sample['bench_starting_count'] = 1
            sample['bench_starting_slots'] = [2]
            write_json(pool / 'pool-state.json', state)
            with self.assertRaises(TimeoutError):
                admit_workers(pool, 1, 0, 'windows')


class ClassifierTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.report = Path(self.temp.name)

    def write(self, **files):
        for name, data in files.items():
            (self.report / name.replace('_', '.')).write_text(data, encoding='utf-8')

    def test_pass_keeps_pass_and_counts_passive_violations(self):
        event_path = self.report / 'mushroom-violations.jsonl'
        event_path.write_text('{"id":"M3-follow","detail":"Observed at 43 blocks"}\n', encoding='utf-8')
        self.write(status='finished', playtest_log='Benchmark native | Native milestone\n')
        self.assertEqual(classify(self.report, PASS, 0), ('pass', None))
        self.assertEqual(classify(self.report, PASS, 1), ('fail-mushroom', 'M3-follow: Observed at N blocks'))
        run = {'outcome': 'pass', 'category': None, 'mushroom_violations': violation_counts(self.report)}
        self.assertEqual(summarize([run])['mushroom_violations'], 1)
        self.assertEqual(summarize([run])['mushroom_violations_by_id'], {'M3-follow': 1})

    def test_success_requires_native_proof_and_clean_exit(self):
        self.write(status='finished', playtest_log='[time] Verification | The native game test passed.\n')
        self.assertEqual(classify(self.report, PASS, 0)[0], 'fail-harness')
        self.write(game_log='[stdout]: Native milestone dog=abc\n')
        record_native_proof(self.report, PASS, 0)
        record_native_proof(self.report, PASS, 0)
        self.assertEqual(classify(self.report, PASS, 0), ('pass', None))
        self.assertEqual((self.report / 'playtest.log').read_text().count('Benchmark native'), 1)
        self.assertEqual(classify(self.report, PASS, 1)[0], 'fail-harness')

    def test_missing_audio_does_not_override_verified_native_completion(self):
        audio = ('[time] [Render thread/ERROR] (Minecraft) Error starting SoundSystem. Turning off sounds & music\n'
                 'java.lang.IllegalStateException: Failed to open OpenAL device\n')
        self.write(status='finished', game_log=audio + '[stdout]: Native milestone dog=abc\n')
        record_native_proof(self.report, PASS, 0)
        self.assertEqual(classify(self.report, PASS, 0)[0], 'fail-harness')
        self.write(playtest_log='[time] Verification | The native game test passed.\n')
        self.assertEqual(classify(self.report, PASS, 0)[0], 'fail-harness')
        record_native_proof(self.report, PASS, 0)
        self.assertEqual(classify(self.report, PASS, 0), ('pass', None))

    def test_native_failure_still_fails_after_audio_startup_error(self):
        failure = 'java.lang.AssertionError: The owner did not reach the far bank'
        self.write(status='finished', playtest_log='[time] Verification | The native game test exited with code 1.\n',
                   game_log='java.lang.IllegalStateException: Failed to open OpenAL device\n'
                            f'[stdout]: Native milestone dog=abc\n{failure}\n')
        record_native_proof(self.report, PASS, 1)
        self.assertEqual(classify(self.report, PASS, 1), ('fail-bot', failure))
        self.assertEqual(classify(self.report, PASS, None, timed_out=True)[0], 'timeout')

    def test_player_alert_keeps_the_terminal_bot_classification_and_own_counter(self):
        event = {'id': 'P4-advice-dropped', 'subject': 'player', 'detail': 'No action started'}
        self.write(status='failed', controller_log='Error: Scout failed\n')
        (self.report / 'mushroom-violations.jsonl').write_text(json.dumps(event), encoding='utf-8')
        self.assertEqual(classify(self.report, PASS, 1), ('fail-bot', 'Error: Scout failed'))
        self.assertEqual(violation_counts(self.report), {})
        player = violation_counts(self.report, subject='player')
        self.assertEqual(player, {'P4-advice-dropped': 1})
        flags = summarize([{'outcome': 'fail-bot', 'category': 'Scout failed', 'player_violations': player}])
        self.assertEqual(flags['player_violations_by_id'], player)
        self.assertEqual(flags['mushroom_violations'], 0)

    def test_bot_error_category_uses_last_error_without_dynamics(self):
        self.write(status='failed', controller_log='Error: test 4\nAssertionError [ERR_ASSERTION]: Block  at -42,\t64, 193\n    at bot.js:10\n')
        self.assertEqual(classify(self.report, PASS, 1), ('fail-bot', 'AssertionError [ERR_ASSERTION]: Block at -N, N, N'))

    def test_transport_error_even_after_native_ready(self):
        self.write(status='failed', controller_log='Error: socket hang up, port 28500\n')
        self.assertEqual(classify(self.report, PASS, 1), ('fail-harness', 'Error: socket hang up, port N'))

    def test_controller_turned_away_after_a_bridge_port_collision_is_a_harness_failure(self):
        self.write(status='failed', game_log='java.net.BindException: Address already in use\n',
                   controller_log='AssertionError [ERR_ASSERTION]: Local controller returned HTTP 401\n')
        self.assertEqual(classify(self.report, PASS, 1)[0], 'fail-harness')

    def test_baritone_port_configuration_failure_is_not_gameplay(self):
        message = 'AssertionError [ERR_ASSERTION]: Set MUSHROOM_EXPEDITION_BARITONE_PORT to the path bridge port'
        (self.report / 'status').write_text('failed')
        (self.report / 'controller.log').write_text(message + '\n')
        self.assertEqual(classify(self.report, PASS, 1), ('fail-harness', message))
        (self.report / 'actions.jsonl').write_text('{"action":"observe"}\n')
        self.assertEqual(classify(self.report, PASS, 1), ('fail-bot', message))

    def test_ready_fixture_outside_the_controller_start_dimension_is_invalid_setup(self):
        message = 'AssertionError [ERR_ASSERTION]: The controller was not in its expected starting dimension'
        self.write(status='failed', controller_log=message + '\n')
        self.assertEqual(classify(self.report, PASS, 1), ('fail-harness', message))

    def test_native_player_death_takes_precedence_over_bridge_shutdown(self):
        self.write(status='failed',
                   playtest_log='[time] Result | Run stopped. fetch failed\n',
                   controller_log='[cause]: Error: connect ECONNREFUSED 127.0.0.1:60752\n',
                   game_log='Caused by: java.lang.AssertionError: The Survival player is dead\n')
        self.assertEqual(classify(self.report, PASS, 1),
                         ('fail-bot', 'ExpeditionOwnerDeath [Error]: The Survival player died and needs to recover before continuing'))

    def test_native_companion_death_takes_precedence_over_bridge_shutdown(self):
        failure = 'Caused by: java.lang.AssertionError: Expedition lost the original companion: Mushroom was slain by Zombie'
        self.write(status='failed', playtest_log='[time] Result | Run stopped. fetch failed\n',
                   controller_log='[cause]: Error: connect ECONNREFUSED 127.0.0.1:63755\n',
                   game_log=f'{failure}\n')
        self.assertEqual(classify(self.report, PASS, 1), ('fail-mushroom', failure))

    def test_native_stage_deadline_takes_precedence_over_bridge_shutdown(self):
        for reason, suffix in (
                ('The Survival controller did not finish the selected stage within its window', ''),
                ('The prepared rung exceeded its native tick budget', ': reach-portal-room')):
            with self.subTest(reason=reason):
                self.write(status='failed',
                           playtest_log='[time] Result | Run stopped. fetch failed\n',
                           controller_log='TypeError: fetch failed\n  [cause]: Error: read ECONNRESET\n',
                           game_log=f'[time] [Server thread/INFO] Stopping server\n'
                                    f'Caused by: java.lang.AssertionError: {reason}{suffix}\n')
                self.assertEqual(classify(self.report, PASS, 1), ('timeout', reason))

    def test_closed_bridge_world_does_not_hide_a_native_deadline(self):
        reason = 'The Survival controller did not finish the selected stage within its window'
        error = 'Error: Native bridge world unavailable: not in a world'
        self.write(status='failed', controller_log=error + '\n')
        self.assertEqual(classify(self.report, PASS, 1), ('fail-harness', error))
        self.write(status='failed', controller_log=error + '\n',
                   game_log=f'Caused by: java.lang.AssertionError: {reason}\n')
        self.assertEqual(classify(self.report, PASS, 1), ('timeout', reason))

    def test_native_stage_deadline_takes_precedence_over_a_closed_world_observation(self):
        reason = 'The Survival controller did not finish the selected stage within its window'
        for message in ('The world closed during the wool search', 'The world closed while waiting in the dugout',
                        'The world closed while waiting beside the bed'):
            with self.subTest(message=message):
                self.write(status='failed', playtest_log=f'[time] Result | Run stopped. {message}\n',
                           controller_log=f'Error: {message}\n',
                           game_log=f'Caused by: java.lang.AssertionError: {reason}\n')
                self.assertEqual(classify(self.report, PASS, 1), ('timeout', reason))

    def test_unsafe_shelter_is_still_a_player_failure_at_the_deadline(self):
        reason = 'The Survival controller did not finish the selected stage within its window'
        for message in ('The dugout did not keep the player safe', 'Lost a safe position beside the bed'):
            with self.subTest(message=message):
                self.write(status='failed', controller_log=f'AssertionError [ERR_ASSERTION]: {message}\n',
                           game_log=f'Caused by: java.lang.AssertionError: {reason}\n')
                self.assertEqual(classify(self.report, PASS, 1)[0], 'fail-bot')

    def test_pre_ready_assertion_is_infrastructure(self):
        self.write(game_log='java.lang.AssertionError: Expected the campaign phase\n')
        self.assertEqual(classify(self.report, PASS, 1)[0], 'fail-harness')

    def test_companion_identity_disagreement_is_mushroom_failure(self):
        self.write(status='finished',
                   game_log='java.lang.AssertionError: Expected the original living dog after reopening\n')
        self.assertEqual(classify(self.report, PASS, 1)[0], 'fail-mushroom')

    def test_native_and_wall_clock_deadlines(self):
        self.write(status='ready', game_log='The Survival controller did not finish the selected stage within its window')
        self.assertEqual(classify(self.report, PASS, 1)[0], 'timeout')
        self.assertEqual(classify(self.report, PASS, None, timed_out=True)[0], 'timeout')
        self.write(game_log='java.lang.AssertionError: The controller did not clear the generated End crystals')
        self.assertEqual(classify(self.report, PASS, 1)[0], 'timeout')
        self.write(status='failed', controller_log='Error: Unsafe while clearing crystals')
        self.assertEqual(classify(self.report, PASS, 1), ('fail-bot', 'Error: Unsafe while clearing crystals'))


class StatisticsTests(unittest.TestCase):
    def test_linux_report_selectors_keep_platform_in_result_path(self):
        revision = '0123456789abcdef0123456789abcdef01234567'
        results = Path('/bench/results')
        with patch('bench.git', return_value=revision) as resolve:
            for prefix in ('', 'baseline-', 'linux-', 'baseline-linux-'):
                with self.subTest(prefix=prefix):
                    self.assertEqual(result_path(results, prefix + revision[:8]),
                                     results / f'{prefix}{revision}.json')
            resolve.assert_called_with('rev-parse', '--verify', revision[:8] + '^{commit}')

    def test_known_wilson_and_fisher_values(self):
        low, high = wilson95(3, 9)
        self.assertAlmostEqual(low, 0.1205838183869109)
        self.assertAlmostEqual(high, 0.6457978644196039)
        self.assertEqual(wilson95(0, 10)[0], 0)
        self.assertEqual(wilson95(10, 10)[1], 1)
        self.assertIsNone(wilson95(0, 0))
        self.assertAlmostEqual(fisher_exact(1, 9, 8, 2), 0.005477494641581329)
        self.assertEqual(fisher_exact(0, 10, 0, 10), 1)
        self.assertIsNone(fisher_exact(0, 0, 0, 10))

    def test_harness_excluded_from_rate_but_can_invalidate(self):
        runs = ([{'outcome': 'pass', 'category': None}]
                + [{'outcome': 'timeout', 'category': 'deadline'}] * 3
                + [{'outcome': 'fail-harness', 'category': 'transport'}])
        summary = summarize(runs)
        self.assertEqual(summary['pass_rate'], 0.25)
        self.assertFalse(summary['invalid'])
        self.assertEqual(summary['failure_categories'], {'deadline': 3, 'transport': 1})
        self.assertEqual(headline([summary]), 0.25)
        invalid = summarize(runs + runs[-1:])
        self.assertTrue(invalid['invalid'])
        self.assertIsNone(headline([invalid]))

    def test_comparison_reports_invalid_and_unavailable(self):
        a = {'segments': {'S0': summarize([], 'No start')}, 'headline': {'product_of_pass_rates': None}}
        b = {'segments': {'S0': summarize([{'outcome': 'fail-harness', 'category': 'error'}])},
             'headline': {'product_of_pass_rates': None}}
        self.assertIn('| S0 | — | invalid | — | — |', compare(a, b))


class FixtureTests(unittest.TestCase):
    def test_both_pinned_arms_get_bright_without_losing_other_options(self):
        with tempfile.TemporaryDirectory() as temp:
            base, candidate = Path(temp) / 'base', Path(temp) / 'candidate'
            base.mkdir()
            base_options = base / 'options.txt'
            base_options.write_text('renderDistance:5\ngamma:0.5\n')
            set_qa_brightness(base)
            set_qa_brightness(candidate)
            self.assertEqual(base_options.read_text(), 'renderDistance:5\ngamma:1.0\n')
            self.assertEqual((candidate / 'options.txt').read_text(), 'gamma:1.0\n')

    def test_assisted_freeze_requires_a_matching_native_reopen(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            source = base / 'source' / 'restore.json'
            world = source.parent / 'world'
            (world / 'region').mkdir(parents=True)
            (world / 'region' / 'r.0.0.mca').write_bytes(b'closed region')
            (world / 'level.dat').write_bytes(b'closed world')
            campaign = {'phase': 'nether', 'stage': 'nether-powder', 'dog': 'seeded companion'}
            write_json(source, {'seed': 1, 'origin': 'assisted', 'benchmark_start': 'nether-entry',
                                'campaign': campaign, 'inventory': {'slots': []}})
            segment = {'id': 'S4-blaze', 'stage': 'nether-powder', 'start': {'kind': 'archive', 'origin': 'assisted'}}
            reopen = source.with_name('restored-checkpoint.json')
            write_json(reopen, {'campaign': {**campaign, 'dog': 'different companion'}})
            with self.assertRaisesRegex(ValueError, 'matching native reopen evidence'):
                freeze_segment(base / 'fixtures', segment, [source], cohort_size=1)
            write_json(reopen, {'campaign': campaign})
            frozen = freeze_segment(base / 'fixtures', segment, [source], cohort_size=1)
            self.assertEqual(read_json(frozen / 'fixtures.json'), ['seed-1'])
            self.assertEqual(read_json(frozen / 'seed-1' / 'fixture.json')['origin'], 'assisted')

    def test_scratch_copy_checked_without_modifying_frozen_fixture(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            fixture = base / 'fixture'
            world = fixture / 'world'
            (world / 'region').mkdir(parents=True)
            (world / 'region' / 'r.0.0.mca').write_bytes(b'region')
            (world / 'level.dat').write_bytes(b'level')
            restore = fixture / 'restore.json'
            write_json(restore, {'source': 'world'})
            write_json(fixture / 'fixture.json', {'sha256_of_tar': tar_digest(world),
                                                  'restore_sha256': sha256(restore)})
            report = base / 'run'
            report.mkdir()
            self.assertEqual(read_json(prepare_restore(fixture, report))['source'],
                             str((report / 'fixture-world').resolve()))
            self.assertEqual(read_json(restore)['source'], 'world')
            (world / 'level.dat').write_bytes(b'edited')
            with self.assertRaisesRegex(ValueError, 'digest'):
                prepare_restore(fixture, report)

class MacWorkerTests(unittest.TestCase):
    def test_mac_launcher_starts_observer_only_after_native_inboxes_are_ready(self):
        revision = 'a' * 40
        owner = '01a23e7c-70c8-79e0-bb49-9ffc8f88685e'
        with tempfile.TemporaryDirectory() as temp:
            qa = Path(temp)
            source, root = qa / 'source', qa / 'trial'
            controller = source / OBSERVER_HANDOFF
            controller.parent.mkdir(parents=True)
            controller.touch()
            game, observer = Mock(pid=1001), Mock(pid=1002)
            report = root / 'expedition-survival.test'

            def launch(command, **options):
                if command[0] != '/bin/sh':
                    self.assertEqual(command[command.index('--launcher-pid') + 1], '1001')
                    self.assertTrue((report / 'observer-stop-enabled').is_file())
                    self.assertNotIn('pass_fds', options)
                    return observer
                self.assertIn('-Dfabric.loom.ci=true', options['env']['GRADLE_OPTS'].split())
                self.assertEqual(options['env']['MUSHROOM_EXPEDITION_OBSERVER_HANDOFF'], '1')
                self.assertTrue(mac_bench_client_active(source))
                self.assertEqual(len(options['pass_fds']), 2)
                return game

            def wait(timeout):
                if not report.exists():
                    report.mkdir()
                    for name in ('live-view-enabled', 'observer-stop-enabled', 'actions.jsonl'):
                        (report / name).touch()
                    (report / 'status').write_text('ready')
                    raise subprocess.TimeoutExpired('native', timeout)
                return 0

            game.wait.side_effect = wait
            segment = {'stage': 'iron', 'max_ticks': 20, 'pass': PASS, 'start': {'origin': 'natural'}}
            with patch('worker.subprocess.Popen', side_effect=launch), patch('worker.legacy_debug_view'):
                result = launch_trial(qa / 'mac-runtime', qa / 'bridge.jar', revision, source, root, segment,
                                      ('seed-1', 1, None), 0, Mock(), 20, Event(), observer_thread=owner)
            self.assertEqual(result['returncode'], 0)
            self.assertEqual(read_json(root / 'observer-launch.json')['pid'], 1002)
            self.assertTrue(read_json(root / 'launch.json')['observer_handoff'])
            self.assertTrue(result['observer_handoff'])
            self.assertFalse(mac_bench_client_active(source))

    def test_visible_public_prepared_run_forwards_observer_to_native_launcher(self):
        owner = UUID('01a23e7c-70c8-79e0-bb49-9ffc8f88685e')
        name = 'reach-portal-room'
        with tempfile.TemporaryDirectory() as temp, redirect_stdout(io.StringIO()):
            qa = Path(temp)
            roster = qa / 'bench/ladders/mac/v3'
            write_json(roster / 'roster.json', {'fixture': 'seed-1'})
            bridge = qa / 'mac-runtime/mc-agent-mcp-test.jar'
            bridge.parent.mkdir()
            bridge.write_bytes(b'bridge')
            args = Namespace(revision='a' * 40, segments=[name], k=1, tick_rate=20, baseline=False,
                             host='mac', slot_wait=10, resume=[], reattach=[], reattach_mac=[],
                             hud_debug=True, watch=True, observer_thread=owner)
            definitions = {name: {'id': name, 'stage': 'prepared-stronghold', 'native_marker': 'Native witness',
                                  'start': {'kind': 'prepared', 'origin': 'assisted'},
                                  'max_ticks': 20, 'pass': PASS}}
            starts = {name: [('seed-1', 1, roster / 'fixture.tar.gz')]}
            ladder = LadderRoster(roster, 'mac', 3, sha256(roster / 'roster.json'), 'b' * 64, 'c' * 64,
                                  definitions, starts)

            def play(_runtime, _jar, _revision, _source, root, definition, case, *_, observer_thread):
                self.assertEqual(observer_thread, owner)
                self.assertNotEqual(definition['environment'].get('MUSHROOM_EXPEDITION_LIVE_VIEW'), '0')
                root.mkdir(parents=True)
                (root / 'game.log').write_text('Expedition debug HUD setting: on\n')
                return {'host': 'mac', 'fixture': case[0], 'seed': case[1], 'outcome': 'fail-bot',
                        'category': 'wtf:looping', 'report': str(root), 'observer_handoff': True}

            with patch('bench.git', return_value=args.revision), patch('bench.display_runtime', return_value=args.revision), \
                    patch('bench.hud_supported', return_value=True), \
                    patch('bench.snapshot', return_value=(qa / 'archive.zip', 'digest')), \
                    patch('bench.unpack'), patch('bench.mac_trial_disk_has_room', return_value=True), \
                    patch('bench.admit_workers', return_value=[(0, Mock())]), \
                    patch('bench.launch_trial', side_effect=play) as launch, patch('bench.discard_mac_fixture_copy'):
                result = run_benchmark(args, qa, definitions, ladder=ladder)
                with self.assertRaisesRegex(ValueError, 'visible disposable trial'):
                    run_benchmark(Namespace(**(vars(args) | {'watch': False})), qa, definitions, ladder=ladder)
                with self.assertRaisesRegex(ValueError, 'outside the promotion gate'):
                    run_benchmark(Namespace(**(vars(args) | {'gate_priority': True})), qa, definitions, ladder=ladder)
                held_out = HeldOut(qa / 'held-out/prepared-v3', 3, 'd' * 64, starts)
                with self.assertRaisesRegex(ValueError, 'public Mac or Linux practice trial'):
                    run_benchmark(args, qa, definitions, ladder=ladder, held_out=held_out)
                self.assertEqual(launch.call_count, 1)
            self.assertTrue(result['observer_handoff'])
            self.assertTrue(result['segments'][name]['runs'][0]['observer_handoff'])

    def test_private_mode_does_not_project_live_debug_for_legacy_launchers(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            with patch('worker.subprocess.Popen') as launch:
                with legacy_debug_view(root, root / 'old-source', root, 20, {}, enabled=False):
                    launch.assert_not_called()
                self.assertFalse((root / 'debug-view-launcher.log').exists())
                with legacy_debug_view(root, root / 'old-source', root, 20, {}, enabled=True):
                    launch.assert_called_once()
                self.assertTrue((root / 'debug-view-launcher.log').is_file())

    def test_held_out_native_runner_keeps_fixture_ids_in_the_private_attempt(self):
        name = 'S0-adopt'
        revision = 'a' * 40
        identity = 'seed-90210'
        with tempfile.TemporaryDirectory() as temp, redirect_stdout(io.StringIO()) as rendered:
            qa = Path(temp)
            private = qa / 'bench/held-out/mac'
            private.mkdir(parents=True, mode=0o700)
            runtime = qa / 'mac-runtime'
            runtime.mkdir()
            (runtime / 'mc-agent-mcp-test.jar').write_bytes(b'bridge')
            options = Namespace(slot_wait=10, segments=[name], baseline=False, host='mac',
                                tick_rate=20, revision=revision, k=1, resume=[], reattach=[], reattach_mac=[])
            definitions = {name: {'stage': 'adoption', 'start': {'kind': 'fresh', 'origin': 'natural'},
                                  'max_ticks': 1, 'pass': PASS}}
            held_out = HeldOut(private, 1, 'f' * 64, {name: [(identity, 90210, None)]})

            def launch(_runtime, _jar, _revision, _source, root, definition, case, *_):
                self.assertTrue(root.is_relative_to(private))
                self.assertEqual(case, (identity, 90210, None))
                self.assertEqual(definition['environment']['MUSHROOM_EXPEDITION_LIVE_VIEW'], '0')
                self.assertEqual(definition['environment']['MUSHROOM_EXPEDITION_WATCHER'], '0')
                return {'host': 'mac', 'fixture': identity, 'seed': 90210, 'outcome': 'pass', 'category': None,
                        'report': str(root), 'returncode': 0}

            with patch('bench.git', return_value=revision), \
                    patch('bench.snapshot', return_value=(qa / 'archive', 'b' * 64)), \
                    patch('bench.unpack'), patch('bench.mac_trial_disk_has_room', return_value=True), \
                    patch('bench.admit_workers', return_value=[(0, Mock())]), \
                    patch('bench.launch_trial', side_effect=launch):
                result = run_benchmark(options, qa, definitions, held_out=held_out)

            wanted = private / 'v1/results' / revision / f'{result["run_id"]}.json'
            self.assertEqual(read_json(wanted)['segments'][name]['runs'][0]['fixture'], identity)
            self.assertFalse(result['live_view'])
            self.assertNotIn(identity, rendered.getvalue())
            self.assertFalse((qa / 'bench/results').exists())

    def test_mac_disk_ceiling_blocks_admission_at_eighty_five_percent(self):
        below = Namespace(f_blocks=100, f_bfree=16, f_bavail=16)
        at_limit = Namespace(f_blocks=100, f_bfree=15, f_bavail=15)
        with tempfile.TemporaryDirectory() as temp:
            pool = Path(temp)
            with patch('mac_retention.os.statvfs', return_value=below):
                self.assertTrue(mac_trial_disk_has_room(pool))
            with patch('mac_retention.os.statvfs', return_value=at_limit):
                with self.assertRaisesRegex(TimeoutError, '85% disk usage'):
                    admit_workers(pool, 1, 0)
            self.assertFalse((pool / 'bench-mac-0.lock').exists())

    def test_scored_mac_trial_removes_only_its_closed_fixture_copy(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / 'trial'
            copy = root / 'fixture-world'
            failure = root / 'expedition-survival.test' / 'saved-world'
            frozen = Path(temp) / 'frozen-fixture' / 'world'
            for world in (copy, failure, frozen):
                world.mkdir(parents=True)
                (world / 'level.dat').write_text('world')
            (copy / 'region').mkdir()
            (copy / 'region' / 'r.0.0.mca').write_text('region')
            (copy / 'region').chmod(0o555)
            copy.chmod(0o555)
            frozen.chmod(0o555)
            write_json(root / 'restore.json', {'source': str(copy.resolve())})
            write_json(root / 'launch.json', {'pid': 42})
            result = {'host': 'mac', 'returncode': 1, 'fixture_sha256': 'a' * 64}
            log = Path(temp) / 'retention.jsonl'
            with patch('mac_retention.mac_launcher_alive', return_value=True):
                discard_mac_fixture_copy(root, result, log)
            self.assertTrue(copy.is_dir())
            with patch('mac_retention.mac_launcher_alive', return_value=False):
                discard_mac_fixture_copy(root, result, log)
                discard_mac_fixture_copy(root, result, log)
            self.assertFalse(copy.exists())
            self.assertTrue((failure / 'level.dat').is_file())
            self.assertTrue((frozen / 'level.dat').is_file())
            self.assertTrue((root / 'restore.json').is_file())
            copy.symlink_to(frozen, target_is_directory=True)
            with patch('mac_retention.mac_launcher_alive', return_value=False):
                discard_mac_fixture_copy(root, result, log)
            self.assertTrue(copy.is_symlink())
            self.assertTrue((frozen / 'level.dat').is_file())
            self.assertEqual(frozen.stat().st_mode & 0o777, 0o555)
            self.assertEqual(len(log.read_text().splitlines()), 1)

    def test_mac_disk_pressure_prunes_oldest_scored_copy_and_preserves_failure_saves(self):
        with tempfile.TemporaryDirectory() as temp:
            qa = Path(temp).resolve()
            revision = 'a' * 40
            fixtures = []
            for name, launched, scored in (('new', 200, True), ('old', 100, True), ('active', 90, False)):
                trial = qa / 'bench' / 'runs' / revision / 'S4' / 'seed-1' / name
                copy = trial / 'fixture-world'
                copy.mkdir(parents=True)
                (copy / 'level.dat').write_bytes(b'x' * 3)
                report = trial / 'expedition-survival.test'
                failure = report / 'saved-world'
                failure.mkdir(parents=True)
                (failure / 'level.dat').write_text('retained world')
                write_json(trial / 'launch.json', {'pid': 42})
                os.utime(trial / 'launch.json', (launched, launched))
                write_json(trial / 'restore.json', {'source': str(copy)})
                if scored:
                    row = {'host': 'mac', 'returncode': 1, 'report': str(report), 'fixture_sha256': 'a' * 64}
                    write_json(qa / 'bench' / 'results' / revision / f'{name}.json',
                               {'segments': {'S4': {'runs': [row]}}})
                fixtures.append((copy, failure))

            def simulated_volume(_path):
                used = 78 + sum(3 for copy, _ in fixtures if copy.is_dir())
                return Namespace(f_blocks=100, f_bfree=100 - used, f_bavail=100 - used)

            with patch('mac_retention.os.statvfs', side_effect=simulated_volume), \
                    patch('mac_retention.mac_launcher_alive', return_value=False):
                self.assertFalse(mac_trial_disk_has_room(qa))
                self.assertTrue(make_room_for_mac_trial(qa))
                self.assertEqual(100 - simulated_volume(qa).f_bavail, 84)
            self.assertEqual([copy.exists() for copy, _ in fixtures], [True, False, True])
            for _, failure in fixtures:
                self.assertEqual((failure / 'level.dat').read_text(), 'retained world')
            log = (qa / 'bench' / 'retention.jsonl').read_text().splitlines()
            self.assertEqual([json.loads(line)['removed'] for line in log], [str(fixtures[1][0])])

    def test_mac_source_cache_reclaims_only_cold_verified_git_archives(self):
        with tempfile.TemporaryDirectory() as temp:
            qa = Path(temp)
            cache = qa / 'bench' / 'snapshots'
            cache.mkdir(parents=True)

            def create(revision, embedded_revision, age):
                draft = cache / 'draft.zip'
                with zipfile.ZipFile(draft, 'w') as archive:
                    archive.writestr('gradlew', b'fixture')
                    archive.comment = embedded_revision.encode()
                archive = draft.rename(cache / f'{revision}-{sha256(draft)}.zip')
                os.utime(archive, (age, age))
                return archive

            cold = create('a' * 40, 'a' * 40, 100_000 - 2 * 3600)
            recent = create('b' * 40, 'b' * 40, 100_000 - 30 * 60)
            just_used = create('f' * 40, 'f' * 40, 100_000 - 4 * 60)
            mislabeled = create('c' * 40, 'd' * 40, 1)
            corrupt = create('e' * 40, 'e' * 40, 1)
            with corrupt.open('ab') as output:
                output.write(b'different payload')
            with patch('mac_retention.time.time', return_value=100_000), \
                    patch('mac_retention.subprocess.run', return_value=Namespace(returncode=0)):
                with patch('mac_retention.volume_has_room', side_effect=lambda _, limit: not cold.exists() and limit == 85):
                    discard_idle_source_archives(qa)
                self.assertFalse(cold.exists())
                self.assertTrue(recent.is_file())
                with patch('mac_retention.volume_has_room', side_effect=lambda *_: not recent.exists()):
                    discard_idle_source_archives(qa)
                self.assertFalse(recent.exists())
            self.assertTrue(all(path.is_file() for path in (just_used, mislabeled, corrupt)))
            rows = (cache / 'retention.jsonl').read_text().splitlines()
            self.assertEqual([json.loads(row)['revision'] for row in rows], ['a' * 40, 'b' * 40])

    def test_wall_backstop_does_not_assume_request_equals_achieved_cadence(self):
        for startup_seconds in (600, 720):
            vanilla = wall_timeout_seconds(96_000, 20, startup_seconds)
            self.assertEqual(vanilla, startup_seconds + 9600)
            self.assertEqual(wall_timeout_seconds(96_000, 40, startup_seconds), vanilla)
            self.assertEqual(wall_timeout_seconds(96_000, 60, startup_seconds), vanilla)
            self.assertGreater(wall_timeout_seconds(96_000, 10, startup_seconds), vanilla)

    def test_mac_reattach_accepts_only_a_matching_resumed_fixture(self):
        with tempfile.TemporaryDirectory() as temp:
            bench = Path(temp)
            revision = 'a' * 40
            receipt = bench / 'runs' / revision / 'S0' / 'seed-1' / 'prev-mac-recovery' / 'launch.json'
            request = {'pid': 42, 'revision': revision, 'seed': 1, 'stage': 'adoption'}
            write_json(receipt, request)
            output = {'revision': revision, 'tick_rate': 20}
            case = ('seed-1', 1, None)
            prior = [bench / 'results' / revision / 'prev.json']
            definitions = {'S0': {'stage': 'adoption'}}
            roster = {'S0': [case]}
            self.assertEqual(mac_reattach_requests([receipt], bench, output, roster, definitions, {}, prior),
                             {('S0', 'seed-1'): (receipt.parent.resolve(), request, case)})
            with self.assertRaisesRegex(ValueError, 'must belong to a resumed attempt'):
                mac_reattach_requests([receipt], bench, output, roster, definitions, {}, [])

    def test_mac_reattach_scores_original_game_after_the_launcher_finishes(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            report = root / 'expedition-survival.test'
            report.mkdir()
            revision = 'a' * 40
            request = {'pid': 42, 'wall_timeout_seconds': 600, 'revision': revision, 'seed': 1, 'stage': 'adoption'}
            write_json(root / 'launch.json', request)
            segment = {'pass': PASS, 'start': {'origin': 'natural'}}
            build = f'Revision {revision}\nBaritone 1.17.0 SHA-256 {"b" * 64}\n'
            (report / 'source-build.txt').write_text(build)
            (report / 'campaign-launch').write_text('mode=fresh\nstage=adoption\n')
            (report / 'status').write_text('finished')
            (report / 'game.log').write_text('Expedition Survival ready: seed=1 world=Survival\nNative milestone\n')
            (report / 'playtest.log').write_text('Awaiting final launcher verification\n')
            with patch('worker.mac_launcher_alive', return_value=False):
                self.assertIsNone(collect_mac_trial(root, request, segment, ('seed-1', 1, None), Event()))
            (report / 'playtest.log').write_text('[date] Verification | The native game test passed.\n')
            stop = Mock()
            stop.is_set.return_value = False
            with patch('worker.mac_launcher_alive', side_effect=[True, False]):
                row = collect_mac_trial(root, request, segment, ('seed-1', 1, None), stop)
            stop.wait.assert_called_once_with(2)
            self.assertEqual((row['outcome'], row['returncode'], row['report']), ('pass', 0, str(report)))
            with patch('worker.mac_launcher_alive', return_value=False):
                for wrong_build in (f'Revision {"c" * 40}\n', build + f'Revision {"c" * 40}\n'):
                    (report / 'source-build.txt').write_text(wrong_build)
                    with self.assertRaisesRegex(ValueError, 'did not confirm the requested start'):
                        collect_mac_trial(root, request, segment, ('seed-1', 1, None), Event())


    def test_an_occupied_previous_bridge_port_does_not_block_the_next_trial(self):
        with tempfile.TemporaryDirectory() as temp, socket.socket() as previous_bridge:
            previous_bridge.bind(('127.0.0.1', 0))
            previous_bridge.listen()
            previous_port = previous_bridge.getsockname()[1]
            # Before the fix, this synthetic slot would select the occupied port.
            slot = previous_port - 28500
            root = Path(temp)
            segment = {'pass': PASS, 'stage': 'adoption', 'max_ticks': 10, 'start': {'origin': 'natural'}}
            # Keep the mocked Popen scoped to the two launches instead of probing Git for a synthetic SHA.
            segment['environment'] = {'MUSHROOM_EXPEDITION_HUD_DEBUG': '1'}
            with (root / 'lease').open('a') as lease, patch('worker.subprocess.Popen') as spawn:
                spawn.return_value.pid = 1234
                spawn.return_value.wait.return_value = 0
                launch_trial(root, root / 'bridge.jar', 'a' * 40, root, root / 'trial', segment,
                             ('seed-1', 1, None), slot, lease, 20, Event())
            viewer, native = spawn.call_args_list
            self.assertIn('--benchmark-root', viewer.args[0])
            self.assertNotIn('pass_fds', viewer.kwargs)
            port = int(native.kwargs['env']['MUSHROOM_EXPEDITION_BRIDGE_PORT'])
            self.assertGreater(port, 1023)
            self.assertNotEqual(port, previous_port)
            self.assertEqual(read_json(root / 'trial' / 'launch.json')['port'], port)


class WindowsTransportTests(unittest.TestCase):
    def test_retries_a_reset_during_key_exchange(self):
        reset = subprocess.CompletedProcess([], 255, b'', b'kex_exchange_identification: read: Connection reset by peer')
        success = subprocess.CompletedProcess([], 0, b'receipt\n', b'')
        with patch('windows_worker.subprocess.run', side_effect=[reset, success]) as run, \
                patch('windows_worker.time.sleep') as sleep:
            self.assertEqual(remote('echo receipt'), 'receipt')
        self.assertEqual(run.call_count, 2)
        self.assertEqual(run.call_args_list[0].kwargs['input'], run.call_args_list[1].kwargs['input'])
        sleep.assert_called_once_with(1)

    def test_stops_after_two_handshake_retries(self):
        reset = subprocess.CompletedProcess([], 255, b'', b'kex_exchange_identification: Connection closed by peer')
        with patch('windows_worker.subprocess.run', return_value=reset) as run, \
                patch('windows_worker.time.sleep') as sleep:
            with self.assertRaisesRegex(OSError, 'Connection closed by peer'):
                remote('echo receipt')
        self.assertEqual(run.call_count, 3)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [1, 2])

    def test_does_not_repeat_a_command_after_an_ambiguous_disconnect(self):
        disconnect = subprocess.CompletedProcess([], 255, b'', b'Connection reset by peer')
        with patch('windows_worker.subprocess.run', return_value=disconnect) as run:
            with self.assertRaisesRegex(OSError, 'Connection reset by peer'):
                remote('Start-ScheduledTask -TaskName trial')
        run.assert_called_once()

    def test_retries_when_the_loader_reports_an_incomplete_payload(self):
        failures = ((124, b'MushroomQA SSH stdin timed out.\r\n'),
                    (65, b'MushroomQA SSH stdin ended before the full payload.\r\n'))
        for code, error in failures:
            with self.subTest(code=code):
                incomplete = subprocess.CompletedProcess([], code, b'', error)
                success = subprocess.CompletedProcess([], 0, b'receipt\n', b'')
                with patch('windows_worker.subprocess.run', side_effect=[incomplete, success]) as run, \
                        patch('windows_worker.time.sleep') as sleep:
                    self.assertEqual(remote('Start-ScheduledTask -TaskName trial'), 'receipt')
                self.assertEqual(run.call_count, 2)
                self.assertEqual(run.call_args_list[0].kwargs['input'], run.call_args_list[1].kwargs['input'])
                sleep.assert_called_once_with(1)

    def test_does_not_retry_a_script_that_exits_with_the_loaders_status(self):
        command_timeout = subprocess.CompletedProcess([], 124, b'', b'Client command timed out')
        with patch('windows_worker.subprocess.run', return_value=command_timeout) as run:
            with self.assertRaisesRegex(OSError, 'Client command timed out'):
                remote('Start-ScheduledTask -TaskName trial')
        run.assert_called_once()

    def test_retries_a_disconnected_terminal_report_with_a_fresh_payload(self):
        status = b'finished\n'
        received = []

        def transfer(script, timeout, stdout):
            received.append(script)
            self.assertEqual(stdout.tell(), 0)
            if len(received) == 1:
                stdout.write(b'partial archive')
                raise OSError('Connection reset by peer')
            with tarfile.open(fileobj=stdout, mode='w') as archive:
                member = tarfile.TarInfo('status')
                member.size = len(status)
                archive.addfile(member, io.BytesIO(status))

        with tempfile.TemporaryDirectory() as temp, patch('windows_worker.remote', side_effect=transfer):
            root = Path(temp)
            fetch_report('a' * 24, root)
            self.assertEqual((root / 'status').read_bytes(), status)
        self.assertEqual(len(received), 2)
        self.assertEqual(received[0], received[1])


class AttemptImportTests(unittest.TestCase):
    def test_linux_baseline_reuses_only_native_scores_with_the_matching_fixture_runtime(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            production, adapted = 'a' * 40, 'b' * 40
            settings = {'display': 'nvidia', 'fps_cap': 60, 'heap_mib': 1792}
            identity = {'revision': production, 'tick_rate': 20, 'bridge_sha256': 'jar',
                        'snapshot_sha256': 'archive', 'suite_sha256': 'suite', 'chat_debug': True}
            runs, cases = [], []
            changes = ({}, {'revision': production}, {'display': 'xvfb'}, {'outcome': 'fail-harness'})
            for seed, change in enumerate(changes, start=1):
                case = f'seed-{seed}'
                report = root / case
                report.mkdir()
                (report / 'status').write_text('failed', encoding='utf-8')
                (report / 'controller.log').write_text('AssertionError [ERR_ASSERTION]: stuck\n', encoding='utf-8')
                row = {'revision': adapted, 'host': 'linux', 'fixture': case, 'seed': seed,
                       'fixture_sha256': None, 'returncode': 1, 'outcome': 'fail-bot', 'report': str(report),
                       **settings, **change}
                (report / 'source-build.txt').write_text(f"Revision {row['revision']}", encoding='utf-8')
                runs.append(row)
                cases.append((case, seed, None))
            name = 'S4-blaze'
            attempt = root / 'prior.json'
            write_json(attempt, {**identity, 'segments': {name: {'runs': runs}}})
            expected = {**identity, 'fixture_adapter': {
                'segments': [name], 'runtime_revisions': {'base': adapted},
            }}
            resumed = import_trials([attempt], expected, {name: cases}, {name: {'pass': PASS}},
                                    linux_settings=settings)
            self.assertEqual([row['revision'] for row in resumed.values()], [adapted])
            self.assertEqual(list(resumed), [(name, 'seed-1')])

    def test_reclassifies_terminal_results_and_drops_cancelled_or_unready_trials(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            report = root / 'report'
            report.mkdir()
            (report / 'status').write_text('failed', encoding='utf-8')
            (report / 'controller.log').write_text('AssertionError [ERR_ASSERTION]: stuck at 123\n',
                                                    encoding='utf-8')
            identity = {'revision': 'a' * 40, 'tick_rate': 20, 'bridge_sha256': 'jar',
                        'snapshot_sha256': 'archive', 'suite_sha256': 'suite'}
            runs = [
                {'fixture': 'seed-1', 'seed': 1, 'outcome': 'fail-harness', 'returncode': 1,
                 'category': 'old', 'fixture_sha256': None, 'report': str(report)},
                {'fixture': 'seed-2', 'seed': 2, 'outcome': 'fail-harness', 'returncode': None},
                {'fixture': 'seed-3', 'seed': 3, 'outcome': 'fail-harness', 'returncode': 1, 'host': 'windows'},
            ]
            input_path = root / 'prior.json'
            write_json(input_path, {**identity, 'segments': {'S0': {'runs': runs}}})
            roster = {'S0': [(f'seed-{seed}', seed, None) for seed in range(1, 4)]}
            results = import_trials([input_path], identity, roster, {'S0': {'pass': PASS}})
            self.assertEqual(list(results), [('S0', 'seed-1')])
            self.assertEqual(results['S0', 'seed-1']['outcome'], 'fail-bot')
            self.assertEqual(results['S0', 'seed-1']['category'], 'AssertionError [ERR_ASSERTION]: stuck at N')
            self.assertTrue(results['S0', 'seed-1']['reclassified'])

    def test_resume_preserves_wall_deadlines_separately_from_native_stage_deadlines(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            revision = 'a' * 40
            identity = {'revision': revision, 'tick_rate': 20, 'bridge_sha256': 'jar',
                        'snapshot_sha256': 'archive', 'suite_sha256': 'suite'}
            definitions = {'S0': {'stage': 'adoption', 'pass': PASS}}
            wall = 'Benchmark exceeded its wall-clock deadline'
            native = 'The Survival controller did not finish the selected stage within its window'
            prior_results = [
                {'outcome': 'timeout', 'category': wall},
                {'outcome': 'timeout', 'category': wall, 'timed_out': True},
                {'outcome': 'timeout', 'category': native},
            ]
            runs = []
            roster = {'S0': []}
            for seed, prior in enumerate(prior_results, 1):
                fixture = f'seed-{seed}'
                report = root / fixture
                report.mkdir()
                (report / 'status').write_text('ready')
                if prior['category'] == native:
                    (report / 'game.log').write_text(native)
                receipt = root / f'{fixture}-ready.json'
                write_json(receipt, {'status': 'ready', 'revision': revision, 'seed': str(seed),
                                     'fixture': fixture, 'stage': 'adoption', 'fixture_sha256': None})
                runs.append({**prior, 'fixture': fixture, 'seed': seed, 'host': 'windows',
                             'fixture_sha256': None, 'returncode': 1, 'report': str(report),
                             'ready_receipt': str(receipt)})
                roster['S0'].append((fixture, seed, None))
            attempt = root / 'prior.json'
            write_json(attempt, {**identity, 'segments': {'S0': {'runs': runs}}})
            recovered = list(import_trials([attempt], identity, roster, definitions).values())
            self.assertEqual([(row['outcome'], row['category']) for row in recovered],
                             [('timeout', wall), ('timeout', wall), ('timeout', native)])
            self.assertEqual([row['timed_out'] for row in recovered], [True, True, False])

    def test_windows_attempt_requires_the_expected_native_readiness_receipt(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            receipt_path = root / 'ready.json'
            attempt = root / 'prior.json'
            revision = 'a' * 40
            identity = {'revision': revision, 'tick_rate': 20, 'bridge_sha256': 'jar',
                        'snapshot_sha256': 'archive', 'suite_sha256': 'suite'}
            receipt = {'status': 'ready', 'revision': revision, 'seed': '2',
                       'fixture': 'seed-1', 'stage': 'adoption', 'fixture_sha256': None}
            write_json(receipt_path, receipt)
            write_json(attempt, {**identity, 'segments': {'S0': {'runs': [{
                'host': 'windows', 'fixture': 'seed-1', 'seed': 1, 'outcome': 'fail-bot',
                'returncode': 1, 'fixture_sha256': None, 'report': str(root),
                'ready_receipt': str(receipt_path),
            }]}}})
            roster = {'S0': [('seed-1', 1, None)]}
            definitions = {'S0': {'stage': 'adoption', 'pass': PASS}}
            with self.assertRaisesRegex(ValueError, 'Invalid Windows readiness receipt'):
                import_trials([attempt], identity, roster, definitions)
            write_json(receipt_path, {**receipt, 'seed': '1'})
            results = import_trials([attempt], identity, roster, definitions)
            self.assertEqual(results['S0', 'seed-1']['host'], 'windows')

    def test_windows_completion_waits_for_receipt_after_task_goes_inactive(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            request = {'windows_job': 'b' * 24, 'slot': 0, 'wall_timeout_seconds': 240,
                       'revision': 'a' * 40, 'seed': '1', 'fixture': 'seed-1', 'stage': 'adoption',
                       'dog': None, 'fixture_sha256': None}
            ready = json.dumps({**request, 'status': 'ready'})
            exit_receipt = json.dumps({'returncode': 1, 'timed_out': False, 'ready': True})
            segment = {'id': 'S0', 'start': {'origin': 'natural'}, 'pass': PASS}
            stop = Mock()
            stop.is_set.return_value = False

            def fetch_report(job_id, path):
                report = path / 'reports' / 'expedition-survival.local'
                report.mkdir(parents=True)
                (report / 'status').write_text('failed')
                (report / 'controller.log').write_text('Error: Could not complete adoption\n')

            with patch('windows_worker.inspect', side_effect=[
                    {'ready': ready, 'result': None, 'task': 'Ready'},
                    {'ready': ready, 'result': exit_receipt, 'task': 'Ready'},
                ]) as inspect, patch('windows_worker.time.monotonic', side_effect=[0, 0, 60, 60, 64]), \
                    patch('windows_worker.fetch_report', side_effect=fetch_report):
                result = collect_windows_trial(root, segment, ('seed-1', 1, None), request, stop)
            self.assertEqual(inspect.call_count, 2)
            self.assertEqual(result['outcome'], 'fail-bot')
            self.assertEqual(result['category'], 'Error: Could not complete adoption')

    def test_receipt_transport_accepts_raw_json_and_rejects_serialization_metadata(self):
        self.assertEqual(read_native_receipt('{"status":"ready"}'), {'status': 'ready'})
        with self.assertRaisesRegex(ValueError, 'invalid receipt'):
            read_native_receipt({'value': '{"status":"ready"}', 'PSPath': 'unexpected'})

    def test_windows_live_frame_requires_a_current_request_and_complete_png(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            request = root / 'windows-live-view-request'
            label = '99-live-multiverse-' + 'a' * 16
            request.write_text(label)
            self.assertEqual(pending_frame(root, None), label)
            self.assertIsNone(pending_frame(root, label))
            self.assertFalse(publish_frame(root, 'invalid base64'))
            self.assertFalse(publish_frame(root, base64.b64encode(b'\x89PNG\r\n\x1a\n').decode()))
            frame = base64.b64decode(
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAowAAAAASUVORK5CYII=')
            self.assertTrue(publish_frame(root, base64.b64encode(frame).decode()))
            self.assertEqual((root / 'windows-live-frame.png').read_bytes(), frame)


class DirectionalGateAdmissionTests(unittest.TestCase):
    def test_paused_standing_dispatch_keeps_a_bounded_gate_only_allowance(self):
        from worker import linux_gate_budget

        sample = {'disk_admission': True, 'available_bytes': 20 * 1024**3,
                  'bench_active_count': 4, 'starting_count': 0}
        paused = {'reserve_gib': 1024, 'startup_gib': 2.5,
                  'gate_admission_when_paused': {'reserve_gib': 6.5, 'active_limit': 6}}
        self.assertEqual(linux_gate_budget(sample, 11, 4, paused, True), 2)
        self.assertEqual(linux_gate_budget(sample, 11, 4, paused, False), 0)
        self.assertEqual(linux_gate_budget({**sample, 'disk_admission': False}, 11, 4, paused, True), 0)
        self.assertEqual(linux_gate_budget({**sample, 'bench_active_count': 6}, 11, 6, paused, True), 0)
