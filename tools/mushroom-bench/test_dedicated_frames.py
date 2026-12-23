"""Exercise recording on public, disposable Java starts, separate from gameplay results."""
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import json
from unittest.mock import patch

import verify_launch_frames as probe


class DedicatedFrames(unittest.TestCase):
    def test_treeless_coast_requires_a_natural_stone_pass_and_reopen(self):
        # raUEJ2 and M76mdQ both ended on a searched island with no starter wood.
        mode = 'treeless-coast'
        segment, case, visible = probe.scenario(Path('.'), 'linux', mode)
        self.assertTrue(visible)
        self.assertNotIn(mode, probe.MODES)
        self.assertEqual(case, ('seed-3014697072908130049', 3014697072908130049, None))
        self.assertEqual(segment['id'], 'S1-stone')
        self.assertEqual(segment['start'], {'kind': 'fresh', 'origin': 'natural', 'seeds': [case[1]]})
        self.assertNotIn('held_out', segment)
        self.assertEqual(segment['work_type'], 'exploration')
        self.assertTrue(segment['companion_required'])
        self.assertIn('Expedition Survival stone reopened: dog=', segment['pass']['native_markers'])
        self.assertEqual(segment['environment']['MUSHROOM_EXPEDITION_POLICY'], 'rules')
        self.assertEqual(segment['environment']['MUSHROOM_DEEP_DIVE'], '1')
        self.assertFalse(probe.probe_passed(mode, dict(frame='pass', trial_outcome='fail-bot')))
        self.assertFalse(probe.probe_passed(mode, dict(frame='fail', trial_outcome='pass')))
        self.assertTrue(probe.probe_passed(mode, dict(frame='pass', trial_outcome='pass')))

    def test_defense_variants_and_equipment_are_visible_and_do_not_use_a_save(self):
        for name in ('shelter', 'equipment', 'defense', 'evade', 'quarry-tools', 'eye-route',
                     'scouted-trail', 'ender-supplies', 'end-kit', 'quarry-iron'):
            segment, case, visible = probe.scenario(Path('.'), 'linux', name + '-recording', 'a' * 40)
            self.assertTrue(visible)
            self.assertEqual(case, ('seed-14721', 14721, None))
            self.assertEqual(segment['start']['origin'], 'assisted')
            self.assertEqual(segment['work_type'], 'exploration')
            self.assertEqual(segment['stage'], 'defense' if name == 'evade' else name)
            env = segment['environment']
            self.assertEqual('MUSHROOM_EXPEDITION_DEFENSE_CREEPER_EVADE' in env, name == 'evade')
            self.assertEqual(env['MUSHROOM_DEEP_DIVE'], '1')

    def test_scouted_trail_replays_the_same_route_on_both_hosts(self):
        for host in ('mac', 'linux'):
            segment, case, _ = probe.scenario(Path('.'), host, 'scouted-trail-recording')
            plan = json.loads(segment['environment']['MUSHROOM_EXPEDITION_TRAIL'])
            self.assertEqual(plan['seed'], str(case[1]))
            self.assertEqual(plan['care'], 'meal')
            self.assertEqual([leg['kind'] for leg in plan['route']], ['bridge', 'steps', 'turn'])

    def test_field_sleep_replays_the_unrecorded_start(self):
        segment, case, visible = probe.scenario(Path('.'), 'linux', 'sleep-recording', 'a' * 40)
        self.assertTrue(visible)
        self.assertEqual(case[1], -7512993306311704879)
        self.assertEqual(segment['stage'], 'field-sleep')
        self.assertEqual(segment['environment']['MUSHROOM_DEEP_DIVE_PERIOD'], '0.5')

    def test_garden_requires_native_harvest_before_the_original_sleep_check(self):
        segment, case, visible = probe.scenario(Path('.'), 'linux', 'garden-recording', 'a' * 40)
        self.assertTrue(visible)
        self.assertEqual(case[1], -7512993306311704879)
        self.assertEqual(segment['stage'], 'field-sleep')
        self.assertEqual(segment['work_type'], 'exploration')
        self.assertEqual(segment['environment']['MUSHROOM_EXPEDITION_FIELD_GARDEN'], '1')
        self.assertEqual(segment['environment']['MUSHROOM_DEEP_DIVE_PERIOD'], '0.5')
        self.assertIn('Expedition native garden passed:', segment['pass']['native_markers'])
        self.assertIn('Expedition native field sleep passed:', segment['pass']['native_markers'])
        ordinary, *_ = probe.scenario(Path('.'), 'linux', 'sleep-recording', 'a' * 40)
        self.assertNotIn('MUSHROOM_EXPEDITION_FIELD_GARDEN', ordinary['environment'])
        self.assertNotIn('Expedition native garden passed:', ordinary['pass']['native_markers'])

    def run_equipment(self, outcome, check):
        with TemporaryDirectory() as tmp:
            home = Path(tmp)
            with patch.multiple(probe, installed_walk_profile=lambda *_: {}, native_bridge=lambda *_: None,
                                prepare_linux_revisions=lambda *_: None, production_pin=lambda *_: 'main',
                                snapshot=lambda *_: ('archive', 'digest'), read_json=lambda *_: {},
                                request_work=lambda *_: nullcontext(), admit_workers=lambda *_, **kw: [(1, nullcontext())],
                                check_frame=check), patch.object(probe, 'launch_linux_trial') as launch:
                launch.return_value = {'report': str(home / 'linux-equipment-recording/report'), 'outcome': outcome}
                results = probe.run_lane(home, home, 'linux', 'a' * 40, ['equipment-recording'])
                return results['equipment-recording'], launch.call_args.args[2]

    def test_linux_uses_bridge_from_prepared_runtime_not_the_mac_cache(self):
        _, bridge = self.run_equipment('pass', lambda *_: None)
        self.assertIsNone(bridge)

    def test_report_the_native_result_even_if_recording_fails(self):
        def missed(*_):
            raise ValueError('Missing second frame')

        result, _ = self.run_equipment('fail-harness', missed)
        self.assertEqual(result['frame'], 'fail')
        self.assertIn('Missing second frame', result['error'])
        self.assertEqual(result['trial_outcome'], 'fail-harness')
        self.assertEqual(Path(result['report']).name, 'report')

    def test_a_recorded_loss_displays_both_results(self):
        with patch('builtins.print') as output:
            result, _ = self.run_equipment('fail-bot', lambda *_: None)
        self.assertTrue(probe.probe_passed('equipment-recording', result))
        output.assert_called_with('linux', 'equipment-recording', 'frame=pass', 'trial=fail-bot', flush=True)
