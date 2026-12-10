import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import sleep


class RecallTest(unittest.TestCase):
    def test_one_pass_surfaces_failure_to_the_application(self):
        with (mock.patch('sys.argv', ['sleep.py']),
              mock.patch.object(sleep, 'api_key', return_value='test-key'),
              mock.patch.object(sleep, 'sleep_once', side_effect=RuntimeError('model unavailable')),
              mock.patch('builtins.print')):
            self.assertEqual(sleep.main(), 1)

    def test_recalls_general_and_matching_lessons_most_backed_first(self):
        lessons = [{'when': 'any', 'lesson': 'Take a concrete step when idle.', 'seen': 10},
                   {'when': 'underwater', 'lesson': 'Check for a ceiling before swimming up.', 'seen': 3},
                   {'when': 'end fight', 'lesson': 'Crystals before the dragon.', 'seen': 6}]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'lessons.json'
            path.write_text(json.dumps(lessons))
            peer = Path(folder) / 'peer-lessons.json'
            peer.write_text(json.dumps([dict(lessons[0], seen=4), {
                'when': 'underwater', 'lesson': 'Look for open water to the side.', 'seen': 5}]))
            with mock.patch.object(sleep, 'LESSONS', path), mock.patch.object(sleep, 'PEER_LESSONS', peer):
                recalled = sleep.recall('clear-caged-crystals', 'stuck underwater, air low').splitlines()
        self.assertEqual(recalled, ['- (any) Take a concrete step when idle.',
                                    '- (underwater) Look for open water to the side.',
                                    '- (underwater) Check for a ceiling before swimming up.'])

    def test_rung_from_report_path(self):
        report = Path('/runs/pin/clear-caged-crystals/seed-1/attempt/expedition-survival.abc')
        self.assertEqual(sleep.rung_of(report), 'clear-caged-crystals')

    def test_only_finished_watched_linux_reports_supply_lessons(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            reports = {}
            for job, state in (('practice', 'failed'), ('playing', 'ready'), ('gate', 'failed')):
                report = root / 'bench/jobs' / job / 'reports/expedition-survival.abc'
                report.mkdir(parents=True)
                (report.parents[1] / 'request.json').write_text('{"segment":"reach-portal-room"}')
                (report / 'status').write_text(state)
                (report / 'actions.jsonl').touch()
                (report / ('watcher-disabled' if job == 'gate' else 'watcher.jsonl')).touch()
                reports[job] = report
            with mock.patch.object(sleep, 'QA_HOME', root):
                self.assertEqual(list(sleep.finished_games(set())), [reports['practice']])
                self.assertEqual(list(sleep.finished_games({str(reports['practice'])})), [])
            self.assertEqual(sleep.rung_of(reports['practice']), 'reach-portal-room')

if __name__ == '__main__':
    unittest.main()
