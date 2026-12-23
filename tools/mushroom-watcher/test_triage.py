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

    def test_changing_symptoms_share_one_open_coverage_issue_per_lane(self):
        github = Mock()
        github.open_issues.return_value = []
        github.call.return_value = {'number': 54}
        state = {}
        stall = {'coverage': True, 'host': 'Mac · Bedrock', 'reason': 'Waiting for a fresh observation',
                 'state': 'stale', 'report': 'meta-supervisor/status.json', 'since': NOW - 7200, 'at': NOW}
        blocked = dict(stall, reason='Enable recording', state='blocked')
        for row in (stall, blocked, stall, blocked):
            triage.triage_once(github, state, NOW, [], stalls=[row])
        self.assertEqual(github.call.call_count, 2)
        self.assertTrue(github.call.call_args.args[0].endswith('/54/comments'))
        self.assertIn('Enable recording', github.call.call_args.args[1]['body'])
        self.assertEqual(len(state['filed']), 1)
        actions = triage.triage_once(github, state, NOW, [], stalls=[dict(blocked, host='Switch · Bedrock')])
        self.assertTrue(actions[0].startswith('file: Switch'))

    def test_existing_owned_coverage_issue_survives_key_upgrade_and_state_loss(self):
        lane = 'Mac · Bedrock'
        reason = 'Needs recording permission'
        old = triage.key_of(f'{lane} coverage {reason}')
        stall = {'coverage': True, 'host': lane, 'reason': 'Screen locked', 'state': 'blocked',
                 'report': 'meta-supervisor/status.json', 'at': NOW, 'since': NOW - 4000}
        ticket = {'number': 54, 'title': f'{lane} coverage stalled: {reason}',
                  'state': 'open', 'body': f'Triage key: `{old}`'}
        unrelated = dict(ticket, number=57, body='User report')
        other = dict(ticket, number=56, title='Switch · Bedrock coverage stalled: Screen locked')
        for state in ({}, {'filed': {old: {'issue': 54, 'mine': True, 'state': 'open'}}}):
            github = Mock()
            github.open_issues.return_value = [unrelated, other, ticket]
            github.call.return_value = ticket
            triage.refresh(github, state)
            github.call.reset_mock()
            triage.triage_once(github, state, NOW, [], stalls=[stall])
            github.call.assert_called_once()
            self.assertTrue(github.call.call_args.args[0].endswith('/54/comments'))
            self.assertEqual(len(state['filed']), 1)
            self.assertTrue(next(iter(state['filed'].values()))['mine'])

    def test_migration_does_not_repeat_the_current_observation(self):
        lane = 'Mac · Bedrock'
        reason = 'Permission is missing'
        stall = {'coverage': True, 'host': lane, 'reason': reason, 'state': 'blocked',
                 'report': 'meta-supervisor/status.json', 'at': NOW, 'since': NOW - 4200}
        old = triage.key_of(f'{lane} coverage {reason}')
        github = Mock()
        github.open_issues.return_value = [{'number': 54, 'title': triage.title_for(reason, [stall]),
                                           'body': triage.evidence([stall]) + f'\nTriage key: `{old}`'}]
        state = {}
        triage.triage_once(github, state, NOW, [], stalls=[stall])
        github.call.assert_not_called()
        triage.triage_once(github, state, NOW + 100, [], stalls=[dict(stall, since=NOW - 3900)])
        github.call.assert_called_once()

    def test_upgrade_prefers_open_issue_then_latest_closure_and_respects_current_gap(self):
        lane = 'Mac · Bedrock'
        github = Mock()
        old = triage.key_of(f'{lane} coverage Waiting')
        newer = triage.key_of(f'{lane} coverage Locked')
        state = {'filed': {old: {'issue': 53, 'state': 'open', 'mine': True},
                           newer: {'issue': 54, 'state': 'open', 'mine': True}}}
        def issue(path):
            n = int(path.split('/')[-1])
            return {'number': n, 'title': f'{lane} coverage stalled: Waiting',
                    'body': 'Triage key: `' + (old if n == 53 else newer) + '`',
                    'state': 'closed' if n == 54 else 'open', 'closed_at': '2026-12-11T08:11:54Z' if n == 54 else None}
        github.call.side_effect = issue
        triage.refresh(github, state)
        canonical = triage.key_of(f'{lane} coverage')
        self.assertEqual(state['filed'][canonical]['issue'], 53)
        self.assertEqual(len(state['filed']), 1)
        state['filed'][canonical].update(state='closed', closed_at=NOW - 100)
        stall = {'coverage': True, 'host': lane, 'reason': 'New error', 'state': 'blocked',
                 'report': 'meta-supervisor/status.json', 'at': NOW, 'since': NOW - 101}
        self.assertEqual(triage.triage_once(None, state, NOW, [], True, stalls=[stall]), [])
        stall['since'] = NOW - 99
        self.assertEqual(triage.triage_once(None, state, NOW, [], True, stalls=[stall]),
                         ['reopen #53: a new coverage gap'])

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
