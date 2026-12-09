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


if __name__ == '__main__':
    unittest.main()
