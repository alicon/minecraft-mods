import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import budget
import watch
import wheel
from practice_sampling import Practice

class DrawTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in ('via_codex', 'via_agy'):
            mock = patch.object(budget, name, return_value=False)
            mock.start()
            self.addCleanup(mock.stop)

    def test_replay_on_the_same_candidates_uses_one_call_per_decision(self):
        proposals = [dict(viable=i != 1, intent=route, line='Onward', diagnosis='cliff',
                          plan=['check footing', route, 'regroup']) for i, route in enumerate(['west','drop','east'])]
        def play(seed, name):
            folder = self.root / name
            folder.mkdir()
            sampler = Practice(folder, seed)
            reply = dict(choices=[dict(message=dict(content=json.dumps(dict(candidates=proposals))))])
            with patch.object(budget, 'call', return_value=reply) as call:
                plans = [watch.think_deep(budget.SLOW_MODEL, '', [], folder, [], sampler=sampler)['intent']
                         for _ in range(12)]
                self.assertEqual(call.call_count, 12)
                self.assertEqual(set(plans), {'east','west'})
                self.assertIn('candidates', str(call.call_args.args[0]))
            return [json.loads(line) for line in (folder/'avatar-draws.jsonl').read_text().splitlines()]
        rows = play(471, 'a')
        self.assertEqual(rows, play(471, 'b'))
        self.assertNotEqual(rows, play(470, 'c'))
        self.assertEqual({r['model'] for r in rows}, {budget.FAST_MODEL,budget.SLOW_MODEL})
        self.assertEqual(len({r['temperature'] for r in rows}), 1)
        self.assertTrue(all(r['selected'] in (0,2) for r in rows))

    def test_look_drive_restart_and_budget_refusal(self):
        sampler = Practice(self.root, 123)
        with patch.object(budget, 'call', return_value={'choices':[{'message':{'content':'{}'}}]}) as call:
            watch.ask(budget.FAST_MODEL, '', [], [], [], sampler=sampler)
            self.assertIn('temperature', call.call_args.args[0])
            wheel.chat(budget.FAST_MODEL, '', [{'role':'system','content':'drive'}], [], sampler=sampler)
            call.side_effect = budget.OverBudget('paused')
            with self.assertRaises(budget.OverBudget):
                watch.ask(budget.FAST_MODEL, '', [], [], [], sampler=Practice(self.root,123))
            self.assertEqual(call.call_count,3)
        rows = [json.loads(line) for line in (self.root/'avatar-draws.jsonl').read_text().splitlines()]
        self.assertEqual([(r['role'],r['index']) for r in rows], [('look',0),('drive',0),('look',1)])
        self.assertEqual(rows[-1]['error'],'OverBudget')
        with self.assertRaises(ValueError):
            Practice(self.root,124)

    def test_private_and_invalid(self):
        with self.assertRaises(ValueError):
            Practice(self.root,-2)
        (self.root/'.mushroom-private-benchmark').touch()
        with self.assertRaises(ValueError):
            Practice(self.root,2)

    def test_subscription_tools_keep_their_backend_and_bypass_text_plan_selection(self):
        sampler = Practice(self.root, 471)
        message = {'tool_calls':[{'id':'123'}]}
        with patch.object(budget, 'via_codex', return_value=True), \
                patch.object(budget, 'codex_call', return_value=dict(model='codex', choices=[dict(message=message)])), \
                patch.object(budget, 'record') as record:
            result = watch.think_deep(budget.SLOW_MODEL, '', [], self.root, [], sampler=sampler)
            record.assert_called_once_with('codex','deep',{})
        self.assertEqual(result['_skill_calls'], message['tool_calls'])
        row = json.loads((self.root/'avatar-draws.jsonl').read_text())
        self.assertEqual(row['model'], budget.CODEX_MODELS['deep'][0])
        self.assertIsNone(row['temperature'])

    def test_replay_checks_seed_and_viable_selection_without_inference(self):
        from practice_sampling import replay
        sampler = Practice(self.root, 471)
        options = [dict(viable=i==2, intent='west', plan=['look','walk','stop']) for i in range(3)]
        response = {'choices':[{'message':{'content':json.dumps(dict(candidates=options))}}]}
        with patch.object(budget, 'call', return_value=response) as call:
            watch.think_deep(budget.SLOW_MODEL, '', [], self.root, [], sampler=sampler)
            row = json.loads((self.root/'avatar-draws.jsonl').read_text())
            self.assertEqual(replay(row)['intent'], 'west')
            for change in (dict(selected=0), dict(seed=23), dict(variant='unsafe')):
                with self.assertRaises(ValueError):
                    replay(dict(row, **change))
            self.assertEqual(call.call_count, 1)
