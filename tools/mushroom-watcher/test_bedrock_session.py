import unittest
from unittest.mock import Mock, call

from bedrock_session import WoodWatcher


def observation(intent=None, phase='requested', observed_at='first', present=True):
    value = {'available': True, 'supervised': True, 'owner': {'present': present}, 'observed_at': observed_at,
             'mushroom': {'original_actor_id': '-45'}, 'capabilities': ['observe', 'gather_log']}
    if intent is not None:
        value['wood_request'] = {'id': intent, 'phase': phase}
    return value


class BedrockWoodWatcherTest(unittest.TestCase):
    def test_waits_for_current_owner_and_does_not_repeat_a_submitted_action(self):
        bridge = Mock()
        emit = Mock()
        watcher = WoodWatcher(bridge, emit)
        watcher.advance(observation())
        watcher.advance(observation(7, present=False))
        bridge.call.assert_not_called()
        bridge.call.side_effect = [
            {'tools': [{'name': 'gather_log', 'inputSchema': {'properties': {'intent': {'enum': [7]}}}}]},
            {'isError': False, 'structuredContent': {'started': True}},
        ]
        watcher.advance(observation(7))
        watcher.advance(observation(7, observed_at='new snapshot'))
        watcher.advance(observation(7, phase='gathering'))
        watcher.advance(observation(present=False))
        self.assertEqual(bridge.call.call_args_list, [call('tools/list', {}),
                         call('tools/call', {'name': 'gather_log', 'arguments': {'intent': 7}})])
        emit.assert_any_call('request_cancelled', intent=7)

    def test_fresh_discovery_cannot_submit_a_stale_request(self):
        bridge = Mock()
        emit = Mock()
        watcher = WoodWatcher(bridge, emit)
        bridge.call.return_value = {
            'tools': [{'name': 'gather_log', 'inputSchema': {'properties': {'intent': {'enum': [8]}}}}],
        }
        watcher.advance(observation(7))
        bridge.call.assert_called_once_with('tools/list', {})
        watcher.advance(observation(8, phase='delivered'))
        watcher.advance(observation())
        emit.assert_any_call('owner_task', intent=8, phase='delivered', dog='-45')
        self.assertNotIn(call('request_cancelled', intent=8), emit.call_args_list)
