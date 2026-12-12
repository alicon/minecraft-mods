from pathlib import Path
import plistlib
from subprocess import CompletedProcess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from menu import QA_JOB, WEB_JOBS, WebServices, qa_loop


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


if __name__ == "__main__":
    unittest.main()
