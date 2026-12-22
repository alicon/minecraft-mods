import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone

import meta_digest as digest

NOW = datetime(2026, 12, 22, 20, 0, tzinfo=timezone.utc)
RECENT = '2026-12-16T12:00:00+00:00'
OLD = '2026-12-15T19:59:59+00:00'
FUTURE = '2026-12-22T20:00:01+00:00'
FEATURES = {
    'play': {'scenarios': ['pond', 'fetch'], 'monitors': ['M3-follow'], 'files': ['*Movement.java']},
    'rest': {'scenarios': ['sleep'], 'monitors': [], 'files': ['*Sleep.java']},
    'food': {'scenarios': ['feed'], 'monitors': [], 'files': ['*Feed.java']},
}


class MetaDigestTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.home = Path(root.name).resolve()
        (self.home / 'knowledge').mkdir()
        self.database = self.home / 'knowledge/knowledge.sqlite3'
        self.db = sqlite3.connect(self.database)
        self.addCleanup(self.db.close)
        self.db.executescript('''
            CREATE TABLE run(id TEXT, segment TEXT, report TEXT, outcome TEXT, finished_at TEXT);
            CREATE TABLE creative_evidence(run_id TEXT, scenario TEXT);
            CREATE TABLE wtf(run TEXT, score INTEGER, purpose TEXT, observed_at TEXT);
        ''')
        self.state = self.home / 'tight-loop'
        self.state.mkdir()
        self.ledger = self.state / 'ledger.jsonl'
        self.ledger.touch()

    def log(self, **row):
        with self.ledger.open('a') as out:
            print(json.dumps({'at': RECENT, **row}), file=out)

    def report(self, name):
        report = self.home / 'bench/creative/sha/pond/seed-1/start' / ('expedition-survival.' + name)
        report.mkdir(parents=True)
        return report

    def trial(self, report, span=20, **kwargs):
        self.log(**{'event': 'trial', 'trial': str(report), 'rung': 'pond', 'outcome': 'pass',
                    'review': f'REVIEW span {span} | span 120', **kwargs})

    def collect(self):
        self.db.commit()
        return digest.collect(self.home, NOW, FEATURES, ['Feed.java', 'Movement.java', 'Sleep.java', 'New.java'])

    def test_seven_days_by_scenario_union_not_sum_and_no_setup_credit(self):
        twin = self.report('twin')
        self.trial(twin)
        self.trial(twin)
        self.trial(self.report('fed'), rung='feed')
        self.trial(self.report('setup'), rung='sleep', outcome='fail-harness', reason='launcher failure')
        self.trial(self.report('futureLog'), rung='sleep', completed_at=FUTURE)
        for name, time in [('twin', RECENT), ('old', OLD), ('future', FUTURE)]:
            report = twin if name == 'twin' else self.report(name)
            self.db.execute('INSERT INTO run VALUES (?, ?, ?, ?, ?)', (name, 'creative', str(report), 'pass', time))
            self.db.execute('INSERT INTO creative_evidence VALUES (?, ?)', (name, 'pond' if name == 'twin' else 'sleep'))
        bedrock = self.home / 'background-bedrock/evidence/fetch-test'
        bedrock.mkdir(parents=True)
        self.db.execute('INSERT INTO run VALUES ("bedrock", "fetch", ?, "pass", ?)', (str(bedrock), RECENT))
        result = self.collect()
        self.assertEqual(self.collect(), result)
        coverage = result['coverage']
        self.assertEqual(coverage['features']['play']['runs'], 2)
        self.assertEqual(coverage['features']['play']['kb_runs'], 2)
        self.assertEqual(coverage['features']['food']['ledger_runs'], 1)
        self.assertEqual(coverage['kb_zero'], ['food', 'rest'])
        self.assertEqual(coverage['zero_runs'], ['rest'])
        self.assertEqual(coverage['changed_without_runs'], ['Sleep.java'])
        self.assertEqual(coverage['unmapped_changes'], ['New.java'])

    def test_live_observer_and_watcher_only_with_two_verified_empty_detectors(self):
        for name in ['both', 'watch', 'found', 'missing', 'bad', 'violation', 'shadow', 'mild', 'old']:
            report = self.report(name)
            self.trial(report)
            self.db.execute('INSERT INTO wtf VALUES (?, ?, ?, ?)', (
                str(report), 1 if name in ('watch', 'mild') else 2, 'shadow' if name == 'shadow' else 'live',
                OLD if name == 'old' else RECENT))
            if name in ('both', 'watch'):
                (report / 'watcher.jsonl').write_text('{"noticed":[{"kind":"dog-mistake","score":3}]}\n')
            if name != 'missing':
                (report / 'mushroom-violations.jsonl').write_text('{"id":"M7-stay"}\n' if name == 'violation' else '')
            (report / 'postmortem.json').write_text('oops' if name == 'bad' else
                                                     json.dumps({'findings': ['x'] if name == 'found' else []}))
        detector = self.collect()['detectors']
        self.assertEqual(detector['severe_trials'], 6)
        self.assertEqual(detector['gaps'], 2)
        self.assertEqual(detector['unverified'], 2)
        self.assertEqual(detector['examples'], ['expedition-survival.both', 'expedition-survival.watch'])

    def test_short_pass_missing_span_and_fixture_errors_are_distinct(self):
        for name, outcome, span, reason in [
            ('quick', 'pass', 4, ''), ('short', 'fail-bot', 14, ''), ('played', 'fail-bot', 15, ''),
            ('bridge', 'fail-harness', 120, 'bridge startup failed'), ('unknown', 'timeout', '?', ''),
            ('long', 'pass', 42, ''), ('late', 'fail-harness', 120, 'post-game screenshot failed')
        ]:
            self.trial(self.report(name), outcome=outcome, span=span, reason=reason)
        waste = self.collect()['play']
        self.assertEqual(waste['setup_failures'], 2)
        self.assertEqual(waste['gameplay_failures'], 2)
        self.assertEqual(waste['unknown_failures'], 1)
        self.assertEqual(waste['short_passes'], 1)
        self.assertEqual(waste['setup_share'], round(2 / 7, 4))

    def test_worker_receipts_are_not_new_issue_filings(self):
        report = self.report('worker')
        for i in range(26):
            claim = f'{i:024d}'
            self.log(event='worker', claim=claim, evidence=str(report), rung='pond',
                     result='https://github.com/alicon/minecraft-mods/issues/2598#issuecomment-1')
            folder = self.state / 'workers' / claim
            folder.mkdir(parents=True)
            if i == 25:
                continue
            answer = {0: 'RESULT: issue #42 - old', 1: 'RESULT: merged #3 - done', 2: 'RESULT: issue #7 - filed',
                      3: 'RESULT: pr #8 - failed', 4: 'RESULT: timeout - deadline', 5: 'RESULT: nothing - clean',
                      6: 'RESULT: pr #9 - still pending'}.get(i, 'PASS — reviewed')
            (folder / 'answer.txt').write_text(json.dumps({'disposition': answer,
                                                           'failure_cause': {'class': 'lost-path'}}))
        summary = self.collect()['workers']
        self.assertEqual(summary['counts'], {'merged': 1, 'issue-filed': 1, 'nothing': 19, 'timeout': 1,
                                             'fix-did-not-land': 2, 'unknown': 1})
        self.assertEqual(summary['recurring'][0], {'mode': 'lost-path', 'count': 3})

    def test_private_markers_and_links_do_not_contribute_or_leak(self):
        secret = self.report('secret')
        (secret / '.mushroom-private-benchmark').touch()
        link = secret.parent / 'expedition-survival.link'
        link.symlink_to(secret, target_is_directory=True)
        for report in (secret, link, self.home / 'elsewhere'):
            self.trial(report, outcome='fail-bot', span=5)
            self.db.execute('INSERT INTO run VALUES ("x", "pond", ?, "pass", ?)', (str(report), RECENT))
            self.db.execute('INSERT INTO wtf VALUES (?, 3, "live", ?)', (str(report), RECENT))
            self.log(event='worker', evidence=str(report), result='RESULT: issue #99 - secret')
        result = self.collect()
        self.assertEqual(result['play']['trials'], 0)
        self.assertEqual(result['coverage']['features']['play']['runs'], 0)
        self.assertEqual(result['detectors']['severe_trials'], 0)
        self.assertEqual(sum(result['workers']['counts'].values()), 0)
        self.assertNotIn('secret', json.dumps(result))
        self.assertNotIn(str(self.home), json.dumps(result))

    def test_watch_sampling_is_not_assumed_and_unavailable_sources_are_not_zeros(self):
        plain, shadow, truncated = (self.report(name) for name in ('plain', 'shadow', 'truncated'))
        for report in (plain, shadow, truncated):
            self.trial(report)
        (shadow / 'watcher.jsonl').write_text('{"purpose":"shadow","kind":"wtf","score":3}\n')
        (truncated / 'watcher.jsonl').write_text('{bad}\n')
        self.db.execute('INSERT INTO wtf VALUES (?, 1, "live", ?)', (str(plain), RECENT))
        self.log(event='worker-escalated', reason='Repeated attempts ended without a receipt')
        self.log(event='worker-escalated', at=OLD)
        with self.ledger.open('a') as out:
            out.write('{"event":"trial"')
        result = self.collect()
        self.assertEqual(result['detectors']['severe_trials'], 0)
        self.assertEqual(result['detectors']['watcher_trials'], 0)
        self.assertEqual(result['detectors']['unreadable_watchers'], 1)
        self.assertEqual(result['detectors']['observer_trials'], 1)
        self.assertEqual(result['workers']['escalations_in_window'], 1)

    def test_catalog_scenarios_monitors_and_files_are_real(self):
        def read(path):
            return json.loads((digest.REPO / path).read_text())
        mod = digest.REPO / digest.MOD
        scenarios = {item['id'] for item in read('tools/mushroom-multiverse/scenarios.json')['cases']}
        scenarios.update(item['id'] for item in read('tools/mushroom-bench/ladders-bedrock.json')['rungs'])
        scenarios.update(('S0-adopt', 'owner-walk', 'guest-walk', 'survival-feed', 'fetch'))
        monitor = next((mod / 'src').rglob('MushroomInvariantMonitor.java')).read_text()
        for key, feature in read(mod / 'feature-coverage.json').items():
            self.assertFalse(set(feature['scenarios']) - scenarios, key)
            for invariant in feature['monitors']:
                self.assertIn('"' + invariant + '"', monitor, key)
            for pattern in feature['files']:
                self.assertTrue(any(mod.glob(pattern.replace('bedrock/*/', 'bedrock/**/')
                                             if pattern.startswith('bedrock/') else '**/' + pattern)), pattern)

    def test_missing_database_is_not_created_or_reported_as_zero_coverage(self):
        self.database.unlink()
        with self.assertRaises(sqlite3.OperationalError):
            self.collect()
        self.assertFalse(self.database.exists())


if __name__ == '__main__':
    unittest.main()
