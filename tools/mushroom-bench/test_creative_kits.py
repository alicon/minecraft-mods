import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest

from creative_rotation import CreativeRotation, NATIVE_PROOF
from fixtures import write_json
from results import record_creative_kit


class CreativeKitTest(unittest.TestCase):
    def test_persona_is_explicit_and_scoped_to_noelle(self):
        with TemporaryDirectory() as directory:
            plan = dict(revision='a'*40, seed=10)
            scenario = 'noelle-circle-run'
            plain = CreativeRotation(Path(directory), plan)
            key = 'MUSHROOM_NOELLE_PERSONA'
            self.assertNotIn(key, plain.definition('noelle-play', scenario)['environment'])
            plan.update(noelle_persona='builder', noelle_noise_seed=0)
            practice = CreativeRotation(Path(directory), plan)
            env = practice.definition('noelle-play', scenario)['environment']
            self.assertEqual((env[key], env['MUSHROOM_NOELLE_NOISE_SEED']), ('builder', '0'))
            self.assertNotIn(key, practice.definition('feeding')['environment'])
            with self.assertRaises(ValueError):
                CreativeRotation(Path(directory), dict(plan, noelle_noise_seed=-1))

    def test_native_launcher_accepts_every_creative_stage(self):
        launcher = Path(__file__).resolve().parents[2] / 'scripts/run-mushroom-java-survival.sh'
        with TemporaryDirectory() as directory:
            workspace = Path(directory)
            script = workspace / 'scripts' / launcher.name
            script.parent.mkdir()
            shutil.copyfile(launcher, script)
            bridge = workspace / 'bridge.jar'
            bridge.touch()
            # Stop at the report-path check, before the launcher starts Minecraft.
            environment = {'PATH': os.defpath, 'HOME': str(Path.home()), 'MUSHROOM_EXPEDITION_NODE': 'true',
                           'MUSHROOM_EXPEDITION_REPORT_ROOT': 'relative-report'}
            for stage in NATIVE_PROOF:
                with self.subTest(stage=stage):
                    result = subprocess.run(['/bin/sh', script, bridge], capture_output=True, text=True,
                                            env={**environment, 'MUSHROOM_EXPEDITION_STAGE': stage}, timeout=10)
                    self.assertEqual(result.returncode, 2)
                    self.assertIn('The expedition report root must be an absolute path.', result.stderr)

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
