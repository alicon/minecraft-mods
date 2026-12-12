import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import steward

LANE = 'Switch · Bedrock'


def result(home, index, at, status, reason='', scenario='causeway', seed=None, revision=None):
    folder = home / 'switch-evidence' / f'run-{index}{f"-s{seed}" if seed else ""}'
    folder.mkdir(parents=True)
    (folder / 'lane-result.json').write_text(json.dumps({
        'run': folder.name, 'status': status, 'reason': reason, 'scenario_id': scenario, 'revision': revision,
        'finished_utc': steward.datetime.fromtimestamp(at, steward.timezone.utc).isoformat()}))


class RuleTests(unittest.TestCase):
    def setUp(self):
        self.folder = TemporaryDirectory()
        self.home = Path(self.folder.name)
        (self.home / 'meta-supervisor').mkdir()
        (self.home / 'switch-supervisor/source').mkdir(parents=True)
        (self.home / 'switch-supervisor/source/lane.py').write_text('v1')
        self.now = steward.time.time()

    def tearDown(self):
        self.folder.cleanup()

    def verdict(self):
        return steward.loop_verdict(steward.runs(self.home, LANE, self.now - steward.HISTORY), self.now)

    def test_github_uses_the_installed_cli_without_an_interactive_checkout(self):
        gh = self.home / 'hourly-review/gh'
        gh.parent.mkdir()
        gh.touch()
        with patch.object(steward.subprocess, 'run') as run:
            run.return_value.stdout = 'fake-test-token\n'
            client = steward.GitHub(self.home)
        run.assert_called_once_with([gh, 'auth', 'token', '--hostname', 'github.com'],
                                    stdin=steward.subprocess.DEVNULL, capture_output=True,
                                    text=True, check=True, timeout=15)
        self.assertEqual(client.token, 'fake-test-token')

    def test_the_same_block_over_and_over_is_a_loop_whatever_the_scenario_or_run_id(self):
        for i in range(6):
            result(self.home, i, self.now - 3000 + i * 300, 'blocked',
                   f'HDMI did not show a screen. See run-2026120{i}T0{i}1122Z/log', scenario=['a', 'b'][i % 2])
        self.assertEqual(self.verdict()['runs'], 5)

    def test_slow_loops_count_too(self):
        for i in range(5):
            result(self.home, i, self.now - 5 * 3600 + i * 3600, 'blocked', 'HDMI did not show a screen')
        self.assertIsNotNone(self.verdict())

    def test_new_seeds_and_new_failures_are_information(self):
        for i in range(6):
            result(self.home, i, self.now - 3000 + i * 300, 'passed', scenario='feed', seed=1000 + i)
        self.assertIsNone(self.verdict())

    def test_an_unseeded_filler_pass_repeats_itself(self):
        for i in range(6):
            result(self.home, i, self.now - 3000 + i * 300, 'passed', 'moved and saved', scenario='local')
        self.assertIsNotNone(self.verdict())

    def test_too_few_or_too_quick_is_not_yet_a_loop(self):
        for i in range(4):
            result(self.home, i, self.now - 200 + i * 40, 'blocked', 'same')
        self.assertIsNone(self.verdict())

    def test_held_runs_are_ignored(self):
        for i in range(6):
            result(self.home, i, self.now - 3000 + i * 300, 'held', 'The operator requested the rig.')
        self.assertIsNone(self.verdict())


class ActionTests(RuleTests):
    def loop(self, start=0):
        for i in range(start, start + 6):
            result(self.home, i, self.now - 3000 + (i - start) * 300, 'blocked', 'same block')

    def test_repeats_only_pause_the_installed_release(self):
        # This assertion is exactly on the 900 s boundary. Match the receipt clock precision.
        self.now = int(self.now)
        releases = self.home / 'releases'
        releases.mkdir()
        cutover = steward.datetime.fromtimestamp(self.now - 600, steward.timezone.utc).isoformat()
        (releases / steward.PRODUCTION_PINS[LANE]).write_text(json.dumps({'revision': 'current', 'at': cutover}))
        result(self.home, 0, self.now - 4000, 'passed', revision='previous')
        for i in range(1, 5):
            result(self.home, i, self.now - 3000 + i * 400, 'blocked', 'same block', revision='previous')
        result(self.home, 5, self.now - 400, 'passed', revision='current')
        result(self.home, 6, self.now - 300, 'blocked', 'same block', revision='previous')
        pause = self.home / 'switch-supervisor/paused'
        with patch.object(sys, 'argv', ['steward', '--qa-home', str(self.home), '--dry-run']), \
                patch('builtins.print') as output:
            self.assertEqual(steward.main(), 0)
            output.assert_any_call(LANE, 'null')
        steward.step(self.home, self.now, log=lambda _: None)
        self.assertFalse(pause.exists())

        for i in range(4):
            result(self.home, 7 + i, self.now - 300 + i * 70, 'passed', revision='current')
        state = steward.step(self.home, self.now + 600, log=lambda _: None)
        self.assertTrue(pause.exists())
        self.assertEqual(state['lanes'][LANE]['verdict']['runs'], 4)

    def test_pauses_then_relaunches_on_a_code_change_and_only_its_own_pause(self):
        self.loop()
        steward.step(self.home, self.now, log=lambda _: None)
        pause = self.home / 'switch-supervisor/paused'
        self.assertTrue(pause.read_text().startswith(steward.OWNER))
        steward.step(self.home, self.now + 300, log=lambda _: None)
        self.assertTrue(pause.exists())  # nothing changed: stays paused
        (self.home / 'switch-supervisor/source/lane.py').write_text('v2')
        steward.step(self.home, self.now + 600, log=lambda _: None)
        self.assertFalse(pause.exists())
        steward.step(self.home, self.now + 900, log=lambda _: None)
        self.assertFalse(pause.exists())  # old repeats don't count against the relaunch

    def test_leaves_an_owner_pause_alone(self):
        self.loop()
        pause = self.home / 'switch-supervisor/paused'
        pause.write_text('Paused by the owner')
        steward.step(self.home, self.now, log=lambda _: None)
        (self.home / 'switch-supervisor/source/lane.py').write_text('v2')
        result(self.home, 6, self.now + 60, 'passed', seed=12345)
        steward.step(self.home, self.now + 300, log=lambda _: None)
        self.assertEqual(pause.read_text(), 'Paused by the owner')

    def test_resumes_when_an_in_flight_run_finishes_with_new_evidence(self):
        self.loop()
        steward.step(self.home, self.now, log=lambda _: None)
        pause = self.home / 'switch-supervisor/paused'
        self.assertTrue(pause.exists())

        result(self.home, 6, self.now + 30, 'blocked', 'same block')
        steward.step(self.home, self.now + 60, log=lambda _: None)
        self.assertTrue(pause.exists())

        result(self.home, 7, self.now + 90, 'passed', seed=12345)
        state = steward.step(self.home, self.now + 120, log=lambda _: None)
        self.assertFalse(pause.exists())
        self.assertEqual(state['lanes'][LANE]['resumed_because'], 'new evidence after pause')

    def test_writes_a_heartbeat(self):
        steward.step(self.home, self.now, log=lambda _: None)
        self.assertIn('observed_at', json.loads((self.home / 'meta-supervisor/steward.json').read_text()))

    def test_pause_notice_can_resume_the_desktop_chief_without_codex_on_path(self):
        self.loop()
        verdict = self.verdict()
        state = {'lanes': {LANE: {'issue': 123}}}
        with patch.object(steward.shutil, 'which', return_value=None), \
                patch.object(steward.subprocess, 'run') as run:
            steward.report(None, LANE, verdict, state, 'chief-thread')
        command = run.call_args.args[0]
        self.assertTrue(command[0].endswith('/CodexCLI.app/Contents/MacOS/codex'))
        self.assertEqual(command[1:4], ['queue', '--thread', 'chief-thread'])
        self.assertEqual(command[-1], '--resume')

    def test_paused_and_empty_lanes_do_not_send_a_review(self):
        result(self.home, 1, self.now - 60, 'passed')
        (self.home / 'switch-supervisor/paused').write_text('Paused by the owner')
        state = {'last_review': [{'lane': LANE, 'what': 'previous review'}]}
        # An empty watcher install will raise an import error if review reaches it.
        watcher = self.home / 'releases/watcher-test/source/tools/mushroom-watcher'
        watcher.mkdir(parents=True)
        steward.review(self.home, self.now, state, github=None)
        self.assertEqual(state['reviewed_at'], self.now)
        self.assertEqual(state['last_review'], [])

    def test_hourly_review_only_files_findings_citing_eligible_receipts(self):
        releases = self.home / 'releases'
        (releases / 'watcher-test/source/tools/mushroom-watcher').mkdir(parents=True)

        def moment(seconds):
            return steward.datetime.fromtimestamp(self.now + seconds, steward.timezone.utc).isoformat()

        (releases / 'production-mac-bedrock.json').write_text(json.dumps({'revision': 'current', 'at': moment(-600)}))
        lane = 'Mac · Bedrock'
        for run, finished, revision in (
            ('before-cutover', -900, 'previous'), ('late-old-run', -300, 'previous'),
            ('current-run', -120, 'current'),
        ):
            folder = self.home / 'mac-bedrock/evidence' / run
            folder.mkdir(parents=True)
            (folder / 'mac-bedrock-result.json').write_text(json.dumps({
                'run': run, 'revision': revision, 'observed_at': moment(finished),
                'status': 'blocked', 'reason': f'Observed {run}',
            }))
        anomalies = [
            dict(lane=lane, run=run, severity='high', what='Anomaly', why_it_matters='Evidence required')
            for run in ('before-cutover', 'late-old-run', 'missing-run', 'current-run', 'current-run')
        ]
        reply = {'choices': [{'message': {'content': json.dumps({'anomalies': anomalies})}}]}
        budget = SimpleNamespace(via_agy=lambda _: False, via_codex=lambda _: False, call=Mock(return_value=reply))
        github = Mock()
        with patch.dict(sys.modules, {'budget': budget, 'watch': SimpleNamespace(api_key=Mock())}):
            steward.review(self.home, self.now, {}, github, log=lambda _: None)
        prompt = budget.call.call_args.args[0]['messages'][0]['content'][0]['text']
        self.assertIn('current-run', prompt)
        self.assertNotIn('before-cutover', prompt)
        self.assertNotIn('late-old-run', prompt)
        github.call.assert_called_once()
        body = github.call.call_args.args[1]['body']
        self.assertIn('mac-bedrock/evidence/current-run/mac-bedrock-result.json', body)
        self.assertIn('Recorded outcome: **blocked**', body)


if __name__ == '__main__':
    unittest.main()
