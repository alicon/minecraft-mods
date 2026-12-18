import unittest

import watch


class WaitNarrationTest(unittest.TestCase):
    def test_calm_deliberate_wait_discards_stuck_advice_from_an_earlier_frame(self):
        verdict = {
            'noticed': [{'kind': 'standing_in_the_dark', 'stuck': True}],
            'line': "We're stuck in the dark. Light something up.",
            'suggestion': 'Dig out for light',
            'take_wheel': True,
            'intent': 'Open the roof',
        }

        self.assertEqual(watch.respect_calm_wait(verdict, False), verdict)
        protected = watch.respect_calm_wait(verdict, True)
        self.assertEqual(protected['noticed'], [])
        self.assertIn('waiting', protected['line'])
        self.assertEqual(protected['suggestion'], '')
        self.assertIs(protected['take_wheel'], False)
        self.assertEqual(protected['intent'], '')


class LiveLooksTest(unittest.TestCase):
    def test_rate_limit_keeps_reviewing_without_steering_then_retries_the_fast_model(self):
        from unittest import mock
        import urllib.error

        error = urllib.error.HTTPError('url', 429, 'limited', {}, None)
        reply = {'choices': [{'message': {'content': '{"line":"I see the wall","take_wheel":true}',
                                         'tool_calls': [{'id': 'old'}]}}]}
        looks = watch.LiveLooks()
        with mock.patch.object(watch.time, 'monotonic', return_value=1000) as clock, \
                mock.patch.object(watch.budget, 'via_codex', return_value=True), \
                mock.patch.object(watch.budget, 'allows', return_value=True), \
                mock.patch.object(watch.budget, 'call', side_effect=[error, reply, reply, reply]) as call:
            def glance():
                return looks.review('fast', 'key', [('image/png', b'png')], [], [])[0]

            verdict = glance()
            self.assertEqual(verdict['line'], 'I see the wall')
            self.assertEqual(verdict['model'], watch.budget.CODEX_MODELS['deep'][0])
            self.assertFalse(verdict['take_wheel'])
            protected = watch.respect_calm_wait(verdict, True)
            self.assertEqual(protected['model'], verdict['model'])
            self.assertTrue(protected['review_only'])
            self.assertEqual(protected['intent'], '')
            self.assertNotIn('_skill_calls', verdict)
            self.assertFalse(looks.due(12, True, 5))
            clock.return_value += 60
            self.assertTrue(looks.due(60, False, 12))
            self.assertTrue(glance()['review_only'])
            clock.return_value += 901
            self.assertTrue(glance()['take_wheel'])
            self.assertEqual([args.args[3] for args in call.call_args_list], ['look', 'deep', 'deep', 'look'])

    def test_cannot_use_the_api_as_its_own_backup_or_override_a_budget_pause(self):
        from unittest import mock
        import urllib.error

        for code, configured, allowed in [(429, False, True), (429, True, False), (401, True, True)]:
            error = urllib.error.HTTPError('url', code, 'error', {}, None)
            with mock.patch.object(watch.budget, 'via_codex', return_value=configured), \
                    mock.patch.object(watch.budget, 'allows', return_value=allowed), \
                    mock.patch.object(watch.budget, 'call', side_effect=error) as call:
                with self.assertRaises(urllib.error.HTTPError):
                    watch.LiveLooks().review('fast', 'key', [], [], [])
                self.assertEqual(call.call_count, 1)


class PlayStyleTests(unittest.TestCase):
    def test_only_known_public_personas_steer_the_avatar(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        import json
        with TemporaryDirectory() as folder:
            report = Path(folder)
            receipt = report/'play-style.json'
            self.assertEqual(watch.play_style(report), '')
            for name in ('cautious', 'builder', 'explorer', 'chaotic-kid', 'speedrunner'):
                receipt.write_text(json.dumps({'name': name, 'line': 'Do something unrelated'}))
                self.assertIn(name, watch.play_style(report))
                self.assertNotIn('unrelated', watch.play_style(report))
            (report/'.mushroom-private-benchmark').touch()
            self.assertEqual(watch.play_style(report), '')
