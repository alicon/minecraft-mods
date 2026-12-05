from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from watch import Boredom, caption_due, noticed_actions, publish_caption, recent_actions, speech_kinds


class WatcherTests(unittest.TestCase):
    def test_caption_writes_only_the_hud_and_respects_trouble_gaps(self):
        idle, blocked = {'idle'}, {'blocked'}
        self.assertFalse(caption_due(blocked, idle, 29))
        self.assertTrue(caption_due(blocked, idle, 30))
        self.assertFalse(caption_due(idle | blocked, idle, 89))
        self.assertTrue(caption_due(idle, idle, 90))
        self.assertFalse(caption_due(set(), idle, 900))
        with TemporaryDirectory() as directory:
            report = Path(directory)
            publish_caption(report, 'First line')
            publish_caption(report, 'Latest line')
            self.assertEqual((report / 'watcher-hud.txt').read_text(), 'Latest line')
            self.assertFalse((report / 'playtest.log').exists())

    def test_a_reworded_obstruction_secures_the_same_reminder_gap(self):
        first = speech_kinds([{'kind': 'birch_headbutt', 'stuck': True}])
        later = speech_kinds([{'kind': 'blocked_by_log', 'stuck': True}])
        self.assertEqual(first, later)
        self.assertFalse(caption_due(later, first, 45))
        self.assertTrue(caption_due(later, first, 90))
        self.assertEqual(speech_kinds([{'kind': 'long-idle', 'stuck': False}]), {'idle'})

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

    def test_three_distinct_looks_are_needed_and_a_clear_look_resets_the_streak(self):
        boredom = Boredom()
        idle = {'kind': 'idle', 'stuck': False}
        stuck = {'kind': 'bumping', 'stuck': True}
        self.assertIsNone(boredom.observe([idle, stuck], '2026-12-05T12:00:00+00:00'))
        self.assertIsNone(boredom.observe([idle], '2026-12-05T12:00:08+00:00'))
        signal = boredom.observe([stuck], '2026-12-05T12:00:16+00:00')
        self.assertEqual(signal['count'], 3)
        self.assertEqual(signal['episode'], '2026-12-05T12:00:00+00:00')
        self.assertIsNone(boredom.observe([], '2026-12-05T12:00:24+00:00'))
        self.assertIsNone(boredom.observe([idle], '2026-12-05T12:00:32+00:00'))
        self.assertIsNone(boredom.observe([idle], '2026-12-05T12:00:40+00:00'))
        self.assertIsNone(boredom.observe([idle], '2026-12-05T12:01:40+00:00'))
