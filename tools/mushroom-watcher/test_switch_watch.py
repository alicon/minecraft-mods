from __future__ import annotations

import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest import mock

import switch_skills
import switch_watch
import watch_all


class FakeController:
    def __init__(self):
        self.calls = []

    def press(self, *actions, duration=None):
        self.calls.append((actions, duration))


def _fake_jpeg(seed_byte: int = 0x42, size: int = 2048) -> bytes:
    return b'\xff\xd8\xff\xe0' + bytes([seed_byte]) * (size - 6) + b'\xff\xd9'


class SwitchSkillsTests(unittest.TestCase):
    def test_plan_pulses_clamps_durations_and_steps(self):
        self.assertEqual(switch_skills.plan_pulses('walk', {'direction': 'forward', 'seconds': 9.0}), [(('forward',), 1.5)])
        self.assertEqual(switch_skills.plan_pulses('jump_forward', {'seconds': 0.01}), [(('forward', 'b'), 0.2)])
        self.assertEqual(switch_skills.plan_pulses('use_item', {'hold_seconds': 2.1}), [(('use',), 2.1)])
        hotbar = switch_skills.plan_pulses('select_hotbar', {'steps': -9})
        self.assertEqual(len(hotbar), switch_skills.MAX_STEPS_PER_CALL)
        self.assertTrue(all(actions == ('l',) for actions, _ in hotbar))

        with self.assertRaises(ValueError):
            switch_skills.plan_pulses('walk', {'direction': 'home', 'seconds': 0.5})

    def test_executor_refuses_when_not_in_gameplay_and_logs_efference(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp)
            ctrl = FakeController()
            spoken = []

            unsafe = switch_skills.SwitchSkillExecutor(
                ctrl, report, is_gameplay_safe=lambda: False, speak=spoken.append,
            )
            blocked = unsafe.execute('walk', {'direction': 'forward', 'seconds': 0.4})
            self.assertFalse(blocked['ok'])
            self.assertEqual(blocked['error'], 'not_in_gameplay')
            self.assertEqual(ctrl.calls, [])

            # Same frame before and after movement -> felt_bump=True via HDMI efference copy
            same_frame = _fake_jpeg(0x55)
            safe = switch_skills.SwitchSkillExecutor(
                ctrl, report, is_gameplay_safe=lambda: True,
                capture_frame=lambda: same_frame, speak=spoken.append,
            )
            res = safe.execute('walk', {'direction': 'forward', 'seconds': 0.5})
            self.assertTrue(res['ok'])
            self.assertTrue(res['felt_bump'])
            self.assertEqual(ctrl.calls, [(('forward',), 0.5)])

            say_res = safe.execute('say', {'line': 'Come on Mushroom, follow me!'})
            self.assertTrue(say_res['ok'])
            self.assertEqual(spoken, ['Come on Mushroom, follow me!'])

            actions = [json.loads(line) for line in (report / 'actions.jsonl').read_text().splitlines()]
            self.assertEqual(actions[0]['platform'], 'switch')
            self.assertEqual(actions[0]['lane'], 'Switch · Bedrock')
            self.assertIn('felt:', actions[0]['observation']['reason'])


class SwitchWatchTests(unittest.TestCase):
    def test_switch_watch_once_writes_commentary_and_cortisol_from_hdmi(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / 'supervised-companion-feed-20261212T051446Z'
            report.mkdir(parents=True)
            (report / 'latest.jpg').write_bytes(_fake_jpeg(0x31))
            (report / 'report.json').write_text(json.dumps({
                'run': report.name,
                'status': 'running',
                'scenario': 'Feed Mushroom on the Switch LAN world',
                'scenario_id': 'companion-feed',
                'observed_client_version': '26.70',
                'world': 'Mushroom Switch Expedition QA (companion)',
                'steps': [{'state': 'in_game', 'screen': 'Position: 10, 64, 12'}],
            }), encoding='utf-8')

            fake_reply = {
                'choices': [{
                    'message': {
                        'content': json.dumps({
                            'noticed': [{'kind': 'feeding_mushroom', 'evidence': 'beef in hand', 'stuck': False}],
                            'line': 'Giving Mushroom some beef on the Switch!',
                            'suggestion': '',
                            'take_wheel': False,
                            'intent': '',
                        }),
                    },
                }],
            }

            with mock.patch.object(switch_watch.budget, 'call', return_value=fake_reply), \
                    mock.patch.object(switch_watch.sleep, 'recall', return_value=''):
                rc = switch_watch.run_switch_watcher(report, once=True, key='test-key')

            self.assertEqual(rc, 0)
            watcher_rows = [json.loads(line) for line in (report / 'watcher.jsonl').read_text().splitlines()]
            self.assertEqual(len(watcher_rows), 1)
            self.assertEqual(watcher_rows[0]['platform'], 'switch')
            self.assertEqual(watcher_rows[0]['lane'], 'Switch · Bedrock')
            self.assertEqual(watcher_rows[0]['brain'], 'fast')
            self.assertFalse(watcher_rows[0]['control_enabled'])

            narrations = [json.loads(line) for line in (report / 'watcher-narration.jsonl').read_text().splitlines()]
            self.assertEqual(len(narrations), 1)
            self.assertEqual(narrations[0]['platform'], 'switch')
            self.assertIn('Mushroom', narrations[0]['line'])

            cortisol_data = json.loads((report / 'cortisol.json').read_text())
            self.assertEqual(cortisol_data['platform'], 'switch')
            self.assertEqual(cortisol_data['mode'], 'settled')

    def test_switch_watch_executes_skill_calls_when_allow_control_enabled(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / 'supervised-causeway-20261212T060000Z'
            report.mkdir(parents=True)
            (report / 'latest.jpg').write_bytes(_fake_jpeg(0x41))
            (report / 'report.json').write_text(json.dumps({
                'run': report.name,
                'status': 'running',
                'scenario': 'Cross the causeway with Mushroom',
                'scenario_id': 'causeway',
                'steps': [{'state': 'causeway-start', 'screen': 'Position: 100, 64, 268'}],
            }), encoding='utf-8')

            ctrl = FakeController()
            fake_reply = {
                'choices': [{
                    'message': {
                        'content': json.dumps({
                            'noticed': [{'kind': 'obstacle', 'evidence': 'edge ahead', 'stuck': True}],
                            'line': 'Hopping forward over the ledge.',
                            'suggestion': 'jump forward',
                            'take_wheel': True,
                            'intent': 'hop forward',
                        }),
                        'tool_calls': [{
                            'function': {
                                'name': 'jump_forward',
                                'arguments': json.dumps({'seconds': 0.5}),
                            },
                        }],
                    },
                }],
            }

            with mock.patch.object(switch_watch.budget, 'call', return_value=fake_reply), \
                    mock.patch.object(switch_watch.sleep, 'recall', return_value=''), \
                    mock.patch.object(switch_watch.watch, 'avatar_may_drive', return_value=True):
                rc = switch_watch.run_switch_watcher(
                    report, once=True, allow_control=True, controller=ctrl, key='test-key',
                )

            self.assertEqual(rc, 0)
            self.assertEqual(ctrl.calls, [(('forward', 'b'), 0.5)])
            watcher_row = json.loads((report / 'watcher.jsonl').read_text().splitlines()[-1])
            self.assertTrue(watcher_row['control_enabled'])
            self.assertTrue(watcher_row['skill_outcomes'][0]['ok'])

    def test_switch_stress_rises_on_frozen_hdmi_and_step_stall(self):
        now = time.time()
        stress, why, mode = switch_watch.switch_stress(
            [], {'steps': [{'state': 'in_game', 'screen': 'Position: 1, 64, 1'}]},
            now=now, last_step_at=now - 60, frozen_frames=6,
        )
        self.assertGreaterEqual(stress, 0.5)
        self.assertIn('no_step_progress', why)
        self.assertIn('hdmi_frozen', why)
        self.assertEqual(mode, 'settled')

    def test_watch_all_discovers_only_running_switch_runs(self):
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            active = qa / 'switch-evidence' / 'supervised-causeway-20261212T060000Z'
            finished = qa / 'switch-evidence' / 'supervised-causeway-20261212T050000Z'
            disabled = qa / 'switch-evidence' / 'supervised-causeway-20261212T060100Z'
            for folder in (active, finished, disabled):
                folder.mkdir(parents=True)
                (folder / 'latest.jpg').write_bytes(_fake_jpeg(0x11))
                (folder / 'report.json').write_text(json.dumps({'status': 'running'}), encoding='utf-8')
            (finished / 'lane-result.json').write_text(json.dumps({'status': 'passed'}), encoding='utf-8')
            (disabled / 'watcher-disabled').write_text('1', encoding='utf-8')

            with mock.patch.object(watch_all, 'LINUX', False):
                found = list(watch_all.running_switch_reports(qa))
            self.assertEqual(found, [active])


if __name__ == '__main__':
    unittest.main()
