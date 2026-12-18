from pathlib import Path
import tempfile
import unittest

from fixtures import write_json
from verify_launch_frames import scenario


class MarkedReturn(unittest.TestCase):
    def test_separate_the_retrace_from_the_full_cave_score(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            segment, case, _ = scenario(home, 'linux', 'marked-stair-return', 'b' * 40)
            self.assertEqual(case[1], -7318174735143476230)
            self.assertEqual(segment['environment']['MUSHROOM_EXPEDITION_KIT_ID'], 'adventurer')
            self.assertEqual(segment['environment']['MUSHROOM_CAVE_RETURN_CHECK'], '1')
            self.assertEqual(segment['pass']['native_markers'], ['Expedition marked stair recovery passed:'])
            normal, _, _ = scenario(home, 'linux', 'cave-recording', 'b' * 40)
            self.assertNotIn('MUSHROOM_CAVE_RETURN_CHECK', normal['environment'])
            self.assertNotEqual(normal['pass'], segment['pass'])

    def test_no_credit_for_a_missing_threat_or_an_unsafe_dog(self):
        from verify_launch_frames import check_marked_return
        with tempfile.TemporaryDirectory() as temp:
            report = Path(temp)
            score = dict(profile='marked-stair-return', passed=True, threat_released=True, retreated=True,
                         original_mushroom_safe=True, returned_to_surface=True, deaths=0)
            write_json(report / 'cave-expedition-native.json', score)
            check_marked_return(report, 'pass')
            with self.assertRaises(ValueError):
                check_marked_return(report, 'fail-bot')
            for key in ('retreated', 'threat_released', 'original_mushroom_safe', 'returned_to_surface'):
                write_json(report / 'cave-expedition-native.json', {**score, key: False})
                with self.assertRaises(ValueError):
                    check_marked_return(report, 'pass')
