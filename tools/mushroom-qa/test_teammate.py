import hashlib
import os
from datetime import datetime, timezone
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

    def test_extended_admission_retains_release_priority(self):
        with patch.object(teammate.time, 'monotonic', side_effect=[100, 280, 699, 700]), \
                patch.object(teammate.time, 'sleep'), patch.object(teammate, 'bedrock_lane'), \
                patch.object(teammate, 'request_work'), patch.object(teammate, 'admit_workers', side_effect=TimeoutError('release first')) as admit:
            with self.assertRaisesRegex(TimeoutError, 'No ordinary Linux seat'):
                with teammate.admit_session(self.home, lambda *_: None, lambda: False, 600):
                    self.fail('the release wait should not admit a seat')
            self.assertEqual(admit.call_count, 2)
            self.assertTrue(all(call.kwargs['defer_to_gate'] for call in admit.call_args_list))

    def test_payload_rechecks_both_approved_assets(self):
        helper, addon, bundle = (self.home / name for name in ('bedrock-visit', 'fixture.mcaddon', 'bundle.zip'))
        assets = (helper, addon)
        for asset in assets:
            asset.write_bytes(asset.name.encode())
        digests = [hashlib.sha256(asset.read_bytes()).hexdigest() for asset in assets]
        self.assertEqual(len(teammate.make_bundle(bundle, helper, addon, *digests)), 64)
        for asset in assets:
            with self.subTest(asset=asset.name):
                initial = asset.read_bytes()
                asset.write_bytes(b'replaced after confirmation')
                with self.assertRaisesRegex(RuntimeError, 'changed before it was packaged'):
                    teammate.make_bundle(bundle, helper, addon, *digests)
                asset.write_bytes(initial)

    def test_expected_run_cannot_stop_a_new_session_at_same_path(self):
        self.control.mkdir()
        stale, current = ('1' * 32, '2' * 32)
        evidence = self.control / current
        evidence.mkdir()
        teammate.write_json(self.control / 'status.json', {'run': current, 'pid': os.getpid(),
                            'evidence': str(evidence), 'status': 'ready'})
        with patch.object(teammate, 'worker_for') as worker:
            with self.assertRaisesRegex(RuntimeError, 'run changed'):
                teammate.stop(self.home, self.control, stale)
            self.assertFalse((evidence / 'stop').exists())
            self.assertEqual(teammate.stop(self.home, self.control, current)['status'], 'stopping')
            self.assertTrue((evidence / 'stop').exists())
            worker.assert_not_called()

    def test_observe_reads_only_a_fresh_current_opted_in_session(self):
        self.control.mkdir()
        run = '4' * 32
        evidence = self.control / run
        evidence.mkdir()
        status = {'run': run, 'status': 'ready', 'evidence': str(evidence), 'observe': True}
        teammate.write_json(self.control / 'status.json', status)
        sample = {'schema': 1, 'world': 'Headless teammate lumber session', 'observed_at': '2026-12-22T12:00:00Z',
                  'avatar': {'x': 64, 'y': 102.6, 'z': 61, 'text': 'excluded'},
                  'owner': {'present': False, 'position': {'x': 2, 'y': 3, 'z': 4}},
                  'mushroom': {'visible': False, 'original_actor_id': '-12'}, 'task': 'idle', 'lumber': True,
                  'chat': 'not part of the watcher API'}
        teammate.write_json(evidence / 'observation.json', sample)
        fresh = datetime(2026, 12, 22, 12, 0, 5, tzinfo=timezone.utc)
        view = teammate.observe(self.home, self.control, checked_at=fresh)
        self.assertTrue(view['available'])
        self.assertEqual(view['capabilities'], ['observe'])
        self.assertEqual(view['owner'], {'present': False})
        self.assertEqual(view['avatar']['position'], {'x': 64, 'y': 102.6, 'z': 61})
        self.assertNotIn('chat', view)
        expired = datetime(2026, 12, 22, 12, 0, 12, tzinfo=timezone.utc)
        self.assertFalse(teammate.observe(self.home, self.control, checked_at=expired)['available'])
        teammate.write_json(self.control / 'status.json', {**status, 'status': 'stopped'})
        self.assertFalse(teammate.observe(self.home, self.control, checked_at=fresh)['available'])

    def test_guest_rejects_a_stale_run_and_non_test_owner_before_contacting_worker(self):
        self.control.mkdir()
        run = '5' * 32
        teammate.write_json(self.control / 'status.json', {'run': run, 'status': 'ready', 'owner': 'OtherQAOwner',
                            'owner_uuid': teammate.TEST_OWNER_ID, 'evidence': str(self.control / run)})
        with patch.object(teammate, 'worker_for') as worker:
            with self.assertRaisesRegex(RuntimeError, 'current ready'):
                teammate.guest(self.home, self.control, '6' * 32, 'walk')
            with self.assertRaisesRegex(RuntimeError, 'dedicated PoppyGuest'):
                teammate.guest(self.home, self.control, run, 'walk')
            worker.assert_not_called()

    def test_guest_uses_only_the_matching_ready_private_unit_and_fixed_roles(self):
        self.control.mkdir()
        run = '5' * 32
        active = {'run': run, 'status': 'ready', 'owner': teammate.TEST_OWNER, 'owner_uuid': teammate.TEST_OWNER_ID,
                  'port': 40103, 'lumber': True, 'evidence': str(self.control / run)}
        teammate.write_json(self.control / 'status.json', active)
        native = {**active, 'pid': 450, 'address': '127.0.0.1', 'world': 'Headless teammate lumber session'}
        with patch.object(teammate, 'worker_for') as worker, patch.object(teammate, 'remote_state') as remote:
            ssh = worker.return_value.command
            remote.return_value = {**native, 'port': 40104}
            with self.assertRaisesRegex(RuntimeError, 'does not match'):
                teammate.guest(self.home, self.control, run, 'bystander')
            ssh.assert_not_called()
            remote.return_value = native
            ssh.return_value = b'{"world": "Headless teammate lumber session"}'
            scratch, unit = teammate.session_paths(run)
            self.assertEqual(teammate.guest(self.home, self.control, run, 'bystander')['role'], 'bystander')
            ssh.assert_called_once_with('bash', '-c', teammate.REMOTE_GUEST, 'private-bedrock-guest', scratch, unit, 450,
                                        'bystander', '-bds-port', 40103, '-session-owner', teammate.TEST_OWNER,
                                        '-session-owner-id', teammate.TEST_OWNER_ID, '-session-seconds', 110,
                                        '-session-probe', 'bystander', '-session-lumber', stdin=subprocess.DEVNULL,
                                        timeout=128)
            ssh.reset_mock()
            teammate.guest(self.home, self.control, run, 'watcher-visitor')
            self.assertEqual(ssh.call_args.args[7], 'bystander')
            ssh.reset_mock()
            teammate.guest(self.home, self.control, run, 'watcher-supervised-owner')
            self.assertEqual(ssh.call_args.args[7], 'owner')

    def test_watcher_chat_requires_exact_run_approval_and_refuses_freeform(self):
        self.control.mkdir()
        run = '7' * 32
        state = {'status': 'ready', 'run': run, 'owner_uuid': teammate.TEST_OWNER_ID,
                 'port': 40103, 'evidence': str(self.control / run), 'watcher_actions': False}
        status = self.control / 'status.json'
        teammate.write_json(status, state)
        with patch.object(teammate, 'worker_for') as worker, patch.object(teammate, 'remote_state') as remote:
            with self.assertRaisesRegex(RuntimeError, 'current ready'):
                teammate.watcher_chat(self.home, self.control, '8' * 32, teammate.WATCHER_CHAT_MESSAGES[0])
            with self.assertRaisesRegex(RuntimeError, 'not approved'):
                teammate.watcher_chat(self.home, self.control, run, teammate.WATCHER_CHAT_MESSAGES[0])
            state['watcher_actions'] = True
            teammate.write_json(status, state)
            with self.assertRaisesRegex(ValueError, 'approved'):
                teammate.watcher_chat(self.home, self.control, run, '/give PoppyGuest diamond')
            worker.assert_not_called()
            remote.return_value = {**state, 'port': 40104}
            with self.assertRaisesRegex(RuntimeError, 'does not match'):
                teammate.watcher_chat(self.home, self.control, run, teammate.WATCHER_CHAT_MESSAGES[0])
            worker.return_value.command.assert_not_called()
            remote.return_value = state
            worker.return_value.command.return_value = b'{"sent":false,"reason":"Owner stopped"}'
            reply = teammate.watcher_chat(self.home, self.control, run, teammate.WATCHER_CHAT_MESSAGES[0])
            self.assertEqual(reply, {'run': run, 'sent': False, 'reason': 'Owner stopped'})
            args, kwargs = worker.return_value.command.call_args
            self.assertEqual(args[-1], teammate.session_paths(run)[0] / 'artifacts/watcher.sock')
            self.assertEqual(kwargs['payload'], b'{"message": "I\'m ready to help."}')
