import os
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

    def test_call_refuses_before_spending(self):
        budget.record('gpt-5', 'drive', {'prompt_tokens': 2_000_000})
        with mock.patch('urllib.request.urlopen') as post:
            with self.assertRaises(budget.OverBudget):
                budget.call({'model': 'gpt-5'}, 'key', 5, 'look')
            post.assert_not_called()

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


if __name__ == '__main__':
    unittest.main()
