import io
import unittest

from realm_smoke import Blocked
from survival_forage import food_target, food_waypoint, forage


def position(x, y, z):
    return {"x": x, "y": y, "z": z}


class SurvivalForageTest(unittest.TestCase):
    def test_collect_existing_meat_before_following_another_animal(self):
        rabbit = {"id": "rabbit", "type": "minecraft:rabbit", "pos": position(3, 64, 0),
                  "screened": False, "health": 3}
        drop = {"id": "meat", "type": "minecraft:rabbit", "pos": position(4, 64, 0)}
        state = {"position": position(0, 64, 0), "nearby": [rabbit], "drops": [drop]}
        self.assertEqual(food_target(state, set()), ("drop", drop))
        self.assertEqual(food_target(state, {"meat"}), ("animal", rabbit))

    def test_approach_uses_supported_ground_around_a_gap(self):
        state = {
            "position": position(.5, 64, .5),
            "terrain": {"ground": [(0, 64, 0), (0, 64, 1), (1, 64, 1), (2, 64, 1), (2, 64, 0)]},
        }
        self.assertEqual(food_waypoint(state, position(2.5, 64, .5), .65), (0, 64, 1))

    def test_only_the_observed_in_reach_animal_receives_the_input(self):
        target = {"id": "rabbit", "type": "minecraft:rabbit", "hostile": False, "pos": position(.5, 64, 2),
                  "head": position(.5, 64.3, 2), "screened": False, "health": 3}
        first = {"tick": 100, "position": position(.5, 64, .5), "yaw": 0,
                 "pitch": 0, "time": 1200, "mode": "Survival", "health": 6, "floor": True,
                 "eyes": position(.5, 65.6, .5), "stacks": [], "drops": [], "nearby": [target]}
        seen = {**first, "tick": 102, "entityHit": {"id": target["id"], "distance": 1.7}}
        collected = {**seen, "tick": 104, "stacks": [(0, "minecraft:rabbit", 1)]}
        states = iter([first, seen, collected])

        class Feed:
            def next(self, _after, _timeout):
                return next(states)

        inputs = []

        class Controller:
            def tap(self, button, *, duration):
                inputs.append(button)

            def steer(self):
                inputs.append("neutral")

        trace = io.StringIO()
        self.assertEqual(forage(Controller(), Feed(), trace, lambda *args, **kwargs: inputs.append("aim")),
                         collected)
        self.assertEqual(inputs, ["aim", "mine", "neutral"])
        self.assertIn("food-collected", trace.getvalue())


if __name__ == "__main__":
    unittest.main()
