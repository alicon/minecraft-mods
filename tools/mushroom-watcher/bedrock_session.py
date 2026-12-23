"""Run one bounded offline watcher for an explicitly supervised QA session."""

import argparse
import json
from pathlib import Path
import subprocess
import time

from bedrock_teammate import BedrockTeammateBridge


TERMINAL = {'failed', 'stopped', 'stopping', 'helper finished'}
BRIDGE_ERRORS = (OSError, RuntimeError, subprocess.SubprocessError, ValueError)


class WoodWatcher:
    def __init__(self, bridge, emit):
        self.bridge = bridge
        self.emit = emit
        self.intent = None
        self.phase = None
        self.last_attempt = None
        self.tries = 0

    def advance(self, view):
        if not view.get('available') or view.get('supervised') is not True:
            return
        request = view.get('wood_request') if view['owner']['present'] else None
        if request is None:
            if self.intent is not None and self.phase not in {'delivered', 'failed'}:
                self.emit('request_cancelled', intent=self.intent)
            self.intent, self.phase = None, None
            return
        if request['id'] != self.intent:
            self.intent, self.phase = request['id'], None
            self.last_attempt, self.tries = None, 0
        if request['phase'] != self.phase:
            self.phase = request['phase']
            self.emit('owner_task', intent=self.intent, phase=self.phase, dog=view['mushroom']['original_actor_id'])
        if (self.phase != 'requested' or 'gather_log' not in view['capabilities'] or self.tries >= 2
                or view['observed_at'] == self.last_attempt):
            return
        self.last_attempt = view['observed_at']
        try:
            tools = self.bridge.call('tools/list', {})['tools']
            for tool in tools:
                if tool['name'] == 'gather_log' and tool['inputSchema'].get('properties', {}).get('intent', {}).get('enum') == [self.intent]:
                    self.tries += 1
                    result = self.bridge.call('tools/call', {'name': 'gather_log', 'arguments': {'intent': self.intent}})
                    self.emit('tool_result', intent=self.intent, tool='gather_log', result=result['structuredContent'])
                    if not result['isError']:
                        self.tries = 2
                    return
        except BRIDGE_ERRORS as error:
            self.emit('bridge_error', intent=self.intent, reason=str(error))


def run(bridge, seconds, emit):
    current = bridge.invoke('status', timeout=8)
    if current.get('run') != bridge.run or current.get('supervised') is not True:
        raise RuntimeError('The selected private Bedrock run has no supervised watcher approval')
    watcher = WoodWatcher(bridge, emit)
    deadline = time.monotonic() + seconds
    emit('watcher_started', run=bridge.run)
    while time.monotonic() < deadline:
        try:
            state = bridge.invoke('status', timeout=8)
            if state.get('run') != bridge.run or state.get('status') in TERMINAL:
                emit('watcher_ended', status=state.get('status'))
                return
            observation = bridge.call('tools/call', {'name': 'observe'})['structuredContent']
            watcher.advance(observation)
        except BRIDGE_ERRORS as error:
            emit('bridge_error', reason=str(error))
        time.sleep(.6)
    emit('watcher_ended', status='time limit')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', required=True)
    parser.add_argument('--qa-home', required=True, type=Path)
    parser.add_argument('--session-dir', required=True, type=Path)
    parser.add_argument('--seconds', required=True, type=int, choices=range(30, 1201), metavar='SECONDS')
    args = parser.parse_args()

    def emit(event, **details):
        print(json.dumps({'event': event, **details}), flush=True)

    run(BedrockTeammateBridge(args.run, args.qa_home, args.session_dir), args.seconds, emit)
