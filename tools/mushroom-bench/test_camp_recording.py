import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import verify_launch_frames as probe


class CampRecording(unittest.TestCase):
    def test_replay_uses_original_seed_and_normal_camp_objective(self):
        segment, case, _ = probe.scenario(Path('.'), 'linux', 'camp-recording', 'a' * 40)
        self.assertEqual(case[1], 3220038464522891344)
        self.assertEqual(segment['stage'], 'camp-return')
        self.assertEqual(segment['work_type'], 'exploration')
        self.assertIn('Expedition native camp return and reserve passed:', segment['pass']['native_markers'])

    def test_only_count_a_mineshaft_notice_during_one_open_chest_visit(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            notice = root / 'scent-follow-notice'
            actions = root / 'actions.jsonl'

            def chest(second, window=1):
                return json.dumps(dict(at=f'2026-01-01T00:00:0{second}.000Z', action='get_container',
                                       observation=dict(open=True, title='Chest', containerId=window))) + '\n'

            actions.write_text(chest(1) + chest(3))
            self.assertFalse(probe.camp_interrupted(root))
            for millis, kind in [(500, 'mineshaft'), (4000, 'mineshaft'), (2000, 'igloo')]:
                notice.write_text(f'176722560{millis:04}\nstructure.mushroom_yorkie.{kind}')
                self.assertFalse(probe.camp_interrupted(root))
            notice.write_text('1767225602000\nstructure.mushroom_yorkie.mineshaft')
            self.assertTrue(probe.camp_interrupted(root))
            actions.write_text(chest(1) + chest(3, 2))
            self.assertFalse(probe.camp_interrupted(root))

    def test_a_recording_alone_cannot_pass_the_camp_regression(self):
        result = dict(frame='pass', trial_outcome='pass', mineshaft_during_chest=True)
        self.assertTrue(probe.probe_passed('camp-recording', result))
        for key in result:
            self.assertFalse(probe.probe_passed('camp-recording', dict(result, **{key: False})))
        self.assertFalse(probe.probe_passed('camp-recording', {'frame': 'fail'}))
        self.assertTrue(probe.probe_passed('fire-recording', {'frame': 'pass', 'trial_outcome': 'fail'}))
