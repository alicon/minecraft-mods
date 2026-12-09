from pathlib import Path
from tempfile import TemporaryDirectory
from contextlib import redirect_stdout
from io import StringIO
import json
import unittest
from unittest.mock import patch

from fixtures import write_json
from information_value import fingerprint, finish, reserve, samples
from java_information import choose_trial, java_inputs, record_java_result
from standing import Trial, main


class JavaInformationTests(unittest.TestCase):
    def test_case_conditions_wake_existing_fixture_and_bind_both_java_platforms(self):
        trial = Trial('rules', 'a' * 40, 20, 'S2-iron', ('seed-7', 7, None))
        segment = {'stage': 'iron', 'start': {'origin': 'natural'}}
        with patch('java_information.java_build', return_value=('mod', 'harness', '1.21.11')), \
                patch('java_information.hud_supported', return_value=True):
            mac = java_inputs(trial, segment, 'mac', 'bridge')
            windows = java_inputs(trial, segment, 'windows', 'bridge')
            explicit_defaults = java_inputs(
                trial, {**segment, 'environment': {'MUSHROOM_EXPEDITION_HUD_DEBUG': '0'}}, 'mac', 'bridge')
            visible = java_inputs(trial, {**segment, 'environment': {'MUSHROOM_EXPEDITION_HUD_DEBUG': '1'}}, 'mac', 'bridge')
        self.assertNotEqual(fingerprint(mac), fingerprint(explicit_defaults))
        self.assertNotEqual(fingerprint(mac), fingerprint(windows))
        self.assertEqual(fingerprint(mac), fingerprint(visible))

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

    def test_candidate_first_backlog_gives_unseen_inputs_priority_over_previous_samples(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            inputs = {'mod_build': 'mod', 'harness': 'bot', 'minecraft': '1.21.11', 'scenario': 'iron',
                      'fixture': 'production-world', 'platform': 'mac', 'lane': 'Mac · Java'}
            previous = ('production-world', {'index': 0}, inputs)
            new = ('new-world', {'index': 1}, {**inputs, 'fixture': 'new-world'})
            with samples(home, write=True) as db:
                self.assertTrue(reserve(db, 'first', inputs, 'routine', 1))
                finish(db, 'first', 'pass', '2026-12-05T00:00:00Z', '/proof')
                self.assertEqual(choose_trial(db, [previous, new], set(), 'mac', 10)[0], 'production-world')
                self.assertEqual(choose_trial(db, [previous, new], set(), 'mac', 10, new_inputs_only=True)[0],
                                 'new-world')
                self.assertIsNone(choose_trial(db, [previous], set(), 'mac', 10, new_inputs_only=True))

    def test_end_entry_spot_checks_are_weekly_across_fixtures_and_revisions(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            guard = 'S6-end-entry'
            inputs = {'mod_build': 'mod', 'harness': 'bot', 'minecraft': '1.21.11', 'scenario': guard,
                      'fixture': 'portal', 'platform': 'linux', 'lane': 'Linux · Java'}
            case = ('seed-1', 1, None)
            portal = (Trial('standing', 'a' * 40, 20, guard, case), {'index': 0}, inputs)
            open_stage = (Trial('standing', 'a' * 40, 20, 'S2-iron', case), {'index': 1},
                          {**inputs, 'scenario': 'S2-iron'})
            changed = (Trial('standing', 'b' * 40, 20, guard, case), {'index': 2},
                       {**inputs, 'mod_build': 'next', 'fixture': 'other-portal'})
            with samples(home, write=True) as db:
                self.assertFalse(reserve(db, 'routine', inputs, 'routine', 0))
                self.assertTrue(reserve(db, 'gate', inputs, 'gate', 1, purpose='portal fix', budget=1))
                self.assertIsNone(choose_trial(db, [changed], set(), 'linux', 3600 * 24))
                week = 3600 * 24 * 7
                self.assertEqual(choose_trial(db, [portal, open_stage], set(), 'linux', week + 1)[0],
                                 open_stage[0])
                self.assertEqual(choose_trial(db, [changed], set(), 'linux', week + 1)[3], 'heartbeat')
                self.assertTrue(reserve(db, 'spot', changed[2], 'heartbeat', week + 1))
                self.assertFalse(reserve(db, 'duplicate-spot', inputs, 'heartbeat', week + 2))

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
