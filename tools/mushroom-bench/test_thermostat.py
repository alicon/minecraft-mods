from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest

import bet_queue
import dreamers
from information_value import finish, reserve
from kb import writer
from thermostat import cycle, heat_requests_variety, record_watcher_boredom, review_triggers, sample_metrics


INPUTS = {'mod_build': 'mod', 'harness': 'bot', 'minecraft': '1.21.11', 'scenario': 'iron',
          'fixture': 'frozen', 'platform': 'mac', 'lane': 'Mac · Java'}
PROPOSAL = {'hypothesis': 'Carry a reserve', 'mechanism': 'reserve food', 'target': 'starvation',
            'success': 'finish alive', 'refuted': 'starvation recurs', 'lens': 'kid-and-wiki', 'novelty': 'structural'}


class ExplorationTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.db = Path(temporary.name) / 'knowledge.sqlite3'

    def test_slot_hours_only_use_prior_outcomes_and_distinct_worlds(self):
        with writer(self.db) as db:
            for run_id, start, stop, outcome in [
                ('a', 100, 500, 'pass'), ('b', 500, 900, 'fail'), ('c', 900, 1800, 'pass'),
            ]:
                reserve(db, run_id, INPUTS, 'gate', start, purpose='gate', budget=3, world='one world')
                finished = datetime.fromtimestamp(stop, timezone.utc).isoformat()
                finish(db, run_id, outcome, finished, 'native')
            measured = sample_metrics(db, 500, 1800)
            self.assertAlmostEqual(measured['slot_hours'], 1300 / 3600)
            self.assertAlmostEqual(measured['uncertain_slot_hours'], 900 / 3600)
            self.assertEqual(measured['worlds_sampled'], 1)

    def test_hourly_cycles_are_idempotent_and_warm_without_promotion(self):
        first = datetime.fromtimestamp(7200, timezone.utc)
        second = datetime.fromtimestamp(10800, timezone.utc)
        with writer(self.db) as db:
            one = cycle(db, first)
            self.assertEqual(one, cycle(db, first))
            two = cycle(db, second)
            self.assertGreater(two['temperature'], one['temperature'])
            self.assertEqual(two['empty_cycles'], 2)
            self.assertEqual({item['kind'] for item in review_triggers(two)},
                             {'candidate-floor', 'exploration-thermostat'})
            bet_queue.register(db, PROPOSAL, 31)
            db.execute("UPDATE candidate_bet SET state='promoted', updated_at=?", (second.isoformat(),))
            next_hour = datetime.fromtimestamp(14400, timezone.utc)
            self.assertEqual(cycle(db, next_hour)['promotions'], 0)
        with writer(self.db) as db:
            db.execute("DELETE FROM improvement_cycle WHERE hour = 4")
            verification = datetime.fromtimestamp(10900, timezone.utc).isoformat()
            db.execute("UPDATE candidate_bet SET updated_at=?", (verification,))
            three = cycle(db, next_hour)
            self.assertLess(three['temperature'], two['temperature'])
            self.assertEqual(three['empty_cycles'], 0)

    def test_watcher_stall_reheats_and_requests_variety_once_per_episode(self):
        first = datetime.fromtimestamp(7200, timezone.utc)
        second = datetime.fromtimestamp(10800, timezone.utc)
        third = datetime.fromtimestamp(14400, timezone.utc)
        signal = {'episode': 'same-stall', 'kind': 'idle'}
        with writer(self.db) as db:
            one = cycle(db, first)
            report = self.db.parent / 'public-run'
            record_watcher_boredom(db, report, '1970-01-01T02:10:00+00:00', signal)
            record_watcher_boredom(db, report, '1970-01-01T02:20:00+00:00', signal)
            two = cycle(db, second)
            self.assertAlmostEqual(two['temperature'], one['temperature'] + 0.2)
            self.assertEqual((two['watcher_bored_runs'], two['watcher_bored_episodes']), (1, 1))
            covered = dict(two, entropy=1, empty_cycles=0)
            triggers = review_triggers(covered)
            self.assertTrue(any(trigger.get('watcher_bored_runs') == 1 for trigger in triggers))
            self.assertTrue(heat_requests_variety(db, second.timestamp()))
            self.assertEqual(cycle(db, third)['watcher_bored_episodes'], 0)

    def test_fresh_lenses_run_independently_and_fill_unrepresented_targets(self):
        barrier = Barrier(4, timeout=2)

        def run(root, key, prompt, schema, config):
            barrier.wait()
            return {'bets': [{'hypothesis': key}]}

        returned = dreamers.run_lenses(Path('.'), run, 'visible packet', {}, {})
        self.assertEqual({item['lens'] for item in returned}, set(dreamers.LENSES))
        with writer(self.db) as db:
            bet_queue.register(db, PROPOSAL, 31)
            proposals = [PROPOSAL, dict(PROPOSAL, mechanism='cook sooner', novelty='tweak'),
                         dict(PROPOSAL, target='island exit', mechanism='remember shoreline', lens='expert-player')]
            accepted = dreamers.choose(db, proposals, structural=True)
            self.assertEqual([row['target'] for row in accepted], ['island exit'])
