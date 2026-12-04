from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import mac_side_trips


class MacSideTripTest(unittest.TestCase):
    def test_finished_controller_needs_native_verification_before_calibration(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            revision = "a" * 40
            work = root / f"mushroom-pool-{revision}-client-29500"
            report = work / "build/playtest-reports/expedition-survival.test"
            report.mkdir(parents=True)
            (report / "status").write_text("finished")
            (report / "side-quest-timing.json").write_text('{"active_seconds":3400,"elapsed_seconds":3900}')
            (report / "playtest.log").write_text("Result | The controller finished its stage.")
            self.assertEqual(mac_side_trips.evidence(work), {"outcome": "unknown"})
            (report / "playtest.log").write_text("Verification | The native game test passed.")
            ledger = {"mac_side_trip": {"pid": 42, "port": 29500, "revision": revision, "token": 1}}
            with patch("mac_side_trips.os.kill", side_effect=ProcessLookupError), patch("mac_side_trips.transact") as queue:
                mac_side_trips.reconcile(root, root, ledger)
            queue.assert_called_once_with(root, revision, "finish", 1, "passed", 3400, 3900)
            self.assertNotIn("mac_side_trip", ledger)
            self.assertEqual(ledger["last_mac_side_trip"]["run"], report.name)
