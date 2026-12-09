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
            expected = mac_creative_cases()
            for cycle in range(len(expected)):
                start = cycle * CREATIVE_CYCLE_SECONDS
                selected = tick(home, start, creative_only=True)
                self.assertEqual(tick(home, start + 300, creative_only=True), selected)
                results.append(selected)
            self.assertEqual([row['scenario'] for row in results], expected)
            self.assertTrue(all(row['platform'] == 'Mac · Java' and row['adapter'].startswith('java:')
                                for row in results))
            self.assertEqual({row['id'] for row in scenario_browser(home, {'cases': []})['proposals']},
                             {row['proposal'] for row in results})
            wrapped = tick(home, len(expected) * CREATIVE_CYCLE_SECONDS, creative_only=True)
            self.assertEqual(wrapped['scenario'], expected[0])
            research.assert_not_called()

    def test_paused_application_defers_creative_cycle(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            marker = home / APPLICATION_PAUSE
            marker.parent.mkdir(parents=True, exist_ok=True)
            marker.touch()
            self.assertIsNone(tick(home, 0, creative_only=True))
            self.assertFalse((home / 'meta-supervisor/creative-scout.json').exists())

    def test_hard_biome_cases_share_the_resource_adapter_and_failure_kind(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            (home / 'meta-supervisor').mkdir()
            cases = mac_creative_cases()
            hard_starts = [tick(home, cases.index(case) * CREATIVE_CYCLE_SECONDS, creative_only=True)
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
