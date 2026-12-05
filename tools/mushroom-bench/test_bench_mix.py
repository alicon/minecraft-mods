from collections import Counter
import fcntl
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from bench_mix import TRAINING_FIRST, demand_path, mix, partition, request_work
from dojo_jobs import DRILLS
from dojo_order import PRIMARY_MOVEMENT, wave
from fixtures import now, write_json
from worker import admit_workers


class WorkMixTest(unittest.TestCase):
    def test_targets_and_movement_curriculum_order(self):
        self.assertEqual(Counter(partition(8, TRAINING_FIRST)), {'dojo': 5, 'exam': 2, 'exploration': 1})
        self.assertEqual(Counter(partition(11, TRAINING_FIRST)), {'dojo': 6, 'exam': 3, 'exploration': 2})
        self.assertIsNone(mix({'bench_work_mix': TRAINING_FIRST}, 'windows'))
        first = wave(DRILLS, {}, ['eat'], 5, 12, 4, 0)
        self.assertEqual(tuple(name for name, _ in first[:5]), PRIMARY_MOVEMENT)
        self.assertEqual(len(first), 15)
        known = {name: {'baseline_count': 12} for name in PRIMARY_MOVEMENT}
        next_phase = wave(DRILLS, known, ['zombie'], 5, 12, 4, 0)
        self.assertEqual({DRILLS[name]['group'] for name, _ in next_phase}, {'gathering', 'crafting'})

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
