from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from creative_recurrence import candidates, generate, fixture_for, DATABASE, REPLAY_CATALOG
from creative_rotation import CreativeRotation
from fixtures import read_json, write_json
from kb import writer
from scenarios import scenario_catalog


class CreativeRecurrenceTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name).resolve()
        self.database = self.home / DATABASE
        self.key = 'M7-stay: Companion moved away before the owner returned'

    def add_report(self, name, revision, *, private=False):
        report = self.home / 'bench/runs' / f'expedition-survival.{name}'
        report.mkdir(parents=True)
        (report / 'game.log').touch()
        if private:
            (report / '.mushroom-private-benchmark').touch()
        with writer(self.database) as db:
            db.execute('''INSERT INTO run (id, revision, category, report, source, outcome, finished_at)
                          VALUES (?, ?, ?, ?, 'bench', 'fail-mushroom', '2026-12-04T02:00:00Z')''',
                       (name, revision, self.key, str(report)))
        return report

    def test_public_recurrence_adds_one_saved_case_and_reuses_it(self):
        report = self.add_report('public', 'a' * 40)
        self.add_report('private', 'b' * 40, private=True)
        fixture = self.home / 'knowledge/replay-fixtures/long-stay'
        (fixture / 'world').mkdir(parents=True)
        write_json(fixture / 'fixture.json', {
            'category': self.key, 'source_report': str(report), 'source_run': 'public',
            'start': 'preceding-checkpoint', 'stage': 'iron', 'origin': 'natural', 'seed': -104,
            'sha256_of_tar': 'valid-hash-placeholder',
        })
        write_json(fixture / 'restore.json', {})
        with writer(self.database) as db:
            db.execute("INSERT INTO category (key, kind, replay_fixture) VALUES (?, 'mushroom', ?)",
                       (self.key, str(fixture)))
        self.assertIsNone(generate(self.home))
        self.add_report('public2', 'b' * 40)
        scenario = generate(self.home)
        self.assertIsNotNone(scenario)
        self.assertIsNone(generate(self.home))
        record = read_json(self.home / REPLAY_CATALOG / scenario / 'replay.json')
        self.assertEqual((record['distinct_runs'], record['distinct_revisions']), (2, 2))
        public = next(row for row in scenario_catalog(home=self.home)['cases'] if row['id'] == scenario)
        self.assertEqual(public['creative']['failure_kind'], self.key)
        self.assertNotIn(str(fixture), str(public))
        self.assertNotIn('-104', str(public))
        rotation = CreativeRotation(self.home, {'revision': 'b' * 40, 'seed': 12})
        write_json(rotation.selection_path, {'scenario': scenario, 'cycle': 7, 'platform': 'Mac · Java',
                                             'catalog_version': rotation.version, 'adapter': 'java:category-replay'})
        self.assertEqual(rotation.next_selection(6), (scenario, 7))
        self.assertIsNone(rotation.next_selection(7))
        self.assertEqual(rotation.start(scenario), ('iron', ('saved-checkpoint', -104, fixture)))
        self.assertEqual(rotation.definition('iron', scenario)['start']['origin'], 'natural')
        write_json(fixture / 'fixture.json', {})
        with self.assertRaisesRegex(ValueError, 'original fixture receipt has changed'):
            fixture_for(self.home, scenario)

    def test_observer_counts_distinct_live_runs_and_revisions(self):
        first = self.add_report('first', 'a' * 40)
        second = self.add_report('second', 'b' * 40)
        private = self.add_report('private', 'c' * 40, private=True)

        def observe(identity, report, revision, purpose, *, legacy=False):
            with writer(self.database) as db:
                db.execute('INSERT INTO wtf VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                           (identity, report.name if legacy else str(report), revision, 5, 3,
                            'lost-the-dog', 'Dog is missing', 'frame.png',
                            'state', 0.9, 'vision', purpose, '2026-12-04T02:02:00Z', 'prompt-digest', 'frame-digest'))

        observe('one', first, 'a' * 40, 'live')
        observe('frame-duplicate', first, 'a' * 40, 'live')
        observe('calibration', second, 'b' * 40, 'calibration')
        observe('private', private, 'c' * 40, 'live')
        self.assertEqual(list(candidates(self.home)), [])
        observe('two', second, 'b' * 40, 'live', legacy=True)
        (kind, evidence), = candidates(self.home)
        self.assertEqual(kind, 'wtf:lost-the-dog')
        self.assertEqual(set(evidence.reports), {str(first), str(second)})
