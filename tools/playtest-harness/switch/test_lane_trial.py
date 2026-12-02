from copy import deepcopy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import lane_trial as trial
from lane_supervisor import tick as supervisor_tick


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
