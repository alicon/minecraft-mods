from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from creative_rotation import CreativeRotation
from fixtures import write_json
from results import classify, forest_fire_failure


class ForestFireTest(unittest.TestCase):
    def test_missing_exposure_remains_a_harness_result(self):
        with TemporaryDirectory() as directory:
            report = Path(directory)
            write_json(report / 'forest-fire-native.json', {
                'measurement_valid': False, 'passed': False, 'survived': True,
                'autonomous_escape': False, 'regrouped': True,
            })
            self.assertEqual(forest_fire_failure(report)[0], 'fail-harness')

    def test_player_rescue_does_not_turn_an_autonomous_failure_into_a_pass(self):
        with TemporaryDirectory() as directory:
            report = Path(directory)
            (report / 'status').write_text('finished')
            write_json(report / 'forest-fire-native.json', {
                'measurement_valid': True, 'passed': False, 'survived': True,
                'autonomous_escape': False, 'regrouped': True, 'player_rescue_attempted': True,
            })
            outcome, category = classify(report, {'status': 'finished', 'log_markers': ['native forest pass']}, 1)
            self.assertEqual(outcome, 'fail-mushroom')
            self.assertIn('forest-fire-escape', category)

    def test_forest_patterns_are_native_assisted_cases_with_the_pyro_kit(self):
        with TemporaryDirectory() as directory:
            rotation = CreativeRotation(Path(directory), {'revision': 'a' * 40, 'seed': 14721})
            for profile in ('front', 'ring', 'creep'):
                name = 'creative-forest-fire-' + profile
                definition = rotation.definition(rotation.stage(name), name, kit_cycle=0)
                self.assertEqual(definition['start']['origin'], 'assisted')
                self.assertEqual(definition['environment']['MUSHROOM_EXPEDITION_FIRE_PATTERN'], profile)
                self.assertEqual(definition['environment']['MUSHROOM_EXPEDITION_KIT_ID'], 'pyro')
