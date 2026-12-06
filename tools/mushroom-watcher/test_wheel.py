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


class WheelTests(unittest.TestCase):
    def test_the_watcher_drives_with_bridge_tools_until_it_hands_back(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), FakeBridge)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        stop = threading.Event()
        replies = iter([
            {'role': 'assistant', 'tool_calls': [
                {'id': '1', 'function': {'name': 'say', 'arguments': '{"line": "time for a nap hole"}'}},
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
        actions = [call for call in FakeBridge.calls if call['name'] not in ('observe', 'get_inventory', 'set_reflexes')]
        self.assertEqual(actions, [{'name': 'break_block', 'arguments': {'pos': [1, 63, 2]}}])
        self.assertEqual([row['action'] for row in rows], ['watcher_drive', 'break_block', 'watcher_hand_back'])
        self.assertTrue(all(row['by'] == 'watcher' for row in rows))

    def test_placing_a_torch_requires_the_expected_held_item(self):
        with patch('wheel.Bridge') as connection:
            bridge = connection.return_value
            arguments = {'pos': [1, 64, 2], 'item': 'minecraft:torch'}
            bridge.call.return_value = {
                'structuredContent': {'mainHand': {'id': 'minecraft:oak_button', 'count': 1}},
            }
            with self.assertRaisesRegex(ValueError, 'not in the selected hand'):
                wheel.placement_args(bridge, arguments)
            bridge.call.return_value = {
                'structuredContent': {'mainHand': {'id': 'minecraft:torch', 'count': 8}},
            }
            self.assertEqual(wheel.placement_args(bridge, arguments), {'pos': [1, 64, 2]})

    def test_old_runs_without_a_shared_bridge_are_left_alone(self):
        with TemporaryDirectory() as folder:
            self.assertEqual(wheel.drive(Path(folder), 'key', 'm', 'nap', lambda: None, print),
                             'this run predates the wheel')

    def test_linux_frames_keep_their_native_mime_type(self):
        self.assertEqual(wheel.image_part(('image/png', b'abc'))['image_url']['url'], 'data:image/png;base64,YWJj')


class NavigationHandoffTests(unittest.TestCase):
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
    def test_native_bridge_owns_both_reflexes_without_parallel_watcher_actions(self):
        with patch('wheel.Bridge') as connection:
            bridge = connection.return_value
            bridge.call.return_value = {'structuredContent': {
                'nativeHazardReflex': True, 'escapeFluids': True, 'nativeAmygdalaReflex': True,
            }}
            wheel.brainstem(Path('unused'), threading.Event(), Path('unused'))
            bridge.call.assert_called_once_with('tools/call', {'name': 'set_reflexes', 'arguments': {}}, timeout=5)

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
