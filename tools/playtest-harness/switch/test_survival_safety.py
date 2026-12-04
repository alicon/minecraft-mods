import unittest

from survival_safety import active_threats, daylight_for_starter, retreat_route, retreat_sticks


class StarterSafetyTest(unittest.TestCase):
    def test_wait_for_daylight_instead_of_opening_the_recipe_book_at_night(self):
        for time, allowed in ((0, False), (600, True), (9101, True), (10499, True),
                              (10500, False), (14609, False), (23999, False)):
            with self.subTest(time=time):
                self.assertEqual(daylight_for_starter(time), allowed)

    def test_skeleton_at_archery_range_needs_a_retreat_even_in_daylight(self):
        state = {
            "position": {"x": 0, "y": 64, "z": 0},
            "time": 5000,
            "nearby": [
                {"type": "minecraft:skeleton", "pos": {"x": 14, "y": 64, "z": 0}, "hostile": True},
                {"type": "minecraft:spider", "pos": {"x": 2, "y": 64, "z": 0}, "hostile": True},
            ],
        }
        self.assertEqual(list(active_threats(state)), [(14, 64, 0)])

    def test_retreat_does_not_cross_water_or_head_toward_the_attacker(self):
        state = {
            "position": {"x": 0, "y": 64, "z": 0},
            # The unsupported gap between x=-2 and x=-4 is not a candidate.
            "terrain": {"ground": [(-4, 64, 0), (-2, 64, 0), (-1, 64, 0), (1, 64, 0)]},
        }
        self.assertEqual(retreat_route(state, [(8, 64, 0)]), ((-1, 64, 0), (-2, 64, 0)))

    def test_terrain_screen_excludes_a_buried_skeleton_but_keeps_the_surface_pursuer(self):
        state = {
            "position": {"x": 0, "y": 66, "z": 0}, "time": 3000,
            "nearby": [
                {"type": "minecraft:skeleton", "hostile": True, "screened": True,
                 "pos": {"x": 3, "y": 52, "z": 1}},
                {"type": "minecraft:skeleton", "hostile": True, "screened": True,
                 "pos": {"x": -8, "y": 64, "z": 9}},
            ],
        }
        self.assertEqual(list(active_threats(state)), [(-8, 64, 9)])

    def test_backpedal_keeps_the_camera_facing_the_attacking_skeleton(self):
        position = {"x": 10.5, "y": 66, "z": -3.5}
        right, forward = retreat_sticks(position, 0, (10, 66, -5))
        self.assertAlmostEqual(right, 0)
        self.assertLess(forward, -.9)
        right, forward = retreat_sticks(position, 90, (10, 66, -5))
        self.assertGreater(right, .9)
        self.assertAlmostEqual(forward, 0)


if __name__ == "__main__":
    unittest.main()
