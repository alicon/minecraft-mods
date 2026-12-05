from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from watch import noticed_actions, recent_actions


class WatcherTests(unittest.TestCase):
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
