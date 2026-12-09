import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from calibrate_observer import metrics
from kb import KNOWLEDGE_DATABASE
from observer import instant, parse_verdict, queue_frame, record_frame, record_queued_frame, state_card


VERDICT = {'score': 2, 'what': 'Continuing outside with low hunger.', 'kind': 'starving', 'confidence': 0.8}


class ObserverTests(unittest.TestCase):
    def test_calibration_rejects_a_full_fifteen_percent_and_requires_all_cases(self):
        good = [{'label': 'good', 'score': 0} for _ in range(20)]
        bad = [{'label': 'bad', 'score': score} for score in [1] * 4 + [2] * 16]
        for good_case in good[:2]:
            good_case['score'] = 2
        self.assertTrue(metrics(good + bad)['passed'])
        self.assertEqual(metrics(good + bad)['miss_rate'], 0.20)
        good[2]['score'] = 3
        self.assertEqual(metrics(good + bad)['false_positive_rate'], 0.15)
        self.assertFalse(metrics(good + bad)['passed'])
        with self.assertRaisesRegex(ValueError, 'verdict for every case'):
            metrics(good[:-1] + bad)

    def test_accepts_known_or_named_kinds_and_rejects_ambiguous_verdicts(self):
        self.assertEqual(parse_verdict(json.dumps(VERDICT)), VERDICT)
        new_kind = VERDICT | {'kind': 'other:crab-walk'}
        self.assertEqual(parse_verdict(f'```json\n{json.dumps(new_kind)}\n```'), new_kind)
        for invalid in ({'score': True}, {'confidence': 2}, {'kind': 'setup'}, {'what': 'one\ntwo'}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                parse_verdict(json.dumps(VERDICT | invalid))

    def test_archived_card_keeps_observations_before_the_frame_without_coach_reasoning(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            first = '2026-12-04T02:39:22Z'
            later = '2026-12-04T02:41:55Z'
            player = {'inWorld': True, 'gameTime': 100, 'food': 6, 'health': 20, 'timeOfDay': 14_100,
                      'dimension': 'minecraft:overworld', 'selectedSlot': 6}
            events = [{'action': 'observe', 'ok': True, 'observation': player, 'at': first},
                      {'action': 'get_inventory', 'ok': True, 'observation': {'slots': [{'slot': 6, 'id': 'minecraft:iron_pickaxe'}]},
                       'at': first},
                      {'action': 'campaign_coach_selected', 'id': 'one', 'goal': 'gather-food',
                       'reason': 'FORBIDDEN COACH REASON', 'at': first},
                      {'action': 'campaign_coach_outcome', 'id': 'one', 'result': 'no-safe-task-boundary', 'at': first},
                      {'action': 'observe', 'ok': True, 'observation': player | {'food': 0, 'gameTime': 900}, 'at': later}]
            (root / 'actions.jsonl').write_text('\n'.join(map(json.dumps, events)))
            (root / 'playtest.log').write_text(f'[{first}] Objective | Scout the ruined portal with Mushroom.\n')
            tick, card = state_card(root, instant(first))
            self.assertEqual(tick, 100)
            self.assertIn('Hunger 6', card)
            self.assertIn('gather-food (dropped)', card)
            self.assertIn('iron pickaxe', card)
            self.assertNotIn('FORBIDDEN COACH', card)
            self.assertLessEqual(len(card.splitlines()), 15)

    def test_calibration_verdict_is_recorded_once_with_frame_and_model_provenance(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            frame = root / 'frame.png'
            frame.write_bytes(b'fixture')
            arguments = root, root, frame, 'a' * 40, 741, 'Hunger 6', 'model', VERDICT, 'calibration', 'b' * 64
            identity = record_frame(*arguments)
            self.assertEqual(record_frame(*arguments), identity)
            with sqlite3.connect(root / KNOWLEDGE_DATABASE) as db:
                self.assertEqual(db.execute('SELECT id,kind,tick,purpose FROM wtf').fetchall(),
                                 [(identity, 'starving', 741, 'calibration')])

    def test_card_shows_repeated_inputs_and_stationary_footing_before_the_frame(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            def sample(at, tick):
                return {'action': 'observe', 'at': at, 'ok': True,
                        'observation': {'inWorld': True, 'gameTime': tick, 'dimension': 'minecraft:overworld',
                                        'position': {'x': 8, 'y': 65, 'z': 3}}}

            def walk(at, reason):
                return {'action': 'go_to', 'at': at, 'ok': True,
                        'observation': {'arrived': False, 'reason': reason}}

            end = '2026-12-05T19:15:10Z'
            events = [walk('2026-12-05T19:14:30Z', 'old target'),
                      sample('2026-12-05T19:15:00Z', 100),
                      walk('2026-12-05T19:15:01Z', 'blocked by stone'),
                      walk('2026-12-05T19:15:06Z', 'blocked by stone'),
                      sample(end, 300), walk('2026-12-05T19:15:11Z', 'future target')]
            (root / 'actions.jsonl').write_text('\n'.join(map(json.dumps, events)))
            tick, card = state_card(root, instant(end))
            self.assertEqual(tick, 300)
            self.assertIn('200 ticks: 0.0 blocks travelled, 0.0 blocks net', card)
            self.assertIn('go to (blocked by stone) → go to (blocked by stone)', card)
            self.assertNotIn('old target', card)
            self.assertNotIn('future target', card)
            self.assertLessEqual(len(card.splitlines()), 15)

    def test_a_queued_live_verdict_survives_a_store_failure_and_replays_at_capture_time(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            report = root / 'report'
            report.mkdir()
            status = report / 'status'
            status.write_text('ready')
            frame = root / 'frame.png'
            frame.write_bytes(b'fixture')
            observed_at = '2026-12-04T22:00:00+00:00'
            pending = queue_frame(report, frame, 'a' * 40, 300, 'Hunger 6', 'model',
                                  VERDICT, 'live', 'b' * 64, observed_at)
            self.assertIsNone(record_queued_frame(root, pending, finished_only=True))
            with patch('observer.record_frame', side_effect=sqlite3.OperationalError('database is locked')):
                with self.assertRaises(sqlite3.OperationalError):
                    record_queued_frame(root, pending)
            self.assertTrue(pending.is_file())
            first = record_queued_frame(root, pending, retain=True)
            self.assertTrue(pending.is_file())
            status.write_text('finished')
            result = record_queued_frame(root, pending, finished_only=True)
            self.assertEqual(result['id'], first['id'])
            self.assertFalse(pending.exists())
            self.assertIsNone(record_queued_frame(root, pending, finished_only=True))
            with sqlite3.connect(root / KNOWLEDGE_DATABASE) as db:
                self.assertEqual(db.execute('SELECT id, observed_at FROM wtf').fetchall(),
                                 [(result['id'], observed_at)])
