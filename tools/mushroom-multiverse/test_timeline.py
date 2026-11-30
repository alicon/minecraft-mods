import unittest
from unittest.mock import patch

from audit import SCHEMA, connect, identity, put
from telemetry import classify, save
from timeline_data import stamp, timeline_window

NOW = 1800000000
MAC = "Mac · Java"
SWITCH = "Switch · Bedrock"


class TimelineTest(unittest.TestCase):
    def test_current_and_historical_views(self):
        with connect(":memory:") as db, patch("timeline_data.time.time", return_value=NOW):
            db.executescript(SCHEMA)
            start = NOW - 1200
            save(db, MAC, NOW - 300, {
                "ended": (start, "active", "Movement"),
                "unconfirmed": (start, "active", "Movement"),
            }, True)
            save(db, MAC, NOW - 65, {"ended": (start, "active", "Movement")}, False)
            save(db, MAC, NOW - 40, {
                "playing": (start, "active", "Movement"),
                "waiting": (start, "stalled", "No movement"),
            }, False)
            # Successfully observe the old client leave but not the unsampled one.
            db.execute("INSERT INTO activity VALUES (?,?,?,?,?,?)",
                       (MAC, "ended", NOW - 39, start, "ended", "Process exited"))
            shot = identity("capture")
            put(db, shot, "screenshot", stamp(NOW - 300), SWITCH, "Switch capture",
                run_id="switch-local-survival", image="capture.png")

            live = timeline_window(db)
            self.assertEqual({r["run_id"]: r["state"] for r in live["lanes"][0]["runs"]},
                             {"playing": "active", "waiting": "stalled"})
            historic = timeline_window(db, focus=NOW - 40)
            self.assertIn("ended", [r["run_id"] for r in historic["lanes"][0]["runs"]])
            switch = historic["lanes"][-1]
            self.assertTrue(switch["single"])
            self.assertIsNone(switch["observed"])
            self.assertEqual(switch["captures"][0]["id"], shot)
            self.assertEqual(switch["captures"][0]["at"], stamp(NOW - 300))
            self.assertEqual(db.execute("SELECT run_id FROM records WHERE id=?",
                                        (identity("run", "playing"),)).fetchone()[0], "playing")

    def test_fresh_activity_does_not_override_an_explicit_hold(self):
        self.assertEqual(classify("held", NOW, NOW)[0], "held")
        self.assertEqual(classify("running", NOW - 60, NOW)[0], "active")
        self.assertEqual(classify("running", NOW - 121, NOW)[0], "stalled")
        self.assertEqual(classify("running", 0, NOW)[0], "stalled")


if __name__ == "__main__":
    unittest.main()
