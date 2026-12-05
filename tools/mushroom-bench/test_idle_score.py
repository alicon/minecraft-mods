import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from idle_score import idle_score
from results import summarize


def observe(tick, *, x=0, yaw=0, **extra):
    return {'action': 'observe', 'ok': True, 'observation': {
        'inWorld': True, 'dimension': 'minecraft:overworld', 'gameTime': tick,
        'position': {'x': x, 'y': 64, 'z': 0}, 'yaw': yaw, 'pitch': 0, **extra}}


class IdleScoreTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.report = Path(scratch.name)

    def log(self, *rows):
        self.report.joinpath('actions.jsonl').write_text(''.join(json.dumps(row) + '\n' for row in rows))

    def test_native_seconds_after_grace_accumulate_and_cap_at_thirty(self):
        self.log(observe(0), observe(60), observe(80), observe(140), observe(900))
        self.assertEqual(idle_score(self.report), {'idle_seconds': 42, 'idle_penalty': 30})

    def test_sleep_motion_view_and_productive_actions_break_the_streak(self):
        self.log(
            observe(0, yaw=359), observe(70, yaw=0),
            {'action': 'craft', 'ok': True, 'observation': {'crafted': 2}},
            observe(100), observe(141), observe(200, screen='InBedChatScreen'),
            observe(700, sleeping=True), observe(900), observe(955, x=1), observe(990, x=1, yaw=20),
            observe(1040, x=1, yaw=20))
        self.assertEqual(idle_score(self.report), {'idle_seconds': 0.5, 'idle_penalty': 0.5})

    def test_unmeasured_runs_do_not_get_free_points_and_passes_are_penalized(self):
        self.assertIsNone(idle_score(self.report))
        self.log(observe(0), observe(160))
        scored = {'outcome': 'pass', 'category': None, 'report': str(self.report)}
        summary = summarize([scored])
        self.assertEqual(scored['play_score'], 95)
        self.assertEqual(scored['idle_penalty'], 5)
        self.assertEqual(summary['play_score'], 95)
        self.assertEqual(summary['pass_rate'], 1)
        missing = {'outcome': 'pass', 'category': None, 'report': str(self.report / 'missing')}
        summary = summarize([scored, missing])
        self.assertEqual(summary['idle_scored_trials'], 1)
        self.assertIsNone(summary['play_score'])
