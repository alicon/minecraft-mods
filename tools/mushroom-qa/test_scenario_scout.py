from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from control import APPLICATION_PAUSE
from qa_team import scenario_browser
from scenario_scout import CREATIVE_CYCLE_SECONDS, tick


class CreativeScenarioTests(unittest.TestCase):
    def test_each_case_rotates_once_and_restarting_the_cycle_reuses_its_proposal(self):
        with TemporaryDirectory() as directory, patch('scenario_scout.research') as research:
            home = Path(directory)
            (home / 'meta-supervisor').mkdir()
            results = []
            for cycle in range(6):
                start = cycle * CREATIVE_CYCLE_SECONDS
                selected = tick(home, start, creative_only=True)
                self.assertEqual(tick(home, start + 300, creative_only=True), selected)
                results.append(selected)
            self.assertEqual(len({row['scenario'] for row in results}), 6)
            self.assertEqual(len({row['failure_kind'] for row in results}), 6)
            self.assertTrue(all(row['platform'] == 'Mac · Java' and row['adapter'].startswith('java:')
                                for row in results))
            self.assertEqual({row['id'] for row in scenario_browser(home, {'cases': []})['proposals']},
                             {row['proposal'] for row in results})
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
            scenarios = [tick(home, index * CREATIVE_CYCLE_SECONDS, creative_only=True) for index in range(8)]
            hard_starts = [item for item in scenarios if item['adapter'] == 'java:resource-start']
            self.assertEqual({item['variation'] for item in hard_starts}, {'desert', 'island'})
            self.assertEqual({item['failure_kind'] for item in hard_starts}, {'resource-poor-start'})
