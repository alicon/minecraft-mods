import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import budget


class BudgetTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.TemporaryDirectory()
        self.env = mock.patch.dict(os.environ, {'MUSHROOM_QA_HOME': self.home.name, 'MUSHROOM_WATCH_DAILY_USD': '1'})
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.home.cleanup()

    def test_review_reservation_survives_restart_and_only_charges_one_external_call(self):
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda n: budget.reserve_review('ab' * 32, str(n)), range(8)))
        self.assertEqual(results.count('reserved'), 1)
        self.assertEqual(results.count('repeat'), 7)
        self.assertEqual(budget.reserve_review('ab' * 32, 'new'), 'repeat')
        day = json.loads(budget.ledger().read_text())
        self.assertEqual(day['calls']['review'], 1)
        self.assertEqual(day['usd'], 0)
        self.assertEqual(budget.reserve_review('ab' * 32, str(results.index('reserved'))), 'reserved')
        day['usd'] = 1
        budget.ledger().write_text(json.dumps(day))
        self.assertEqual(budget.reserve_review('cd' * 32, 'x'), 'budget')
        budget.ledger().unlink()
        self.assertEqual(budget.reserve_review('cd' * 32, 'x'), 'reserved')
        self.assertEqual(budget.reserve_review('ab' * 32, 'new'), 'repeat')

    def test_costs_cached_and_uncached_input_and_output(self):
        usage = {'prompt_tokens': 1_000_000, 'prompt_tokens_details': {'cached_tokens': 400_000},
                 'completion_tokens': 100_000}
        self.assertAlmostEqual(budget.cost('gpt-5-mini', usage), 0.6 * 0.25 + 0.4 * 0.025 + 0.1 * 2.0)
        self.assertGreater(budget.cost('gpt-5', usage), budget.cost('gpt-5-mini', usage))

    def test_at_the_cap_only_looks_continue_then_everything_stops(self):
        self.assertTrue(budget.allows('drive'))
        budget.record('gpt-5', 'drive', {'prompt_tokens': 800_000})  # $1.00
        self.assertFalse(budget.allows('drive'))
        self.assertFalse(budget.allows('deep'))
        self.assertTrue(budget.allows('look'))
        budget.record('gpt-5', 'drive', {'prompt_tokens': 200_000})  # $1.25 total
        self.assertFalse(budget.allows('look'))

    def test_saved_limit_updates_running_watcher_without_restarting(self):
        home = Path(self.home.name)
        budget.record('gpt-5', 'drive', {'prompt_tokens': 800_000})
        self.assertFalse(budget.allows('drive'))
        budget.watch_spend.set_limit(home, 2.50)
        self.assertTrue(budget.allows('drive'))
        budget.watch_spend.set_limit(home, 0)
        self.assertFalse(budget.allows('look'))

    def test_call_refuses_before_spending(self):
        budget.record('gpt-5', 'drive', {'prompt_tokens': 2_000_000})
        with mock.patch('urllib.request.urlopen') as post:
            with self.assertRaises(budget.OverBudget):
                budget.call({'model': 'gpt-5'}, 'key', 5, 'look')
            post.assert_not_called()

    def fake_codex(self, answer):
        script = os.path.join(self.home.name, 'codex')
        with open(script, 'w') as handle:
            handle.write('#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; [ "$1" = -i ] && echo "$2" >> '
                         f'{self.home.name}/images; shift; done\ncat > {self.home.name}/prompt\n'
                         f"printf '%s' '{answer}' > \"$out\"\n")
        os.chmod(script, 0o755)
        return mock.patch.object(budget, 'CODEX', script)

    def test_slow_calls_go_through_codex_and_cost_nothing(self):
        body = {'model': 'gpt-5', 'response_format': {'type': 'json_object'}, 'messages': [{'role': 'user', 'content': [
            {'type': 'text', 'text': 'plan please'},
            {'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,iVBORw0KGgo='}}]}]}
        budget.record('gpt-5', 'drive', {'prompt_tokens': 2_000_000})  # far over today's cap
        with self.fake_codex('{"plan": "dig up"}'), mock.patch('urllib.request.urlopen') as post:
            reply = budget.call(body, 'key', 5, 'deep')
            post.assert_not_called()
        self.assertEqual(reply['choices'][0]['message']['content'], '{"plan": "dig up"}')
        with open(os.path.join(self.home.name, 'prompt')) as prompt:
            self.assertIn('plan please', prompt.read())
        with open(os.path.join(self.home.name, 'images')) as images:
            self.assertEqual(len(images.read().split()), 1)
        self.assertEqual(budget.spent(), 2.5)

    def test_codex_skill_calls_become_tool_calls(self):
        body = {'model': 'gpt-5', 'messages': [{'role': 'user', 'content': 'stuck'}],
                'tools': [{'type': 'function', 'function': {'name': 'dig', 'parameters': {}}}]}
        with self.fake_codex('{"why": "wall", "skill_calls": [{"name": "dig", "arguments": {"dir": "up"}}]}'):
            message = budget.call(body, 'key', 5, 'deep')['choices'][0]['message']
        self.assertEqual(message['tool_calls'][0]['function']['name'], 'dig')
        self.assertEqual(message['content'], '{"why": "wall"}')

    def test_fast_calls_still_use_the_api(self):
        reply = mock.MagicMock()
        reply.__enter__.return_value.read.return_value = b'{"choices": [], "usage": {}}'
        with self.fake_codex('{}'), mock.patch('urllib.request.urlopen', return_value=reply) as post:
            budget.call({'model': 'gpt-5-mini'}, 'key', 5, 'look')
            post.assert_called_once()

    def test_replacement_look_uses_supported_effort_and_prices(self):
        reply = mock.MagicMock()
        reply.__enter__.return_value.read.return_value = b'{"choices": [], "usage": {"prompt_tokens": 1000}}'
        body = {'model': budget.FAST_MODEL, 'reasoning_effort': 'minimal'}
        with mock.patch('urllib.request.urlopen', return_value=reply) as post:
            budget.call(body, 'key', 5, 'look')
        self.assertEqual(json.loads(post.call_args.args[0].data),
                         {'model': 'gpt-5.4-mini', 'reasoning_effort': 'none'})
        self.assertEqual(body['reasoning_effort'], 'minimal')
        self.assertAlmostEqual(budget.spent(), 0.00075)
        self.assertEqual(budget.prices(budget.SLOW_MODEL), (2.50, 0.25, 15.00))

    def test_only_the_newest_screenshot_is_resent(self):
        shot = {'type': 'image_url', 'image_url': {'url': 'data:x'}}
        messages = [{'role': 'system', 'content': 's'},
                    {'role': 'user', 'content': [{'type': 'text', 'text': 'a'}, shot]},
                    {'role': 'assistant', 'content': 'ok'},
                    {'role': 'user', 'content': [{'type': 'text', 'text': 'b'}, shot]}]
        trimmed = budget.only_latest_screens(messages)
        self.assertNotIn(shot, trimmed[1]['content'])
        self.assertIn(shot, trimmed[3]['content'])
        self.assertIn(shot, messages[1]['content'])  # the original history is untouched

    def fake_agy(self, answer):
        script = os.path.join(self.home.name, 'agy')
        payload = json.dumps({'conversation_id': 'c1', 'status': 'SUCCESS', 'response': answer})
        with open(script, 'w') as handle:
            handle.write(f"#!/bin/sh\ncat > {self.home.name}/agy-prompt\ncat <<'EOF'\n{payload}\nEOF\n")
        os.chmod(script, 0o755)
        return mock.patch.object(budget, 'AGY', script)

    def test_agy_handles_slow_and_fast_calls_at_zero_api_cost(self):
        body = {'model': 'gpt-5', 'response_format': {'type': 'json_object'}, 'messages': [{'role': 'user', 'content': [
            {'type': 'text', 'text': 'plan please'},
            {'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,iVBORw0KGgo='}}]}],
            'tools': [{'type': 'function', 'function': {'name': 'dig', 'parameters': {}}}]}
        with open(os.path.join(self.home.name, 'inference.json'), 'w') as handle:
            json.dump({'harness': 'agy'}, handle)
        with self.fake_agy('{"why": "wall", "skill_calls": [{"name": "dig", "arguments": {"dir": "up"}}]}'), \
                mock.patch('urllib.request.urlopen') as post:
            reply = budget.call(body, '', 5, 'deep')
            post.assert_not_called()
        self.assertEqual(reply['model'], 'agy')
        self.assertEqual(reply['choices'][0]['message']['tool_calls'][0]['function']['name'], 'dig')
        self.assertEqual(budget.spent(), 0.0)
        with open(os.path.join(self.home.name, 'agy-prompt')) as handle:
            prompt = handle.read()
            self.assertIn('plan please', prompt)
            self.assertIn('frame-0.png', prompt)

        with mock.patch.dict(os.environ, {'MUSHROOM_WATCH_VIA': 'agy'}), \
                self.fake_agy('{"line": "looking"}'), mock.patch('urllib.request.urlopen') as post:
            fast = budget.call({'model': 'gpt-5-mini', 'messages': [{'role': 'user', 'content': 'look'}]}, '', 5, 'look')
            post.assert_not_called()
        self.assertEqual(fast['model'], 'agy')
        self.assertEqual(fast['choices'][0]['message']['content'], '{"line": "looking"}')


if __name__ == '__main__':
    unittest.main()
