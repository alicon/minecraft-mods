from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import java_feeding as feeding
import native_replay as replay
from incidents import report_events
from supervisor import read_json, write_json

OWNER = 'abcd1234-0000-0000-0000-0123456789ab'
DOG = 'abcd1234-0000-0000-0000-0123456789cd'
BASE, FIX, FIXTURE, PATCH = 'a' * 40, 'b' * 40, 'c' * 64, 'd' * 64
INCIDENT = '3' * 16
START = 1_800_000_000


class NativeFeedingTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)

    def report(self, log, name='expedition-survival.test'):
        path = self.home / 'mac-java-reports' / name
        path.mkdir(parents=True)
        (path / 'campaign-launch').write_text('mode=staged\nstage=feeding\n')
        (path / 'feeding-fixture-build').write_text(f'{BASE} {FIXTURE}\n')
        (path / 'feeding-companion').write_text(DOG)
        (path / 'status').write_text('finished')
        (path / 'game.log').write_text(
            f'Expedition Survival ready: seed=14721 world=Codex Expedition Survival owner={OWNER}\n{log}\n')
        return path

    def test_fixed_verifier_requires_matching_revision_seed_fixture_and_original_dog(self):
        report = self.report(f'Expedition native feeding passed: dog={DOG} health=8.0 mutton=1\nBUILD SUCCESSFUL in 7s')
        outcome = feeding.proof(report, revision=BASE, seed=14721, digest=FIXTURE, code=0)
        self.assertEqual((outcome['outcome'], outcome['dog'], outcome['health']), ('passed', DOG, 8.0))
        self.assertIsNone(feeding.proof(report, revision=FIX))
        self.assertIsNone(feeding.proof(report, seed=3))
        self.assertIsNone(feeding.proof(report, digest=PATCH))
        (report / 'feeding-companion').write_text(OWNER)
        self.assertIsNone(feeding.proof(report))

    def test_windows_split_native_logs_prove_the_same_fixture_failure(self):
        report = self.report(f'AssertionError: {feeding.CHASE_MISSING}')
        (report / 'game-stderr.log').write_text('BUILD FAILED in 3s\n')
        self.assertEqual(feeding.proof(report, code=1)['failure_kind'], 'fixture')
        self.assertIsNone(feeding.proof(report, code=0))

    def test_reports_distinguish_fixture_failure_product_assertion_and_incomplete_log(self):
        baseline = self.report(f'AssertionError: {feeding.CHASE_MISSING}\nBUILD FAILED in 3s')
        game = self.report(f'AssertionError: {feeding.FAILED_ASSERTIONS[1]}\nBUILD FAILED in 3s',
                           'expedition-survival.product')
        controller = self.report(f'AssertionError: {feeding.FAILED_ASSERTIONS[3]}\nBUILD FAILED in 3s',
                                 'expedition-survival.controller')
        monitored = self.home / 'meta-supervisor/native-evaluations/job/monitor-abc/reports'
        monitored.mkdir(parents=True)
        controller.rename(monitored / controller.name)
        self.report('BUILD FAILED in 5s', 'expedition-survival.setup')
        reports = {row['run']: row for row in report_events(self.home, int((baseline / 'game.log').stat().st_mtime))}
        self.assertEqual(set(reports), {baseline.name, game.name, controller.name})
        self.assertEqual(reports[baseline.name]['kind'], 'Harness transition')
        self.assertEqual(reports[game.name]['kind'], 'Product assertion')
        self.assertEqual(reports[controller.name]['native_trial']['failure_kind'], 'controller')
        self.assertEqual(reports[baseline.name]['native_trial']['revision'], BASE)

    def test_candidate_can_move_animals_without_rewriting_native_assertions(self):
        baseline = b'dog.setPos(Vec3.atBottomCenterOf(camp.east(7)));\nsheep.setPos(Vec3.atBottomCenterOf(camp.east(12)));\nassertCondition();'
        candidate = baseline.replace(b'east(7)', b'east(4)').replace(b'east(12)', b'east(7)')
        self.assertEqual(feeding.offsets_only(baseline, candidate),
                         {'baseline': [7, 12], 'candidate': [4, 7]})
        with self.assertRaisesRegex(ValueError, 'bounded spawn offsets'):
            feeding.offsets_only(baseline, candidate.replace(b'assertCondition', b'forceSuccess'))
        with self.assertRaisesRegex(ValueError, 'bounded spawn offsets'):
            feeding.offsets_only(baseline, candidate.replace(b'east(7)', b'east(10)'))

    def test_isolation_can_disable_only_structure_scenting_and_carries_the_applied_hash(self):
        profile = b'{"structureScentingEnabled": false}\n'
        digest = feeding.isolation_digest(profile)
        with self.assertRaisesRegex(ValueError, 'only disable incidental structure scenting'):
            feeding.isolation_digest(b'{"structureScentingEnabled": false, "feedingEnabled": false}')
        report = self.report(f'Expedition native feeding passed: dog={DOG} health=8.0 mutton=1\nBUILD SUCCESSFUL in 6s')
        receipt = report / 'feeding-fixture-config'
        receipt.write_text(digest + '\n')
        self.assertEqual(feeding.proof(report)['fixture_config_sha256'], digest)
        self.assertNotIn('fixture_config_stage', feeding.proof(report))
        receipt.write_text(f'gradle-v1 {digest}\n')
        self.assertEqual(feeding.proof(report)['fixture_config_stage'], 'gradle-v1')
        receipt.write_text('unverified\n')
        self.assertIsNone(feeding.proof(report))

    def test_pre_task_profile_failure_is_preserved_before_retry(self):
        path = self.home / 'evaluation.json'
        trial = {'fixture_config_sha256': FIXTURE, 'assertion': feeding.CHASE_MISSING}
        old = {'state': 'withheld', 'trials': {'candidate': trial}, 'reason': 'failed'}
        resumed = replay.retry_discarded_profile(path, old)
        self.assertEqual((resumed['state'], resumed['trials']), ('queued', {}))
        archived = path.with_name('pre-task-config-evaluation.json')
        self.assertEqual(read_json(archived), old)
        self.assertEqual(replay.retry_discarded_profile(path, old), resumed)
        new = {**old, 'trials': {'candidate': {**trial, 'fixture_config_stage': 'gradle-v1'}}}
        self.assertEqual(replay.retry_discarded_profile(path, new), new)

    def test_only_windows_post_release_reports_feed_new_incidents(self):
        report = self.report(f'AssertionError: {feeding.CHASE_MISSING}\nBUILD FAILED in 4s')
        windows = self.home / 'meta-supervisor/windows-native-feeding/qualifying'
        windows.mkdir(parents=True)
        report = report.rename(windows / report.name)
        (report / 'client-exit-code').write_text('1\n')
        now = int((report / 'game.log').stat().st_mtime)
        self.assertEqual(list(report_events(self.home, now)), [])
        evaluation = self.home / 'meta-supervisor/native-evaluations/release/evaluation.json'
        evaluation.parent.mkdir(parents=True)
        write_json(evaluation, {'windows_monitoring': [{'report': str(report.relative_to(self.home))}]})
        [event] = report_events(self.home, now)
        self.assertEqual(event['platform'], 'Windows · Java')
        self.assertEqual(event['kind'], 'Harness transition')
        self.assertEqual(replay.recipe({'platform': event['platform'], 'latest': event}), event['native_trial'])


class NativeStateTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.meta = self.home / 'meta-supervisor'
        self.directory = self.meta / 'native-evaluations'
        self.path = self.directory / f'{INCIDENT}-{FIX}' / 'evaluation.json'
        self.path.parent.mkdir(parents=True)
        self.proposal = self.meta / 'incident-receipts' / (INCIDENT + '.pr.json')
        self.proposal.parent.mkdir()
        write_json(self.proposal, {'base_revision': BASE, 'candidate_revision': FIX, 'patch_sha256': PATCH,
                   'branch': f'codex/qa-incident-{INCIDENT}', 'review': {'decision': 'ready_for_native'}})
        self.state = {'recipe': feeding.RECIPE, 'state': 'queued', 'seed': 14721,
                      'baseline': BASE, 'candidate': FIX, 'incident': INCIDENT, 'patch_sha256': PATCH, 'trials': {}}
        self.identity = {'owner': OWNER, 'bridge_sha256': PATCH, 'launcher_sha256': FIXTURE}

    def execute(self, run, now):
        replay.step(self.home, self.meta, self.proposal, self.state, self.path, now, 0, run=run)
        self.state = read_json(self.path)

    def test_pending_review_waits_without_interrupting_the_native_queue(self):
        write_json(self.meta / 'incidents.json', {'incidents': {INCIDENT: {
            'platform': 'Mac · Java', 'latest': {'native_trial': {
                'recipe': feeding.RECIPE, 'assertion': feeding.CHASE_MISSING, 'failure_kind': 'fixture',
                'revision': BASE, 'seed': 14721, 'fixture_sha256': FIXTURE, 'run': 'baseline',
            }},
        }}})
        reviewed = read_json(self.proposal)
        pending = {**reviewed, 'review': None}
        write_json(self.proposal, pending)
        self.assertIsNone(replay.read_job(self.meta, self.proposal))
        self.assertFalse(replay.still_reviewed(pending, self.state))
        write_json(self.proposal, reviewed)
        self.assertEqual(replay.read_job(self.meta, self.proposal)['candidate'], FIX)

    def test_known_failure_seed_takes_priority_over_an_adjacent_guard(self):
        trial = {'recipe': feeding.RECIPE, 'failure_kind': 'fixture', 'assertion': feeding.CHASE_MISSING,
                 'revision': BASE, 'seed': 14723, 'fixture_sha256': FIXTURE, 'run': 'first-failure'}
        earlier = {**trial, 'seed': 14726, 'run': 'other-failure'}
        write_json(self.meta / 'incidents.json', {'incidents': {INCIDENT: {
            'platform': 'Mac · Java', 'latest': {'native_trial': trial},
            'history': [{'native_trial': earlier}],
        }}})
        job = replay.read_job(self.meta, self.proposal)
        self.assertEqual(job['guard_seed'], 14726)
        self.assertEqual([replay.monitor_seed(job, index) for index in range(4)], [14724, 14725, 14727, 14728])

    def test_comparison_recovers_from_runner_failure_and_promotes_after_guard(self):
        def red(_home, _meta, _proposal, _job, stage, _folder, _lease, guard_seed=None):
            self.assertEqual((stage, guard_seed), ('baseline', None))
            return dict(self.identity, outcome='failed', failure_kind='fixture', assertion=feeding.CHASE_MISSING,
                        revision=BASE, seed=14721, fixture_sha256=FIXTURE)
        def green(_home, _meta, _proposal, _job, stage, _folder, _lease, guard_seed=None):
            self.assertEqual(guard_seed, 14722 if stage == 'guard' else None)
            return dict(self.identity, outcome='passed', revision=FIX, seed=guard_seed or 14721, fixture_sha256=PATCH)
        self.execute(lambda *args, **kwargs: None, START)
        self.assertEqual(self.state['state'], 'waiting')
        self.assertFalse(self.state['trials'])
        self.execute(red, START + 300)
        self.execute(green, START + 360)
        self.assertEqual(self.state['state'], 'comparing')
        self.execute(green, START + 420)
        self.assertEqual(list(self.state['trials']), ['baseline', 'candidate', 'guard'])
        release = self.directory / 'java-feeding-release.json'
        self.assertFalse(release.exists())
        receipts = [{'state': 'verified', 'native': self.state['trials'][stage], 'launchers': {'runner': PATCH}}
                    for stage in replay.TRIALS]
        with patch.object(replay, 'pin_pair', return_value=(self.home, {})), \
                patch.object(replay.windows, 'stage', return_value={'sha256': PATCH}), \
                patch.object(replay, 'windows_receipt', side_effect=[{}, *receipts]):
            self.execute(green, START + 480)
            self.assertEqual(self.state['state'], 'awaiting_windows')
            self.assertFalse(release.exists())
            for now in (540, 600, 660):
                self.execute(green, START + now)
        self.assertEqual(self.state['state'], 'promoted')
        self.assertEqual(read_json(release)['active'], FIX)
        self.assertEqual(read_json(release)['qualified_hosts'], ['Mac · Java', 'Windows · Java'])

    def test_windows_execution_budget_starts_when_the_queued_job_dispatches(self):
        pool = self.home / 'dads-beast'
        pool.mkdir(exist_ok=True)
        request = {'revision': BASE, 'seed': 14721, 'sha256': PATCH,
                   'launchers': {'runner': PATCH}, 'expires_at': START + replay.windows.REQUEST_LIMIT}
        inbox = pool / replay.windows.MANAGED
        write_json(inbox, request)
        comparison = {**self.state, 'state': 'awaiting_windows', 'windows_started_at': START,
                      'windows_request': request, 'trials': {'baseline': {'revision': BASE, 'seed': 14721}}}
        later = request['expires_at'] + 30
        replay.compare_windows(self.home, self.meta, self.proposal, comparison, self.path, later)
        self.assertEqual(comparison['state'], 'awaiting_windows')
        self.assertEqual(read_json(inbox), {**request, 'expires_at': later + replay.windows.REQUEST_LIMIT})
        self.assertNotIn('windows_request_dispatched_at', comparison)

        key = f'{BASE}:14721:{PATCH}'
        write_json(pool / 'ratchet-ledger.json', {'windows_native_feeding': {
            key: {'port': 29100, 'attempts': 3, 'retry_at': later + 60},
        }})
        log = pool / f'pool-logs/win-29100-rules-staged-feeding-{BASE}.log'
        log.parent.mkdir()
        log.write_text('MushroomQA-Pool-29100 submitted.\n')
        dispatched = later + 30
        replay.compare_windows(self.home, self.meta, self.proposal, comparison, self.path, dispatched)
        self.assertEqual(comparison['windows_request_dispatched_at'], dispatched)
        replay.compare_windows(self.home, self.meta, self.proposal, comparison, self.path,
                               dispatched + replay.windows.REQUEST_LIMIT)
        self.assertEqual(comparison['state'], 'withheld')

    def test_only_recent_observed_regressions_on_two_seeds_roll_back_the_release(self):
        native = dict(self.identity, fixture_sha256=FIXTURE)
        write_json(self.path, dict(self.state, state='promoted', monitored_at=START,
                                   trials={'candidate': native}))
        write_json(self.path.with_name(self.proposal.name), read_json(self.proposal))
        release = self.directory / 'java-feeding-release.json'
        write_json(release, {'active': FIX, 'previous': BASE, 'job': str(self.path.relative_to(self.home))})
        def regression(_home, _meta, _proposal, _job, stage, _folder, _lease, guard_seed=None):
            self.assertEqual(stage, 'monitor')
            return dict(native, seed=guard_seed, outcome='failed', failure_kind='fixture')
        with patch.object(replay, 'run_variant', side_effect=regression):
            replay.monitor(self.home, self.meta, self.directory, START + replay.GUARD_INTERVAL, 0)
            self.assertEqual(read_json(release)['active'], FIX)
            verify_at = START + replay.GUARD_INTERVAL + replay.CONFIRM_REGRESSION_INTERVAL
            replay.monitor(self.home, self.meta, self.directory, verify_at - 1, 0)
            self.assertEqual(read_json(release)['active'], FIX)
            replay.monitor(self.home, self.meta, self.directory, verify_at, 0)
        self.assertEqual(read_json(release)['active'], BASE)
        self.assertEqual(read_json(self.path)['state'], 'rolled_back')
        revision = 'e' * 40
        trials = {stage: native for stage in replay.TRIALS}
        next_job = dict(self.state, baseline=FIX, candidate=revision, state='verified', trials=trials, windows_trials=trials)
        next_file = self.directory / f'{INCIDENT}-{revision}' / 'evaluation.json'
        next_file.parent.mkdir()
        replay.promote(self.home, next_job, next_file, verify_at + 1)
        replacement = read_json(release)
        self.assertEqual((replacement['active'], replacement['previous']), (revision, BASE))

    def test_windows_regressions_roll_back_shared_release_after_distinct_seeds(self):
        native = {'owner': OWNER, 'revision': FIX, 'bridge_sha256': PATCH, 'fixture_sha256': FIXTURE}
        accepted = {'native': native, 'launchers': {'runner': PATCH}}
        write_json(self.path, dict(self.state, state='promoted', windows_trials={'candidate': accepted},
                                   windows_monitor_request={'seed': 14723}))
        write_json(self.path.with_name(self.proposal.name), read_json(self.proposal))
        release = self.directory / 'java-feeding-release.json'
        write_json(release, {'active': FIX, 'previous': BASE, 'job': str(self.path.relative_to(self.home))})

        def red(_home, staged):
            return {'state': 'verified', 'launchers': accepted['launchers'],
                    'native': dict(native, seed=staged['seed'], outcome='failed', failure_kind='fixture')}

        with patch.object(replay, 'windows_receipt', side_effect=red), patch.object(replay, 'eligible', return_value=True), \
                patch.object(replay, 'pin_pair', return_value=(self.home, {})), \
                patch.object(replay.windows, 'stage', return_value={'seed': 14724}) as stage:
            replay.monitor_windows(self.home, self.meta, self.directory, START)
            self.assertEqual(read_json(release)['active'], FIX)
            replay.monitor_windows(self.home, self.meta, self.directory, START + replay.CONFIRM_REGRESSION_INTERVAL)
            stage.assert_called_once_with(self.home, self.home, FIX, 14724)
        self.assertEqual(read_json(release)['active'], BASE)
        self.assertEqual(read_json(self.path)['state'], 'rolled_back')


if __name__ == '__main__':
    unittest.main()
