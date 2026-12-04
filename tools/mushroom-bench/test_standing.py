import tempfile
from pathlib import Path
from threading import Event
import unittest
from unittest.mock import Mock, patch

from bench import DEFINITIONS
from fixtures import read_json
from standing import Backlog, Trial, roster


class StandingBacklogTests(unittest.TestCase):
    def test_first_seed_of_each_segment_is_queued_before_the_second(self):
        revision = 'a' * 40
        plan = [{'label': 'visible', 'revision': revision, 'tick_rate': 20, 'segments': ['S2', 'S4']},
                {'label': 'cadence', 'revision': revision, 'tick_rate': 40, 'segments': ['S1']}]
        definitions = {name: {'id': name} for name in ('S1', 'S2', 'S4')}
        with patch('standing.cases', return_value=[('seed-1', 1, None), ('seed-2', 2, None)]):
            queued = roster(plan, definitions, Path('fixtures'))
        self.assertEqual([(trial.name, trial.case[1]) for trial in queued],
                         [('S2', 1), ('S4', 1), ('S1', 1), ('S2', 2), ('S4', 2), ('S1', 2)])

    def test_guard_runs_less_often_but_rotates_all_original_fixtures(self):
        guard, ordinary = 'S6-end-entry', 'S1-stone'
        definitions = {item['id']: item for item in read_json(DEFINITIONS)}
        plan = [{'label': 'visible', 'revision': 'a' * 40, 'tick_rate': 20, 'segments': [ordinary, guard]}]
        starts = [(f'seed-{seed}', seed, None) for seed in range(1, 11)]
        with patch('standing.cases', return_value=starts):
            normal = roster(plan, definitions, Path('fixtures'), host='mac')
            mac = roster(plan, definitions, Path('fixtures'), host='mac', reduce_regression_guards=True)
            windows = roster(plan, definitions, Path('fixtures'), host='windows', reduce_regression_guards=True)
            modified = {**definitions, guard: {**definitions[guard], 'max_ticks': 1}}
            changed = roster(plan, modified, Path('fixtures'), host='mac', reduce_regression_guards=True)
        self.assertEqual(len(normal), 20)
        self.assertEqual(normal, windows)
        self.assertEqual(normal, changed)
        self.assertEqual([trial.case[1] for trial in mac if trial.name == guard],
                         [1, 4, 7, 10, 2, 5, 8, 3, 6, 9])
        self.assertEqual([trial.case[1] for trial in mac if trial.name == ordinary], list(range(1, 11)) * 3)

    def test_refills_the_first_free_slot_while_a_trial_is_still_in_progress(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            case = ('seed-1', 1, None)
            trial_a, trial_b, trial_c = (Trial(label, 'a' * 40, 20, 'S2', case) for label in ('a', 'b', 'c'))
            long_job_may_finish = Event()
            drained = Event()
            recycled = Event()
            old_lease = Mock()
            old_lease.close.side_effect = recycled.set
            backlog = Backlog.__new__(Backlog)
            backlog.bench = backlog.pool = backlog.state_dir = root
            backlog.rosters = {'mac': [trial_a, trial_b, trial_c]}
            backlog.archives = {'a' * 40: (root/'archive', 'digest')}
            backlog.bridge_digest = backlog.suite_digest = backlog.plan_digest = 'identity'
            backlog.guard_digest = None
            backlog.may_admit = lambda: not drained.is_set()
            backlog.publish = Mock()
            leases = [Mock(), old_lease, Mock()]
            claims = []

            def admit(*_args, **options):
                self.assertTrue(options['defer_to_gate'])
                if not claims:
                    claims.append('initial')
                    return [(0, leases[0]), (1, leases[1])]
                if recycled.is_set() and len(claims) == 1:
                    claims.append('refill')
                    return [(1, leases[2])]
                raise TimeoutError

            def native(_host, slot, _lease, trial, _run_id):
                if trial == trial_a:
                    if not long_job_may_finish.wait(4):
                        drained.set()
                        raise AssertionError('The backlog left a free slot waiting for the long trial')
                elif trial == trial_c:
                    self.assertEqual(slot, 1)
                    self.assertFalse(long_job_may_finish.is_set())
                    drained.set()
                    long_job_may_finish.set()
                return {'outcome': 'pass'}

            backlog.native_trial = native
            with patch('standing.admit_workers', side_effect=admit):
                backlog.run_host('mac')
            self.assertEqual(claims, ['initial', 'refill'])
            self.assertEqual(read_json(root/'mac-trials.json')['next'], 3)
            self.assertEqual(backlog.publish.call_count, 3)
