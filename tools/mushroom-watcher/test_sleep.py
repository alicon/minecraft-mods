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

    def test_finished_watched_switch_bedrock_reports_supply_lessons(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            done = root / 'switch-evidence/supervised-companion-feed-20261212T040000Z'
            done.mkdir(parents=True)
            (done / 'report.json').write_text(json.dumps({
                'status': 'passed', 'platform': 'Nintendo Switch',
                'rung_id': 'switch-feed', 'scenario_id': 'companion-feed',
                'reason': 'Original dog healed cleanly.',
            }))
            (done / 'watcher.jsonl').write_text(json.dumps({
                'noticed': [{'kind': 'dog_hungry', 'stuck': False}],
                'line': 'Feeding Mushroom now.',
            }) + '\n')
            unwatched = root / 'switch-evidence/supervised-causeway-unwatched'
            unwatched.mkdir(parents=True)
            (unwatched / 'report.json').write_text(json.dumps({'status': 'passed', 'scenario_id': 'causeway'}))
            running = root / 'switch-evidence/supervised-causeway-running'
            running.mkdir(parents=True)
            (running / 'report.json').write_text(json.dumps({'status': 'running', 'scenario_id': 'causeway'}))
            (running / 'watcher.jsonl').touch()
            with mock.patch.object(sleep, 'QA_HOME', root):
                self.assertEqual(list(sleep.finished_games(set())), [done])
                self.assertEqual(list(sleep.finished_games({str(done)})), [])
            summary = sleep.digest(done)
            self.assertEqual(summary['rung'], 'switch-feed')
            self.assertEqual(summary['outcome'], 'passed')
            self.assertEqual(summary['platform'], 'Nintendo Switch')

if __name__ == '__main__':
    unittest.main()
