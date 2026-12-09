import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from world_variety import TERRAIN_GROUPS, WATER_GROUPS, fresh_seed, gate_roster, record_traversal, record_world, seed_profiles


class WorldVarietyTests(unittest.TestCase):
    def test_gate_rotation_stays_matched_through_retries(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            definitions = {'S0-adopt': {'id': 'S0-adopt', 'start': {'kind': 'fresh', 'origin': 'natural'}}}
            names = list(definitions)
            manifest = root / 'selection.json'
            first, identity = gate_roster(root, definitions, names, 'linux', 'base', 'candidate-a', manifest=manifest)
            self.assertEqual((first, identity), gate_roster(root, definitions, names, 'linux', 'base', 'candidate-a',
                                                             manifest=manifest))
            second, _ = gate_roster(root, definitions, names, 'linux', 'base', 'candidate-b')
            self.assertNotEqual(first, second)
            self.assertEqual(len({seed_profiles()[start[1]]['group'] for start in first[names[0]]}), 10)

    def test_water_focus_covers_each_geography_in_the_first_look(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            name = 'S1-stone'
            definitions = {name: {'id': name, 'start': {'kind': 'fresh', 'origin': 'natural'}}}
            manifest = root / 'water.json'
            roster, identity = gate_roster(root, definitions, [name], 'linux', 'base', 'candidate',
                                           manifest=manifest, focus='water-traversal')
            groups = [seed_profiles()[start[1]]['group'] for start in roster[name]]
            self.assertEqual(groups[:8], list(WATER_GROUPS) * 2)
            self.assertEqual(len({start[1] for start in roster[name]}), 10)
            self.assertEqual(identity['focus'], 'water-traversal')
            with self.assertRaisesRegex(ValueError, 'cannot change focus'):
                gate_roster(root, definitions, [name], 'linux', 'base', 'candidate', manifest=manifest)

    def test_terrain_focus_matches_all_three_geographies_in_its_first_look(self):
        name = 'S1-stone'
        definitions = {name: {'id': name, 'start': {'kind': 'fresh', 'origin': 'natural'}}}
        roster, _ = gate_roster(Path('/unused'), definitions, [name], 'mac', 'base', 'candidate',
                                focus='terrain-traversal')
        self.assertEqual([seed_profiles()[case[1]]['group'] for case in roster[name][:6]],
                         list(TERRAIN_GROUPS) * 2)

    def test_archive_metadata_is_read_only_during_gate_roster_pinning(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            name = 'S2-iron'
            archive = root / name
            archive.mkdir()
            ids = [f'seed-{seed}' for seed in range(1, 11)]
            (archive / 'fixtures.json').write_text(json.dumps(ids))
            data = {}
            for seed, identity in enumerate(ids, 1):
                path = archive / identity / 'fixture.json'
                path.parent.mkdir()
                data[path] = json.dumps({'seed': seed, 'origin': 'natural', 'sha256_of_tar': 'test'})
                path.write_text(data[path])
            definition = {'id': name, 'start': {'kind': 'archive', 'origin': 'natural',
                                                 'fixture': f'{name}/fixtures.json'}}
            manifest = root / 'comparison.json'
            gate_roster(root, {name: definition}, [name], 'linux', 'base', 'candidate', manifest=manifest)
            self.assertTrue(manifest.is_file())
            self.assertEqual({path: path.read_text() for path in data}, data)

    def test_exploration_draws_from_undersampled_and_unseen_biomes(self):
        worlds = list(seed_profiles().values())
        preferred = next(row for row in worlds if row['group'] == 'dark-forest')
        counts = {row['biome']: 5 for row in worlds}
        counts[preferred['biome']] = 0
        used = {row['seed'] for row in worlds
                if row['biome'] == preferred['biome'] and row != preferred}
        self.assertEqual(fresh_seed(used, counts), preferred['seed'])

    def test_native_terrain_counts_distinguish_blocked_stop_and_safe_arrival(self):
        with TemporaryDirectory() as scratch:
            trace = Path(scratch) / 'actions.jsonl'
            rows = [{'action': 'terrain_traversal', 'event': 'attempt'},
                    {'action': 'terrain_traversal', 'event': 'landed'},
                    {'action': 'go_to', 'reason': 'stuck'}]
            trace.write_text(''.join(json.dumps(row) + '\n' for row in rows))
            trial = {'report': scratch, 'outcome': 'fail-bot', 'category': 'Could not reach safe sidewalk'}
            result = record_traversal(trial)['terrain_traversal']
            self.assertEqual(result, {'trace_available': True, 'blocked_stop': True, 'attempts': 1,
                                      'landings': 1, 'companion_waits': 0})

    def test_native_spawn_wins_over_seed_prediction(self):
        with TemporaryDirectory() as scratch:
            report = Path(scratch)
            (report / 'game.log').write_text('Expedition start biome: minecraft:dark_forest\n')
            result = record_world({'report': scratch}, next(iter(seed_profiles())))
            self.assertEqual(result['spawn_biome'], 'minecraft:dark_forest')
            self.assertEqual(result['biome_source'], 'native')
