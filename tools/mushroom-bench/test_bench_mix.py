from collections import Counter
from datetime import datetime, timedelta, timezone
import fcntl
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from bench_mix import TRAINING_FIRST, demand_path, mix, partition, request_work
from dojo_jobs import (DRILLS, SCHEDULES, active_practice, portfolio_profiles, practice_results, profiles_for,
                       queue_practice, store_portfolio)
from dojo_order import FIRST_DRILLS, FOUNDATIONS, wave
from fixtures import now, read_json, write_json
from worker import admit_workers


class WorkMixTest(unittest.TestCase):
    def test_pinned_preview_uses_training_seats_until_production_has_the_dojo(self):
        with TemporaryDirectory() as folder:
            qa = Path(folder)
            base, preview = 'a' * 40, 'b' * 40
            config = qa / 'dads-beast/pool-config.json'
            settings = {'bench_slots': {'linux': 11}, 'bench_work_mix': TRAINING_FIRST,
                        'bench_dojo_preview_revision': preview}
            write_json(config, settings)
            at = datetime(2026, 12, 5, tzinfo=timezone.utc)
            state = qa / 'dojo/.queue/linux'
            with (patch('dojo_jobs.installed', side_effect=lambda revision: revision == preview),
                  patch('dojo_jobs.recommend', return_value=[]), patch('dojo_jobs.subprocess.Popen') as launch,
                  patch('bench.production_pin', return_value=base)):
                queue_practice(qa, {'linux': base}, {'linux'}, None, at)
                queue_practice(qa, {'linux': base}, {'linux'}, None, at)
                self.assertEqual(launch.call_count, 1)
                plan, = (read_json(path) for path in state.glob('*/scheduled.json'))
                self.assertTrue(plan['preview'])
                self.assertEqual(plan['revision'], preview)
                self.assertEqual(plan['production_base'], base)
                self.assertEqual(plan['seats'], 6)
                self.assertTrue(active_practice(qa, plan))
                fallback = practice_results(qa, 'linux', preview, True)
                self.assertNotEqual(fallback, practice_results(qa, 'linux', base, False))
                write_json(config, {key: value for key, value in settings.items() if key != 'bench_dojo_preview_revision'})
                self.assertFalse(active_practice(qa, plan))
                queue_practice(qa, {'linux': preview}, {'linux'}, None, at + timedelta(hours=1))
                latest = read_json(sorted(state.glob('*/scheduled.json'))[-1])
                self.assertFalse(latest['preview'])
                self.assertEqual(latest['revision'], preview)

    def test_targets_and_movement_curriculum_order(self):
        self.assertEqual(Counter(partition(8, TRAINING_FIRST)), {'dojo': 5, 'exam': 2, 'exploration': 1})
        self.assertEqual(Counter(partition(11, TRAINING_FIRST)), {'dojo': 6, 'exam': 3, 'exploration': 2})
        self.assertIsNone(mix({'bench_work_mix': TRAINING_FIRST}, 'windows'))
        first = wave(DRILLS, {}, ['eat'], 5, 12, 4, 0)
        self.assertEqual(tuple(name for name, _ in first[:3]), FOUNDATIONS)
        self.assertEqual(len(first), 9)
        known = {name: {'baseline_count': 12} for name in FOUNDATIONS}
        next_phase = wave(DRILLS, known, ['zombie'], 5, 12, 4, 0)
        self.assertEqual(tuple(name for name, _ in next_phase[:len(FIRST_DRILLS)]), FIRST_DRILLS)

    def test_annealing_workers_have_independent_seeds_and_adaptive_budgets(self):
        with TemporaryDirectory() as folder:
            qa = Path(folder)
            plan = {'lane': 'linux', 'revision': 'a' * 40, 'preview': True}
            profiles = profiles_for([('walk', 1), ('log', 1)], 20)
            first = portfolio_profiles(qa, plan, profiles)
            self.assertEqual(len(first), 6)
            self.assertEqual([row['drill'] for row in list(first.values())[:2]], ['walk', 'log'])
            self.assertEqual(len({row['seeds'][0] for row in first.values()}), 6)
            self.assertEqual({row['tries'] for row in first.values()}, {16})
            for index, name in enumerate(SCHEDULES):
                chain = {'name': name, 'pairs': 6, 'reward': index / 2}
                state = {'chains': [chain], 'round': 1, 'level': 1, 'best': {'score': 72 + index}}
                store_portfolio(qa, plan, 'walk', {name: state})
            next_wave = portfolio_profiles(qa, plan, profiles)
            self.assertEqual(next_wave['dojo-walk-L1-high-reheat']['tries'], 22)
            self.assertEqual(next_wave['dojo-walk-L1-fast-cool']['tries'], 12)
            self.assertEqual(next_wave['dojo-log-L1-fast-cool']['tries'], 16)

    def test_training_admits_own_seats_while_an_exam_waits(self):
        with TemporaryDirectory() as folder:
            pool = Path(folder)
            write_json(pool / 'pool-config.json', {'bench_slots': {'mac': 8}, 'bench_work_mix': TRAINING_FIRST})
            write_json(pool / 'pool-state.json', {'at_utc': now(), 'bench_slots': {'mac': 8},
                                                 'mac': {'active_count': 0, 'bench_active_count': 0}})
            with demand_path(pool, 'mac', 'exam').open('a') as gate:
                fcntl.flock(gate, fcntl.LOCK_EX)
                with request_work(pool, 'mac', 'exploration'):
                    with patch('worker.make_room_for_mac_trial', return_value=True), \
                         patch('worker.mac_trial_disk_has_room', return_value=True), \
                         patch('worker.mac_available_memory_gib', return_value=(64, 0)):
                        claims = admit_workers(pool, 8, 0, 'mac', defer_to_gate=True, work_type='dojo')
                        self.assertEqual([slot for slot, _ in claims], [2, 3, 4, 5, 6])
                        for _, handle in claims:
                            handle.close()
                    with patch('worker.make_room_for_mac_trial', return_value=True), \
                         patch('worker.mac_trial_disk_has_room', return_value=True), \
                         patch('worker.mac_available_memory_gib', return_value=(8.1, 0)):
                        claims = admit_workers(pool, 8, 0, 'mac', defer_to_gate=True, work_type='dojo')
                        self.assertEqual(len(claims), 1)
                        claims[0][1].close()
            with request_work(pool, 'mac', 'dojo'):
                with patch('worker.make_room_for_mac_trial', return_value=True), \
                     patch('worker.mac_trial_disk_has_room', return_value=True), \
                     patch('worker.mac_available_memory_gib', return_value=(64, 0)):
                    claims = admit_workers(pool, 8, 0, 'mac', defer_to_gate=True, work_type='exploration')
                    self.assertEqual([slot for slot, _ in claims], [7, 0, 1])
                    for _, handle in claims:
                        handle.close()
