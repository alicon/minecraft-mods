import json
from pathlib import Path
import struct
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import zlib

from realm_smoke import (
    Blocked, Smoke, contains, has_quit, has_realm_play, has_tabs, local_worlds, matches_smoke_world,
    matches_world, player_died, preflight, publish_live, wait_for_controller,
)
from switch_checkpoint import publish
from switch_rig import packet


class ControllerReports(unittest.TestCase):
    @patch("realm_smoke.time.sleep")
    @patch("realm_smoke.controller_status")
    def test_preflight_retries_a_slow_status_read(self, status, sleep):
        status.side_effect = [TimeoutError("slow read"), {"wifi_connected": True}]
        preflight("esp.local")
        self.assertEqual(status.call_count, 2)
        sleep.assert_called_once()

    @patch("realm_smoke.controller_status", return_value={"wifi_connected": True, "controller_client_connected": True})
    def test_preflight_does_not_retry_a_confirmed_busy_controller(self, status):
        with self.assertRaisesRegex(Blocked, "already serving"):
            preflight("esp.local")
        status.assert_called_once_with("esp.local")

    @patch("realm_smoke.time.sleep")
    @patch("realm_smoke.controller_status")
    def test_wait_retries_status_errors_and_requires_secondary_handshake(self, status, sleep):
        connected = {"controller_slot_2_connected": True, "usb_connected": True,
                     "usb_reports_per_second": 125}
        status.side_effect = [TimeoutError(), connected,
                              dict(connected, dual_usb_secondary_report_mode_30=True)]
        wait_for_controller("esp.local")
        self.assertEqual(status.call_count, 3)
        self.assertEqual(sleep.call_count, 2)

    def test_move_jump_and_use_are_delivered_in_one_report(self):
        data = packet(9, 10, 11, 2, ("forward", "a", "use"))
        self.assertEqual(len(data), 64)
        self.assertEqual(struct.unpack_from("<H", data, 10)[0], 0x100)
        self.assertEqual(struct.unpack_from("<IhhhhHHB", data, 24),
                         (1, 0, -22000, 0, 0, 65535, 0, 8))
        self.assertEqual(struct.unpack_from("<I", data, 60)[0], zlib.crc32(data[:60]))

    def test_disconnect_targets_only_the_claimed_controller(self):
        self.assertEqual(struct.unpack_from("<H", packet(0, 0, 0, 1, disconnect=True), 10)[0], 2)
        self.assertEqual(struct.unpack_from("<H", packet(0, 0, 0, 2, disconnect=True), 10)[0], 0x102)

    def test_conflicting_sticks_or_hats_are_rejected(self):
        with self.assertRaises(ValueError):
            packet(0, 0, 0, 2, ("forward", "back"))
        with self.assertRaises(ValueError):
            packet(0, 0, 0, 2, ("left", "right"))


class RealmTargets(unittest.TestCase):
    def test_live_receipt_distinguishes_loading_hud_and_host_disconnect(self):
        with tempfile.TemporaryDirectory() as scratch:
            directory = Path(scratch)
            frame = directory/"capture.jpg"
            frame.touch()
            receipt = directory/"live.json"
            report = {"platform":"Nintendo Switch", "status":"running", "scenario":"Fresh Survival"}
            for observation, name, screen in (
                ("joining","a","Connecting to multiplayer game"),
                ("in_game","frame","Drop\nInventory\nCrafting"),
                ("play","y-@0.20","All recipes\nInventory"),
                ("disconnected","frame","Disconnected fron host"),
                ("dead","player-died","You Died\nRespawn"),
            ):
                report["steps"] = [{"name":name,"screen":screen,"image":frame.name}]
                publish_live(directory,report,4321,receipt)
                evidence = json.loads(receipt.read_text())
                self.assertEqual(evidence["observation"],observation)
                self.assertEqual(evidence["observed_at"],frame.stat().st_mtime)
                self.assertEqual(evidence["pid"],4321)
                self.assertNotIn("screen",evidence)

    @patch("realm_smoke.time.sleep")
    def test_restore_minecraft_player_assignment_before_returning_hud(self, _sleep):
        prompt = "Game controller required\nEach player requires a Pro Controller"
        grip = "Press L + R on the controller\nPress A when you're ready"
        hud = "Position: -10, 72, 16\nInventory\nCrafting"
        with tempfile.TemporaryDirectory() as scratch:
            control = Mock()
            smoke = Smoke(SimpleNamespace(), control, Mock(), Path(scratch), None,
                          {"steps": [], "started": 0})
            smoke.screen = Mock(side_effect=[prompt, "", grip, hud])
            self.assertEqual(smoke.gameplay_screen(), hud)
            self.assertEqual([call.args for call in control.press.call_args_list],
                             [("a",), ("l", "r"), ("a",)])
            self.assertEqual([step["name"] for step in smoke.report["steps"]],
                             ["controller-reassignment", "controller-reassigned"])

    def test_navigation_labels_tolerate_single_glyphs(self):
        self.assertTrue(has_tabs("Norlds (14)\nReains\nServers"))
        self.assertTrue(has_quit("Save 4 Quif"))
        self.assertTrue(has_quit("Save & Dult"))
        self.assertFalse(contains("Save 4 Duif", "Save 4 Quit"))
        self.assertFalse(has_tabs("Worlds\nRealms\nAccount"))
        self.assertFalse(has_realm_play("PLAY\nRealm Hub"))
        self.assertTrue(has_realm_play("PLAY\nRealm Hub\nPLAY"))
        self.assertTrue(player_died("YOU DIED!\nPlayer was blown up by Creeper\nRESPAWN"))
        self.assertFalse(player_died("Set Respawn Point"))
        self.assertTrue(local_worlds("PLAY\nWorlds (17)\nRealms\nServers\nSurvival LAN world"))
        self.assertFalse(local_worlds("PLAY\nWorlds (17)\nRealms\nServers\nJoin Realm"))

    def test_switch_overlay_is_cancelled_before_returning_the_game_prompt(self):
        underlying = "Game controller required\nEach player requires a Pro Controller\nOK"
        overlay = underlying + "\nSleep Mode\nAirplane Mode\nBack"
        with tempfile.TemporaryDirectory() as scratch:
            control, capture = Mock(), Mock()
            recognize = Mock(side_effect=[overlay, underlying])
            smoke = Smoke(SimpleNamespace(), control, capture, Path(scratch), recognize, {})
            self.assertEqual(smoke.screen(), underlying)
            control.press.assert_called_once_with("b")
            self.assertEqual(capture.frame.call_count, 2)

    def test_mutating_fixture_needs_exact_world_identity(self):
        expected = "Mushroom Switch Test 0.1.13"
        for screen in ("Mushroom Switch Test 0.1.15", "Mushroom Switch Test 8.1.13",
                       "Old Mushroom Switch Test 0.1.13"):
            self.assertFalse(matches_world(screen, expected))
        self.assertTrue(matches_world("Mushroom\n" + expected + "\nRealm Hub", expected))

    def test_read_only_ocr_tolerates_label_glyphs_but_requires_the_version(self):
        expected = "Mushroom Switch Test 0.1.13"
        self.assertTrue(matches_smoke_world("Mushroon Suitoh Test 0.1.13", expected))
        self.assertFalse(matches_smoke_world("Mushroon Suitoh Test 0.1.15", expected))

    def test_failed_target_guard_never_presses_the_realm_play_button(self):
        args = SimpleNamespace(world="Disposable World", realm="Mushroom", disposable=True, world_ocr=[])
        with tempfile.TemporaryDirectory() as scratch:
            control = Mock()
            smoke = Smoke(args, control, Mock(), Path(scratch), Mock(), {})
            smoke.wait = Mock(side_effect=Blocked("wrong active world"))
            with self.assertRaises(Blocked):
                smoke.enter("Worlds\nRealms\nServers", 1)
        self.assertEqual([call.args for call in control.press.call_args_list], [("left",), ("left",), ("right",), ("a",)])


class HourlyEvidence(unittest.TestCase):
    def test_staged_report_keeps_observations_and_excludes_profile_and_ocr(self):
        with tempfile.TemporaryDirectory() as scratch:
            report = Path(scratch) / "report.json"
            report.write_text(json.dumps({
                "platform": "Nintendo Switch", "route": "Realms", "input": "controller",
                "world": "Disposable Guide", "account": "local-profile",
                "observed_client_version": "26.62", "status": "passed",
                "disposable": True, "expected_guide_text": "Paws earned",
                "steps": [{"name": "field-guide-opened-1", "screen": "local-profile"}],
            }))
            checkpoint = Path(scratch) / "switch-checkpoint.json"
            publish(report, checkpoint)
            text = checkpoint.read_text()
            result = json.loads(text)
            self.assertEqual(result["scenario"], "staged Field Guide")
            self.assertEqual(result["client_version"], "26.62")
            self.assertEqual(result["observations"], ["field-guide-opened-1"])
            self.assertIsNone(result["campaign_progress"])
            self.assertNotIn("local-profile", text)


if __name__ == "__main__":
    unittest.main()
