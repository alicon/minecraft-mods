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

    @patch("rig_probe.wait_for_controller")
    def test_unfocused_switch_home_resumes_only_the_verified_minecraft_tile(self, handshake):
        unfocused = "PINECHNET\nPlaying\nCB\nONLINE\nMINECRAFT\n-DUNGEONS\n6:12 PM =\nSTARDEW\nVALLEY"
        focused = "Minecraft for Nintendo Switch\nClose Software"
        worlds = "Play\nWorlds\nCreate new world"
        with tempfile.TemporaryDirectory() as folder:
            probe = self.make_probe(folder)
            probe.args.controller_host = "esp.local"
            probe.record = Mock()
            probe.screen = Mock(side_effect=[unfocused, focused, worlds])
            self.assertEqual(probe.observable_console(), unfocused)
            self.assertEqual(probe.recover(unfocused), worlds)
            self.assertEqual([item.args for item in probe.control.press.call_args_list],
                             [("up",), ("a",)])
            handshake.assert_called_once_with("esp.local")

    @patch("rig_probe.wait_for_controller")
    def test_focused_switch_home_waits_for_controller_before_continuing(self, handshake):
        focused = "Minecraft for Nintendo Switch\nClose Software"
        worlds = "Play\nWorlds\nCreate new world"
        events = []
        with tempfile.TemporaryDirectory() as folder:
            probe = self.make_probe(folder)
            probe.args.controller_host = "esp.local"
            probe.record = Mock()
            handshake.side_effect = lambda host, stable_samples=1: events.append(("wait", host, stable_samples))
            probe.control.press.side_effect = lambda *args, **_kwargs: events.append(("press", args))
            probe.screen = Mock(return_value=worlds)
            self.assertEqual(probe.recover(focused), worlds)
            self.assertEqual(events, [
                ("wait", "esp.local", 3),
                ("press", ("a",)),
            ])

    @patch("rig_probe.time.sleep")
    def test_splitter_warmup_black_and_no_signal_waits_without_sending_home(self, _sleep):
        worlds = "Play\nWorlds\nCreate new world"
        with tempfile.TemporaryDirectory() as folder:
            probe = self.make_probe(folder)
            probe.black = True
            probe.record = Mock()
            frames = [
                (True, ""),
                (True, ""),
                (False, "无信号\nNo Signal"),
                (False, worlds),
            ]
            def next_screen():
                probe.black, text = frames.pop(0)
                return text
            probe.screen = Mock(side_effect=next_screen)
            self.assertEqual(probe.recover(""), worlds)
            probe.control.press.assert_not_called()

    @patch("rig_probe.wait_for_controller")
    def test_all_software_home_steps_left_through_software_row_to_minecraft(self, handshake):
        all_software = "9:05 PM\nAll Software\nOK"
        other_game = "9:07PM\nDonkey Kong Country Returns HD\nOptions\nStart"
        focused = "Minecraft for Nintendo Switch\nClose Software"
        worlds = "Play\nWorlds\nCreate new world"
        with tempfile.TemporaryDirectory() as folder:
            probe = self.make_probe(folder)
            probe.args.controller_host = "esp.local"
            probe.record = Mock()
            probe.screen = Mock(side_effect=[other_game, focused, worlds])
            self.assertEqual(probe.recover(all_software), worlds)
            self.assertEqual([item.args for item in probe.control.press.call_args_list],
                             [("left",), ("left",), ("a",)])
            handshake.assert_called_once_with("esp.local")

    @patch("rig_probe.wait_for_controller")
    def test_controller_prompt_waits_for_handshake_before_reassignment(self, handshake):
        controller = "Game controller required\nEach player requires a Pro Controller"
        worlds = "Play\nWorlds\nCreate new world"
        events = []
        with tempfile.TemporaryDirectory() as folder:
            probe = self.make_probe(folder)
            probe.args.controller_host = "esp.local"
            handshake.side_effect = lambda host, stable_samples=1: events.append(("wait", host, stable_samples))
            probe.recover_controller = Mock(side_effect=lambda screen: (events.append(("recover", screen)), worlds)[1])
            self.assertEqual(probe.recover(controller), worlds)
            self.assertEqual(events, [
                ("wait", "esp.local", 3),
                ("recover", controller),
            ])

    @patch("rig_probe.wait_for_controller")
    def test_home_recovery_does_not_open_another_game(self, _handshake):
        unfocused = "Nintendo Switch Online\nSystem Settings\n19:04"
        with tempfile.TemporaryDirectory() as folder:
            probe = self.make_probe(folder)
            probe.args.controller_host = "esp.local"
            probe.record = Mock()
            probe.screen = Mock(return_value=unfocused)
            with self.assertRaisesRegex(Blocked, "focus the Minecraft tile"):
                probe.recover(unfocused)
            self.assertEqual([item.args for item in probe.control.press.call_args_list],
                             [("up",)] + [("left",)] * 7)

    @patch("rig_probe.wait_for_controller")
    def test_home_software_row_can_move_directly_to_the_closed_minecraft_tile(self, _handshake):
        other_tile = "Nintendo Switch Online\nMinecraft Dungeons\nOptions\nStart\n19:04"
        closed = "Minecraft for Nintendo Switch\nStart"
        with tempfile.TemporaryDirectory() as folder:
            probe = self.make_probe(folder)
            probe.args.controller_host = "esp.local"
            probe.record = Mock()
            probe.screen = Mock(return_value=closed)
            self.assertEqual(probe.recover(other_tile), closed)
            probe.control.press.assert_called_once_with("left")

    @patch("rig_probe.time.sleep")
    def test_heartbeat_tolerates_a_missed_sample_and_rejects_three(self, _sleep):
        with tempfile.TemporaryDirectory() as folder:
            probe = self.make_probe(folder)
            probe.args.seconds = 0
            probe.observable_console = Mock(return_value="Minecraft")
            probe.recover = Mock(return_value="Minecraft")
            probe.prove_input = Mock()
            probe.observe_menu = Mock(return_value="Play\nWorlds\nCreate new world")
            probe.observe_usb = Mock(side_effect=[False, True])
            probe.record = Mock()
            probe.run()
            self.assertEqual(probe.record.call_args.args[0], "heartbeat-complete")
            probe.observe_usb = Mock(return_value=False)
            with self.assertRaisesRegex(Blocked, "three consecutive"):
                probe.run()
            self.assertEqual(probe.observe_usb.call_count, 3)

    @patch("rig_probe.wait_for_controller")
    def test_input_proof_retries_when_assignment_lands_after_the_menu_frame(self, handshake):
        menu = "Play\nWorlds\nCreate new world"
        controller = "Game controller required\nEach player requires a Pro Controller"
        home = "Minecraft for Nintendo Switch\nClose Software"
        with tempfile.TemporaryDirectory() as folder:
            probe = self.make_probe(folder)
            probe.args.controller_host = "esp.local"
            probe.observable_console = Mock(side_effect=[menu, controller])
            probe.recover = Mock(return_value=menu)
            probe.until_visible = Mock(side_effect=[controller, home])
            probe.record = Mock()
            probe.prove_input()
            self.assertEqual(handshake.call_count, 2)
            self.assertEqual(probe.recover.call_args_list[1].args, (controller,))
            self.assertTrue(probe.proved_input)


if __name__ == "__main__":
    unittest.main()
