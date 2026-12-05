from pathlib import Path
from tempfile import TemporaryDirectory
from contextlib import redirect_stdout
from io import StringIO
import json
import unittest
from unittest.mock import patch

from fixtures import write_json
from information_value import fingerprint, finish, reserve, samples
from java_information import choose_trial, finish_gate_sample, java_inputs, record_java_result, reserve_gate_sample
from standing import Trial, main


class JavaInformationTests(unittest.TestCase):
    def test_case_conditions_wake_existing_fixture_and_bind_both_java_platforms(self):
        trial = Trial('rules', 'a' * 40, 20, 'S2-iron', ('seed-7', 7, None))
        segment = {'stage': 'iron', 'start': {'origin': 'natural'}}
        with patch('java_information.java_build', return_value=('mod', 'harness', '1.21.11')):
            mac = java_inputs(trial, segment, 'mac', 'bridge')
            windows = java_inputs(trial, segment, 'windows', 'bridge')
            explicit_defaults = java_inputs(
                trial, {**segment, 'environment': {'MUSHROOM_EXPEDITION_HUD_DEBUG': '0'}}, 'mac', 'bridge')
            visible = java_inputs(trial, {**segment, 'environment': {'MUSHROOM_EXPEDITION_HUD_DEBUG': '1'}}, 'mac', 'bridge')
        self.assertEqual(fingerprint(mac), fingerprint(explicit_defaults))
        self.assertNotEqual(fingerprint(mac), fingerprint(windows))
        self.assertNotEqual(fingerprint(mac), fingerprint(visible))

    def test_standing_uses_unsettled_inputs_before_the_lane_heartbeat(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            inputs = {'mod_build': 'mod', 'harness': 'bot', 'minecraft': '1.21.11', 'scenario': 'iron',
                      'fixture': 'same', 'platform': 'mac', 'lane': 'Mac · Java'}
            candidate = ('archive', {'index': 0}, inputs)
            new_inputs = {**inputs, 'fixture': 'different'}
            new = ('new', {'index': 1}, new_inputs)
            with samples(home, write=True) as db:
                for number in range(5):
                    run = f'scored-{number}'
                    self.assertTrue(reserve(db, run, inputs, 'routine', number))
                    finish(db, run, 'pass', '2026-12-05T00:00:00Z', '/proof')
                self.assertEqual(choose_trial(db, [candidate, new], set(), 'mac', 10)[0], 'new')
                blocked = {fingerprint(new_inputs)}
                self.assertEqual(choose_trial(db, [candidate, new], blocked, 'mac', 10)[3], 'heartbeat')
                self.assertTrue(reserve(db, 'heartbeat', inputs, 'heartbeat', 10))
                self.assertIsNone(choose_trial(db, [candidate, new], blocked, 'mac', 11))

    def test_harness_interruptions_do_not_become_gameplay_outcomes(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            inputs = {'mod_build': 'mod', 'harness': 'bot', 'minecraft': '1.21.11', 'scenario': 'iron',
                      'fixture': 'same', 'platform': 'mac', 'lane': 'Mac · Java'}
            report = home / 'client'
            report.mkdir()
            (report / 'source-build.txt').write_text('Revision source\n')
            (report / 'status').write_text('failed\n')
            path = home / 'receipt.json'
            with samples(home, write=True) as db:
                reserve(db, 'one', inputs, 'routine', 1)
                write_json(path, {'run_id': 'one', 'revision': 'source', 'finished_at': '2026-12-05T00:00:00Z',
                                  'segments': {'iron': {'runs': [{'report': str(report), 'returncode': 1,
                                                                 'outcome': 'fail-harness', 'category': 'transport'}]}}})
                record_java_result(db, 'one', path)
                self.assertIsNone(db.execute("SELECT outcome FROM qa_sample WHERE run_id='one'").fetchone()[0])

    def test_gate_reserves_declared_samples_and_keeps_private_outcomes_out_of_the_store(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            report = home / 'private-world'
            report.mkdir()
            (report / 'source-build.txt').write_text('Revision source\n')
            (report / 'status').write_text('passed\n')
            result = {'report': str(report), 'returncode': 0, 'outcome': 'pass', 'category': None}
            segment = {'stage': 'iron', 'start': {'origin': 'natural'}}
            case = ('operator-seed-007', 7, None)
            started = '2026-12-05T01:00:00+00:00'
            finished = '2026-12-05T01:05:00+00:00'
            attempt = {'run_id': 'visible', 'revision': 'source', 'bridge_sha256': 'jar', 'tick_rate': 20}
            private = {**attempt, 'run_id': 'private', 'scope': 'held-out'}
            with patch('java_information.java_build', return_value=('mod', 'harness', '1.21.11')):
                visible_id = reserve_gate_sample(home, attempt, segment, case, 'iron', 'mac', 0, started, 1)
                with self.assertRaises(ValueError):
                    reserve_gate_sample(home, attempt, segment, case, 'iron', 'windows', 1, started, 1)
                private_id = reserve_gate_sample(home, private, segment, case, 'iron', 'mac', 0, started, 1)
            with samples(home) as db:
                self.assertEqual(db.execute('SELECT DISTINCT intent, outcome FROM qa_sample').fetchall(),
                                 [('gate', None)])
            finish_gate_sample(home, attempt, result, visible_id, finished)
            finish_gate_sample(home, private, result, private_id, finished)
            with samples(home) as db:
                self.assertEqual(db.execute('SELECT outcome, report FROM qa_sample WHERE run_id=?',
                                            (visible_id,)).fetchone(), ('pass', str(report)))
                row = db.execute('SELECT inputs, outcome, report FROM qa_sample WHERE run_id=?', (private_id,)).fetchone()
                self.assertEqual(row[1:], (None, 'operator-held'))
                self.assertNotIn(case[0], row[0])
                self.assertNotIn(str(report), row[0])

    def test_scout_cli_emits_json_without_starting_the_dispatcher(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            plan = root / 'plan.json'
            write_json(plan, {})
            expected = {'managed': ['feed'], 'eligible': [], 'fingerprints': {'feed': 'previous'}}
            args = ['standing.py', '--qa-home', str(root), '--state-dir', str(root), '--plan', str(plan),
                    '--creative-eligibility']
            with patch('sys.argv', args), patch('standing.creative_eligibility', return_value=expected), \
                    patch('standing.Backlog') as backlog, redirect_stdout(StringIO()) as output:
                main()
            self.assertEqual(json.loads(output.getvalue()), expected)
            backlog.assert_not_called()
