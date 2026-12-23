import hashlib
import json
from pathlib import Path
import plistlib
from subprocess import CalledProcessError, CompletedProcess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from menu import PrivateTeammateMenu, QA_JOB, WEB_JOBS, WebServices, qa_loop


class QALoopMenuTest(unittest.TestCase):
    def test_running_snapshot_links_to_this_app_start_without_writing_a_ui_receipt(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            executable = root / 'meta-supervisor/application.py'
            executable.parent.mkdir()
            executable.touch()
            (root / (QA_JOB + '.plist')).write_bytes(plistlib.dumps(
                dict(Label=QA_JOB, ProgramArguments=[str(executable)])))
            started = '2026-12-12T12:00:00Z'
            report = dict(state='running', started_at=started, observed_at=started)
            with patch('menu.inspect_job', return_value=True), patch('menu.read_json', return_value=report), \
                    patch('menu.time.time', return_value=1797076805):
                snapshot = qa_loop(root, root)
                self.assertEqual(snapshot['status_label'], 'Running')
                self.assertEqual(snapshot.get('app_started_at'), started)
                self.assertFalse((root / 'menu-bar/qa-running.json').exists())
                (root / 'meta-supervisor/application-paused').touch()
                report.update(state='paused', workers={'ship': 422})
                paused = qa_loop(root, root)
                self.assertIsNone(paused.get('app_started_at'))
                self.assertEqual(paused['status_label'], 'Finishing current QA work')
                (root / 'meta-supervisor/application-paused').unlink()
                self.assertIsNone(qa_loop(root, root).get('app_started_at'))
                report['state'] = 'running'
                report['observed_at'] = '2026-12-12T11:00:00Z'
                self.assertIsNone(qa_loop(root, root).get('app_started_at'))


class MenuServicesTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.services = WebServices(root, root / "LaunchAgents")
        self.services.agents.mkdir()
        for label in WEB_JOBS:
            self.services.plist(label, True).write_bytes(plistlib.dumps({"Label": label}))

    def test_login_setting_can_be_changed_without_stopping_servers(self):
        with patch("menu.launchctl") as launchctl:
            self.services.start_at_login(False)
            self.assertTrue(all(path.parent == self.services.parked for path in self.services.locations().values()))
            self.services.start_at_login(False)
            self.services.start_at_login(True)
            self.assertTrue(all(path.parent == self.services.agents for path in self.services.locations().values()))

            launchctl.assert_not_called()

    def test_stopped_servers_can_start_even_when_login_start_is_off(self):
        self.services.start_at_login(False)
        with patch("menu.inspect_job", return_value=None), patch("menu.launchctl") as launchctl:
            launchctl.return_value = CompletedProcess([], 0)
            self.services.start()
            self.assertEqual([call.args[0] for call in launchctl.call_args_list], ["bootstrap"] * 3)
            self.assertEqual([Path(call.args[-1]).parent for call in launchctl.call_args_list], [self.services.parked] * 3)

    def test_stopping_only_unloads_web_services_and_leaves_login_files(self):
        with patch("menu.inspect_job", return_value=True), patch("menu.launchctl") as launchctl:
            launchctl.return_value = CompletedProcess([], 0)
            self.services.stop()
            self.assertEqual([call.args[0] for call in launchctl.call_args_list], ["bootout"] * 3)
            self.assertEqual([call.args[-1].split("/")[-1] for call in launchctl.call_args_list], list(reversed(WEB_JOBS)))
            self.assertTrue(all(path.parent == self.services.agents for path in self.services.locations().values()))


class PrivateTeammateMenuTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.menu = PrivateTeammateMenu(self.home)
        self.menu.menu.mkdir()
        self.menu.status_file.parent.mkdir()
        checkout = self.home / 'checkout'
        scripts = checkout / 'tools/mushroom-qa'
        scripts.mkdir(parents=True)
        self.main = scripts / 'application.py'
        self.main.touch()
        (scripts / 'teammate.py').touch()
        helper, addon = self.home / 'bedrock-visit', self.home / 'mushroom.mcaddon'
        helper.touch()
        addon.touch()
        self.config = {'enabled': True, 'checkout': str(checkout), 'owner': 'PoppyGuest',
                       'owner_uuid': '47a9ed12-565a-47d7-8750-11d7c8283936', 'helper': str(helper),
                       'addon': str(addon), 'seconds': 60, 'lumber': True}

    def approve(self):
        self.menu.approval.write_text(json.dumps(self.config))
        return self.menu.snapshot()['approval']

    def test_default_is_hidden_and_cannot_start_or_stop(self):
        self.assertIsNone(self.menu.snapshot())
        with patch('teammate_menu.subprocess.Popen') as spawn, patch('teammate_menu.subprocess.run') as run:
            with self.assertRaisesRegex(RuntimeError, 'Approve'):
                self.menu.start(None)
            with self.assertRaisesRegex(RuntimeError, 'no approved'):
                self.menu.stop(None)
            spawn.assert_not_called()
            run.assert_not_called()

    def test_approval_binds_argument_vector_and_private_join_requirements(self):
        approval = self.approve()
        view = self.menu.snapshot()
        self.assertTrue(view['can_start'])
        self.assertIn('inside the private Linux job network', view['join_requirement'])
        with patch('teammate_menu.subprocess.Popen') as spawn:
            spawn.return_value.pid = 42
            self.menu.start(approval)
            command = spawn.call_args.args[0]
            self.assertEqual(command[2:8], ['-B', str(self.main), '--qa-home', str(self.home), 'teammate', 'start'])
            self.assertEqual(command[8:12], ['--owner', 'PoppyGuest', '--owner-id', self.config['owner_uuid']])
            for asset in ('helper', 'addon'):
                index = command.index(f'--{asset}-sha256') + 1
                self.assertEqual(command[index], hashlib.sha256(Path(self.config[asset]).read_bytes()).hexdigest())
            self.assertEqual(command[-1], '--lumber')
            self.assertTrue(spawn.call_args.kwargs['start_new_session'])

    def test_changed_approval_and_pause_refuse_start(self):
        first = self.approve()
        self.config['lumber'] = False
        second = self.approve()
        paused = self.home / 'meta-supervisor/application-paused'
        paused.parent.mkdir()
        paused.touch()
        with patch('teammate_menu.subprocess.Popen') as spawn:
            with self.assertRaisesRegex(RuntimeError, 'approval changed'):
                self.menu.start(first)
            with self.assertRaisesRegex(RuntimeError, 'paused'):
                self.menu.start(second)
            spawn.assert_not_called()

    def test_unrelated_active_owner_is_not_controllable(self):
        approval = self.approve()
        self.menu.status_file.write_text(json.dumps({'pid': 50, 'status': 'ready', 'owner': 'OtherGuest',
                                                    'owner_uuid': '10000000-0000-4000-8000-000000000000'}))
        self.assertFalse(self.menu.snapshot()['can_start'])
        self.assertFalse(self.menu.snapshot()['can_stop'])
        with self.assertRaisesRegex(RuntimeError, 'already held'):
            self.menu.start(approval)

    def test_disabling_approval_preserves_stop_for_the_menu_owned_session(self):
        receipt = '1' * 32
        approval = self.approve()
        with patch('teammate_menu.subprocess.Popen') as spawn:
            spawn.return_value.pid = 42
            self.menu.start(approval)
        self.menu.status_file.write_text(json.dumps({'pid': 42, 'status': 'ready', 'run': receipt, 'owner': self.config['owner'],
                                                    'owner_uuid': self.config['owner_uuid']}))
        self.menu.approval.unlink()
        view = self.menu.snapshot()
        self.assertFalse(view['can_start'])
        self.assertTrue(view['can_stop'])
        with patch('teammate_menu.subprocess.run') as run:
            self.menu.stop(receipt)
            self.assertEqual(run.call_args.args[0][-4:], ['teammate', 'stop', '--run', receipt])
        self.menu.status_file.write_text(json.dumps({'pid': 42, 'status': 'stopped'}))
        self.assertIsNone(self.menu.snapshot())

    def test_confirmed_approval_rejects_replaced_asset_at_same_path(self):
        for asset in ('helper', 'addon'):
            with self.subTest(asset=asset):
                approval = self.approve()
                path = Path(self.config[asset])
                initial = path.read_bytes()
                path.write_bytes(b'replacement')
                with patch('teammate_menu.subprocess.Popen') as spawn:
                    with self.assertRaisesRegex(RuntimeError, 'approval changed'):
                        self.menu.start(approval)
                    spawn.assert_not_called()
                path.write_bytes(initial)

    def test_stale_stop_cannot_reach_a_different_run_with_same_owner(self):
        self.approve()
        old, current = ('1' * 32, '2' * 32)
        state = {'pid': 42, 'status': 'ready', 'run': old, 'owner': self.config['owner'], 'owner_uuid': self.config['owner_uuid']}
        self.menu.status_file.write_text(json.dumps(state))
        displayed = self.menu.snapshot()['run']
        self.menu.status_file.write_text(json.dumps({**state, 'pid': 43, 'run': current}))
        with patch('teammate_menu.subprocess.run') as stop:
            with self.assertRaisesRegex(RuntimeError, 'run changed'):
                self.menu.stop(displayed)
            stop.assert_not_called()
            self.menu.stop(current)
            self.assertEqual(stop.call_args.args[0][-2:], ['--run', current])

    def test_watch_observation_requires_explicit_separate_approval(self):
        without_observation = self.approve()
        self.assertFalse(self.menu.snapshot()['observe'])
        self.config['observe'] = True
        approved = self.approve()
        self.assertTrue(self.menu.snapshot()['observe'])
        with patch('teammate_menu.subprocess.Popen') as spawn:
            with self.assertRaisesRegex(RuntimeError, 'approval changed'):
                self.menu.start(without_observation)
            spawn.assert_not_called()
            spawn.return_value.pid = 42
            self.menu.start(approved)
            self.assertEqual(spawn.call_args.args[0][-1], '--observe')

    def test_supervision_is_explicit_in_confirmation_and_start(self):
        previous = self.approve()
        self.assertFalse(self.menu.snapshot()['supervised'])
        self.config.update(supervise=True, lumber=False, admission_seconds=360)
        approval = self.approve()
        view = self.menu.snapshot()
        self.assertTrue(view['supervised'])
        self.assertTrue(view['lumber'])
        self.assertTrue(view['observe'])
        self.assertFalse(view['can_demo'])
        self.assertIn('scripted owner', view['join_requirement'])
        with patch('teammate_menu.subprocess.Popen') as spawn:
            with self.assertRaisesRegex(RuntimeError, 'approval changed'):
                self.menu.start(previous)
            spawn.assert_not_called()
            spawn.return_value.pid = 42
            self.menu.start(approval)
            self.assertEqual(spawn.call_args.args[0][-3:], ['--admission-seconds', '360', '--supervise'])

        self.config['owner'] = 'AnotherTestOwner'
        self.menu.approval.write_text(json.dumps(self.config))
        self.assertIn('fixed offline PoppyGuest demo profile', self.menu.snapshot()['detail'])

    def ready_demo(self):
        self.config['supervise'] = True
        approval = self.approve()
        with patch('teammate_menu.subprocess.Popen') as spawn:
            spawn.return_value.pid = 42
            self.menu.start(approval)
        run = '3' * 32
        evidence = self.menu.status_file.parent / run
        evidence.mkdir()
        self.menu.status_file.write_text(json.dumps({'pid': 42, 'status': 'ready', 'run': run,
            'owner': self.config['owner'], 'owner_uuid': self.config['owner_uuid'], 'supervised': True,
            'watcher': 'running', 'evidence': str(evidence.resolve())}))
        return run, evidence

    def test_demo_joins_only_the_ready_menu_owned_run_and_saves_qa_receipt(self):
        run, evidence = self.ready_demo()
        self.assertTrue(self.menu.snapshot()['can_demo'])
        client = {'role': 'watcher-supervised-owner', 'world': 'Headless teammate lumber session', 'route': 'loopback NetherNet'}
        answer = {'run': run, 'role': client['role'], 'client': client}
        with patch('teammate_menu.subprocess.run') as join:
            with self.assertRaisesRegex(RuntimeError, 'run changed'):
                self.menu.run_demo('4' * 32)
            join.assert_not_called()
            join.return_value.stdout = json.dumps(answer)
            result = self.menu.run_demo(run)
            self.assertEqual(join.call_args.args[0][-6:], ['teammate', 'guest', '--run', run, '--role', client['role']])
            self.assertEqual(result, json.loads((evidence / 'menu-demo.json').read_text()))
            self.assertEqual(result['mode'], 'isolated QA demo')
            self.assertEqual(result['status'], 'finished')
            with self.assertRaisesRegex(RuntimeError, 'not ready'):
                self.menu.run_demo(run)
            join.assert_called_once()
        self.assertEqual(self.menu.snapshot()['demo_status'], 'Scripted owner demo finished')
        self.assertTrue(self.menu.snapshot()['can_stop'])

    def test_demo_requires_unchanged_approval_and_a_running_watcher(self):
        run, evidence = self.ready_demo()
        ready = json.loads(self.menu.status_file.read_text())
        self.menu.status_file.write_text(json.dumps({**ready, 'watcher': 'starting'}))
        self.assertFalse(self.menu.snapshot()['can_demo'])
        self.menu.status_file.write_text(json.dumps(ready))
        self.menu.approval.unlink()
        with patch('teammate_menu.subprocess.run') as process:
            with self.assertRaisesRegex(RuntimeError, 'not ready'):
                self.menu.run_demo(run)
            process.assert_not_called()
            self.menu.stop(run)
            self.assertEqual(process.call_args.args[0][-4:], ['teammate', 'stop', '--run', run])
        self.assertFalse((evidence / 'menu-demo.json').exists())

    def test_stop_stays_available_while_the_scripted_owner_is_running(self):
        run, evidence = self.ready_demo()

        def process(command, **_):
            if 'guest' in command:
                self.assertEqual(self.menu.snapshot()['demo_status'], 'Scripted owner demo is running')
                self.assertFalse(self.menu.snapshot()['can_demo'])
                self.menu.stop(run)
                raise CalledProcessError(1, command, stderr='The private job stopped')
            self.assertEqual(command[-4:], ['teammate', 'stop', '--run', run])

        with patch('teammate_menu.subprocess.run', side_effect=process) as start:
            with self.assertRaisesRegex(RuntimeError, 'could not finish'):
                self.menu.run_demo(run)
            self.assertEqual(start.call_count, 2)
        receipt = json.loads((evidence / 'menu-demo.json').read_text())
        self.assertEqual(receipt['status'], 'failed')
        self.assertEqual(receipt['reason'], 'The private job stopped')

if __name__ == "__main__":
    unittest.main()
