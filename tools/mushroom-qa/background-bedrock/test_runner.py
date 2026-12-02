from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from runner import read_json, tick, verified_play, write_json

PROOF = '''MUSHROOM_PLAY_BUILD {"case":"owner-walk","seed":119}
[server] MUSHROOM_PLAY_RESULT {"case":"owner-walk","round":0}
[server] MUSHROOM_PLAY_PASS {"seed":119}
MUSHROOM_PLAY_OBSERVED_SECONDS 46.0
Quit correctly
'''


class BackgroundBedrockTest(unittest.TestCase):
    def test_proof_requires_exact_case_seed_elapsed_and_clean_exit(self):
        self.assertTrue(verified_play(PROOF, "owner-walk", 119))
        self.assertFalse(verified_play(PROOF, "guest-walk", 119))
        self.assertFalse(verified_play(PROOF, "owner-walk", 120))
        self.assertFalse(verified_play(PROOF.replace("46.0", "44.0"), "owner-walk", 119))
        self.assertFalse(verified_play(PROOF.replace("Quit correctly", ""), "owner-walk", 119))
        self.assertFalse(verified_play(PROOF.replace("MUSHROOM_PLAY_PASS", "MUSHROOM_TEST_FAIL"), "owner-walk", 119))

    def test_failed_case_is_recorded_and_rotation_advances(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            write_json(home / "config.json", {"bundle_sha256": "a" * 64})

            def fail(_home, _bundle, _case, _seed, log):
                log.write_text('[server] MUSHROOM_TEST_FAIL {"phase":"input","error":"Could not interact"}\n')
                return 1

            with patch("runner.run_remote", side_effect=fail):
                tick(home)
            report = read_json(home / "status.json")
            self.assertEqual(report["status"], "failed")
            self.assertIn("Could not interact", report["reason"])
            self.assertEqual(read_json(home / "rotation.json")["next"], 1)
            self.assertEqual(read_json(home / "rotation.json")["retry_at"], 0)
            self.assertEqual(read_json(home / "evidence" / report["run"] / "result.json"), report)

    def test_paused_runner_does_not_contact_worker(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            (home / "paused").touch()
            with patch("runner.run_remote") as launch:
                tick(home)
            launch.assert_not_called()
            self.assertEqual(read_json(home / "status.json")["status"], "paused")
