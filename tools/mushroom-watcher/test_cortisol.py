import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import cortisol
import wheel

START = datetime(2026, 12, 5, 22, 0, tzinfo=timezone.utc)


def at(seconds):
    return (START + timedelta(seconds=seconds)).isoformat()


def observe(seconds, x=0.0, health=20, food=20, threats=None, yaw=0):
    return {'at': at(seconds), 'action': 'observe', 'observation': {
        'position': {'x': x, 'y': 64, 'z': 0}, 'yaw': yaw, 'health': health, 'food': food, 'threats': threats}}


class CortisolTest(unittest.TestCase):
    def now(self, seconds):
        return (START + timedelta(seconds=seconds)).timestamp()

    def test_in_the_zone_is_calm(self):
        rows = []
        for second in range(0, 120, 3):  # walking back and forth while placing blocks: working, not pacing
            rows.append(observe(second, x=(second % 12)))
            rows.append({'at': at(second), 'action': 'place_block', 'args': {'pos': [second, 64, 0]},
                         'observation': {'placed': True}, 'ok': True})
        level, why, mode = cortisol.level(rows, self.now(120))
        self.assertLess(level, 0.3, why)
        self.assertEqual(mode, 'settled')

    def test_only_failed_player_inputs_raise_failure_stress(self):
        for action in ['observe', 'get_inventory', 'go_to']:
            with self.subTest(action=action):
                rows = [{'at': at(second), 'action': action, 'ok': False,
                         'observation': {'error': 'game-thread call failed'}} for second in range(5)]
                _, reasons, _ = cortisol.level(rows, self.now(5))
                self.assertEqual('5 failed actions' in reasons, action == 'go_to')

    def test_repetition_requires_player_inputs(self):
        notices = [{'at': at(second), 'action': 'following_scent'} for second in range(6)]
        commands = [{'at': at(second), 'action': 'go_to', 'args': {'pos': [4, 64, 0]}} for second in range(6)]
        _, notice_reasons, _ = cortisol.level(notices, self.now(6))
        _, command_reasons, _ = cortisol.level(commands, self.now(6))
        self.assertNotIn('repeating the same move', notice_reasons)
        self.assertIn('repeating the same move', command_reasons)

    def test_getting_nowhere_calls_the_slow_brain_when_safe(self):
        rows = [observe(second) for second in range(0, 180, 3)]  # three minutes standing around
        level, why, mode = cortisol.level(rows, self.now(180))
        self.assertGreaterEqual(level, cortisol.DEEP_AT, why)
        self.assertEqual(mode, 'settled')
        self.assertTrue(any('no progress' in reason for reason in why))

    def test_pacing_without_progress_is_stressful(self):
        rows = [observe(second, x=(10 if (second // 10) % 2 else 0)) for second in range(0, 180, 2)]
        level, why, _ = cortisol.level(rows, self.now(180))
        self.assertIn('pacing without getting anywhere', why)

    def test_health_falling_fast_is_danger_not_thinking_time(self):
        zombie = [{'id': 7, 'type': 'minecraft:zombie', 'distance': 2}]
        rows = [observe(second) for second in range(0, 170, 3)]
        rows += [observe(171, health=16, threats=zombie), observe(173, health=11, threats=zombie)]
        _, _, mode = cortisol.level(rows, self.now(174))
        self.assertEqual(mode, 'danger')

    def test_settles_again_after_escaping(self):
        rows = [observe(171, health=16), observe(173, health=11)]
        rows += [observe(second, health=11) for second in range(176, 200, 3)]
        _, _, mode = cortisol.level(rows, self.now(200))
        self.assertEqual(mode, 'settled')


class WaitingTest(unittest.TestCase):
    def now(self, seconds):
        return (START + timedelta(seconds=seconds)).timestamp()

    def test_qesi2x_keeps_the_roof_closed_while_waiting_safely(self):
        rows = []
        for second in range(0, 103, 3):
            player = observe(second, health=19, food=9)
            player['observation']['position'] = {'x': 110.47, 'y': 61, 'z': 272.52}
            rows.extend([player, {'at': at(second), 'action': 'stationary_activity', 'activity': 'shelter'}])
        with tempfile.TemporaryDirectory() as directory:
            trace = Path(directory) / 'actions.jsonl'
            trace.write_text(''.join(json.dumps(row) + '\n' for row in rows))
            self.assertTrue(cortisol.calm_wait_in_trace(trace, self.now(103)))
            with trace.open('a') as events:
                injured = {**player['observation'], 'health': 17}
                events.write(json.dumps({'at': at(104), 'action': 'observe', 'observation': injured}) + '\n')
            self.assertFalse(cortisol.calm_wait_in_trace(trace, self.now(104)))

    def test_a_declared_wait_is_patience_not_stuck(self):
        rows = [observe(second) for second in range(0, 120, 3)]
        idle = cortisol.level(rows, self.now(120))[0]
        rows.append({'at': at(115), 'action': 'stationary_activity', 'activity': 'smelting', 'ok': True})
        self.assertEqual(cortisol.waiting(rows, self.now(120)), 'smelting')
        self.assertLess(cortisol.level(rows, self.now(120))[0], idle)

    def test_hdiutw_counts_only_play_after_the_long_wait_for_bedtime(self):
        rows = [observe(0), *[observe(second) for second in range(570, 626, 3)]]
        rows.append({'at': at(626), 'action': 'stationary_activity', 'activity': 'before-bed'})
        rows.extend(observe(second) for second in range(627, 650, 3))
        self.assertFalse(cortisol.waiting(rows, self.now(649)))
        self.assertEqual(cortisol.level(rows, self.now(649)), (0.0, [], 'settled'))
        rows.append(observe(650, health=16))
        self.assertEqual(cortisol.level(rows, self.now(650))[2], 'danger')
        rows.extend(observe(second) for second in range(655, 750, 3))
        stress, why, _ = cortisol.level(rows, self.now(750))
        self.assertGreaterEqual(stress, cortisol.DEEP_AT)
        self.assertIn('no progress for 124s', why)
        self.assertIn('standing still', why)

    def test_a_cooking_furnace_counts_as_waiting(self):
        furnace = {'at': at(110), 'action': 'get_container', 'observation': {
            'type': 'minecraft:furnace', 'slots': [{'slot': 0, 'section': 'input', 'id': 'minecraft:raw_iron', 'count': 3}]}}
        self.assertEqual(cortisol.waiting([furnace], self.now(120)), 'smelting')

    def test_an_old_wait_has_expired(self):
        old = {'at': at(10), 'action': 'idle_work', 'activity': 'smelting'}
        self.assertEqual(cortisol.waiting([old], self.now(120)), '')

    def test_a_wait_started_while_the_watcher_thinks_is_visible_before_it_drives(self):
        with tempfile.TemporaryDirectory() as directory:
            trace = Path(directory) / 'actions.jsonl'
            trace.write_text(json.dumps(observe(10)) + '\n')
            self.assertFalse(cortisol.calm_wait_in_trace(trace, self.now(10)))
            with trace.open('a') as events:
                events.write(json.dumps({'at': at(13), 'action': 'stationary_activity',
                                         'activity': 'companion', 'ok': True}) + '\n')
            self.assertTrue(cortisol.calm_wait_in_trace(trace, self.now(15)))
            self.assertFalse(cortisol.calm_wait_in_trace(trace, self.now(35)))


class AmygdalaTest(unittest.TestCase):
    def test_fights_back_when_healthy_and_in_reach(self):
        history = []
        threat = [{'id': 7, 'type': 'minecraft:zombie', 'distance': 2}]
        self.assertIsNone(wheel.amygdala({'health': 20, 'threats': threat}, history, 0.0))
        kind, call = wheel.amygdala({'health': 16, 'threats': threat}, history, 1.0)
        self.assertEqual((kind, call['name'], call['arguments']['entityId']), ('fight', 'attack_entity', 7))

    def test_runs_when_weak(self):
        history = []
        threat = [{'id': 7, 'type': 'minecraft:skeleton', 'distance': 2}]
        wheel.amygdala({'health': 9, 'threats': threat}, history, 0.0)
        kind, call = wheel.amygdala({'health': 5, 'threats': threat}, history, 1.0)
        self.assertEqual((kind, call['name']), ('flight', 'move'))

    def test_slow_damage_without_a_threat_is_not_a_reflex(self):
        history = []
        wheel.amygdala({'health': 20, 'threats': []}, history, 0.0)
        self.assertIsNone(wheel.amygdala({'health': 14, 'threats': []}, history, 1.0))


if __name__ == '__main__':
    unittest.main()
