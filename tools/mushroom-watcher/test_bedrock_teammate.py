import unittest
from unittest.mock import patch

from bedrock_teammate import BedrockTeammateBridge


class BedrockWatcherBridgeTest(unittest.TestCase):
    def test_tool_discovery_and_call_keep_the_exact_run(self):
        run = '5' * 32
        message = "I'm ready to help."
        bridge = BedrockTeammateBridge(run)
        with patch.object(bridge, 'invoke') as invoke:
            invoke.return_value = {'available': True, 'run': '6' * 32, 'capabilities': ['observe', 'chat']}
            self.assertEqual([t['name'] for t in bridge.call('tools/list', {})['tools']], ['observe'])
            invoke.return_value = {'available': True, 'run': run, 'capabilities': ['observe', 'chat'], 'chat_messages': [message]}
            tools = bridge.call('tools/list', {})['tools']
            self.assertEqual(tools[1]['inputSchema']['properties']['message']['enum'], [message])
            invoke.return_value = {'sent': True}
            result = bridge.call('tools/call', {'name': 'chat', 'arguments': {'message': message}})
            self.assertFalse(result['isError'])
            self.assertEqual(result['structuredContent'], {'sent': True, 'command': False})
            invoke.assert_called_with('chat', '--run', run, f'--message={message}', timeout=12)

    def test_refusals_use_the_bridge_error_envelope(self):
        bridge = BedrockTeammateBridge('5' * 32)
        with patch.object(bridge, 'invoke', return_value={'sent': False, 'reason': 'The owner stopped.'}) as invoke:
            self.assertTrue(bridge.call('tools/call', {'name': 'attack', 'arguments': {}})['isError'])
            invoke.assert_not_called()
            result = bridge.call('tools/call', {'name': 'chat', 'arguments': {'message': "I'm ready to help."}})
            self.assertTrue(result['isError'])
            self.assertEqual(result['structuredContent']['reason'], 'The owner stopped.')

    def test_watcher_can_start_the_advertised_staging_position(self):
        run = '5' * 32
        bridge = BedrockTeammateBridge(run)
        staging = {'x': 64.5, 'y': 101, 'z': 51.5}
        with patch.object(bridge, 'invoke') as invoke:
            invoke.return_value = {'run': run, 'available': True, 'capabilities': ['observe', 'go_to'], 'staging_spot': staging}
            tools = bridge.call('tools/list', {})['tools']
            self.assertEqual(tools[1]['inputSchema']['properties']['z']['enum'], [51.5])
            invoke.return_value = {'started': True}
            receipt = bridge.call('tools/call', {'name': 'go_to', 'arguments': staging})
            self.assertFalse(receipt['isError'])
            invoke.assert_called_with('go-to', '--run', run, '--x=64.5', '--y=101', '--z=51.5', timeout=12)

    def test_watcher_can_only_request_the_marked_log_without_target_arguments(self):
        run = '5' * 32
        bridge = BedrockTeammateBridge(run)
        with patch.object(bridge, 'invoke') as invoke:
            invoke.return_value = {'run': run, 'available': True, 'capabilities': ['observe', 'gather_log']}
            tools = bridge.call('tools/list', {})['tools']
            self.assertFalse(tools[1]['inputSchema']['additionalProperties'])
            self.assertTrue(bridge.call('tools/call', {'name': 'gather_log', 'arguments': {'x': 100}})['isError'])
            invoke.return_value = {'started': True}
            self.assertFalse(bridge.call('tools/call', {'name': 'gather_log', 'arguments': {}})['isError'])
            invoke.assert_called_with('gather-log', '--run', run, timeout=12)
