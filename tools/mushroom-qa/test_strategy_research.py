import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

import strategy_research as research


class StrategyTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.directory = self.home / 'strategy-research'
        self.directory.mkdir()
        self.audit = self.home / 'audit.sqlite3'
        with sqlite3.connect(self.audit) as db:
            db.execute('CREATE TABLE records(id TEXT, title TEXT, kind TEXT, at TEXT, platform TEXT)')
            db.execute('CREATE VIRTUAL TABLE search_records USING fts5(id UNINDEXED, title, body)')
            db.execute('INSERT INTO records VALUES (?,?,?,?,?)',
                       ('case', 'Early food detour', 'failure', '2026-12-02', 'Mac · Java'))
            db.execute('INSERT INTO search_records VALUES (?,?,?)', ('case', 'Foraging', 'Food and more food'))
        self.reports = self.home / 'reports'
        self.report = self.reports / 'expedition-survival.example'
        self.report.mkdir(parents=True)
        (self.report / 'status').write_text('ready')
        self.lookups = []

    def tactic(self, topic, history):
        self.lookups.append((topic, history))
        return dict(steps=['Scout near camp', 'Verify the meal'], evidence='Hunger increased',
                    sources=[{'url': 'https://minecraft.net/a', 'title': 'A'},
                             {'url': 'https://minecraft.wiki/b', 'title': 'B'}])

    def trial(self, id, result, when, research_id=None):
        with (self.report / 'expedition-review-decisions.jsonl').open('a') as stream:
            for event in [
                dict(event='selected', id=id, goal='gather-food', reason='Find edible food'),
                dict(event='outcome', id=id, at=when, result=result, evidence={'researchId': research_id}),
            ]:
                stream.write(json.dumps(event) + '\n')

    def test_repeated_failures_research_after_retrieving_prior_history(self):
        self.trial('one', 'no-progress', '2026-12-02T00:00:01Z')
        research.work(self.directory, self.audit, [self.reports], now=100, lookup=self.tactic)
        self.assertEqual(self.lookups, [])
        self.trial('two', 'no-progress', '2026-12-02T00:00:02Z')
        research.work(self.directory, self.audit, [self.reports], now=101, lookup=self.tactic)
        self.assertEqual(len(self.lookups), 1)
        topic, history = self.lookups[0]
        self.assertEqual(topic, 'food')
        self.assertEqual([row['result'] for row in history['trials']], ['no-progress', 'no-progress'])
        self.assertEqual(history['audit_matches'][0]['title'], 'Early food detour')
        brief = research.read_json(self.directory / 'briefs/food.json')
        self.trial('three', 'made-progress', '2026-12-02T00:00:03Z', brief['id'])
        research.work(self.directory, self.audit, [self.reports], now=102, lookup=self.tactic)
        self.assertEqual(len(self.lookups), 1)
        self.assertEqual(research.read_json(self.directory / 'status.json')['outcome'], 'made-progress')

    def test_reuses_verified_links_and_recovers_deleted_brief_from_sqlite(self):
        research.work(self.directory, self.audit, [], manual='terrain', now=100, lookup=self.tactic)
        brief = self.directory / 'briefs/terrain.json'
        brief.unlink()
        research.work(self.directory, self.audit, [], now=101, lookup=self.tactic)
        self.assertTrue(brief.is_file())
        research.work(self.directory, self.audit, [], manual='terrain', now=2000, lookup=self.tactic)
        self.assertEqual(len(self.lookups), 1)
        self.assertEqual(research.read_json(brief)['method'], 'reused a prior sourced strategy')

    def test_measured_failure_disqualifies_the_previous_strategy(self):
        research.work(self.directory, self.audit, [], manual='food', now=100, lookup=self.tactic)
        brief = self.directory / 'briefs/food.json'
        original_id = research.read_json(brief)['id']
        self.trial('one', 'no-progress', '2026-12-02T00:00:01Z', original_id)
        research.work(self.directory, self.audit, [self.reports], now=101, lookup=self.tactic)
        self.assertEqual(research.read_json(brief)['last_trial'],
                         {'goal': 'gather-food', 'result': 'no-progress'})
        research.work(self.directory, self.audit, [self.reports], now=2000, manual='food', lookup=self.tactic)
        self.assertEqual(len(self.lookups), 2)
        self.assertEqual(self.lookups[-1][1]['trials'][0]['research_id'], original_id)
        self.assertNotEqual(research.read_json(brief)['id'], original_id)

    def test_actual_web_receipt_is_required_for_source_urls(self):
        answer = self.tactic('food', {})
        with self.assertRaises(ValueError):
            research.validate(answer, {'https://minecraft.net/a'})
        self.assertEqual(len(research.validate(answer, {'https://minecraft.net/a', 'https://minecraft.wiki/b'})['sources']), 2)

    def test_search_uses_agy_when_selected_and_verifies_transcript_urls(self):
        from unittest import mock
        (self.home / 'inference.json').write_text(json.dumps({'harness': 'agy', 'agy_model': 'gemini-4-carbon-medium'}))
        payload = json.dumps({
            'steps': ['Collect kelp', 'Smelt near shelter'],
            'evidence': 'Food bar stays above 14',
            'sources': [
                {'title': 'Minecraft Wiki', 'url': 'https://minecraft.wiki/w/Food'},
                {'title': 'Minecraft Help', 'url': 'https://minecraft.net/en-us/article/food'},
            ],
        })
        def fake_run(*args, **kwargs):
            on_event = kwargs.get('on_event')
            if on_event:
                on_event({'type': 'item.completed', 'item': {'type': 'web_search', 'action': {'queries': ['minecraft food']}}})
            return payload, {}, 'conv-strategy-1', None

        with mock.patch.object(research.agy_harness, 'run_agy', side_effect=fake_run), \
                mock.patch.object(research.agy_harness, 'extract_transcript_urls',
                                  return_value={'https://minecraft.wiki/w/Food', 'https://minecraft.net/en-us/article/food'}):
            found = research.search('food', {'trials': [] , 'audit_matches': []}, qa_home=self.home)
        self.assertEqual(found['provider'], 'Antigravity CLI')
        self.assertEqual(found['model'], 'gemini-4-carbon-medium')
        self.assertEqual(found['queries'], ['minecraft food'])


if __name__ == '__main__':
    unittest.main()
