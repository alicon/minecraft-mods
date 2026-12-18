import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from kb import KNOWLEDGE_DATABASE
from memo_decision import record


class MemoDecisionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.key = '2026-12-14'
        self.memo = self.home / 'knowledge/memos/.receipts' / self.key / 'memo-publication.json'
        self.memo.parent.mkdir(parents=True)
        self.memo.write_text(json.dumps(dict(id=42, author='alicon',
            url='https://github.com/alicon/minecraft-mods/issues/191#issuecomment-42')))

    def test_retries_preserve_one_decision_and_link_the_actual_relay_and_effect(self):
        args = (self.home, self.key, 'chief-session/turn-7', 'Prioritize companion checks')
        decision = record(*args)
        with self.assertRaises(ValueError):
            record(*args, effect='test-run-8')
        self.assertEqual(record(*args, relay='queue-15'), decision)
        self.assertEqual(record(*args, effect='test-run-8'), decision)
        self.assertEqual(record(*args), decision)
        with self.assertRaises(ValueError):
            record(*args, relay='queue-16')
        with self.assertRaises(ValueError):
            record(*args[:-1], 'Different priority')
        with sqlite3.connect(self.home / KNOWLEDGE_DATABASE) as db:
            row, = db.execute('SELECT decision, why FROM decision')
            self.assertEqual(row[0], args[-1])
            self.assertIn('issuecomment-42', row[1])
            self.assertIn('queue-15', row[1])
            self.assertIn('test-run-8', row[1])

    def test_requires_existing_publication_and_a_separate_reply(self):
        for key, reply in [('../week', 'turn'), (self.key, ''), ('unknown', 'turn'),
                           (self.key, json.loads(self.memo.read_text())['url'])]:
            with self.assertRaises(ValueError):
                record(self.home, key, reply, 'Decision')
        self.assertFalse((self.home / KNOWLEDGE_DATABASE).exists())
