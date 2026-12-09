import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parents[2] / 'tools'
sys.path.insert(0, str(TOOLS / 'mushroom-qa'))
from incidents import update_incidents

NOW = 200000
FRAME = '95-deep-0001.png'
REVIEW = {'class': 'dark-tunnel', 'rule': 'Light the working face before digging.',
          'player_would': 'Place a torch near the exposed stone.', 'confidence': .9,
          'evidence_frames': [FRAME]}


class VisualIncidents(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.claims = self.home / 'tight-loop/claims'
        self.claims.mkdir(parents=True)

    def trial(self, ident, at, review=REVIEW):
        p = self.home / 'bench/runs/rev/mine/seed/stamp' / ('expedition-survival.' + ident)
        (p / 'progress-screenshots').mkdir(parents=True)
        (p / 'progress-screenshots' / FRAME).touch()
        (p / 'status').write_text('failed')
        os.utime(p / 'status', (at, at))
        (p / 'visual-review.json').write_text(json.dumps(review))
        (self.claims / (ident + '.json')).write_text(json.dumps({'trial': str(p)}))
        return p

    def update(self, state=None):
        return update_incidents(self.home, state or {}, {}, NOW, java={})

    def test_three_distinct_public_trials_in_window_survive_restart(self):
        self.trial('expired', NOW - 86401)
        one = self.trial('one', NOW - 86400)
        (self.claims / 'retry.json').write_text(json.dumps({'trial': str(one)}))
        self.trial('two', NOW - 300)
        state = self.update()
        self.assertFalse(state['incidents'])
        self.trial('three', NOW)
        state = self.update(json.loads(json.dumps(state)))
        self.assertEqual(len(state['incidents']), 1)
        incident, = self.update(state)['incidents'].values()
        self.assertEqual(incident['attempts'], 3)
        self.assertEqual(incident['latest']['rule'], REVIEW['rule'])
        self.assertEqual(incident['latest']['evidence_frames'], [FRAME])

    def test_private_missing_and_invalid_evidence_do_not_count(self):
        self.trial('ok', NOW)
        p = self.trial('private', NOW)
        (p / '.mushroom-text-only').touch()
        self.trial('missing', NOW, dict(REVIEW, evidence_frames=['95-deep-0099.png']))
        self.trial('invalid', NOW, dict(REVIEW, confidence=True))
        self.trial('extra', NOW, dict(REVIEW, second_rule='also dig'))
        state = self.update()
        self.assertFalse(state['incidents'])
        self.assertEqual(sum(x['attempts'] for x in state['candidates'].values()), 1)
