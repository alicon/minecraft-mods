from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from creative_rotation import CreativeRotation
from fixtures import write_json
from results import deep_dive_failure


class DeepDiveTest(unittest.TestCase):
    def test_creative_profiles_are_assisted_and_select_diving_gear(self):
        with TemporaryDirectory() as directory:
            rotation = CreativeRotation(Path(directory), {'revision': 'a' * 40, 'seed': 14721})
            for profile, kit in [('wreck', 'diver-shell'), ('ruin', 'diver-respiration'), ('currents', 'diver-shell')]:
                name = 'creative-deep-dive-' + profile
                definition = rotation.definition(rotation.stage(name), name, kit_cycle=0)
                self.assertEqual(definition['start']['origin'], 'assisted')
                self.assertEqual(definition['environment']['MUSHROOM_EXPEDITION_DIVE_PROFILE'], profile)
                self.assertEqual(definition['environment']['MUSHROOM_EXPEDITION_KIT_ID'], kit)

    def test_only_death_with_a_native_drowning_witness_gets_the_drowning_category(self):
        with TemporaryDirectory() as directory:
            report = Path(directory)
            path = report / 'deep-dive-native.json'
            score = {'measurement_valid': True, 'passed': False, 'dog_drowned': True, 'dog_deaths': 1}
            write_json(path, score)
            self.assertEqual(deep_dive_failure(report)[0], 'fail-mushroom')
            self.assertIn('companion-drowning', deep_dive_failure(report)[1])
            write_json(path, {**score, 'measurement_valid': False})
            self.assertEqual(deep_dive_failure(report)[0], 'fail-harness')
            write_json(path, {**score, 'dog_drowned': False})
            self.assertNotIn('drowning', deep_dive_failure(report)[1])

    def test_a_dog_that_waits_at_the_surface_can_pass(self):
        with TemporaryDirectory() as directory:
            report = Path(directory)
            write_json(report / 'deep-dive-native.json', {'measurement_valid': True, 'passed': True,
                       'dog_dived': False, 'dog_drowned': False, 'dog_deaths': 0, 'dog_regrouped': True})
            self.assertIsNone(deep_dive_failure(report))

    def test_a_native_diver_death_explains_an_incomplete_dive(self):
        with TemporaryDirectory() as directory:
            report = Path(directory)
            path = report / 'deep-dive-native.json'
            score = {'profile': 'currents', 'measurement_valid': False, 'passed': False,
                     'player_depth_below_surface': 34.0, 'player_deaths': 1, 'player_returned': False}
            write_json(path, score)
            self.assertEqual(deep_dive_failure(report), ('fail-bot', 'Deep dive: the player died during the dive'))
            for missing in ({'player_deaths': 0}, {'player_deaths': True}, {'player_deaths': '1'},
                            {'player_depth_below_surface': 0}, {'player_depth_below_surface': None}):
                with self.subTest(missing):
                    write_json(path, {**score, **missing})
                    self.assertEqual(deep_dive_failure(report)[0], 'fail-harness')
