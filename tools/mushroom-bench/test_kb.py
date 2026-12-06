from contextlib import redirect_stdout
import fcntl
from io import StringIO
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from history import historical_reports, mac_report, windows_report
from kb import (benchmark_runs, brief, categories, category_replay, creative_findings, hypotheses,
                ingest, main, record_creative, record_gate_permission, set_hypothesis, writer)


class KnowledgeTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.database = self.root / 'knowledge.sqlite3'
        self.at = '2026-12-03T11:55:00.1234567Z'

    def report(self, suffix, **files):
        report = self.root / f'expedition-survival.{suffix}'
        report.mkdir()
        for name, body in files.items():
            (report / name).write_text(body, encoding='utf-8')
        return report

    def test_ingest_uses_last_controller_error_and_deduplicates(self):
        report = self.report('Ab456x', **{
            'status': 'failed\n',
            'source-build.txt': 'Revision aaaaaaa\n',
            'campaign-launch': 'mode=fresh\nstage=iron\n',
            'playtest.log': f'[{self.at}] Result | Run stopped. Interrupted.\n'
                            f'[{self.at}] Verification | The native game test exited with code 1.\n',
            'controller.log': 'Error: Connection refused\n'
                              '    at ignored-stack\n'
                              'TypeError: Expected 32    blocks at 65\n'
                              '    at ignored-stack-2\nNode.js v24.22.3\n',
        })
        records = list(historical_reports(self.root))
        self.assertEqual(ingest(self.database, records)['mac']['inserted'], 1)
        self.assertEqual(ingest(self.database, list(historical_reports(report)))['mac']['duplicates'], 1)
        with sqlite3.connect(self.database) as db:
            row = db.execute('SELECT outcome, category, revision, segment, finished_at FROM run').fetchone()
            self.assertEqual(row, ('fail-bot', 'TypeError: Expected N blocks at N', 'aaaaaaa',
                                   'iron', '2026-12-03T11:55:00.123456+00:00'))
            self.assertEqual(db.execute('PRAGMA journal_mode').fetchone()[0], 'wal')
        self.assertIn('| TypeError: Expected N blocks at N | 1 | 1 |', categories(self.database, 'historical', 15))

    def test_status_only_and_retired_runs_are_skipped(self):
        active = self.report('Active', status='ready', **{
            'playtest.log': f'[{self.at}] Result | Run held. Needs help\n',
        })
        waiting = self.report('Closing', status='failed')
        retired = self.report('Retired', **{
            'retired-for-build': 'Swapping builds\n',
            'playtest.log': f'[{self.at}] {self._pass()}\n',
        })
        for report in (active, waiting, retired):
            self.assertIsNone(mac_report(report))

    def test_native_failure_before_ready_and_missing_log_reason(self):
        restore = self.report('Restore', **{
            'game.log': 'Caused by: java.io.IOException: Data 44 missing\nBUILD FAILED in 3s\n',
        })
        failure = mac_report(restore)
        self.assertEqual(failure.outcome, 'fail-harness')
        self.assertEqual(failure.category, 'Caused by: java.io.IOException: Data N missing')
        compact = self.report('Compact', **{
            'playtest.log': f'[{self.at}] Verification | The native game test exited with code 1.\n',
        })
        unknown = mac_report(compact)
        self.assertEqual((unknown.outcome, unknown.category), ('fail-unclassified', None))

    def test_verified_pass_requires_launcher_evidence(self):
        report = self.report('Done', status='finished', **{
            'playtest.log': f'[{self.at}] Run | Started the Survival controller. Stage iron, policy rules.\n'
                            f'[{self.at}] {self._pass()}\n',
        })
        self.assertEqual((mac_report(report).outcome, mac_report(report).segment), ('pass', 'iron'))

    def test_creative_intake_reuses_native_identity_and_reports_finding_kind(self):
        revision = 'a' * 40
        report = self.report('Feeding', **{'source-build.txt': f'Revision {revision}\n',
                             'campaign-launch': 'mode=staged\nstage=feeding\n',
                             'playtest.log': f'[{self.at}] Verification | The native game test exited with code 1.\n',
                             'game.log': 'Caused by: java.lang.AssertionError: Feeding fixture never became ready\n'})
        ingest(self.database, historical_reports(report))
        first = record_creative(self.database, 'companion-feed', [report])
        self.assertEqual(first, {'reports': 1, 'creative_evidence_added': 1, 'native_runs_added': 0})
        self.assertEqual(record_creative(self.database, 'companion-feed', [report])['creative_evidence_added'], 0)
        findings = creative_findings(self.database)
        self.assertEqual([(row['failure_kind'], row['outcome'], row['runs']) for row in findings],
                         [('companion-feeding', 'fail-harness', 1)])
        with self.assertRaisesRegex(ValueError, 'completed exact portal run'):
            record_creative(self.database, 'creative-portal-round-trip', [report])
        with (report / 'game.log').open('a') as log:
            log.write('\n')
        with self.assertRaisesRegex(ValueError, 'existing creative evidence differs'):
            record_creative(self.database, 'companion-feed', [report])
        self.assertEqual(creative_findings(self.database), findings)

    def test_windows_snapshot_excludes_live_and_uses_narrated_reason(self):
        item = {
            'run': 'expedition-survival.win-20261203-115500-ababcd01',
            'status': 'failed',
            'bridge_listening': False,
            'worker_running': False,
            'controller': 'Stage expedition, policy fleet-hybrid',
            'latest': [f'[{self.at}] Result | Run stopped. Needed 3 wool'],
            'revision': 'bbbbbbb',
        }
        snapshot = self.root / 'windows-checkpoint.json'
        snapshot.write_bytes(('\ufeff' + json.dumps({'runs': [item]})).encode())
        evidence = list(historical_reports(snapshot))
        self.assertEqual(evidence[0][1].category, 'Needed N wool')
        self.assertEqual(evidence[0][1].segment, 'expedition')
        self.assertIsNone(windows_report(snapshot, {**item, 'worker_running': True}))
        self.assertIsNone(windows_report(snapshot, {**item, 'status': 'ready'}))

    def test_benchmark_aliases_deduplicate_but_repeats_count(self):
        manifest = self.root / 'result.json'
        result = {'run_id': 'one', 'revision': 'a' * 40, 'finished_at': self.at, 'tick_rate': 20,
                  'segments': {'S6-end-entry': {'runs': [
                      {'fixture': 'seed-1', 'outcome': 'timeout', 'category': 'Timed out',
                       'report': 'report/one'},
                  ]}}}
        manifest.write_text(json.dumps(result))
        self.assertEqual(ingest(self.database, benchmark_runs(manifest))['bench']['inserted'], 1)
        self.assertEqual(ingest(self.database, benchmark_runs(manifest))['bench']['duplicates'], 1)
        result['run_id'] = 'two'
        manifest.write_text(json.dumps(result))
        self.assertEqual(ingest(self.database, benchmark_runs(manifest))['bench']['inserted'], 1)
        self.assertIn('| Timed out | 2 |', categories(self.database, 'bench', 15))
        self.assertNotIn('Timed out', categories(self.database, 'historical', 15))

    def test_public_practice_receipt_keeps_its_host_and_stays_out_of_benchmark_rates(self):
        manifest = self.root / 'practice.json'
        runs = [
            {'fixture': 'seed-1', 'outcome': 'fail-bot', 'category': 'Practice route stalled',
             'report': 'practice/mac', 'host': 'mac'},
            {'fixture': 'seed-2', 'outcome': 'pass', 'report': 'practice/linux', 'host': 'linux'},
        ]
        doc = {'run_id': 'practice-one', 'revision': 'a' * 40, 'finished_at': self.at,
               'tick_rate': 20, 'standing_backlog': 'owner-deep-dive',
               'segments': {'reach-portal-room': {'runs': runs}}}
        manifest.write_text(json.dumps(doc))
        self.assertEqual(ingest(self.database, benchmark_runs(manifest))['practice-mac']['inserted'], 1)
        self.assertEqual(ingest(self.database, benchmark_runs(manifest))['practice-linux']['duplicates'], 1)
        self.assertIn('| Practice route stalled | 1 |', categories(self.database, 'practice', 15))
        self.assertNotIn('Practice route stalled', categories(self.database, 'bench', 15))
        self.assertIn('No completed benchmark attempt', brief(self.database))

        doc['scope'] = 'held-out'
        manifest.write_text(json.dumps(doc))
        with self.assertRaisesRegex(ValueError, 'public standing runs'):
            list(benchmark_runs(manifest))

    def test_linux_benchmarks_stay_out_of_the_existing_benchmark_cohort(self):
        manifest = self.root / 'result.json'
        run = {'fixture': 'seed-1', 'outcome': 'fail-bot', 'category': 'Linux failure',
               'report': 'report/one', 'host': 'linux'}
        result = {'run_id': 'one', 'revision': 'a' * 40, 'finished_at': self.at, 'tick_rate': 20,
                  'platform': 'linux', 'hosts': ['linux'], 'segments': {'S1-stone': {'runs': [run]}}}
        manifest.write_text(json.dumps(result))
        self.assertEqual(ingest(self.database, benchmark_runs(manifest))['bench-linux']['inserted'], 1)
        self.assertEqual(ingest(self.database, benchmark_runs(manifest), refresh=True)['bench-linux']['duplicates'], 1)
        self.assertIn('| Linux failure | 1 |', categories(self.database, 'bench-linux', 15))
        self.assertNotIn('Linux failure', categories(self.database, 'bench', 15))
        self.assertIn('No completed benchmark attempt', brief(self.database))

        result.pop('platform')
        result['hosts'].append('windows')
        manifest.write_text(json.dumps(result))
        with self.assertRaisesRegex(ValueError, 'separate Linux attempt'):
            list(benchmark_runs(manifest))

    def test_can_freeze_and_run_an_alternate_with_the_registered_fixture_intact(self):
        category = 'Error: Could not finish the stage'
        original = self.root / 'registered'
        original.mkdir()
        report = self.report('Alternate')
        with writer(self.database) as db:
            db.execute('INSERT INTO category (key, replay_fixture) VALUES (?, ?)', (category, str(original)))
            db.execute('INSERT INTO run (id, category, report) VALUES (?, ?, ?)',
                       ('mac:alternate', category, str(report)))
        with patch('replay.seed_start', return_value={'seed': 42, 'start': 'fresh-seed'}):
            alternate = category_replay(self.database, category, use_seed=True, source_run='mac:alternate')
        self.assertTrue(alternate.is_relative_to(self.root.resolve() / 'replay-fixtures' / 'alternates'))
        self.assertEqual(json.loads((alternate / 'fixture.json').read_text())['source_run'], 'mac:alternate')
        self.assertEqual(category_replay(self.database, category), original)
        with self.assertRaisesRegex(ValueError, 'not recorded for this category'):
            category_replay(self.database, category, source_run='mac:other')

        revision = 'a' * 40
        argv = ['kb.py', '--qa-home', str(self.root), 'replay', category, '--revision', revision,
                '--fixture', str(alternate)]
        with patch('sys.argv', argv), patch('kb.run_replay', return_value={'reproduced': True}) as replay, \
                redirect_stdout(StringIO()):
            self.assertEqual(main(), 0)
        replay.assert_called_once_with(alternate, category, self.root.resolve(), revision, 'mac', 6000, 900)

    def test_writer_lock_is_bounded_and_released(self):
        with self.database.with_suffix('.lock').open('a') as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            with self.assertRaises(TimeoutError), writer(self.database, timeout=0):
                self.fail('opened a second writer')
        with writer(self.database, timeout=0) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM run').fetchone(), (0,))

    def test_refreshes_same_native_report_without_changing_its_identity(self):
        manifest = self.root / 'result.json'
        trial = {'fixture': 'seed-1', 'outcome': 'fail-harness', 'category': 'Run stopped. fetch failed',
                 'report': 'report/one'}
        result = {'revision': 'a' * 40, 'run_id': 'one', 'finished_at': self.at, 'tick_rate': 20,
                  'segments': {'S3-portal': {'runs': [trial]}}}
        manifest.write_text(json.dumps(result))
        self.assertEqual(ingest(self.database, benchmark_runs(manifest))['bench']['inserted'], 1)
        trial.update(outcome='fail-mushroom', category='Original companion died')
        manifest.write_text(json.dumps(result))
        self.assertEqual(ingest(self.database, benchmark_runs(manifest), refresh=True)['bench']['reclassified'], 1)
        self.assertEqual(ingest(self.database, benchmark_runs(manifest), refresh=True)['bench']['duplicates'], 1)
        with sqlite3.connect(self.database) as db:
            self.assertEqual(db.execute('SELECT outcome, category, report, finished_at FROM run').fetchall(),
                             [('fail-mushroom', 'Original companion died', 'report/one', self.at)])
            self.assertIn(('Original companion died', 'mushroom'), db.execute('SELECT key, kind FROM category').fetchall())
        trial['report'] = 'report/unrelated'
        manifest.write_text(json.dumps(result))
        with self.assertRaisesRegex(ValueError, 'different or unregistered'):
            ingest(self.database, benchmark_runs(manifest), refresh=True)

    def test_brief_reads_legacy_history_and_counts_only_the_latest_attempt(self):
        with sqlite3.connect(self.database) as db:
            db.executescript('CREATE TABLE run (id, source, revision, finished_at, category);'
                             'CREATE TABLE category (key, status, fix_attempts);')
            db.executemany('INSERT INTO category VALUES (?, ?, ?)', [
                ('Old category', 'open', 0), ('Current category', 'open', 0),
                ('Repeated defect', 'architecture-suspect', 2),
            ])
            db.executemany('INSERT INTO run VALUES (?, ?, ?, ?, ?)', [
                ('bench:a:older:S1:one', 'bench', 'a', '2026-12-03T11:00:00Z', 'Old category'),
                ('bench:a:latest:S1:one', 'bench', 'a', self.at, 'Current category'),
                ('bench:a:latest:S1:two', 'bench', 'a', self.at, None),
                ('bench:a:latest-other:S1:one', 'bench', 'a', '2026-12-03T10:00:00Z', 'Old category'),
            ])
        summary = brief(self.database)
        self.assertIn('Latest benchmark `latest`', summary)
        self.assertIn('Current category (1/2, 50%)', summary)
        self.assertIn('Repeated defect', summary)
        self.assertNotIn('Old category', summary)
        self.assertLess(len(summary.splitlines()), 80)
        self.assertEqual(hypotheses(self.database, None), [])

    def test_hypothesis_retries_preserve_evidence_and_shelving_reason(self):
        added = set_hypothesis(self.database, {'experiment': 'Try both routes'}, claim='Compare routes')
        with self.assertRaisesRegex(ValueError, 'shelving'):
            set_hypothesis(self.database, {'status': 'shelved'}, hypothesis_id=added['id'])
        shelved = set_hypothesis(self.database, {'status': 'shelved', 'shelved_reason': 'Missing fixture',
                                                 'evidence': 'Native report'}, hypothesis_id=added['id'])
        self.assertEqual(set_hypothesis(self.database, {}, claim=added['claim']), shelved)
        self.assertEqual(hypotheses(self.database, 'shelved'), [shelved])
        self.assertIn('Compare routes (Missing fixture)', brief(self.database))
        reopened = set_hypothesis(self.database, {'status': 'open'}, hypothesis_id=added['id'])
        self.assertEqual(reopened['evidence'], 'Native report')
        self.assertIsNone(reopened['closed_at'])

    def test_gate_permissions_and_idempotent_import_share_the_same_database(self):
        report = self.report('Route', status='failed', **{
            'controller.log': 'Error: Could not find 3 routes\n',
            'playtest.log': f'[{self.at}] Result | Run stopped. Needed a route.\n'
                            f'[{self.at}] Verification | The native game test exited with code 1.\n',
        })
        database = self.root / 'knowledge/knowledge.sqlite3'
        records = list(historical_reports(report))
        self.assertEqual(ingest(database, records)['mac']['inserted'], 1)
        candidate, base = 'a' * 40, 'b' * 40
        gate = self.root / 'bench/gates' / f'{candidate}.json'
        receipt = {'version': 1, 'verdict': 'PASS', 'candidate': candidate, 'base': base,
                   'host': 'mac', 'at': self.at, 'reason': 'no measurable effect'}
        record_gate_permission(self.root, gate, receipt)
        record_gate_permission(self.root, gate, receipt)
        record_gate_permission(self.root, gate, {**receipt, 'host': 'windows'})
        self.assertEqual(ingest(database, records)['mac']['duplicates'], 1)
        self.assertIn('| Error: Could not find N routes | 1 |', categories(database, 'historical', 15))
        with sqlite3.connect(database) as db:
            decisions = db.execute('SELECT decision, why FROM decision ORDER BY id').fetchall()
            self.assertEqual([text.split()[-1] for text, _ in decisions], ['mac', 'windows'])
            self.assertTrue(all(str(gate) in why for _, why in decisions))

    @staticmethod
    def _pass():
        return 'Verification | The native game test passed.'
