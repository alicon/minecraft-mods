from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from information_value import reserve, finish, samples, expected_novelty
from java_information import choose_trial


class NoveltyRankTests(unittest.TestCase):
    def test_repeat_pass_is_not_a_new_world_and_fresh_build_resets_history(self):
        inputs = dict(mod_build='mod',harness='rules',minecraft='1.21.11',scenario='iron',
                      fixture='same-world',platform='mac',lane='Mac · Java')
        with TemporaryDirectory() as folder, samples(Path(folder),write=True) as db:
            for n in range(3):
                self.assertTrue(reserve(db,str(n),inputs,'routine',n))
                finish(db,str(n),'pass','2026-12-01T00:00:00Z','/proof')
            fresh = dict(inputs,fixture='new')
            self.assertEqual(expected_novelty(db,inputs,10),0)
            self.assertGreater(expected_novelty(db,fresh,10),0)
            self.assertGreater(expected_novelty(db,dict(inputs,mod_build='next'),10),0)
            self.assertGreater(expected_novelty(db,inputs,22000),0)
            repeat = ('repeat',{},inputs)
            self.assertIsNone(choose_trial(db,[repeat],set(),'mac',10,explore=True))
            self.assertEqual(choose_trial(db,[repeat,('fresh',{},fresh)],set(),'mac',10,explore=True)[0],'fresh')

    def test_fresh_seed_in_repeated_failure_family_ranks_below_untried_scenario(self):
        inputs = dict(mod_build='mod',harness='rules',minecraft='1.21.11',scenario='iron',
                      fixture='same-world',platform='mac',lane='Mac · Java')
        with TemporaryDirectory() as folder, samples(Path(folder),write=True) as db:
            for n in range(3):
                run = str(n)
                self.assertTrue(reserve(db,run,dict(inputs,fixture=run),'routine',n))
                finish(db,run,'fail','2026-12-01T00:00:00Z','/proof',reason='same hole')
            other = dict(inputs,scenario='wood')
            self.assertGreater(expected_novelty(db,other,10),expected_novelty(db,inputs,10))
            trials = [('iron',{},inputs),('wood',{},other)]
            self.assertEqual(choose_trial(db,trials,set(),'mac',10,explore=True)[0],'wood')

    def test_practice_wave_breaks_learning_tie_without_displacing_baseline(self):
        from dojo_order import wave
        from dojo_jobs import DRILLS
        known = {name:dict(level=1,baseline_count=12,n=12,rate=.5,mastered=0) for name in DRILLS}
        self.assertEqual(wave(DRILLS,known,['walk','log'],1,12,4,1,gains={'walk':.1,'log':1})[0][0],'log')
        known['walk']['baseline_count'] = 0
        self.assertEqual(wave(DRILLS,known,['walk','log'],1,12,4,1,gains={'walk':.1,'log':1})[0][0],'walk')

    def test_only_public_routine_receipts_influence_selection(self):
        inputs = dict(mod_build='mod',harness='rules',minecraft='1.21.11',scenario='iron',
                      fixture='same-world',platform='mac',lane='Mac · Java')
        with TemporaryDirectory() as folder, samples(Path(folder),write=True) as db:
            for n in range(3):
                self.assertTrue(reserve(db,str(n),inputs,'gate',n,purpose='test',budget=3))
                finish(db,str(n),'pass','2026-12-01T00:00:00Z','/proof')
            self.assertEqual(expected_novelty(db,inputs,10),1)
            choice = choose_trial(db,[('test',{},inputs)],set(),'mac',10,explore=True)
            self.assertEqual(choice[1]['expected_novelty'],1)
