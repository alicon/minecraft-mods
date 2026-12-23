"""Watcher bridge calls for one explicitly approved disposable Bedrock run."""

import json
from pathlib import Path
import subprocess
import sys


APPLICATION = Path(__file__).resolve().parents[1] / 'mushroom-qa/application.py'
OBSERVE_TOOL = {'name': 'observe', 'inputSchema': {'type': 'object', 'additionalProperties': False}}


def tool_result(value, failed=False):
    return {'content': [{'type': 'text', 'text': json.dumps(value)}], 'structuredContent': value, 'isError': failed}


class BedrockTeammateBridge:
    def __init__(self, run, qa_home=None, session_dir=None):
        self.run = run
        self.command = [sys.executable, '-B', str(APPLICATION)]
        if qa_home is not None:
            self.command += ['--qa-home', str(qa_home)]
        self.command.append('teammate')
        if session_dir is not None:
            self.command += ['--session-dir', str(session_dir)]

    def invoke(self, *args, timeout):
        command = subprocess.run([*self.command, *args], capture_output=True, timeout=timeout, text=True)
        if command.returncode:
            return {'available': False, 'sent': False, 'started': False, 'reason': command.stderr.strip()}
        return json.loads(command.stdout)

    def observe(self, timeout):
        observation = self.invoke('observe', timeout=timeout)
        if observation.get('run') != self.run:
            return {'available': False, 'capabilities': [], 'reason': 'The selected private Bedrock run is unavailable.'}
        return observation

    def call(self, method, params, timeout=12):
        if method == 'initialize':
            return {'protocolVersion': '2025-06-18', 'capabilities': {'tools': {}}}
        if method == 'tools/list':
            tools = [OBSERVE_TOOL]
            view = self.observe(timeout)
            if 'chat' in view.get('capabilities', []):
                tools.append({'name': 'chat', 'description': 'Send an approved teammate message as PicklesBot.',
                              'inputSchema': {'type': 'object', 'required': ['message'], 'additionalProperties': False,
                                              'properties': {'message': {'type': 'string', 'enum': view['chat_messages']}}}})
            if 'go_to' in view.get('capabilities', []):
                coordinates = {axis: {'type': 'number', 'enum': [value]} for axis, value in view['staging_spot'].items()}
                tools.append({'name': 'go_to', 'description': 'Walk to the marked private staging spot. Observe progress after start.',
                              'inputSchema': {'type': 'object', 'required': list(coordinates), 'additionalProperties': False,
                                              'properties': coordinates}})
            if 'gather_log' in view.get('capabilities', []):
                schema = {'type': 'object', 'additionalProperties': False}
                if view.get('supervised') and (intent := view.get('wood_request')):
                    schema.update(required=['intent'], properties={'intent': {'type': 'integer', 'enum': [intent['id']]}})
                tools.append({'name': 'gather_log', 'description': 'Gather one log from the marked oak in the private test world.',
                              'inputSchema': schema})
            return {'tools': tools}
        if method == 'tools/call':
            name = params.get('name')
            arguments = params.get('arguments', {})
            if name == 'observe' and arguments == {}:
                observation = self.observe(timeout)
                return tool_result(observation, not observation.get('available'))
            if (name == 'chat' and isinstance(arguments, dict) and set(arguments) == {'message'}
                    and isinstance(arguments['message'], str) and 0 < len(arguments['message']) <= 80):
                receipt = self.invoke('chat', '--run', self.run, f"--message={arguments['message']}", timeout=timeout)
                return tool_result({**receipt, 'command': False}, not receipt.get('sent'))
            if (name == 'go_to' and isinstance(arguments, dict) and set(arguments) == set('xyz')
                    and all(type(value) in (int, float) for value in arguments.values())):
                coordinates = [f'--{axis}={arguments[axis]}' for axis in 'xyz']
                receipt = self.invoke('go-to', '--run', self.run, *coordinates, timeout=timeout)
                return tool_result(receipt, not receipt.get('started'))
            if name == 'gather_log' and arguments == {}:
                receipt = self.invoke('gather-log', '--run', self.run, timeout=timeout)
                return tool_result(receipt, not receipt.get('started'))
            if (name == 'gather_log' and isinstance(arguments, dict) and set(arguments) == {'intent'}
                    and type(arguments['intent']) is int and 0 < arguments['intent'] <= 2**31 - 1):
                receipt = self.invoke('gather-log', '--run', self.run, '--intent', str(arguments['intent']), timeout=timeout)
                return tool_result(receipt, not receipt.get('started'))
        return tool_result({'reason': 'This tool or argument is unavailable in the private Bedrock session.'}, True)
