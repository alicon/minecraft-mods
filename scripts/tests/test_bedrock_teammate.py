import importlib.util
from pathlib import Path
import sys
import unittest


SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
spec = importlib.util.spec_from_file_location("smoke_bedrock_headless", SCRIPTS / "smoke-bedrock-headless.py")
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)


def sample_session():
    samples = []
    for tick in range(0, 244, 3):
        owner = {"x": 0, "y": 101, "z": 4 + min(30, max(0, tick - 33)) * 0.2}
        helper_z = (min(30, max(0, tick - 30)) * 0.22 + min(45, max(0, tick - 100)) * 0.12
                    + min(20, max(0, tick - 185)) * 0.2)
        samples.append({"tick": tick, "owner": owner if tick < 210 else None,
                        "helper": {"x": 0, "y": 101, "z": helper_z}})
    return samples


class TeammateMovementTest(unittest.TestCase):
    def test_requires_concurrent_movement_before_owner_leaves(self):
        samples = sample_session()
        self.assertGreaterEqual(smoke.teammate_movement(samples)["sameTickWindows"], 3)
        for row in samples:
            if row["owner"]:
                row["owner"]["z"] = 4
        with self.assertRaisesRegex(RuntimeError, "move together"):
            smoke.teammate_movement(samples)

    def test_rejects_motion_in_any_idle_window(self):
        for tick, label in ((18, "unauthorized"), (78, "stopped"), (174, "expired"), (222, "ownerDeparted")):
            with self.subTest(label=label):
                samples = sample_session()
                next(row for row in samples if row["tick"] == tick)["helper"]["z"] += 1
                with self.assertRaisesRegex(RuntimeError, "moved without permission"):
                    smoke.teammate_movement(samples)


def gather_receipt():
    def chat(name, message):
        return {"sender": name, "message": message}

    follow = [chat("PicklesBot", message) for message in (
        "I'll gather one oak log.", "I'll stop gathering.", "I'll gather one oak log.", "I collected one oak log.")]
    requests = [chat(sender, "Pickles, " + action) for sender, action in (
        ("CloverVisitor", "gather a log"), ("PoppyGuest", "gather a log"), ("PoppyGuest", "stop"),
        ("PoppyGuest", "gather a log"), ("CloverVisitor", "stop"))]
    target = {"x": 64, "y": 101, "z": 60}
    breaks = [{"tick": 160, "type": "minecraft:oak_log", "player": "helper-id", "at": target}]
    return {"clients": {"owner": {"transcript": follow}, "helper": {
        "transcript": requests, "gatherSight": {"ownPickup": True},
        "gatherInputs": {"start": 2, "abort": 1}}}, "server": {
        "breaks": breaks, "target": target, "identities": {"helper": "helper-id"},
        "protectedType": "minecraft:oak_log", "targetMarker": "Mushroom QA gather target", "ownerLogs": 0,
        "bystanderLogs": 0, "samples": [{"tick": 60, "target": "minecraft:oak_log", "logs": 0},
                                        {"tick": 171, "target": "minecraft:air", "logs": 1}]}}


class TeammateGatherTest(unittest.TestCase):
    def test_needs_a_tagged_survival_break_and_matching_pickup(self):
        valid = gather_receipt()
        smoke.verify_gather_receipt(valid)
        self.assertEqual(valid["gathering"]["count"], 1)
        disturbed = gather_receipt()
        disturbed["server"]["breaks"].append({"type": "minecraft:oak_log"})
        with self.assertRaisesRegex(RuntimeError, "one native Survival break"):
            smoke.verify_gather_receipt(disturbed)
        missing_pickup = gather_receipt()
        missing_pickup["clients"]["helper"]["gatherSight"]["ownPickup"] = False
        with self.assertRaisesRegex(RuntimeError, "single real pickup"):
            smoke.verify_gather_receipt(missing_pickup)
