from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from watch import caption_due, noticed_actions, recent_actions, write_hud_caption


class WatcherTests(unittest.TestCase):
    def test_captions_are_hud_only_and_respect_new_and_repeated_trouble_gaps(self):
        idle, blocked = {'idle'}, {'blocked'}
        self.assertFalse(caption_due(blocked, idle, 29))
        self.assertTrue(caption_due(blocked, idle, 30))
        self.assertFalse(caption_due(idle | blocked, idle, 89))
        self.assertTrue(caption_due(idle, idle, 90))
        self.assertFalse(caption_due(set(), idle, 900))
        with TemporaryDirectory() as directory:
            report = Path(directory)
            write_hud_caption(report, 'First line')
            write_hud_caption(report, 'Latest line')
            self.assertEqual((report / 'watcher-hud.txt').read_text(), 'Latest line')
            self.assertFalse((report / 'playtest.log').exists())

    def test_notice_records_include_observed_position_and_ignore_bad_kinds(self):
        verdict = {'noticed': [{'kind': 'idle', 'stuck': True, 'evidence': 'Standing near table'},
                              {'kind': 'idle'}, {'kind': 'bad | label'}, 'malformed']}
        actions = [{'action': 'observe', 'pos': [3, 64, -7]}]
        self.assertEqual(noticed_actions(verdict, actions, 'now'), [
            {'at': 'now', 'action': 'noticed', 'kind': 'idle', 'count': 1, 'source': 'vision',
             'stuck': True, 'position': {'x': 3, 'y': 64, 'z': -7}},
        ])

    def test_watcher_does_not_feed_its_previous_notices_back_to_the_model(self):
        with TemporaryDirectory() as directory:
            report = Path(directory)
            (report / 'actions.jsonl').write_text(
                '{"action":"observe"}\n{"action":"noticed","kind":"idle"}\n{"action":"unfinished"',
                encoding='utf-8')
            self.assertEqual(recent_actions(report), [{'action': 'observe'}])
