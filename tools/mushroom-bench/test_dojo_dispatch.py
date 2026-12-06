from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from bet_factory import assign
from bet_queue import register
from dojo_dispatch import proposal, qualifying_receipts
from fixtures import sha256, write_json
from kb import KNOWLEDGE_DATABASE, writer


BASE = 'a' * 40


class DojoDispatchTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)

    def confirmation(self, identity, gain, drill='walk', *, complete=True):
        report = self.home / 'reports' / identity
        report.mkdir(parents=True)
        summary = {'drill': drill, 'complete': complete, 'n': 24,
                   'level': 4, 'meanDiff': gain, 'p': 0.01, 'ci95': [gain - 5, gain + 5],
                   'production': {'unstuck': 'none'}, 'champion': {'unstuck': identity}}
        source = report / 'dojo-tuning.json'
        write_json(source, {'confirmations': [summary]})
        root = self.home / 'dojo/.confirmations/mac' / BASE
        root.mkdir(parents=True, exist_ok=True)
        write_json(root / f'{identity}.json',
                   {'id': identity, 'lane': 'mac', 'base': BASE, 'summary': summary,
                    'report': str(report), 'sha256': sha256(source)})
        return source

    def test_requires_large_independently_confirmed_gain_and_original_receipt(self):
        self.confirmation('small', 9)
        self.confirmation('unfinished', 32, complete=False)
        self.confirmation('large', 28)
        self.confirmation('changed', 40).write_text('{}')
        self.assertEqual([row['id'] for row in qualifying_receipts(self.home, 'mac', BASE)], ['large'])
        self.assertEqual(list(qualifying_receipts(self.home, 'mac', 'b' * 40)), [])

    def test_uses_weakest_applicable_ready_rung_and_moves_on_to_next_gain(self):
        self.confirmation('strongest', 36)
        self.confirmation('next', 27)
        self.confirmation('small', 9)
        targets = {'find-exposed-iron': {'parent': 'S2-iron'},
                   'reach-portal-room': {'parent': 'S5-eyes'}}
        ladder = SimpleNamespace(definitions=targets, manifest='roster-fixture.json')
        progress = self.home / 'bench/ladders/progress-mac.json'
        progress.parent.mkdir(parents=True)
        write_json(progress, {'version': 3, 'rungs': {'find-exposed-iron': {'rate': 0.6},
                                                    'reach-portal-room': {'rate': 0.4}}})
        with patch('dojo_dispatch.available_scopes', return_value=[ladder]), \
                writer(self.home / KNOWLEDGE_DATABASE) as db:
            bet, evidence, claim, _ = proposal(self.home, 'mac', BASE, 3, {}, db)
            self.assertEqual((evidence['id'], claim), ('strongest', 'reach-portal-room'))
            register(db, bet, 1)
            db.execute('INSERT INTO dojo_offer VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                       (1, 'mac', BASE, 'walk', 4, 36, 'strongest', 3, '[]', claim))
            db.execute("UPDATE candidate_bet SET state='retired' WHERE issue=1")
            _, evidence, claim, _ = proposal(self.home, 'mac', BASE, 3, {}, db)
            self.assertEqual((evidence['id'], claim), ('next', 'reach-portal-room'))

    def test_scoped_slots_prefer_strongest_fresh_candidate(self):
        with writer(self.home / KNOWLEDGE_DATABASE) as db:
            for issue, gain, base in ((1, 20, BASE), (2, 32, BASE), (3, 41, 'b' * 40)):
                register(db, {'target': 'iron', 'hypothesis': f'Proposal {issue}', 'segment': 'S2-iron',
                              'success': 'Find ore', 'refuted': 'Still misses ore'}, issue)
                db.execute('INSERT INTO dojo_offer VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                           (issue, 'mac', base, 'walk', 4, gain, str(issue), 3, '[]', 'find-exposed-iron'))
            rows = assign(db, {}, {'mac': 8, 'linux': 11}, scoped_pins={'mac': BASE})
            self.assertEqual([row['issue'] for row in rows if row['state'] == 'building'], [2])
