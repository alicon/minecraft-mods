import fcntl
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

from PIL import Image, ImageDraw

from lane_lan import focused_causeway, starting_bank
from lane_scenarios import assert_idle, back_to_menu_focused, coordinates
from lane_supervisor import advance, scheduled_tick, select_scenario, tick
from local_smoke import LocalSmoke
from realm_smoke import Blocked


LOCAL = {"id": "local"}
CAUSEWAY = {"id": "causeway"}
MENU = "Play\nWorlds\nCreate new world"


class SwitchSupervisor(unittest.TestCase):
    def test_blocked_case_does_not_delay_the_next_disposable_case(self):
        failed = {"run": "a", "status": "blocked", "reason": "The LAN fixture is unavailable"}
        state = advance({}, 1, CAUSEWAY, failed, 100)
        self.assertEqual(select_scenario([LOCAL, CAUSEWAY], state, 101), (0, LOCAL))
        self.assertIsNone(select_scenario([CAUSEWAY], state, 129))
        self.assertEqual(select_scenario([CAUSEWAY], state, 130), (0, CAUSEWAY))
        self.assertEqual(state["outcomes"]["causeway"]["reason"], failed["reason"])

    def test_retries_are_bounded_and_success_clears_backoff(self):
        state = {"outcomes": {"causeway": {"failures": 50}}}
        report = {"run": "a", "status": "failed", "reason": "Original dog stayed behind"}
        advance(state, 0, CAUSEWAY, report, 100)
        self.assertEqual(state["outcomes"]["causeway"]["retry_at"], 1000)
        advance(state, 0, CAUSEWAY, {**report, "status": "passed"}, 125)
        self.assertEqual(state["outcomes"]["causeway"]["failures"], 0)
        self.assertEqual(state["outcomes"]["causeway"]["retry_at"], 125)

    def test_second_supervisor_does_not_enter_active_tick(self):
        with tempfile.TemporaryDirectory() as folder:
            lock = Path(folder) / "supervisor.lock"
            with lock.open("a") as active:
                fcntl.flock(active, fcntl.LOCK_EX)
                with scheduled_tick(lock) as acquired:
                    self.assertFalse(acquired)
            with scheduled_tick(lock) as acquired:
                self.assertTrue(acquired)

    @patch("lane_supervisor.rig_lock")
    def test_operator_pause_happens_before_hardware_claim(self, lock):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "paused").touch()
            tick({}, root)
            lock.assert_not_called()
            self.assertIn('"status": "held"', (root / "status.json").read_text())
            self.assertFalse((root / "rotation.json").exists())

    @patch("local_smoke.time.monotonic", side_effect=[0, 1, 6, 7, 8])
    @patch("local_smoke.time.sleep")
    def test_select_retries_only_after_confirming_the_same_focused_row(self, _sleep, _time):
        runner = Mock()
        runner.gameplay_screen.side_effect = [MENU, "Loading..."]
        runner.worlds_screen.side_effect = [True, False]
        focused = Mock(return_value=True)
        LocalSmoke.activate_world(runner, focused, Mock())
        self.assertEqual(runner.control.press.call_count, 2)
        focused.assert_called_once()

    @patch("local_smoke.time.monotonic", side_effect=[0, 1, 6])
    @patch("local_smoke.time.sleep")
    def test_select_never_retries_on_changed_focus(self, _sleep, _time):
        runner = Mock()
        runner.gameplay_screen.return_value = MENU
        runner.worlds_screen.return_value = True
        with self.assertRaisesRegex(Blocked, "selection changed"):
            LocalSmoke.activate_world(runner, lambda: False, Mock())
        runner.control.press.assert_called_once_with("a", duration=.27)

    @patch("lane_scenarios.time.monotonic", side_effect=range(30))
    @patch("lane_scenarios.time.sleep")
    def test_idle_returns_to_menu_from_expired_host_dialog(self, _sleep, _clock):
        dialog = ("Disconnected from host.\nThe world you're connecting to is no longer active.\n"
                  "Back to menu\nReconnect")
        runner = Mock()
        runner.observable_console.return_value = dialog
        runner.recover.return_value = dialog
        runner.worlds_screen.side_effect = lambda screen: screen == MENU
        runner.screen.side_effect = lambda: MENU if runner.control.press.called else dialog
        with patch("lane_scenarios.back_to_menu_focused", return_value=True):
            self.assertEqual(assert_idle(runner), MENU)
        runner.control.press.assert_called_once_with("a", duration=.30)

    def test_disconnect_back_button_must_have_the_left_focus_outline(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "frame.png"
            frame = Image.new("RGB", (1280, 720))
            drawing = ImageDraw.Draw(frame)
            drawing.rectangle((484, 466, 799, 536), outline="white", width=2)
            frame.save(path)
            self.assertFalse(back_to_menu_focused(path))
            drawing.rectangle((152, 466, 470, 536), outline="white", width=2)
            frame.save(path)
            self.assertTrue(back_to_menu_focused(path))

    def test_native_coordinates_include_negative_values_and_known_ocr_variant(self):
        self.assertEqual(coordinates("Fosition: -29. 111, 268"), (-29, 111, 268))
        self.assertIsNone(coordinates("Press X to open inventory"))

    def test_causeway_requires_full_width_focus_and_companion_identity(self):
        with tempfile.TemporaryDirectory() as folder:
            runner = Mock()
            runner.current = Path(folder) / "frame.png"
            crop = Path(folder) / "crop.png"
            frame = Image.new("RGB", (1280, 720))
            draw = ImageDraw.Draw(frame)
            draw.rectangle((26, 222, 1138, 349), outline="white", width=3)
            frame.save(runner.current)
            self.assertFalse(focused_causeway(runner, crop))
            runner.read_detail.assert_not_called()

            draw.rectangle((26, 222, 1258, 349), outline="white", width=3)
            frame.save(runner.current)
            runner.read_detail.return_value = {"lines": ["Mushroom Suitch Expedition QA", "Dad's world"]}
            self.assertFalse(focused_causeway(runner, crop))
            runner.read_detail.return_value = {"lines": ["Mushroom Suitch Expedition QA",
                                                         "Mushroom Suitch Expedition Of (companion's world"]}
            self.assertTrue(focused_causeway(runner, crop))

    def test_worlds_tab_stays_verifiable_when_create_button_scrolls_out(self):
        with tempfile.TemporaryDirectory() as folder:
            runner = Mock()
            runner.current = Path(folder) / "frame.png"
            screen = "Play\nWorlds (16)\nRealms\nServers\nTest copy"
            frame = Image.new("RGB", (1280, 720))
            draw = ImageDraw.Draw(frame)
            draw.line((604, 135, 665, 135), fill="white")
            frame.save(runner.current)
            self.assertFalse(LocalSmoke.worlds_screen(runner, screen))
            draw.line((200, 135, 264, 135), fill="white")
            frame.save(runner.current)
            self.assertTrue(LocalSmoke.worlds_screen(runner, screen))

    def test_causeway_validates_start_geometry_for_fresh_and_reopened_worlds(self):
        state = {"position": {"x": 15.5, "z": 268.5}, "rotation": {"y": -90},
                 "dog": "-8589934590", "playerDry": True, "dogDry": True}
        self.assertEqual(starting_bank(state), "west")
        state["position"]["x"] = 29.53
        self.assertEqual(starting_bank(state), "east")
        state["position"]["x"] = 250
        with self.assertRaisesRegex(Blocked, "outside its known banks"):
            starting_bank(state)

    def test_lan_server_only_accepts_the_scheduler_run_id_shape(self):
        script = Path(__file__).with_name("lane_server.sh")
        with tempfile.TemporaryDirectory() as folder:
            genuine = "supervised-causeway-20261201T214153970833Z"
            for run, expected in ((genuine, "Missing the reviewed causeway template"),
                                  (genuine + "/../../", "Expected a generated disposable causeway run ID")):
                env = {**os.environ, "HOME": folder, "SSH_ORIGINAL_COMMAND": run}
                result = subprocess.run(["bash", str(script)], capture_output=True, env=env, text=True, timeout=4)
                self.assertEqual(result.returncode, 2)
                self.assertIn(expected, result.stderr)


if __name__ == "__main__":
    unittest.main()
