import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
import zipfile

import ocr
from ocr import fixture_coordinates
import runner
import retail_scenarios


def tag(kind, name, data):
    return bytes([kind]) + struct.pack("<H", len(name)) + name + data


def make_fixture(path, *, valid=True):
    name = b"Original fixture"
    body = (tag(8, b"LevelName", struct.pack("<H", len(name)) + name)
            + tag(4, b"LastPlayed", bytes(8)) + tag(1, b"showcoordinates", b"\x00")
            + tag(1, b"MultiplayerGame" if valid else b"Missing", b"\x01"))
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("level.dat", struct.pack("<II", 10, len(body)) + body)
        archive.writestr("levelname.txt", name)
        archive.writestr("db/LOCK", "")
    return path


class RunnerTest(unittest.TestCase):
    def setUp(self):
        desktop = patch("runner.console_locked", return_value=False)
        self.desktop_locked = desktop.start()
        self.addCleanup(desktop.stop)

    def test_launch_waits_for_unlock_and_retries_once_on_the_open_desktop(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            runner.write_json(home / "config.json", {
                "worlds": tmp, "profile_directory": tmp, "fixture": str(home / "unused"),
                "fixture_sha256": "fixture", "client": "Retail test client",
            })
            rotation = home / "rotation.json"
            runner.write_json(rotation, {
                "retry_guard": {"witness": runner.CLIENT_LAUNCH, "attempts": 2, "probe_at": 1e12},
                "result": {"run": "old", "reason": "launch timed out", "scenario": "test"},
            })
            self.desktop_locked.side_effect = [True, False]
            with patch("runner.executable", return_value="true true") as executable, \
                    patch("runner.stage_world"), patch.object(runner.Session, "exercise", return_value={}) as exercise:
                runner.tick(home)
                self.assertEqual(runner.read_json(home / "status.json")["waiting_for"], "Mac desktop unlock")
                executable.assert_not_called()
                exercise.assert_not_called()
                runner.tick(home)
            exercise.assert_called_once()
            self.assertEqual(runner.read_json(home / "status.json")["status"], "passed")
            self.assertFalse(runner.read_json(rotation).get("desktop_locked"))

    def test_adoption_uses_the_active_keyboard_binding(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            fixture = make_fixture(home / "fixture.mcworld")
            settings = home / "minecraftpe/options.txt"
            settings.parent.mkdir()
            settings.write_text(
                "ctrl_fullkeyboardgameplay:0\n"
                "keyboard_type_0_key.use:67\nkeyboard_type_0_key.inventory:69\n"
                "keyboard_type_1_key.use:69\nkeyboard_type_1_key.inventory:67\n")
            assignment = retail_scenarios.Assignment("", "adopt", "Adopt", 1, fixture,
                                                       hashlib.sha256(fixture.read_bytes()).hexdigest())
            session = Mock(world=home / "minecraftWorlds" / runner.FOLDER,
                           config={"inventory_key": "e"})
            with patch.object(retail_scenarios, "expect_phase",
                              side_effect=["TEST BED READY", "TEST BED PLACED", "TEST DOG ADOPTED",
                                           "TEST MEAL VERIFIED", "TEST REOPEN VERIFIED"]):
                retail_scenarios.exercise_adoption(session, assignment)
            self.assertEqual([call.args for call in session.ui.call_args_list], [("key", "c")] * 3)

            settings.write_text(settings.read_text().replace("key.use:67", "key.use:-98"))
            session.reset_mock()
            with self.assertRaisesRegex(retail_scenarios.Blocked, "distinct.*Use"):
                retail_scenarios.exercise_adoption(session, assignment)
            session.prepare_fixture.assert_not_called()
            session.ui.assert_not_called()

    def test_staging_isolates_embedded_packs_and_rewrites_their_references(self):
        behavior = "39cd5d27-46ff-4535-8858-c031b7eee2f7"
        resources = "eca38482-d83d-4767-8fa9-73f548474fdb"
        module = "1cd4e75c-9de8-4960-8a64-53750fbf59c2"
        external = "80a1ef47-c94c-4a3d-aea1-b22343eef877"
        version = [0, 1, 16]
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            archive = make_fixture(directory / "test.mcworld")
            with zipfile.ZipFile(archive, "a") as fixture:
                fixture.writestr("behavior_packs/mod/manifest.json", json.dumps({
                    "header": {"uuid": behavior, "version": version},
                    "modules": [{"uuid": module}],
                    "dependencies": [{"uuid": resources, "version": version}, {"module_name": "@minecraft/server"}],
                }))
                fixture.writestr("resource_packs/mod/manifest.json", json.dumps({
                    "header": {"uuid": resources, "version": version}, "modules": [],
                }))
                fixture.writestr("world_behavior_packs.json", json.dumps([
                    {"pack_id": behavior, "version": version}, {"pack_id": external, "version": [1, 0, 0]},
                ]))
                fixture.writestr("world_resource_packs.json", json.dumps([{"pack_id": resources, "version": version}]))
                fixture.writestr("behavior_packs/mod/scripts/probe.js", "fixture script")
            world = directory / runner.FOLDER
            runner.stage_world(archive, world)
            packs = runner.fixture_pack_lists(world)
            manifest = runner.read_json(world / "behavior_packs/mod/manifest.json")
            self.assertEqual(packs["world_behavior_packs.json"][0]["pack_id"], manifest["header"]["uuid"])
            self.assertNotEqual(manifest["header"]["uuid"], behavior)
            self.assertNotEqual(manifest["modules"][0]["uuid"], module)
            self.assertEqual(manifest["dependencies"][0], {
                "uuid": packs["world_resource_packs.json"][0]["pack_id"], "version": version,
            })
            self.assertEqual(manifest["dependencies"][1], {"module_name": "@minecraft/server"})
            self.assertEqual(packs["world_behavior_packs.json"][1]["pack_id"], external)
            self.assertEqual((world / "behavior_packs/mod/scripts/probe.js").read_text(), "fixture script")
            runner.reset_world(archive, world)
            self.assertEqual(runner.fixture_pack_lists(world), packs)

    def test_pack_stack_comparison_ignores_order_and_formatting_but_not_content(self):
        a = {"world_behavior_packs.json": [{"pack_id": "a", "version": [1, 0, 0]},
                                           {"pack_id": "b", "version": [0, 1, 29]}]}
        b = {"world_behavior_packs.json": [{"pack_id": "b", "version": [0, 1, 29], "extra": 1},
                                           {"pack_id": "a", "version": [1, 0, 0]}]}
        self.assertTrue(runner.same_pack_stack(a, b))
        b["world_behavior_packs.json"][0]["version"] = [0, 1, 30]
        self.assertFalse(runner.same_pack_stack(a, b))

    def test_seeded_trail_replaces_the_legacy_probe_with_the_pinned_source(self):
        probe = "behavior_packs/bedrock_smoke_test/scripts/probe.js"
        marker = b"const TRAIL_SEED = -1;"
        with TemporaryDirectory() as tmp:
            archive = Path(tmp) / "template.mcworld"
            output = Path(tmp) / "seeded.mcworld"
            with zipfile.ZipFile(archive, "w") as template:
                template.writestr(probe, marker + b"\nlegacy probe")
                template.writestr("db/CURRENT", b"saved world")
            retail_scenarios.seeded_trail(archive, output, 536861000)
            with zipfile.ZipFile(output) as seeded:
                script = Path(retail_scenarios.__file__).with_name("companion-trail.js").read_bytes()
                self.assertEqual(seeded.read(probe), script.replace(marker, b"const TRAIL_SEED = 536861000;"))
                self.assertEqual(seeded.read("db/CURRENT"), b"saved world")

    def test_trail_waits_for_mushroom_and_saves_after_final_movement_has_settled(self):
        labels = ["TEST WALK EAST", "TEST WAIT FOR MUSHROOM", "TEST WAIT FOR MUSHROOM",
                  "TEST WALK SOUTH", "TEST WALK SOUTH", "TEST WALK WEST",
                  "TEST WALK WEST", "TEST TRAIL SETTLING", "TEST TRAIL VERIFIED"]
        session = Mock()
        session.read_fixture.side_effect = [[{"text": label}] for label in labels]
        with patch.object(retail_scenarios.time, "sleep"), patch.object(retail_scenarios, "expect_phase"):
            retail_scenarios.exercise_trail(session)
        self.assertEqual([call.args for call in session.ui.call_args_list],
                         [("key", "w"), ("key", "d"), ("key", "s")])
        session.save.assert_called_once_with()

    def test_rendered_reopen_failure_keeps_the_missing_dog_invariant(self):
        session = Mock()
        session.read_fixture.return_value = [{"text": "TEST DOG MISSING"}]
        session.waits_for.side_effect = lambda observed, *_, **__: observed()
        with self.assertRaises(retail_scenarios.GameplayFailure) as failure:
            retail_scenarios.expect_phase(session, "trail-reopened", "TEST TRAIL SAVED")
        self.assertEqual(failure.exception.invariant, "M1-exists")
        session.ui.assert_not_called()

    def test_rendered_trail_failure_keeps_the_original_identity_invariant(self):
        session = Mock()
        session.read_fixture.return_value = [{"text": "TEST WALK EAST"}, {"text": "TEST DOG IDENTITY"}]
        with patch.object(retail_scenarios.time, "sleep"):
            with self.assertRaises(retail_scenarios.GameplayFailure) as failure:
                retail_scenarios.exercise_trail(session)
        self.assertEqual(failure.exception.invariant, "M2-identity")
        session.ui.assert_not_called()

    def test_verified_pack_restart_continues_trails_but_another_client_repeats_inventory(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            fixtures = {retail_scenarios.TRAIL: {"fixture": "trail.mcworld", "sha256": "fixture"}}
            config = {"worlds": tmp, "profile_directory": tmp, "client": "Mac test",
                      "scenario_fixtures": fixtures, "fixture_sha256": "local"}
            runner.write_json(home / "config.json", config)
            runner.write_json(home / "rotation.json", {"preflight": [2, "original", "Mac test"]})
            pid, started, clock = 2, "original", 100000

            def change_packs(session, assignment):
                nonlocal pid, started
                pid, started = 3, "new pack"
                session.pid = pid
                return {"verified": ["same dog and health after reopen"]}

            def inventory(session):
                session.pid = pid
                return {}

            with (patch("runner.executable", side_effect=lambda *args, **kwargs:
                        started if args[0] == "/bin/ps" else "true true"),
                  patch("runner.client_pid", side_effect=lambda: pid),
                  patch("runner.verified_revision", return_value="rev"),
                  patch("runner.pending_assignment", return_value=None),
                  patch("runner.exercise_adoption", side_effect=change_packs) as play,
                  patch.object(runner.Session, "exercise", autospec=True, side_effect=inventory) as check,
                  patch("time.time", side_effect=lambda: clock)):
                runner.tick(home)
                clock += 60
                runner.tick(home)
                self.assertEqual(play.call_count, 2)
                check.assert_not_called()
                result = runner.read_json(home / "rotation.json")
                self.assertEqual(len(result["trail_history"]["played"]), 2)
                self.assertEqual(result["preflight"], [3, "new pack", "Mac test"])

                # Even a recycled PID with a different launch time needs its own preflight.
                started = "external restart"
                clock += 60
                runner.tick(home)
                check.assert_called_once()
                self.assertEqual(play.call_count, 2)

    def test_unverified_pack_restart_does_not_carry_the_previous_preflight(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            client = [2, "original", "Mac test"]
            fixtures = {retail_scenarios.TRAIL: {"fixture": "trail.mcworld", "sha256": "fixture"}}
            runner.write_json(home / "config.json", {"worlds": tmp, "profile_directory": tmp,
                              "client": "Mac test", "scenario_fixtures": fixtures})
            runner.write_json(home / "rotation.json", {"preflight": client})

            def interrupted(session, assignment):
                session.pid = 3
                raise runner.Blocked("Stopped before the reopened dog was verified.")

            with (patch("runner.executable", return_value="true true"), patch("runner.client_pid", return_value=2),
                  patch.object(runner.Session, "client_identity", side_effect=lambda pid: [pid, "original", "Mac test"]),
                  patch("runner.verified_revision", return_value="rev"),
                  patch("runner.pending_assignment", return_value=None),
                  patch("runner.exercise_adoption", side_effect=interrupted)):
                runner.tick(home)
            rotation = runner.read_json(home / "rotation.json")
            self.assertEqual(rotation["preflight"], client)
            self.assertEqual(rotation["trail_history"]["played"], {})
            self.assertEqual(rotation["result"]["status"], "blocked")

    def test_generated_routes_exhaust_six_real_trails_and_yield_to_assigned_work(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            client = {"version": "retail"}
            fixtures = {retail_scenarios.TRAIL: {"fixture": "trail.mcworld", "sha256": "fixture"}}
            config = {"worlds": tmp, "profile_directory": tmp, "client": "Mac test", "scenario_fixtures": fixtures}
            runner.write_json(home / "config.json", config)
            runner.write_json(home / "rotation.json", {"preflight": client})
            assigned = retail_scenarios.Assignment("direct", "adopt", "Adopt", 12345, home / "assigned", "other")
            clock = 100000
            with (patch("runner.executable", return_value="true true"), patch("runner.client_pid", return_value=2),
                  patch.object(runner.Session, "client_identity", return_value=client),
                  patch("runner.verified_revision", return_value="rev") as revision,
                  patch("runner.pending_assignment", return_value=None) as pending,
                  patch("runner.exercise_adoption", return_value={}) as play,
                  patch("time.time_ns", side_effect=range(7, 200, 6)), patch("time.time", side_effect=lambda: clock)):
                results = []
                for _ in range(6):
                    runner.tick(home)
                    results.append(runner.read_json(home / "rotation.json")["result"])
                    clock += 60
                # The shipped probe uses only these two residues to set its waypoints.
                routes = {(5 + r["seed"] % 3, 7 + r["seed"] % 2) for r in results}
                self.assertEqual(len(routes), 6)
                for i, result in enumerate(results):
                    self.assertEqual(result["draw"], {"axis": "trail-route", "seed": 1})
                    self.assertEqual(result["seed"], 1 + (1 + i) % 6)
                    self.assertEqual(sum(result["expected_novelty"].values()), 6 - i)
                    self.assertEqual(result["expected_novelty"][str(result["seed"])], 1)
                runner.tick(home)
                self.assertEqual(play.call_count, 6)
                self.assertEqual(runner.read_json(home / "status.json")["status"], "awaiting_work")
                pending.return_value = assigned
                runner.tick(home)
                self.assertEqual(play.call_args.args[1], assigned)
                clock += 60
                pending.return_value = None
                runner.tick(home)
                self.assertEqual(play.call_count, 7, "the direct assignment must not reset the trail history")
                clock += 6 * 3600
                runner.tick(home)
                self.assertEqual(play.call_count, 8)
                self.assertEqual(play.call_args.args[1].seed, results[0]["seed"])
                clock += 60
                revision.return_value = "new"
                runner.tick(home)
                self.assertEqual(play.call_args.args[1].seed, results[0]["seed"])

    def test_trail_block_does_not_count_as_play_and_changed_fixture_reopens_the_draw(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            fixtures = {retail_scenarios.TRAIL: {"fixture": "trail.mcworld", "sha256": "fixture"}}
            config = {"worlds": tmp, "profile_directory": tmp, "client": "Mac test", "scenario_fixtures": fixtures}
            runner.write_json(home / "config.json", config)
            runner.write_json(home / "rotation.json", {"preflight": "retail"})
            with (patch("runner.executable", return_value="true true"), patch("runner.client_pid", return_value=2),
                  patch.object(runner.Session, "client_identity", return_value="retail"),
                  patch("runner.pending_assignment", return_value=None),
                  patch("runner.exercise_adoption", side_effect=[retail_scenarios.Blocked("capture"),
                        retail_scenarios.GameplayFailure("care", "M6-care"), {}, {}]),
                  patch("time.time_ns", return_value=7)):
                results = []
                for i in range(4):
                    if i == 3:
                        fixtures[retail_scenarios.TRAIL]["sha256"] = "changed"
                        runner.write_json(home / "config.json", config)
                    with patch("time.time", return_value=100000 + i * 1000):
                        runner.tick(home)
                    results.append(runner.read_json(home / "rotation.json")["result"])
                self.assertEqual([r["status"] for r in results], ["blocked", "failed", "passed", "passed"])
                self.assertEqual(results[0]["seed"], results[1]["seed"])
                self.assertNotEqual(results[1]["seed"], results[2]["seed"])
                self.assertEqual(results[0]["seed"], results[3]["seed"])
                self.assertEqual(results[1]["mushroom_invariant"], "M6-care")

    def test_terminal_retail_receipt_keeps_the_fixture_invariant(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            identity = {"version": "test client"}
            assignment = retail_scenarios.Assignment("", "adopt", "Adopt", 1, home / "unused.mcworld", "fixture")
            runner.write_json(home / "config.json", {"worlds": tmp, "profile_directory": tmp,
                "client": "Retail test client", "scenario_fixtures": {retail_scenarios.ADOPTION: {}}})
            runner.write_json(home / "rotation.json", {"preflight": identity})
            with patch("runner.executable", return_value="true true"), patch("runner.client_pid", return_value=2), \
                    patch.object(runner.Session, "client_identity", return_value=identity), \
                    patch("runner.pending_assignment", return_value=assignment), \
                    patch("runner.exercise_adoption", side_effect=retail_scenarios.GameplayFailure("Lost health", "M6-care")):
                runner.tick(home)
            path, = (home / "evidence").glob("*/mac-bedrock-result.json")
            result = runner.read_json(path)
            self.assertEqual((result["status"], result["mushroom_invariant"]), ("failed", "M6-care"))

    def test_bounded_wait_keeps_polling_after_a_silent_helper_failure(self):
        reads = iter([runner.SilentHelper("The game window did not respond."), "Save & Quit"])

        def condition():
            value = next(reads)
            if isinstance(value, Exception):
                raise value
            return value

        session = runner.Session(Path("/qa"), {"worlds": "/w", "profile_directory": "/p"})
        with patch.object(runner.time, "sleep"):
            self.assertEqual(session.waits_for(condition, "never", seconds=10), "Save & Quit")

    def test_silent_helper_probe_is_asked_again_outside_bounded_waits(self):
        # The focus check before a key press is not inside waits_for.
        def done(code, stdout=""):
            return subprocess.CompletedProcess([], code, stdout, "")

        session = runner.Session(Path("/qa"), {"worlds": "/w", "profile_directory": "/p"})
        session.pid = 7
        replies = [done(1), done(0, "ASN:0x0-0x1:"), done(0, "pid = 8")]
        with patch.object(runner.subprocess, "run", side_effect=replies), patch.object(runner.time, "sleep"):
            self.assertFalse(session.client_in_foreground())

    def test_trail_pulse_skips_a_silent_helper_instead_of_failing(self):
        session = Mock()
        frames = iter([runner.SilentHelper("The game window did not respond."),
                       [{"text": "TEST WALK SOUTH"}], [{"text": "TEST WALK WEST"}], [{"text": "TEST TRAIL VERIFIED"}]])

        def read(proof):
            value = next(frames)
            if isinstance(value, Exception):
                raise value
            return value

        session.read_fixture.side_effect = read
        session.attached.return_value = set()
        with patch.object(retail_scenarios.time, "sleep"), patch.object(retail_scenarios, "expect_phase"):
            retail_scenarios.exercise_trail(session)
        self.assertEqual(session.read_fixture.call_count, 4)

    def test_silent_launch_press_is_not_repeated(self):
        failed = subprocess.CompletedProcess([], 1, "", "")
        with patch.object(runner.subprocess, "run", return_value=failed) as run, \
                patch.object(runner.time, "sleep"):
            with self.assertRaises(runner.SilentHelper):
                runner.executable("/qa/helper", "launch", attempts=1)
        self.assertEqual(run.call_count, 1)

    def test_world_inspection_retries_one_read_timeout(self):
        with patch.object(runner, "executable", side_effect=[
            subprocess.TimeoutExpired("lsof", 8), "n/qa/minecraftWorlds/test/db/LOCK\n"
        ]) as run:
            self.assertEqual(runner.open_files(123), [Path("/qa/minecraftWorlds/test/db/LOCK")])
        self.assertEqual(run.call_count, 2)

    def test_world_inspection_retries_a_silent_failed_read_while_the_world_loads(self):
        with patch.object(runner, "executable", side_effect=[
            runner.Blocked("The game window did not respond."),
            runner.Blocked("The game window did not respond."),
            "n/qa/minecraftWorlds/test/db/LOCK\n",
        ]) as run, patch.object(runner.time, "sleep"):
            self.assertEqual(runner.open_files(123), [Path("/qa/minecraftWorlds/test/db/LOCK")])
        self.assertEqual(run.call_count, 3)

    def test_world_inspection_uses_process_paths_without_blocking_mount_lookups(self):
        session = runner.Session(Path("/qa"), {
            "worlds": "/profile/minecraftWorlds", "profile_directory": "/profile", "game_directory": "/game",
        })
        session.pid = 123

        def inspect(*command):
            if "-b" not in command:
                raise subprocess.TimeoutExpired(command, 8)
            return f"p123\nn/profile/runtime.dll\nn/game/Minecraft.Windows.exe\nn{session.world}/db/LOCK\n"

        with patch.object(runner, "executable", side_effect=inspect) as run:
            self.assertTrue(session.in_fixture())
        run.assert_called_once_with("/usr/sbin/lsof", "-b", "-nP", "-p", "123", "-Fn")

    def test_retail_ocr_reads_adoption_instead_of_stalling_at_bed_placement(self):
        qa = Path.home() / "Library/Application Support/MushroomQA/mac-bedrock"
        if not (qa / "tessdata/eng.traineddata").is_file() or not (qa / "ocr-vendor").is_dir():
            self.skipTest("Requires the Mac Bedrock runner's pinned OCR dependencies")
        # Keep only the action bar from the frame where the retail trial stalled.
        frame = Path(__file__).with_name("test-fixtures") / "scenario-adopted.png"
        with patch.object(ocr, "__file__", str(qa / "ocr.py")):
            rows = ocr.read_frame(frame)
        self.assertEqual(rows, [{"text": "TEST DOG ADOPTED"}])

    def test_field_guide_is_dismissed_once_before_waiting_for_native_adoption(self):
        qa = Path.home() / "Library/Application Support/MushroomQA/mac-bedrock"
        if not (qa / "tessdata/eng.traineddata").is_file() or not (qa / "ocr-vendor").is_dir():
            self.skipTest("Requires the Mac Bedrock runner's pinned OCR dependencies")
        frame = Path(__file__).with_name("test-fixtures") / "scenario-field-guide.jpg"
        with patch.object(ocr, "__file__", str(qa / "ocr.py")):
            guide = ocr.read_frame(frame)
        self.assertEqual(guide, [{"text": "MUSHROOM FIELD GUIDE"}])

        session = runner.Session(Path("/qa"), {
            "worlds": "/profile/minecraftWorlds", "profile_directory": "/profile",
        })
        adopted = "TEST DOG ADOPTED"
        with patch.object(session, "read_fixture", side_effect=[guide, guide, [{"text": adopted}]]), \
                patch.object(session, "ui") as keyboard, patch("runner.time.sleep"):
            self.assertEqual(retail_scenarios.expect_phase(session, "adopted", adopted), adopted)
        keyboard.assert_called_once_with("key", "escape")

    def test_retail_ocr_recognizes_the_save_loading_dialog(self):
        qa = Path.home() / "Library/Application Support/MushroomQA/mac-bedrock"
        if not (qa / "tessdata/eng.traineddata").is_file() or not (qa / "ocr-vendor").is_dir():
            self.skipTest("Requires the Mac Bedrock runner's pinned OCR dependencies")
        frame = Path(__file__).with_name("test-fixtures") / "save-loading.png"
        with patch.object(ocr, "__file__", str(qa / "ocr.py")):
            rows = ocr.read_frame(frame)
        self.assertEqual([row["text"] for row in rows], ["Loading"])

    def test_retail_ocr_reads_the_same_position_before_save_and_after_reopen(self):
        qa = Path.home() / "Library/Application Support/MushroomQA/mac-bedrock"
        if not (qa / "tessdata/eng.traineddata").is_file() or not (qa / "ocr-vendor").is_dir():
            self.skipTest("Requires the Mac Bedrock runner's pinned OCR dependencies")
        # The archived captures have the same HUD geometry despite a shorter window.
        for phase in ("played", "reopened"):
            with self.subTest(phase=phase), patch.object(ocr, "__file__", str(qa / "ocr.py")):
                frame = Path(__file__).with_name("test-fixtures") / f"position-{phase}.png"
                self.assertEqual(runner.position(ocr.read_frame(frame)), (8, 221, 0))

    def test_save_with_a_stalled_loading_dialog_sends_no_input(self):
        session = runner.Session(Path("/qa"), {
            "worlds": "/profile/minecraftWorlds", "profile_directory": "/profile",
        })
        loading = [{"text": "Loading", "x": .50, "y": .41}]
        with patch.object(session, "attached", return_value={session.world}), \
                patch.object(session, "frame", return_value=loading), \
                patch.object(session, "ui") as keyboard, patch("runner.time.sleep"), \
                patch("runner.time.monotonic", side_effect=[0, 1, 100]):
            with self.assertRaisesRegex(runner.Blocked, "Loading dialog"):
                session.save()
        keyboard.assert_not_called()

    def test_save_force_quits_a_client_stuck_on_loading_before_save_and_quit(self):
        session = runner.Session(Path("/qa"), {"worlds": "/profile/minecraftWorlds", "profile_directory": "/profile"})
        session.pid = 123
        loading = [{"text": "Loading", "x": .50, "y": .41}]
        with patch.object(session, "attached", return_value={session.world}), \
                patch.object(session, "frame", return_value=loading), patch.object(session, "ui"), \
                patch.object(session, "waits_for", side_effect=runner.Blocked("Loading dialog")), \
                patch("runner.client_pid", return_value=123), patch("runner.os.kill") as kill:
            with self.assertRaisesRegex(runner.Blocked, "Loading dialog"):
                session.save()
        kill.assert_called_once_with(123, runner.signal.SIGTERM)

    def test_stalled_quit_preserves_disposable_timeline_and_scoped_thread_sample(self):
        with TemporaryDirectory() as root:
            session = runner.Session(Path(root), {"worlds": "/profile/minecraftWorlds", "profile_directory": "/profile"})
            session.pid = 123
            session.out = Path(root)
            pause = [{"text": "Save & Quit", "selected": True}]
            def frame(proof=None):
                return [{"text": "Loading"}] if proof and "stall" in proof else pause

            def sample(argv, **options):
                self.assertEqual(argv[:4], ["/usr/bin/sample", "123", "1", "10"])
                self.assertLessEqual(options["timeout"], 10)
                Path(argv[-1]).write_text("Path: /other/name\nCall graph:\n thread 0 waiting\nBinary Images:\n/other/path\n")
                return subprocess.CompletedProcess(argv, 0)

            def timeout(check, message, seconds):
                if seconds == 50:
                    self.assertFalse(check())
                    self.assertFalse(check())
                    raise runner.Blocked(message)
                return check()

            with patch.object(session, "attached", return_value={session.world}), \
                    patch.object(session, "frame", side_effect=frame), patch.object(session, "ui") as keyboard, \
                    patch.object(session, "waits_for", side_effect=timeout), patch("runner.client_pid", return_value=123), \
                    patch("runner.os.kill") as kill, patch("runner.subprocess.run", side_effect=sample) as run:
                with self.assertRaisesRegex(runner.Blocked, "disposable save did not close"):
                    session.save()
            kill.assert_called_once_with(123, runner.signal.SIGTERM)
            keyboard.assert_called_once_with("key", "enter")
            run.assert_called_once()
            packet = json.loads((session.out / "save-1.json").read_text())
            self.assertTrue(packet["loading"])
            self.assertEqual(packet["threads"], "captured")
            self.assertEqual([row["attached"] for row in packet["timeline"]], [True, True])
            self.assertNotIn("/profile", str(packet))
            self.assertIsNone(session.verified_progress_at)
            sample_file = session.out / "save-1-threads.txt"
            self.assertIn("thread 0 waiting", sample_file.read_text())
            self.assertNotIn("/other", sample_file.read_text())
            self.assertEqual(sample_file.stat().st_mode & 0o077, 0)

    def test_client_wedged_on_loading_after_quit_is_force_quit_once_for_a_fresh_start(self):
        for loading, pid, worlds, killed in ((True, 123, "own", True), (False, 123, "own", False),
                                             (True, 456, "own", False), (True, 123, "other", False)):
            with self.subTest(loading=loading, pid=pid, worlds=worlds), TemporaryDirectory() as root:
                session = runner.Session(Path(root), {"worlds": "/profile/minecraftWorlds", "profile_directory": "/profile"})
                session.pid = 123
                attached = {session.world} if worlds == "own" else {Path("/some/unrelated/world")}
                packet = {"loading": loading}
                with patch("runner.client_pid", return_value=pid), patch.object(session, "attached", return_value=attached), \
                        patch("runner.os.kill") as kill:
                    session.restart_wedged_client(packet)
                if killed:
                    kill.assert_called_once_with(123, runner.signal.SIGTERM)
                    self.assertTrue(packet["restarted"])
                else:
                    kill.assert_not_called()

    def test_save_diagnostics_stop_at_the_world_and_process_boundary(self):
        for pid, worlds in ((456, "own"), (123, "other"), (123, "none"), (123, "changes")):
            with self.subTest(pid=pid, worlds=worlds), TemporaryDirectory() as root:
                session = runner.Session(Path(root), {"worlds": "/profile/minecraftWorlds", "profile_directory": "/profile"})
                session.pid, session.out = 123, Path(root)
                own, other = {session.world}, {Path("/some/unrelated/world")}
                attachments = {"own": [own], "other": [other], "none": [set()], "changes": [own, other]}
                with patch("runner.client_pid", return_value=pid), patch.object(session, "frame", return_value=[{"text": "Loading"}]), \
                        patch.object(session, "attached", side_effect=attachments[worlds]), patch("runner.subprocess.run") as run, \
                        patch.object(session, "ui") as keyboard:
                    session.record_save_stall("save-1", {})
                keyboard.assert_not_called()
                run.assert_not_called()
                self.assertFalse((session.out / "save-1-threads.txt").exists())

    def test_sample_failure_or_world_switch_does_not_report_or_keep_the_sample(self):
        for change in (False, True):
            with self.subTest(change=change), TemporaryDirectory() as root:
                session = runner.Session(Path(root), {"worlds": "/profile/minecraftWorlds", "profile_directory": "/profile"})
                session.pid, session.out = 123, Path(root)
                own = {session.world}

                def sample(argv, **options):
                    Path(argv[-1]).write_text("Call graph:\n test trace\nBinary Images:\n")
                    if not change:
                        raise subprocess.TimeoutExpired("sample", 8)
                    return subprocess.CompletedProcess(argv, 0)

                packet = {}
                with patch("runner.client_pid", return_value=123), patch.object(session, "frame", return_value=[{"text": "Loading"}]), \
                        patch.object(session, "attached", side_effect=[own, own, set()]), \
                        patch("runner.subprocess.run", side_effect=sample) as run:
                    session.record_save_stall("save-1", packet)
                run.assert_called_once()
                self.assertNotEqual(packet.get("threads"), "captured")
                self.assertEqual(list(session.out.iterdir()), [])

    def test_close_records_each_save_and_yields_immediately_to_another_world(self):
        with TemporaryDirectory() as root:
            session = runner.Session(Path(root), {"worlds": "/profile/minecraftWorlds", "profile_directory": "/profile"})
            session.out = Path(root)
            with patch.object(session, "attached", side_effect=[{session.world}, set(), set(), {Path("/other")}]), \
                    patch("runner.time.sleep"), patch.object(session, "ui") as keyboard, \
                    patch.object(session, "record_save_stall") as capture:
                session.wait_for_save_close()
                session.wait_for_save_close()
                with self.assertRaises(runner.OtherWorldOpen):
                    session.wait_for_save_close()
            keyboard.assert_not_called()
            capture.assert_not_called()
            for n, expected in enumerate(([True, False], [False], []), 1):
                rows = json.loads((session.out / f"save-{n}.json").read_text())["timeline"]
                self.assertEqual([row["attached"] for row in rows], expected)
                self.assertTrue(all(row["elapsed_ms"] >= 0 for row in rows))

    def test_only_a_confirmed_loading_dialog_can_start_a_thread_sample(self):
        with TemporaryDirectory() as root:
            session = runner.Session(Path(root), {"worlds": "/profile/minecraftWorlds", "profile_directory": "/profile"})
            session.pid, session.out = 123, Path(root)
            with patch.object(session, "attached", return_value={session.world}), \
                    patch.object(session, "frame", return_value=[{"text": "Save & Quit"}]), \
                    patch("runner.client_pid", return_value=123), patch("runner.subprocess.run") as run:
                packet = {}
                session.record_save_stall("save-1", packet)
            self.assertEqual(packet, {"loading": False})
            run.assert_not_called()

    def test_client_that_exits_after_save_and_quit_is_relaunched_before_the_menu_check(self):
        session = runner.Session(Path("/qa"), {"worlds": "/profile/minecraftWorlds", "profile_directory": "/profile"})
        session.pid = 123
        pause = [{"text": "Save & Quit", "selected": True}]
        menu = [{"text": "Play", "x": .5, "y": .5, "selected": True}]

        def reconnect():
            session.pid = 456

        with patch.object(session, "in_fixture", return_value=True), \
                patch.object(session, "read_fixture", return_value=pause), \
                patch.object(session, "frame", side_effect=[pause, menu]), \
                patch.object(session, "ui"), patch.object(session, "wait_for_save_close"), patch.object(session, "publish"), \
                patch.object(session, "connect", side_effect=reconnect) as connect, \
                patch("runner.client_pid", return_value=456), \
                patch("runner.title_play_button", return_value=True), \
                patch("runner.fixture_pack_lists", return_value={}), patch("runner.time.sleep"):
            session.save()
        connect.assert_called_once()
        self.assertEqual(session.pid, 456)

    def test_save_uses_verified_focus_after_loading_clears(self):
        session = runner.Session(Path("/qa"), {
            "worlds": "/profile/minecraftWorlds", "profile_directory": "/profile",
        })
        loading = [{"text": "Loading", "x": .50, "y": .41}]
        pause = [{"text": "Save & Quit", "selected": True}]
        title = [{"text": "Play", "selected": True}]
        screens = iter([loading, []])
        with patch.object(session, "ui") as keyboard, patch("runner.time.sleep"), \
                patch.object(session, "attached", side_effect=lambda: set() if keyboard.called else {session.world}), \
                patch.object(session, "frame", side_effect=lambda proof=None: title if keyboard.called
                             else next(screens, pause)), patch("runner.write_json") as status:
            session.save()
            verified_at = status.call_args.args[1]["verified_progress_at"]
            session.publish("starting", "Waiting for the reopened world.")
            self.assertEqual(status.call_args.args[1]["verified_progress_at"], verified_at)
        keyboard.assert_called_once_with("key", "enter")
        self.assertEqual(session.progress, "save-closed")

    def test_save_presses_escape_again_when_the_first_one_was_dropped(self):
        session = runner.Session(Path("/qa"), {
            "worlds": "/profile/minecraftWorlds", "profile_directory": "/profile",
        })
        gameplay = [{"text": "Position: 141, 221, 242", "x": .1, "y": .2}]
        pause = [{"text": "Save & Quit", "selected": True}]
        title = [{"text": "Play", "selected": True}]
        keys = []

        def ui(kind, key):
            keys.append(key)

        def frame(proof=None):
            if "enter" in keys:
                return title
            return pause if keys.count("escape") >= 2 else gameplay

        with patch.object(session, "ui", side_effect=ui), patch("runner.time.sleep"), \
                patch.object(session, "attached", side_effect=lambda: set() if "enter" in keys else {session.world}), \
                patch.object(session, "frame", side_effect=frame), patch("runner.write_json"):
            session.save()
        self.assertEqual(keys, ["escape", "escape", "enter"])

    def test_save_waits_for_the_focus_highlight_before_pressing_down_again(self):
        session = runner.Session(Path("/qa"), {
            "worlds": "/profile/minecraftWorlds", "profile_directory": "/profile",
        })
        unfocused = [{"text": "Save & Quit", "selected": False}]
        focused = [{"text": "Save & Quit", "selected": True}]
        title = [{"text": "Play", "selected": True}]
        downs = []

        def ui(kind, key):
            if key == "down":
                downs.append(key)

        def frame(proof=None):
            if any(call.args[1] == "enter" for call in keyboard.call_args_list):
                return title
            if not downs:
                return unfocused
            # The highlight lands two frames after the key press.
            frame.reads += 1
            return focused if frame.reads > 2 else unfocused

        frame.reads = 0
        with patch.object(session, "ui", side_effect=ui) as keyboard, patch("runner.time.sleep"), \
                patch.object(session, "attached", side_effect=lambda: set() if any(
                    call.args[1] == "enter" for call in keyboard.call_args_list) else {session.world}), \
                patch.object(session, "frame", side_effect=frame), patch("runner.write_json"):
            session.save()
        self.assertEqual(downs, ["down"])

    def test_pinned_hud_distinguishes_slashed_zero_from_eight(self):
        class CroppedHud:
            size = (2400, 1368)

            def load(self):
                return self.pixels

        frame = CroppedHud()
        # Brightness samples from the reopened fixture at (7, 221, 0).
        samples = (
            (17, "11110 10001 11110 10000 10000 10000 10000 00000"),
            (199, "0 0 1 0 0 0 1 0"),
            (229, "11111 10001 00001 00010 00100 00100 00100 00000"),
            (257, "0 0 0 0 0 0 1 1"),
            (286, "01110 10001 00001 00110 01000 10001 11111 00000"),
            (315, "01110 10001 00001 00110 01000 10001 11111 00000"),
            (344, "00100 01100 00100 00100 00100 00100 11111 00000"),
            (373, "0 0 0 0 0 0 1 1"),
            (402, "01110 10001 10011 10101 11001 10001 01110 00000"),
            (431, "00 00 00 00 00 00 00 00"),
        )
        rows = (302, 307, 312, 317, 321, 326, 330, 335)

        def cells(x, signature):
            return {
                (round(x + 4.8 * column), y): 240 if value == "1" else 30
                for y, row in zip(rows, signature.split())
                for column, value in enumerate(row)
            }

        frame.pixels = {}
        for x, signature in samples:
            frame.pixels.update(cells(x, signature))
        for height in (1354, 1365, 1368):
            with self.subTest(height=height):
                frame.size = (2400, height)
                self.assertEqual(fixture_coordinates(frame), "position: 7, 221, 0")
        frame.pixels.update(cells(402, "01110 10001 10001 01110 10001 10001 01110 00000"))
        self.assertEqual(runner.position([{"text": fixture_coordinates(frame)}]), (7, 221, 8))
        # A six is read from its pixels; Tesseract mistakes the slashed zero for one.
        frame.pixels.update(cells(229, "00110 01000 10000 11110 10001 10001 01110 00000"))
        frame.pixels.update(cells(402, "01110 10001 10011 10101 11001 10001 01110 00000"))
        self.assertEqual(fixture_coordinates(frame), "position: 6, 221, 0")
        frame.pixels[(431, 302)] = 240
        self.assertIsNone(fixture_coordinates(frame))

    def test_staging_preserves_other_worlds_and_starts_from_same_fixture(self):
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            archive = make_fixture(directory / "fixture.mcworld")
            world = directory / runner.FOLDER
            neighbor = directory / "Player World"
            neighbor.mkdir()
            runner.stage_world(archive, world)
            data = (world / "level.dat").read_bytes()
            self.assertEqual(struct.unpack("<I", data[4:8])[0], len(data) - 8)
            self.assertIn(tag(1, b"showcoordinates", b"\x01"), data)
            self.assertIn(tag(1, b"MultiplayerGame", b"\x00"), data)
            self.assertEqual((world / "levelname.txt").read_text(), runner.TITLE)
            (world / "db/new").touch()
            runner.reset_world(archive, world)
            self.assertFalse((world / "db/new").exists())
            self.assertTrue(neighbor.is_dir())

    def test_failed_reset_restores_previous_save(self):
        with TemporaryDirectory() as tmp:
            directory = Path(tmp)
            world = directory / runner.FOLDER
            runner.stage_world(make_fixture(directory / "good.mcworld"), world)
            (world / "db/persisted").touch()
            with self.assertRaisesRegex(runner.Blocked, "MultiplayerGame"):
                runner.reset_world(make_fixture(directory / "bad.mcworld", valid=False), world)
            self.assertTrue((world / "db/persisted").is_file())
            (world / "levelname.txt").write_text("Player World")
            with self.assertRaisesRegex(runner.Blocked, "different world"):
                runner.reset_world(directory / "good.mcworld", world)

    def test_world_title_does_not_match_a_copy(self):
        row = lambda text: {"text": text, "x": 0.2, "y": 0.2}
        frame = [row("Worlds (16)"), row("Mushroom Mac QA - Copy"), row("Mushroom Mac QA")]
        self.assertTrue(runner.worlds_menu(frame))
        self.assertEqual(runner.exact_label(frame, runner.TITLE), frame[2])
        self.assertIsNone(runner.exact_label(frame + [frame[2]], runner.TITLE))
        self.assertEqual(runner.position([row("Position: 19, 65, -30")]), (19, 65, -30))

    def test_permission_failure_publishes_actual_blocker_without_launching(self):
        screen = "Screen & System Audio Recording"
        for response, pid, reason in [
            ("true false", None, f"Enable {screen}"),
            ("false true", None, "Enable Accessibility"),
            ("false false", None, f"Enable Accessibility and {screen}"),
            ("false false", 421, f"Enable {screen}"),
            ("true", None, "unexpected response"),
            ("unexpected true", None, "unexpected response"),
            (subprocess.TimeoutExpired("permissions", 8), None, "permission check failed"),
        ]:
            with self.subTest(response=response, pid=pid), TemporaryDirectory() as tmp:
                home = Path(tmp)
                runner.write_json(home / "config.json", {
                    "worlds": tmp, "profile_directory": tmp, "fixture": str(home / "unused"),
                    "fixture_sha256": "fixture", "client": "Retail test client",
                })
                runner.write_json(home / "status.json", {"status": "passed", "run": "previous"})
                with patch("runner.executable", side_effect=[response]) as executable, \
                        patch("runner.client_pid", return_value=pid), patch("runner.stage_world") as stage, \
                        patch.object(runner.Session, "exercise", return_value={}):
                    runner.tick(home)
                self.assertEqual(executable.call_count, 1)
                stage.assert_not_called()
                status = runner.read_json(home / "status.json")
                self.assertEqual(status["status"], "blocked")
                self.assertNotIn("run", status)
                if reason.startswith("Enable"):
                    self.assertEqual(status["reason"], f"{reason} for the Mushroom Mac QA helper.")
                else:
                    self.assertIn(reason, status["reason"])

    def test_a_running_client_can_use_background_keys_without_launcher_access(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            runner.write_json(home / "config.json", {
                "worlds": tmp, "profile_directory": tmp, "fixture": str(home / "unused"),
                "fixture_sha256": "fixture", "client": "Retail test client",
            })
            with patch("runner.executable", return_value="false true"), patch("runner.client_pid", return_value=421), \
                    patch("runner.stage_world"), patch.object(runner.Session, "exercise", return_value={}) as exercise:
                runner.tick(home)
            exercise.assert_called_once()
            self.assertEqual(runner.read_json(home / "status.json")["status"], "passed")

    def test_world_alias_distinguishes_separate_fixtures_from_lookalikes(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            session = runner.Session(home, {"worlds": folder, "profile_directory": folder})
            session.world.mkdir()
            (session.world / "levelname.txt").write_text(runner.TITLE)
            frame = [{"text": "F Worlds (17>", "x": .18, "y": .17},
                     {"text": "Mushroom Mac OA", "x": .42, "y": .67},
                     {"text": "Mushroom Mac DA", "x": .42, "y": .67}]
            self.assertEqual(session.fixture_row(frame), frame[1])
            neighbor = home / "other"
            neighbor.mkdir()
            (neighbor / "levelname.txt").write_text("Mushroom Mac Squirrel")
            self.assertEqual(session.fixture_row(frame), frame[1])
            (neighbor / "levelname.txt").write_text("Mushroom Mac OA Copy")
            self.assertIsNone(session.fixture_row(frame))
            (neighbor / "levelname.txt").write_text("Mushroom Mac QA-Copy")
            self.assertIsNone(session.fixture_row(frame))
            frame[1]["text"] = runner.TITLE
            self.assertIsNone(session.fixture_row(frame))

    def test_world_is_never_opened_without_visible_focus(self):
        session = runner.Session(Path("/example"), {"worlds": "/example", "profile_directory": "/example"})
        tile = {"text": runner.TITLE, "x": .42, "y": .59, "selected": False}
        with patch.object(session, "frame", return_value=[tile]), patch.object(session, "attached", return_value=set()), \
                patch.object(session, "fixture_row", return_value=tile), patch.object(session, "ui") as keyboard:
            with self.assertRaisesRegex(runner.Blocked, "could not verify focus"):
                session.enter()
        self.assertNotIn(("key", "enter"), [call.args for call in keyboard.call_args_list])

    def test_world_navigation_can_move_left_from_a_later_fixture(self):
        session = runner.Session(Path("/example"), {"worlds": "/example", "profile_directory": "/example"})
        # Each of the three visible world tiles has a Play and Edit stop.
        focused = 5
        pressed = []

        def key(_, name):
            nonlocal focused
            pressed.append(name)
            if name == "left":
                focused = max(0, focused - 1)
            if name == "right":
                focused = min(5, focused + 1)
            if name == "enter":
                self.assertEqual(focused, 0)

        def frame(*_):
            return [{"text": runner.TITLE, "x": .10, "y": .677, "selected": focused == 0}]

        with patch.object(session, "frame", side_effect=frame), \
                patch.object(session, "attached", return_value=set()), \
                patch.object(session, "fixture_row", side_effect=lambda rows: rows[0]), \
                patch.object(session, "in_fixture", return_value=True), patch.object(session, "ui", side_effect=key):
            session.enter(expect_position=False)
        self.assertEqual(pressed[-1], "enter")
        self.assertEqual(pressed.count("left"), 5)

    def test_enter_is_repeated_when_the_focused_world_tile_stays_on_screen(self):
        session = runner.Session(Path("/example"), {"worlds": "/example", "profile_directory": "/example"})
        tile = [{"text": runner.TITLE, "x": .10, "y": .677, "selected": True}]
        waits = [runner.Blocked("late"), runner.Blocked("late"), True]
        def waits_for(*_a, **_k):
            result = waits.pop(0)
            if isinstance(result, Exception):
                raise result
            return result
        with patch.object(session, "waits_for", side_effect=waits_for), \
                patch.object(session, "frame", return_value=tile), \
                patch.object(session, "fixture_row", side_effect=lambda rows: rows[0]), \
                patch.object(session, "ui") as keyboard:
            session.open_focused_world()
        self.assertEqual(keyboard.call_count, 2)
        keyboard.assert_called_with("key", "enter")

    def test_worlds_header_does_not_start_title_keyboard_navigation(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            session = runner.Session(home, {"worlds": folder, "profile_directory": folder})
            session.world.mkdir()
            (session.world / "levelname.txt").write_text(runner.TITLE)
            header = [{"text": "PLAY", "x": .50, "y": .073}]
            worlds = [*header, {"text": "Worlds (3)", "x": .18, "y": .176},
                      {"text": runner.TITLE, "x": .10, "y": .677, "selected": True}]
            with patch.object(session, "frame", side_effect=[header] * 3 + [worlds] * 10), \
                    patch.object(session, "attached", return_value=set()), \
                    patch.object(session, "in_fixture", return_value=True), \
                    patch.object(session, "ui") as keyboard, patch("runner.time.sleep"):
                session.enter(expect_position=False)
            keyboard.assert_called_once_with("key", "enter")

    def test_title_notice_is_dismissed_once_before_looking_for_play(self):
        session = runner.Session(Path("/example"), {"worlds": "/example", "profile_directory": "/example"})
        session.pid = 7
        banner = [{"text": "Dismiss", "title_notice": True}]
        play = [{"text": "Play", "selected": True}]
        with patch.object(session, "frame", side_effect=[banner, banner, play]), \
                patch.object(session, "attached", return_value=set()), patch.object(session, "ui") as keyboard:
            self.assertFalse(session.menu_frame())
            self.assertFalse(session.menu_frame())
            self.assertEqual(session.menu_frame(), play)
        keyboard.assert_called_once_with("key", "escape")

    def test_dismiss_text_alone_or_an_open_world_never_sends_escape(self):
        session = runner.Session(Path("/example"), {"worlds": "/example", "profile_directory": "/example"})
        session.pid = 7
        ordinary = [{"text": "Dismiss"}]
        with patch.object(session, "frame", side_effect=[ordinary, [{"text": "Dismiss", "title_notice": True}]]), \
                patch.object(session, "attached", return_value={Path("/other")}), patch.object(session, "ui") as keyboard:
            self.assertEqual(session.menu_frame(), ordinary)
            self.assertFalse(session.menu_frame())
        keyboard.assert_not_called()

    def test_only_anchored_title_play_has_a_focus_witness(self):
        heading = {"text": "Play", "x": .50, "y": .073}
        realms = {"text": "Realms", "x": .51, "y": .170}
        play = {"text": "Play", "x": .50, "y": .535, "selected": False}
        self.assertIsNone(runner.title_play_button([heading, realms]))
        self.assertEqual(runner.title_play_button([play]), play)

    def test_reopen_waits_for_gameplay_when_the_database_handle_briefly_disappears(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            session = runner.Session(home, {"worlds": folder, "profile_directory": folder})
            session.world.mkdir()
            (session.world / "levelname.txt").write_text(runner.TITLE)
            menu = [{"text": "Worlds (5)", "x": .18, "y": .176},
                    {"text": runner.TITLE, "x": .10, "y": .677, "selected": True}]
            fixture = {session.world}
            with patch.object(session, "attached", side_effect=[set(), fixture, fixture, set(), fixture]), \
                    patch.object(session, "frame", side_effect=[menu, menu, [], [{"text": "TEST REOPEN VERIFIED"}]]), \
                    patch.object(session, "ui") as keyboard, patch("runner.time.sleep"):
                session.enter(expect_position=False)
                marker = retail_scenarios.expect_phase(session, "reopened", "TEST REOPEN VERIFIED",
                                                       allow_loading=True)
                self.assertEqual(marker, "TEST REOPEN VERIFIED")
            keyboard.assert_called_once_with("key", "enter")

    def test_fixture_loading_never_uses_another_world_or_weakens_gameplay_checks(self):
        home = Path("/example")
        session = runner.Session(home, {"worlds": str(home), "profile_directory": str(home)})
        with patch.object(session, "attached", side_effect=[{home / "personal"}, set()]), \
                patch.object(session, "frame") as frame:
            with self.assertRaisesRegex(runner.Blocked, "no longer the open world"):
                session.read_fixture(allow_loading=True)
            with self.assertRaisesRegex(runner.Blocked, "no longer the open world"):
                session.read_fixture()
        frame.assert_not_called()

    def test_native_capture_and_ocr_are_independently_bounded(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            session = runner.Session(home, {"worlds": folder, "profile_directory": folder})
            session.out = home
            with patch("runner.executable") as capture, patch("runner.LineWorker") as ocr:
                ocr.return_value.request.return_value = b"[]"
                self.assertEqual(session.frame(), [])
                capture.assert_called_once_with(session.bin, "capture", str(session.pid), str(home / "latest.jpg"),
                                                timeout=15)
                ocr.return_value.request.assert_called_once_with(json.dumps(str(home / "latest.jpg")), timeout=20)

    def test_frame_retries_a_failed_native_capture_before_reading_text(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            session = runner.Session(home, {"worlds": folder, "profile_directory": folder})
            session.out = home
            error = runner.Blocked("Failed to start stream due to audio/video capture failure")
            with patch.object(session, "ui", side_effect=[error, None]) as capture, \
                    patch.object(session, "read_text", return_value=[]) as ocr, patch("runner.time.sleep"):
                self.assertEqual(session.frame("trail"), [])
                self.assertEqual(capture.call_count, 2)
                ocr.assert_called_once_with(home / "trail.jpg")
            with patch.object(session, "ui", side_effect=error) as capture, \
                    patch.object(session, "read_text") as ocr, patch("runner.time.sleep"):
                with self.assertRaisesRegex(runner.Blocked, "Failed to start stream"):
                    session.frame("trail")
                self.assertEqual(capture.call_count, 2)
                ocr.assert_not_called()

    def test_frame_recaptures_after_ocr_worker_fails_on_the_first_image(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            session = runner.Session(home, {"worlds": folder, "profile_directory": folder})
            session.out = home
            frames = iter([b"unreadable transition", b"readable pause menu"])
            pause = [{"text": "Save & Quit", "selected": True}]
            first_worker, next_worker = Mock(), Mock()

            def capture(mode, path):
                self.assertEqual(mode, "capture")
                path.write_bytes(next(frames))

            def recognize(image, *, timeout):
                if Path(json.loads(image)).read_bytes() == b"unreadable transition":
                    raise TimeoutError("Worker did not return a complete response.")
                return json.dumps(pause).encode()

            first_worker.request.side_effect = next_worker.request.side_effect = recognize
            with patch.object(session, "ui", side_effect=capture) as ui, \
                    patch("runner.LineWorker", side_effect=[first_worker, next_worker]):
                self.assertEqual(session.frame("save-menu"), pause)
            self.assertEqual(ui.call_count, 2)
            first_worker.close.assert_called_once_with()
            next_worker.request.assert_called_once()

    def test_dispatch_is_independent_of_desktop_input(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            runner.write_json(home / "config.json", {
                "worlds": tmp, "profile_directory": tmp, "fixture": str(home / "unused"),
                "fixture_sha256": "fixture", "client": "Retail test client",
            })
            with patch("runner.executable", return_value="true true") as executable, \
                    patch("runner.stage_world"), patch.object(runner.Session, "exercise", return_value={}) as exercise:
                runner.tick(home)
            exercise.assert_called_once()
            self.assertEqual([args.args[-1] for args in executable.call_args_list], ["permissions"])
            self.assertEqual(runner.read_json(home / "status.json")["status"], "passed")

    def test_two_stalls_at_same_witness_hold_until_verified_recovery(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            runner.write_json(home / "config.json", {
                "worlds": tmp, "profile_directory": tmp, "fixture": str(home / "unused"),
                "fixture_sha256": "fixture", "client": "Retail test client",
            })
            def failed_attempt(session):
                session.progress = "visible-window"
                raise runner.Blocked("timeout" if exercise.call_count == 1 else "different wording")

            with patch("runner.executable", return_value="true true"), \
                    patch.object(runner.Session, "exercise", autospec=True, side_effect=failed_attempt) as exercise, \
                    patch.object(runner.Session, "recovery_witness", create=True, return_value=False) as recover, \
                    patch("runner.time.time", side_effect=[1000, 1000, 2000, 2000, 3000, 4000, 4000]):
                runner.tick(home)
                runner.tick(home)
                runner.tick(home)
                self.assertEqual(exercise.call_count, 2)
                self.assertEqual(len(list((home / "evidence").iterdir())), 2)
                self.assertEqual(runner.read_json(home / "rotation.json")["retry_guard"]["witness"], "visible-window")
                recover.return_value = True
                exercise.side_effect = None
                exercise.return_value = {}
                runner.tick(home)
                self.assertEqual(exercise.call_count, 3)
                self.assertEqual(runner.read_json(home / "status.json")["status"], "passed")

    def test_background_input_waits_for_a_briefly_foreground_client(self):
        # mushroom-review-2061a049e0051e9d23e0ad7e
        session = runner.Session(Path("/example"), {"worlds": "/example", "profile_directory": "/example"})
        session.pid = 1234
        with patch.object(session, "client_in_foreground", side_effect=[True, True, False]) as probe, \
                patch("runner.time.sleep") as sleep:
            session.ensure_background()
        self.assertEqual(probe.call_count, 3)
        self.assertEqual(sleep.call_count, 2)

    def test_background_input_blocks_when_the_client_stays_in_the_foreground(self):
        session = runner.Session(Path("/example"), {"worlds": "/example", "profile_directory": "/example"})
        session.pid = 1234
        clock = iter(range(0, 1000, 20))
        with patch.object(session, "client_in_foreground", return_value=True), \
                patch("runner.time.sleep"), patch("runner.time.monotonic", side_effect=lambda: next(clock)):
            with self.assertRaisesRegex(runner.Blocked, "foreground"):
                session.ensure_background()

    def test_background_input_yields_when_a_different_save_is_open(self):
        session = runner.Session(Path("/example"), {"worlds": "/example", "profile_directory": "/example"})
        session.pid = 1234
        with patch.object(session, "attached", return_value={Path("/example/personal")}), \
                patch("runner.executable") as send:
            with self.assertRaisesRegex(runner.Blocked, "different world"):
                session.ui("key", "w")
        send.assert_not_called()

    def test_alternating_blockers_cannot_reset_the_same_checkpoint_budget(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            runner.write_json(home / "config.json", {
                "worlds": folder, "profile_directory": folder, "fixture": "unused",
                "fixture_sha256": "fixture", "client": "Retail test client",
            })
            witnesses = iter(["visible-window", "dispatch", "visible-window"])
            def stall(session):
                session.progress = next(witnesses)
                raise runner.Blocked("No next witness")
            with patch("runner.executable", return_value="true true"), \
                    patch("runner.time.time") as clock, \
                    patch.object(runner.Session, "exercise", autospec=True, side_effect=stall), \
                    patch.object(runner.Session, "recovery_witness", return_value=False):
                for now in (1000, 2000, 3000, 4000):
                    clock.return_value = now
                    runner.tick(home)
            self.assertEqual(len(list((home / "evidence").iterdir())), 3)
            self.assertEqual(runner.read_json(home / "rotation.json")["retry_guard"]["attempts"], 2)

    def test_recovery_probes_for_readiness_without_touching_any_open_world(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            session = runner.Session(home, {"worlds": folder, "profile_directory": folder, "client": "Retail"})
            guard = {"witness": "visible-window", "client": [10, "original launch", "Retail"]}
            with patch("runner.client_pid", return_value=10), patch("runner.executable", return_value="original launch"), \
                    patch.object(session, "attached", side_effect=[{home / "other-world"}, set(), set()]), \
                    patch.object(session, "frame", side_effect=[[], [{"text": "Play", "selected": False}]]) as capture, \
                    patch.object(session, "start_keys") as keys:
                self.assertFalse(session.recovery_witness(guard))
                capture.assert_not_called()
                self.assertFalse(session.recovery_witness(guard))
                self.assertTrue(session.recovery_witness(guard))
                keys.assert_not_called()

    def test_a_closed_client_releases_the_hold(self):
        with TemporaryDirectory() as folder:
            session = runner.Session(Path(folder), {"worlds": folder, "profile_directory": folder, "client": "Retail"})
            guard = {"witness": "visible-window", "client": [10, "original launch", "Retail"]}
            with patch("runner.client_pid", return_value=None), patch.object(session, "frame") as capture:
                self.assertTrue(session.recovery_witness(guard))
                capture.assert_not_called()

    def test_a_client_that_failed_at_play_does_not_release_its_own_hold(self):
        with TemporaryDirectory() as folder:
            session = runner.Session(Path(folder), {"worlds": folder, "profile_directory": folder, "client": "Retail"})
            guard = {"witness": runner.CLIENT_LAUNCH, "client": None}
            with patch("runner.client_pid", return_value=None), patch("runner.executable") as command:
                self.assertFalse(session.recovery_witness(guard))
                command.assert_not_called()

    def test_a_rebuilt_launcher_releases_a_hold_from_the_previous_helper(self):
        with TemporaryDirectory() as folder:
            session = runner.Session(Path(folder), {"worlds": folder, "profile_directory": folder})
            helper = Path(session.bin)
            helper.parent.mkdir(parents=True)
            helper.touch()
            os.utime(helper, (105, 105))
            with patch("runner.client_pid", return_value=None), patch("runner.executable") as command:
                guard = {"witness": runner.CLIENT_LAUNCH, "client": None, "opened_at": 100}
                self.assertTrue(session.recovery_witness(guard))
                guard["opened_at"] = 105
                self.assertFalse(session.recovery_witness(guard))
                command.assert_not_called()

    def test_connect_retries_when_blockintosh_has_not_restored_play(self):
        home = Path("/example")
        session = runner.Session(home, {"worlds": str(home), "profile_directory": str(home),
                                        "profile_name": "Mushroom QA", "build_label": "1.26.65.1"})
        unavailable = runner.Blocked("Blockintosh's Play view is unavailable.")
        menu = [{"text": "Worlds", "x": .19, "y": .17}]
        with patch("runner.client_pid", side_effect=[None, None, 42]), \
                patch("runner.executable", side_effect=[unavailable, ""]) as launch, \
                patch.object(session, "attached", return_value=set()), \
                patch.object(session, "frame", return_value=menu):
            self.assertEqual(session.connect(), menu)
        self.assertEqual(session.pid, 42)
        self.assertEqual(launch.call_count, 2)
        self.assertEqual(launch.call_args_list[0], launch.call_args_list[1])

    def test_connect_rechecks_for_a_client_before_retrying_play(self):
        home = Path("/example")
        session = runner.Session(home, {"worlds": str(home), "profile_directory": str(home),
                                        "profile_name": "Mushroom QA", "build_label": "1.26.65.1"})
        unavailable = runner.Blocked("Blockintosh's Play view is unavailable.")
        with patch("runner.client_pid", side_effect=[None, 42]), \
                patch("runner.executable", side_effect=unavailable) as launch, \
                patch.object(session, "attached", return_value=set()), \
                patch.object(session, "frame", return_value=[{"text": "Play", "selected": False}]):
            session.connect()
        self.assertEqual(session.pid, 42)
        launch.assert_called_once()

    def test_connect_does_not_repeat_an_uncertain_play_action(self):
        home = Path("/example")
        session = runner.Session(home, {"worlds": str(home), "profile_directory": str(home),
                                        "profile_name": "Mushroom QA", "build_label": "1.26.65.1"})
        for error, attempts in (
            (runner.Blocked("Blockintosh's Play view is unavailable."), 2),
            (runner.Blocked("Blockintosh did not accept the Play action."), 1),
            (subprocess.TimeoutExpired("launch", 15), 1),
        ):
            with self.subTest(error=error), patch("runner.client_pid", return_value=None), \
                    patch("runner.executable", side_effect=error) as launch:
                with self.assertRaises(type(error)):
                    session.connect()
                self.assertEqual(launch.call_count, attempts)

    def test_managed_tick_launches_the_pinned_client_and_records_its_identity(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            runner.write_json(home / "config.json", {
                "worlds": folder, "profile_directory": folder, "fixture": "unused",
                "fixture_sha256": "fixture", "client": "Retail test client",
                "profile_name": "Mushroom QA", "build_label": "1.26.70.3",
                "scenario_fixtures": {"trail": "fixture"},
            })
            def play_fixture(session):
                session.connect()
                self.assertEqual(session.pid, 42)
                return {}

            with patch("runner.client_pid", side_effect=[None, None, 42]), \
                    patch("runner.executable", side_effect=["true true", "", "first launch"]) as command, \
                    patch.object(runner.Session, "attached", return_value=set()), \
                    patch.object(runner.Session, "frame", return_value=[{"text": "Play", "selected": False}]), \
                    patch.object(runner.Session, "exercise", autospec=True, side_effect=play_fixture):
                runner.tick(home)

            self.assertEqual(runner.read_json(home / "status.json")["status"], "passed")
            self.assertEqual(command.call_args_list[1].args[1:], ("launch", "Mushroom QA", "1.26.70.3"))
            self.assertEqual(runner.read_json(home / "rotation.json")["preflight"],
                             [42, "first launch", "Retail test client"])

    def test_operator_world_wait_does_not_back_off_future_attempts(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            runner.write_json(home / "config.json", {
                "worlds": tmp, "profile_directory": tmp, "fixture": str(home / "unused"),
            })
            with patch("runner.executable", return_value="true true"), patch("runner.stage_world"), \
                    patch.object(runner.Session, "exercise", side_effect=runner.OtherWorldOpen):
                runner.tick(home)
            self.assertIn("Another Bedrock world is open", runner.read_json(home / "status.json")["reason"])
            self.assertFalse((home / "rotation.json").exists())
            self.assertFalse(list((home / "evidence").iterdir()))

    def test_cold_start_waits_for_menu_before_resetting_fixture(self):
        home = Path("/example")
        archive = home / "fixture.mcworld"
        session = runner.Session(home, {"worlds": str(home), "profile_directory": str(home),
                                        "fixture": str(archive)})
        with patch.object(session, "connect"), patch.object(session, "attached", return_value=set()), \
                patch.object(session, "frame", side_effect=[[], [{"text": "Play", "selected": False}]]) as capture, \
                patch("runner.time.sleep"), patch("runner.stage_world") as reset, \
                patch.object(session, "enter", side_effect=runner.Blocked("end of setup check")):
            with self.assertRaisesRegex(runner.Blocked, "end of setup check"):
                session.exercise()
        self.assertEqual(capture.call_count, 2)
        reset.assert_called_once_with(archive, session.world)

    def test_changed_fixture_pack_list_restarts_only_the_idle_qa_client(self):
        home = Path("/example")
        archive = home / "fixture.mcworld"
        session = runner.Session(home, {"worlds": str(home), "profile_directory": str(home)})
        session.pid = 42
        menu = [{"text": "Worlds", "x": 0.19, "y": 0.17}]
        previous = {"world_behavior_packs.json": [{"pack_id": "stale", "version": [0, 1, 17]}]}
        staged = {"world_behavior_packs.json": [{"pack_id": "qa", "version": [0, 1, 16]}]}
        for first in (previous, staged):
            with self.subTest(first=first), patch.object(session, "connect") as connect, \
                    patch.object(session, "attached", return_value=set()), \
                    patch.object(session, "frame", return_value=menu), patch.object(session, "ensure_background"), \
                    patch("runner.stage_world"), patch("runner.client_pid", return_value=None), \
                    patch("runner.fixture_pack_lists", side_effect=[first, staged]), patch("runner.os.kill") as stop:
                session.prepare_fixture(archive)
                self.assertEqual(session.fixture_packs, staged)
                self.assertEqual(connect.call_count, 2 if first != staged else 1)
                if first != staged:
                    stop.assert_called_once_with(42, runner.signal.SIGTERM)
                else:
                    stop.assert_not_called()

    def test_first_key_after_fixture_client_restart_uses_a_fresh_verified_worker(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            (home / "prefixes/metalsharp-fex/drive_c").mkdir(parents=True)
            session = runner.Session(home, {"worlds": folder, "profile_directory": folder})
            old_keys = Mock()
            old_keys.request.side_effect = [b"0", BrokenPipeError(32, "Broken pipe")]
            session.keys = old_keys
            new_keys = Mock()
            new_keys.request.return_value = b"0"
            worlds = {session.world}
            menu = [{"text": "Play", "selected": True}]
            pids = iter((42, 43))

            def save_open_fixture():
                session.ui("key", "enter")
                worlds.clear()

            with patch.object(session, "connect", side_effect=lambda: setattr(session, "pid", next(pids))), \
                    patch.object(session, "attached", side_effect=lambda: set(worlds)), \
                    patch.object(session, "save", side_effect=save_open_fixture), \
                    patch.object(session, "frame", return_value=menu), patch.object(session, "ensure_background"), \
                    patch("runner.stage_world"), patch("runner.client_pid", return_value=None), \
                    patch("runner.fixture_pack_lists", side_effect=[{"old": []}, {"new": []}]), \
                    patch("runner.os.kill"), patch("runner.LineWorker", return_value=new_keys):
                session.prepare_fixture(home / "fixture.mcworld")
                session.ui("key", "enter")

            old_keys.close.assert_called_once_with()
            old_keys.request.assert_called_once_with("enter", timeout=30)
            self.assertEqual([call.args for call in new_keys.request.call_args_list], [("verify",), ("enter",)])

    def test_wait_for_menu_yields_if_another_world_opens(self):
        home = Path("/example")
        session = runner.Session(home, {"worlds": str(home), "profile_directory": str(home),
                                        "fixture": str(home / "fixture.mcworld")})
        with patch.object(session, "connect"), \
                patch.object(session, "attached", side_effect=[set(), {home / "personal"}]), \
                patch.object(session, "frame", return_value=[]), patch("runner.time.sleep"), \
                patch("runner.reset_world") as reset, patch("runner.stage_world") as stage, \
                patch.object(session, "ui") as input_event:
            with self.assertRaises(runner.OtherWorldOpen):
                session.exercise()
        reset.assert_not_called()
        stage.assert_not_called()
        input_event.assert_not_called()

    def test_unchanged_or_mismatched_position_cannot_pass(self):
        fixture = {"worlds": "/example", "profile_directory": "/example", "fixture": "/example/fixture.mcworld"}
        for reopened, failure in (((1, 2, 3), "did not change"), ((9, 2, 3), "differed"),
                                  ((5, 2, 3), None)):
            with self.subTest(reopened=reopened), patch("runner.stage_world"), patch("runner.time.sleep"), \
                    patch.object(runner.Session, "connect"), patch.object(runner.Session, "frame", return_value=[
                        {"text": "Worlds (1)", "x": 0.1, "y": 0.2}]), \
                    patch.object(runner.Session, "attached", return_value=set()), \
                    patch.object(runner.Session, "in_fixture", side_effect=[False, True, True, True, True]), \
                    patch.object(runner.Session, "ui") as ui, patch.object(runner.Session, "publish"), \
                    patch.object(runner.Session, "enter", side_effect=[(1, 2, 3), reopened]), \
                    patch.object(runner.Session, "read_fixture", return_value=[
                        {"text": "Position: 1, 2, 3" if reopened == (1, 2, 3) else "Position: 5, 2, 3"},
                        {"text": "Crafting"}]), patch.object(runner.Session, "save") as save:
                session = runner.Session(Path("/example"), fixture)
                if failure:
                    with self.assertRaisesRegex(runner.Blocked, failure):
                        session.exercise()
                else:
                    self.assertEqual(session.exercise()["reopened_position"], (5, 2, 3))
                    self.assertEqual(save.call_count, 2)
                    self.assertNotIn("activate", [entry.args[0] for entry in ui.call_args_list])

    def test_reopen_confirms_position_with_the_frame_it_keeps(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            session = runner.Session(home, {"worlds": folder, "profile_directory": folder,
                                            "fixture": str(home / "fixture.mcworld")})
            session.world.mkdir()
            (session.world / "levelname.txt").write_text(runner.TITLE)
            menu = [{"text": "Worlds (5)", "x": .18, "y": .176},
                    {"text": runner.TITLE, "x": .10, "y": .677, "selected": True}]
            current = []
            in_world = False
            saves = 0
            proof_reads = []

            def coordinates(x, z):
                return [{"text": f"Position: {x}, 221, {z}"}]

            # The original receipt used the first reading and kept the next frame.
            reopened = iter([coordinates(3, 8), coordinates(8, 0), coordinates(8, 0)])

            def key(_, name):
                nonlocal in_world, current
                if name == "enter":
                    in_world = True
                    current = coordinates(5, 0)
                elif name == "w":
                    current = coordinates(8, 0)
                elif name == "c":
                    current = coordinates(8, 0) if current == [{"text": "Crafting"}] else [{"text": "Crafting"}]

            def frame(proof=None):
                if not in_world:
                    return menu
                if saves:
                    reading = next(reopened)
                    if proof == "reopened":
                        proof_reads.append(runner.position(reading))
                    return reading
                return current

            def save():
                nonlocal in_world, saves
                in_world = False
                saves += 1

            with patch.object(session, "prepare_fixture"), patch.object(session, "publish"), \
                    patch.object(session, "ui", side_effect=key), patch.object(session, "frame", side_effect=frame), \
                    patch.object(session, "save", side_effect=save), patch("runner.time.sleep"), \
                    patch.object(session, "attached", side_effect=lambda: {session.world} if in_world else set()):
                result = session.exercise()

            self.assertEqual(result["played_position"], (8, 221, 0))
            self.assertEqual(result["reopened_position"], (8, 221, 0))
            self.assertEqual(proof_reads, [(3, 221, 8), (8, 221, 0), (8, 221, 0)])
            self.assertEqual(saves, 2)

    def test_desktop_unlock_clears_dispatch_and_visible_window_guards(self):
        for witness in ("dispatch", "visible-window"):
            with self.subTest(witness=witness), TemporaryDirectory() as tmp:
                home = Path(tmp)
                runner.write_json(home / "config.json", {
                    "worlds": tmp, "profile_directory": tmp, "fixture": str(home / "unused"),
                    "fixture_sha256": "fixture", "client": "Retail test client",
                })
                rotation = home / "rotation.json"
                runner.write_json(rotation, {
                    "retry_guard": {"witness": witness, "attempts": 2, "probe_at": 1e12},
                    "result": {"run": "old", "reason": "Failed to start stream due to audio/video capture failure", "scenario": "test"},
                })
                self.desktop_locked.side_effect = [True, False]
                with patch("runner.executable", return_value="true true"), \
                        patch("runner.stage_world"), patch.object(runner.Session, "exercise", return_value={}) as exercise:
                    runner.tick(home)
                    runner.tick(home)
                exercise.assert_called_once()
                self.assertEqual(runner.read_json(home / "status.json")["status"], "passed")

    def test_capture_stream_recovery_restarts_idle_background_client_once(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            session = runner.Session(home, {"worlds": tmp, "profile_directory": tmp})
            guard = {"witness": "dispatch", "attempts": 2}
            previous = {"result": {"reason": "Failed to start stream due to audio/video capture failure"}}
            with patch("runner.client_pid", side_effect=[4242, None]), \
                    patch.object(session, "attached", return_value=set()), \
                    patch.object(session, "ensure_background"), \
                    patch("runner.os.kill") as kill:
                self.assertTrue(session.recover_capture_stream(guard, previous))
                kill.assert_called_once_with(4242, runner.signal.SIGTERM)
                self.assertEqual(previous["capture_recovery_pid"], 4242)
                # Same PID must never be restarted twice.
                with patch("runner.client_pid", return_value=4242):
                    self.assertFalse(session.recover_capture_stream(guard, previous))

    def test_capture_stream_recovery_applies_after_the_world_was_entered(self):
        with TemporaryDirectory() as tmp:
            session = runner.Session(Path(tmp), {"worlds": tmp, "profile_directory": tmp})
            guard = {"witness": "fixture-entered", "attempts": 2}
            previous = {"result": {"reason": "Failed to start stream due to audio/video capture failure"}}
            with patch("runner.client_pid", side_effect=[4343, None]), \
                    patch.object(session, "attached", return_value=set()), \
                    patch.object(session, "ensure_background"), \
                    patch("runner.os.kill") as kill:
                self.assertTrue(session.recover_capture_stream(guard, previous))
                kill.assert_called_once_with(4343, runner.signal.SIGTERM)

    def test_capture_stream_recovery_refuses_when_world_is_open(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            session = runner.Session(home, {"worlds": tmp, "profile_directory": tmp})
            guard = {"witness": "dispatch", "attempts": 2}
            previous = {"result": {"reason": "Failed to start stream due to audio/video capture failure"}}
            with patch("runner.client_pid", return_value=5151), \
                    patch.object(session, "attached", return_value={Path("/tmp/some-world")}), \
                    patch("runner.os.kill") as kill:
                self.assertFalse(session.recover_capture_stream(guard, previous))
                kill.assert_not_called()


if __name__ == "__main__":
    unittest.main()
