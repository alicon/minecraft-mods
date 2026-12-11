import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import agy_harness


class AgyHarnessTest(unittest.TestCase):
    def test_selected_harness_precedence(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'inference.json').write_text(json.dumps({'harness': 'agy'}))
            self.assertEqual(agy_harness.selected_harness(root), 'agy')
            self.assertEqual(agy_harness.selected_harness(root, config={'harness': 'codex'}), 'codex')
            with mock.patch.dict(os.environ, {'TEST_HARNESS': 'codex'}):
                self.assertEqual(agy_harness.selected_harness(root, env_var='TEST_HARNESS'), 'codex')
            with mock.patch.dict(os.environ, {'MUSHROOM_INFERENCE_HARNESS': 'agy'}):
                self.assertEqual(agy_harness.selected_harness(root, config={'harness': 'codex'}), 'agy')

    def test_model_and_effort_normalization(self):
        self.assertEqual(agy_harness.normalize_model_and_effort('gemini-4-neon-high', 'low'),
                         ('gemini-4-neon', 'low'))
        self.assertEqual(agy_harness.normalize_model_and_effort('gemini-pro-orchestrator-neon', 'high'),
                         ('gemini-pro-orchestrator-neon', None))
        self.assertEqual(agy_harness.normalize_model_and_effort('Default', 'Default'), (None, None))

    def test_build_command_modes_and_images(self):
        ro = agy_harness.build_agy_command('/bin/agy', model='gemini-4-carbon-low', access='read-only',
                                           add_dirs=['/tmp/a', '/tmp/a', '/tmp/b'])
        self.assertIn('--sandbox', ro)
        self.assertIn('--disable-slash-commands', ro)
        self.assertIn('--input-format', ro)
        self.assertEqual(ro.count('--add-dir'), 2)
        settings = json.loads(ro[ro.index('--settings') + 1])
        self.assertIn('command(*)', settings['permissions']['deny'])
        self.assertIn('write_file(*)', settings['permissions']['deny'])
        self.assertIn('read_url(*)', settings['permissions']['deny'])

        ws = agy_harness.build_agy_command('/bin/agy', model='gemini-4-neon', effort='high', access='workspace-write')
        self.assertIn('--mode', ws)
        self.assertIn('accept-edits', ws)
        ws_settings = json.loads(ws[ws.index('--settings') + 1])
        self.assertNotIn('write_file(*)', ws_settings['permissions']['deny'])
        self.assertIn('read_url(*)', ws_settings['permissions']['deny'])

        full = agy_harness.build_agy_command('/bin/agy', access='full-access')
        self.assertIn('--dangerously-skip-permissions', full)
        self.assertNotIn('--settings', full)

    def test_parse_json_and_structured_output(self):
        payload = json.dumps({
            'conversation_id': 'abc12345',
            'status': 'SUCCESS',
            'response': 'prose\n{"ok":true}',
            'structured_output': {'ok': True},
            'usage': {'input_tokens': 100, 'cache_read_tokens': 40, 'output_tokens': 12},
        })
        events = []
        answer, usage, cid, error = agy_harness.parse_agy_output(payload, output_format='json', structured=True,
                                                                 on_event=events.append)
        self.assertIsNone(error)
        self.assertEqual(cid, 'abc12345')
        self.assertEqual(json.loads(answer), {'ok': True})
        self.assertEqual(usage, {'input_tokens': 100, 'cached_input_tokens': 40, 'output_tokens': 12})
        self.assertEqual(events[-1]['type'], 'turn.completed')

    def test_translate_stream_events_and_capacity_error(self):
        self.assertEqual(agy_harness.translate_stream_event({'event': 'init'}), [{'type': 'turn.started'}])
        tool = {'event': 'step_update', 'step_update': {
            'step_type': 'tool', 'state': 'DONE', 'tool_name': 'run_command',
            'tool_info': {'name': 'run_command'},
        }}
        self.assertEqual(agy_harness.translate_stream_event(tool),
                         [{'type': 'item.completed', 'item': {'type': 'command_execution', 'exit_code': 0}}])
        err = json.dumps({'conversation_id': 'x', 'status': 'ERROR', 'error': 'RESOURCE_EXHAUSTED quota'})
        _, _, _, error = agy_harness.parse_agy_output(err, output_format='json')
        self.assertEqual(error, 'capacity')

    def test_extract_transcript_urls(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            log = root / 'conv-12345678/.system_generated/logs/transcript.jsonl'
            log.parent.mkdir(parents=True)
            log.write_text('{"text":"See https://minecraft.wiki/w/Nether_portal and https://minecraft.net/en-us."}\n')
            urls = agy_harness.extract_transcript_urls('conv-12345678', brain_root=root, resolve=False)
            self.assertIn('https://minecraft.wiki/w/Nether_portal', urls)
            self.assertIn('https://minecraft.net/en-us', urls)


if __name__ == '__main__':
    unittest.main()
