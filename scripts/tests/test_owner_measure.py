from concurrent.futures import ThreadPoolExecutor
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
        self.spec = json.loads((QA / 'declared-round.json').read_text())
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
        self.row['segments'][self.stage]['candidate_counts']['trials'] = 29
        self.assertNotIn('verdict', self.read())

    def test_concurrent_ticks_and_restart_write_one_identical_snapshot(self):
        self.publish()
        with patch.object(measure, 'write_json', wraps=measure.write_json) as writer:
            with ThreadPoolExecutor(4) as pool:
                results = list(pool.map(lambda _: measure.reconcile(self.home, self.spec), range(8)))
            self.assertEqual(writer.call_count, 1)
        persisted = json.loads((self.meta / 'owner-digest.json').read_text())
        self.assertTrue(all(x == persisted for x in results))
        self.assertEqual(persisted['shipped']['linux']['state'], 'awaiting verified pin')
        self.assertEqual(measure.reconcile(self.home, self.spec), persisted)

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
        measure.write_json(work / 'post-release.json', dict(comparison=str(comparison), results=results))
        measure.write_json(comparison / 'summary.json', results)
        plan = dict(host='linux', base=base, candidate=self.candidate, stages=[self.stage], needed_per_stage=8)
        measure.write_json(comparison / 'plan.json', plan)
        self.assertEqual(measure.latest_comparison(self.home)['stages'][self.stage]['candidate_passes'], 6)
        measure.write_json(comparison / 'plan.json', dict(plan, candidate=base))
        self.assertNotIn('stages', measure.latest_comparison(self.home))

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
