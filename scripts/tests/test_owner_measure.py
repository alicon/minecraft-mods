from concurrent.futures import ThreadPoolExecutor
import fcntl
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

QA = Path(__file__).resolve().parents[2] / 'tools/mushroom-qa'
sys.path.insert(0, str(QA))
import measure


class OwnerMeasureTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.meta = self.home / 'meta-supervisor'
        self.meta.mkdir()
        self.spec = dict(host='linux', base='1' * 40, candidate='2' * 40,
                         stage='reach-portal-room', pairs=30, issue=301,
                         public_roster='3' * 64, held_out_commitment='4' * 64,
                         gate_home='feature-evidence/round.k2X7/gate-home',
                         declaration='https://github.com/alicon/minecraft-mods/issues/301#issuecomment-1')
        measure.write_json(self.meta / 'declared-round.json', self.spec)
        self.stage = self.spec['stage']
        self.candidate = self.spec['candidate']
        self.path = self.home / self.spec['gate_home'] / 'bench/gates' / (self.candidate + '.json')
        self.path.parent.mkdir(parents=True)
        self.row = dict(host='linux', base=self.spec['base'], candidate=self.candidate, scope=[self.stage],
                        tick_rate=20, watcher_enabled=False, prepared_cohort_size=30,
                        prepared_ladder={'sha256': self.spec['public_roster']},
                        reason='Benchmark evaluation in progress', verdict='REJECT')

    def publish(self):
        self.path.write_text(json.dumps(dict(version=2, candidate=self.candidate, hosts=dict(linux=self.row))))

    def test_measure_reads_the_current_runtime_declaration_on_each_tick(self):
        path = self.meta / 'declared-round.json'
        self.assertEqual(measure.reconcile(self.home)['declared_gate']['candidate'], self.candidate)
        measure.write_json(path, dict(self.spec, candidate='5' * 40))
        self.assertEqual(measure.reconcile(self.home)['declared_gate']['candidate'], '5' * 40)
        path.unlink()
        self.assertIsNone(measure.reconcile(self.home)['declared_gate'])

    def read(self):
        self.publish()
        return measure.declared_round(self.home, self.spec)

    def complete(self):
        segment = dict(base_counts=dict(passes=15, trials=30), candidate_counts=dict(passes=18, trials=30),
                       base_rate=.5, candidate_rate=.6)
        cohort = dict(suite_sha256='a' * 64, bridge_sha256='b' * 64, segments={self.stage: segment}, claims={self.stage: .05}, invalid_segments=[])
        self.row.update(cohort, completed_at='2026-12-09T02:00:00Z', reason='final', verdict='PASS',
                        measured_scope=[self.stage], held_out=cohort.copy(),
                        held_out_roster={'sha256': self.spec['held_out_commitment']})

    def test_running_and_interrupted_are_pending_and_only_named_aggregate_is_read(self):
        with patch.object(measure, 'read_json', wraps=measure.read_json) as reader:
            result = self.read()
            reader.assert_called_once_with(self.path)
        self.assertEqual(result['state'], 'in progress')
        self.assertNotIn('verdict', result)
        self.row['reason'] = 'Evaluation incomplete. See the private host evidence.'
        self.assertEqual(self.read()['state'], 'awaiting completed evidence')
        self.assertNotIn('REJECT', json.dumps(self.read()))

    def test_mismatched_inputs_do_not_acquire_or_publish_a_round(self):
        for key, wrong in [('base', 'b' * 40), ('candidate', 'a' * 40), ('host', 'mac'),
                           ('prepared_ladder', {}), ('watcher_enabled', True), ('prepared_cohort_size', 29),
                           ('scope', ['other'])]:
            with self.subTest(key=key), patch.dict(self.row, {key: wrong}):
                self.assertEqual(self.read()['state'], 'awaiting matching aggregate')
        self.path.unlink()
        self.path.symlink_to(self.home / 'held-out.json')
        with patch.object(measure, 'read_json', side_effect=AssertionError('followed linked evidence')):
            self.assertEqual(measure.declared_round(self.home, self.spec)['state'], 'awaiting matching aggregate')

    def test_rejects_traversal_and_private_gate_directories(self):
        for component in ('..', '.hidden', 'held-out', 'sealed', 'private'):
            root = f'feature-evidence/{component}/gate-home'
            with self.subTest(root=root), self.assertRaisesRegex(ValueError, 'Invalid public gate declaration'):
                measure.declared_round(self.home, dict(self.spec, gate_home=root))

    def test_terminal_aggregate_requires_both_cohorts_and_projects_only_public_scores(self):
        self.complete()
        self.row['held_out']['unpublished'] = 'private-canary'
        for verdict in ('PASS', 'REJECT'):
            self.row['verdict'] = verdict
            result = self.read()
            self.assertEqual((result['verdict'], result['public_base_passes'], result['public_candidate_passes']),
                             (verdict, 15, 18))
            self.assertNotIn('private-canary', json.dumps(result))
        for field, value in [('held_out_roster', {}), ('held_out', {}), ('invalid_segments', [self.stage]),
                             ('measured_scope', []), ('claims', {})]:
            with self.subTest(field=field), patch.dict(self.row, {field: value}):
                self.assertNotIn('verdict', self.read())
        with patch.dict(self.row, reason='Benchmark evaluation in progress'):
            self.assertNotIn('verdict', self.read())
        self.row['segments'][self.stage]['candidate_counts']['trials'] = 29
        self.assertNotIn('verdict', self.read())

    def test_concurrent_ticks_and_restart_write_one_identical_snapshot(self):
        self.publish()
        with patch.object(measure, 'write_json', wraps=measure.write_json) as writer:
            with ThreadPoolExecutor(4) as pool:
                results = list(pool.map(lambda _: measure.reconcile(self.home), range(8)))
            self.assertEqual(writer.call_count, 1)
        persisted = json.loads((self.meta / 'owner-digest.json').read_text())
        self.assertTrue(all(x == persisted for x in results))
        self.assertEqual(persisted['shipped']['linux']['state'], 'awaiting verified pin')
        self.assertEqual(measure.reconcile(self.home), persisted)

    def test_standing_candidate_uses_only_the_recorded_generation(self):
        (self.home / 'knowledge').mkdir()
        self.complete()
        self.publish()
        standard = self.home / 'bench/gates' / self.path.name
        standard.parent.mkdir(parents=True)
        standard.write_bytes(self.path.read_bytes())
        digest = measure.sha256(json.dumps(self.row, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        with sqlite3.connect(self.home / 'knowledge/knowledge.sqlite3') as db:
            db.executescript("""
                CREATE TABLE candidate_bet(issue,lane,base,candidate,state,updated_at,generation);
                CREATE TABLE gate_generation(candidate,base,host,receipt_sha256,generation);
            """)
            db.execute("INSERT INTO candidate_bet VALUES(530,'linux',?,?,'passed',0,1)",
                       (self.spec['base'], self.candidate))
            db.execute("INSERT INTO gate_generation VALUES(?,?,'linux',?,1)",
                       (self.candidate, self.spec['base'], digest))
        observed = measure.candidate_queue(self.home)
        self.assertEqual(observed['last_measured']['verdict'], 'PASS')
        self.row.update(verdict='REJECT', reason='Benchmark evaluation in progress')
        self.publish()
        standard.write_bytes(self.path.read_bytes())
        self.assertNotIn('last_measured', measure.candidate_queue(self.home))

    def test_movement_requires_a_completed_comparison_on_the_exact_release_pair(self):
        base = self.spec['base']
        work = self.home / 'releases' / ('linux-java-' + self.candidate)
        work.mkdir(parents=True)
        measure.write_json(work / 'release.json', dict(id=work.name, target='linux-java', revision=self.candidate,
                                                       based_on=base, status='live'))
        key = measure.sha256(f'{base}:{self.candidate}:{self.stage}'.encode()).hexdigest()
        comparison = work.parent / 'java-comparisons' / key
        comparison.mkdir(parents=True)
        results = {self.stage: dict(complete=True, pairs=8, base_wins=5, candidate_wins=6)}
        measure.write_json(work / 'post-release.json', dict(comparison=str(comparison), results=results,
                                                            at='2026-12-09T02:00:00Z'))
        measure.write_json(comparison / 'summary.json', results)
        plan = dict(host='linux', base=base, candidate=self.candidate, stages=[self.stage], needed_per_stage=8)
        measure.write_json(comparison / 'plan.json', plan)
        self.assertEqual(measure.latest_comparison(self.home)['stages'][self.stage]['candidate_passes'], 6)
        measure.write_json(comparison / 'plan.json', dict(plan, candidate=base))
        self.assertNotIn('stages', measure.latest_comparison(self.home))
        measure.write_json(comparison / 'plan.json', plan)
        pin = {'linux': {'revision': self.candidate, 'previous': base}}
        measure.write_json(work / 'qualification.json', dict(revision=self.candidate, target='linux-java',
                                                             stages=[self.stage]))
        self.assertEqual(measure.ship_comparison_progress(self.home, pin), {})
        (work / 'post-release.json').unlink()
        measure.write_json(comparison / 'summary.json', {self.stage: dict(complete=False, pairs=3)})
        progress = measure.ship_comparison_progress(self.home, pin)['linux']
        self.assertEqual((progress['state'], progress['pairs'][self.stage]), ('started', 3))
        measure.write_json(comparison / 'plan.json', dict(plan, candidate=base))
        progress = measure.ship_comparison_progress(self.home, pin)['linux']
        self.assertEqual((progress['state'], progress['pairs'][self.stage]), ('queued', 0))

    def test_locked_comparison_is_visible_even_after_both_live_pins_move_on(self):
        base = self.spec['base']
        work = self.home / 'releases' / f'mac-java-{self.candidate}'
        work.mkdir(parents=True)
        measure.write_json(work / 'release.json', dict(id=work.name, target='mac-java', revision=self.candidate,
                                                       based_on=base, status='live'))
        measure.write_json(work / 'qualification.json', dict(revision=self.candidate, target='mac-java',
                                                             stages=[self.stage]))
        directory = measure.comparison_directory(self.home, base, self.candidate, [self.stage])
        directory.mkdir(parents=True)
        plan = dict(base=base, candidate=self.candidate, stages=[self.stage], host='linux', needed_per_stage=8)
        measure.write_json(directory / 'plan.json', plan)
        pin = dict(previous=base, revision=self.candidate)
        self.assertEqual(measure.ship_comparison_progress(self.home, {'mac': pin})['mac']['state'], 'planned')
        status = self.home / 'release-autopilot/compare-status.json'
        status.parent.mkdir()
        owner = dict(mode='compare', phase='comparing', target='mac-java', revision=self.candidate,
                     step='pairs:' + self.stage, updated_at='2026-12-12T17:16:16Z')
        measure.write_json(status, owner)

        def active():
            new_pin = dict(previous=self.candidate, revision='a' * 40)
            return measure.active_ship_comparison(self.home, {'mac': new_pin})

        lock = directory / 'comparison.lock'
        self.assertIsNone(active())
        self.assertFalse(lock.exists())
        with lock.open('w') as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            self.assertEqual(active()['current_for'], [])
            self.assertEqual(active()['pairs'][self.stage], 0)
            measure.write_json(directory / 'summary.json', {self.stage: {'pairs': 2}})
            self.assertEqual(active()['pairs'][self.stage], 2)
            self.assertEqual(measure.active_ship_comparison(self.home, {'linux': pin})['current_for'], ['linux'])
            for change in [dict(step='pairs:other'), dict(phase='idle'), dict(revision='../private'),
                           dict(target='windows-java'), dict(mode='promote')]:
                measure.write_json(status, dict(owner, **change))
                self.assertIsNone(active())
            measure.write_json(status, owner)
            measure.write_json(directory / 'plan.json', dict(plan, base='f' * 40))
            self.assertIsNone(active())
            measure.write_json(directory / 'plan.json', plan)
        self.assertIsNone(active(), 'an old status file must not claim an active comparison')
        lock.unlink()
        other = self.home / 'unrelated.lock'
        lock.symlink_to(other)
        with other.open('w') as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            self.assertIsNone(active())

    def test_current_arm_uses_the_comparison_process_and_its_held_linux_seat(self):
        pool = self.home / 'dads-beast'
        pool.mkdir()
        seat = pool / 'bench-linux-2.lock'
        owner_file = pool / (seat.name + '.owner.json')
        progress = dict(base=self.spec['base'], candidate=self.candidate, pairs={self.stage: 2})
        status = dict(pid=300, updated_at='2026-12-12T17:16:16Z')
        fixture = 'seed--423-a9270188e85c7bd4'
        since = '2026-12-12T17:17:02Z'
        for side in ('candidate', 'base'):
            key = f'{self.stage}-{fixture}-{side}'
            work = self.home / key
            work.mkdir()
            owner = dict(pid=300, role='release-compare', owner_script='java_autopilot.py', lock=seat.name,
                         slot=2, host='linux', revision=progress[side], target=key, acquired_at=since)
            request = dict(segment=self.stage, fixture=fixture, revision=progress[side], slot=2)
            job = work / 'linux-job.json'
            measure.write_json(job, dict(request=request, slot=2))
            measure.write_json(owner_file, owner)

            def arm():
                return measure.current_arm(self.home, self.home, progress, status)

            with seat.open('w') as stream:
                fcntl.flock(stream, fcntl.LOCK_EX)
                self.assertEqual(arm(), dict(stage=self.stage, side=side, since=since))
                for change in (dict(pid=400), dict(revision='a' * 40), dict(role='gate'),
                               dict(target='../private'), dict(slot=3), dict(acquired_at='2025-01-01T12:12:12Z')):
                    measure.write_json(owner_file, dict(owner, **change))
                    self.assertIsNone(arm())
                measure.write_json(owner_file, owner)
                measure.write_json(job, dict(request=dict(request, segment='other'), slot=2))
                self.assertIsNone(arm())
                measure.write_json(job, dict(request=request, slot=2))
                (work / 'scored.json').touch()
                self.assertIsNone(arm())
                (work / 'scored.json').unlink()
            self.assertIsNone(arm(), 'a stale owner file must not imply a running game')

    def test_bedrock_digest_matches_current_pins_and_separates_partial_comparisons(self):
        mac, linux = self.home / 'mac-bedrock', self.home / 'background-bedrock'
        releases = self.home / 'releases'
        for folder in (mac, linux, releases):
            folder.mkdir()
        at = '2026-12-09T02:00:00Z'
        observed = '2026-12-09T02:01:00Z'
        base, revision = self.spec['base'], self.candidate
        runner_hashes = {'runner.py': '7' * 64}
        measure.write_json(releases / 'production-mac-bedrock.json', dict(
            candidate=f'mac-bedrock-{revision}', revision=revision, at=at, bench_source=runner_hashes))
        measure.write_json(mac / 'bench-source.json', dict(revision=revision, files=runner_hashes))
        measure.write_json(releases / 'production-background-bedrock.json', dict(
            candidate=f'background-bedrock-{revision}', revision=revision, previous_pin=base, at=at,
            bundle_sha256='8' * 64, addon_sha256='9' * 64, native={'verified': True}))
        measure.write_json(linux / 'config.json', dict(
            bundle_sha256='8' * 64, linux_gameplay=dict(revision=revision, addon_sha256='9' * 64)))

        run = 'mac-bedrock-20261209T020100000000Z'
        receipt = mac / 'evidence' / run / 'mac-bedrock-result.json'
        receipt.parent.mkdir(parents=True)
        last = dict(run=run, revision=base, status='passed', observed_at=observed)
        for rev in (base, revision):
            last['revision'] = rev
            measure.write_json(mac / 'rotation.json', {'result': last})
            measure.write_json(receipt, last)
            evidence = measure.reconcile(self.home)['bedrock']
            expected = 'passed' if rev == revision else 'awaiting first result'
            self.assertEqual(evidence['mac']['scheduled']['state'], expected)
            self.assertEqual(evidence['linux']['comparison']['state'], 'queued')

        work = measure.comparison_dir(self.home, base, revision, measure.DEFAULT_CASES)
        work.mkdir(parents=True)
        plan = dict(base=base, candidate=revision, platform='linux-bedrock',
                    cases=list(measure.DEFAULT_CASES), pairs_per_case=measure.PAIRS_PER_CASE)
        measure.write_json(work / 'plan.json', plan)
        score = dict(pairs=1, base_passes=1, candidate_passes=1, complete=True)
        summary = {case: score for case in measure.DEFAULT_CASES}
        measure.write_json(work / 'summary.json', summary)
        self.assertEqual(measure.reconcile(self.home)['bedrock']['linux']['comparison']['state'],
                         'insufficient evidence')

        summary = {case: dict(score, pairs=measure.PAIRS_PER_CASE) for case in measure.DEFAULT_CASES}
        measure.write_json(work / 'summary.json', summary)
        self.assertEqual(measure.reconcile(self.home)['bedrock']['linux']['comparison']['state'], 'complete')
        measure.write_json(work / 'plan.json', dict(plan, candidate=base))
        self.assertEqual(measure.reconcile(self.home)['bedrock']['linux']['comparison']['state'], 'queued')

    def test_public_pass_needs_matching_review_frames_and_published_worker_receipt(self):
        trial = self.home / 'bench/runs' / self.candidate / self.stage / 'seed-42-a/when/expedition-survival.test'
        (trial / 'progress-screenshots').mkdir(parents=True)
        frame = '95-deep-0001.png'
        (trial / 'progress-screenshots' / frame).touch()
        (trial / 'source-build.txt').write_text('Revision ' + self.candidate)
        (trial / 'status').write_text('finished')
        (trial / 'campaign-launch').write_text('mode=restore\nstage=prepared-stronghold\nwalk_driver=baritone')
        (trial / 'start').touch()
        (trial / 'playtest.log').write_text('Started the Survival controller. Stage prepared-stronghold, policy rules.\n'
                                            '[time] Verification | The native game test passed.\n'
                                            'Benchmark native | Expedition native stronghold passed: ' + self.stage)
        slug = 'hollow-arrival'
        review = trial / 'visual-review.json'
        measure.write_json(review, dict(evidence_frames=[frame], rule='Explore other exits.', player_would='Turn.',
                                        confidence=.95, **{'class': slug}))
        cases = self.meta / 'visual-classes'
        cases.mkdir()
        measure.write_json(cases / (slug + '.json'), dict(slug=slug, issue=728, status='waiting',
                           filed_proofs=[trial.name, 'expedition-survival.b', 'expedition-survival.c']))
        event = dict(run=trial.name, at=1, report=str(review.relative_to(self.home)), **{'class': slug})
        measure.write_json(self.meta / 'incidents.json', dict(incidents=dict(a=dict(scope='visual', scenario=slug,
                                                                                     history=[event]))))
        claim = measure.sha256(str(trial).encode()).hexdigest()[:24]
        worker = self.home / 'tight-loop/workers' / claim
        worker.mkdir(parents=True)
        link = 'https://github.com/alicon/minecraft-mods/issues/553#issuecomment-123'
        measure.write_json(worker / 'receipt.json', dict(evidence=str(trial), result=link))
        worst, mismatch = measure.visual_findings(self.home, measure.aggregate)
        self.assertEqual((worst['behavior'], mismatch['review']), (slug, link))
        (trial / '.mushroom-private-benchmark').touch()
        self.assertIsNone(measure.visual_findings(self.home, measure.aggregate)[1])
        (self.meta / 'incidents.json').unlink()
        self.assertEqual(measure.visual_findings(self.home, measure.aggregate)[0]['behavior'], slug)

    def test_measured_class_remains_visible_after_closure(self):
        cases = self.meta / 'visual-classes'
        cases.mkdir()
        def arm(prefix, count):
            return [dict(run=prefix + str(i), outcome='present' if i < count else 'absent',
                         url=f'https://github.com/alicon/minecraft-mods/issues/553#issuecomment-{i+1}')
                    for i in range(3)]
        batch = dict(finished=1, disposition='closed', pin=dict(revision=self.candidate),
                     before=arm('a', 3), after=arm('b', 1))
        case = dict(slug='hollow-arrival', issue=728, anchor=dict(revision=self.spec['base']), batches=[batch])
        path = cases / 'hollow-arrival.json'
        measure.write_json(path, case)
        result = measure.latest_visual_outcome(self.meta)
        self.assertEqual((result['baseline_occurrences'], result['live_occurrences']), (3, 1))
        batch['after'][0]['outcome'] = 'unclear'
        measure.write_json(path, case)
        result = measure.latest_visual_outcome(self.meta)
        self.assertEqual(result['live_occurrence_bounds'], {'min': 0, 'max': 1})
        batch['before'][0]['outcome'] = batch['before'][1]['outcome'] = 'unclear'
        measure.write_json(path, case)
        self.assertIsNone(measure.latest_visual_outcome(self.meta))

    def test_release_requires_same_live_config_native_smoke_and_lane(self):
        work = self.home / 'releases' / ('linux-java-' + self.candidate)
        work.mkdir(parents=True)
        pin = dict(enabled=True, exact_revision=self.candidate)
        native = dict(run='expedition-survival.a', verified=True, smoke='iron', evidence_sha256='b' * 64)
        production = dict(candidate=work.name, revision=self.candidate, at='2026-12-09T02:00:00Z', pin=pin,
                          previous_pin=dict(exact_revision=self.spec['base']), native=native,
                          qualified_release=dict(native, base=self.spec['base']))
        measure.write_json(work.parent / 'production-linux-java.json', production)
        measure.write_json(work / 'release.json', dict(id=work.name, target='linux-java', revision=self.candidate,
                           based_on=self.spec['base'], status='live'))
        qualification = dict(target='linux-java', revision=self.candidate,
                             smoke=dict(name='iron', log='/run/expedition-survival.a/playtest.log',
                                        sha256='b' * 64, exit_code=0))
        measure.write_json(work / 'qualification.json', qualification)
        self.assertEqual(measure.shipped(self.home, 'linux', pin)['revision'], self.candidate)
        for wrong in ({}, dict(pin, enabled=False), dict(pin, exact_revision='1' * 40)):
            self.assertNotIn('revision', measure.shipped(self.home, 'linux', wrong))
        qualification['target'] = 'mac-java'
        measure.write_json(work / 'qualification.json', qualification)
        self.assertNotIn('revision', measure.shipped(self.home, 'linux', pin))

    def app_report(self, boot='4a52b147-107c-494d-a6b8-fc88d8776f14', **changes):
        started = '2026-12-12T08:00:00Z'
        exited = {task: dict(code=0, at='2026-12-12T08:05:00Z') for task in
                  ('coordinator', 'java_experiment', 'trial_judgment', 'ship', 'measure')}
        app = dict(pid=500, boot_session=boot, started_at=started, state='running', last_exit=exited)
        measure.write_json(self.meta / 'application-status.json', {**app, **changes})
        return app

    def test_digest_distinguishes_a_new_boot_from_an_application_restart(self):
        app = self.app_report()
        first = measure.reconcile(self.home)['startup']
        self.assertFalse(first['boot_changed'])
        self.assertNotIn(app['boot_session'], json.dumps(first))
        self.app_report(pid=700, started_at='2026-12-12T08:10:00Z')
        restarted = measure.reconcile(self.home)['startup']
        self.assertEqual(first['first_start'], restarted['first_start'])
        self.assertFalse(restarted['boot_changed'])
        self.assertEqual(restarted['completed'], [])
        other = '8de08247-9499-40be-a906-85052d85b886'
        self.app_report(other, pid=701, started_at='2026-12-12T08:20:00Z')
        now = measure.reconcile(self.home)['startup']
        self.assertTrue(now['boot_changed'])
        self.assertEqual(now['first_start'], '2026-12-12T08:20:00Z')
        self.app_report(other, pid=702, started_at='2026-12-12T08:25:00Z')
        self.assertEqual(measure.reconcile(self.home)['startup']['first_start'], now['first_start'])

    def test_menu_confirmation_is_bound_to_the_visible_running_app_session(self):
        app = self.app_report()
        folder = self.home / 'menu-bar'
        folder.mkdir()
        path = folder / 'qa-running.json'
        ready = dict(app_started_at=app['started_at'], enabled=True, available=True, status_label='Running')

        def confirmed():
            return measure.reconcile(self.home)['startup'].get('menu_confirmed')

        self.assertIsNone(confirmed())
        for change in (dict(enabled=False), dict(available=False), dict(enabled=1),
                       dict(status_label='Starting'), dict(app_started_at='previous')):
            measure.write_json(path, {**ready, **change})
            self.assertIsNone(confirmed())
        measure.write_json(path, ready)
        self.assertIs(confirmed(), True)
        self.app_report(started_at='2026-12-12T08:10:00Z')
        self.assertIsNone(confirmed())

    def test_startup_reports_only_successful_work_and_matching_new_main_pins(self):
        app = self.app_report()
        phases = app['last_exit']
        phases['trial_judgment']['code'] = 1
        self.app_report(last_exit=phases)
        mac = dict(revision=self.candidate, at='2026-12-12T08:02:00Z')
        linux = dict(mac, at='2026-12-12T08:03:00Z')
        for host in ('linux', 'mac'):
            folder = self.home / 'releases' / (host + '-java-' + self.candidate)
            folder.mkdir(parents=True)
            measure.write_json(folder / 'qualification.json', dict(source='main', revision=self.candidate,
                                                                    target=host + '-java'))
        def digest(other):
            with patch.object(measure, 'shipped', side_effect=[mac, other]):
                return measure.reconcile(self.home)['startup']
        row = digest(linux)
        self.assertEqual(row['completed'], ['coordinator', 'java_experiment', 'ship', 'measure'])
        self.assertEqual(row['shared_main'], self.candidate)
        for wrong in ({}, dict(linux, at='2026-12-12T07:59:00Z'), dict(linux, revision='d' * 40)):
            self.assertNotIn('shared_main', digest(wrong))
        measure.write_json(folder / 'qualification.json', dict(source='gate'))
        self.assertNotIn('shared_main', digest(linux))

    def test_startup_does_not_accept_partial_or_linked_reports(self):
        for boot in (None, '', 'unavailable'):
            self.app_report(boot)
            self.assertNotIn('startup', measure.reconcile(self.home))
        self.app_report(state='paused')
        self.assertNotIn('startup', measure.reconcile(self.home))
        self.app_report()
        status = self.meta / 'application-status.json'
        original = self.home / 'other-report.json'
        status.rename(original)
        status.symlink_to(original)
        self.assertNotIn('startup', measure.reconcile(self.home))
