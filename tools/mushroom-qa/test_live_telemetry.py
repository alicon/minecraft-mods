import fcntl
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest import mock

import live_telemetry


class LiveTelemetryTests(unittest.TestCase):
    def test_active_call_lifecycle_and_stage_update(self):
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            with live_telemetry.active_call(
                qa,
                subsystem='tight-loop',
                role='worker',
                harness='codex',
                model='gpt-6.2-sol',
                effort='high',
                target_id='expedition-survival.1234',
                lane='Mac · Java',
                rung='S1-stone',
                stage='starting',
                timeout_s=300,
            ) as call:
                live = live_telemetry.read_active_calls(qa)
                self.assertEqual(len(live), 1)
                self.assertEqual(live[0]['subsystem'], 'tight-loop')
                self.assertEqual(live[0]['model'], 'gpt-6.2-sol')
                self.assertEqual(live[0]['stage'], 'starting')
                self.assertTrue(live[0]['started_at'].endswith('Z'))

                call.update(stage='analyzing', child_pid=os.getpid())
                live = live_telemetry.read_active_calls(qa)
                self.assertEqual(live[0]['stage'], 'analyzing')
                self.assertEqual(live[0]['child_pid'], os.getpid())

            self.assertEqual(live_telemetry.read_active_calls(qa), [])

    def test_active_call_prunes_dead_pid_and_expired_calls(self):
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            directory = live_telemetry.active_calls_dir(qa)
            directory.mkdir(parents=True)
            dead = directory / '99999999-dead.json'
            dead.write_text(json.dumps({
                'id': '99999999-dead',
                'subsystem': 'converge',
                'role': 'dreamer',
                'pid': 99999999,
                'started_epoch': time.time() - 5,
                'timeout_s': 60,
            }))
            expired = directory / 'expired.json'
            expired.write_text(json.dumps({
                'id': 'expired',
                'subsystem': 'watcher',
                'role': 'look',
                'pid': os.getpid(),
                'started_epoch': time.time() - 500,
                'timeout_s': 60,
            }))
            with mock.patch.object(live_telemetry, 'pid_alive', side_effect=lambda p: p == os.getpid()):
                live = live_telemetry.read_active_calls(qa, prune=True)
            self.assertEqual(live, [])
            self.assertFalse(dead.exists())
            self.assertFalse(expired.exists())

    def test_active_call_is_fail_open_on_unwritable_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            blocker = Path(tmp) / 'not-a-dir'
            blocker.write_text('file')
            ran = False
            with live_telemetry.active_call(blocker, subsystem='qa', role='review', model='gpt-6.2-astra') as call:
                self.assertFalse(call.update(stage='mid'))
                ran = True
            self.assertTrue(ran)

    def test_handoff_append_and_bounded_rotation(self):
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            for idx in range(12):
                ok = live_telemetry.record_handoff(
                    qa,
                    entity_type='trial',
                    entity_id=f'trial-{idx}',
                    from_node='execution-fleet',
                    to_node='tight-loop',
                    lane='Mac · Java',
                    rung='S1-stone',
                    summary=f'event {idx}',
                    max_bytes=450,
                )
                self.assertTrue(ok)
            rotated = live_telemetry.handoffs_path(qa).with_name('handoffs.jsonl.1')
            self.assertTrue(rotated.is_file())
            events = live_telemetry.read_handoffs(qa, limit=20)
            self.assertGreaterEqual(len(events), 3)
            self.assertEqual(events[-1]['entity_id'], 'trial-11')
            self.assertTrue(events[-1]['at'].endswith('Z'))

    def test_handoff_is_fail_open_on_unwritable_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            blocker = Path(tmp) / 'file-not-dir'
            blocker.write_text('x')
            self.assertFalse(live_telemetry.record_handoff(
                blocker, entity_type='pr', entity_id='#1', from_node='a', to_node='b',
            ))

    def test_slot_owner_write_read_and_pid_guarded_clear(self):
        with tempfile.TemporaryDirectory() as tmp:
            pool = Path(tmp)
            lock_path = pool / 'bench-mac-0.lock'
            with lock_path.open('a') as handle:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                self.assertTrue(live_telemetry.write_slot_owner(
                    lock_path,
                    owner_script='standing.py',
                    role='exploration',
                    target='noelle-zigzag-run',
                    revision='abcdef123456',
                    host='mac',
                    slot=0,
                ))
                owners = live_telemetry.read_slot_owners(pool)
                self.assertIn('bench-mac-0.lock', owners)
                self.assertEqual(owners['bench-mac-0.lock']['owner_script'], 'standing.py')
                self.assertTrue(owners['bench-mac-0.lock']['lock_held'])
                # Wrong PID must not clear another owner's metadata.
                self.assertFalse(live_telemetry.clear_slot_owner(lock_path, pid=os.getpid() + 9999))
                self.assertTrue(live_telemetry.slot_owner_path(lock_path).is_file())
                # Matching PID clears cleanly.
                self.assertTrue(live_telemetry.clear_slot_owner(lock_path, pid=os.getpid()))
                self.assertFalse(live_telemetry.slot_owner_path(lock_path).is_file())

    def test_write_json_atomic_is_fail_open(self):
        with tempfile.TemporaryDirectory() as tmp:
            blocker = Path(tmp) / 'blocker'
            blocker.write_text('x')
            self.assertFalse(live_telemetry.write_json_atomic(blocker / 'child.json', {'a': 1}))

    def test_providers_advise_tracks_active_call_and_cleans_up(self):
        import providers
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            meta = qa / 'meta-supervisor'
            meta.mkdir()
            (meta / 'config.json').write_text(json.dumps({
                'profiles': {'research': ['example']},
                'providers': {'example': {'argv': ['/bin/echo', 'ok']}},
            }))
            seen = []

            def fake_run(argv, output, takes_argument, prompt, workdir, timeout, **kwargs):
                live_telemetry.note_child_pid(os.getpid())
                seen.extend(live_telemetry.read_active_calls(qa))
                return 'ok', None

            with mock.patch.object(providers, 'run_provider', side_effect=fake_run):
                name, answer = providers.advise(meta, 'research', 'hello')
            self.assertEqual((name, answer), ('example', 'ok'))
            self.assertEqual(len(seen), 1)
            self.assertEqual(seen[0]['subsystem'], 'providers')
            self.assertEqual(seen[0]['role'], 'research')
            self.assertEqual(seen[0]['child_pid'], os.getpid())
            self.assertEqual(live_telemetry.read_active_calls(qa), [])

    def test_trial_wake_updates_queue_telemetry_fields(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            'trial_wake_mod',
            Path(__file__).resolve().parent / 'chief-of-staff/trial_wake.py',
        )
        trial_wake = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(trial_wake)
        with tempfile.TemporaryDirectory() as tmp:
            state_file = Path(tmp) / 'trial-wake.json'
            state = {'seen': [], 'last_wake': 1700000000.0}
            with mock.patch.object(trial_wake, 'STATE', state_file):
                trial_wake._update_queue_telemetry(
                    state,
                    pending_public=3,
                    pending_standing=5,
                    queue_depth=42,
                    queue_blocked=True,
                    now=1700000100.0,
                )
            saved = json.loads(state_file.read_text())
            self.assertEqual(saved['pending_public'], 3)
            self.assertEqual(saved['pending_standing'], 5)
            self.assertEqual(saved['queue_depth'], 42)
            self.assertTrue(saved['queue_blocked'])
            self.assertEqual(saved['observed_at'], '2023-11-14T22:15:00Z')


if __name__ == '__main__':
    unittest.main()
