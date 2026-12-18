import json
import threading
import time
import unittest
from unittest.mock import patch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory

import wheel
from walk_handoff import WalkHandoff


class FakeBridge(BaseHTTPRequestHandler):
    calls = []

    def do_POST(self):
        assert self.headers['Authorization'] == 'Bearer secret'
        message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if message['method'] == 'tools/list':
            result = {'tools': [{'name': 'break_block', 'description': 'Break a block',
                                 'inputSchema': {'type': 'object', 'properties': {'pos': {'type': 'array'}}}}]}
        elif message['method'] == 'tools/call':
            FakeBridge.calls.append(message['params'])
            if message['params']['name'] == 'observe':
                result = {'structuredContent': {'inWorld': True, 'onFire': False, 'inLava': False, 'health': 20,
                                                'position': {'x': 1.5, 'y': 64, 'z': 3.5}}}
            else:
                result = {'structuredContent': {'broken': True}}
        else:
            result = {}
        body = json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': result}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Mcp-Session-Id', 'watcher-session')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def controller(report, stop):
    """Stand-in for expedition-wheel.mjs: grant the wheel, wait for it to be handed back."""
    while not stop.is_set():
        request = report / wheel.REQUEST
        if request.exists():
            asked = json.loads(request.read_text())
            (report / wheel.GRANT).write_text(json.dumps({'id': asked['id']}))
            while request.exists() and not stop.is_set():
                time.sleep(0.05)
            (report / wheel.GRANT).unlink(missing_ok=True)
        time.sleep(0.05)


class SkillTimingTests(unittest.TestCase):
    def test_walk_keeps_frame_time_separate_from_submission(self):
        with TemporaryDirectory() as directory:
            mailbox = wheel.SkillMailbox(Path(directory))
            requests = mailbox.root / 'requests'
            requests.mkdir(parents=True)
            args = {'name': 'go_to', 'args': {'x': -15, 'y': 135, 'z': -4}}
            tool = {'function': {'name': 'start_skill', 'arguments': json.dumps(args)}}
            with patch('wheel.time.time', return_value=1797074453.013):
                mailbox.apply({'_skill_calls': [tool]}, 1797074452313)
            request = json.loads((requests / mailbox.handle).read_text())
            self.assertEqual(request['observedAt'], 1797074452313)
            self.assertEqual(request['at'], 1797074453013)


class WheelTests(unittest.TestCase):
    def test_refused_batches_release_the_wheel_despite_intervening_observations(self):
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as bridge, patch('wheel.ask_for_wheel'), \
                patch('wheel.brainstem'), patch('wheel.chat') as chat:
            report = Path(folder)
            (report / wheel.BRIDGE).touch()
            (report / wheel.GRANT).touch()
            bridge.return_value.call.return_value = {'structuredContent': {'inWorld': True, 'health': 20}}

            def reply(name, **args):
                return {'tool_calls': [{'id': name, 'function': {'name': name, 'arguments': json.dumps(args)}}]}

            chat.side_effect = [
                reply('batch', steps=[{'tool': 'break_block', 'args': {'pos': [-572, 70, 300]}}]),
                reply('observe'),
                reply('batch', steps=[{'tool': 'move', 'args': {'back': True, 'ticks': 6}}]),
                reply('observe'),
                reply('batch', steps=[{'tool': 'move', 'args': {'back': True, 'ticks': 4}}]),
                {},
            ]
            reason = wheel.drive(report, 'key', 'm', 'find open ground', lambda: None, print)
            self.assertEqual(reason, 'repeated batches refused')
            self.assertEqual(chat.call_count, 5)


    def test_the_watcher_drives_with_bridge_tools_until_it_hands_back(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), FakeBridge)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        stop = threading.Event()
        replies = iter([
            {'role': 'assistant', 'tool_calls': [
                {'id': '1', 'function': {'name': 'say', 'arguments': '{"line": "time for a nap hole"}'}},
                {'id': 'move-long', 'function': {'name': 'move', 'arguments': '{"back": true, "ticks": 40}'}},
                {'id': 'move-batch', 'function': {
                    'name': 'batch',
                    'arguments': '{"steps": [{"tool": "move", "args": {"back": true, "ticks": 4}}]}',
                }},
                {'id': '2', 'function': {'name': 'break_block', 'arguments': '{"pos": [1, 63, 2]}'}}]},
            {'role': 'assistant', 'tool_calls': [
                {'id': '3', 'function': {'name': 'hand_back', 'arguments': '{"reason": "cozy now"}'}},
                {'id': '4', 'function': {'name': 'break_block', 'arguments': '{"pos": [9, 63, 9]}'}}]},
        ])
        seen_tools = []
        original = wheel.chat
        wheel.chat = lambda model, key, messages, tools, effort='minimal': seen_tools.append([t['function']['name'] for t in tools]) or next(replies)
        said = []
        try:
            with TemporaryDirectory() as folder:
                report = Path(folder)
                (report / wheel.BRIDGE).write_text(json.dumps({'port': server.server_address[1], 'token': 'secret'}))
                threading.Thread(target=controller, args=(report, stop), daemon=True).start()
                outcome = wheel.drive(report, 'key', 'gpt-5-mini', 'dig a hole and sleep', lambda: None, said.append)
                rows = [json.loads(line) for line in (report / 'actions.jsonl').read_text().splitlines()]
                self.assertFalse((report / wheel.REQUEST).exists())
        finally:
            wheel.chat = original
            stop.set()
            server.shutdown()
        self.assertEqual(outcome, 'cozy now')
        self.assertEqual(said, ['time for a nap hole'])
        self.assertEqual(seen_tools[0], ['break_block', 'hand_back', 'say'])
        actions = [call for call in FakeBridge.calls if call['name'] not in ('observe', 'get_blocks', 'set_reflexes')]
        self.assertEqual(actions, [{'name': 'break_block', 'arguments': {'pos': [1, 63, 2]}}])
        self.assertEqual([row['action'] for row in rows], ['watcher_drive', 'move', 'batch', 'break_block', 'watcher_hand_back'])
        self.assertFalse(rows[1]['ok'])
        self.assertFalse(rows[2]['ok'])
        self.assertTrue(all(row['by'] == 'watcher' for row in rows))

    def test_old_runs_without_a_shared_bridge_are_left_alone(self):
        with TemporaryDirectory() as folder:
            self.assertEqual(wheel.drive(Path(folder), 'key', 'm', 'nap', lambda: None, print),
                             'this run predates the wheel')

    def test_a_takeover_leaves_rules_in_control_when_the_player_is_burning(self):
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as bridge, patch('wheel.ask_for_wheel') as ask:
            report = Path(folder)
            (report / wheel.BRIDGE).touch()
            bridge.return_value.call.return_value = {'structuredContent': {
                'inWorld': True, 'onFire': True, 'health': 10.3,
            }}
            reason = wheel.drive(report, 'key', 'm', 'retreat from the blaze', lambda: None, print)
            self.assertIn('burning', reason)
            ask.assert_not_called()
            self.assertFalse((report / wheel.REQUEST).exists())

    def test_a_takeover_leaves_end_water_to_rules_even_after_endermen_move_back(self):
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as bridge, patch('wheel.ask_for_wheel') as ask:
            report = Path(folder)
            (report / wheel.BRIDGE).touch()
            bridge.return_value.call.return_value = {'structuredContent': {
                'inWorld': True, 'dimension': 'minecraft:the_end', 'health': 19.28, 'inWater': True, 'air': 300,
                'threats': [{'type': 'minecraft:enderman', 'distance': 8.5}],
            }}
            reason = wheel.drive(report, 'key', 'm', 'leave the water to shoot a crystal', lambda: None, print)
            self.assertEqual('Rules kept control: player in End water', reason)
            ask.assert_not_called()

    def test_a_takeover_leaves_portal_transit_with_rules(self):
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as bridge, patch('wheel.ask_for_wheel') as ask:
            report = Path(folder)
            (report / wheel.BRIDGE).touch()
            bridge.return_value.call.side_effect = [
                {'structuredContent': {
                    'inWorld': True, 'health': 20,
                    'position': {'x': -24.5, 'y': 80, 'z': -27.5},
                }},
                {'structuredContent': {'cells': [{'x': -25, 'y': 80, 'z': -28, 'b': 'minecraft:nether_portal'}]}},
            ]
            ask.return_value = None
            reason = wheel.drive(report, 'key', 'm', 'walk over to Mushroom', lambda: None, print)
            self.assertIn('portal', reason)
            ask.assert_not_called()
            self.assertEqual(bridge.return_value.call.call_args.args[1]['arguments']['center'], [-25, 80, -28])

    def test_a_granted_takeover_hands_back_if_the_player_caught_fire_while_waiting(self):
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as bridge, patch('wheel.ask_for_wheel') as ask, \
                patch('wheel.chat') as chat:
            report = Path(folder)
            (report / wheel.BRIDGE).touch()
            bridge.return_value.call.side_effect = [
                {'structuredContent': {'inWorld': True, 'onFire': False, 'health': 20}},
                {'structuredContent': {'inWorld': True, 'onFire': True, 'health': 10.3}},
            ]

            def grant(*_):
                (report / wheel.REQUEST).touch()
                return lambda: None

            ask.side_effect = grant
            reason = wheel.drive(report, 'key', 'm', 'retreat from the blaze', lambda: None, print)
            self.assertIn('burning', reason)
            ask.assert_called_once()
            chat.assert_not_called()
            self.assertFalse((report / wheel.REQUEST).exists())

    def test_linux_frames_keep_their_native_mime_type(self):
        self.assertEqual(wheel.image_part(('image/png', b'abc'))['image_url']['url'], 'data:image/png;base64,YWJj')

    def test_avatar_preserves_an_existing_mushroom_stay(self):
        interaction = {'tool': 'interact_entity', 'args': {'entityId': 21}}
        cases = (
            ('interact_entity', interaction['args'], True, False),
            ('batch', {'steps': [interaction]}, True, False),
            ('interact_entity', interaction['args'], False, True),
            ('interact_entity', interaction['args'], None, False),
            ('interact_entity', {'entityId': 30}, True, True),
        )
        for name, args, sitting, allowed in cases:
            with self.subTest(name=name, args=args, sitting=sitting), TemporaryDirectory() as folder, \
                    patch('wheel.Bridge') as connection, patch('wheel.ask_for_wheel') as ask, \
                    patch('wheel.brainstem'), patch('wheel.chat') as chat:
                report = Path(folder)
                (report / wheel.BRIDGE).touch()
                healthy = {'structuredContent': {'inWorld': True, 'dimension': 'minecraft:the_end'}}

                def call(method, params, **kwargs):
                    if method == 'tools/list':
                        return {'tools': []}
                    if params['name'] == 'observe':
                        return healthy
                    if params['name'] == 'get_entities':
                        self.assertEqual('mushroom_yorkie:mushroom_yorkie', params['arguments']['type'])
                        return {'structuredContent': {'entities': [{'id': 21, 'sitting': sitting}]}}
                    return {'structuredContent': {'success': True}}

                def grant(*_):
                    (report / wheel.REQUEST).touch()
                    (report / wheel.GRANT).touch()
                    return lambda: None

                connection.return_value.call.side_effect = call
                ask.side_effect = grant
                chat.side_effect = [
                    {'role': 'assistant', 'tool_calls': [
                        {'id': 'pet', 'function': {'name': name, 'arguments': json.dumps(args)}},
                    ]},
                    {'role': 'assistant', 'tool_calls': []},
                ]
                wheel.drive(report, 'key', 'm', 'walk over and pet Mushroom', lambda: None, print)
                dispatched = [item.args[1]['name'] for item in connection.return_value.call.call_args_list
                              if item.args[0] == 'tools/call']
                self.assertEqual(allowed, name in dispatched)
                logged = next(row for row in wheel.tail(report / 'actions.jsonl', 10) if row['action'] == name)
                self.assertEqual(allowed, logged['ok'])
                if name == 'batch':
                    self.assertIn('call interact_entity on its own', logged['observation']['error'])
                elif sitting is None:
                    self.assertIn('could not check', logged['observation']['error'])
                elif not allowed:
                    self.assertIn('already on stay', logged['observation']['error'])

    @staticmethod
    def lava_survey(args, lava):
        inside = all(abs(p - c) <= n // 2 for p, c, n in zip(lava, args['center'], args['size']))
        x, y, z = lava
        cells = [{'x': x, 'y': y, 'z': z, 'b': 'minecraft:lava'}] if inside else []
        return {'structuredContent': {'cells': cells}}

    def test_walk_checks_the_crossing_even_when_the_far_bank_is_dry(self):
        # 9BtM3d: go_to stopped over the lip of the pool, too late to stop falling.
        with patch('wheel.Bridge') as bridge:
            def walk(lava, covered=False):
                def call(method, params):
                    if params['name'] == 'observe':
                        return {'structuredContent': {'position': [190.09, 62, 15.37]}}
                    sample = self.lava_survey(params['arguments'], lava)
                    if covered:
                        sample['structuredContent']['cells'].append(dict(x=196, y=61, z=16, b='minecraft:stone'))
                    return sample

                bridge.call.side_effect = call
                return wheel.walk_destination_refusal(bridge, {'pos': [203, 62, 18]})

            self.assertIn('lava', walk((196, 61, 16)) or '')
            self.assertIn('lava', walk((196, 61, 17)) or '', 'The edge of the player clips this column')
            self.assertIsNone(walk((196, 61, 18)), 'A pool off the route leaves the path clear')
            self.assertIn('lava', walk((196, 60, 16)) or '', 'A one-step dip exposes the pool')
            self.assertIsNone(walk((196, 60, 16), covered=True), 'A solid bridge protects the crossing')
            self.assertIsNone(walk((196, 55, 16)), 'Lava deep underground is not on the path')

    def test_avatar_refuses_to_walk_to_a_surveyed_lava_destination(self):
        lava = {'pos': [-145, 98, -254], 'stopDistance': 2}
        dry = {'pos': [-151, 99, -255], 'stopDistance': 1}
        batched = {'steps': [{'tool': 'go_to', 'args': lava}]}
        two_walks = {'steps': [{'tool': 'go_to', 'args': dry}] * 2}
        moves = [('go_to', lava), ('batch', batched), ('batch', two_walks), ('go_to', dry)]
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as connection, \
                patch('wheel.ask_for_wheel') as ask, patch('wheel.brainstem'), patch('wheel.chat') as chat:
            report = Path(folder)
            (report / wheel.BRIDGE).touch()
            (report / wheel.GRANT).touch()
            ask.return_value = lambda: None

            def call(method, params, **kwargs):
                if method == 'tools/list':
                    return {'tools': []}
                if params['name'] == 'observe':
                    return {'structuredContent': {'inWorld': True, 'dimension': 'minecraft:overworld',
                                                  'position': {'x': -150, 'y': 99, 'z': -255}}}
                if params['name'] == 'get_blocks':
                    return self.lava_survey(params['arguments'], lava['pos'])
                return {'structuredContent': {'arrived': True}}

            connection.return_value.call.side_effect = call
            chat.side_effect = [
                {'role': 'assistant', 'tool_calls': [
                    {'id': str(i), 'function': {'name': name, 'arguments': json.dumps(args)}}
                    for i, (name, args) in enumerate(moves)
                ]},
                {'role': 'assistant', 'tool_calls': []},
            ]
            wheel.drive(report, 'key', 'm', 'walk to the bank', lambda: None, print)
            actions = [row for row in wheel.tail(report / 'actions.jsonl', 10)
                       if row['action'] in ('go_to', 'batch')]
            self.assertEqual([False, False, False, True], [row['ok'] for row in actions])
            self.assertIn('one go_to', actions[2]['observation']['error'])
            self.assertTrue(all('lava' in row['observation']['error'] for row in actions[:2]))
            dispatched = [item.args[1] for item in connection.return_value.call.call_args_list
                          if item.args[1].get('name') in ('go_to', 'batch')]
            self.assertEqual(dispatched, [{'name': 'go_to', 'arguments': dry}])

    def test_avatar_keeps_its_footing_when_cutting_canopy_blocks(self):
        # SiOcpX: Avatar broke its last leaf at full health and the player fell to their death.
        player = {'inWorld': True, 'dimension': 'minecraft:overworld', 'onGround': True, 'health': 20,
                  'position': {'x': -573.3695726749769, 'y': 89.0, 'z': -351.5056022744243}}
        support = {'pos': [-574, 88, -352]}
        side = {'pos': [-575, 88, -352]}
        batch = {'steps': [{'tool': 'break_block', 'args': support}]}
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as connection, \
                patch('wheel.ask_for_wheel') as ask, patch('wheel.brainstem'), patch('wheel.chat') as chat:
            report = Path(folder)
            (report / wheel.BRIDGE).touch()
            (report / wheel.GRANT).touch()
            ask.return_value = lambda: None

            def call(method, params, **kwargs):
                if method == 'tools/list':
                    return {'tools': []}
                if params['name'] == 'observe':
                    return {'structuredContent': player}
                return {'structuredContent': {'broken': True}}

            connection.return_value.call.side_effect = call
            chat.side_effect = [
                {'role': 'assistant', 'tool_calls': [
                    {'id': str(i), 'function': {'name': name, 'arguments': json.dumps(args)}}
                    for i, (name, args) in enumerate([('break_block', support), ('batch', batch), ('break_block', side)])
                ]},
                {'role': 'assistant', 'tool_calls': []},
            ]
            wheel.drive(report, 'key', 'm', 'get down from the canopy', lambda: None, print)
            actions = [row for row in wheel.tail(report / 'actions.jsonl', 10)
                       if row['action'] in ('break_block', 'batch')]
            self.assertEqual([False, False, True], [row['ok'] for row in actions])
            self.assertIn('footing', actions[0]['observation']['error'])
            dispatched = [item.args[1] for item in connection.return_value.call.call_args_list
                          if item.args[1].get('name') in ('break_block', 'batch')]
            self.assertEqual(dispatched, [{'name': 'break_block', 'arguments': side}])

    def test_avatar_refuses_blind_long_walks_and_accepts_a_nearby_step(self):
        # ncPuUD: this native straight-line walk left the hillside and fell into a water pocket.
        player = {'inWorld': True, 'dimension': 'minecraft:overworld',
                  'position': {'x': -566.3, 'y': 66, 'z': 293.7}}
        far = {'pos': [-500, 66, 340], 'stopDistance': 2}
        near = {'pos': [-565, 66, 294], 'stopDistance': 1}
        moves = [('go_to', far), ('batch', {'steps': [{'tool': 'go_to', 'args': far}]}), ('go_to', near)]
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as connection, \
                patch('wheel.ask_for_wheel') as ask, patch('wheel.brainstem'), patch('wheel.chat') as chat:
            report = Path(folder)
            (report / wheel.BRIDGE).touch()
            (report / wheel.GRANT).touch()
            ask.return_value = lambda: None

            def call(method, params, **kwargs):
                if method == 'tools/list':
                    return {'tools': []}
                if params['name'] == 'observe':
                    return {'structuredContent': player}
                if params['name'] == 'get_blocks':
                    return {'structuredContent': {'cells': []}}
                return {'structuredContent': {'arrived': True}}

            connection.return_value.call.side_effect = call
            chat.side_effect = [
                {'role': 'assistant', 'tool_calls': [
                    {'id': str(i), 'function': {'name': name, 'arguments': json.dumps(args)}}
                    for i, (name, args) in enumerate(moves)
                ]},
                {'role': 'assistant', 'tool_calls': []},
            ]
            wheel.drive(report, 'key', 'm', 'walk toward the grass', lambda: None, print)
            actions = [row for row in wheel.tail(report / 'actions.jsonl', 10)
                       if row['action'] in ('go_to', 'batch')]
            self.assertEqual([False, False, True], [row['ok'] for row in actions])
            self.assertTrue(all('hand_back' in row['observation']['error'] for row in actions[:2]))
            dispatched = [item.args[1] for item in connection.return_value.call.call_args_list
                          if item.args[1].get('name') in ('go_to', 'batch')]
            self.assertEqual(dispatched, [{'name': 'go_to', 'arguments': near}])

    def test_avatar_hands_back_after_repeated_blocked_quarry_nudges(self):
        # OyhlaV: turns and sideways steps left the player against the same quarry wall.
        origin = [-357.30, 63.0, 145.70]
        bumped = [-357.56, 63.0, 145.70]
        directions = ['back', 'right', 'back', 'right', 'back']
        for progress in (False, True):
            with self.subTest(progress=progress), TemporaryDirectory() as folder, \
                    patch('wheel.Bridge') as connection, patch('wheel.ask_for_wheel') as ask, \
                    patch('wheel.brainstem'), patch('wheel.chat') as chat:
                report = Path(folder)
                for name in (wheel.BRIDGE, wheel.REQUEST, wheel.GRANT):
                    (report / name).touch()
                ask.return_value = lambda: None
                position = origin
                landed = [-357.30, 64.0, 145.70]
                nudges = iter([bumped, origin, landed, [-357.56, 64.0, 145.70], landed] if progress
                              else [bumped, origin, bumped, origin, bumped])

                def call(method, params, **kwargs):
                    nonlocal position
                    if method == 'tools/list':
                        return {'tools': []}
                    if params['name'] == 'observe':
                        return {'structuredContent': {'inWorld': True, 'dimension': 'minecraft:overworld',
                                                       'position': position, 'yaw': -146.31}}
                    if params['name'] == 'move':
                        position = next(nudges)
                        return {'structuredContent': {'player': {'position': position}}}
                    cells = [{'x': x, 'y': int(position[1]) - 1, 'z': z, 'b': 'minecraft:stone'}
                             for x in range(-360, -353) for z in range(142, 149)]
                    return {'structuredContent': {'cells': cells}}

                connection.return_value.call.side_effect = call
                moves = [('move', {direction: True, 'ticks': 6}) for direction in directions]
                moves.insert(1, ('look', {'pitch': -30}))
                chat.side_effect = [
                    {'role': 'assistant', 'tool_calls': [
                        {'id': str(i), 'function': {'name': name, 'arguments': json.dumps(args)}}
                        for i, (name, args) in enumerate(moves)
                    ]},
                    {'role': 'assistant', 'tool_calls': []},
                ]
                result = wheel.drive(report, 'key', 'm', 'reach the birch log', lambda: None, print)
                expected = 'nothing more to do' if progress else 'repeated nudges hit terrain'
                self.assertEqual(expected, result)
                actions = wheel.tail(report / 'actions.jsonl', 20)
                self.assertEqual(sum(row['action'] == 'move' for row in actions), 5 if progress else 3)
                self.assertEqual(actions[-1]['action'], 'watcher_hand_back')
                self.assertFalse((report / wheel.REQUEST).exists())

    def test_avatar_hands_back_when_the_player_dies_or_changes_dimension(self):
        healthy = {'inWorld': True, 'dead': False, 'dimension': 'minecraft:the_end'}
        cases = (
            ({**healthy, 'dead': True}, 'player unavailable'),
            ({**healthy, 'dimension': 'minecraft:overworld'}, 'player changed dimension'),
        )
        for observed, expected in cases:
            with self.subTest(observed=observed), TemporaryDirectory() as folder, \
                    patch('wheel.Bridge') as connection, patch('wheel.ask_for_wheel') as ask, \
                    patch('wheel.brainstem'), patch('wheel.chat') as chat:
                report = Path(folder)
                (report / wheel.BRIDGE).touch()
                bridge = connection.return_value
                bridge.call.side_effect = [
                    {'structuredContent': healthy}, {'structuredContent': healthy},
                    {'tools': []}, {'structuredContent': observed}, {'structuredContent': {'ok': True}},
                ]

                def grant(*_):
                    (report / wheel.REQUEST).touch()
                    (report / wheel.GRANT).touch()
                    return lambda: None

                ask.side_effect = grant
                chat.side_effect = [
                    {'role': 'assistant', 'tool_calls': [
                        {'id': name, 'function': {'name': name, 'arguments': '{}'}}
                        for name in ('observe', 'respawn')
                    ]},
                    {'role': 'assistant', 'tool_calls': []},
                ]
                reason = wheel.drive(report, 'key', 'm', 'shoot an End crystal', lambda: None, print)
                self.assertEqual(expected, reason)
                tools = [call.args[1]['name'] for call in bridge.call.call_args_list if call.args[0] == 'tools/call']
                self.assertEqual(['observe', 'observe', 'observe'], tools)
                self.assertFalse((report / wheel.REQUEST).exists())

    def test_hazard_hands_back_the_wheel_while_avatar_is_waiting_for_a_reply(self):
        began_chat = threading.Event()
        returned = threading.Event()
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as connection, \
                patch('wheel.ask_for_wheel') as ask, patch('wheel.brainstem') as reflex, patch('wheel.chat') as chat:
            report = Path(folder)
            (report / wheel.BRIDGE).touch()
            request = report / wheel.REQUEST
            healthy = {'structuredContent': {'inWorld': True, 'dimension': 'minecraft:the_end'}}
            bridge = connection.return_value
            bridge.call.side_effect = [healthy, healthy, {'tools': []}]

            def grant(*_):
                request.touch()
                (report / wheel.GRANT).touch()
                return lambda: None

            def detect_cloud(report, finished, actions, hand_back, active):
                if began_chat.wait(2):
                    hand_back('player in a lingering cloud')
                    returned.set()

            def delayed_reply(*_):
                began_chat.set()
                self.assertTrue(returned.wait(2))
                self.assertFalse(request.exists())
                return {'role': 'assistant', 'tool_calls': [
                    {'id': 'late', 'function': {'name': 'go_to', 'arguments': '{}'}}
                ]}

            ask.side_effect = grant
            reflex.side_effect = detect_cloud
            chat.side_effect = delayed_reply
            result = wheel.drive(report, 'key', 'm', 'take the next shot', lambda: None, print)
            self.assertEqual('player in a lingering cloud', result)
            self.assertEqual(3, bridge.call.call_count)


class NavigationHandoffTests(unittest.TestCase):
    def test_prepared_cast_protects_the_only_bucket_and_identifies_the_next_cell(self):
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as connection, patch('wheel.brainstem'), \
                patch('wheel.ask_for_wheel') as ask, patch('wheel.chat') as chat:
            report = Path(folder)
            (report / wheel.BRIDGE).touch()
            grant = {'id': 'cast'}
            (report / wheel.GRANT).write_text(json.dumps(grant))
            ask.return_value.award = grant
            (report / 'restored-checkpoint.json').write_text(json.dumps({'benchmark_start': 'cast-portal-frame'}))
            actions = report / 'actions.jsonl'
            wheel.append(actions, {'action': 'portal_pool_site', 'evidence': {'origin': [-150, 99, -253]}})
            wheel.append(actions, {'action': 'portal_pool_cast_block', 'evidence': {'target': [-150, 99, -253]}})
            healthy = {'structuredContent': {'inWorld': True, 'dimension': 'minecraft:overworld'}}
            bridge = connection.return_value
            for name in ('use_item', 'batch', 'place_block', 'break_block'):
                bridge.call.reset_mock()
                bridge.call.side_effect = [healthy, healthy, {'tools': [{'name': 'go_to'}, {'name': name}]}]
                chat.return_value = {'tool_calls': [{'id': 'spill', 'function': {'name': name, 'arguments': '{}'}}]}
                result = wheel.drive(report, 'key', 'm', 'pour a bucket', lambda: None, print)
                self.assertEqual(result, 'outside casting approach')
                self.assertEqual(bridge.call.call_count, 3)
                system = chat.call_args.args[2][0]['content']
                self.assertIn('[-150, 99, -253]', system)
                self.assertIn('2 of 10', system)
                tools = [item['function']['name'] for item in chat.call_args.args[3]]
                self.assertIn('go_to', tools)
                self.assertNotIn(name, tools)
            (report / 'restored-checkpoint.json').write_text(json.dumps({'benchmark_start': 'find-dry-portal-site'}))
            self.assertIsNone(wheel.casting_approach(report, actions))

    def test_scoped_drive_refuses_a_batch_before_its_first_step_and_uses_the_observed_goal(self):
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as connection, patch('wheel.brainstem'), \
                patch('wheel.ask_for_wheel') as ask, patch('wheel.chat') as chat:
            report = Path(folder)
            (report / wheel.BRIDGE).touch()
            grant = {'id': 'current', 'contract': {'goals': [[10, 64, 0]], 'best': 10}}
            (report / wheel.GRANT).write_text(json.dumps(grant))
            ask.return_value.award = grant
            healthy = {'structuredContent': {'inWorld': True, 'dimension': 'minecraft:overworld'}}
            bridge = connection.return_value
            bridge.call.side_effect = [healthy, healthy, {'tools': [{'name': 'go_to'}, {'name': 'batch'}]},
                                       {'structuredContent': {'slots': []}}]
            chat.return_value = {'tool_calls': [{'id': 'puzzle', 'function': {
                'name': 'batch', 'arguments': json.dumps({'steps': [{'tool': 'place_block'}]})}}]}
            reason = wheel.drive(report, 'key', 'm', 'make a button', lambda: None, print,
                                 plan=['craft a button'])
            self.assertEqual(reason, 'outside surveyed approach')
            self.assertEqual(bridge.call.call_count, 4)
            system = chat.call_args.args[2][0]['content']
            self.assertIn('[10, 64, 0]', system)
            self.assertNotIn('craft a button', system)
            self.assertNotIn('batch', [t['function']['name'] for t in chat.call_args.args[3]])


    def test_door_puzzle_from_a_walk_is_rejected_before_it_reaches_the_bridge(self):
        def call(name, _args):
            self.fail(f'Off-route tool reached the bridge: {name}')

        route = WalkHandoff({'goals': [[10, 64, 0]]}, call, wheel.where)
        for name in ('place_block', 'interact_block', 'craft', 'use_item', 'batch'):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, 'Leave other actions'):
                route.prepare(name, {'item': 'minecraft:stone_button'})

    def test_mining_requires_the_live_obstruction_and_a_real_pickaxe(self):
        item = {'slot': 2, 'id': 'minecraft:iron_pickaxe', 'count': 1}
        inventory = {'slots': [], 'mainHand': {}}
        world = {'cells': [{'x': 2, 'y': 64, 'z': 0, 'b': 'minecraft:stone_bricks'}]}
        picked = []

        def call(name, args):
            if name == 'select_slot':
                picked.append(args['slot'])
                inventory['mainHand'] = item
                return {}
            return {'structuredContent': {'observe': {'position': [1.5, 64, 0.5]},
                                          'get_blocks': world, 'get_inventory': inventory}[name]}

        route = WalkHandoff({'goals': [[10, 64, 0]]}, call, wheel.where)
        route.observed('go_to', {'reason': 'blocked by minecraft:stone_bricks at 2,64,0 (feet)'})
        with self.assertRaisesRegex(ValueError, 'no usable pickaxe'):
            route.prepare('break_block', {'pos': [2, 64, 0]})
        inventory['slots'].append(item)
        world['cells'][0]['b'] = 'minecraft:air'
        with self.assertRaisesRegex(ValueError, 'target changed'):
            route.prepare('break_block', {'pos': [2, 64, 0]})
        self.assertEqual(picked, [])
        world['cells'][0]['b'] = 'minecraft:stone_bricks'
        self.assertEqual(route.prepare('break_block', {'pos': [2, 64, 0], 'maxTicks': 200}),
                         {'pos': [2, 64, 0], 'maxTicks': 30})
        self.assertEqual(picked, [2])


class BrainstemTests(unittest.TestCase):
    def test_wounded_player_with_archers_nearby_keeps_deterministic_recovery(self):
        # 4vnd3X: the native reflex sought cover at 10.67 HP with a skeleton nearby.
        player = {'inWorld': True, 'dimension': 'minecraft:overworld', 'health': 10.67,
                  'threats': [{'id': 193, 'type': 'minecraft:skeleton', 'distance': 7.6}]}
        self.assertEqual(wheel.drive_boundary(player), 'wounded player near an archer')
        self.assertIsNone(wheel.drive_boundary({**player, 'health': 12}))
        self.assertIsNone(wheel.drive_boundary({**player, 'threats': [{'type': 'minecraft:skeleton', 'distance': 19}]}))

        with TemporaryDirectory() as folder, patch('wheel.Bridge') as connection:
            report = Path(folder)
            bridge = connection.return_value
            bridge.call.side_effect = [
                {'structuredContent': {'nativeAmygdalaReflex': True}},
                {'structuredContent': player},
                {'structuredContent': {'entities': []}},
            ]
            finished = threading.Event()
            reasons = []

            def hand_back(reason):
                reasons.append(reason)
                finished.set()

            timer = threading.Timer(0.8, finished.set)
            try:
                timer.start()
                wheel.brainstem(report, finished, report / 'actions.jsonl', hand_back)
            finally:
                timer.cancel()
            self.assertEqual(reasons, ['wounded player near an archer'])
            self.assertFalse((report / 'actions.jsonl').exists())

    def test_avatar_returns_control_when_an_enderman_pursues_a_wounded_player(self):
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as connection:
            report = Path(folder)
            bridge = connection.return_value
            bridge.call.side_effect = [
                {'structuredContent': {}},
                {'structuredContent': {'inWorld': True, 'dimension': 'minecraft:the_end', 'health': 12,
                                       'threats': [{'type': 'minecraft:enderman', 'distance': 2}]}},
                {'structuredContent': {'entities': []}},
            ]
            finished = threading.Event()
            reasons = []

            def hand_back(reason):
                reasons.append(reason)
                finished.set()

            timer = threading.Timer(0.8, finished.set)
            try:
                timer.start()
                wheel.brainstem(report, finished, report / 'actions.jsonl', hand_back)
            finally:
                timer.cancel()
            self.assertEqual(reasons, ['player recovering from Endermen'])
            self.assertFalse((report / 'actions.jsonl').exists())

    def test_an_end_cloud_returns_control_before_a_reflex_walk(self):
        with TemporaryDirectory() as folder, patch('wheel.Bridge') as connection:
            report = Path(folder)
            actions = report / 'actions.jsonl'
            bridge = connection.return_value
            bridge.call.side_effect = [
                {'structuredContent': {}},
                {'structuredContent': {'dimension': 'minecraft:the_end', 'health': 10,
                                       'position': {'x': 61.5, 'y': 60, 'z': -4.5}}},
                {'structuredContent': {'entities': [{'pos': [61, 60, -4], 'radius': 4}]}},
                {'structuredContent': {}},
            ]
            finished = threading.Event()
            reasons = []

            def hand_back(reason):
                reasons.append(reason)
                finished.set()

            timer = threading.Timer(0.8, finished.set)
            try:
                timer.start()
                wheel.brainstem(report, finished, actions, hand_back)
            finally:
                timer.cancel()
            self.assertEqual(reasons, ['player in a lingering cloud'])
            tools = [call.args[1]['name'] for call in bridge.call.call_args_list]
            self.assertEqual(tools, ['set_reflexes', 'observe', 'get_entities'])

    def test_native_bridge_owns_both_reflexes_without_parallel_watcher_actions(self):
        with patch('wheel.Bridge') as connection:
            bridge = connection.return_value
            bridge.call.return_value = {'structuredContent': {
                'nativeHazardReflex': True, 'escapeFluids': True, 'nativeAmygdalaReflex': True,
                'health': 4, 'inWater': True, 'air': 0, 'threats': [{'id': 1, 'distance': 2}],
            }}
            finished = threading.Event()
            threading.Timer(1.2, finished.set).start()
            wheel.brainstem(Path('unused'), finished, Path('unused'))
            used = {call.args[1]['name'] for call in bridge.call.call_args_list}
            self.assertEqual(used, {'set_reflexes', 'observe', 'get_entities'})  # only looks for breath clouds

    def test_low_air_in_water_swims_up_without_waiting_for_the_slow_brain(self):
        calls = []

        class Underwater(FakeBridge):
            def do_POST(self):
                message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                result = {}
                if message['method'] == 'tools/call':
                    calls.append(message['params']['name'])
                    if message['params']['name'] == 'observe':
                        result = {'structuredContent': {'inWater': True, 'air': 90}}
                body = json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': result}).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = ThreadingHTTPServer(('127.0.0.1', 0), Underwater)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        finished = threading.Event()
        try:
            with TemporaryDirectory() as folder:
                report = Path(folder)
                (report / wheel.BRIDGE).write_text(json.dumps({'port': server.server_address[1], 'token': 'secret'}))
                reflexes = threading.Thread(target=wheel.brainstem, args=(report, finished, report / 'actions.jsonl'))
                reflexes.start()
                time.sleep(1.3)
                finished.set()
                reflexes.join()
                rows = [json.loads(line) for line in (report / 'actions.jsonl').read_text().splitlines()]
        finally:
            server.shutdown()
        self.assertIn('move', calls)
        self.assertEqual(rows[0]['by'], 'brainstem')
        self.assertTrue(rows[0]['args']['jump'])


if __name__ == '__main__':
    unittest.main()


class EyeThrowSpacingTest(unittest.TestCase):
    def test_second_eye_close_by_is_refused(self):
        eye = {'id': 'minecraft:ender_eye', 'count': 9}
        self.assertIsNone(wheel.eye_throw_refusal('use_item', eye, (0, 64, 0), None))
        self.assertIn('Refused', wheel.eye_throw_refusal('use_item', eye, (5, 64, 3), (0, 64, 0)))
        self.assertIsNone(wheel.eye_throw_refusal('use_item', eye, (30, 64, 0), (0, 64, 0)))
        self.assertIsNone(wheel.eye_throw_refusal('use_item', {'id': 'minecraft:bow'}, (1, 64, 0), (0, 64, 0)))

    def test_eye_throw_respects_portal_reserve_and_active_fix(self):
        low = {'id': 'minecraft:ender_eye', 'count': 12}
        plenty = {'id': 'minecraft:ender_eye', 'count': 15}
        self.assertIn('reserve', wheel.eye_throw_refusal('use_item', low, (100, 64, 0), None, reserve=12))
        self.assertIsNone(wheel.eye_throw_refusal('use_item', plenty, (100, 64, 0), None, reserve=12))
        fix = {'x': 200, 'z': 0}
        self.assertIn('already cross', wheel.eye_throw_refusal('use_item', plenty, (0, 64, 0), None, active_fix=fix))
        self.assertIsNone(wheel.eye_throw_refusal('use_item', plenty, (175, 64, 0), None, active_fix=fix))

    def test_route_eye_state_reads_rules_origin_and_fix(self):
        with TemporaryDirectory() as folder:
            actions = Path(folder) / 'actions.jsonl'
            actions.write_text('\n'.join([
                json.dumps({'action': 'eye_route', 'kind': 'bearing', 'value': {'origin': {'x': 10, 'y': 64, 'z': 20}}}),
                json.dumps({'action': 'eye_route', 'kind': 'fix', 'value': {'x': 150, 'z': -40}}),
            ]) + '\n')
            origin, fix = wheel.route_eye_state(actions)
            self.assertEqual(origin, (10, 64, 20))
            self.assertEqual(fix, {'x': 150, 'z': -40})


class DropGuardTest(unittest.TestCase):
    def floor(self, *extra):
        cells = [{'x': x, 'y': 9, 'z': z, 'b': 'minecraft:stone'} for x in range(-3, 4) for z in range(-3, 4)]
        return cells + list(extra)

    def test_walks_on_solid_ground(self):
        self.assertIsNone(wheel.drop_refusal({'forward': True}, (0.5, 10, 0.5), 0, self.floor()))

    def test_refuses_a_long_backstep_even_when_the_nearby_ground_is_solid(self):
        refusal = wheel.drop_refusal({'back': True, 'ticks': 40}, (0.5, 10, 0.5), 0, self.floor())
        self.assertIn('go_to', refusal)

    def test_refuses_horizontal_movement_without_a_terrain_sample(self):
        self.assertIn('footing', wheel.drop_refusal({'forward': True, 'ticks': 4}, (0.5, 10, 0.5), 0, None))

    def test_refuses_a_hole_ahead(self):
        cells = [c for c in self.floor() if not (c['x'] == 0 and c['z'] in (1, 2))]
        self.assertIn('drops', wheel.drop_refusal({'forward': True}, (0.5, 10, 0.5), 0, cells))

    def test_refuses_the_open_column_between_canopy_samples(self):
        # 0ES29G: forward enters [11, -4] before reaching the next log at [12, -4].
        cells = [
            {'x': 11, 'y': 89, 'z': -3, 'b': 'minecraft:oak_leaves'},
            {'x': 11, 'y': 81, 'z': -4, 'b': 'minecraft:grass_block'},
            {'x': 12, 'y': 89, 'z': -4, 'b': 'minecraft:oak_log'},
            {'x': 13, 'y': 89, 'z': -4, 'b': 'minecraft:oak_leaves'},
        ]
        step = {'forward': True, 'ticks': 6}
        here, yaw = (11.7, 90.0, -2.9), -112.53
        self.assertIn('drops', wheel.drop_refusal(step, here, yaw, cells) or '')
        cells.append({'x': 11, 'y': 89, 'z': -4, 'b': 'minecraft:dirt'})
        self.assertIsNone(wheel.drop_refusal(step, here, yaw, cells))

    def test_refuses_lava_to_the_right(self):
        # Facing south (+z), right is west (-x).
        lava = {'x': -1, 'y': 8, 'z': 0, 'b': 'minecraft:lava'}
        self.assertIn('lava', wheel.drop_refusal({'right': True}, (0.5, 10, 0.5), 0, self.floor(lava)))

    def test_nudge_checks_the_edge_of_the_player_over_lava(self):
        lava = dict(x=1, y=10, z=2, b='minecraft:lava')
        step = {'forward': True}
        self.assertIn('lava', wheel.drop_refusal(step, (0.8, 10, 0.5), 0, self.floor(lava)) or '')
        self.assertIsNone(wheel.drop_refusal(step, (0.5, 10, 0.5), 0, self.floor(lava)))
        self.assertIsNone(wheel.drop_refusal({'back': True}, (0.8, 10, 0.5), 0, self.floor(lava)))

    def test_ignores_moves_that_do_not_walk(self):
        self.assertIsNone(wheel.drop_refusal({'jump': True}, (0.5, 10, 0.5), 0, []))


class BreathEscapeTest(unittest.TestCase):
    cloud = {'type': 'minecraft:area_effect_cloud', 'pos': [16.35, 74.92, 8.15], 'radius': 4.07}  # QhUtzo's

    def test_walks_straight_out_of_a_cloud_it_stands_in(self):
        step = wheel.breath_escape({'position': {'x': 18.35, 'y': 75.0, 'z': 8.15}}, [self.cloud])
        self.assertTrue(step['forward'] and step['sprint'])
        self.assertAlmostEqual(step['yaw'], -90.0)  # cloud is to the west, so head east (+x is yaw -90)

    def test_leaves_the_player_alone_outside_or_far_above(self):
        self.assertIsNone(wheel.breath_escape({'position': {'x': 30, 'y': 75, 'z': 8}}, [self.cloud]))
        self.assertIsNone(wheel.breath_escape({'position': {'x': 16, 'y': 85, 'z': 8}}, [self.cloud]))
        self.assertIsNone(wheel.breath_escape({'position': {'x': 16, 'y': 75, 'z': 8}}, [{'pos': None}]))
