import copy
from pathlib import Path
import runpy
import sys
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
runner = runpy.run_path(str(SCRIPTS / "smoke-bedrock-joined-ownership.py"))


def visit(number, *, daylight=True):
    roles = runner["PLAYERS"]
    snapshots = {}
    throws = {}
    carried = {}
    clients = {}
    for role, name in roles.items():
        ball = f"Meadow {role.title()} Ball"
        snapshots[role] = {
            "player": {"name": name, "id": role, "survival": True},
            "dog": {"id": f"{role}-dog", "owner": role, "health": 20},
            "balls": [{"slot": 2, "name": ball, "amount": 1}],
        }
        throws[role] = {"id": f"{role}-toy", "name": ball, "credited": None}
        carried[role] = {"dog": f"{role}-dog", "ball": ball, "tick": 40}
        clients[role] = {
            "member": True, "role": role, "dogs": ["guest-dog", "owner-dog"],
            "gameVersion": runner["PINNED_BDS_VERSION"].rsplit(".", 1)[0],
            "world": runner["DAYCARE_WORLD"].name, "route": "loopback NetherNet",
            "actions": ["daycare-throw"], "feedback": ["mushroom.fetch.found", "mushroom.fetch.returned"],
        }
    return {
        "server": {"visit": number, "before": snapshots, "after": copy.deepcopy(snapshots),
                   "clock": {"daylight": daylight, "started": {"tick": 25, "absolute": 1000},
                             "latest": {"tick": 50, "absolute": 1025 if daylight else 1000}},
                   "overlap": {"tick": 26, "throws": throws, "ownerToGuestBall": 6, "guestToOwnerBall": 6},
                   "carried": carried},
        **clients,
    }


class JoinedDaycareReceiptTests(unittest.TestCase):
    def test_accepts_two_visits_with_each_owners_original_dog_and_ball(self):
        runner["verify_daycare"]([visit(1), visit(2)])

    def test_requires_the_requested_clock_on_both_visits(self):
        visits = [visit(1, daylight=False), visit(2, daylight=False)]
        runner["verify_daycare"](visits, daylight=False)
        with self.assertRaisesRegex(RuntimeError, "requested daylight"):
            runner["verify_daycare"](visits)
        visits[1]["server"]["clock"]["latest"]["absolute"] += 1
        with self.assertRaisesRegex(RuntimeError, "requested daylight"):
            runner["verify_daycare"](visits, daylight=False)

    def test_rejects_wrong_custody_and_false_concurrency(self):
        cases = (
            (("server", "carried", "guest", "dog"), "owner-dog"),
            (("server", "carried", "guest", "ball"), "Meadow Owner Ball"),
            (("server", "overlap", "throws", "guest", "credited"), "owner"),
            (("server", "overlap", "guestToOwnerBall"), 13),
            (("server", "overlap", "throws", "guest", "id"), "owner-toy"),
            (("server", "carried", "guest", "tick"), 20),
            (("guest", "feedback"), ["mushroom.fetch.found"]),
            (("server", "after", "guest", "balls", 0, "amount"), 2),
        )
        for path, bad_value in cases:
            with self.subTest(path=path):
                visits = [visit(1), visit(2)]
                node = visits[0]
                for key in path[:-1]:
                    node = node[key]
                node[path[-1]] = bad_value
                with self.assertRaises(RuntimeError):
                    runner["verify_daycare"](visits)

    def test_rejects_replacing_a_dog_between_boots(self):
        visits = [visit(1), visit(2)]
        reopened = visits[1]
        for phase in ("before", "after"):
            reopened["server"][phase]["guest"]["dog"]["id"] = "replacement"
        reopened["server"]["carried"]["guest"]["dog"] = "replacement"
        for role in runner["PLAYERS"]:
            reopened[role]["dogs"] = ["owner-dog", "replacement"]
        with self.assertRaises(RuntimeError):
            runner["verify_daycare"](visits)
