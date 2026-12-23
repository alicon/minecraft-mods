import copy
import json
from pathlib import Path
from queue import Queue
import runpy
import sys
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
regroup = runpy.run_path(str(SCRIPTS / "smoke-bedrock-joined-regroup.py"))


def position(x):
    return {"x": x, "y": 101, "z": 0}


def player(role, x, charms):
    return {
        "name": regroup["PLAYERS"][role], "id": f"{role}-id", "position": position(x),
        "dimension": "minecraft:overworld", "survival": True, "charms": charms,
    }


def visit(reopened):
    before = {"host": player("host", 15, 0), "guest": player("guest", 0, 1)}
    after = {"host": player("host", 15, 0), "guest": player("guest", 14, 1)}
    entry = after if reopened else {"host": player("host", 15, 0), "guest": player("guest", 0, 0)}
    dog = {"id": "dog-id", "owner": "host-id", "health": 20, "position": position(16)}
    mixed = {
        "before": {"car": {"id": "car-id", "position": position(0), "riders": ["guest-id"]}, "dog": dict(dog)},
        "after": {"car": {"id": "car-id", "position": position(0), "riders": []}, "dog": dict(dog)},
    }
    server = {
        "before": before, "after": after, "entry": entry, "mixed": mixed,
        "beforeDistance": 15, "afterDistance": 1,
        "online": sorted(regroup["PLAYERS"].values()),
        "saved": {"host": reopened, "guest": reopened},
    }
    receipt = {"server": server}
    for role, x in (("host", 15), ("guest", 14)):
        key, peer = ("arrived", "guest") if role == "host" else ("teleported", "host")
        feedback = {"translate": f"message.narwhal_together.{key}",
                    "with": {"rawtext": [{"text": regroup["PLAYERS"][peer]}]}}
        receipt[role] = {
            "role": role, "member": True, "dimension": 0, "position": [x, 101, 0],
            "route": "loopback NetherNet", "world": regroup["RIDE_WORLD"].name,
            "gameVersion": regroup["PINNED_BDS_VERSION"].rsplit(".", 1)[0],
            "usedCharm": role == "guest", "retainedCharm": role == "guest",
            "actionBar": json.dumps({"rawtext": [feedback]}),
        }
    receipt["guest"].update(cruiser="car-id", boardedCruiser=True, dismountedCruiser=True)
    return receipt


class MixedRegroupReceiptTests(unittest.TestCase):
    def setUp(self):
        self.visits = [visit(False), visit(True)]

    def verify(self):
        regroup["verify_visits"](self.visits, riding=True)

    def test_two_visits_keep_both_members_the_cruiser_and_its_owners_dog(self):
        self.verify()

    def test_rejects_inaccurate_rider_car_owner_and_health_witnesses(self):
        cases = (
            (("before", "car", "riders"), []),
            (("after", "car", "riders"), ["guest-id"]),
            (("after", "car", "position"), position(2)),
            (("after", "dog", "owner"), "guest-id"),
            (("after", "dog", "health"), 19),
        )
        for path, value in cases:
            with self.subTest(path=path):
                visits = [visit(False), visit(True)]
                stage, actor, field = path
                visits[0]["server"]["mixed"][stage][actor][field] = value
                with self.assertRaises(RuntimeError):
                    regroup["verify_visits"](visits, riding=True)

    def test_rejects_replacement_objects_after_restart_even_with_consistent_local_witnesses(self):
        for actor in ("car", "dog"):
            with self.subTest(actor=actor):
                visits = [visit(False), visit(True)]
                for stage in ("before", "after"):
                    visits[1]["server"]["mixed"][stage][actor]["id"] = "replacement"
                if actor == "car":
                    visits[1]["guest"]["cruiser"] = "replacement"
                with self.assertRaises(RuntimeError):
                    regroup["verify_visits"](visits, riding=True)

    def test_rejects_replacement_guest_after_restart_even_if_it_boards_and_regroups(self):
        server = self.visits[1]["server"]
        for stage in ("entry", "before", "after"):
            server[stage]["guest"]["id"] = "replacement-guest"
        server["mixed"]["before"]["car"]["riders"] = ["replacement-guest"]
        with self.assertRaisesRegex(RuntimeError, "Original player"):
            self.verify()


class RegroupUpgradeBootTests(unittest.TestCase):
    def setUp(self):
        prior = regroup["NARWHAL_PREVIOUS_SHA256"]
        target = regroup["RELEASE_PACKS"]["narwhal"]
        self.proof = {
            "sha256": {"upgradeFrom": prior, "narwhal": target},
            "narwhalBoots": [
                {"sha256": digest, "packStack": "[2026-12-23 06:00:00:000 INFO] Pack Stack - [00] "
                 + "NARwhal Together (Behavior) " + regroup["loaded_pack_marker"](version)}
                for digest, version in ((prior, "0.1.0"), (target, "0.1.1"))
            ],
        }

    def test_requires_the_exact_old_then_new_pack(self):
        regroup["verify_upgrade_boots"](self.proof)
        self.proof["sha256"]["upgradeFrom"] = self.proof["sha256"]["narwhal"]
        with self.assertRaisesRegex(RuntimeError, "exact NARwhal"):
            regroup["verify_upgrade_boots"](self.proof)

    def test_rejects_missing_or_stale_startup_evidence(self):
        for stale in ([], self.proof["narwhalBoots"][:1], list(reversed(self.proof["narwhalBoots"]))):
            with self.subTest(stale=stale):
                with self.assertRaisesRegex(RuntimeError, "must load"):
                    regroup["verify_upgrade_boots"]({**self.proof, "narwhalBoots": stale})
        proof = copy.deepcopy(self.proof)
        proof["narwhalBoots"][1]["packStack"] = proof["narwhalBoots"][0]["packStack"]
        with self.assertRaisesRegex(RuntimeError, "must load"):
            regroup["verify_upgrade_boots"](proof)

    def test_pack_stack_evidence_is_captured_before_the_server_ready_marker(self):
        lines = Queue()
        pack = self.proof["narwhalBoots"][0]["packStack"]
        for line in (pack, "[2026-12-23 06:00:01:000 INFO] Server started.", "NARWHAL_JOINED_READY"):
            lines.put(line)
        observed = []
        regroup["expect_line"](lines, "Server started.", observed=observed)
        marker = regroup["loaded_pack_marker"]("0.1.0")
        self.assertEqual(regroup["loaded_behavior_pack"](observed, marker), pack)
        self.assertEqual(lines.get_nowait(), "NARWHAL_JOINED_READY")


class CombinedUpgradeTests(unittest.TestCase):
    def setUp(self):
        self.assets = {
            "upgradeFrom": regroup["NARWHAL_PREVIOUS_SHA256"],
            "narwhal": regroup["RELEASE_PACKS"]["narwhal"],
            "priorCops": regroup["RELEASE_PACKS"]["cops"],
            "priorMushroom": "408d7f38461abfc5ed41ec7d7897536972e2637a869a8c6fe7c4bfa48f022852",
            "cops": "13be175b18643f5da6a7c5d34615f8c73b148709ac4c82fa196c0985f531c6ad",
            "mushroom": "1afe9aa7e63235b2625d2c76b3fb5ec70569a2f6763fbd3b890cced53049bb13",
        }

    def stacks(self):
        return [
            [f"[12:34 INFO] Pack Stack - [01] Cops and Robbers (Behavior) (id: 4da49bba-bf03-4104-be22-002c8de79336, "
             f"version: {cops}) @ behavior_packs/narwhal_together_companion_1",
             f"[12:34 INFO] Pack Stack - [02] Mushroom the Yorkie (Behavior) (id: 39cd5d27-46ff-4535-8858-c031b7eee2f7, "
             f"version: {mushroom}) @ behavior_packs/narwhal_together_companion_2"]
            for cops, mushroom in (("0.1.4", "0.1.19"), ("0.1.5", "0.1.29"))
        ]

    def test_requires_all_six_archives_including_the_qa_build_of_mushroom(self):
        regroup["verify_stack_archives"](self.assets)
        for key in self.assets:
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                regroup["verify_stack_archives"]({**self.assets, key: regroup["RELEASE_PACKS"]["mushroom"]})

    def test_tracks_original_and_upgraded_companions_per_boot(self):
        old, new = self.stacks()
        regroup["verify_companion_boots"]([old, new])
        for boots in ([old], [new, old], [old, [new[0], old[1]]], [old, [old[0], new[1]]],
                      [old, new + [new[0]]], [old, new + [old[1]]], [old, [new[0], new[1].replace("companion_2", "companion_1")]]):
            with self.subTest(boots=boots), self.assertRaises(RuntimeError):
                regroup["verify_companion_boots"](boots)

    def test_server_output_cannot_split_a_receipt_from_its_newline(self):
        with patch("sys.stdout") as output:
            regroup["emit_receipt"]("NARWHAL_UPGRADE_BOOT", {"visit": 1})
        output.write.assert_called_once_with('NARWHAL_UPGRADE_BOOT {"visit": 1}\n')
        output.flush.assert_called_once_with()
