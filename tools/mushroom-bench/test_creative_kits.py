from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from creative_rotation import CreativeRotation
from fixtures import write_json
from results import record_creative_kit


class CreativeKitTest(unittest.TestCase):
    def test_repeats_a_named_kit_and_varies_specialist_and_random_loadouts(self):
        with TemporaryDirectory() as directory:
            rotation = CreativeRotation(Path(directory), {'revision': 'a' * 40, 'seed': 14721})
            scenario = 'creative-cave-expedition'
            condition = lambda cycle: rotation.kit_conditions(scenario, cycle)
            self.assertEqual([condition(cycle)['MUSHROOM_EXPEDITION_KIT_ID'] for cycle in range(4)],
                             ['explorer', 'deep-miner', 'adventurer', 'random-loot'])
            self.assertEqual(condition(0), condition(4))
            self.assertEqual([condition(cycle)['MUSHROOM_EXPEDITION_KIT_ROLL'] for cycle in (1, 5, 9)],
                             ['0', '1', '2'])
            self.assertNotEqual(condition(3), condition(7))
            equipped = rotation.definition('stone', 'creative-archipelago-equipped', kit_cycle=0)
            self.assertEqual(equipped['start']['origin'], 'assisted')
            unarmed = rotation.definition('stone', 'creative-archipelago')
            self.assertEqual(unarmed['start']['origin'], 'natural')
            self.assertNotIn('MUSHROOM_EXPEDITION_KIT_ID', unarmed['environment'])

    def test_native_receipt_matches_assisted_kit_and_rejects_a_natural_run(self):
        with TemporaryDirectory() as directory:
            report = Path(directory)
            env = {'MUSHROOM_EXPEDITION_KIT_ID': 'random-loot', 'MUSHROOM_EXPEDITION_KIT_ROLL': '7',
                   'MUSHROOM_EXPEDITION_KIT_SCENARIO': 'creative-cave-expedition'}
            assisted = {'origin': 'assisted', 'outcome': 'pass'}
            self.assertEqual(record_creative_kit(assisted, report, 'cave-expedition', env)['outcome'], 'fail-harness')
            write_json(report / 'creative-kit.json', {'kit_id': 'random-loot', 'kit_roll': '7',
                       'scenario': 'creative-cave-expedition', 'origin': 'assisted', 'delivery': 'chest',
                       'items': [{'id': 'minecraft:iron_pickaxe', 'count': 1}]})
            score = record_creative_kit(assisted, report, 'cave-expedition', env)
            self.assertEqual(score['outcome'], 'pass')
            self.assertEqual(score['kit_id'], 'random-loot')
            self.assertEqual(record_creative_kit({'origin': 'natural', 'outcome': 'pass'},
                                                 report, 'stone', {})['outcome'], 'fail-harness')
            self.assertEqual(record_creative_kit(assisted, report, 'cave-expedition',
                                                 {**env, 'MUSHROOM_EXPEDITION_KIT_ROLL': '8'})['outcome'], 'fail-harness')
