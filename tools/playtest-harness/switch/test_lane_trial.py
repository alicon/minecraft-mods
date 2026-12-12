from copy import deepcopy
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import lane_trial as trial
from lane_companion import escort_across_ice
from lane_supervisor import tick as supervisor_tick
from realm_smoke import Blocked


class SwitchComparisonTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        self.runtime = self.home / 'switch-supervisor'
        self.source = self.runtime / 'source'
        self.source.mkdir(parents=True)
        (self.source / 'lane_lan.py').write_text('# fixed native assertion\n')
        ocr = self.runtime / 'read-screen'
        ocr.touch()
        baseline = {'id': 'causeway', 'kind': 'causeway',
                    'world': 'Mushroom Switch Expedition QA (companion)',
                    'route': 'disposable Bedrock Dedicated Server over LAN',
                    'lan': {'addon_sha256': 'a' * 64, 'server_version': '1.26.66.1'}}
        candidate = deepcopy(baseline)
        candidate.update(id='causeway-candidate')
        candidate['lan']['addon_sha256'] = 'b' * 64
        self.config = {'scenarios': [baseline, candidate], 'ocr': str(ocr), 'client_version': '26.62',
                       'evidence': str(self.home / 'evidence')}
        self.plan = self.runtime / 'native-comparisons/trial-178/comparison.json'
        trial.write(self.plan, {'id': 'trial-178', 'recipe': trial.RECIPE, 'state': 'queued',
                                'pin': trial.pin(self.config, self.source)})

    def native(self, request, *, start='west'):
        baseline = request['stage'] == 'baseline'
        return {'run': request['run'], 'platform': 'Nintendo Switch', 'disposable': True,
                'status': 'failed' if baseline else 'passed', 'starting_bank': start,
                'observed_client_version': '26.62', 'addon_sha256': ('a' if baseline else 'b') * 64,
                'save_and_quit_verified': True, 'server_stop_verified': True, 'original_dog': 'dog',
                'reason': 'Original dog did not reach the dry west bank in 20 seconds' if baseline else 'Passed',
                'direction_outcomes': [{'side': side, 'health': 20, 'original_dog': 'dog'}
                                       for side in (['east'] if baseline else ['east', 'west'])]}

    def test_app_queues_matched_native_runs_and_reconnects_to_the_same_result(self):
        for stage in trial.STAGES:
            trial.tick(self.home)
            directory, request = trial.pending(self.runtime)
            self.assertEqual(request['stage'], stage)
            trial.tick(self.home)
            self.assertEqual(trial.pending(self.runtime), (directory, request))
            runner = Mock(return_value=self.native(request))
            trial.execute(self.config, self.runtime, self.source, directory, request, runner)
            self.assertEqual(runner.call_args.args[1]['id'], trial.SCENARIOS[stage])
            self.assertIsNone(trial.pending(self.runtime))
        trial.tick(self.home)
        report = trial.read(self.plan)
        self.assertEqual(report['state'], 'verified')
        self.assertEqual([report['trials'][stage]['verdict'] for stage in trial.STAGES],
                         ['reproduced', 'passed', 'passed'])

    def test_different_starting_bank_cannot_qualify_and_pause_survives_another_tick(self):
        marker = self.home / 'meta-supervisor/application-paused'
        marker.parent.mkdir()
        marker.touch()
        trial.tick(self.home)
        self.assertIsNone(trial.pending(self.runtime))
        marker.unlink()
        trial.tick(self.home)
        directory, request = trial.pending(self.runtime)
        trial.execute(self.config, self.runtime, self.source, directory, request,
                      Mock(return_value=self.native(request, start='east')))
        trial.tick(self.home)
        self.assertEqual(trial.read(self.plan)['state'], 'withheld')
        self.assertIsNone(trial.pending(self.runtime))

    def test_changed_verifier_withholds_before_using_controller(self):
        trial.tick(self.home)
        directory, request = trial.pending(self.runtime)
        (self.source / 'lane_lan.py').write_text('# changed assertion\n')
        runner = Mock()
        result = trial.execute(self.config, self.runtime, self.source, directory, request, runner)
        self.assertEqual(result['status'], 'blocked')
        runner.assert_not_called()

    def test_round_trip_flags_an_observed_failure_in_either_leg(self):
        trial.tick(self.home)
        _, request = trial.pending(self.runtime)
        result = {**self.native(request), 'direction_outcomes': [],
                  'reason': 'Original dog did not reach the dry east bank in 20 seconds'}
        self.assertEqual(trial.classify('baseline', request, result), 'reproduced')
        self.assertEqual(trial.classify('baseline', {**request, 'recipe': trial.WESTBOUND_RECIPE}, result),
                         'native-failure')
        result['server_stop_verified'] = False
        self.assertEqual(trial.classify('baseline', request, result), 'unverified')

    def test_rejects_different_test_configuration(self):
        self.config['scenarios'][1]['timeout_seconds'] = 60
        with self.assertRaisesRegex(ValueError, 'same native test configuration'):
            trial.pin(self.config, self.source)

    def rescue_result(self, request, *, passed):
        position = {'x': 8.5, 'y': 105, 'z': 268.5}
        before = {'dog': 'original', 'owner': 'player', 'food': 2, 'dogHealth': 6, 'sitting': False}
        after = {**before, 'food': 1, 'dogHealth': 10, 'tick': 50, 'dogPosition': position}
        return {'run': request['run'], 'disposable': True, 'platform': 'Nintendo Switch',
                'companion_case': 'rescue', 'addon_sha256': request['pin']['addon_sha256'],
                'fixture_probe_sha256': 'f' * 64,
                'observed_client_version': '26.62', 'save_and_quit_verified': True, 'server_stop_verified': True,
                'original_dog': 'original', 'variation_seed': request['seed'], 'before': before, 'after': after,
                'rescue_settle_ticks': 0 if request.get('stage') == 'baseline' else trial.SETTLE_TICKS,
                'status': 'passed' if passed else 'blocked', 'reason': 'Rescued' if passed else trial.RESCUE_TIMEOUT,
                'arrival': {**after, 'position': position, 'supplies': True} if passed else {}}

    def test_realistic_late_pickup_enters_comparison_and_only_two_native_passes_select_the_policy(self):
        self.plan.unlink()
        case = {**self.config['scenarios'][0], 'id': 'companion-rescue', 'kind': 'companion',
                'companion_case': 'rescue'}
        self.config['scenarios'].append(case)
        trial.write(self.runtime / 'config.json', self.config)
        pin = trial.pin(self.config, self.source, trial.RESCUE_RECIPE)
        original = 'supervised-companion-rescue-20261202T104748708011Z-s82509'
        evidence = Path(self.config['evidence']) / original
        source_result = self.rescue_result({'run': original, 'seed': 82509, 'stage': 'baseline', 'pin': pin}, passed=False)
        trial.write(evidence / 'lane-result.json', source_result)
        (evidence / 'bds.log').write_text('MUSHROOM_SWITCH_COMPANION_STATE '
                                        '{"scenario":"rescue","seed":82509,"dog":"original","owner":"player",'
                                        '"supplies":true,"tick":85}\n')
        for stage, seed in zip(trial.STAGES, (82509, 82509, 82510)):
            trial.tick(self.home)
            directory, request = trial.pending(self.runtime)
            self.assertEqual((request['stage'], request['seed']), (stage, seed))
            self.assertEqual(trial.select_rescue_policy(self.config, case, self.runtime, self.source), case)
            runner = Mock(return_value=self.rescue_result(request, passed=stage != 'baseline'))
            trial.execute(self.config, self.runtime, self.source, directory, request, runner)
            self.assertEqual(runner.call_args.args[1]['rescue_settle_ticks'], 0 if stage == 'baseline' else 30)
        trial.tick(self.home)
        release = trial.read(trial.release_path(self.runtime))
        self.assertEqual(release['state'], 'promoted')
        self.assertEqual(release['source_run'], original)
        selection = trial.select_rescue_policy(self.config, case, self.runtime, self.source)
        self.assertEqual(selection['rescue_settle_ticks'], 30)
        self.assertEqual(selection['rescue_probe_sha256'], source_result['fixture_probe_sha256'])
        for seconds, seed in ((1, 82511), (2, 82512)):
            run = f'supervised-companion-rescue-20261202T11000{seconds}000000Z-s{seed}'
            result = self.rescue_result({'run': run, 'seed': seed, 'pin': pin}, passed=False)
            trial.write(Path(self.config['evidence']) / run / 'lane-result.json',
                        {**result, 'rescue_release': release['comparison']})
            trial.tick(self.home)
            self.assertEqual(trial.read(trial.release_path(self.runtime))['state'],
                             'promoted' if seconds == 1 else 'rolled_back')

    def test_changed_guest_fixture_cannot_vote_for_a_rescue_release(self):
        self.config['scenarios'].append({
            **self.config['scenarios'][0], 'id': 'companion-rescue', 'kind': 'companion', 'companion_case': 'rescue',
        })
        trial.write(self.runtime / 'config.json', self.config)
        pin = trial.pin(self.config, self.source, trial.RESCUE_RECIPE)
        trial.write(self.plan, {'id': 'trial-178', 'recipe': trial.RESCUE_RECIPE, 'state': 'running',
                                'seed': 82509, 'pin': pin, 'fixture_probe_sha256': 'f' * 64,
                                'source_run': 'archived-rescue'})
        for stage in trial.STAGES:
            trial.tick(self.home)
            directory, request = trial.pending(self.runtime)
            self.assertEqual(request['stage'], stage)
            result = self.rescue_result(request, passed=stage != 'baseline')
            if stage == 'guard':
                result['fixture_probe_sha256'] = 'e' * 64
            trial.write(directory / 'result.json', {'request': request, 'native': result})
        trial.tick(self.home)
        plan = trial.read(self.plan)
        self.assertEqual(plan['state'], 'withheld')
        self.assertEqual(plan['trials']['guard']['verdict'], 'fixture-changed')
        self.assertFalse(trial.release_path(self.runtime).exists())

    def test_early_lan_failure_keeps_the_original_reason_when_fixture_is_unobserved(self):
        self.config['scenarios'].append({
            **self.config['scenarios'][0], 'id': 'companion-rescue', 'kind': 'companion', 'companion_case': 'rescue',
        })
        trial.write(self.runtime / 'config.json', self.config)
        pin = trial.pin(self.config, self.source, trial.RESCUE_RECIPE)
        trial.write(self.plan, {'id': 'trial-178', 'recipe': trial.RESCUE_RECIPE, 'state': 'running',
                                'seed': 82509, 'pin': pin, 'fixture_probe_sha256': 'f' * 64,
                                'source_run': 'archived-rescue'})
        trial.tick(self.home)
        directory, request = trial.pending(self.runtime)
        reason = 'The client disconnected before gameplay on both verified disposable LAN joins.'
        trial.write(directory / 'result.json', {'request': request, 'native': {
            'run': request['run'], 'status': 'blocked', 'reason': reason,
        }})
        trial.tick(self.home)
        comparison = trial.read(self.plan)
        self.assertEqual(comparison['state'], 'withheld')
        self.assertEqual(comparison['trials']['baseline']['reason'], reason)
        self.assertEqual(comparison['trials']['baseline']['verdict'], 'unverified')

    def test_settling_observes_late_pickup_without_issuing_another_input(self):
        for ticks in (0, 30):
            start = {'tick': 0, 'position': {'x': 15.5, 'y': 105, 'z': 268.5}, 'rotation': {'y': -90},
                     'supplies': False, 'dogHealth': 10, 'dogPosition': {'x': 8.5, 'y': 105, 'z': 268.5}}

            def sample(after):
                return {**start, 'tick': after + 5, 'supplies': after >= 90,
                        'position': {**start['position'], 'x': 15.5 - (after + 5) * .08}}

            runner = Mock(args=SimpleNamespace(rescue_settle_ticks=ticks), report={})
            with patch('lane_companion.gameplay_receipt'):
                if ticks:
                    escort_across_ice(runner, start, sample, Mock())
                    self.assertTrue(runner.report['arrival']['supplies'])
                else:
                    with self.assertRaisesRegex(Blocked, 'lost supplies'):
                        escort_across_ice(runner, start, sample, Mock())
            self.assertEqual(runner.control.press.call_count, 18)

    def test_rescue_turns_back_to_the_ledge_after_feeding_behind_the_player(self):
        start = {'tick': 9151, 'position': {'x': 15.5, 'y': 105, 'z': 268.5}, 'rotation': {'y': 94.8},
                 'supplies': False, 'dogHealth': 10, 'dogPosition': {'x': 8.5, 'y': 105, 'z': 268.5}}
        for rate, stride in ((175, .85), (100, .50)):
            with self.subTest(rate=rate, stride=stride):
                x, yaw = start['position']['x'], start['rotation']['y']
                runner = Mock(args=SimpleNamespace(rescue_settle_ticks=0), report={})

                def press(action, *, duration):
                    nonlocal x, yaw
                    if action in ('look-right', 'look-left'):
                        degrees = duration * (rate if action == 'look-right' else -rate)
                        yaw = (yaw + degrees + 180) % 360 - 180
                    elif action == 'back':
                        self.assertLessEqual(abs(yaw + 90), 7)
                        x -= stride

                def sample(after):
                    return {**start, 'tick': after + 5, 'position': {**start['position'], 'x': x},
                            'rotation': {'y': yaw}, 'supplies': x <= 8.5}

                runner.control.press.side_effect = press
                with patch('lane_companion.gameplay_receipt'):
                    escort_across_ice(runner, start, sample, Mock())
                self.assertTrue(runner.report['supplies_recovered']['supplies'])
                walking = sum(c.args[0] == 'back' for c in runner.control.press.call_args_list)
                self.assertLessEqual(walking, 18)

    def test_rescue_approaches_the_observed_drop_without_crossing_the_edge(self):
        position = {'x': 15.5, 'y': 105, 'z': 268.5}
        drop = {'x': 8.58678, 'y': 105, 'z': 270.03967}
        start = {'tick': 8766, 'position': position.copy(), 'rotation': {'y': -90},
                 'supplies': False, 'suppliesPosition': drop, 'dogHealth': 10,
                 'dogPosition': {'x': 10.5, 'y': 105, 'z': 268.5}}
        runner = Mock(args=SimpleNamespace(rescue_settle_ticks=0), report={})

        def press(action, *, duration):
            axis, direction = {'back': ('x', -1), 'forward': ('x', 1),
                               'strafe-left': ('z', -1), 'strafe-right': ('z', 1)}[action]
            if axis == 'z':
                self.assertLessEqual(position['x'], 13.0)
            position[axis] += direction * duration * 4.5
            self.assertLessEqual(abs(position['z'] - start['position']['z']), 1.1)

        def sample(after):
            near_drop = abs(position['x'] - drop['x']) <= .4 and abs(position['z'] - drop['z']) <= .85
            return {**start, 'tick': after + 5, 'position': position.copy(), 'supplies': near_drop}

        runner.control.press.side_effect = press
        with patch('lane_companion.gameplay_receipt'):
            escort_across_ice(runner, start, sample, Mock())
        self.assertTrue(runner.report['supplies_recovered']['supplies'])
        self.assertIn('strafe-right', [c.args[0] for c in runner.control.press.call_args_list])

    def test_rescue_finishes_a_slow_approach_with_drop_in_reach_of_safe_endpoint(self):
        drop = {'x': 5.617, 'y': 105, 'z': 268.73}
        start = {'tick': 0, 'position': {'x': 15.5, 'y': 105, 'z': 268.5}, 'rotation': {'y': -90},
                 'supplies': False, 'suppliesPosition': drop, 'dogHealth': 10,
                 'dogPosition': {'x': 9.5, 'y': 105, 'z': 268.5}}
        runner = Mock(args=SimpleNamespace(rescue_settle_ticks=0), report={})
        x = 15.5

        def press(action, *, duration):
            nonlocal x
            self.assertEqual(action, 'back')
            # The Switch was still at x=8.19 after the normal approach budget.
            x -= min(.4063, duration * 4.5)
            self.assertGreaterEqual(x, 6.5)

        def sample(after):
            return {**start, 'tick': after + 5, 'position': {**drop, 'x': x},
                    'supplies': x - drop['x'] <= 1}

        runner.control.press.side_effect = press
        with patch('lane_companion.gameplay_receipt'):
            escort_across_ice(runner, start, sample, Mock())
        self.assertTrue(runner.report['supplies_recovered']['supplies'])

    def test_rescue_allows_ice_momentum_to_finish_a_nearby_observed_pickup(self):
        start = {'tick': 0, 'position': {'x': 15.5, 'y': 105, 'z': 268.5}, 'rotation': {'y': -90},
                 'supplies': False, 'suppliesPosition': {'x': 6.469, 'y': 105, 'z': 267.787},
                 'dogHealth': 10, 'dogPosition': {'x': 10.04, 'y': 105, 'z': 267.232}}
        runner = Mock(args=SimpleNamespace(rescue_settle_ticks=0), report={})
        input_count_before_pickup = None

        def sample(after):
            nonlocal input_count_before_pickup
            tick = after + 5
            position = {'x': 15.5 - tick * .0824, 'y': 105, 'z': 268.5 - tick * .0083}
            if tick == 90:
                input_count_before_pickup = runner.control.press.call_count
            if tick == 95:
                self.assertEqual(runner.control.press.call_count, input_count_before_pickup)
            return {**start, 'tick': tick, 'position': position, 'supplies': tick >= 95}

        with patch('lane_companion.gameplay_receipt'):
            escort_across_ice(runner, start, sample, Mock())
        self.assertEqual(runner.report['supplies_recovered']['tick'], 95)

    @patch('lane_companion.time.monotonic', side_effect=[0, 1, 15])
    def test_rescue_follow_timeout_preserves_verified_supply_pickup_and_movement(self, _clock):
        start = {'tick': 9041, 'position': {'x': 15.5, 'y': 105, 'z': 268.5}, 'rotation': {'y': -90},
                 'supplies': False, 'dogHealth': 10, 'dogPosition': {'x': 14.67, 'y': 105, 'z': 268.53}}
        pickup = {**start, 'tick': 9241, 'supplies': True, 'position': {'x': 8.22, 'y': 105, 'z': 268.45},
                  'dogPosition': {'x': 14.41, 'y': 105, 'z': 270.2}}
        waiting = {**pickup, 'tick': 9521}
        runner = Mock(args=SimpleNamespace(rescue_settle_ticks=0), report={})
        sample = Mock(side_effect=[pickup, waiting])
        with self.assertRaisesRegex(AssertionError, 'did not reach the player'):
            escort_across_ice(runner, start, sample, Mock())
        self.assertEqual(runner.report['supplies_recovered'], pickup)
        self.assertEqual(runner.report['rescue_follow_timeout'], waiting)
        self.assertEqual(runner.report['movement_checks'], [{'before': start['position'], 'after': pickup['position'],
                                                             'tick': pickup['tick']}])

    def test_changed_verifier_requalifies_the_promoted_rescue_from_its_archived_receipt(self):
        self.plan.unlink()
        self.config['scenarios'].append({
            **self.config['scenarios'][0], 'id': 'companion-rescue', 'kind': 'companion', 'companion_case': 'rescue',
        })
        trial.write(self.runtime / 'config.json', self.config)
        previous_pin = trial.pin(self.config, self.source, trial.RESCUE_RECIPE)
        run = 'supervised-companion-rescue-20261202T104748708011Z-s82509'
        evidence = Path(self.config['evidence'])
        source = evidence / run
        result = self.rescue_result({'run': run, 'seed': 82509, 'stage': 'baseline', 'pin': previous_pin},
                                    passed=False)
        trial.write(source / 'lane-result.json', result)
        (source / 'bds.log').write_text('MUSHROOM_SWITCH_COMPANION_STATE '
                                      '{"scenario":"rescue","seed":82509,"dog":"original","owner":"player",'
                                      '"supplies":true,"tick":85}\n')
        for second in range(31):
            trial.write(evidence / f'supervised-companion-rescue-20261202T1100{second:02d}000000Z/lane-result.json',
                        {'status': 'passed'})
        trial.write(trial.release_path(self.runtime), {
            'state': 'promoted', 'recipe': trial.RESCUE_RECIPE, 'pin': previous_pin, 'source_run': run,
            'settle_ticks': trial.SETTLE_TICKS,
        })
        (self.source / 'lane_lan.py').write_text('# updated verifier\n')
        current_pin = trial.pin(self.config, self.source, trial.RESCUE_RECIPE)
        trial.tick(self.home)
        _, request = trial.pending(self.runtime)
        self.assertEqual((request['pin'], request['stage'], request['seed']), (current_pin, 'baseline', 82509))
        self.assertNotEqual(request['pin'], previous_pin)
        case = self.config['scenarios'][-1]
        self.assertEqual(trial.select_rescue_policy(self.config, case, self.runtime, self.source), case)

    def test_aiming_interruption_retries_without_counting_as_a_rescue_baseline(self):
        stage = self.plan.parent / 'baseline'
        stage.mkdir()
        request = {'run': 'actual-run', 'seed': 82509}
        result = {'run': 'actual-run', 'variation_seed': 82509, 'disposable': True, 'status': 'blocked',
                  'reason': 'The controller could not aim at the original Mushroom.',
                  'server_stop_verified': True, 'save_and_quit_verified': True}
        self.assertTrue(trial.retry_rescue_setup(stage, request, result))
        self.assertTrue(stage.with_name('baseline-setup-retry').is_dir())
        stage.mkdir()
        self.assertFalse(trial.retry_rescue_setup(stage, request, result))

    def test_clean_unacknowledged_feeding_setup_retries_only_once(self):
        self.config['scenarios'].append({
            **self.config['scenarios'][0], 'id': 'companion-rescue', 'kind': 'companion', 'companion_case': 'rescue',
        })
        trial.write(self.runtime / 'config.json', self.config)
        pin = trial.pin(self.config, self.source, trial.RESCUE_RECIPE)
        trial.write(self.plan, {'id': 'trial-178', 'recipe': trial.RESCUE_RECIPE, 'state': 'running',
                                'seed': 82509, 'pin': pin, 'fixture_probe_sha256': 'f' * 64})
        trial.tick(self.home)
        directory, request = trial.pending(self.runtime)
        baseline = self.rescue_result(request, passed=False)
        trial.write(directory / 'result.json', {'request': request, 'native': baseline})
        trial.tick(self.home)
        directory, request = trial.pending(self.runtime)
        self.assertEqual(request['stage'], 'candidate')

        before = {'scenario': 'rescue', 'seed': 82509, 'tick': 8761, 'owner': 'player',
                  'dog': 'original', 'held': 'minecraft:cooked_beef', 'food': 2,
                  'dogHealth': 6, 'sitting': False, 'interactions': 0}
        result = {
            'run': request['run'], 'variation_seed': 82509, 'disposable': True, 'status': 'blocked',
            'reason': 'The server did not receive the controller Use on Mushroom.',
            'save_and_quit_verified': True, 'server_stop_verified': True, 'original_dog': 'original',
            'fixture_probe_sha256': 'f' * 64,
            'before': before, 'companion_use_retries': [{'reaimed_tick': 9006}],
        }
        root = Path(self.config['evidence'])
        log = root / request['run'] / 'bds.log'
        log.parent.mkdir(parents=True)
        prefix = 'MUSHROOM_SWITCH_COMPANION_STATE '
        log.write_text(prefix + json.dumps(before) + '\n')
        self.assertFalse(trial.rescue_use_unchanged(log, result))
        log.write_text(prefix + json.dumps({**before, 'tick': 9100, 'food': 1}) + '\n')
        self.assertFalse(trial.rescue_use_unchanged(log, result))
        log.write_text(prefix + json.dumps({**before, 'tick': 9100}) + '\n')

        trial.write(directory / 'result.json', {'request': request, 'native': result})
        trial.tick(self.home)
        archived = directory.with_name('candidate-setup-retry') / 'result.json'
        self.assertEqual(trial.read(archived)['native'], result)
        self.assertEqual(trial.read(self.plan)['state'], 'running')
        trial.tick(self.home)
        retry_directory, retry = trial.pending(self.runtime)
        self.assertEqual((retry['stage'], retry['seed'], retry['pin']), ('candidate', 82509, pin))
        self.assertNotEqual(retry['run'], request['run'])
        retry_log = root / retry['run'] / 'bds.log'
        retry_log.parent.mkdir()
        retry_log.write_text(log.read_text())
        trial.write(retry_directory / 'result.json', {'request': retry, 'native': {**result, 'run': retry['run']}})
        trial.tick(self.home)
        self.assertEqual(trial.read(self.plan)['state'], 'withheld')

    @patch('lane_supervisor.lane_trial.execute', return_value={'status': 'passed', 'reason': 'done'})
    @patch('lane_supervisor.rig_lock')
    def test_native_runner_dispatches_comparison_only_under_shared_rig_lock(self, lock, run):
        trial.tick(self.home)
        active = False

        def entered():
            nonlocal active
            active = True

        lock.return_value.__enter__.side_effect = entered
        run.side_effect = lambda *_: {'status': 'passed' if active else 'blocked', 'reason': 'done'}
        supervisor_tick(self.config, self.runtime)
        self.assertEqual(trial.read(self.runtime / 'status.json')['status'], 'passed')
        lock.assert_called_once()
        run.assert_called_once()


if __name__ == '__main__':
    unittest.main()
