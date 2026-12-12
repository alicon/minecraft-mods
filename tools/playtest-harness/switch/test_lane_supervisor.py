from contextlib import contextmanager, nullcontext
import fcntl
import json
import math
import os
from pathlib import Path
from random import Random
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, call, patch

from PIL import Image, ImageDraw

from lane_companion import bring_rescue_supplies_home, aim_at_mushroom, check_feed, mushroom_angles, use_on_mushroom, verify_companion, verify_stay, walk
from lane_lan import (GameplayLanDisconnect, ServiceNotReady, StalledLanJoin, advertised_proxy, await_log,
                      companion_state, discovery_status, focused_causeway, join_companion_world, joined_lan,
                      lan_state_sampler, sample_causeway_start, select_causeway, starting_bank, wait_for_dog)
from lane_recovery import (
    RigBlocked, close_is_focused, dismiss_eshop_unavailable, expired_host, focused_previous_user,
    launch_minecraft, native_relaunch, resume_relaunch, select_previous_profile,
)
from lane_scenarios import assert_idle, back_to_menu_focused, coordinates, leave_owned, verify_local
from lane_supervisor import advance, scenario_digest, scheduled_tick, select_scenario, select_switch_rung, tick
from local_smoke import LocalSmoke, focused_world_crop, play_focused, quit_focused, realms_screen
from realm_smoke import Blocked, ScreenTimeout, Smoke, classify_screen, inventory_open, screen_reader
from retail_host import WINDOWS_QA_LEASE_WAIT


LOCAL = {"id": "local"}
CAUSEWAY = {"id": "causeway"}
MENU = "Play\nWorlds\nCreate new world"
EXPIRED = ("Disconnected from host.\nThe world you're connecting to is no longer active.\n"
           "Back to menu\nReconnect")
NETHERNET_DISCONNECT = (
    'Multiplayer Connection Failed\nYour client is having trouble establishing a connection to multiplayer services.'
    '\nSearch help.Minecraft.net for "NetherNet" for more information.'
    '\nBack to menu\nReconnect\nShow details\nBack to menu\nSelect'
)
GUARDIAN = ('An error has occurred.\nYou need to authenticate to Microsoft services.\n'
            'Search help.Minecraft.net for "Guardian" for more information.\n'
            'Back to menu\nShow details\nback to menu\nSelect')
KELP = ('Connection timed out.\nSearch help.Minecraft.net for "Kelp" for more information.\n'
        'Back to menu\nShow details\nback to menu\nSelect')
TERRACOTTA = ('Disconnected from Server\nThe connection to the host was lost.\n'
              'Search help.Minecraft.net for "Terracotta" for more information.\nBack to menu\nReconnect')
BOAT = ('An error has occurred.\nSearch help.Minecraft.net for "Boat" for more information.\n'
        'Back to menu\nShow details\nSelect')
ESHOP = ("MINECRAF\nError Code: 2622-1502\nSome Nintendo eShop services are currently\n"
         "unavailable.\nPlease try again later.\nClose\nDetails")
HOME_OPEN = "Minecraft for Nintendo Switch\nPlaying\nClose Software\nContinue"
CLOSE = "Close the software you are currently\nusing?\nCancel\nClose\n" + HOME_OPEN
HOME_CLOSED = "Minecraft for Nintendo Switch\nStart"
PICKER = "Who is using the software?\nOK"
INVENTORY = "2L\nZR\nAll recipes\nCrafting\nFiecipe Book\nExit"
MISREAD_INVENTORY = "Fiecipe Book\nEquipment\nCrafting\nB\nExit"
DEAD = "YOU DIED!\nRESPAWN\nGame menu"
CONTROLLER = "Game controller required\nEach player requires a Pro Controller"


class SwitchSupervisor(unittest.TestCase):
    def test_disconnected_windows_desktop_defers_retail_before_claiming_the_rig(self):
        retail = dict(id='retail-lead-rejoin', kind='retail-pair', scenario='Retail Bedrock')
        result = dict(run='test-retail', status='passed', reason='Verified test', scenario=retail['scenario'])
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            config = dict(scenarios=[retail], evidence=directory)
            with patch('lane_supervisor.windows_desktop_blocker', return_value='Windows desktop disconnected.'), \
                    patch('lane_supervisor.rig_lock', side_effect=nullcontext) as lock, \
                    patch('lane_supervisor.run_case', return_value=result) as run:
                tick(config, runtime)
            status = json.loads((runtime / 'status.json').read_text())
        run.assert_not_called()
        lock.assert_not_called()
        self.assertEqual(status['status'], 'deferred')
        self.assertEqual(status['reason'], 'Windows desktop disconnected.')

    def test_linux_boot_skips_the_windows_probe_and_dispatches_the_local_case(self):
        retail = dict(id='retail-lead-rejoin', kind='retail-pair', scenario='Retail Bedrock')
        local = dict(id='local', kind='local', scenario='Local Switch')
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            runtime = home / 'switch-supervisor'
            runtime.mkdir()
            config = home / 'dads-beast/pool-config.json'
            config.parent.mkdir()
            config.write_text('{"dads_beast_os":"linux"}')
            result = dict(run='test-local', status='passed', reason='Verified test', scenario=local['scenario'])
            with patch('lane_supervisor.windows_desktop_blocker') as probe, \
                    patch('lane_supervisor.rig_lock', side_effect=nullcontext), \
                    patch('lane_supervisor.run_case', return_value=result) as run:
                tick(dict(scenarios=[retail, local], evidence=directory), runtime)
            status = json.loads((runtime / 'status.json').read_text())
        probe.assert_not_called()
        self.assertEqual(run.call_args.args[1], local)
        self.assertEqual(status['windows_retail'], 'Windows is offline (booted on demand).')

    def test_disconnected_windows_preserves_queued_retail_job_and_runs_the_local_case(self):
        source = Path(__file__).resolve().parents[2] / 'mushroom-multiverse'
        with tempfile.TemporaryDirectory() as directory, patch.object(sys, 'path', [str(source), *sys.path]):
            import mission

            home = Path(directory)
            runtime = home / 'switch-supervisor'
            runtime.mkdir()
            retail = dict(id='retail-lead-rejoin', kind='retail-pair', scenario='Retail Bedrock')
            local = dict(id='local', kind='local', scenario='Local Switch')
            config = dict(scenarios=[retail, local], evidence=directory, mission_jobs=True)
            job = dict(request_id='test-retail-job', objective='Verify the player rejoin', platforms=['Switch · Bedrock'],
                       scenarios=[retail['id']], duration_seconds=3600, max_attempts=2, required_passes=1,
                       priority_seconds=900)
            mission.submit(home, job, 'test')
            result = dict(run='test-local', status='passed', reason='Verified test', scenario=local['scenario'])
            with patch('lane_supervisor.windows_desktop_blocker', return_value='Windows desktop disconnected.'), \
                    patch('lane_supervisor.rig_lock', side_effect=nullcontext), \
                    patch('lane_supervisor.run_case', return_value=result) as run:
                tick(config, runtime)
                observed = mission.inspect_job(home, job['request_id'])
                self.assertEqual(run.call_args.args[1], local)
                self.assertEqual(observed['state'], 'queued')
                self.assertEqual(observed['attempts'], [])

                mission.claim_attempt(home, 'Switch · Bedrock', {retail['id']: 60},
                                      lambda _: 'test-interrupted-retail', observed['created'])
                run.reset_mock()
                tick(dict(config, scenarios=[retail]), runtime)
                recovered = mission.inspect_job(home, job['request_id'])
            with patch('lane_supervisor.windows_desktop_blocker', return_value=WINDOWS_QA_LEASE_WAIT), \
                    patch('lane_supervisor.rig_lock', side_effect=nullcontext), \
                    patch('lane_supervisor.run_case', return_value=result) as held_run:
                tick(config, runtime)
                waiting = json.loads((runtime / 'status.json').read_text())
        run.assert_not_called()
        self.assertEqual(recovered['state'], 'queued')
        self.assertEqual([attempt['state'] for attempt in recovered['attempts']], ['interrupted'])
        held_run.assert_not_called()
        self.assertEqual(waiting['status'], 'deferred')

    def test_reviewed_fixture_revision_has_a_fresh_cooldown(self):
        case = {'id': 'retail-lead-rejoin', 'kind': 'retail-pair', 'retail_pair': {'invert_host_look_y': False}}
        state = {'outcomes': {case['id']: {'status': 'blocked', 'failures': 5, 'retry_at': 900,
                                         'tested_catalog_sha256': scenario_digest(case)}}}
        self.assertIsNone(select_scenario([case], state, 100))
        revised = dict(case, retail_pair={'invert_host_look_y': True})
        self.assertEqual(select_scenario([revised], state, 100), (0, revised))
        advance(state, 0, revised, {'run': 'test-retail-revision', 'status': 'blocked', 'reason': 'native check failed',
                                    'dispatch': {'catalog_sha256': scenario_digest(revised)}}, 100)
        self.assertEqual(state['outcomes'][case['id']]['failures'], 1)
        self.assertIsNone(select_scenario([revised], state, 101))

    def test_docked_disconnect_can_identify_the_quoted_minecraft_help_code(self):
        screen = ('Multiplayer Connection Failed\nYour cllent is having trouble sstablishing a connection '
                  'to nultiplayer servioes.\nSearch help Minecraftnet for "Door" for nore information.'
                  '\nBack to menu\nShow details')
        self.assertEqual(classify_screen(screen), "disconnected")
        for label in ('"Door"', 'Back to menu', 'Multiplayer Connection Failed', 'Show details'):
            with self.subTest(label=label):
                self.assertNotEqual(classify_screen(screen.replace(label, 'Unknown')), 'disconnected')

    def test_recovers_the_dock_dimmed_boat_disconnect_without_guessing_other_screens(self):
        partial = 'search help.\nBack to menu\ncor has occurred'
        self.assertEqual(classify_screen(partial), 'unverified')
        self.assertEqual(classify_screen(BOAT), 'disconnected')
        self.assertEqual(classify_screen(BOAT.replace('"Boat"', '"Bed"')), 'unverified')
        with tempfile.TemporaryDirectory() as directory:
            original = Path(directory) / 'latest.jpg'
            frame = Image.new('L', (1280, 720), 10)
            ImageDraw.Draw(frame).rectangle((300, 200, 980, 530), fill=76)
            frame.save(original)
            probe = LocalSmoke.__new__(LocalSmoke)
            probe.capture = Mock()
            probe.read_detail = Mock(side_effect=[
                {'lines': partial.splitlines(), 'black': False},
                {'lines': BOAT.splitlines(), 'black': False},
            ])
            self.assertEqual(probe.read_screen(original), BOAT)
            normalized = probe.read_detail.call_args.args[0]
            self.assertNotEqual(original, normalized)
            with Image.open(normalized) as contrast:
                self.assertEqual(contrast.getextrema()[1], 255)

            probe.read_detail.side_effect = [
                {'lines': partial.splitlines(), 'black': False},
                {'lines': MENU.splitlines(), 'black': False},
            ]
            self.assertEqual(probe.read_screen(original), partial)

    @patch("local_smoke.time.sleep")
    @patch("lane_lan.focused_causeway", return_value=True)
    @patch("lane_lan.assert_idle", return_value="Play\nSettings\nMarketplace\nDressing Room")
    def test_causeway_recovers_unfocused_play_and_a_missed_confirm(self, idle, _focused, _sleep):
        with tempfile.TemporaryDirectory() as directory:
            runner = LocalSmoke(Mock(report_dir=Path(directory)), Mock(), Mock(), Mock(), {})
            runner.record = Mock()
            runner.activate_world = Mock()
            frame = Image.new("RGB", (1280, 720))
            draw = ImageDraw.Draw(frame)
            draw.rectangle((420, 316, 858, 401), fill="lightgray")
            frame.save(runner.current)

            def observe():
                if runner.control.press.call_count >= 3:
                    return MENU
                draw.rectangle((420, 316, 858, 401), fill="black")
                draw.rectangle((496, 370, 785, 419), fill="green")
                frame.save(runner.current)
                return idle.return_value

            runner.gameplay_screen = observe
            with patch("local_smoke.time.monotonic", side_effect=range(100)):
                select_causeway(runner, Mock())
            self.assertEqual(runner.control.press.call_args_list, [call("up"), call("a"), call("a")])
            runner.activate_world.assert_called_once()

    @patch("local_smoke.time.sleep")
    def test_play_stops_at_first_button_and_waits_through_transition(self, _sleep):
        with tempfile.TemporaryDirectory() as directory:
            runner = LocalSmoke(Mock(report_dir=Path(directory)), Mock(), Mock(), Mock(), {})
            runner.record = Mock()
            frame = Image.new("RGB", (1280, 720))
            draw = ImageDraw.Draw(frame)
            draw.rectangle((445, 290, 837, 367), fill="lightgray")
            draw.rectangle((445, 377, 837, 450), fill="green")
            frame.save(runner.current)
            self.assertIs(play_focused(runner.current), False)
            draw.rectangle((445, 290, 837, 367), fill="green")
            frame.save(runner.current)
            title = "Play\nSettings\nDressing Room"
            runner.gameplay_screen = Mock(side_effect=[title, "", MENU])
            self.assertEqual(runner.select_worlds_tab(title + "\nSigning into Microsoft"), MENU)
            runner.control.press.assert_called_once_with("a")
            self.assertEqual(runner.gameplay_screen.call_count, 3)

    @patch("local_smoke.time.sleep")
    @patch("local_smoke.play_focused", side_effect=[True, False, True])
    def test_play_backs_out_of_settings_and_rechecks_focus(self, _focus, _sleep):
        runner = LocalSmoke(Mock(report_dir=Path(".")), Mock(), Mock(), Mock(), {})
        runner.record = Mock()
        title = "Play\nSettings\nDressing Room"
        settings = "Accessibility\nController\nSETTINGS\nTEXT TO SPEECH\nBack"
        runner.gameplay_screen = Mock(side_effect=["", settings, settings, title, title, MENU])
        self.assertEqual(runner.select_worlds_tab(title), MENU)
        self.assertEqual(runner.control.press.call_args_list,
                         [call("a"), call("b"), call("up"), call("a")])

    def test_worlds_tab_control_is_bounded_to_the_verified_play_menu(self):
        runner = Mock()
        runner.worlds_screen.return_value = False
        with self.assertRaisesRegex(Blocked, "did not return to Worlds"):
            LocalSmoke.select_worlds_tab(runner, "unrecognized screen")
        runner.control.press.assert_not_called()

    def test_eshop_dialog_requires_matching_code_and_buttons(self):
        self.assertEqual(classify_screen(ESHOP), "eshop_unavailable")
        for text in (ESHOP.replace("2622-1502", "2622-1503"), ESHOP.replace("Details", "")):
            self.assertEqual(classify_screen(text), "unverified")

    @patch("lane_recovery.wait_for_controller")
    @patch("lane_recovery.time.sleep")
    @patch("lane_recovery.raw_screen", side_effect=[
        "", ESHOP, "", "MINECRAFT", NETHERNET_DISCONNECT, ESHOP, NETHERNET_DISCONNECT,
    ])
    @patch("lane_scenarios.native_relaunch", return_value=MENU)
    def test_eshop_recovery_relaunches_if_back_to_menu_returns_to_the_modal(self, relaunch, *_):
        runner = Mock()
        runner.observable_console.return_value = ESHOP
        runner.recover.return_value = ESHOP
        runner.screen.return_value = ESHOP
        self.assertEqual(assert_idle(runner), MENU)
        self.assertEqual(runner.control.press.call_args_list, [
            call("b", duration=.27), call("b", duration=.30), call("b", duration=.27),
        ])
        runner.record.assert_has_calls([
            call("eshop-unavailable", ESHOP), call("eshop-dialog-dismissed", NETHERNET_DISCONNECT),
        ])
        relaunch.assert_called_once_with(runner, NETHERNET_DISCONNECT)

    @patch("lane_recovery.wait_for_controller")
    @patch("lane_recovery.wait_for_screen", return_value="")
    def test_eshop_recovery_never_presses_back_without_a_visible_dialog(self, *_):
        runner = Mock()
        with self.assertRaisesRegex(RigBlocked, "did not confirm"):
            dismiss_eshop_unavailable(runner)
        runner.control.press.assert_not_called()

    def test_new_gameplay_case_preempts_a_passing_recurring_check(self):
        feed = {"id": "companion-feed", "kind": "companion"}
        self.assertEqual(select_scenario([CAUSEWAY, feed], {"next": 0}, 100), (1, feed))

    def test_assigned_gameplay_retries_after_its_bounded_cooldown(self):
        feed = {"id": "companion-feed", "kind": "companion"}
        rescue = {"id": "companion-rescue", "kind": "companion", "assignment_id": "approved"}
        rotation = {"outcomes": {feed["id"]: {"status": "passed"},
                                 rescue["id"]: {"status": "blocked", "retry_at": 100}}}
        self.assertEqual(select_scenario([feed, rescue], rotation, 99), (0, feed))
        self.assertEqual(select_scenario([feed, rescue], rotation, 100), (1, rescue))

    def test_overdue_local_case_is_not_starved_by_companion_assignments(self):
        local = {**LOCAL, "kind": "local"}
        rescue = {"id": "companion-rescue", "kind": "companion", "assignment_id": "approved"}
        rotation = {"outcomes": {local["id"]: {"status": "passed", "retry_at": 100},
                                 rescue["id"]: {"status": "blocked", "retry_at": 100}}}
        self.assertEqual(select_scenario([rescue, local], rotation, 399), (0, rescue))
        self.assertEqual(select_scenario([rescue, local], rotation, 400), (1, local))

    def test_qualified_local_copy_runs_during_network_cooldown(self):
        local = {**LOCAL, "kind": "local"}
        rotation = {"outcomes": {local["id"]: {"status": "passed", "retry_at": 200},
                                 CAUSEWAY["id"]: {"status": "blocked", "retry_at": 150}}}
        self.assertEqual(select_scenario([CAUSEWAY, local], rotation, 100), (1, local))
        rotation["outcomes"][local["id"]]["status"] = "blocked"
        self.assertIsNone(select_scenario([CAUSEWAY, local], rotation, 100))

    def test_passing_regression_cools_down_between_runs(self):
        bridge = {**CAUSEWAY, "min_interval_seconds": 3600}
        state = advance({}, 0, bridge, {"run": "a", "status": "passed", "reason": "Same dog crossed"}, 100)
        self.assertIsNone(select_scenario([bridge], state, 3699))
        self.assertEqual(select_scenario([bridge], state, 3700), (0, bridge))

    @patch("lane_companion.time.sleep")
    def test_stay_walk_restores_heading_and_centers_before_backing_away(self, _sleep):
        runner = Mock()
        origin = {"x": 15.5, "y": 105, "z": 268.5}
        states = [
            {"tick": 1, "position": origin, "rotation": {"y": -167.6}},
            {"tick": 2, "position": {**origin, "z": 269.1}, "rotation": {"y": -94}},
            {"tick": 3, "position": origin, "rotation": {"y": -94}},
            {"tick": 4, "position": {**origin, "x": 10.2}, "rotation": {"y": -94}},
        ]
        sample = Mock(side_effect=states[1:])
        self.assertEqual(walk(runner, states[0], 10.25, origin, sample, Mock()), states[-1])
        self.assertEqual([c.args[0] for c in runner.control.press.call_args_list],
                         ["look-right", "strafe-left", "back"])
        self.assertEqual(sample.call_args_list, [call(1), call(2), call(3)])

    def test_stay_walk_stops_before_moving_outside_the_safe_lane(self):
        runner = Mock()
        origin = {"x": 15.5, "y": 105, "z": 268.5}
        outside = {"position": {**origin, "z": 271.2}, "tick": 2, "rotation": {"y": -90}}
        with self.assertRaisesRegex(Blocked, "left the safe lane"):
            walk(runner, outside, 10.25, origin, Mock(), Mock())
        runner.control.press.assert_not_called()

    @patch("lane_companion.time.sleep")
    @patch("lane_companion.gameplay_receipt")
    @patch("lane_companion.use_on_mushroom")
    def test_stay_returns_within_reach_of_a_dog_seated_off_center(self, use, _receipt, _sleep):
        origin = {"x": 15.5, "y": 105, "z": 268.5}
        for side, heading in ((-1, -.43), (-1, -12), (1, 12)):
            with self.subTest(side=side, heading=heading):
                # Switch seed 444152141 stopped 3.45 blocks from the seated dog.
                # Also exercise drift toward each boundary at the allowed heading limit.
                dog = {**origin, "x": 14.874, "z": origin["z"] + side * 2.626}
                start = {"position": origin, "dogPosition": dog, "tick": 50, "seed": 444152141,
                         "rotation": {"y": -90 + heading}, "held": None, "sitting": False}
                runner = Mock(report={})
                position = origin.copy()

                def press(action, duration):
                    offset = {"forward": 0, "back": 180, "strafe-left": -90, "strafe-right": 90}
                    angle = math.radians(heading + offset[action])
                    position["x"] += math.cos(angle) * duration * 4.5
                    position["z"] += math.sin(angle) * duration * 4.5
                    self.assertLessEqual(abs(position["z"] - origin["z"]), 2.5)

                def sample(tick):
                    sitting = use.call_count == 1
                    return {**start, "position": position.copy(), "tick": tick + 5, "sitting": sitting,
                            "dogPosition": dog if sitting else position.copy()}

                runner.control.press.side_effect = press
                use.reset_mock()
                use.side_effect = lambda _, state, *_args: {**state, "sitting": not state["sitting"]}
                verify_stay(runner, start, sample, Mock())
                back = use.call_args_list[1].args[1]["position"]
                # The probe aims .22 blocks above the ground from an eye height of 1.52.
                self.assertLessEqual(math.hypot(back["x"] - dog["x"], back["z"] - dog["z"], 1.52 - .22), 3)
                self.assertAlmostEqual(runner.report["followed"]["position"]["z"], origin["z"], delta=.45)

    @patch("lane_companion.gameplay_receipt")
    @patch("lane_companion.use_on_mushroom")
    @patch("lane_companion.walk")
    def test_follow_cue_approaches_the_observed_sit_spot(self, move, use, _receipt):
        origin = {"x": 15.5, "y": 105, "z": 268.5}
        # In the blocked native run, Mushroom sat at X=16.35 and both Uses
        # from the return to the spawn coordinate went unacknowledged.
        dog = {**origin, "x": 16.35}
        start = {"position": origin, "dogPosition": dog, "tick": 50, "seed": 7023,
                 "held": None, "sitting": False}
        seated = {**start, "tick": 60, "sitting": True}
        away = {**seated, "position": {**origin, "x": 10.25}, "tick": 100}
        stayed = {**away, "tick": 135}
        back = {**seated, "position": {**origin, "x": 14.35}, "tick": 175}
        released = {**back, "tick": 180, "sitting": False}
        followed = {**away, "dogPosition": {**dog, "x": 12}, "tick": 230, "sitting": False}
        move.side_effect = [away, back, followed]
        use.side_effect = [seated, released]
        runner = Mock(report={})

        verify_stay(runner, start, Mock(return_value=stayed), Mock())

        approach_state, approach_x, approach_origin = move.call_args_list[1].args[1:4]
        self.assertEqual((approach_state, approach_origin), (stayed, origin))
        self.assertAlmostEqual(approach_x, 14.35)
        self.assertEqual(use.call_args_list[1].args[1], back)
        self.assertEqual(runner.report["before_follow"], back)
        self.assertEqual(runner.report["followed"], followed)

    def test_feed_requires_healing_and_one_consumed_piece(self):
        before = {"maxHealth": 20, "dogHealth": 7, "food": 3, "sitting": True}
        after = {**before, "dogHealth": 11, "food": 2}
        check_feed(before, after)
        with self.assertRaisesRegex(AssertionError, "one piece used"):
            check_feed(before, {**after, "food": 1})

    @patch("lane_lan.time.sleep")
    def test_only_the_final_bank_turns_to_frame_the_dog(self, _settle):
        bank = {"tick": 100, "dog": "original", "dogDry": True, "dogHealth": 20,
                "playerInWater": False, "dogInWater": False,
                "rotation": {"x": 10, "y": -90}, "position": {"x": 15.3, "y": 111, "z": 268.5},
                "dogPosition": {"x": 16.97, "y": 111, "z": 268.5}}
        final = {**bank, "rotation": {"x": 38, "y": -90}, "tick": 105}
        runner = Mock(report={"direction_outcomes": []})
        sample = Mock(side_effect=[bank, bank, final])
        wait_for_dog(runner, bank, "west", lambda x: x < 18, sample)
        runner.control.press.assert_not_called()
        observed = wait_for_dog(runner, bank, "west", lambda x: x < 18, sample, final_view=Mock())
        self.assertEqual(observed, final)
        self.assertEqual(runner.control.press.call_args.args, ("look-down",))
        self.assertTrue(runner.report["companion_view"]["centered"])
        sample = Mock(side_effect=[bank, {**final, "dog": "replacement"}])
        with self.assertRaisesRegex(AssertionError, "Dry follow failed"):
            wait_for_dog(runner, bank, "west", lambda x: x < 18, sample, final_view=Mock())

    @patch("lane_lan.time.sleep")
    @patch("lane_companion.walk")
    def test_supply_return_looks_back_at_mushroom_before_recording(self, walk_home, _settle):
        # The original return frame showed an empty pen. Mushroom was off to the left.
        home = {"tick": 9051, "seed": 564914861, "dog": "original", "supplies": True, "dogHealth": 10,
                "rotation": {"x": 33, "y": -90}, "position": {"x": 16.09, "y": 105, "z": 268.28},
                "head": {"x": 16.09, "y": 106.52, "z": 268.28},
                "dogPosition": {"x": 18.67, "y": 105, "z": 265.76}}
        arrival = {**home, "position": {**home["position"], "x": 28},
                   "dogPosition": {**home["dogPosition"], "x": 26}}
        walk_home.return_value = home
        runner = Mock(report={"arrival": arrival})
        sample = Mock(side_effect=[
            {**home, "tick": 9056, "rotation": {"x": 33, "y": -134}},
            {**home, "tick": 9061, "rotation": {"x": 19, "y": -134}},
        ])
        bring_rescue_supplies_home(runner, home, sample, Mock())
        self.assertEqual([c.args[0] for c in runner.control.press.call_args_list], ["look-left", "look-up"])
        self.assertEqual(runner.report["rescue_return"]["tick"], 9051)
        self.assertTrue(runner.report["companion_view"]["centered"])
        self.assertEqual(runner.report["companion_view"]["tick"], 9061)
        runner.record.assert_called_once()

    def test_aim_accepts_the_original_dog_after_the_last_turn(self):
        start = {"tick": 8551, "dog": "original", "aim": None,
                 "rotation": {"x": 33., "y": -90.}, "head": {"x": 15.5, "y": 106.52, "z": 268.5},
                 "dogPosition": {"x": 16.54, "y": 105, "z": 268.5}}
        aimed = {**start, "tick": 8756, "aim": "original"}
        samples = [{**start, "tick": tick} for tick in range(8556, 8631, 5)] + [aimed]
        runner = Mock()
        self.assertEqual(aim_at_mushroom(runner, start, Mock(side_effect=samples), Mock()), aimed)
        self.assertEqual(runner.control.press.call_count, 16)

    @patch("lane_companion.time.sleep")
    def test_aim_waits_for_the_original_dog_to_return_before_turning(self, _settle):
        start = {"tick": 8796, "dog": "original", "aim": None, "rotation": {"x": 33., "y": -90.},
                 "head": {"x": 15.5, "y": 106.52, "z": 268.5},
                 "dogPosition": {"x": 18.4, "y": 105, "z": 270.1}}
        outside = {**start, "tick": 8916}
        close = {**start, "tick": 8956, "dogPosition": {"x": 14.49, "y": 105, "z": 268.84}}
        aimed = {**close, "tick": 8961, "aim": "original"}
        runner = Mock(report={})
        sample = Mock(side_effect=[outside, close, aimed])

        self.assertEqual(aim_at_mushroom(runner, start, sample, Mock()), aimed)
        self.assertEqual(runner.control.press.call_count, 1)
        self.assertEqual(runner.report["companion_aim_range_waits"], [{"start_tick": 8796, "return_tick": 8956}])

    @patch("lane_companion.time.monotonic", side_effect=[0, 0, 12])
    def test_aim_expires_when_the_dog_stays_out_of_reach(self, _clock):
        start = {"tick": 8796, "dog": "original", "aim": None, "rotation": {"x": 33., "y": -90.},
                 "head": {"x": 15.5, "y": 106.52, "z": 268.5},
                 "dogPosition": {"x": 18.4, "y": 105, "z": 270.1}}
        runner = Mock(report={})
        sample = Mock(return_value={**start, "tick": 8801})

        with self.assertRaisesRegex(Blocked, "could not aim at the original Mushroom"):
            aim_at_mushroom(runner, start, sample, Mock())
        runner.control.press.assert_not_called()
        sample.assert_called_once_with(8796)

    @patch("lane_companion.time.sleep")
    def test_calibrated_turn_holds_aim_on_a_seated_mushroom(self, settle):
        pose = {"x": 23.8, "y": -83.5}
        start = {"tick": 9046, "dog": "original", "aim": None, "rotation": pose.copy(),
                 "head": {"x": 14.54, "y": 106.52, "z": 268.61},
                 "dogPosition": {"x": 16.64, "y": 105, "z": 268.5}}
        yaw, pitch = mushroom_angles(start)
        runner = Mock()

        def press(action, *, duration):
            axis = "y" if action in ("look-left", "look-right") else "x"
            pose[axis] += duration * (120 if action in ("look-right", "look-down") else -120)

        def sample(tick):
            aimed = abs(pose["y"] - yaw) <= 7 and abs(pose["x"] - pitch) <= 11
            return {**start, "tick": tick + 5, "rotation": pose.copy(), "aim": "original" if aimed else None}

        runner.control.press.side_effect = press
        aimed = aim_at_mushroom(runner, start, sample, Mock())
        self.assertEqual(aimed["aim"], "original")
        self.assertLessEqual(runner.control.press.call_count, 3)
        self.assertEqual(settle.call_count, runner.control.press.call_count)

    @patch("lane_companion.time.monotonic", side_effect=[0, 1, 6, 10, 11])
    @patch("lane_companion.aim_at_mushroom")
    def test_missed_use_reaims_and_retries_only_after_unchanged_feedback(self, aim, _clock):
        before = {"tick": 100, "dog": "original", "aim": "original", "interactions": 0,
                  "held": "minecraft:cooked_beef", "food": 2, "dogHealth": 6, "sitting": False,
                  "head": {"x": 15.5, "y": 106.52, "z": 268.5}, "dogPosition": {"x": 17.5, "y": 105, "z": 268.5},
                  "rotation": {"x": 33., "y": -90.}}
        missed = {**before, "tick": 105, "aim": None}
        reaimed = {**before, "tick": 110}
        healed = {**reaimed, "tick": 115, "interactions": 1, "food": 1, "dogHealth": 10}
        runner = Mock(report={})
        sample = Mock(side_effect=[missed, healed])
        aim.side_effect = [before, reaimed]
        self.assertEqual(use_on_mushroom(runner, before, sample, Mock(), lambda s: s["dogHealth"] == 10), healed)
        self.assertEqual(aim.call_args_list[1].args[1], missed)
        self.assertEqual(sample.call_args_list, [call(100), call(110)])
        self.assertEqual(runner.control.press.call_args_list, [call("use", duration=.14)] * 2)

    @patch("lane_companion.time.monotonic", side_effect=[0, 1, 6, 10, 11])
    @patch("lane_companion.aim_at_mushroom", side_effect=lambda _runner, state, *_: state)
    def test_dropped_use_retries_when_aim_stays_on_the_original_dog(self, _aim, _clock):
        before = {"tick": 100, "dog": "original", "aim": "original", "interactions": 0,
                  "held": "minecraft:cooked_beef", "food": 3, "dogHealth": 8, "sitting": False,
                  "head": {"x": 15.5, "y": 106.52, "z": 268.5}, "dogPosition": {"x": 17.5, "y": 105, "z": 268.5},
                  "rotation": {"x": 33., "y": -90.}}
        missed = {**before, "tick": 105}
        fresh = {**before, "tick": 110}
        healed = {**fresh, "tick": 115, "interactions": 1, "food": 2, "dogHealth": 12}
        runner = Mock(report={})
        sample = Mock(side_effect=[missed, fresh, healed])
        self.assertEqual(use_on_mushroom(runner, before, sample, Mock(), lambda s: s["dogHealth"] == 12), healed)
        self.assertEqual(sample.call_args_list, [call(100), call(105), call(110)])
        self.assertEqual(runner.control.press.call_args_list, [call("use", duration=.14)] * 2)
        self.assertTrue(runner.report["companion_use_retries"][0]["aim_was_on_target"])

    @patch("lane_companion.time.monotonic", side_effect=[0, 1, 6, 10, 11])
    def test_missed_release_changes_the_angle_before_retrying(self, _clock):
        # Captured on the Switch with the server ray still reporting Mushroom.
        before = {"tick": 9236, "dog": "original", "aim": "original", "interactions": 1,
                  "held": None, "food": 0, "dogHealth": 20, "sitting": True,
                  "head": {"x": 15.1801, "y": 106.52, "z": 268.5},
                  "dogPosition": {"x": 16.3488, "y": 105, "z": 268.4938},
                  "rotation": {"x": 34.137, "y": -90.1134}}
        missed, fresh = ({**before, "tick": tick} for tick in (9336, 9341))
        centered = {**fresh, "tick": 9346, "rotation": {"x": 48., "y": -90.1134}}
        released = {**centered, "tick": 9351, "interactions": 2, "sitting": False}
        runner = Mock(report={})
        sample = Mock(side_effect=[missed, fresh, centered, released])
        self.assertEqual(use_on_mushroom(runner, before, sample, Mock(), lambda s: not s["sitting"]), released)
        self.assertEqual([c.args[0] for c in runner.control.press.call_args_list],
                         ["use", "look-down", "use"])
        self.assertEqual(sample.call_args_list, [call(9236), call(9336), call(9341), call(9346)])
        self.assertTrue(runner.report["companion_use_retries"][0]["release_aim_adjusted"])

    @patch("lane_companion.time.monotonic", side_effect=[0, 1, 6, 10, 11, 16])
    def test_missed_feeding_centers_an_edge_hit_before_retrying(self, _clock):
        before = {"tick": 8886, "dog": "original", "aim": "original", "interactions": 0,
                  "held": "minecraft:cooked_beef", "food": 2, "dogHealth": 6, "sitting": False,
                  "head": {"x": 15.5, "y": 106.52, "z": 268.5},
                  "dogPosition": {"x": 14.5, "y": 105, "z": 268.78},
                  "rotation": {"x": 37.5, "y": 63.8}}
        missed, fresh = ({**before, "tick": tick} for tick in (8991, 8996))
        lowered = {**fresh, "tick": 9001, "rotation": {"x": 50., "y": 63.8}}
        centered = {**lowered, "tick": 9006, "rotation": {"x": 50., "y": 74.}}
        fed = {**centered, "tick": 9011, "interactions": 1, "food": 1, "dogHealth": 10}
        runner = Mock(report={})
        sample = Mock(side_effect=[missed, fresh, lowered, centered, fed])
        self.assertEqual(use_on_mushroom(runner, before, sample, Mock(), lambda s: s["dogHealth"] == 10), fed)
        self.assertEqual([c.args[0] for c in runner.control.press.call_args_list],
                         ["use", "look-down", "look-right", "use"])

    @patch("lane_companion.time.monotonic", side_effect=[0, 1, 6, 10, 11, 16])
    def test_missed_sit_lowers_the_camera_after_turning_at_close_range(self, _clock):
        before = {"tick": 8926, "dog": "original", "aim": "original", "interactions": 0,
                  "held": None, "food": 0, "dogHealth": 20, "sitting": False,
                  "head": {"x": 15.5, "y": 106.52, "z": 268.5},
                  "dogPosition": {"x": 14.71, "y": 105, "z": 268.5},
                  "rotation": {"x": 43.3, "y": 107.4}}
        missed, fresh = ({**before, "tick": tick} for tick in (9041, 9046))
        turned = {**fresh, "tick": 9061, "rotation": {"x": 43.3, "y": 92.6}}
        centered = {**turned, "tick": 9066, "rotation": {"x": 58., "y": 92.6}}
        seated = {**centered, "tick": 9071, "interactions": 1, "sitting": True}
        runner = Mock(report={})
        sample = Mock(side_effect=[missed, fresh, turned, centered, seated])
        self.assertEqual(use_on_mushroom(runner, before, sample, Mock(), lambda s: s["sitting"]), seated)
        self.assertEqual([c.args[0] for c in runner.control.press.call_args_list],
                         ["use", "look-left", "look-down", "use"])

    @patch("lane_companion.time.monotonic", side_effect=[0, 1, 6])
    def test_release_acknowledged_during_hdmi_capture_is_not_repeated(self, _clock):
        before = {"tick": 100, "dog": "original", "aim": "original", "interactions": 1,
                  "held": None, "food": 0, "dogHealth": 20, "sitting": True}
        missed = {**before, "tick": 105}
        released = {**before, "tick": 110, "interactions": 2, "sitting": False}
        runner = Mock(report={})

        def sample(tick):
            if tick == before["tick"]:
                return missed
            runner.record.assert_called_once_with("companion-release-use-missed", runner.gameplay_screen.return_value)
            return released

        self.assertEqual(use_on_mushroom(runner, before, sample, Mock(), lambda s: not s["sitting"]), released)
        runner.control.press.assert_called_once_with("use", duration=.14)

    @patch("lane_companion.time.monotonic", side_effect=[0, 1, 6])
    def test_late_use_on_a_stable_target_prevents_a_second_press(self, _clock):
        before = {"tick": 100, "dog": "original", "aim": "original", "interactions": 0,
                  "held": None, "food": 0, "dogHealth": 20, "sitting": False}
        late = {**before, "tick": 110, "interactions": 1, "sitting": True}
        runner = Mock(report={})
        sample = Mock(side_effect=[{**before, "tick": 105}, late])
        self.assertEqual(use_on_mushroom(runner, before, sample, Mock(), lambda s: s["sitting"]), late)
        runner.control.press.assert_called_once_with("use", duration=.14)

    @patch("lane_companion.time.monotonic", side_effect=[0, 1, 6])
    @patch("lane_companion.aim_at_mushroom")
    def test_acknowledged_use_with_no_gameplay_effect_is_not_repeated(self, aim, _clock):
        before = {"tick": 100, "dog": "original", "aim": "original", "interactions": 0,
                  "held": None, "food": 0, "dogHealth": 20, "sitting": False}
        acknowledged = {**before, "tick": 105, "aim": None, "interactions": 1}
        runner = Mock(report={})
        aim.return_value = before
        self.assertEqual(use_on_mushroom(runner, before, Mock(return_value=acknowledged), Mock(),
                                        lambda s: s["sitting"]), acknowledged)
        runner.control.press.assert_called_once_with("use", duration=.14)
        aim.assert_called_once()

    @patch("lane_companion.time.monotonic", side_effect=[0, 1, 6])
    @patch("lane_companion.aim_at_mushroom")
    def test_late_use_during_reaim_prevents_a_second_press(self, aim, _clock):
        before = {"tick": 100, "dog": "original", "aim": "original", "interactions": 0,
                  "held": None, "food": 0, "dogHealth": 20, "sitting": False}
        missed = {**before, "tick": 105, "aim": None}
        late = {**before, "tick": 110, "interactions": 1, "sitting": True}
        runner = Mock(report={})
        aim.side_effect = [before, late]
        self.assertEqual(use_on_mushroom(runner, before, Mock(return_value=missed), Mock(),
                                        lambda s: s["sitting"]), late)
        runner.control.press.assert_called_once_with("use", duration=.14)

    @patch("lane_companion.time.monotonic", side_effect=[0, 1, 6])
    @patch("lane_companion.aim_at_mushroom")
    def test_unacknowledged_use_with_a_changed_item_is_not_repeated(self, aim, _clock):
        before = {"tick": 100, "dog": "original", "aim": "original", "interactions": 0,
                  "held": "minecraft:cooked_beef", "food": 2, "dogHealth": 6, "sitting": False}
        changed = {**before, "tick": 105, "aim": None, "food": 1}
        runner = Mock(report={})
        aim.return_value = before
        with self.assertRaisesRegex(Blocked, "did not receive the controller Use"):
            use_on_mushroom(runner, before, Mock(return_value=changed), Mock(), lambda s: s["dogHealth"] > 6)
        runner.control.press.assert_called_once_with("use", duration=.14)
        aim.assert_called_once()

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

    def test_world_activation_yields_to_a_fresh_lan_connection(self):
        runner = Mock()
        runner.gameplay_screen.return_value = MENU
        runner.worlds_screen.return_value = True
        focused = Mock(return_value=True)
        LocalSmoke.activate_world(runner, focused, Mock(), join_progressed=Mock(side_effect=[False, True]))
        runner.control.press.assert_called_once_with("a", duration=.27)
        focused.assert_not_called()

    @patch("lane_scenarios.time.monotonic", side_effect=range(30))
    @patch("lane_scenarios.time.sleep")
    def test_idle_returns_to_menu_from_expired_host_dialog(self, _sleep, _clock):
        dialog = EXPIRED
        runner = Mock()
        runner.observable_console.return_value = dialog
        runner.recover.return_value = dialog
        runner.worlds_screen.side_effect = lambda screen: screen == MENU
        runner.screen.side_effect = lambda: MENU if runner.control.press.called else dialog
        with patch("lane_scenarios.back_to_menu_focused", return_value=True):
            self.assertEqual(assert_idle(runner), MENU)
        runner.control.press.assert_called_once_with("a", duration=.30)

    @patch("local_smoke.time.sleep")
    def test_idle_returns_to_worlds_from_the_verified_realms_tab(self, _sleep):
        text = "Play\nWorlds (17)\nYour Realms (1)\nServers"
        runner = Mock()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            runner.current = root / "menu.png"
            runner.args.recovery_profile = root / "recovery-profile.png"
            runner.observable_console.return_value = text
            runner.recover.return_value = text
            runner.worlds_screen.side_effect = lambda screen: screen == MENU
            def wait(predicate, _seconds, _description):
                self.assertFalse(predicate(""))
                self.assertTrue(predicate(MENU))
                return MENU

            runner.wait.side_effect = wait
            runner.select_worlds_tab.side_effect = lambda screen: LocalSmoke.select_worlds_tab(runner, screen)
            frame = Image.new("RGB", (1280, 720), "#333333")
            draw = ImageDraw.Draw(frame)
            draw.line((200, 135, 264, 135), fill="white")
            frame.save(runner.current)
            self.assertFalse(realms_screen(text, runner.current))
            draw.line((607, 135, 674, 135), fill="white")
            frame.save(runner.current)

            self.assertEqual(assert_idle(runner), MENU)
        runner.control.press.assert_called_once_with("l", duration=.16)
        runner.record.assert_called_once_with("return-to-worlds-from-realms", text)

    @patch("lane_scenarios.back_to_menu_focused", return_value=False)
    def test_idle_backs_out_of_the_guardian_dialog_to_worlds(self, focus):
        runner = Mock()
        runner.observable_console.return_value = GUARDIAN
        runner.recover.return_value = GUARDIAN
        runner.worlds_screen.side_effect = lambda screen: screen == MENU
        runner.screen.return_value = MENU
        self.assertEqual(classify_screen(GUARDIAN), "disconnected")
        self.assertEqual(assert_idle(runner), MENU)
        runner.control.press.assert_called_once_with("b", duration=.30)
        runner.record.assert_called_once_with("return-from-guardian", GUARDIAN)
        focus.assert_called_once_with(runner.current, error_code="guardian")

    @patch("lane_recovery.native_relaunch")
    @patch("lane_lan.select_causeway")
    def test_lan_join_refreshes_sign_in_before_retrying_guardian_once(self, select, relaunch):
        runner = Mock()
        runner.worlds_screen.return_value = False
        hud = "Position: 15, 105, 268\nInventory"
        runner.wait.side_effect = [GUARDIAN, hud]
        relaunch.side_effect = lambda *_: self.assertEqual(select.call_count, 1)
        self.assertEqual(join_companion_world(runner, Mock()), hud)
        relaunch.assert_called_once_with(runner, GUARDIAN)
        self.assertTrue(runner.wait.call_args_list[0].args[0](GUARDIAN))
        self.assertEqual([c.kwargs["retry"] for c in select.call_args_list], [False, True])
        runner.record.assert_called_once_with("disposable-lan-guardian-disconnect", GUARDIAN)
        runner.control.press.assert_not_called()

    @patch("lane_recovery.native_relaunch", side_effect=RigBlocked("Sign-in incomplete"))
    @patch("lane_lan.select_causeway")
    def test_lan_join_stops_if_guardian_recovery_cannot_verify_sign_in(self, select, _relaunch):
        runner = Mock()
        runner.wait.return_value = GUARDIAN
        with self.assertRaisesRegex(RigBlocked, "Sign-in incomplete"):
            join_companion_world(runner, Mock())
        select.assert_called_once()

    @patch("lane_recovery.native_relaunch")
    @patch("lane_lan.select_causeway")
    def test_lan_join_reports_persistent_microsoft_authentication_failure(self, select, relaunch):
        runner = Mock()
        runner.worlds_screen.return_value = False
        runner.wait.return_value = GUARDIAN
        with self.assertRaisesRegex(Blocked, "Microsoft Guardian authentication failed"):
            join_companion_world(runner, Mock())
        self.assertEqual(select.call_count, 2)
        relaunch.assert_called_once_with(runner, GUARDIAN)

    @patch("lane_lan.select_causeway")
    def test_lan_join_recognizes_kelp_and_retries_before_gameplay(self, select):
        runner = Mock()
        runner.worlds_screen.return_value = False
        hud = "Position: 15, 105, 268\nInventory"
        runner.wait.side_effect = [KELP, hud]
        self.assertEqual(classify_screen(KELP), "disconnected")
        self.assertEqual(join_companion_world(runner, Mock()), hud)
        self.assertTrue(runner.wait.call_args_list[0].args[0](KELP))
        self.assertEqual(select.call_count, 2)
        runner.record.assert_called_once_with("disposable-lan-kelp-disconnect", KELP)
        runner.control.press.assert_not_called()

    @patch("lane_lan.read_log", return_value="")
    @patch("lane_lan.select_causeway")
    def test_lan_join_reselects_the_disposable_world_once_after_nethernet_error(self, select, _log):
        runner = Mock(directory=Path("disposable-evidence"))
        hud = "Position: 15, 105, 268\nInventory"
        runner.wait.side_effect = [NETHERNET_DISCONNECT, hud]
        pause = Mock()
        self.assertEqual(join_companion_world(runner, pause), hud)
        self.assertEqual([c.args for c in select.call_args_list], [(runner, pause)] * 2)
        self.assertEqual([c.kwargs["retry"] for c in select.call_args_list], [False, True])
        self.assertTrue(runner.wait.call_args_list[0].args[0](NETHERNET_DISCONNECT))
        runner.record.assert_called_once_with("disposable-lan-nethernet-disconnect", NETHERNET_DISCONNECT)
        runner.control.press.assert_not_called()

    @patch("lane_lan.read_log", return_value="")
    @patch("lane_lan.select_causeway")
    def test_lan_join_preserves_the_second_nethernet_error_and_stops(self, select, _log):
        runner = Mock(directory=Path("disposable-evidence"))
        runner.wait.return_value = NETHERNET_DISCONNECT
        with self.assertRaisesRegex(Blocked, "both verified disposable LAN joins"):
            join_companion_world(runner, Mock())
        self.assertEqual(select.call_count, 2)
        self.assertEqual(runner.record.call_count, 2)

    @patch("lane_lan.select_causeway")
    def test_lan_join_reselects_after_a_fresh_server_disconnect_and_return_to_worlds(self, select):
        runner = Mock()
        runner.worlds_screen.side_effect = lambda screen: screen == MENU
        hud = "Position: 15, 105, 268\nInventory"
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / "bds.log"
            log.write_text("Player disconnected: previous-attempt\n")

            def activate(_runner, _pause, *, retry, join_progressed):
                self.assertFalse(join_progressed())
                if not retry:
                    with log.open("a") as stream:
                        stream.write("Player connected: current-attempt\n")
                    self.assertTrue(join_progressed())

            def observe(predicate, _seconds, _description):
                self.assertFalse(predicate(MENU))
                if select.call_count == 2:
                    self.assertTrue(predicate(hud))
                    return hud
                with log.open("a") as stream:
                    stream.write("Player disconnected: current-attempt\n")
                self.assertFalse(predicate("Loading..."))
                self.assertTrue(predicate(MENU))
                return MENU

            select.side_effect = activate
            runner.wait.side_effect = observe
            self.assertEqual(join_companion_world(runner, Mock(), log), hud)
        self.assertEqual(select.call_count, 2)
        runner.record.assert_called_once_with("disposable-lan-returned-to-worlds", MENU)

    @patch("lane_lan.read_log", return_value="")
    @patch("lane_lan.select_causeway")
    def test_lan_join_retries_a_worlds_timeout_once_and_preserves_a_loading_timeout(self, select, _log):
        runner = Mock(directory=Path("disposable-evidence"))
        runner.worlds_screen.side_effect = lambda screen: screen == MENU
        runner.wait.side_effect = [ScreenTimeout("LAN HUD", MENU), ScreenTimeout("LAN HUD", "Loading")]
        with self.assertRaises(ScreenTimeout) as error:
            join_companion_world(runner, Mock())
        self.assertEqual(error.exception.screen, "Loading")
        self.assertEqual(select.call_count, 2)
        runner.record.assert_called_once_with("disposable-lan-returned-to-worlds", MENU)

    @patch("lane_lan.read_log", side_effect=["", "Player connected: QA account"])
    @patch("lane_lan.select_causeway")
    def test_confirmed_lan_connection_stuck_on_loading_requests_a_fresh_server(self, select, _log):
        runner = Mock(directory=Path("disposable-evidence"))
        runner.wait.side_effect = ScreenTimeout("LAN HUD", "MINECHNE\nLoading...\nSurvive")
        runner.worlds_screen.return_value = False
        with self.assertRaises(StalledLanJoin):
            join_companion_world(runner, Mock(), Path("bds.log"))
        select.assert_called_once()

    @patch("lane_lan.select_causeway")
    def test_two_verified_nethernet_dialogs_without_server_entry_request_one_fresh_route(self, select):
        runner = Mock()
        runner.worlds_screen.return_value = False
        runner.wait.return_value = NETHERNET_DISCONNECT
        with tempfile.TemporaryDirectory() as folder:
            log = Path(folder) / "bds.log"
            log.write_text("disposable server started\n")
            with self.assertRaisesRegex(StalledLanJoin, "NetherNet.*both"):
                join_companion_world(runner, Mock(), log)
        self.assertEqual(select.call_count, 2)

    @patch("lane_lan.select_causeway")
    def test_two_nethernet_dialogs_request_a_fresh_route_after_brief_server_admission(self, select):
        runner = Mock()
        runner.worlds_screen.return_value = False
        runner.wait.return_value = NETHERNET_DISCONNECT
        with tempfile.TemporaryDirectory() as folder:
            log = Path(folder) / "bds.log"
            log.write_text("disposable server started\n")

            def activate(_runner, _pause, *, retry, join_progressed):
                self.assertFalse(join_progressed())
                if retry:
                    with log.open("a") as stream:
                        stream.write("Player connected: QA\nPlayer disconnected: QA\n")
                    self.assertTrue(join_progressed())

            select.side_effect = activate
            with self.assertRaisesRegex(StalledLanJoin, "before gameplay on both disposable LAN joins"):
                join_companion_world(runner, Mock(), log)
        self.assertEqual([c.kwargs["retry"] for c in select.call_args_list], [False, True])

    @patch("lane_lan.time.sleep")
    @patch("lane_lan.time.monotonic", side_effect=[0, 0, 1])
    @patch("lane_lan.read_log")
    def test_state_sampler_waits_for_a_sample_after_the_new_lan_connection(self, read, _clock, sleep):
        prefix = "MUSHROOM_CLIENT_PORTAL_STATE "
        old_session = f'Player connected: QA\n{prefix}{{"tick": 255}}\nPlayer disconnected: QA\n'
        rejoined = old_session + "Player connected: QA\n"
        read.side_effect = [rejoined, rejoined + f'{prefix}{{"tick": 275}}\n']
        self.assertEqual(companion_state(Path("bds.log"), Mock(), after=250), {"tick": 275})
        sleep.assert_called_once()

    def test_join_failure_keeps_the_ready_servers_fixture_fingerprint(self):
        fingerprint = "a" * 64
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            log = directory / "bds.log"
            log.write_text(f"MUSHROOM_SWITCH_COMPANION_PROBE_SHA256 {fingerprint}\n")
            runner = Mock(directory=directory, report={})
            with patch("lane_lan.lan") as service, patch(
                    "lane_lan.join_companion_world", side_effect=Blocked("both joins failed")):
                service.return_value.__enter__.return_value = log
                with self.assertRaisesRegex(Blocked, "both joins failed"):
                    with joined_lan(runner, Mock()):
                        self.fail("failed join must not enter gameplay")
            self.assertEqual(runner.report["fixture_probe_sha256"], fingerprint)

    def test_stalled_join_closes_the_disposable_server_before_copying_the_same_seed(self):
        events = []

        @contextmanager
        def disposable(runner, _check_pause, *, server_run):
            log = runner.directory / "bds.log"
            log.write_text(f"server {server_run}")
            events.append(("start", server_run))
            try:
                yield log
            finally:
                events.append(("stop", server_run))
                runner.report["server_stop_verified"] = True

        with tempfile.TemporaryDirectory() as folder:
            original = "supervised-companion-feed-20261202T184256875416Z"
            directory = Path(folder) / original
            directory.mkdir()
            runner = Mock(directory=directory, report={})
            with patch("lane_lan.lan", side_effect=disposable), patch(
                    "lane_lan.join_companion_world", side_effect=[StalledLanJoin("Loading"), "hud"]), patch(
                    "lane_lan.assert_idle") as idle:
                with joined_lan(runner, Mock()) as (log, hud):
                    replacement = runner.report["lan_join_replacement"]
                    self.assertRegex(replacement, r"^supervised-companion-feed-\d{8}T\d{12}Z-s5416$")
                    self.assertEqual(events, [("start", original), ("stop", original), ("start", replacement)])
                    self.assertEqual(hud, "hud")
                    self.assertEqual(log.read_text(), f"server {replacement}")
                    self.assertEqual((directory / "first-join-bds.log").read_text(), f"server {original}")
                    idle.assert_called_once_with(runner, stopped_lan_join=True)
                self.assertEqual(events[-1], ("stop", replacement))

    @patch("lane_lan.join_companion_world")
    def test_midgame_disconnect_rejoins_the_same_server_once_and_keeps_the_original_pair(self, join):
        state_prefix = "fixture "
        first = {"tick": 10, "owner": "owner", "dog": "dog", "dogHealth": 20}
        runner = Mock(report={})
        runner.worlds_screen.return_value = False

        def observe(predicate, _seconds, _description):
            self.assertTrue(predicate(TERRACOTTA))
            return TERRACOTTA

        def append(line):
            with log.open("a") as stream:
                stream.write(line + "\n")

        def rejoin(_runner, _pause, _log):
            append("Player connected: QA account")
            append("Player Spawned: QA account")
            append(state_prefix + json.dumps(dict(first, tick=15)))

        runner.wait.side_effect = observe
        join.side_effect = rejoin
        with tempfile.TemporaryDirectory() as folder:
            log = Path(folder) / "bds.log"
            append(state_prefix + json.dumps(first))
            pause = Mock()
            sample = lan_state_sampler(runner, pause, log, prefix=state_prefix)
            self.assertEqual(sample(), first)
            append("Player disconnected: QA account")
            self.assertEqual(sample(10), dict(first, tick=15))
            append("Player disconnected: QA account")
            with self.assertRaises(GameplayLanDisconnect):
                sample(15)
            join.assert_called_once_with(runner, pause, log)
        self.assertEqual(runner.report["lan_gameplay_rejoin"], {"after_tick": 10, "resumed_tick": 15})
        runner.control.press.assert_not_called()

    @patch("lane_lan.select_causeway")
    def test_lan_join_waits_for_hud_after_a_fresh_late_spawn(self, select):
        runner = Mock()
        runner.worlds_screen.return_value = False
        loading = "MINECHNE\nLoading...\nSurvive"
        hud = "Position: 15, 105, 268\nInventory"
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / "bds.log"
            log.write_text("Player Spawned: previous-attempt xuid: 123\n")

            def observe(predicate, seconds, description):
                if seconds == 55:
                    with log.open("a") as stream:
                        stream.write("Player connected: current-attempt\nPlayer Spawned: current-attempt xuid: 456\n")
                    self.assertFalse(predicate(loading))
                    raise ScreenTimeout(description, loading)
                self.assertTrue(predicate(hud))
                return hud

            runner.wait.side_effect = observe
            self.assertEqual(join_companion_world(runner, Mock(), log), hud)
        self.assertEqual([c.args[1] for c in runner.wait.call_args_list], [55, 15])
        select.assert_called_once()
        runner.record.assert_called_once_with("disposable-lan-spawned-still-loading", loading)
        runner.control.press.assert_not_called()

    @patch("lane_lan.read_log", side_effect=["", "Player Spawned: QA account", "Player Spawned: QA account"])
    @patch("lane_lan.select_causeway")
    def test_lan_join_requests_fresh_server_when_loading_outlasts_spawn_grace(self, select, _log):
        runner = Mock()
        runner.worlds_screen.return_value = False
        runner.wait.side_effect = ScreenTimeout("LAN HUD", "Loading...")
        with self.assertRaises(StalledLanJoin):
            join_companion_world(runner, Mock(), Path("bds.log"))
        self.assertEqual([call.args[1] for call in runner.wait.call_args_list], [55, 15])
        select.assert_called_once()

    @patch("lane_lan.select_causeway")
    def test_lan_join_keeps_timeout_when_the_spawn_is_from_a_prior_join(self, select):
        runner = Mock()
        runner.worlds_screen.return_value = False
        runner.wait.side_effect = ScreenTimeout("LAN HUD", "Loading...")
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / "bds.log"
            log.write_text("Player Spawned: previous-attempt xuid: 123\n")
            with self.assertRaises(ScreenTimeout):
                join_companion_world(runner, Mock(), log)
        runner.wait.assert_called_once()
        select.assert_called_once()

    @patch("lane_lan.time.sleep")
    @patch("lane_lan.time.monotonic", side_effect=[0, 48, 49])
    @patch("lane_lan.read_log")
    def test_server_startup_grace_requires_real_progress_and_stays_bounded(self, read_log, _clock, sleep):
        log = Path("bds.log")
        process = Mock()
        process.poll.return_value = None
        progress = "Signed in to signaling service successfully"
        marker = "MUSHROOM_SWITCH_COMPANION_READY feed"
        read_log.side_effect = [progress, f"{progress}\n{marker}"]
        await_log(process, log, marker, "Bedrock", 48, Mock(), grace_marker=progress, grace_seconds=20)
        sleep.assert_called_once()
        self.assertEqual(read_log.call_count, 2)

    @patch("lane_lan.time.sleep")
    @patch("lane_lan.time.monotonic", side_effect=[0, 48])
    @patch("lane_lan.read_log", return_value="Starting Server")
    def test_server_startup_timeout_does_not_extend_without_progress(self, _read_log, _clock, sleep):
        process = Mock()
        process.poll.return_value = None
        with self.assertRaisesRegex(ServiceNotReady, "48 seconds"):
            await_log(process, Path("bds.log"), "MUSHROOM_SWITCH_COMPANION_READY feed", "Bedrock", 48, Mock(),
                      grace_marker="Signed in to signaling service successfully", grace_seconds=20)
        sleep.assert_not_called()

    def test_proxy_reopens_once_and_keeps_the_first_attempt_log(self):
        entries = []

        @contextmanager
        def service(_command, path):
            number = 1 + sum(action == "start" for action, _ in entries)
            entries.append(("start", number))
            path.write_text(f"proxy log {number}")
            try:
                yield number
            finally:
                entries.append(("stop", number))

        with tempfile.TemporaryDirectory() as folder:
            log = Path(folder) / "lan-proxy.log"
            first = Path(folder) / "lan-proxy-attempt-1.log"
            with patch("lane_lan.service", side_effect=service), patch(
                    "lane_lan.await_log", side_effect=[ServiceNotReady("missing advertisement"), None]):
                with advertised_proxy(lambda: ["proxy"], log, first, Mock()):
                    self.assertEqual(first.read_text(), "proxy log 1")
                    self.assertEqual(log.read_text(), "proxy log 2")
                    self.assertEqual(entries, [("start", 1), ("stop", 1), ("start", 2)])
            self.assertEqual(entries[-1], ("stop", 2))

    @patch("lane_scenarios.time.monotonic", side_effect=range(30))
    @patch("lane_scenarios.time.sleep")
    def test_nethernet_dialog_returns_to_menu_without_reconnecting(self, _sleep, _clock):
        runner = Mock()
        runner.observable_console.return_value = NETHERNET_DISCONNECT
        runner.recover.return_value = NETHERNET_DISCONNECT
        runner.screen.return_value = MENU
        runner.worlds_screen.side_effect = lambda screen: screen == MENU
        self.assertEqual(classify_screen(NETHERNET_DISCONNECT), "disconnected")
        self.assertEqual(assert_idle(runner), MENU)
        runner.control.press.assert_called_once_with("b", duration=.30)

    @patch("lane_scenarios.time.sleep")
    @patch("lane_scenarios.time.monotonic", side_effect=[0, 0, 0, 6, 6, 11])
    def test_return_to_menu_can_fade_to_black_beyond_the_dialog_timeout(self, _clock, _sleep):
        runner = Mock(black=True)
        runner.observable_console.return_value = NETHERNET_DISCONNECT
        runner.recover.return_value = NETHERNET_DISCONNECT
        runner.worlds_screen.side_effect = lambda screen: screen == MENU
        runner.screen.side_effect = ["", "", MENU]
        self.assertEqual(assert_idle(runner), MENU)
        runner.control.press.assert_called_once_with("b", duration=.30)

    @patch("lane_scenarios.time.sleep")
    @patch("lane_scenarios.time.monotonic", side_effect=[0, 0, 0, 6, 6, 42, 65])
    @patch("lane_scenarios.native_relaunch")
    def test_black_return_never_authorizes_more_input_or_extends_forever(self, relaunch, _clock, _sleep):
        runner = Mock(black=True)
        runner.observable_console.return_value = NETHERNET_DISCONNECT
        runner.recover.return_value = NETHERNET_DISCONNECT
        runner.worlds_screen.return_value = False
        runner.screen.return_value = ""
        with self.assertRaisesRegex(RigBlocked, "HDMI"):
            assert_idle(runner)
        runner.control.press.assert_called_once_with("b", duration=.30)
        relaunch.assert_not_called()
        self.assertGreater(runner.screen.call_count, 1)

    @patch("lane_scenarios.time.sleep")
    @patch("lane_scenarios.time.monotonic", side_effect=range(0, 240, 20))
    def test_idle_gives_visible_world_loading_time_to_finish(self, _clock, _sleep):
        loading = "Minecraft\nGenerating World\nLoading Fiesources"
        runner = Mock()
        runner.observable_console.return_value = loading
        runner.recover.return_value = loading
        runner.worlds_screen.side_effect = lambda screen: screen == MENU
        runner.screen.return_value = MENU
        self.assertEqual(assert_idle(runner), MENU)
        runner.control.press.assert_not_called()

    def test_exit_retries_pause_when_a_fresh_frame_still_shows_gameplay(self):
        runner = Mock()
        runner.gameplay_screen.return_value = "Position: 9, 105, 268\nInventory\nCrafting"
        runner.wait.side_effect = [Blocked("Timed out waiting for local pause menu"), "pause"]
        LocalSmoke.open_pause_for_exit(runner)
        self.assertEqual(runner.control.press.call_args_list, [call("plus", duration=.28)] * 2)

    def test_console_storage_refusal_stops_input_and_reports_the_required_space(self):
        warning = ("Save data cannot be created because there is not\nenough free space.\n"
                   "Archive software and free up 130.5 MB or more of\nfree space in the system memory.\nCancel\nNext")
        runner = Mock()
        runner.ocr.return_value = warning
        with self.assertRaisesRegex(RigBlocked, "130.5 MB"):
            Smoke.screen(runner)
        runner.observe.assert_called_with("save_space")
        runner.control.press.assert_not_called()
        self.assertEqual(classify_screen(MENU + "\n" + warning), "save_space")
        self.assertNotEqual(classify_screen("Archive software\nSystem Memory\nCancel\nNext"), "save_space")

    @patch("local_smoke.quit_focused", return_value=True)
    def test_exit_requires_loaded_world_rows_not_the_loading_spinner(self, _focus):
        runner = Mock()
        runner.worlds_screen.side_effect = lambda screen: "Worlds" in screen
        spinner = "PLAY\nWorlds (16)\nRealms\nBack\nServers\nCreate new world"
        loaded = spinner + "\nCreative\n2.6MB\n12/09/26\nEdit"

        def wait(predicate, seconds, description):
            if seconds == 8:
                return "pause"
            self.assertFalse(predicate(spinner))
            self.assertTrue(predicate(loaded))
            self.assertFalse(predicate("Creative\n2.6MB\nEdit"))
            return loaded
        runner.wait.side_effect = wait
        LocalSmoke.leave_local(runner)
        runner.record.assert_called_with("worlds-after-save", loaded)

    def test_save_and_quit_focus_fits_both_pause_menu_scales(self):
        with tempfile.TemporaryDirectory() as folder:
            frame = Path(folder) / "pause.jpg"
            # Observed button interiors on the causeway and supply escort.
            for top, height, spacing in ((444, 50, 62), (456, 67, 82)):
                for selected in range(4):
                    with self.subTest(top=top, selected=selected):
                        image = Image.new("RGB", (1280, 720), (64, 60, 20))
                        for row in range(4):
                            y = top - (3 - row) * spacing
                            color = (8, 175, 0) if row == selected else (222, 222, 222)
                            ImageDraw.Draw(image).rectangle((154, y, 598, y + height - 1), fill=color)
                        image.save(frame)
                        self.assertEqual(quit_focused(frame), selected == 3)

    @patch("local_smoke.time.sleep")
    @patch("local_smoke.quit_focused", side_effect=[False] * 5 + [True])
    def test_exit_observes_focus_after_the_last_down_press(self, focused, _sleep):
        runner = Mock()
        runner.wait.side_effect = ["pause"] * 6 + [MENU]

        LocalSmoke.leave_local(runner)

        self.assertEqual(focused.call_count, 6)
        self.assertEqual(runner.control.press.call_args_list, [call("down", duration=.16)] * 5 + [call("a")])
        runner.record.assert_called_with("worlds-after-save", MENU)

    @patch("local_smoke.time.sleep")
    @patch("local_smoke.quit_focused", return_value=False)
    def test_exit_blocks_without_activating_another_button(self, focused, _sleep):
        runner = Mock()
        runner.wait.return_value = "pause"

        with self.assertRaisesRegex(Blocked, "Could not verify the focused Save & Quit button"):
            LocalSmoke.leave_local(runner)

        self.assertEqual(focused.call_count, 11)
        self.assertEqual(runner.control.press.call_args_list,
                         [call("down", duration=.16)] * 5 + [call("up", duration=.16)] * 5)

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
            frame = Image.new("RGB", (1280, 720))
            ImageDraw.Draw(frame).rectangle((292, 453, 635, 521), outline="white", width=2)
            frame.save(path)
            self.assertTrue(back_to_menu_focused(path, error_code="kelp"))
            self.assertFalse(back_to_menu_focused(path, error_code="guardian"))

    @patch("lane_scenarios.time.monotonic", side_effect=[0, 0, 10])
    @patch("lane_scenarios.native_relaunch")
    @patch("lane_scenarios.back_to_menu_focused", return_value=True)
    def test_stale_expired_host_invokes_native_relaunch_after_menu_input(self, _focus, relaunch, _time):
        runner = Mock()
        runner.observable_console.return_value = EXPIRED
        relaunch.return_value = MENU
        self.assertEqual(assert_idle(runner), MENU)
        runner.control.press.assert_called_once_with("a", duration=.30)
        relaunch.assert_called_once_with(runner, EXPIRED)

    def test_generic_disconnect_cannot_authorize_nintendo_app_close(self):
        runner = Mock()
        generic = "Disconnected from host\nBack to menu\nConnection timed out"
        self.assertFalse(expired_host(generic))
        with self.assertRaisesRegex(RigBlocked, "without verifying"):
            native_relaunch(runner, generic)
        runner.control.press.assert_not_called()

    @patch("lane_scenarios.time.monotonic", side_effect=[0, 0, 10])
    @patch("lane_scenarios.native_relaunch")
    @patch("lane_scenarios.back_to_menu_focused", return_value=True)
    def test_idle_uses_focused_guardian_back_button_before_relaunching(self, _focus, relaunch, _clock):
        runner = Mock()
        runner.observable_console.return_value = GUARDIAN
        runner.recover.return_value = GUARDIAN
        runner.worlds_screen.side_effect = lambda screen: screen == MENU
        relaunch.return_value = MENU
        self.assertEqual(assert_idle(runner), MENU)
        runner.record.assert_called_once_with("return-from-guardian", GUARDIAN)
        runner.control.press.assert_called_once_with("a", duration=.30)
        relaunch.assert_called_once_with(runner, GUARDIAN)

    @patch("lane_recovery.wait_for_controller")
    @patch("lane_recovery.wait_for_screen", side_effect=[HOME_OPEN, CLOSE, CLOSE, HOME_CLOSED, PICKER, PICKER, "", MENU])
    @patch("lane_recovery.raw_screen", side_effect=[CLOSE, PICKER, ""])
    @patch("lane_recovery.time.sleep")
    @patch("lane_recovery.playing_badge")
    @patch("lane_recovery.close_is_focused", return_value=True)
    @patch("lane_recovery.picker_positions", return_value=(865, 865))
    def test_native_relaunch_checks_confirmation_and_original_profile(self, profile, _focus, _avatar, _sleep,
                                                                      _raw, _wait, handshake):
        runner = Mock()
        runner.args.qa_account = None
        runner.worlds_screen.side_effect = lambda screen: screen == MENU
        with tempfile.TemporaryDirectory() as folder:
            runner.args.recovery_profile = Path(folder) / "profile.png"
            _avatar.return_value = Image.new("RGB", (55, 54))
            self.assertEqual(native_relaunch(runner, EXPIRED), MENU)
            self.assertFalse(runner.args.recovery_profile.exists())
        handshake.assert_called_once_with(runner.args.controller_host, stable_samples=3)
        profile.assert_called_with(runner.current, _avatar.return_value)
        self.assertEqual(runner.control.press.call_args_list, [
            call("home", duration=.25), call("x", duration=.25), call("left", duration=.35),
            call("right", duration=.35), call("a", duration=.35), call("a", duration=.30),
            call("a", duration=.27),
        ])

    @patch("lane_recovery.wait_for_screen")
    def test_relaunch_waits_past_the_cached_name_until_microsoft_sign_in_finishes(self, wait):
        runner = Mock()
        runner.args.qa_account = "TestGamertag"
        title = "Play\nSettings\nDressing Room\nTestGamertag"
        signing_in = f"{title}\nSigning into Microsoft\naccount..."
        runner.worlds_screen.return_value = False

        def wait_for_ready(_runner, ready, _seconds):
            self.assertFalse(ready(signing_in))
            self.assertTrue(ready(title))
            return title

        wait.side_effect = wait_for_ready
        self.assertEqual(launch_minecraft(runner, signing_in, None), title)
        wait.assert_called_once()
        runner.control.press.assert_not_called()

    @patch("lane_recovery.wait_for_screen", return_value=MENU)
    @patch("lane_recovery.wait_for_controller")
    def test_idle_launches_the_verified_closed_tile_found_from_home(self, handshake, _screen):
        with tempfile.TemporaryDirectory() as folder:
            runner = Mock()
            runner.args.recovery_profile = Path(folder) / "profile.png"
            runner.observable_console.return_value = "System Settings\n19:04"
            runner.recover.return_value = HOME_CLOSED
            runner.worlds_screen.side_effect = lambda screen: screen == MENU
            self.assertEqual(assert_idle(runner), MENU)
            runner.control.press.assert_called_once_with("a", duration=.30)
            handshake.assert_called_once_with(runner.args.controller_host, stable_samples=3)

    @patch("lane_scenarios.time.sleep")
    def test_idle_recovers_when_home_appears_after_initial_wake(self, _sleep):
        home = "Minecraft for Nintendo Switch\nClose Software"
        with tempfile.TemporaryDirectory() as folder:
            runner = Mock()
            runner.args.recovery_profile = Path(folder) / "profile.png"
            runner.observable_console.return_value = ""
            runner.recover.side_effect = ["", MENU]
            runner.screen.return_value = home
            runner.worlds_screen.side_effect = lambda screen: screen == MENU
            self.assertEqual(assert_idle(runner), MENU)
            self.assertEqual(runner.recover.call_args_list, [call(""), call(home)])

    @patch("lane_scenarios.wait_for_controller")
    @patch("lane_scenarios.time.sleep")
    def test_idle_waits_for_controller_before_dismissing_disconnect(self, _sleep, handshake):
        door = ("Multiplayer Connection Failed\n"
                "Your client is having trouble establishing a connection to multiplayer services.\n"
                "Back to menu\nShow details")
        events = []
        with tempfile.TemporaryDirectory() as folder:
            runner = Mock()
            runner.black = False
            runner.args.controller_host = "esp.local"
            runner.args.recovery_profile = Path(folder) / "profile.png"
            runner.observable_console.return_value = door
            runner.recover.return_value = door
            runner.screen.return_value = MENU
            runner.worlds_screen.side_effect = lambda screen: screen == MENU
            handshake.side_effect = lambda host, stable_samples=1: events.append(("wait", host, stable_samples))
            runner.control.press.side_effect = lambda *args, **_kwargs: events.append(("press", args))
            self.assertEqual(assert_idle(runner), MENU)
            self.assertEqual(events, [
                ("wait", "esp.local", 3),
                ("press", ("b",)),
            ])

    def test_dimmed_nethernet_disconnect_is_recovered_by_autocontrast(self):
        door = ("Multiplayer Connection Failed\n"
                "Your client is having trouble establishing a connection to multiplayer services.\n"
                "Back to menu\nShow details")
        with tempfile.TemporaryDirectory() as folder:
            frame = Path(folder) / "dimmed.jpg"
            Image.new("RGB", (1280, 720), (40, 40, 40)).save(frame)
            reader = Mock(side_effect=[
                {"black": False, "lines": []},
                {"black": False, "lines": door.splitlines()},
            ])
            smoke = LocalSmoke(Mock(report_dir=Path(folder)), Mock(), Mock(), reader, {})
            self.assertEqual(smoke.read_screen(frame), door)

    @patch("lane_recovery.wait_for_controller")
    @patch("lane_recovery.launch_minecraft", return_value=MENU)
    def test_picker_resume_requires_recent_recorded_avatar(self, launch, handshake):
        runner = Mock()
        with tempfile.TemporaryDirectory() as folder:
            profile = Path(folder) / "recovery-profile.png"
            runner.args.recovery_profile = profile
            with self.assertRaises(RigBlocked):
                resume_relaunch(runner, PICKER)
            Image.new("RGB", (55, 54)).save(profile)
            os.utime(profile, (100, 100))
            with patch("lane_recovery.time.time", return_value=1001):
                with self.assertRaises(RigBlocked):
                    resume_relaunch(runner, PICKER)
            handshake.assert_not_called()
            launch.assert_not_called()
            with patch("lane_recovery.time.time", return_value=999):
                self.assertEqual(resume_relaunch(runner, PICKER), MENU)
            handshake.assert_called_once()
            launch.assert_called_once()

    @patch("lane_recovery.time.sleep")
    @patch("lane_recovery.raw_screen", side_effect=[PICKER, PICKER, "loading"])
    @patch("lane_recovery.wait_for_screen", side_effect=[PICKER, PICKER, PICKER, "loading", MENU])
    @patch("lane_recovery.focused_previous_user", side_effect=[None, 865])
    @patch("lane_recovery.picker_positions", side_effect=[(865, 865), (865, 1015), (865, 865)])
    def test_profile_selection_waits_for_focus_to_settle_before_accepting(self, _picker, _focused, _wait, _raw, _sleep):
        runner = Mock()
        self.assertEqual(select_previous_profile(runner, "recorded-profile"), MENU)
        self.assertEqual(runner.control.press.call_args_list, [
            call("left", duration=.12), call("a", duration=.27),
        ])

    def test_nintendo_close_and_previous_profile_require_visible_focus(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "720p.png"
            frame = Image.new("RGB", (1280, 720))
            outline = (55, 255, 230)
            draw = ImageDraw.Draw(frame)
            frame.save(path)
            self.assertFalse(close_is_focused(path))
            draw.line((637, 457, 1030, 457), fill=outline)
            frame.save(path)
            self.assertTrue(close_is_focused(path))

            original = Image.new("RGB", (55, 54), (244, 181, 40))
            draw.rectangle((345, 425, 484, 563), fill=(244, 181, 40))
            draw.line((188, 420, 339, 420), fill=outline)
            frame.save(path)
            self.assertFalse(focused_previous_user(path, original))
            draw.line((188, 420, 339, 420), fill="black")
            draw.line((338, 420, 489, 420), fill=outline)
            frame.save(path)
            self.assertTrue(focused_previous_user(path, original))
            draw.rectangle((495, 425, 634, 563), fill=(244, 181, 40))
            frame.save(path)
            self.assertFalse(focused_previous_user(path, original))

    def test_picker_matches_the_same_avatar_after_the_home_animation_shifts_it(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'picker.png'
            previous = Image.new('RGB', (55, 54))
            draw = ImageDraw.Draw(previous)
            random = Random(182)
            for y in range(0, 54, 2):
                color = random.choice(((240, 170, 0), (240, 60, 165), (10, 170, 230), (28, 20, 15)))
                draw.rectangle((7, y, 46, y + 1), fill=color)
            frame = Image.new('RGB', (1280, 720))
            tile = previous.crop((7, 13, 47, 53)).resize((114, 114), Image.Resampling.LANCZOS)
            frame.paste(tile, (808, 437))
            ImageDraw.Draw(frame).line((808, 420, 922, 420), fill=(55, 255, 230))
            frame.save(path)
            self.assertEqual(focused_previous_user(path, previous), 865)

    def test_equipment_grid_keeps_its_controls_when_ocr_drops_the_crafting_title(self):
        screen = "ZR\nEquipment\nL\nFecipe Book\nTake Half A Take\nQuick Move\nExit"
        self.assertTrue(inventory_open(screen))
        self.assertEqual(classify_screen(screen), "in_game")
        for label in ("Equipment", "Take Half", "Quick Move", "Exit"):
            with self.subTest(missing=label):
                self.assertFalse(inventory_open(screen.replace(label, "")))
        self.assertFalse(inventory_open(screen.replace("Equipment", "Inventory")))

    def test_failed_interaction_keeps_the_hud_before_leaving_the_world(self):
        hud = "Position: 15, 105, 268\nFeed Mushroom\nInventory"
        runner = Mock(report={})
        runner.wait.return_value = hud
        runner.worlds_screen.return_value = False
        with self.assertRaisesRegex(AssertionError, "unchanged health"):
            with leave_owned(runner):
                raise AssertionError("unchanged health")
        runner.record.assert_called_once_with("owned-world-failure", hud)
        self.assertLess(runner.method_calls.index(call.record("owned-world-failure", hud)),
                        runner.method_calls.index(call.leave_local()))
        runner.prove_native_action.assert_not_called()
        self.assertTrue(runner.report["save_and_quit_verified"])

    def test_a_broken_capture_cannot_block_cleanup_or_replace_the_original_failure(self):
        runner = Mock(report={})
        runner.wait.return_value = "Position: 15, 105, 268\nInventory"
        runner.worlds_screen.return_value = False
        runner.record.side_effect = OSError("evidence unavailable")
        with self.assertRaisesRegex(AssertionError, "unchanged health"):
            with leave_owned(runner):
                raise AssertionError("unchanged health")
        runner.leave_local.assert_called_once()
        self.assertEqual(runner.report["failure_capture_error"], "evidence unavailable")
        self.assertTrue(runner.report["save_and_quit_verified"])

    def test_owned_lan_cleanup_leaves_the_misread_inventory_before_saving(self):
        runner = Mock(report={})
        runner.wait.return_value = MISREAD_INVENTORY
        runner.worlds_screen.return_value = False
        runner.close_inventory.return_value = "Position: 1, 2, 3\nInventory\nCrafting"
        self.assertTrue(inventory_open(MISREAD_INVENTORY))
        self.assertFalse(inventory_open("Position: 1, 2, 3\nInventory\nCrafting"))
        with self.assertRaisesRegex(ValueError, "original error"):
            with leave_owned(runner):
                raise ValueError("original error")
        self.assertEqual(runner.method_calls[-3::2], [call.close_inventory(MISREAD_INVENTORY), call.leave_local()])
        self.assertTrue(runner.report["save_and_quit_verified"])

    def test_owned_world_cleanup_closes_the_container_without_hiding_the_gameplay_failure(self):
        runner = Mock(report={})
        container = "Unknown\nInventory\nTake Half\nI Take\nQuick Move\nExit"
        hud = "Position: 1, 2, 3\nInventory"
        runner.wait.side_effect = lambda predicate, *_args, **_kwargs: container if predicate(container) else None
        runner.gameplay_screen.return_value = hud
        runner.worlds_screen.return_value = False
        runner.close_inventory.side_effect = lambda screen: Smoke.close_inventory(runner, screen)
        self.assertEqual(classify_screen(container), "in_game")
        self.assertFalse(inventory_open(container))
        with self.assertRaisesRegex(AssertionError, "feeding failed"):
            with leave_owned(runner):
                raise AssertionError("feeding failed")
        runner.control.press.assert_called_once_with("b", duration=.26)
        runner.record.assert_called_once_with("owned-container-inventory-cleanup", container)
        runner.leave_local.assert_called_once()
        self.assertTrue(runner.report["save_and_quit_verified"])

    @patch("realm_smoke.time.sleep")
    def test_controller_reassignment_exposes_the_death_screen(self, _sleep):
        runner = Mock()
        runner.screen.return_value = DEAD
        self.assertEqual(classify_screen(CONTROLLER + "\n" + DEAD), "controller")
        self.assertEqual(Smoke.recover_controller(runner, CONTROLLER), DEAD)
        runner.control.press.assert_called_once_with("a")

    def test_native_locating_server_screen_is_joining(self):
        self.assertEqual(classify_screen("Generating World\nLocating server\nCancel"), "joining")

    def test_death_cleanup_opens_pause_without_respawning_the_owned_player(self):
        runner = Mock(report={})
        runner.wait.side_effect = [DEAD, "Game is paused\nSave & Quit"]
        runner.worlds_screen.return_value = False
        with self.assertRaisesRegex(Blocked, "player died"):
            with leave_owned(runner):
                raise Blocked("player died")
        runner.control.press.assert_called_once_with("plus", duration=.30)
        runner.leave_local.assert_called_once()
        self.assertTrue(runner.report["save_and_quit_verified"])

    def test_idle_check_does_not_operate_a_world_without_ownership(self):
        runner = Mock()
        runner.observable_console.return_value = DEAD
        runner.recover.return_value = DEAD
        runner.worlds_screen.return_value = False
        with self.assertRaisesRegex(RigBlocked, "unverified world"):
            assert_idle(runner)
        runner.control.press.assert_not_called()

    def test_local_open_with_failed_first_observation_still_attempts_save_and_quit(self):
        runner = Mock(report={})
        runner.wait.side_effect = [
            Blocked("No screen reader result"), "Position: 1, 2, 3\nInventory\nCrafting",
        ]
        runner.worlds_screen.return_value = False
        with self.assertRaisesRegex(Blocked, "No screen reader result"):
            verify_local(runner, Mock())
        runner.select_copy.assert_called_once()
        runner.leave_local.assert_called_once()
        self.assertTrue(runner.report["save_and_quit_verified"])

    @patch("realm_smoke.time.monotonic", side_effect=[0, 1])
    def test_inventory_exit_verifies_native_hud_after_back(self, _time):
        runner = Mock()
        hud = "Position: 1, 2, 3\nInventory\nCrafting"
        runner.gameplay_screen.return_value = hud
        self.assertEqual(Smoke.close_inventory(runner, INVENTORY), hud)
        runner.control.press.assert_called_once_with("b", duration=.26)

    @patch("lane_lan.subprocess.run")
    def test_discovery_probe_distinguishes_guest_outage_from_ownership(self, probe):
        server = {"host": "lima", "config": "test"}
        for code, receipt, expected in (
            (0, "SWITCH_DISCOVERY_AVAILABLE\n", "available"),
            (0, "SWITCH_DISCOVERY_OCCUPIED\n", "occupied"),
            (255, "", "unavailable"),
            (0, "unexpected receipt", "unavailable"),
        ):
            with self.subTest(code=code, receipt=receipt):
                probe.return_value = subprocess.CompletedProcess([], code, stdout=receipt)
                self.assertEqual(discovery_status(server), expected)
        probe.side_effect = subprocess.TimeoutExpired("ssh", 5)
        self.assertEqual(discovery_status(server), "unavailable")

    @patch("lane_supervisor.discovery_status")
    @patch("lane_supervisor.lane_trial.execute")
    @patch("lane_supervisor.lane_trial.pending")
    @patch("lane_supervisor.run_case")
    @patch("lane_supervisor.rig_lock")
    def test_unready_discovery_preserves_pending_comparison_and_runs_verified_local_case(
            self, _lock, run_case, pending, execute, discovery):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = {"host": "lima", "config": "test"}
            local = {"id": "local", "kind": "local", "scenario": "local native gameplay"}
            rescue = {"id": "companion-rescue", "kind": "companion", "lan": {"server": source}}
            request = root / "request"
            request.mkdir()
            pending.return_value = request, {"recipe": "switch-companion-rescue-settle-v1", "stage": "baseline"}
            state = {"outcomes": {"local": {"status": "passed", "retry_at": 9e9}}}
            (root / "rotation.json").write_text(json.dumps(state))
            config = {"scenarios": [local, rescue], "evidence": folder}
            run_case.return_value = {"run": "local", "status": "passed", "reason": "verified gameplay", "scenario": local["scenario"]}
            for readiness in ("occupied", "unavailable"):
                discovery.return_value = readiness
                tick(config, root)
                self.assertEqual(run_case.call_args.args[1], local)
            self.assertEqual(discovery.call_args_list, [call(source), call(source)])
            self.assertEqual(run_case.call_count, 2)
            execute.assert_not_called()
            self.assertNotIn("companion-rescue", json.loads((root / "rotation.json").read_text())["outcomes"])

    @patch("lane_supervisor.discovery_status", return_value="available")
    @patch("lane_supervisor.lane_trial.execute")
    @patch("lane_supervisor.lane_trial.pending")
    @patch("lane_supervisor.run_case")
    @patch("lane_supervisor.rig_lock")
    def test_exhausted_lan_route_runs_one_local_case_then_returns_to_the_comparison(
            self, _lock, run_case, pending, execute, _occupied):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            local = {"id": "local", "kind": "local", "scenario": "local native gameplay"}
            rescue = {"id": "companion-rescue", "kind": "companion", "lan": {"server": {"host": "lima"}}}
            request = {"recipe": "switch-companion-rescue-settle-v1", "stage": "baseline", "run": "rescue"}
            pending.return_value = root / "request", request
            execute.side_effect = [{"run": "rescue", "status": "blocked", "reason": "LAN routes exhausted",
                                    "lan_transport_exhausted": True},
                                   {"run": "rescue", "status": "passed", "reason": "LAN verified"}]
            (root / "rotation.json").write_text(json.dumps({"outcomes": {"local": {"status": "passed"}}}))
            config = {"scenarios": [local, rescue], "evidence": folder}
            run_case.return_value = {"run": "local", "status": "passed", "reason": "verified gameplay",
                                     "scenario": local["scenario"]}
            for _ in range(3):
                tick(config, root)
            self.assertEqual(execute.call_count, 2)
            run_case.assert_called_once()
            self.assertEqual(run_case.call_args.args[1], local)

    @patch("lane_supervisor.time.time", return_value=100)
    @patch("lane_supervisor.run_case")
    @patch("lane_supervisor.rig_lock")
    def test_shared_console_cooldown_does_not_penalize_either_scenario(self, _lock, run_case, _time):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            config = {"scenarios": [{"id": "local", "scenario": "local smoke"}], "evidence": folder}
            run_case.return_value = {"run": "a", "status": "blocked", "reason": "HDMI not ready",
                                     "failure_scope": "rig"}
            tick(config, root)
            tick(config, root)
            run_case.assert_called_once()
            result = (root / "rotation.json").read_text()
            self.assertIn('"retry_at": 160', result)
            self.assertNotIn('"outcomes"', result)
            self.assertIn("HDMI not ready", (root / "status.json").read_text())

    @patch("lane_supervisor.time.time")
    @patch("lane_supervisor.run_case")
    @patch("lane_supervisor.rig_lock")
    def test_information_rig_backoff_persists_across_alternating_blockers(self, lock, run, clock):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder) / "switch-supervisor"
            root.mkdir()
            example = {"id": "local", "kind": "local", "scenario": "Local smoke"}
            config = {"scenarios": [example], "evidence": str(root), "client_version": "1.21.130",
                      "information_value": True}
            for at, reason, retry_at, attempts in (
                (100, "Title not visible", 400, 1),
                (400, "Controller not ready", 1000, 2),
                (1000, "Title not visible", 2200, 3),
            ):
                clock.return_value = at
                run.return_value = {"run": example["id"], "status": "blocked", "reason": reason,
                                    "failure_scope": "rig", "finished_utc": "2026-12-05T00:00:00Z"}
                tick(config, root)
                self.assertEqual(json.loads((root / "rotation.json").read_text())["rig"],
                                 {"reason": reason, "retry_at": retry_at, "attempts": attempts})
                clock.return_value = retry_at - 1
                tick(config, root)
                self.assertEqual(run.call_count, attempts)
                self.assertEqual(lock.call_count, attempts)

    @patch("realm_smoke._OCR_STARTUP_TIMEOUT", .35)
    @patch("realm_smoke._OCR_TIMEOUT", .35)
    def test_screen_reader_restarts_after_a_stalled_request(self):
        source = """
import json, pathlib, sys, time
blocked = pathlib.Path(sys.argv[1])
if not blocked.exists():
    blocked.touch()
    time.sleep(30)
for item in sys.stdin:
    print(json.dumps(["Worlds", "Play"]), flush=True)
"""
        with tempfile.TemporaryDirectory() as folder:
            marker = Path(folder) / "started"
            with screen_reader([sys.executable, "-u", "-c", source, str(marker)]) as recognize:
                self.assertEqual(recognize(Path(folder) / "frame.jpg"), "Worlds\nPlay")
                self.assertEqual(recognize(Path(folder) / "next.jpg"), "Worlds\nPlay")

    @patch("realm_smoke.select.select")
    @patch("realm_smoke.subprocess.Popen")
    def test_screen_reader_uses_a_fresh_frame_and_alternate_backend_after_timeout(self, start, ready):
        cpu, accelerated = Mock(), Mock()
        accelerated.stdout.readline.return_value = '["Worlds"]\n'
        start.side_effect = [cpu, accelerated]
        ready.side_effect = [([], [], []), ([accelerated.stdout], [], [])]
        refresh = Mock()
        command = ["read-screen", "--observe"]
        with screen_reader(command, alternate=[*command, "--accelerated"]) as recognize:
            self.assertEqual(recognize(Path("live.jpg"), refresh=refresh), "Worlds")
        self.assertEqual([invocation.args[0] for invocation in start.call_args_list],
                         [command, [*command, "--accelerated"]])
        refresh.assert_called_once_with()

    @patch("realm_smoke.select.select")
    @patch("realm_smoke.subprocess.Popen")
    def test_screen_reader_uses_cold_budget_again_after_a_warm_request_stalls(self, start, ready):
        first, restarted = Mock(), Mock()
        first.stdout.readline.return_value = restarted.stdout.readline.return_value = '["Worlds"]\n'
        start.side_effect = [first, restarted]
        ready.side_effect = [([first.stdout], [], []), ([], [], []), ([restarted.stdout], [], [])]
        with screen_reader(["read-screen"]) as recognize:
            self.assertEqual(recognize(Path("first.jpg")), "Worlds")
            self.assertEqual(recognize(Path("second.jpg")), "Worlds")
        self.assertEqual([c.args[3] for c in ready.call_args_list], [18, 8, 18])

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

    def test_full_width_focus_keeps_the_lan_badge_inside_the_crop(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "frame.png"
            crop = Path(folder) / "crop.png"
            frame = Image.new("RGB", (1280, 720))
            draw = ImageDraw.Draw(frame)
            draw.rectangle((26, 223, 1258, 348), outline="white", width=3)
            draw.rectangle((319, 302, 441, 328), fill="#93bbff")
            frame.save(source)

            self.assertTrue(focused_world_crop(source, crop, full_width=True))
            with Image.open(crop) as image:
                self.assertEqual(image.getpixel((123, 91)), (147, 187, 255))

    def test_v2670_scrolled_worlds_tab_underline_and_row_crop(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "v2670.png"
            crop = Path(folder) / "crop.png"
            frame = Image.new("RGB", (1280, 720))
            draw = ImageDraw.Draw(frame)
            draw.line((213, 101, 259, 101), fill="white", width=2)
            draw.rectangle((31, 345, 1162, 439), outline="white", width=2)
            draw.rectangle((174, 378, 220, 405), fill="#93bbff")
            frame.save(source)

            runner = LocalSmoke(Mock(report_dir=Path(folder)), Mock(), Mock(), Mock(), {})
            runner.current = source
            scrolled = "PLAY\nWorlds (17)\nRealms\nServers\nBack"
            self.assertTrue(runner.worlds_screen(scrolled))
            self.assertTrue(focused_world_crop(source, crop))
            with Image.open(crop) as image:
                self.assertEqual(image.getpixel((10, 25)), (147, 187, 255))

    def test_select_switch_rung_attaches_variation_and_skips_parked_rungs(self):
        rev = "d" * 40
        scenarios = [
            {"id": "companion-feed", "kind": "companion"},
            {"id": "companion-stay", "kind": "companion"},
            {"id": "causeway", "kind": "causeway"},
        ]
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            results = home / "bench/results" / rev
            results.mkdir(parents=True)
            for i in range(10):
                (results / f"bedrock-switch-feed-{i:02d}.json").write_text(json.dumps({
                    "revision": rev, "platform": "switch", "scope": "bedrock",
                    "finished_at": f"2026-12-11T00:00:{i:02d}+00:00",
                    "segments": {"companion-feed": {"runs": [{"outcome": "pass"}]}},
                }))
            # Production selects without a revision override. Use the same
            # installed-source receipt as the subsequent gameplay report.
            with patch("lane_supervisor.verified_revision", return_value=rev) as verified:
                chosen, meta = select_switch_rung(scenarios, {"next": 0, "outcomes": {}}, 1000, qa_home=home)
            verified.assert_called_once_with(Path(__file__).resolve().parent, "lane_supervisor.py")
            self.assertIsNotNone(chosen)
            self.assertNotEqual(chosen[1]["id"], "companion-feed")
            self.assertEqual(meta["rung_id"], "switch-stay-follow")
            self.assertIn("biome", meta["variation"])
            self.assertIn("time_of_day", meta["variation"])
            self.assertIn("weather", meta["variation"])

    @patch("local_smoke.time.sleep")
    @patch("local_smoke.focused_world_crop")
    def test_cold_worlds_navigation_reaches_rows_below_create(self, crop, _sleep):
        runner = Mock()
        runner.directory = Path("/unused")
        runner.args.world = "Disposable QA world"
        runner.args.world_ocr = []
        runner.wait.return_value = MENU
        runner.read_detail.return_value = {"lines": ["Disposable QA world"]}
        crop.side_effect = lambda *args: runner.control.press.call_count == 5
        LocalSmoke.select_copy(runner)
        self.assertEqual(runner.control.press.call_args_list, [call("down")] * 5)
        runner.activate_world.assert_called_once()

    def test_worlds_underline_verifies_tabs_when_a_banner_covers_play(self):
        screen = ("Split screen is unavailable\nConnect your controllers and try again.\n"
                  "Worlds (17)\nRealms\nSurvival LAN world\nServers\nCreate new world")
        with tempfile.TemporaryDirectory() as folder:
            runner = Mock(current=Path(folder) / "frame.png")
            frame = Image.new("RGB", (1280, 720))
            draw = ImageDraw.Draw(frame)
            draw.line((604, 135, 670, 135), fill="white")
            frame.save(runner.current)
            self.assertFalse(LocalSmoke.worlds_screen(runner, screen))
            draw.line((604, 135, 670, 135), fill="black")
            draw.line((200, 135, 264, 135), fill="white")
            frame.save(runner.current)
            self.assertTrue(LocalSmoke.worlds_screen(runner, screen))
            dialog = "Game controller required\nEach player requires a Pro Controller\n"
            self.assertFalse(LocalSmoke.worlds_screen(runner, dialog + screen))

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

    def test_causeway_waits_for_the_deferred_fixture_heading(self):
        initial = {"tick": 8901, "position": {"x": 15.5, "z": 268.5}, "rotation": {"y": 0},
                   "dog": "-8589934590", "playerDry": True, "dogDry": True}
        unaligned_ticks = range(8901, 9061, 10)
        unaligned = [{**initial, "tick": tick} for tick in unaligned_ticks]
        aligned = {**initial, "tick": 9061, "rotation": {"y": -90}}
        sample = Mock(side_effect=[*unaligned, aligned])
        with patch("lane_lan.time.monotonic", side_effect=[step / 2 for step in range(17)]):
            self.assertEqual(sample_causeway_start(sample), (aligned, "west"))
        self.assertEqual(sample.call_args_list, [call(), *(call(tick) for tick in unaligned_ticks)])

        sample = Mock(side_effect=unaligned[:2])
        with patch("lane_lan.time.monotonic", side_effect=[0, 0, 18]):
            with self.assertRaisesRegex(Blocked, "did not stage the reviewed dry path"):
                sample_causeway_start(sample)
        self.assertEqual(sample.call_args_list, [call(), call(8901)])

    def test_lan_server_only_accepts_the_scheduler_run_id_shape(self):
        script = Path(__file__).with_name("lane_server.sh")
        with tempfile.TemporaryDirectory() as folder:
            genuine = "supervised-causeway-20261201T214153970833Z"
            candidate = "supervised-causeway-candidate-20261201T214153970833Z"
            for run, expected in ((genuine, "Missing the reviewed causeway template"),
                                  (candidate, "causeway-candidate-template"),
                                  (genuine + "/../../", "Expected a generated disposable causeway run ID")):
                env = {**os.environ, "HOME": folder, "SSH_ORIGINAL_COMMAND": run}
                result = subprocess.run(["bash", str(script)], capture_output=True, env=env, text=True, timeout=4)
                self.assertEqual(result.returncode, 2)
                self.assertIn(expected, result.stderr)

    @patch("lane_companion.leave_owned", side_effect=Blocked("Stop before driving the client"))
    @patch("lane_companion.joined_lan")
    def test_rescue_timing_release_uses_only_its_verified_guest_fixture(self, lan, _leave):
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / "bds.log"
            log.write_text("MUSHROOM_SWITCH_COMPANION_PROBE_SHA256 " + "a" * 64 + "\n")
            lan.return_value.__enter__.return_value = (log, "hud")
            for expected, ticks in (("a" * 64, 30), ("b" * 64, 0)):
                with self.subTest(expected=expected):
                    args = Mock(companion_case="rescue", rescue_settle_ticks=30, rescue_release="verified",
                                rescue_probe_sha256=expected, lan={"server_version": "1.26.66.1",
                                                                  "addon_sha256": "f" * 64})
                    runner = Mock(args=args, report={"fixture_probe_sha256": "a" * 64})
                    with self.assertRaisesRegex(Blocked, "Stop before driving the client"):
                        verify_companion(runner, Mock())
                    self.assertEqual(args.rescue_settle_ticks, ticks)
                    self.assertEqual(runner.report["rescue_settle_ticks"], ticks)
                    self.assertEqual(runner.report["fixture_probe_sha256"], "a" * 64)
                    self.assertEqual(runner.report.get("rescue_release"), "verified" if ticks else None)


if __name__ == "__main__":
    unittest.main()
