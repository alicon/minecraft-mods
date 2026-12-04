from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from fixtures import write_json
from kb import KNOWLEDGE_DATABASE
from observer import TASTE, prompt_digest, record_frame
from route_observer import active_findings, publish


VERDICT = {'score': 3, 'what': 'The player continued fighting while starving.',
           'kind': 'starving', 'confidence': 0.9}


class FakeGithub:
    repository = 'alicon/minecraft-mods'
    label = 'wtf'

    def __init__(self):
        self.issue = None
        self.creates = 0
        self.updates = 0

    def ensure_label(self):
        pass

    def issues(self, *, labeled=True):
        return [self.issue] if self.issue else []

    def request(self, method, path, body=None):
        if method == 'GET' and path == '/issues/201':
            return dict(self.issue)
        if method == 'POST' and path == '/issues':
            self.creates += 1
            self.issue = {'number': 201, **body}
        elif method == 'POST' and path == '/issues/201/labels':
            self.issue.setdefault('labels', []).extend(body['labels'])
        elif method == 'PATCH' and path == '/issues/201':
            self.updates += 1
            self.issue.update(body)
        else:
            raise AssertionError((method, path))
        return dict(self.issue)


class RoutingTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.qa = Path(temp.name)
        self.knowledge = (self.qa / KNOWLEDGE_DATABASE).parent
        self.receipt = self.knowledge / 'observer-calibration.json'
        self.routing = self.knowledge / 'observer-routing.json'
        self.frame = self.knowledge / 'observer-frames' / 'frame.png'
        self.frame.parent.mkdir(parents=True)
        self.frame.write_bytes(b'native fixture')
        self.prompt_hash = prompt_digest(TASTE.read_text())

    def record(self, tick, purpose, **verdict):
        record_frame(self.qa, self.qa, self.frame, 'a' * 40, tick, 'Hunger 6', 'test',
                     VERDICT | verdict, purpose, self.prompt_hash)

    def calibration(self, **fields):
        write_json(self.receipt, {'passed': True, 'known_good': 20, 'known_bad': 20, 'alert_score': 2,
                                  'false_positives': 2, 'prompt_sha256': self.prompt_hash, **fields})

    def test_calibrated_live_only_and_at_most_five_examples(self):
        self.record(1, 'shadow')
        self.record(2, 'calibration')
        self.record(3, 'live', score=1)
        for tick in range(4, 11):
            self.record(tick, 'live')
        self.assertEqual(active_findings(self.qa), {})
        self.calibration(false_positives=3)
        self.assertEqual(active_findings(self.qa), {})
        self.calibration()
        findings = active_findings(self.qa)
        self.assertEqual(set(findings), {'starving'})
        self.assertEqual([row['tick'] for row in findings['starving']], [10, 9, 8, 7, 6])
        self.assertEqual(findings['starving'][0]['count'], 7)

    def test_rerun_does_not_duplicate_issue_and_updates_only_the_evidence(self):
        self.calibration()
        self.record(1, 'live')
        github = FakeGithub()
        self.assertEqual(publish(github, self.qa, active_findings(self.qa), self.routing), [('created', 201)])
        self.assertEqual(publish(github, self.qa, active_findings(self.qa), self.routing), [('unchanged', 201)])
        github.issue['body'] += '\n\nMaintainer reproduction notes.'
        self.record(2, 'live')
        self.assertEqual(publish(github, self.qa, active_findings(self.qa), self.routing), [('updated', 201)])
        self.assertEqual((github.creates, github.updates), (1, 1))
        self.assertIn('Maintainer reproduction notes.', github.issue['body'])
        self.assertIn('higher** 2', github.issue['body'])

    def test_existing_unlabeled_exact_title_is_reused(self):
        self.calibration()
        self.record(1, 'live')
        github = FakeGithub()
        github.issue = {'number': 201, 'title': 'WTF: starving', 'body': 'Existing notes.'}
        self.assertEqual(publish(github, self.qa, active_findings(self.qa), self.routing), [('updated', 201)])
        self.assertEqual(github.creates, 0)
        self.assertEqual(github.issue['labels'], ['wtf'])
        self.assertIn('Existing notes.', github.issue['body'])
