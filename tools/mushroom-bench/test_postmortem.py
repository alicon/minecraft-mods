import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from kb import KNOWLEDGE_DATABASE, writer
from postmortem import review
from postmortem_metrics import collect_recent, record_trial
from thermostat import cycle

START = datetime(2026, 12, 5, 11, 0, tzinfo=timezone.utc)


def at(seconds):
    return (START + timedelta(seconds=seconds)).isoformat().replace('+00:00', 'Z')


def observe(t, x, z=0.0, health=20):
    return {'at': at(t), 'action': 'observe',
            'observation': {'position': {'x': x, 'y': 64, 'z': z}, 'health': health, 'yaw': 0, 'pitch': 0}}


def inventory(t, count):
    return {'at': at(t), 'action': 'get_inventory', 'observation': {'slots': [{'id': 'minecraft:mutton', 'count': count}]}}


def go_to(t, target, x):
    args = {'entityId': target} if isinstance(target, int) else {'pos': list(target)}
    return {'at': at(t), 'action': 'go_to', 'args': args,
            'observation': {'arrived': True, 'position': [x, 64, 0]}}


def run(rows):
    with TemporaryDirectory() as directory:
        path = Path(directory) / 'actions.jsonl'
        path.write_text(''.join(json.dumps(row) + '\n' for row in rows))
        return review(path)


def kinds(report):
    return [finding['kind'] for finding in report['findings']]


class PostmortemTests(unittest.TestCase):
    def test_uninstrumented_walk_has_no_goal_trap_ratio(self):
        rows = [{**go_to(t, (0, 64, 0), 0), 'elapsedMs': 1000} for t in (1, 5, 40, 41)]
        self.assertIsNone(run(rows)['trapped_share'])

    def test_goal_stall_covers_corridor_walks_without_charging_the_advances(self):
        samples = [(1, 1, 0, True), (6, 1, 5000, False), (11, 1, 10000, False),
                   (16, 1, 15000, False), (21, 1, 20000, False), (25, 2, 0, True)]
        rows = [{'at': at(t), 'action': 'walk_goal_sample', 'route': 1, 'revision': revision,
                 'elapsedMs': 1000, 'withoutProgressMs': age, 'gained': gained}
                for t, revision, age, gained in samples]
        result = run(rows)
        self.assertEqual(result['movement_seconds'], 6)
        self.assertEqual(result['trapped_seconds'], 4)
        self.assertAlmostEqual(result['trapped_share'], 4 / 6, places=5)
        self.assertEqual(len(result['trapped_episodes']), 1)

    def test_gaining_distance_restarts_the_stall_clock(self):
        samples = [(1, 1, 0, True), (18, 1, 17000, False), (19, 2, 0, True), (36, 2, 17000, False)]
        rows = [{'at': at(t), 'action': 'walk_goal_sample', 'route': 1, 'revision': revision,
                 'elapsedMs': 1000, 'withoutProgressMs': age, 'gained': gained}
                for t, revision, age, gained in samples]
        self.assertEqual(run(rows)['trapped_share'], 0)

    def test_receipt_keeps_duration_and_best_distance_per_watcher_takeover(self):
        result = {'id': 'drive-1', 'reason': 'no_progress', 'watcher_drive_seconds': 20,
                  'watcher_progress': 0, 'goal_best_before': 14, 'goal_best_after': 14}
        rows = [observe(0, 0),
                {'at': at(20), 'action': 'watcher_wheel', 'state': 'resumed', **result},
                {'at': at(25), 'action': 'watcher_wheel', 'state': 'resumed', 'seconds': 4}]
        self.assertEqual(run(rows)['watcher_takeovers'], [result])

    def test_only_verified_passage_torch_actions_count_in_the_receipt(self):
        rows = [observe(0, 0), {'at': at(1), 'action': 'place_block', 'ok': False},
                {'at': at(2), 'action': 'passage_torch', 'trigger': 'mine', 'position': [1, 64, 0]}]
        self.assertEqual(run(rows)['passage_torches'], 1)

    def test_finished_public_report_is_deduped_and_can_choose_the_dojo_focus(self):
        with TemporaryDirectory() as directory:
            qa = Path(directory)
            report = qa / 'mac-java-reports' / 'expedition-survival.public'
            report.mkdir(parents=True)
            (report / 'source-build.txt').write_text('Revision ' + 'a' * 40 + '\n')
            (report / 'status').write_text('finished')
            (report / 'actions.jsonl').write_text(''.join(json.dumps(observe(t, 0)) + '\n' for t in (0, 30)))
            now = datetime.now(timezone.utc)
            private = qa / 'private'
            private.mkdir()
            (private / 'actions.jsonl').write_bytes((report / 'actions.jsonl').read_bytes())
            sample = {'host': 'mac', 'outcome': 'pass', 'report': str(private)}
            record_trial(qa, 'a' * 40, 'S0-adopt', sample, now.isoformat(), private=True)
            self.assertTrue((private / 'postmortem.json').is_file())
            for count in (1, 0):
                self.assertEqual(collect_recent(qa, now.timestamp() - 60), count)
            with writer(qa / KNOWLEDGE_DATABASE) as db:
                self.assertEqual(db.execute('SELECT report FROM run_postmortem').fetchall(), [(str(report.resolve()),)])
                snapshot = cycle(db, now)
                self.assertEqual(snapshot['postmortem_kinds'], {'idle': 1})
                self.assertEqual(snapshot['dojo_focus'], 'survive')

    def test_sleep_is_exempt_without_hiding_the_wait_before_bed(self):
        rows = [observe(t, 5.0) for t in (0, 15, 25, 30, 60, 90, 101)]
        for row in rows[3:6]:
            row['observation']['screen'] = 'InBedChatScreen'
        report = run(rows)
        self.assertEqual(kinds(report), ['idle'])
        self.assertEqual(report['dumb_seconds'], 25)

    def test_standing_still_while_only_watching_is_idle(self):
        rows = [observe(t, 5.0) for t in range(0, 40, 2)] + [go_to(41, (9, 64, 0), 9.0)]
        report = run(rows)
        self.assertEqual(kinds(report), ['idle'])
        self.assertEqual(report['findings'][0]['seconds'], 38.0)

    def test_sleeping_is_exempt_and_only_confirmed_idle_work_items_count(self):
        rows = [observe(t, 5) for t in range(0, 30, 2)]
        for row in rows:
            row['observation']['screen'] = 'InBedChatScreen'
        rows.extend([
            {'at': at(31), 'action': 'idle_work', 'job': 'gather', 'gathered': 2},
            {'at': at(32), 'action': 'idle_work', 'job': 'gather-wood', 'broken': True},
            {'at': at(33), 'action': 'noticed', 'kind': 'idle', 'source': 'vision'},
        ])
        report = run(rows)
        self.assertEqual(report['idle_seconds'], 0)
        self.assertEqual(report['idle_work_jobs'], 2)
        self.assertEqual(report['idle_work_items'], 2)
        self.assertEqual(report['idle_notices'], 1)

    def test_a_short_pause_and_steady_walking_are_not_findings(self):
        pause = [observe(t, 5.0) for t in range(0, 12, 2)]
        walk = [row for t in range(12, 60, 2) for row in (go_to(t, (t, 64, 0), float(t)), observe(t + 1, float(t)))]
        self.assertEqual(kinds(run(pause + walk)), [])

    def test_a_repeating_route_with_no_change_is_one_stuck_episode(self):
        rows = [inventory(0, 5)]
        loop = [(2947, -97.8), ((-98, 64, 58), -97.6), ((-98, 63, 57), -97.5)]
        t = 1
        for _ in range(8):
            for target, x in loop:
                rows += [go_to(t, target, x), observe(t + 0.5, x)]
                t += 1
        report = run(rows)
        self.assertEqual(len(report['findings']), 1)
        self.assertIn(report['findings'][0]['kind'], {'cycle', 'hollow-arrival'})
        self.assertGreaterEqual(report['findings'][0]['seconds'], 15)

    def test_repeating_with_progress_is_not_a_cycle(self):
        rows = []
        for i in range(10):
            rows += [{'at': at(i * 3), 'action': 'use_item', 'args': {}}, inventory(i * 3 + 1, 10 - i)]
        self.assertEqual(kinds(run(rows)), [])

    def test_repeating_with_no_progress_is_a_cycle(self):
        rows = []
        for i in range(10):
            rows += [{'at': at(i * 3), 'action': 'use_item', 'args': {}}, inventory(i * 3 + 1, 2)]
        self.assertEqual(kinds(run(rows)), ['cycle'])

    def test_quick_swings_at_a_mob_are_not_a_finding(self):
        rows = [inventory(0, 1)]
        for i in range(4):
            rows += [go_to(i, 18, 1.0), {'at': at(i + 0.5), 'action': 'attack_entity', 'args': {'entityId': 18}}]
        self.assertEqual(kinds(run(rows)), [])

    def test_bulky_world_dumps_are_skimmed_not_parsed(self):
        rows = [observe(0, 5.0), {'at': at(30), 'action': 'get_blocks', 'observation': {'blocks': ['x'] * 1000}},
                observe(31, 5.0), go_to(32, (9, 64, 0), 9.0)]
        self.assertEqual(kinds(run(rows)), ['idle'])

    def test_dumb_seconds_never_double_count_overlapping_findings(self):
        rows = [observe(t, 5.0) for t in range(0, 40, 2)] + [go_to(41, (9, 64, 0), 9.0)]
        report = run(rows)
        self.assertLessEqual(report['dumb_seconds'], report['span_seconds'])

    def test_partial_or_non_object_observations_do_not_abort_the_report(self):
        rows = [{'at': 'truncated', 'action': 'observe'},
                {'at': at(0), 'action': 'get_inventory', 'observation': []},
                {'at': at(2), 'action': 'go_to', 'observation': {'arrived': True}, 'args': {'pos': [0, None, 0]}},
                observe(4, 0), observe(27, 0)]
        self.assertEqual(kinds(run(rows)), ['idle'])

    def test_arrival_groups_on_one_target_do_not_claim_the_gap_between_them(self):
        target = (1, 64, 0)
        rows = [go_to(t, target, 1) for t in (0, 9, 18, 120, 129, 138)]
        report = run(rows)
        self.assertEqual(kinds(report), ['hollow-arrival', 'hollow-arrival'])
        self.assertEqual(report['dumb_seconds'], 36)


if __name__ == '__main__':
    unittest.main()
