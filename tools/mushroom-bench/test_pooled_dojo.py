from argparse import Namespace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from bench_mix import TRAINING_FIRST, partition, request_work, seat_order
from dojo_job_state import STATE_FILE, stage_dojo_state
from fixtures import read_json, write_json
from pooled_dojo import run_dojo


class PooledDojoTests(TestCase):
    def test_dojo_gets_most_seats_and_idle_seats_remain_available(self):
        with TemporaryDirectory() as directory:
            pool = Path(directory)
            for host, slots, dojo in (('mac', 8, 5), ('linux', 11, 6)):
                owners = partition(slots, TRAINING_FIRST)
                self.assertEqual(owners.count('dojo'), dojo)
                self.assertEqual(len(seat_order(pool, host, owners, 'exploration')), slots)
                with request_work(pool, host, 'dojo'):
                    seats = seat_order(pool, host, owners, 'exploration')
                    self.assertEqual(len(seats), slots - dojo)
                    self.assertTrue(all(owners[slot] != 'dojo' for slot in seats))

    def test_native_job_receives_and_returns_tuning_state_on_both_hosts(self):
        revision = 'c' * 40
        for host in ('mac', 'linux'):
            with self.subTest(host=host), TemporaryDirectory() as directory:
                qa = Path(directory)
                state = qa / 'saved.json'
                write_json(state, {'drill': 'walk', 'round': 4})
                reports = qa / 'native' / 'reports'
                (reports / 'expedition-survival.fake').mkdir(parents=True)
                args = Namespace(revision=revision, host=host, drill='walk', mode='anneal',
                                 tries=24, batch=4, seed=77, state=state, slot_wait=2, watch=False)

                def native(options, qa_home, definitions):
                    segment = definitions['dojo-walk']
                    self.assertTrue(options.gate_preview)
                    self.assertTrue(options.chat_debug and options.hud_debug)
                    self.assertEqual(segment['stage'], 'dojo')
                    self.assertEqual(segment['start']['origin'], 'assisted')
                    env = dict(segment['environment'])
                    self.assertEqual(env['MUSHROOM_DOJO_SEED'], '77')
                    self.assertNotIn('MUSHROOM_DOJO_STATE', env)
                    stage_dojo_state(env, reports)
                    self.assertEqual(env['MUSHROOM_DOJO_STATE'], str(reports / STATE_FILE))
                    self.assertNotIn('MUSHROOM_DOJO_SAVED_STATE', env)
                    self.assertEqual(read_json(reports / STATE_FILE)['round'], 4)
                    write_json(reports / STATE_FILE, {'drill': 'walk', 'round': 5})
                    return {'segments': {'dojo-walk': {'runs': [
                        {'outcome': 'pass', 'report': str(reports / 'expedition-survival.fake')}]}}}

                with patch('pooled_dojo.subprocess.check_output', return_value=revision), \
                     patch('pooled_dojo.subprocess.run'), patch('pooled_dojo.prepare_linux_revisions') as prepare:
                    run_dojo(args, qa, native, Mock(return_value='a' * 40), qa)
                self.assertEqual(read_json(state)['round'], 5)
                self.assertEqual(prepare.call_count, int(host == 'linux'))
