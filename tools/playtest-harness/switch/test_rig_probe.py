import tempfile
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from realm_smoke import Blocked, classify_screen
from rig_probe import RigProbe, usb_ready


class DockRecovery(unittest.TestCase):
    def make_probe(self, folder):
        return RigProbe(SimpleNamespace(report_dir=Path(folder)), Mock(), Mock(), Mock(), {})

    @patch("rig_probe.time.sleep")
    def test_black_hdmi_recovery_sends_at_most_two_home_presses(self, _sleep):
        with tempfile.TemporaryDirectory() as folder:
            probe = self.make_probe(folder)
            probe.black = True
            probe.screen = Mock(return_value="")
            probe.record = Mock()
            with self.assertRaisesRegex(Blocked, "remained black"):
                probe.recover("")
            self.assertEqual([item.args for item in probe.control.press.call_args_list],
                             [("home",), ("home",)])
            self.assertEqual(probe.record.call_args.args[0], "hdmi-black-after-home")

    def test_unrecognized_lit_frame_recovery_sends_no_input(self):
        with tempfile.TemporaryDirectory() as folder:
            probe = self.make_probe(folder)
            self.assertEqual(probe.recover(""), "")
            probe.control.press.assert_not_called()

    def test_home_menu_and_usb_ack_are_not_gameplay(self):
        self.assertEqual(classify_screen("Minecraft for Nintendo Switch\nClose Software"), "home")
        self.assertFalse(usb_ready({"usb_connected": True, "controller_slot_2_connected": True}))
        self.assertTrue(usb_ready({
            "usb_connected": True, "controller_slot_2_connected": True,
            "dual_usb_secondary_report_mode_30": True, "usb_reports_per_second": 124,
        }))


if __name__ == "__main__":
    unittest.main()
