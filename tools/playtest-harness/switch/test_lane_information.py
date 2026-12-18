from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from lane_information import SwitchInformation, case_inputs, gameplay_digest
from lane_supervisor import atomic_json, read_json, tick
from information_value import reserve, finish, samples


class SwitchInformationTests(unittest.TestCase):
    def test_settled_rotation_does_not_claim_the_rig_and_a_changed_build_wakes(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            runtime = home / 'switch-supervisor'
            runtime.mkdir()
            config = {'information_value': True, 'client_version': '26.62', 'evidence': str(home / 'switch-evidence'),
                      'scenarios': [{'id': 'companion-feed', 'kind': 'companion', 'scenario': 'Feed the original dog',
                                     'world': 'disposable', 'route': 'lan', 'lan': {'addon_sha256': 'prior'}}]}
            case = config['scenarios'][0]
            native = gameplay_digest(Path(__file__).parent)
            inputs = case_inputs(config, case, native).inputs
            with samples(home, write=True) as db:
                for number in range(5):
                    run = f'previous-{number}'
                    self.assertTrue(reserve(db, run, inputs, 'routine', number))
                    finish(db, run, 'pass', '2026-12-04T18:35:00Z', '/example')
                self.assertTrue(reserve(db, 'recent-heartbeat', inputs, 'heartbeat', 95))
            with patch('lane_supervisor.time.time', return_value=100), \
                    patch('lane_supervisor.rig_lock') as rig, patch('lane_supervisor.run_case') as run_case, \
                    patch('lane_supervisor.lane_trial.pending', return_value=None):
                tick(config, runtime)
                tick(config, runtime)
            rig.assert_not_called()
            run_case.assert_not_called()
            self.assertEqual(read_json(runtime / 'status.json')['settled_scenarios'], ['companion-feed'])
            changed = {**case, 'lan': {'addon_sha256': 'updated'}}
            new_inputs = case_inputs(config, changed, native)
            policy = SwitchInformation(home, {changed['id']: new_inputs}, 101, home / 'switch-evidence')
            self.assertEqual(policy.allowed((), {}, {'companion-feed'}), ({'companion-feed'}, None))

    def test_pending_native_receipt_is_reconciled_after_restart(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            proof = home / 'run-one/lane-result.json'
            proof.parent.mkdir()
            config = {'client_version': '26.62'}
            scenario = {'id': 'feed', 'kind': 'companion', 'lan': {'addon_sha256': 'addon'}}
            case = case_inputs(config, scenario, 'harness')
            policy = SwitchInformation(home, {'feed': case}, 100, home)
            dispatch = policy.admit('feed', 'run-one', 101)
            receipt = {'run': 'run-one', 'platform': 'Nintendo Switch', 'disposable': True,
                       'save_and_quit_verified': True, 'server_stop_verified': True, 'status': 'passed',
                       'variation_seed': case.seed, 'finished_utc': '2026-12-05T00:00:00Z', 'dispatch': dispatch}
            atomic_json(proof, receipt)
            restarted = SwitchInformation(home, {'feed': case}, 102, home)
            self.assertEqual(restarted.scores['feed']['n'], 1)
            same = SwitchInformation(home, {'feed': case}, 103, home)
            self.assertEqual(same.scores['feed']['n'], 1)

    def test_switch_filler_prefers_unseen_case_and_records_expected_gain(self):
        from lane_supervisor import select_scenario
        with TemporaryDirectory() as directory:
            home = Path(directory)
            scenarios = [dict(id=name, kind='companion', first_seed=9, min_interval_seconds=0)
                         for name in ('same','new')]
            config = dict(client_version='26.70')
            cases = {s['id']:case_inputs(config,s,'native') for s in scenarios}
            with samples(home,write=True) as db:
                self.assertTrue(reserve(db,'run',cases['same'].inputs,'routine',1))
                finish(db,'run','pass','2026-12-18T00:00:00Z','/proof')
            policy = SwitchInformation(home,cases,101,home)
            state = {'outcomes': {'same':{'status':'passed'},'new':{'status':'passed'}}}
            choice = select_scenario(scenarios,state,101,information_value=True,gains=policy.gains)
            self.assertEqual(choice[1]['id'],'new')
            self.assertEqual(policy.admit('new','run-two',102)['expected_novelty'],1)

    def test_no_idle_filler_when_all_gain_is_exhausted(self):
        from lane_supervisor import select_scenario
        scenarios = [dict(id='feed',kind='companion',min_interval_seconds=0)]
        state = {'outcomes':{'feed':{'status':'passed'}}}
        self.assertIsNone(select_scenario(scenarios,state,101,information_value=True,gains={'feed':0}))
