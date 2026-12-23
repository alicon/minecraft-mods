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
