import sqlite3
import tempfile
from random import Random
from pathlib import Path
from hashlib import sha256
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from bench import DEFINITIONS
from creative_rotation import CreativeRotation
from fixtures import read_json, write_json
from java_information import java_inputs
from kb import KNOWLEDGE_DATABASE, creative_findings
from results import LAUNCH_PASS
from standing import NATURAL_ROUTE, Backlog, Trial, roster, run_hosts


class StandingBacklogTests(unittest.TestCase):
    def test_app_pause_stops_refills_without_touching_the_native_reservation(self):
        with tempfile.TemporaryDirectory() as location:
            qa = Path(location)
            backlog = Backlog.__new__(Backlog)
            backlog.pool = qa / 'dads-beast'
            backlog.pool.mkdir()
            backlog.state_dir = qa / 'lane'
            backlog.draining = Event()
            reservation = backlog.pool / 'paused'
            self.assertFalse(backlog.may_admit())
            reservation.write_text('bench only')
            self.assertTrue(backlog.may_admit())
            pause = qa / 'meta-supervisor/application-paused'
            pause.parent.mkdir()
            pause.touch()
            self.assertFalse(backlog.may_admit())
            self.assertEqual(reservation.read_text(), 'bench only')
            pause.unlink()
            backlog.state_dir.mkdir()
            (backlog.state_dir / 'stop-standing').touch()
            self.assertFalse(backlog.may_admit())

    def test_a_host_failure_stops_refills_and_waits_for_the_other_host(self):
        draining, returned = Event(), Event()

        def worker(host):
            if host == 'linux':
                raise ValueError('lost worker')
            if draining.wait(3):
                returned.set()

        with patch('standing.HOSTS', ('mac', 'linux')):
            with self.assertRaisesRegex(ValueError, 'lost worker'):
                run_hosts(SimpleNamespace(draining=draining, run_host=worker))
        self.assertTrue(returned.is_set())

    def test_following_a_pin_drains_in_flight_work_on_both_hosts(self):
        draining = Event()
        finished = []

        def worker(host):
            if draining.wait(3):
                finished.append(host)

        with patch('standing.HOSTS', ('mac', 'linux')):
            run_hosts(SimpleNamespace(draining=draining, run_host=worker), heartbeat=lambda event: event.set())
        self.assertEqual(sorted(finished), ['linux', 'mac'])

    def test_mac_standing_roster_keeps_its_baritone_artifact_when_production_moves(self):
        revision = 'a' * 40
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            backlog = Backlog.__new__(Backlog)
            backlog.pool = backlog.runtime = root
            backlog.jar = root / 'bridge.jar'
            backlog.archives = {revision: (root / 'archive', 'snapshot')}
            backlog.native_revisions = {revision: revision}
            backlog.native_stop = Event()
            backlog.observer_thread = None
            backlog.definitions = {'noelle-play': {'stage': 'noelle-play'}}
            backlog.trial_path = Mock(return_value=root / 'report')
            artifact_bytes = b'pinned walking artifact'
            digest = sha256(artifact_bytes).hexdigest()
            artifact = root / f'baritone-{digest}.jar'
            artifact.write_bytes(artifact_bytes)
            profile = {'driver': 'baritone', 'baritone_sha256': digest}
            backlog.pins = {'mac': {'exact_revision': revision, 'walking_profile': profile}}
            write_json(root / 'pool-config.json', {
                'fleet_campaign_rollout': {'mac': {'exact_revision': 'b' * 40, 'walking_profile': profile}},
            })
            trial = Trial('creative-scout', revision, 20, 'noelle-play', ('seed-1', 1, None))
            with patch('standing.unpack'), patch('standing.launch_trial') as launch:
                backlog.native_trial('mac', 3, None, trial, 'trial')
            segment = launch.call_args.args[5]
            self.assertEqual(segment['baritone_sha256'], digest)
            self.assertEqual(segment['environment']['MUSHROOM_EXPEDITION_BARITONE_JAR'], str(artifact))
            self.assertEqual(segment['environment']['MUSHROOM_EXPEDITION_WALK_DRIVER'], 'baritone')

    def test_mac_samples_only_background_runs_near_the_disk_ceiling(self):
        revision = 'a' * 40
        backlog = Backlog.__new__(Backlog)
        backlog.qa = Path('qa')
        backlog.native_revisions = {revision: revision}
        period = 'MUSHROOM_DEEP_DIVE_PERIOD'
        for room, label, heartbeat, configured, expected in (
            (False, 'world-exploration', False, None, '12'),
            (False, 'heartbeat', True, None, '12'),
            (False, 'targeted-regression', False, None, None),
            (False, 'creative-scout', False, None, None),
            (False, 'world-exploration', False, '2', '2'),
            (True, 'world-exploration', False, None, None),
        ):
            with self.subTest(room=room, label=label, configured=configured):
                source = {period: configured} if configured else {}
                backlog.definitions = {'S1': {'stage': 'stone', 'environment': source.copy()}}
                trial = Trial(label, revision, 20, 'S1', ('seed-1', 1, None), heartbeat_only=heartbeat)
                with patch('standing.volume_has_room', return_value=room):
                    environment = backlog.definition(trial, 'mac')['environment']
                self.assertEqual(environment.get(period), expected)
                self.assertEqual(environment['MUSHROOM_EXPEDITION_LIVE_VIEW'], '1')
                self.assertEqual(backlog.definitions['S1']['environment'], source)

    def test_long_scout_recordings_share_the_collection_disk_on_both_hosts(self):
        revision = 'a' * 40
        backlog = Backlog.__new__(Backlog)
        backlog.qa = Path('qa')
        backlog.creative = CreativeRotation(backlog.qa, {'revision': revision, 'seed': 14721})
        backlog.native_revisions = {revision: revision}
        for host in ('mac', 'linux'):
            for room, scenario, expected in (
                (False, 'creative-archipelago-equipped', '12'),
                (True, 'creative-archipelago-equipped', None),
                (False, 'noelle-sheep-chase', None),
                (False, 'creative-cave-expedition', None),
            ):
                with self.subTest(host=host, room=room, scenario=scenario):
                    trial = backlog.creative_trial(scenario, kit_cycle=0)
                    with patch('standing.volume_has_room', return_value=room):
                        env = backlog.definition(trial, host)['environment']
                    self.assertEqual(env.get('MUSHROOM_DEEP_DIVE_PERIOD'), expected)
                    self.assertEqual(env['MUSHROOM_EXPEDITION_LIVE_VIEW'], '1')
                    self.assertEqual(env['MUSHROOM_EXPEDITION_HUD_DEBUG'], '1')

    def test_linux_background_survival_keeps_a_sampled_film(self):
        revision = 'a' * 40
        backlog = Backlog.__new__(Backlog)
        backlog.pool = Path('pool')
        backlog.native_stop = Event()
        backlog.archives = {revision: (Path('archive'), 'snapshot')}
        backlog.native_revisions = {revision: revision}
        backlog.definitions = {'S1': {'stage': 'stone'}}
        backlog.trial_path = Mock(return_value=Path('report'))
        period = 'MUSHROOM_DEEP_DIVE_PERIOD'
        cases = (
            ('heartbeat', True, None, '12'),
            ('world-exploration', False, None, '12'),
            ('targeted-regression', False, None, None),
            ('world-exploration', False, '3', '3'),
        )
        with patch('standing.launch_linux_trial') as launch:
            for label, heartbeat, configured, expected in cases:
                with self.subTest(label=label, configured=configured):
                    backlog.definitions['S1']['environment'] = {period: configured} if configured else {}
                    trial = Trial(label, revision, 20, 'S1', ('seed-1', 1, None), heartbeat_only=heartbeat)
                    backlog.native_trial('linux', 1, None, trial, 'trial')
                    environment = launch.call_args.args[5]['environment']
                    self.assertEqual(environment.get(period), expected)
                    self.assertEqual(environment['MUSHROOM_EXPEDITION_LIVE_VIEW'], '1')

    def test_natural_route_uses_one_exploration_seat_after_prepared_coverage(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            names = ('iron-smelt', 'portal')
            backlog = Backlog.__new__(Backlog)
            backlog.qa = backlog.bench = root
            backlog.core = {}
            backlog.bridge_digest = 'bridge'
            backlog.definitions = {name: {'stage': name, 'start': {'origin': 'assisted'}} for name in names}
            backlog.ladders = {'linux': SimpleNamespace(version=3, definitions={name: {'label': name} for name in names})}
            trials = [Trial('rung', 'a' * 40, 20, name, (f'seed-{seed}', seed, None))
                      for name in names for seed in (1, 2)]
            state = {'next': 0, 'live': {}}
            with (patch('java_information.java_build', return_value=('mod', 'harness', '1.21.11')),
                  patch('standing.from_scratch_ready', side_effect=[False, True]),
                  patch('standing.fresh_seed', return_value=55)):
                practice, practice_entry = backlog.rung_trial('linux', state, trials, 'practice', {})
                self.assertIn(practice.name, names)
                self.assertNotIn('natural_route', practice_entry)
                full, entry = backlog.rung_trial('linux', state, trials, 'natural', {})
                self.assertEqual((full.name, full.case), (NATURAL_ROUTE, ('seed-55', 55, None)))
                state['live']['natural'] = entry
                spare, _ = backlog.rung_trial('linux', state, trials, 'spare', {})
                self.assertIn(spare.name, names)
                self.assertNotEqual(spare.name, practice.name)

    def test_prepared_rungs_are_capped_across_dispatcher_handoffs_and_vary_seeds(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            backlog = Backlog.__new__(Backlog)
            backlog.qa = backlog.bench = root
            backlog.bridge_digest = 'bridge'
            names = ('iron', 'portal', 'gather')
            backlog.definitions = {name: {'stage': name, 'start': {'origin': 'assisted'}} for name in names}
            backlog.ladders = {'linux': SimpleNamespace(version=2, definitions={name: {'label': name} for name in names})}
            trials = [Trial('rung', 'a' * 40, 20, name, (fixture, seed, None))
                      for name in names for fixture, seed in (('start-a', 1), ('start-b', 1), ('start-c', 2))]
            state = {'next': 0, 'live': {}}
            with (patch('java_information.java_build', return_value=('mod', 'harness', '1.21.11')),
                  patch('standing.Random', side_effect=lambda _: Random(1))):
                first, _ = backlog.rung_trial('linux', state, trials, 'first', {})
                second, _ = backlog.rung_trial('linux', state, trials, 'second', {})
                third, _ = backlog.rung_trial('linux', state, trials, 'third', {})
                self.assertEqual([first.name, second.name, third.name], list(names))
                fourth, _ = backlog.rung_trial('linux', state, trials, 'fourth', {})
                self.assertEqual(fourth.name, 'iron')
                self.assertNotEqual(fourth.case[1], first.case[1])

    def test_linux_receipt_and_fingerprint_match_native_chat_condition(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            revision = 'a' * 40
            backlog = Backlog.__new__(Backlog)
            backlog.bench = root
            backlog.bridge_digest = 'bridge'
            backlog.suite_digest = 'suite'
            backlog.archives = {revision: (root / 'archive', 'snapshot')}
            trial = Trial('linux-control', revision, 20, 'S1', ('seed-1', 1, None))
            fingerprints = []
            for label, environment, expected in (('default', {}, True),
                                                   ('muted', {'MUSHROOM_EXPEDITION_CHAT_DEBUG': '0'}, False)):
                definition = {'stage': 'stone', 'start': {'origin': 'natural'}, 'environment': environment}
                backlog.definitions = {'S1': definition}
                with patch('java_information.java_build', return_value=('mod', 'harness', '1.21.11')):
                    fingerprints.append(java_inputs(trial, definition, 'linux', 'bridge')['fixture'])
                backlog.publish('linux', trial, label, '2026-12-05T00:00:00+00:00', None)
                receipt = read_json(backlog.receipt_path(trial, label))
                self.assertEqual(receipt['chat_debug'], expected)
                self.assertFalse(receipt['live_view'])
            self.assertNotEqual(*fingerprints)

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

    def test_review_pressure_holds_new_admission_without_exiting_the_dispatcher(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            backlog = Backlog.__new__(Backlog)
            backlog.qa = backlog.bench = backlog.pool = backlog.state_dir = root
            backlog.rosters = {'mac': [Trial('trial', 'a' * 40, 20, 'S2', ('seed-1', 1, None))]}
            backlog.archives = {'a' * 40: (root / 'archive', 'digest')}
            backlog.bridge_digest = backlog.suite_digest = backlog.plan_digest = 'identity'
            backlog.guard_digest = None
            backlog.creative = None
            backlog.draining = Mock()
            backlog.may_admit = lambda: not backlog.draining.wait.called
            with patch('standing.ReviewBackpressure') as pressure, patch('standing.admit_workers') as admit:
                pressure.return_value.allows_admission.return_value = False
                backlog.run_host('mac')
            admit.assert_not_called()
            backlog.draining.wait.assert_called_once_with(1)
            self.assertEqual(read_json(root / 'mac-trials.json')['next'], 0)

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
            backlog.qa = backlog.bench = backlog.pool = backlog.state_dir = root
            backlog.rosters = {'mac': [trial_a, trial_b, trial_c]}
            backlog.archives = {'a' * 40: (root/'archive', 'digest')}
            backlog.bridge_digest = backlog.suite_digest = backlog.plan_digest = 'identity'
            backlog.guard_digest = None
            backlog.creative = None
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

    def test_confirm_one_failed_public_seed_once_even_after_restart(self):
        from information_value import samples
        with tempfile.TemporaryDirectory() as directory, patch(
            'java_information.java_build', return_value=('mod', 'harness', '1.21.11')
        ), patch('standing.fresh_seed', side_effect=range(501, 520)):
            backlog = Backlog.__new__(Backlog)
            revision = 'a' * 40
            backlog.qa = Path(directory)
            backlog.bridge_digest = 'bridge'
            backlog.native_revisions = {revision: revision}
            backlog.observer_thread = None
            backlog.world_variety = True
            backlog.new_inputs_only = backlog.confirm_public_failures = True
            backlog.definitions = {'S1-stone': {'stage': 'stone', 'start': {'kind': 'fresh', 'origin': 'natural'}}}
            ordinary = Trial('ordinary', revision, 20, 'S1-stone', ('seed-1', 1, None))

            def start(run):
                return backlog.information_trial('linux', {'next': 0, 'live': {}}, [ordinary], None, run, {})

            trial, _ = start('first-standing-linux')
            with samples(backlog.qa, write=True) as db:
                db.execute("UPDATE qa_sample SET outcome='fail', finished='done'")
            backlog.native_revisions[revision] = 'b' * 40
            self.assertNotEqual(start('different-build')[0].case, trial.case)
            backlog.native_revisions[revision] = revision
            replay, entry = start('confirmation-standing-linux')
            self.assertEqual(replay, trial)
            self.assertEqual(entry['confirmation_of'], 'first-standing-linux')
            other, _ = start('second-standing-linux')
            self.assertNotEqual(other.case, trial.case)
            with samples(backlog.qa, write=True) as db:
                db.execute("UPDATE qa_sample SET outcome='fail', finished='done' WHERE run_id LIKE '%-standing-linux'")
            for i in range(3):
                self.assertNotIn(start('next-' + str(i))[0].case, [trial.case, other.case])
            self.assertEqual(start('second-confirmation')[0], other)
            for i in range(6):
                self.assertNotIn(start('later-' + str(i))[0].case, [trial.case, other.case])

    def test_noelle_can_take_another_fresh_creative_world_between_scout_updates(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            revision = 'a' * 40
            backlog = Backlog.__new__(Backlog)
            backlog.qa = root
            backlog.bridge_digest = 'bridge'
            backlog.native_revisions = {revision: revision}
            backlog.observer_thread = None
            backlog.world_variety = backlog.new_inputs_only = True
            backlog.creative_share = 65
            backlog.creative_hosts = {'mac', 'linux'}
            backlog.creative = CreativeRotation(root, {'revision': revision, 'seed': 14721})
            backlog.definitions = {'S1': {'stage': 'stone', 'start': {'kind': 'fresh', 'origin': 'natural'}}}
            write_json(backlog.creative.selection_path, {
                'catalog_version': backlog.creative.version, 'cycle': 42,
                'scenario': 'companion-feed', 'platform': 'Mac · Java', 'adapter': 'java:feeding',
            })
            ordinary = Trial('ordinary', revision, 20, 'S1', ('seed-1', 1, None))
            state = {'next': 0, 'live': {}, 'creative_cycle': 42, 'creative_credit': 65}
            with (patch('java_information.java_build', return_value=('mod', 'harness', '1.21.11')),
                  patch('standing.fresh_seed', side_effect=[522, 523, 524, 525])):
                trial, entry = backlog.information_trial('linux', state, [ordinary], None, 'first', {})
                self.assertEqual(trial.creative, 'companion-feed')
                self.assertEqual((entry['cycle'], trial.case[1]), (42, 522))
                state['creative_credit'] = 30
                trial, _ = backlog.information_trial('linux', state, [ordinary], None, 'second', {})
                self.assertFalse(trial.creative)

    def test_trial_mix_changes_the_next_start_without_restarting_the_roster(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            revision = 'a' * 40
            backlog = Backlog.__new__(Backlog)
            backlog.qa = root
            backlog.bridge_digest = 'bridge'
            backlog.native_revisions = {revision: revision}
            backlog.observer_thread = None
            backlog.world_variety = backlog.new_inputs_only = True
            backlog.creative_share = 75
            backlog.creative_hosts = {'mac', 'linux'}
            backlog.trial_mix_file = root / 'strategy.json'
            backlog.creative = CreativeRotation(root, {'revision': revision, 'seed': 14721})
            backlog.definitions = {'S1': {'stage': 'stone', 'start': {'kind': 'fresh', 'origin': 'natural'}}}
            write_json(backlog.creative.selection_path, {
                'catalog_version': backlog.creative.version, 'cycle': 42,
                'scenario': 'companion-feed', 'platform': 'Mac · Java', 'adapter': 'java:feeding',
            })
            state = {'next': 0, 'live': {}, 'creative_cycle': 42, 'creative_credit': 35}
            ordinary = Trial('ordinary', revision, 20, 'S1', ('seed-1', 1, None))
            self.assertEqual(backlog.target_creative_share(), 75)
            with (patch('java_information.java_build', return_value=('mod', 'harness', '1.21.11')),
                  patch('standing.fresh_seed', side_effect=[522, 523, 524, 525])):
                write_json(backlog.trial_mix_file, {'strategy': 'tight-loop-fleet', 'trial_mix': 'dragon-push'})
                share = backlog.target_creative_share()
                self.assertEqual(share, 20)
                trial, _ = backlog.information_trial('linux', state, [ordinary], None, 'first', {}, share=share)
                self.assertFalse(trial.creative)
                write_json(backlog.trial_mix_file, {'strategy': 'tight-loop-fleet', 'trial_mix': 'bug-hunter'})
                share = backlog.target_creative_share()
                self.assertEqual(share, 85)
                trial, _ = backlog.information_trial('linux', state, [ordinary], None, 'second', {}, share=share)
                self.assertEqual(trial.creative, 'companion-feed')
            write_json(backlog.trial_mix_file, {'trial_mix': ['unknown']})
            self.assertEqual(backlog.target_creative_share(), 75)

    def test_scout_cycle_runs_once_and_imports_native_proof_outside_benchmark_receipts(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            revision = 'a' * 40
            standard = Trial('ordinary', revision, 20, 'S2', ('seed-1', 1, None))
            backlog = Backlog.__new__(Backlog)
            backlog.qa = backlog.bench = backlog.pool = backlog.state_dir = root
            backlog.rosters = {'mac': [standard]}
            backlog.archives = {revision: (root / 'archive', 'digest')}
            backlog.bridge_digest = backlog.suite_digest = backlog.plan_digest = 'identity'
            backlog.guard_digest = None
            backlog.observer_thread = None
            backlog.creative = CreativeRotation(root, {'revision': revision, 'seed': 14721})
            backlog.definitions = {'S2': {'stage': 'iron'}}
            write_json(backlog.creative.selection_path, {
                'catalog_version': backlog.creative.version, 'cycle': 42,
                'scenario': 'companion-feed', 'platform': 'Mac · Java', 'adapter': 'java:feeding',
            })
            drain = Event()
            backlog.may_admit = lambda: not drain.is_set()
            pending = [(0, Mock()), (1, Mock())]

            def admit(*_args, **_kwargs):
                if pending:
                    return [pending.pop(0)]
                drain.set()
                return []

            def native(_host, _slot, _lease, trial, run_id):
                report = backlog.trial_path(trial, run_id) / f'expedition-survival.{run_id}'
                report.mkdir(parents=True)
                if trial.creative:
                    (report / 'source-build.txt').write_text(f'Revision {revision}\n')
                    (report / 'campaign-launch').write_text('stage=feeding\n')
                    (report / 'playtest.log').write_text(f'[2026-12-04T12:00:00Z] {LAUNCH_PASS}\n')
                    (report / 'game.log').write_text('Expedition native feeding passed: dog=example\n')
                return {'host': 'mac', 'outcome': 'pass', 'category': None, 'report': str(report)}

            backlog.native_trial = native
            with patch('standing.admit_workers', side_effect=admit):
                backlog.run_host('mac')

            state = read_json(root / 'mac-trials.json')
            self.assertEqual(state['next'], 1)
            self.assertEqual(state['creative_cycle'], 42)
            self.assertFalse(state['creative_imports'])
            receipt, = (root / 'creative').rglob('creative-result.json')
            self.assertEqual(read_json(receipt)['scenario'], 'companion-feed')
            self.assertEqual(read_json(receipt.with_name('knowledge-import.json'))['creative_evidence_added'], 1)
            restarted = {'creative_imports': {'unacknowledged-import': str(receipt)}}
            backlog.sync_creative(restarted)
            self.assertFalse(restarted['creative_imports'])
            self.assertEqual(read_json(receipt.with_name('knowledge-import.json'))['creative_evidence_added'], 0)
            ordinary, = (root / 'results').rglob('*.json')
            self.assertEqual(list(read_json(ordinary)['segments']), ['S2'])
            findings = creative_findings(root / KNOWLEDGE_DATABASE)
            self.assertEqual([(row['failure_kind'], row['outcome']) for row in findings],
                             [('companion-feeding', 'pass')])

    def test_protected_creative_inputs_are_never_opened_or_echoed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            backlog = Backlog.__new__(Backlog)
            backlog.qa = root
            protected = root / 'separate'
            report = protected / 'reports' / 'expedition-survival.hidden'
            report.mkdir(parents=True)
            receipt = protected / 'creative-result.json'
            receipt.write_text('not a public receipt')
            public = root / 'creative-result.json'
            result = {'report': str(report), 'host': 'linux', 'outcome': 'pass'}
            payload = {'revision': 'a' * 40, 'scenario': 'creative-portal-round-trip',
                       'segments': {'portal': {'runs': [result]}}}
            for flag in ['.mushroom-private-benchmark', '.mushroom-text-only']:
                marker = protected / flag
                marker.touch()
                pending = {'creative_imports': {'run': str(receipt)}}
                with patch('standing.read_json', side_effect=AssertionError('read protected receipt')):
                    backlog.sync_creative(pending)
                self.assertFalse(pending['creative_imports'])
                self.assertFalse(receipt.with_name('knowledge-import.json').exists())
                write_json(public, payload)
                with patch('standing.mac_report', side_effect=AssertionError('read protected report')):
                    backlog.sync_creative({'creative_imports': {'run': str(public)}})
                rejection = read_json(public.with_name('knowledge-import.json'))
                self.assertEqual(rejection['status'], 'rejected')
                self.assertNotIn(str(report), str(rejection))
                self.assertFalse((root / KNOWLEDGE_DATABASE).exists())
                marker.unlink()
            for flags in ({'private': True}, {'sealed': True},
                          {'environment': {'MUSHROOM_EXPEDITION_PRIVATE_RUN': '1'}}):
                write_json(public, {**payload, **flags})
                with patch('standing.mac_report', side_effect=AssertionError('read protected result')):
                    backlog.sync_creative({'creative_imports': {'run': str(public)}})
                self.assertEqual(read_json(public.with_name('knowledge-import.json'))['status'], 'rejected')

    def test_linux_creative_import_uses_exact_native_revision_and_attested_baritone(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            backlog = Backlog.__new__(Backlog)
            backlog.qa = root
            report = root / 'expedition-survival.portal'
            report.mkdir()
            native_revision, overlay = 'b' * 40, 'c' * 64
            (report / 'source-build.txt').write_text(
                f'Revision {native_revision}\nBaritone 1.17.0 SHA-256 {overlay}\n')
            (report / 'campaign-launch').write_text('stage=portal\nwalk_driver=baritone\n')
            (report / 'playtest.log').write_text(f'[2026-12-13T12:03:35Z] {LAUNCH_PASS}\n')
            (report / 'game.log').write_text('Expedition Nether round trip passed: dog=example\n')
            receipt = root / 'creative-result.json'
            result = {'report': str(report), 'host': 'linux', 'outcome': 'pass', 'baritone_sha256': 'd' * 64}
            payload = {'revision': 'a' * 40, 'native_revision': native_revision,
                       'scenario': 'creative-portal-round-trip', 'segments': {'portal': {'runs': [result]}}}
            imported = receipt.with_name('knowledge-import.json')

            def sync():
                write_json(receipt, payload)
                pending = {'creative_imports': {'one': str(receipt)}}
                backlog.sync_creative(pending)
                self.assertEqual(pending['creative_imports'], {})
                return read_json(imported)

            self.assertEqual(sync()['status'], 'rejected')
            result['baritone_sha256'] = overlay
            self.assertEqual(sync(), {'reports': 1, 'creative_evidence_added': 1, 'native_runs_added': 1})
            self.assertEqual(sync()['creative_evidence_added'], 0)
            with sqlite3.connect(root / KNOWLEDGE_DATABASE) as db:
                self.assertEqual(db.execute('SELECT run_id FROM creative_evidence').fetchall(),
                                 [('linux:expedition-survival.portal',)])
            payload['hosts'] = ['mac']
            self.assertEqual(sync()['status'], 'rejected')
            payload.update(hosts=['linux'], platform='linux')
            self.assertEqual(sync()['creative_evidence_added'], 0)
            findings = creative_findings(root / KNOWLEDGE_DATABASE)
            self.assertEqual([(row['failure_kind'], row['outcome'], row['runs']) for row in findings],
                             [('companion-dimension-travel', 'pass', 1)])
