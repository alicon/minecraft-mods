from collections import deque
from io import BytesIO
import json
from pathlib import Path
import queue
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bedrock_smoke import SmokeWorld, exercise_world, expect_line, install_addon, install_companion_addons, prepare_server


class BedrockServerPreparationTests(unittest.TestCase):
    def test_headless_ports_and_native_switch_transport_are_separate(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            archive = root / "server.zip"
            with ZipFile(archive, "w") as bundle:
                bundle.writestr("bedrock_server", b"test")
            world = SmokeWorld("QA", "addon", "fixture", "script")
            headless, native = root / "raknet", root / "nethernet"
            prepare_server(archive, headless, world)
            prepare_server(archive, native, world, transport="nethernet")

            def properties(directory):
                path = directory / "server.properties"
                return dict(line.split("=", 1) for line in path.read_text().splitlines())

            smoke = properties(headless)
            self.assertEqual(smoke["transport"], "raknet")
            self.assertEqual(smoke["enable-lan-visibility"], "false")
            for key in ("server-port", "server-portv6"):
                self.assertGreater(int(smoke[key]), 1023)
            switch = properties(native)
            self.assertEqual(switch["transport"], "nethernet")
            self.assertNotIn("server-port", switch)
            self.assertNotIn("server-portv6", switch)


class BedrockClientExportTests(unittest.TestCase):
    def test_lead_client_multiplayer_intent_matches_invited_player_lan_settings(self):
        from bedrock_smoke import with_client_lan_settings

        def field(name, tag, value):
            key = name.encode()
            return struct.pack("<BH", tag, len(key)) + key + struct.pack({1: "<b", 3: "<i"}[tag], value)

        def level(multiplayer_intent, lan_intent, xbox_access):
            payload = b"\x0a\0\0" + b"".join((
                field("MultiplayerGame", 1, 0),
                field("LANBroadcast", 1, 0),
                field("MultiplayerGameIntent", 1, multiplayer_intent),
                field("LANBroadcastIntent", 1, lan_intent),
                field("XBLBroadcastIntent", 3, xbox_access),
                field("PlatformBroadcastIntent", 3, 0),
            )) + b"\0"
            return struct.pack("<II", 10, len(payload)) + payload

        self.assertEqual(with_client_lan_settings(level(0, 0, 0)), level(1, 1, 1))
        self.assertEqual(with_client_lan_settings(level(1, 1, 1)), level(1, 1, 1))


def write_addon(path, behavior_id, resource_id, version):
    with ZipFile(path, "w") as bundle:
        for role, identifier in (("data", behavior_id), ("resources", resource_id)):
            content = BytesIO()
            with ZipFile(content, "w") as pack:
                pack.writestr("manifest.json", json.dumps({"header": {"uuid": identifier, "version": version}}))
            bundle.writestr(f"example-{role}.mcpack", content.getvalue())
    return path


class BedrockSmokeInstallerTests(unittest.TestCase):
    def setUp(self):
        self.world = SmokeWorld("Pack Test", "main", "smoke-fixture", "smoke-script")
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.server = self.root / "server"
        self.main = write_addon(self.root / "main.mcaddon", "main-behavior", "main-resources", [0, 1, 0])
        install_addon(self.main, self.server, self.world)

    def links(self, kind):
        path = self.server / "worlds" / self.world.name / f"world_{kind}_packs.json"
        links = json.loads(path.read_text(encoding="utf-8"))
        versions = {link["pack_id"]: link["version"] for link in links}
        self.assertEqual(len(links), len(versions), f"duplicate {kind} pack link")
        return versions

    def test_upgrade_preserves_both_companions_and_the_fixture(self):
        first = write_addon(self.root / "first.mcaddon", "first-behavior", "first-resources", [0, 9, 2])
        second = write_addon(self.root / "second.mcaddon", "second-behavior", "second-resources", [0, 4, 1])
        install_companion_addons([first, second], self.server, self.world)
        upgraded = write_addon(self.root / "updated.mcaddon", "main-behavior", "main-resources", [0, 1, 1])
        install_addon(upgraded, self.server, self.world)

        self.assertEqual(self.links("behavior"), {
            "main-behavior": [0, 1, 1], "smoke-fixture": [1, 0, 0],
            "first-behavior": [0, 9, 2], "second-behavior": [0, 4, 1],
        })
        self.assertEqual(self.links("resource"), {
            "main-resources": [0, 1, 1], "first-resources": [0, 9, 2], "second-resources": [0, 4, 1],
        })

    def test_resource_id_collision_does_not_partly_install_a_companion(self):
        collision = write_addon(self.root / "collision.mcaddon", "other-behavior", "main-resources", [0, 2, 0])
        with self.assertRaisesRegex(ValueError, "duplicates an installed resource pack ID"):
            install_companion_addons([collision], self.server, self.world)
        self.assertNotIn("other-behavior", self.links("behavior"))
        self.assertEqual(self.links("resource"), {"main-resources": [0, 1, 0]})
        self.assertFalse((self.server / "behavior_packs" / "main_companion_1").exists())

    def test_upgrade_with_a_new_pack_id_is_rejected_before_installation(self):
        invalid = write_addon(self.root / "invalid.mcaddon", "main-behavior", "new-resource-id", [0, 1, 1])
        with self.assertRaisesRegex(ValueError, "changes the installed resource pack ID"):
            install_addon(invalid, self.server, self.world)
        self.assertEqual(self.links("behavior")["main-behavior"], [0, 1, 0])
        self.assertEqual(self.links("resource"), {"main-resources": [0, 1, 0]})


class ScriptedServerOutput:
    def __init__(self, *lines):
        self.lines = deque(lines)
        self.now = 0

    def get(self, *, timeout):
        if self.lines and self.lines[0][0] <= self.now + timeout:
            self.now, line = self.lines.popleft()
            return line
        self.now += timeout
        raise queue.Empty

    def monotonic(self):
        return self.now


class BedrockSmokeTimingTests(unittest.TestCase):
    STARTED = "[2026-11-25 17:02:04:049 INFO] Server started.\n"

    def test_gameplay_gets_its_full_timeout_after_a_slow_start(self):
        output = ScriptedServerOutput((9, self.STARTED), (13, "PLAYABLE"))
        with patch("bedrock_smoke.time.monotonic", output.monotonic):
            expect_line(output, "PLAYABLE", startup_timeout=10, timeout=5)

    def test_repeated_startup_line_does_not_extend_the_gameplay_timeout(self):
        output = ScriptedServerOutput((9, self.STARTED), (12, self.STARTED), (15, "PLAYABLE"))
        with patch("bedrock_smoke.time.monotonic", output.monotonic):
            with self.assertRaisesRegex(RuntimeError, "within 5s after startup"):
                expect_line(output, "PLAYABLE", startup_timeout=10, timeout=5)

    def test_startup_stays_bounded_when_the_server_never_becomes_ready(self):
        output = ScriptedServerOutput((11, self.STARTED))
        with patch("bedrock_smoke.time.monotonic", output.monotonic):
            with self.assertRaisesRegex(RuntimeError, "did not start .* within 10s"):
                expect_line(output, "PLAYABLE", startup_timeout=10, timeout=5)

    def test_server_restarts_once_after_a_sign_in_failure_before_gameplay(self):
        unavailable = "ERROR] Could not connect to Minecraft services. This is required to accept connections in online mode."
        first = ScriptedServerOutput((1, unavailable), (2, None))
        retry = ScriptedServerOutput((1, self.STARTED), (2, "PLAYABLE"))
        with (
            patch("bedrock_smoke.subprocess.Popen") as server,
            patch("bedrock_smoke.threading.Thread"),
            patch("bedrock_smoke.queue.Queue", side_effect=[first, retry]),
        ):
            server.return_value.__enter__.return_value.returncode = 0
            exercise_world(Path("/bedrock-test"), "PLAYABLE")
        self.assertEqual(server.call_count, 2)

    def test_server_does_not_restart_after_gameplay_starts(self):
        output = ScriptedServerOutput(
            (1, self.STARTED),
            (2, "ERROR] Could not connect to Minecraft services."),
            (3, None),
        )
        with (
            patch("bedrock_smoke.subprocess.Popen") as server,
            patch("bedrock_smoke.threading.Thread"),
            patch("bedrock_smoke.queue.Queue", return_value=output),
        ):
            server.return_value.__enter__.return_value.returncode = 0
            with self.assertRaisesRegex(RuntimeError, "Server exited while waiting"):
                exercise_world(Path("/bedrock-test"), "PLAYABLE")
        self.assertEqual(server.call_count, 1)

    def timed_gameplay(self, finish_stamp, finish_received):
        output = ScriptedServerOutput(
            (1, self.STARTED),
            (3, "[2026-12-02 07:31:24:950 WARN] [Scripting] MUSHROOM_PLAY_START {}\n"),
            (12, "MUSHROOM_PLAY_RESULT"),
            (finish_received, f"[2026-12-02 {finish_stamp} WARN] [Scripting] MUSHROOM_PLAY_PASS {{}}\n"),
        )
        with (
            patch("bedrock_smoke.subprocess.Popen") as server,
            patch("bedrock_smoke.threading.Thread"),
            patch("bedrock_smoke.queue.Queue", return_value=output),
            patch("bedrock_smoke.time.monotonic", output.monotonic),
        ):
            server.return_value.__enter__.return_value.returncode = 0
            exercise_world(Path("/bedrock-test"), "MUSHROOM_PLAY_PASS", play_seconds=45)

    def test_full_server_duration_passes_when_start_output_arrives_late(self):
        self.timed_gameplay("07:32:09:950", 47.98)

    def test_delayed_pass_output_cannot_make_a_short_server_run_pass(self):
        with self.assertRaisesRegex(RuntimeError, "Only observed 44.000s"):
            self.timed_gameplay("07:32:08:950", 49)


class SwitchExpeditionCheckpointTests(unittest.TestCase):
    def test_prepare_switch_checkpoint_embeds_target_milestone_and_lan_settings(self):
        import importlib.util

        scripts_dir = Path(__file__).resolve().parents[1]
        spec = importlib.util.spec_from_file_location(
            "prepare_switch_cp", scripts_dir / "prepare-switch-expedition-checkpoint.py"
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            server_zip = root / "server.zip"
            with ZipFile(server_zip, "w") as archive:
                archive.writestr("server.properties", "enable-lan-visibility=false\n")
                archive.writestr("bedrock_server", "")
            addon = write_addon(root / "yorkie.mcaddon", "yorkie-beh", "yorkie-res", [0, 1, 17])
            out = root / "switch-bds"
            module.prepare_switch_checkpoint(
                server_zip, addon, out, account="SwitchTester", port=19142, phase="filled-bucket", lan=True
            )
            props = (out / "server.properties").read_text(encoding="utf-8")
            self.assertIn("enable-lan-visibility=true", props)
            self.assertIn("server-port=19142", props)
            self.assertIn("difficulty=normal", props)
            allowlist = json.loads((out / "allowlist.json").read_text(encoding="utf-8"))
            self.assertEqual(allowlist, [{"name": "SwitchTester"}])
            probe_js = next((out / "behavior_packs").rglob("scripts/probe.js")).read_text(encoding="utf-8")
            self.assertIn('const SWITCH_TARGET_MILESTONE = "filled-bucket";', probe_js)


class BedrockCiAlignmentTests(unittest.TestCase):
    def test_background_runners_share_the_pinned_bds_archive(self):
        from bedrock_smoke import PINNED_BDS_ARCHIVE, PINNED_BDS_SHA256, CI_MUSHROOM_SMOKE_FLAGS

        repo = Path(__file__).resolve().parents[2]
        rejoin = (repo / "tools/mushroom-qa/background-bedrock/rejoin.py").read_text(encoding="utf-8")
        worker = (repo / "tools/mushroom-qa/background-bedrock/worker.sh").read_text(encoding="utf-8")
        for text in (rejoin, worker):
            self.assertIn(PINNED_BDS_ARCHIVE, text)
            self.assertIn(PINNED_BDS_SHA256, text)
        for flag in (
            "--verify-expedition-travel",
            "--verify-expedition-vest",
            "--verify-expedition-camp",
            "--verify-expedition-trail",
            "--verify-expedition-dragon",
            "--verify-expedition-victory",
            "--verify-boat",
            "--verify-woodland",
        ):
            self.assertIn(flag, CI_MUSHROOM_SMOKE_FLAGS)


if __name__ == "__main__":
    unittest.main()
