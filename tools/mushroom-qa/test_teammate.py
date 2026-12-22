import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import teammate


class PrivateTeammateControl(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.home = Path(self.scratch.name)
        self.control = self.home / 'bedrock-teammate'

    def test_existing_session_blocks_second_owner(self):
        with teammate.one_session(self.control):
            with self.assertRaisesRegex(RuntimeError, 'already owns'):
                with teammate.one_session(self.control):
                    self.fail('second launch received the same session lock')
        with teammate.one_session(self.control):
            pass

    def test_operator_pause_is_distinct_from_steward_hold(self):
        pause = self.home / 'background-bedrock/paused'
        pause.parent.mkdir()
        pause.write_text('mushroom-qa-steward\n')
        self.assertFalse(teammate.paused(self.home))
        pause.write_text('operator-pause\n')
        self.assertTrue(teammate.paused(self.home))
        pause.unlink()
        app = self.home / 'meta-supervisor/application-paused'
        app.parent.mkdir()
        app.touch()
        self.assertTrue(teammate.paused(self.home))

    def test_stop_marks_only_the_current_receipt(self):
        self.control.mkdir()
        run = '1' * 32
        evidence = self.control / run
        evidence.mkdir()
        state = {'run': run, 'pid': os.getpid(), 'status': 'ready', 'evidence': str(evidence)}
        teammate.write_json(self.control / 'status.json', state)
        with patch.object(teammate, 'worker_for') as worker:
            self.assertEqual(teammate.stop(self.home, self.control)['status'], 'stopping')
            self.assertTrue((evidence / 'stop').exists())
            worker.assert_not_called()
        old = self.home / 'old'
        old.mkdir()
        teammate.write_json(old / 'status.json', {**state, 'run': '2' * 32})
        with self.assertRaisesRegex(RuntimeError, 'does not own'):
            teammate.stop(self.home, old)

    def test_application_status_routes_locally_without_starting_a_job(self):
        command = [sys.executable, str(Path(teammate.__file__).with_name('application.py')), '--qa-home', str(self.home),
                   'teammate', 'status']
        result = subprocess.run(command, check=True, capture_output=True, text=True, timeout=10)
        self.assertIn('"status": "idle"', result.stdout)
        self.assertFalse(self.control.exists())

    def test_generated_unit_does_not_accept_unscoped_names(self):
        with self.assertRaises(ValueError):
            teammate.session_paths('ssh.service')
        _scratch, unit = teammate.session_paths('f' * 32)
        self.assertEqual(unit, f"mushroom-qa-teammate-{'f' * 32}.service")
