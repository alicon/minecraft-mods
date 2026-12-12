import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location('session', Path(__file__).with_name('session.py'))
session = importlib.util.module_from_spec(spec)
spec.loader.exec_module(session)


class OneChiefOfStaffTest(unittest.TestCase):
    def test_a_second_wrapper_cannot_take_the_seat_until_the_first_lets_go(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(session, 'HERE', Path(folder)):
            first = session.hold_the_seat()
            self.assertIsNotNone(first)
            self.assertIsNone(session.hold_the_seat())
            first.close()
            again = session.hold_the_seat()
            self.assertIsNotNone(again)
            again.close()

    def test_the_second_wrapper_exits_without_launching_claude(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(session, 'HERE', Path(folder)), \
                mock.patch('subprocess.call') as launch:
            first = session.hold_the_seat()
            self.assertEqual(session.main(), 0)
            launch.assert_not_called()
            first.close()

    def test_persistent_astra_chief_passes_both_settings_to_codex(self):
        command = session.command({'Harness': 'Codex', 'Codex Model': 'gpt-6.3-astra',
                                   'Codex Effort': 'persistent'}, 'Follow charter.')
        self.assertEqual(command[:-1], [str(session.CODEX), '--model', 'gpt-6.3-astra',
                                       '-c', 'model_reasoning_effort="persistent"'])
        self.assertIn('Follow charter.', command[-1])

    def test_antigravity_command_builds_fresh_and_resumed_invocations(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(session, 'HERE', Path(folder)), \
                mock.patch.object(session, 'AGY', Path('/bin/agy')):
            fresh = session.command(
                {'Harness': 'Antigravity', 'Antigravity Model': 'gemini-4-neon', 'Antigravity Effort': 'high'},
                'Follow charter.',
            )
            self.assertEqual(fresh[:7], ['/bin/agy', '--model', 'gemini-4-neon', '--effort', 'high', '--mode', 'auto'])
            self.assertEqual(fresh[7], '--prompt-interactive')
            self.assertIn('Follow charter.', fresh[8])

            (Path(folder) / 'agy-started').write_text('1\n')
            resumed = session.command(
                {'Harness': 'Antigravity', 'Antigravity Model': 'gemini-pro-orchestrator-neon',
                 'Antigravity Effort': 'high'},
                'Follow charter.',
            )
            self.assertEqual(resumed, ['/bin/agy', '--model', 'gemini-pro-orchestrator-neon',
                                       '--mode', 'auto', '--continue'])


if __name__ == '__main__':
    unittest.main()
