import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from skill_history import track_record


class SkillHistory(unittest.TestCase):
    def test_priors_use_same_rung_and_observed_skill_counts(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root)
            (home / 'knowledge').mkdir()
            self.assertEqual(track_record(home, 'stone'), {})
            with sqlite3.connect(home / 'knowledge/knowledge.sqlite3') as db:
                db.execute('CREATE TABLE run (source, segment, outcome, report, finished_at)')
                for i, stage in enumerate(('stone', 'iron')):
                    folder = home / str(i)
                    folder.mkdir()
                    (folder / 'postmortem.json').write_text(json.dumps({
                        'skill_sources': {'fast': [0, 4]} if not i else {'slow': [4, 4]}}))
                    db.execute("INSERT INTO run VALUES ('bench',?,'pass',?,?)", (stage, str(folder), i))
            prior = track_record(home, 'stone')
            self.assertGreater(prior['fast'], 0.5)
            self.assertNotIn('slow', prior)
            with sqlite3.connect(home / 'knowledge/knowledge.sqlite3') as db:
                db.execute('CREATE TABLE run_postmortem (segment, report, finished_at)')
                db.execute('INSERT INTO run_postmortem SELECT segment, report, finished_at FROM run')
                db.execute('DELETE FROM run')
            (home / '0/status').write_text('finished')
            self.assertEqual(track_record(home, 'stone'), prior)

    def test_each_brain_can_queue_once_and_the_winner_stays_visible(self):
        import wheel
        with tempfile.TemporaryDirectory() as root:
            mailbox = wheel.SkillMailbox(Path(root))
            for folder in ('requests', 'statuses', 'cancels'):
                (mailbox.root / folder).mkdir(parents=True)
            request = dict(name='eat', args={}, urgency=0.65)
            a = mailbox.call('start_skill', request, source='slow')
            # Older controllers consume all queued requests in turn.
            self.assertIn('error', mailbox.call('start_skill', request, source='fast'))
            (mailbox.root / 'gate-v1').touch()
            b = mailbox.call('start_skill', request, source='fast')
            self.assertNotEqual(a['handle'], b['handle'])
            self.assertIn('error', mailbox.call('start_skill', request, source='fast'))
            for event, state in ((a, 'running'), (b, 'cancelled')):
                (mailbox.root / 'statuses' / event['handle']).write_text(json.dumps(dict(event, state=state)))
            self.assertTrue(mailbox.active())
            self.assertEqual(mailbox.context()['current']['handle'], a['handle'])
            self.assertIn('error', mailbox.call('start_skill', request, source='fast'))
