import unittest

from skill_chunks import candidates


class SkillChunks(unittest.TestCase):
    def test_native_progress_required_and_handle_scoped(self):
        start = dict(action='watcher_wheel', state='yielded', id='trial', t=1)
        hit = dict(action='break_block', by='watcher', ok=True, observation={'broken': True}, t=2)
        step = dict(action='go_to', by='watcher', ok=True, observation={'arrived': True}, t=3)
        end = dict(action='watcher_wheel', state='resumed', id='trial', t=5,
                   goal_best_before=12, goal_best_after=8, watcher_progress=4)
        chunk, = candidates([start, hit, step, end])
        self.assertEqual(chunk['sequence'], ['mine_block', 'go_to'])
        self.assertEqual(chunk['gain'], 4)
        for override in (dict(id='stale'), dict(goal_best_after=12), dict(watcher_progress=0)):
            self.assertFalse(candidates([start, hit, step, dict(end, **override)]))
        self.assertFalse(candidates([start, hit, dict(step, ok=False), end]))
        self.assertFalse(candidates([start, hit, dict(step, by='rules'), end]))

    def test_milestone_after_skill_sequence_only_once(self):
        first = dict(action='avatar_skill', name='go_to', state='succeeded', t=1, handle='a')
        second = dict(first, name='mine_block', t=4, handle='b')
        milestone = dict(action='objective_progress', objective='wood', completed=1, t=6)
        chunk, = candidates([first, second, milestone, milestone])
        self.assertEqual(chunk['objective'], 'wood')
        self.assertEqual(chunk['sequence'], ['go_to', 'mine_block'])
        self.assertFalse(candidates([first, second, dict(milestone, t=60)]))
        self.assertFalse(candidates([first, dict(second, state='failed'), milestone]))
        self.assertFalse(candidates([first, dict(action='break_block', t=2), second, milestone]))
        unknown = dict(action='prediction_error', t=3, handle='b', mismatch=None)
        self.assertFalse(candidates([first, unknown, second, milestone]))

    def test_starter_wood_only_credits_a_confirmed_timber_cut_after_walking(self):
        arrival = dict(action='avatar_skill', name='go_to', state='succeeded', t=1, handle='walk')
        mined = dict(action='avatar_skill', name='mine_block', state='succeeded', t=3, handle='cut')
        progress = dict(action='objective_progress', objective='starter-wood', completed=4, t=4)
        for result in (None, {'broken': True}, {'broken': True, 'block': 'minecraft:stone'},
                       {'broken': False, 'block': 'minecraft:oak_log'}):
            self.assertFalse(candidates([arrival, dict(mined, result=result), progress]))
        mined['result'] = {'broken': True, 'block': 'minecraft:oak_log'}
        chunk, = candidates([arrival, mined, progress])
        self.assertEqual(chunk['sequence'], ['go_to', 'mine_block'])
        self.assertEqual(chunk['gain'], 4)
