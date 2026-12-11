from pathlib import Path
import json
import tempfile
import unittest
from unittest.mock import patch

from control import ControlError
import qa_team
from server import live_lanes


class TeamTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)

    def test_proposal_retries_preserve_original_idea(self):
        idea = dict(id='test-idea', title='Return from the caves', goal='Bring supplies and the dog back',
                    capability='Stay and follow', assertion='The same dog rejoins', reference='https://www.minecraft.net/')
        first = qa_team.submit_idea(self.home, idea, 'test', now=100)
        self.assertEqual(qa_team.submit_idea(self.home, idea, 'test', now=101), first)
        with self.assertRaises(ControlError):
            qa_team.submit_idea(self.home, dict(idea, goal='Different task'), 'test', now=102)
        with self.assertRaises(ControlError):
            qa_team.submit_idea(self.home, dict(idea, id='invalid-source', reference='file:///test'), 'test', now=103)
        self.assertEqual(qa_team.scenario_browser(self.home, {'cases': []})['proposals'], [first])

    def test_tactical_guidance_is_role_scoped_and_expires(self):
        guidance = dict(id='focus-scout', agent='scenario-scout', prompt='Look for water crossings', duration_seconds=60)
        qa_team.steer(self.home, guidance, 'operator', now=100)
        self.assertEqual(qa_team.operator_context(self.home, 'scenario-scout', now=101),
                         [{'id': 'focus-scout', 'guidance': guidance['prompt']}])
        self.assertEqual(qa_team.operator_context(self.home, 'incident-reviewer', now=101), [])
        self.assertEqual(qa_team.operator_context(self.home, 'scenario-scout', now=160), [])
        self.assertNotIn('guidance', qa_team.agent_browser(self.home))
        with self.assertRaises(ControlError):
            qa_team.steer(self.home, dict(guidance, agent='coordinator', id='invalid-role'), 'operator', now=101)

    def test_agent_runtime_reports_exact_settings_and_provider_defaults(self):
        agents = {role['id']: role for role in qa_team.agent_browser(self.home)['agents']}
        self.assertEqual(agents['incident-reviewer']['runtime'],
                         {'harness': 'Codex CLI', 'model': 'gpt-6.2-astra', 'effort': 'high', 'scripted': False})
        self.assertIsNone(agents['scenario-scout']['runtime']['model'])
        self.assertTrue(agents['coordinator']['runtime']['scripted'])
        self.assertIsNone(agents['harness-repair']['runtime']['effort'])

    def test_scout_shows_observed_codex_defaults_and_selected_fallback(self):
        meta = self.home / 'meta-supervisor'
        meta.mkdir()
        (meta / 'providers.json').write_text(json.dumps({'codex': {'runtime': {'model': 'gpt-6.2-sol', 'effort': 'none'}}}))

        def scout_runtime():
            return next(agent['runtime'] for agent in qa_team.agent_browser(self.home)['agents']
                        if agent['id'] == 'scenario-scout')

        self.assertEqual(scout_runtime(), {'harness': 'Codex CLI', 'model': 'gpt-6.2-sol',
                                           'effort': 'none', 'scripted': False})
        (meta / 'scenario-scout.json').write_text(json.dumps({'provider': 'carbon'}))
        self.assertEqual(scout_runtime()['harness'], 'Antigravity CLI')

    def test_inference_json_reports_antigravity_runtimes_across_qa_team(self):
        (self.home / 'inference.json').write_text(json.dumps({'harness': 'agy', 'agy_model': 'gemini-4-neon', 'agy_effort': 'high'}))
        agents = {role['id']: role for role in qa_team.agent_browser(self.home)['agents']}
        self.assertEqual(agents['incident-reviewer']['runtime'],
                         {'harness': 'Antigravity CLI', 'model': 'gemini-4-neon', 'effort': 'high', 'scripted': False})
        self.assertEqual(agents['harness-repair']['runtime']['harness'], 'Antigravity CLI')
        self.assertEqual(agents['scenario-scout']['runtime']['harness'], 'Antigravity CLI')
        self.assertEqual(agents['strategy-researcher']['runtime']['harness'], 'Antigravity CLI web search')

    def test_delayed_telemetry_uses_coordinator_without_claiming_verified_play(self):
        lane = {'platform': 'Mac · Java', 'runs': [], 'observed': 15,
                'supervision': {'active': 4, 'starting': 1, 'state': 'capacity_limited'}}
        with patch('server.timeline_window', return_value={'now': 200, 'lanes': [lane]}), \
                patch('server.control_status', return_value={'runners': []}):
            report = live_lanes(None)['lanes'][0]
        self.assertEqual(report['label'], '4 active · 1 starting reported · telemetry delayed')
        self.assertEqual(report['counts']['running'], 0)
