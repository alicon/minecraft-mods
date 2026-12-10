import json
import os
from pathlib import Path
import tempfile
import time
import unittest

from file_violations import death_observations, observations, sweep
from test_file_violations import FakeGithub

REV = 'a' * 40


def trial(runs, name='expedition-survival.X1', *, status='finished'):
    path = runs / REV / 'craft-bed' / 'seed-1' / '20261209T000000Z' / name
    path.mkdir(parents=True)
    (path / 'postmortem.json').write_text('{}')
    (path / 'status').write_text(status + '\n')
    return path


class DeathFilingTests(unittest.TestCase):
    def test_deaths_file_as_m0_death_with_cause_deduplicated(self):
        with tempfile.TemporaryDirectory() as location:
            report = Path(location)
            death = {'tick': 23332, 'dimension': 'minecraft:overworld', 'dog_pos': [1, 2, 3],
                     'source': 'mob', 'cause': 'Mushroom was slain by Zombie'}
            (report / 'mushroom-deaths.jsonl').write_text(json.dumps(death) + '\n' + json.dumps(death) + '\n')
            items = list(death_observations(report, 'craft-bed', REV))
            self.assertEqual(len(items), 1)
            self.assertEqual(items[0]['title'], 'Mushroom M0-death · was slain by Zombie')
            self.assertIn('mob', items[0]['evidence'])

    def test_observations_include_deaths(self):
        with tempfile.TemporaryDirectory() as location:
            report = Path(location)
            (report / 'mushroom-deaths.jsonl').write_text('{"cause": "Mushroom drowned"}\n')
            self.assertEqual([item['title'] for item in observations(report, 'f', REV)],
                             ['Mushroom M0-death · drowned'])


class SweepTests(unittest.TestCase):
    def test_sweep_files_each_finished_trial_once(self):
        with tempfile.TemporaryDirectory() as location:
            runs = Path(location) / 'runs'
            first = trial(runs)
            (first / 'mushroom-deaths.jsonl').write_text('{"cause": "Mushroom fell from a high place"}\n')
            unfinished = trial(runs, 'expedition-survival.X2', status='ready')
            (unfinished / 'mushroom-deaths.jsonl').write_text('{"cause": "Mushroom burned to death"}\n')
            github = FakeGithub()
            state = Path(location) / 'sweep.json'
            receipts = Path(location) / 'receipts.json'
            self.assertEqual(sweep(runs, 0, github, state, receipts), [('created', 123)])
            self.assertEqual(sweep(runs, 0, github, state, receipts), [])
            self.assertEqual(len(github.records), 1)
            self.assertIn('Fixture `seed-1`', github.records[0]['body'])
            old = time.time() - 3600
            os.utime(unfinished / 'mushroom-deaths.jsonl', (old, old))
            self.assertEqual(sweep(runs, 0, github, state, receipts), [])
            (unfinished / 'status').write_text('failed\n')
            self.assertEqual(len(sweep(runs, 0, github, state, receipts)), 1)
            self.assertEqual(sweep(runs, 0, github, state, receipts), [])

    def test_sweep_finds_exported_linux_reports(self):
        with tempfile.TemporaryDirectory() as location:
            root = Path(location)
            runs = root / 'runs'
            report = trial(runs, 'reports/expedition-survival.Lqlmoo', status='failed')
            (report / 'mushroom-deaths.jsonl').write_text('{"cause": "Mushroom drowned"}\n')
            github = FakeGithub()
            self.assertEqual(sweep(runs, 0, github, root / 'state.json', root / 'receipts.json'), [('created', 123)])
            self.assertIn('Fixture `seed-1`', github.records[0]['body'])

    def test_sweep_skips_held_out_reports(self):
        with tempfile.TemporaryDirectory() as location:
            root = Path(location)
            runs = root / 'runs'
            runs.mkdir()
            held_out = root / 'held-out'
            report = trial(held_out)
            (report / 'mushroom-deaths.jsonl').write_text('{"cause": "Mushroom drowned"}\n')
            alias = runs / report.relative_to(held_out)
            alias.parent.mkdir(parents=True)
            alias.symlink_to(report, target_is_directory=True)
            github = FakeGithub()
            for selected in (runs, held_out):
                self.assertEqual(sweep(selected, 0, github, root / 'state.json', root / 'receipts.json'), [])
            self.assertEqual(github.writes, [])

    def test_creative_lane_files_with_scenario_as_fixture(self):
        with tempfile.TemporaryDirectory() as location:
            creative = Path(location) / 'creative'
            run = creative / REV / 'companion-feed' / 'seed-1' / '20261209T000000Z-standing-mac' / 'expedition-survival.A1'
            run.mkdir(parents=True)
            (run / 'status').write_text('failed\n')
            (run / 'mushroom-deaths.jsonl').write_text('{"cause": "Mushroom starved to death"}\n')
            github = FakeGithub()
            results = sweep(creative, 0, github, Path(location) / 's.json', Path(location) / 'r.json',
                            prefix='creative/')
            self.assertEqual(results, [('created', 123)])
            self.assertIn('companion-feed', github.records[0]['body'])


if __name__ == '__main__':
    unittest.main()
