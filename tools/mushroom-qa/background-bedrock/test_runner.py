import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from runner import LABEL, MIXED, MIXED_CASES, read_json, tick, verified_play, write_json

PROOF = '''MUSHROOM_PLAY_BUILD {"case":"owner-walk","seed":119}
[server] MUSHROOM_PLAY_RESULT {"case":"owner-walk","round":0}
[server] MUSHROOM_PLAY_PASS {"seed":119}
MUSHROOM_PLAY_OBSERVED_SECONDS 46.0
Quit correctly
'''


class BackgroundBedrockTest(unittest.TestCase):
    def test_generated_circuit_requires_every_goal_and_longer_active_play(self):
        output = ['MUSHROOM_PLAY_BUILD {"case":null,"seed":33}', 'MUSHROOM_PLAY_OBSERVED_SECONDS 150',
                  'MUSHROOM_PLAY_PASS {}', 'Quit correctly']
        for case in sorted(MIXED_CASES):
            output.append('MUSHROOM_PLAY_RESULT ' + json.dumps({"case": case}))
        self.assertTrue(verified_play("\n".join(output), MIXED, 33))
        self.assertFalse(verified_play("\n".join(output[:-1]), MIXED, 33))
        output[1] = 'MUSHROOM_PLAY_OBSERVED_SECONDS 45'
        self.assertFalse(verified_play("\n".join(output), MIXED, 33))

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

    def test_server_preflight_preserves_the_failing_assertion(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            write_json(home / "config.json", {"bundle_sha256": "a" * 64})

            def fail(_home, _bundle, _case, _seed, log):
                log.write_text('[server] MUSHROOM_TEST_FAIL Error: Mushroom slept off the doghouse mattress: {"x":6}\n')
                return 1

            with patch("runner.run_remote", side_effect=fail):
                tick(home)
            report = read_json(home / "status.json")
            self.assertEqual(report["status"], "blocked")
            self.assertIn("blocked during server preflight", report["reason"])
            self.assertIn("Mushroom slept off the doghouse mattress", report["reason"])

    def test_directed_incident_replays_once_and_preserves_regular_rotation(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            bundle = "a" * 64
            write_json(home / "config.json", {"bundle_sha256": bundle})
            (home / "incident-requests").mkdir()
            request = home / "incident-requests" / ("a" * 16 + ".json")
            write_json(request, {"case": "guest-walk", "seed": 304, "bundle_sha256": bundle})

            def replay(run_home, pinned_bundle, case, seed, log):
                self.assertEqual(read_json(run_home / "status.json")["incident_id"], request.stem)
                self.assertEqual((pinned_bundle, case, seed), (bundle, "guest-walk", 304))
                log.write_text(PROOF.replace("owner-walk", case).replace("119", str(seed)))
                return 0

            with patch("runner.run_remote", side_effect=replay):
                tick(home)
            report = read_json(home / "status.json")
            self.assertEqual((report["status"], report["incident_id"]), ("passed", request.stem))
            self.assertTrue(read_json(request)["finished"])
            self.assertEqual(read_json(home / "rotation.json")["next"], 0)
            with patch("runner.run_remote", return_value=0) as regularly_scheduled:
                tick(home)
            self.assertEqual(regularly_scheduled.call_args.args[2:4], ("owner-walk", 119))

    def test_directed_scenario_reads_multiverse_and_runs_once(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            home = root / "background-bedrock"
            home.mkdir()
            database = root / "multiverse"
            database.mkdir()
            key = "a" * 24
            selection = {"scenario": "companion-feed", "launch": "background-bedrock:survival-feed", "seed": 14721}
            with sqlite3.connect(database / "audit.sqlite3") as db:
                db.execute("CREATE TABLE records (id,meta,kind,platform,at)")
                db.execute("INSERT INTO records VALUES (?,?,?,?,?)",
                           (key, json.dumps({"selection": selection}), "qa-assignment", LABEL, "today"))
            write_json(home / "config.json", {"bundle_sha256": "a" * 64})

            def replay(_home, _bundle, case, seed, log):
                log.write_text(PROOF.replace("owner-walk", case).replace("119", str(seed)))
                return 0

            with patch("runner.run_remote", side_effect=replay) as worker:
                tick(home)
                self.assertEqual(worker.call_args.args[2:4], ("survival-feed", 14721))
                result = read_json(home / "status.json")
                self.assertEqual((result.get("status"), result.get("assignment_id")), ("passed", key))
                tick(home)
                self.assertEqual(worker.call_args.args[2:4], ("owner-walk", 119))
