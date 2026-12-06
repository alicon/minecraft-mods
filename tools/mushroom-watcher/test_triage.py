import json
import os
import tempfile
import unittest
from pathlib import Path

import triage

NOW = 1_800_000_000.0


def result(folder, name, runs, finished_at='2027-01-15T08:00:00+00:00'):
    path = Path(folder) / f'{name}.json'
    path.write_text(json.dumps({'revision': 'abcdef12', 'platform': 'mac', 'finished_at': finished_at,
                                'segments': {'S2-iron': {'runs': runs}}}))
    stamp = triage.finished(finished_at)
    os.utime(path, (stamp, stamp))
    return path


def run(report, reason, outcome='fail-bot'):
    return {'report': report, 'category': reason, 'outcome': outcome, 'host': 'mac'}


class TriageTest(unittest.TestCase):
    def test_numbers_and_paths_do_not_split_a_failure(self):
        self.assertEqual(triage.key_of('Stuck at 12, 64, -3 in /a/b/c'), triage.key_of('Stuck at 80, 70, 9 in /x/y'))

    def test_three_runs_make_a_pattern_and_code_errors_come_first(self):
        with tempfile.TemporaryDirectory() as folder:
            now = triage.finished('2027-01-15T08:00:00+00:00') + 60
            paths = [result(folder, 'a', [run(f'/r/{n}', 'Could not reach the tree at 4, 5') for n in range(5)]
                            + [run(f'/q/{n}', 'Run stopped. harvestLog is not defined') for n in range(3)]
                            + [run('/z/1', 'Something rare')])]
            found = triage.patterns(triage.failed_runs(paths, now))
            self.assertEqual(len(found), 2)
            self.assertIn('is not defined', found[0][1][0]['reason'])

    def test_passes_held_out_and_old_runs_are_ignored(self):
        with tempfile.TemporaryDirectory() as folder:
            now = triage.finished('2027-01-15T08:00:00+00:00') + 60
            fresh = result(folder, 'a', [run('/r/1', 'x', 'pass'), run('/held-out/r/2', 'boom'),
                                         run('/r/3', 'boom', 'fail-bot')])
            old = result(folder, 'b', [run('/r/4', 'boom')], finished_at='2027-01-14T08:00:00+00:00')
            self.assertEqual([r['report'] for r in triage.failed_runs([fresh, old], now)], ['/r/3'])

    def test_dry_run_files_at_most_max_new(self):
        with tempfile.TemporaryDirectory() as folder:
            now = triage.finished('2027-01-15T08:00:00+00:00') + 60
            runs = [run(f'/r/{kind}/{n}', f'Failure kind {chr(65 + kind)}') for kind in range(4) for n in range(3)]
            actions = triage.triage_once(None, {}, now, [result(folder, 'a', runs)], dry_run=True)
            self.assertEqual(sum(a.startswith('file:') for a in actions), triage.MAX_NEW)

    def test_an_open_issue_that_names_the_failure_tracks_it(self):
        reason = 'AssertionError [ERR_ASSERTION]: The player became unsafe while clearing the End crystals'
        issues = [{'number': 5, 'title': 'Crystal safety', 'body': 'He keeps failing: the player became unsafe while '
                   'clearing the End crystals, on both hosts.'}, {'number': 6, 'title': 'x', 'body': 'unrelated'}]
        self.assertEqual(triage.tracking(issues, triage.key_of(reason), reason)['number'], 5)
        self.assertIsNone(triage.tracking(issues[1:], triage.key_of(reason), reason))


if __name__ == '__main__':
    unittest.main()
