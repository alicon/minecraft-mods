from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import incident_worker
from incidents import incident_summary, update_incidents
from supervisor import write_json

NOW = 1_800_000_000
SWITCH = 'Switch · Bedrock'
MAC = 'Mac · Bedrock'
WINDOWS = 'Windows · Java'


def stamp(at):
    return datetime.fromtimestamp(at, timezone.utc).isoformat()


def outcome(platform, run, at, *, proof=False, scope='scenario', scenario='Disposable gameplay'):
    return {'key': run, 'run': run, 'platform': platform, 'at': at, 'proof': proof, 'scope': scope,
            'scenario': scenario, 'transition': 'join test world', 'kind': 'Harness transition',
            'status': 'passed' if proof else 'blocked', 'reason': 'Verified gameplay' if proof else 'Join did not finish'}


class IncidentsTest(unittest.TestCase):
    def test_repeats_survive_restart_and_only_matching_native_proof_resolves(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            state = update_incidents(home, {}, {}, NOW, reports=[outcome(MAC, 'first', NOW - 4)], java={})
            self.assertEqual(state['incidents'], {})
            state = update_incidents(home, json.loads(json.dumps(state)), {}, NOW + 5, reports=[
                outcome(MAC, 'second', NOW + 1),
                outcome(MAC, 'unrelated', NOW + 2, proof=True, scenario='Different test'),
                outcome(SWITCH, 'another-device', NOW + 3, proof=True),
            ], java={})
            identifier, incident = next(iter(state['incidents'].items()))
            self.assertEqual((incident['state'], incident['attempts']), ('open', 2))
            state = update_incidents(home, state, {}, NOW + 30, reports=[
                outcome(MAC, 'second', NOW + 1),
                outcome(MAC, 'third', NOW + 25, proof=True),
            ], java={})
            incident = state['incidents'][identifier]
            self.assertEqual((incident['state'], incident['verification']['run']), ('resolved', 'third'))

    def test_enabled_java_lane_and_specific_run_have_progress_deadlines(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            lane = {WINDOWS: {'state': 'at_capacity'}}
            busy = {f'{WINDOWS}|r': {'state': 'stationary', 'reason': 'In place', 'seen': NOW,
                                    'run': 'r', 'platform': WINDOWS}}
            state = update_incidents(home, {}, lane, NOW, reports=[], java=busy)
            self.assertFalse(state['incidents'])
            state = update_incidents(home, state, lane, NOW + 601, reports=[], java=busy)
            self.assertEqual({item['scope'] for item in state['incidents'].values()}, {'run', 'lane'})
            busy[f'{WINDOWS}|r'].update(state='active', seen=NOW + 621)
            state = update_incidents(home, state, lane, NOW + 622, reports=[], java=busy)
            self.assertTrue(all(item['state'] == 'resolved' for item in state['incidents'].values()))

    def test_starting_heartbeat_does_not_reset_first_deadline(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            lane = {SWITCH: {'state': 'running', 'run': 'rig-run', 'observed_at': stamp(NOW)}}
            state = update_incidents(home, {}, lane, NOW, reports=[], java={})
            lane[SWITCH]['observed_at'] = stamp(NOW + 160)
            state = update_incidents(home, state, lane, NOW + 181, reports=[], java={})
            item = next(iter(state['incidents'].values()))
            self.assertEqual(item['latest']['transition'], 'native progress deadline')

    def test_switch_menu_only_receipt_does_not_close_rig_incident(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            state = update_incidents(home, {}, {}, NOW, reports=[
                outcome(SWITCH, 'r1', NOW - 10, scope='rig'), outcome(SWITCH, 'r2', NOW - 9, scope='rig'),
            ], java={})
            path = home / 'switch-evidence/supervised-menu/lane-result.json'
            path.parent.mkdir(parents=True)
            from time import time
            actual = time()
            path.write_text(json.dumps({'run': 'supervised-menu', 'status': 'passed', 'finished_utc': stamp(actual - 1),
                                        'steps': [{'name': 'worlds-after-save'}]}))
            state = update_incidents(home, state, {}, actual, java={})
            self.assertEqual(next(iter(state['incidents'].values()))['state'], 'open')

    @patch.object(incident_worker, 'inspect_job', return_value=False)
    @patch.object(incident_worker, 'start_job', return_value=True)
    def test_worker_claims_and_records_a_bounded_recovery(self, start_job, _inspect):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            meta = home / 'meta-supervisor'
            meta.mkdir()
            state = update_incidents(home, {}, {}, NOW, reports=[
                outcome(MAC, 'r1', NOW - 10), outcome(MAC, 'r2', NOW - 9),
            ], java={})
            write_json(meta / 'incidents.json', state)
            called = []
            def reviewer(_home, item, replay):
                called.append(item['id'])
                return {'diagnosis': 'Blocked join', 'proof': 'Exact fixture loaded',
                        'next_action': 'Verify native join', 'action': 'retry_native'}
            incident_worker.run_once(home, NOW, reviewer=reviewer)
            incident_worker.run_once(home, NOW + 10, reviewer=reviewer)
            summary = incident_summary(state, meta / 'incident-receipts')[0]
            self.assertEqual(summary['state'], 'verifying')
            self.assertEqual(summary['owner'], 'QA worker')
            self.assertEqual(len(called), 1)
            start_job.assert_called_with('com.alicon.mushroom-mac-bedrock')
            log = json.loads((meta / 'incident-receipts' / (called[0] + '.activity.json')).read_text())
            self.assertIn('finished_at', log)
            self.assertEqual([event['owner'] for event in log['events']], ['QA worker', 'Astra', 'Astra'])
            self.assertIn('native runner', log['events'][-1]['message'])

    def test_isolated_candidate_must_fail_on_baseline_and_pass_with_fix(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            source = home / 'meta-supervisor/incident-sources'
            source.mkdir(parents=True)
            subtree = 'tools/mushroom-qa/mac-bedrock'
            original = b'def transition():\n    return False\n'
            archive = io.BytesIO()
            with tarfile.open(fileobj=archive, mode='w') as bundle:
                metadata = tarfile.TarInfo(subtree + '/runner.py')
                metadata.size = len(original)
                bundle.addfile(metadata, io.BytesIO(original))
            contents = archive.getvalue()
            (source / 'mac-bedrock.tar').write_bytes(contents)
            write_json(source / 'revisions.json', {
                MAC: {'revision': 'fixture', 'sha256': hashlib.sha256(contents).hexdigest()},
            })
            def implementation(_argv, _output, _takes_argument, _prompt, checkout, _timeout):
                (checkout / subtree / 'runner.py').write_text('def transition():\n    return True\n')
                (checkout / subtree / 'test_regression.py').write_text(
                    'import unittest\nfrom runner import transition\n'
                    'class Regression(unittest.TestCase):\n'
                    '    def test_transition(self):\n        self.assertTrue(transition())\n')
                return 'Implemented a regression', None
            with patch.object(incident_worker, 'run_provider', side_effect=implementation):
                result = incident_worker.try_candidate(home, {'platform': MAC, 'history': [],
                    'kind': 'Harness transition'}, {}, home / 'receipt.json')
            self.assertEqual(result['state'], 'candidate verified offline')
            self.assertIn('test_regression.py', (home / 'receipt.patch').read_text())
