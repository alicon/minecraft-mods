import gzip
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

from assisted_watchdog import WORLD, owned_clients, read_json, watchdog


class AssistedWatchdogTest(unittest.TestCase):
    def test_preserves_live_or_protected_clients_then_closes_an_unattended_save(self):
        with tempfile.TemporaryDirectory(prefix="issue158-test.", dir="/private/tmp") as path, \
                tempfile.TemporaryDirectory() as data:
            workspace = Path(path)
            base = Path(data)
            helper = base / "meta-supervisor/quit-background-java"
            helper.parent.mkdir()
            helper.touch()
            world = workspace / "profile/saves" / WORLD
            world.mkdir(parents=True)
            (world / "level.dat").write_bytes(gzip.compress(b"\x0a\x00\x00\x00"))
            (world / "session.lock").touch()
            config = workspace / "profile/config/mcagent.json"
            config.parent.mkdir()
            config.write_text('{"bindAddress":"127.0.0.1","allowCommands":false,"port":29441}')
            log = workspace / "game.log"
            log.write_text("Previous server output\n")
            command = f"/jdk/bin/java KnotClient --gameDir {workspace}/profile --quickPlaySingleplayer {WORLD}"
            table = [("123", command)]
            self.assertEqual(owned_clients(table), {workspace: [123]})
            self.assertFalse(owned_clients([("123", command + " --quickPlayRealms 12")]))
            now = time.time()
            trace = workspace / "play.jsonl"
            trace.write_text("{}")
            with patch("assisted_watchdog.process_table", return_value=table) as processes, \
                    patch("assisted_watchdog.stalled_runs", return_value={workspace.name}), \
                    patch("assisted_watchdog.controller_connected", return_value=False) as connected, \
                    patch("assisted_watchdog.subprocess.run") as quit_request:
                self.assertFalse(watchdog(base, now))
                quit_request.assert_not_called()
                trace.unlink()
                protected = workspace / "keep-open"
                protected.touch()
                self.assertFalse(watchdog(base, now))
                protected.unlink()
                connected.return_value = True
                self.assertFalse(watchdog(base, now))
                quit_request.assert_not_called()
                connected.return_value = False
                quit_request.return_value.returncode = 0
                self.assertEqual(watchdog(base, now)[0]["status"], "quitting")

                processes.return_value = []
                with log.open("a") as stream:
                    stream.write("ThreadedAnvilChunkStorage: All dimensions are saved\n")
                self.assertEqual(watchdog(base, now + 30)[0]["status"], "archived")
                target = base / "archived-assisted-java" / workspace.name / "saved-world"
                self.assertEqual((target / "level.dat").read_bytes(), (world / "level.dat").read_bytes())
                self.assertFalse((target / "session.lock").exists())
                receipt = base / "multiverse/remediation" / (workspace.name + ".watchdog.json")
                self.assertTrue(read_json(receipt)["disposition"]["closed"])
                self.assertFalse(watchdog(base, now + 60))


if __name__ == "__main__":
    unittest.main()
