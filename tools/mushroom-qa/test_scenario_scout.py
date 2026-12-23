import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from control import APPLICATION_PAUSE
from qa_team import scenario_browser
from scenario_scout import CREATIVE_CYCLE_SECONDS, CREATIVE_PLATFORM, tick


def mac_creative_cases():
    catalog = Path(__file__).resolve().parents[1] / 'mushroom-multiverse/scenarios.json'
    return [row['id'] for row in json.loads(catalog.read_text())['cases']
            if 'creative' in row and CREATIVE_PLATFORM in row['lanes']]


class CreativeScenarioTests(unittest.TestCase):
    def test_each_case_rotates_once_and_restarting_the_cycle_reuses_its_proposal(self):
        with TemporaryDirectory() as directory, patch('scenario_scout.research') as research:
            home = Path(directory)
            (home / 'meta-supervisor').mkdir()
            results = []
            cases = mac_creative_cases()
            noelle = [case for case in cases if case.startswith('noelle-')]
            for cycle in range(4 * len(cases)):
                start = cycle * CREATIVE_CYCLE_SECONDS
                selected = tick(home, start, creative_only=True)
                self.assertEqual(tick(home, start + 300, creative_only=True), selected)
                results.append(selected)
            selected_cases = [row['scenario'] for row in results]
            self.assertEqual(selected_cases[3::4], cases)
            play_turns = [case for index, case in enumerate(selected_cases) if index % 4 != 3]
            self.assertEqual(play_turns, [noelle[index % len(noelle)] for index in range(3 * len(cases))])
            self.assertTrue(all(row['platform'] == 'Mac · Java' and row['adapter'].startswith('java:')
                                for row in results))
            proposals = scenario_browser(home, {'cases': []})['proposals']
            self.assertEqual([row['id'] for row in proposals],
                             [row['proposal'] for row in reversed(results[-len(proposals):])])
            wrapped = tick(home, (len(results) + 3) * CREATIVE_CYCLE_SECONDS, creative_only=True)
            self.assertEqual(wrapped['scenario'], cases[0])
            self.assertTrue(set(cases) <= {row['scenario'] for row in results}, 'every case still gets a turn')
            research.assert_not_called()

    def test_paused_application_defers_creative_cycle(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            marker = home / APPLICATION_PAUSE
            marker.parent.mkdir(parents=True, exist_ok=True)
            marker.touch()
            self.assertIsNone(tick(home, 0, creative_only=True))
            self.assertFalse((home / 'meta-supervisor/creative-scout.json').exists())

    def test_verified_checkpoint_uses_a_wider_catalog_turn(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            scenario = 'creative-replay-' + 'a' * 24
            replay = {'id': scenario, 'title': 'Replay a native failure',
                      'player_goal': 'Resume the public checkpoint', 'checks': ['Keep the same dog'],
                      'creative': {'failure_kind': 'missing dog', 'capability': 'checkpoint'},
                      'lanes': {CREATIVE_PLATFORM: {'adapter': 'java:category-replay', 'variants': ['saved-checkpoint']}}}
            with patch('scenario_scout.standing_eligibility',
                       return_value={'managed': [], 'eligible': [], 'replay': replay}):
                for cycle in range(3):
                    selection = tick(home, cycle * CREATIVE_CYCLE_SECONDS, creative_only=True)
                    self.assertTrue(selection['scenario'].startswith('noelle-'))
                selected = tick(home, 3 * CREATIVE_CYCLE_SECONDS, creative_only=True)
                self.assertEqual(selected['scenario'], scenario)
                self.assertEqual(selected['adapter'], 'java:category-replay')
                self.assertEqual(tick(home, 3 * CREATIVE_CYCLE_SECONDS + 300, creative_only=True), selected)

    def test_hard_biome_cases_share_the_resource_adapter_and_failure_kind(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            (home / 'meta-supervisor').mkdir()
            cases = mac_creative_cases()
            hard_starts = [tick(home, (4 * cases.index(case) + 3) * CREATIVE_CYCLE_SECONDS, creative_only=True)
                           for case in ('creative-desert-escape', 'creative-island-escape')]
            self.assertEqual({item['adapter'] for item in hard_starts}, {'java:resource-start'})
            self.assertEqual({item['variation'] for item in hard_starts}, {'desert', 'island'})
            self.assertEqual({item['failure_kind'] for item in hard_starts}, {'resource-poor-start'})

    def test_settled_selection_waits_and_changed_inputs_wake_the_same_cycle(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            (home / 'meta-supervisor').mkdir()
            managed = mac_creative_cases()
            settled = {'managed': managed, 'eligible': [], 'fingerprints': {'companion-feed': 'old'}}
            with patch('scenario_scout.standing_eligibility', return_value=settled) as eligibility:
                paused = tick(home, 0, creative_only=True)
                self.assertIsNone(paused['scenario'])
                self.assertFalse(scenario_browser(home, {'cases': []})['proposals'])
                eligibility.return_value = {**settled, 'eligible': ['companion-feed'],
                                            'fingerprints': {'companion-feed': 'changed'}}
                selected = tick(home, 300, creative_only=True)
                self.assertEqual(selected['scenario'], 'companion-feed')
                self.assertEqual(tick(home, 600, creative_only=True), selected)
