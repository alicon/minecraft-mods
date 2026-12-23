from pathlib import Path
import runpy
import sys
import unittest


SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
patrol = runpy.run_path(str(SCRIPTS / "smoke-bedrock-joined-patrol.py"))


def visits():
    result = []
    players = patrol["PLAYERS"]
    for visit in (1, 2):
        server = dict(visit=visit, car="cruiser", entry={})
        row = dict(server=server)
        crew = {}
        for role, name in players.items():
            server["entry"][name] = dict(id=role, name=name, survival=True, controls=True,
                                         position=dict(x=-8, y=211, z=2))
            crew[role] = dict(server["entry"][name], aboard=True)
            row[role] = dict(role=role, member=True, car="cruiser", world=patrol["WORLD"].name,
                             route="loopback NetherNet", gameVersion=patrol["PINNED_BDS_VERSION"].rsplit(".", 1)[0],
                             driverTicks=20 if role == "driver" else 0, passengerTicks=20,
                             feedback=["cops_robbers.patrol." + ("caught" if visit == 1 else "jailed")])
        if visit == 1:
            idle = dict(driverInput=0, passengerInput=0, maxTravel=0, maxTurn=0)
            server.update(dualRiders=crew, steering=dict(idle=idle, attempt=dict(idle, passengerInput=20),
                          seats=list(players.values()), signal=0), robbery=dict(id="robber", initialGold=8, vaultAfter=0),
                          captured=dict(id="robber", cruiser="cruiser", concealed=True, driven=16.53),
                          afterExit=dict(crew, passenger=dict(crew["passenger"], aboard=False), vaultGold=0))
            row["driver"]["feedback"] += ["cops_robbers.signals.lights", "cops_robbers.signals.siren"]
            row["passenger"]["feedback"].append("cops_robbers.signals.driver")
            row["passenger"]["actions"] = ["passenger-exit"]
        else:
            server.update(resumed=dict(car="cruiser", robber="robber", signal=2, concealed=True, vaultGold=0),
                          jailed=dict(crew, id="robber", concealed=False, vaultGold=0), goldReturned=8)
            row["passenger"]["actions"] = ["return-gold"]
            row["passenger"]["feedback"].append("cops_robbers.patrol.complete")
        result.append(row)
    return result


class JoinedPatrolTests(unittest.TestCase):
    def test_two_distinct_members_keep_the_saved_car_and_robber(self):
        patrol["verify"](visits())

    def test_invalid_motion_cannot_count_as_successful_passenger_refusal(self):
        for key, value in (("maxTurn", float("nan")), ("maxTravel", -1), ("maxTurn", True),
                           ("passengerInput", 33), ("passengerInput", 3.5), ("driverInput", False)):
            with self.subTest(key=key, value=value), self.assertRaises(RuntimeError):
                proof = visits()
                proof[0]["server"]["steering"]["attempt"][key] = value
                patrol["verify"](proof)

    def test_missing_or_invalid_rejoin_and_capture_evidence_fails(self):
        for kind in ("position", "ticks", "travel", "driver", "robber", "gold"):
            proof = visits()
            first, second = proof
            if kind == "position":
                second["server"]["entry"]["PatrolDriver"]["position"]["z"] = float("nan")
            elif kind == "ticks":
                first["driver"]["driverTicks"] = True
            elif kind == "travel":
                first["server"]["captured"]["driven"] = float("inf")
            elif kind == "driver":
                second["server"]["entry"]["PatrolDriver"]["id"] = "someone-else"
            elif kind == "robber":
                second["server"]["resumed"]["robber"] = "another"
            else:
                second["server"]["goldReturned"] = 16
            with self.subTest(kind=kind), self.assertRaises(RuntimeError):
                patrol["verify"](proof)
