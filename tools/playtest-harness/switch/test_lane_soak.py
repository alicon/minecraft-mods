from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

from lane_soak import audit, live_run, run_receipts


START = datetime(2026, 12, 2, tzinfo=timezone.utc)


def case(minute, *, status="passed", local=False, cleanup=True, movement=False):
    started = START + timedelta(minutes=minute)
    finished = started + timedelta(seconds=48)
    run = f"case-{minute}"
    report = {
        "run": run, "platform": "Nintendo Switch", "disposable": True, "status": status,
        "route": "local single-player Worlds" if local else "disposable Bedrock Dedicated Server over LAN",
        "save_and_quit_verified": cleanup, "server_stop_verified": cleanup, "movement_checks": [1] if movement else [],
    }
    return started, finished, run, report


class SwitchSoak(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "darwin", "Mac evidence directory creation time")
    def test_pinned_request_timestamp_does_not_count_as_console_time(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            run = root / "supervised-companion-rescue-20200101T000000000000Z-s82509"
            run.mkdir()
            dispatched = datetime.fromtimestamp(run.stat().st_birthtime, tz=timezone.utc)
            [(started, _, _, _)] = list(run_receipts(root))
            self.assertEqual(started, dispatched)

    @patch("lane_soak.subprocess.run")
    def test_live_dispatch_covers_the_gap_before_the_first_console_observation(self, lsof):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            runtime = root / "runtime"
            runtime.mkdir()
            evidence = root / "evidence"
            run = "supervised-new"
            (evidence / run).mkdir(parents=True)
            (runtime / "status.json").write_text(json.dumps({
                "status": "running", "run": run, "pid": 601, "observed_at": START.isoformat(),
            }))
            (root / "switch-session.json").write_text(json.dumps({
                "pid": 600, "run": "supervised-previous", "observed_at": (START - timedelta(seconds=12)).timestamp(),
            }))
            now = START + timedelta(seconds=4)
            lsof.return_value = Mock(stdout="p601\n")
            self.assertEqual(live_run(runtime, evidence, now), run)
            self.assertIn("601", lsof.call_args.args[0])
            self.assertIsNone(live_run(runtime, evidence, now + timedelta(seconds=30)))
            lsof.return_value = Mock(stdout="p600\n")
            self.assertIsNone(live_run(runtime, evidence, now))

    @patch("lane_soak.subprocess.run")
    def test_live_lan_startup_uses_fresh_service_output_with_the_same_rig_owner(self, lsof):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            runtime = root / "runtime"
            runtime.mkdir()
            evidence = root / "evidence"
            run = "supervised-active"
            directory = evidence / run
            directory.mkdir(parents=True)
            now = START + timedelta(seconds=50)
            (runtime / "status.json").write_text(json.dumps({
                "status": "running", "run": run, "observed_at": START.isoformat(),
            }))
            (root / "switch-session.json").write_text(json.dumps({
                "pid": 120, "run": run, "observed_at": (START + timedelta(seconds=2)).timestamp(),
            }))
            log = directory / "bds.log"
            log.write_text("Fixture ready")
            fresh = (now - timedelta(seconds=5)).timestamp()
            os.utime(log, (fresh, fresh))
            lsof.return_value = Mock(stdout="p120\n")
            self.assertEqual(live_run(runtime, evidence, now), run)

            lsof.return_value = Mock(stdout="")
            self.assertIsNone(live_run(runtime, evidence, now))
            lsof.return_value = Mock(stdout="p120\n")
            self.assertIsNone(live_run(runtime, evidence, now + timedelta(seconds=40)))

    def test_full_24_hours_can_include_a_reproduced_product_failure(self):
        runs = [case(0, local=True), case(1, status="failed", movement=True)]
        runs.extend(case(minute) for minute in range(2, 24 * 60 + 1))
        result = audit(runs, [], runs[-1][1], None)
        self.assertTrue(result["complete"])
        self.assertEqual(result["verified_seconds"], 24 * 60 * 60)
        self.assertEqual(result["verified_local_cases"], 1)
        self.assertFalse(audit(runs[:-1], [], runs[-2][1], None)["complete"])

    def test_blocked_runs_and_failed_cleanup_reset_continuity(self):
        for interruption in (case(1, status="blocked"), case(1, status="failed", cleanup=False, movement=True)):
            runs = [case(0, local=True), interruption, case(2)]
            result = audit(runs, [], runs[-1][1], None)
            self.assertEqual(result["verified_since"], runs[-1][1].isoformat())
            self.assertEqual(result["verified_local_cases"], 0)

    def test_an_operator_hold_and_a_missed_handoff_reset_continuity(self):
        runs = [case(0), case(1)]
        result = audit(runs, [(START + timedelta(seconds=53), "Manual hold")], runs[-1][1], None)
        self.assertEqual(result["verified_seconds"], 0)
        self.assertEqual(result["last_interruption"], "Manual hold")
        runs = [case(0), case(2)]
        result = audit(runs, [], runs[-1][1], None)
        self.assertEqual(result["verified_since"], runs[-1][1].isoformat())
        self.assertIn("Gap", result["last_interruption"])

    def test_pending_receipt_only_preserves_continuity_after_a_prompt_handoff(self):
        runs = [case(0), case(1)]
        now = START + timedelta(minutes=3)
        for minute, expected in ((2, 60), (3, 0)):
            started = START + timedelta(minutes=minute)
            result = audit([*runs, (started, started, "active", {})], [], now, "active")
            self.assertEqual(result["verified_seconds"], expected)
