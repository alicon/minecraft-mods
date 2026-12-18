import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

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
    def test_status_only_stall_files_one_finding_without_fake_trials(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            meta = home / 'meta-supervisor'
            meta.mkdir()
            blocked = {'state': 'blocked', 'reason': 'The pinned Blockintosh client is closed'}
            lanes = {triage.BEDROCK_LANES[0]: {'state': 'paused', 'reason': 'Operator hold'},
                     triage.BEDROCK_LANES[1]: blocked, triage.BEDROCK_LANES[2]: blocked}
            status_path = meta / 'status.json'
            packet = {'observed_at': '2027-01-15T08:00:00+00:00', 'lanes': lanes}
            status_path.write_text(json.dumps(packet))
            now = triage.finished(packet['observed_at'])
            (meta / 'incidents.json').write_text(json.dumps({'progress': {
                f'{lane}|no-native-play': now - (4000 if index < 2 else 3500)
                for index, lane in enumerate(lanes)}}))
            stalls = list(triage.coverage_stalls(home, now))
            self.assertEqual([stall['host'] for stall in stalls], ['Mac · Bedrock'])
            self.assertEqual(list(triage.coverage_stalls(home, now + 121)), [])
            status_path.write_text(json.dumps(dict(packet, paused=True)))
            self.assertEqual(list(triage.coverage_stalls(home, now)), [])

            github = Mock()
            github.open_issues.return_value = []
            github.call.return_value = {'number': 54}
            state = {}
            triage.triage_once(github, state, now, [], stalls=stalls)
            triage.triage_once(github, state, now, [], stalls=stalls)
            github.call.assert_called_once()
            body = github.call.call_args.args[1]['body']
            self.assertIn('66 minutes without verified native play', body)
            self.assertIn('meta-supervisor/status.json', body)
            self.assertNotIn('failed runs', body)

    def test_coverage_recurs_only_after_a_new_gap(self):
        reason = 'The pinned Blockintosh client is closed'
        lane = 'Mac · Bedrock'
        key = triage.key_of(f'{lane} coverage {reason}')
        closed_at = NOW - 5000
        state = {'filed': {key: {'issue': 54, 'state': 'closed', 'closed_at': closed_at}}}
        stall = {'coverage': True, 'host': lane, 'reason': reason, 'state': 'blocked',
                 'report': 'meta-supervisor/status.json', 'at': NOW, 'since': closed_at - 1}
        self.assertEqual(triage.triage_once(None, state, NOW, [], True, stalls=[stall]), [])
        stall['since'] = closed_at + 1
        self.assertEqual(triage.triage_once(None, state, NOW, [], True, stalls=[stall]),
                         ['reopen #54: a new coverage gap'])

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


class NativeCauses(unittest.TestCase):
    def test_437_keeps_distinct_deaths_out_of_one_failure_bucket(self):
        generic = 'ExpeditionOwnerDeath [Error]: The Survival player died and needs to recover before continuing'
        with tempfile.TemporaryDirectory() as folder:
            reports = []
            for case, message in [('uLeboE', 'fell from a high place'), ('ahncgQ', 'was blown up by Creeper'),
                                  ('nh6HbW', 'was slain by Enderman'), ('unknown', 'left the game')]:
                p = Path(folder) / case
                p.mkdir()
                (p / 'game.log').write_text(f'[11:47:21] [Server thread/INFO] (Minecraft) Player0 {message}\n'
                                            '[Server thread/INFO] (Minecraft) <Alex> Player0 drowned\n'
                                            '[Render thread/INFO] (Minecraft) [System] [CHAT] Player0 drowned\n')
                reports.append(run(str(p), generic))
            runs = triage.failed_runs([result(folder, 'outcomes', reports)], NOW)
            self.assertEqual(len(runs), 4)
            self.assertFalse(triage.patterns(runs, repeats=2))
            self.assertIn('fall', runs[0]['reason'])
            self.assertIn('Creeper', runs[1]['reason'])
            self.assertIn('Enderman', runs[2]['reason'])
            self.assertEqual(runs[3]['reason'], generic)
