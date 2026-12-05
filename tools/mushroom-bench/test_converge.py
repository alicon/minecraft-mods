from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from converge import DEFAULT_TIMEOUT, HEADINGS, knowledge_evidence, review_request, settings, validate_review
from convergence_filing import publish_review
from fixtures import now, read_json, write_json
from kb import KNOWLEDGE_DATABASE, brief, set_hypothesis, writer
from plateau import LAST_REVIEW, REQUEST, SEGMENTS


REQUEST_ID = '720dbfc5-a2cd-460d-9a4b-a182e68aebba'
BET = {'title': 'Route to a safe camp', 'hypothesis': 'A shared route goal reduces stalled camp searches.',
       'segment': 'S4-blaze', 'category': 'no dry route', 'experiment': 'Repeat the S4 roster on both revisions.',
       'expected_change': 'At least four fewer camp-route failures.',
       'success': 'The gate confirms a drop at p < 0.10 with no regression.',
       'refuted': 'The claim misses the threshold after the two matched arms settle.'}
REVIEW = {**{key: 'Cite concrete measured evidence.' for key in HEADINGS}, 'bets': [BET]}


class FakeGithub:
    repository = 'alicon/minecraft-mods'
    label = 'structural-bet'

    def __init__(self):
        self.filed = []
        self.comments = []

    def ensure_label(self):
        pass

    def issues(self):
        return iter(self.filed)

    def request(self, verb, path, data=None):
        if verb == 'POST' and path == '/issues':
            issue = data | {'number': len(self.filed) + 300}
            self.filed.append(issue)
            return issue
        if verb == 'GET' and path.startswith('/issues/191/comments?'):
            return self.comments
        if verb == 'POST' and path == '/issues/191/comments':
            comment = data | {'id': 600, 'html_url': f'https://github.com/{self.repository}/issues/191#issuecomment-600',
                              'issue_url': f'https://api.github.com/repos/{self.repository}/issues/191',
                              'user': {'login': 'operator'}}
            self.comments.append(comment)
            return comment
        if verb == 'GET' and path == '/issues/comments/600':
            return self.comments[0]
        if verb == 'GET' and path == '/issues/300':
            return self.filed[0]
        raise AssertionError((verb, path))


class ConvergeTests(unittest.TestCase):
    def test_thermostat_can_load_dojo_inputs_from_worker_entry_point(self):
        worker_directory = Path(__file__).resolve().parent
        script = '''
from datetime import datetime, timezone
from pathlib import Path
import sys
sys.path.insert(0, sys.argv[1])
from converge import check
from kb import KNOWLEDGE_DATABASE, writer
home = Path(sys.argv[2])
with writer(home / KNOWLEDGE_DATABASE) as db:
    result = check(home, db, as_of=datetime.now(timezone.utc), dry_run=True, autonomous=True)
assert result['improvement']['dojo_focus'] == 'walk'
'''
        with TemporaryDirectory() as directory:
            worker = subprocess.run([sys.executable, '-I', '-c', script, str(worker_directory), directory],
                                    capture_output=True, text=True, check=False, timeout=30)
        self.assertEqual(worker.returncode, 0, worker.stderr)

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.qa = Path(temp.name)
        self.knowledge = self.qa / 'knowledge'
        self.root = self.knowledge / 'convergence' / REQUEST_ID
        self.db = self.qa / KNOWLEDGE_DATABASE
        with writer(self.db) as db:
            db.execute("INSERT INTO category (key, kind) VALUES ('no dry route', 'bot')")
            db.execute('''INSERT INTO run (id, revision, source, tick_rate, category, report) VALUES
                ('bench:exact:trial:S4-blaze:one', 'exact', 'bench', 20, 'no dry route', '/evidence/one'),
                ('bench:exact:trial:S4-blaze:two', 'exact', 'bench', 20, NULL, '/evidence/two'),
                ('three', 'exact', 'manual', 20, 'no dry route', '/evidence/three')''')
        write_json(self.knowledge / REQUEST, {'id': REQUEST_ID, 'requested_at': now(), 'triggers': [
            {'key': 'weekly:test', 'kind': 'weekly-cadence'},
        ]})

    def test_evidence_groups_revision_cohorts_and_validates_exact_category_keys(self):
        packet = knowledge_evidence(self.db)
        cohorts = {item['source']: item for item in packet['rates']}
        self.assertEqual(cohorts['bench']['categories'], [{'key': 'no dry route', 'count': 1, 'rate': 0.5}])
        self.assertEqual(cohorts['manual']['categories'][0]['rate'], 1)
        validate_review(REVIEW, packet)
        with self.assertRaisesRegex(ValueError, 'Invalid measured structural bet'):
            validate_review(REVIEW | {'bets': [BET | {'category': 'invented'}]}, packet)

    def test_observer_counts_exclude_calibration_and_distinguish_repeat_frames_from_runs(self):
        with sqlite3.connect(self.db) as db:
            db.execute("DROP TABLE IF EXISTS wtf")
            db.execute("""CREATE TABLE wtf (
                kind TEXT, revision TEXT, run TEXT, purpose TEXT, score INTEGER
            )""")
            db.executemany("INSERT INTO wtf VALUES (?, ?, ?, ?, ?)", [
                ('starving', 'base', 'one', 'live', 3), ('starving', 'base', 'one', 'live', 2),
                ('starving', 'base', 'two', 'live', 1), ('starving', 'base', 'archive', 'calibration', 3),
                ('starving', 'candidate', 'three', 'live', 2),
            ])
        self.assertEqual(knowledge_evidence(self.db)['observer_verdicts'], [
            {'kind': 'starving', 'revision': 'base', 'verdicts': 3, 'flagged_frames': 2, 'flagged_runs': 1},
            {'kind': 'starving', 'revision': 'candidate', 'verdicts': 1, 'flagged_frames': 1, 'flagged_runs': 1},
        ])

    def test_reviewer_keeps_prior_hypotheses_out_of_the_first_packet(self):
        set_hypothesis(self.db, {'experiment': 'A prior plan'}, claim='A known proposal')
        with patch('converge.churn', return_value={}), patch('converge.git') as git, \
                patch('converge.run_read_only', side_effect=[{'navigation_gap': True, 'diagnosis': 'Evidence'}, REVIEW]) as run:
            git.return_value.stdout = 'a' * 40
            receipt = review_request(self.qa, Path.cwd(), settings(self.qa, None))
        self.assertTrue(receipt['navigation_gap'])
        self.assertEqual(receipt['timeout_seconds'], DEFAULT_TIMEOUT)
        self.assertEqual(run.call_args_list[0].args[1], 'capability-diagnosis')
        self.assertEqual(run.call_args_list[1].args[1], 'review')
        schema = run.call_args_list[1].args[3]
        self.assertEqual(schema['properties']['bets']['items']['properties']['segment']['enum'],
                         [item['id'] for item in read_json(SEGMENTS)])
        self.assertNotIn('A known proposal', (self.root / 'capability-evidence.json').read_text())
        self.assertIn('A known proposal', (self.root / 'knowledge-brief.md').read_text())

    def test_publication_reuses_the_memo_and_opens_one_prioritized_hypothesis(self):
        write_json(self.root / 'capability-diagnosis.json', {'navigation_gap': True, 'diagnosis': 'Native evidence'})
        write_json(self.root / 'review.json', REVIEW | {'bets': [BET, BET | {'title': 'Another bet',
                                                             'hypothesis': 'Another hypothesis'}]})
        receipt = {'request_id': REQUEST_ID, 'source_revision': 'a' * 40, 'evidence_sha256': 'b' * 64}
        github = FakeGithub()
        first = publish_review(self.qa, self.root, receipt, HEADINGS, github, [1])
        second = publish_review(self.qa, self.root, receipt, HEADINGS, github)
        self.assertEqual(first, second)
        self.assertEqual(len(github.filed), 1)
        self.assertEqual(len(github.comments), 1)
        with self.assertRaisesRegex(ValueError, 'different selection'):
            publish_review(self.qa, self.root, receipt, HEADINGS, github, [2])
        self.assertIn(BET['refuted'], github.filed[0]['body'])
        self.assertIn('identified a navigation gap', github.comments[0]['body'])
        self.assertFalse((self.knowledge / REQUEST).exists())
        self.assertEqual(read_json(self.knowledge / LAST_REVIEW)['evidence'], first['memo']['url'])
        self.assertLess(brief(self.db).index('Structural bets to run first'), brief(self.db).index('Open categories'))
        with sqlite3.connect(self.db) as db:
            self.assertEqual(db.execute('SELECT issue,success FROM structural_bet').fetchall(), [(300, BET['success'])])
            self.assertEqual(db.execute('SELECT status,owner FROM hypothesis').fetchall(), [('open', 'Sol')])

    def test_budget_has_a_45_minute_minimum(self):
        path = self.knowledge / 'convergence-config.json'
        write_json(path, {'timeout_seconds': 2699})
        with self.assertRaisesRegex(ValueError, '2700 seconds'):
            settings(self.qa, path)


if __name__ == '__main__':
    unittest.main()
