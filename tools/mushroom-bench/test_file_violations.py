from pathlib import Path
import tempfile
import unittest

from file_violations import LABEL, observations, reconcile


class FakeGithub:
    label = LABEL
    repository = 'alicon/minecraft-mods'

    def __init__(self):
        self.records = []
        self.writes = []

    def ensure_label(self):
        pass

    def issues(self):
        return []

    def request(self, method, path, body=None):
        if method != 'GET':
            self.writes.append((method, path, body))
        if method == 'POST':
            issue = {**body, 'number': 123}
            self.records.append(issue)
            return issue
        number = int(path.rsplit('/', 1)[-1])
        issue = next(row for row in self.records if row['number'] == number)
        if body is not None:
            issue.update(body)
        return issue.copy()


class ViolationFilingTests(unittest.TestCase):
    def test_second_filing_keeps_one_issue_and_no_repeated_evidence(self):
        with tempfile.TemporaryDirectory() as location:
            report = Path(location)
            snapshot = report / 'violation-snapshots/M3-follow-20'
            snapshot.mkdir(parents=True)
            (snapshot / 'level.dat').touch()
            event = ('{"id":"M3-follow","detail":"Far by 26 blocks","tick":20,'
                     '"snapshot":"violation-snapshots/M3-follow-20"}\n')
            (report / 'mushroom-violations.jsonl').write_text(event + event)
            items = list(observations(report, 'seed-1', 'a' * 40))
            github = FakeGithub()
            receipts = report / 'receipts.json'
            self.assertEqual(reconcile(github, items, receipts), [('created', 123)])
            self.assertEqual(reconcile(github, items, receipts), [('unchanged', 123)])
            self.assertEqual(len(github.writes), 1)
            self.assertEqual(github.records[0]['labels'], [LABEL])

            other_run = list(observations(report, 'seed-2', 'a' * 40))
            self.assertEqual(reconcile(github, other_run, receipts), [('updated', 123)])
            self.assertEqual(reconcile(github, other_run, receipts), [('unchanged', 123)])
            self.assertEqual(len(github.records), 1)
            self.assertEqual(len(github.writes), 2)

    def test_unverified_or_outside_snapshot_is_not_filed(self):
        with tempfile.TemporaryDirectory() as location:
            report = Path(location)
            (report / 'level.dat').touch()
            (report / 'mushroom-violations.jsonl').write_text(
                '{"id":"M3-follow","detail":"Far","snapshot":"."}\n')
            self.assertEqual(list(observations(report, 'seed-1', 'a' * 40)), [])

    def test_uncertain_creation_waits_for_the_remote_issue(self):
        class DelayedGithub(FakeGithub):
            visible = False

            def issues(self):
                return self.records.copy() if self.visible else []

            def request(self, method, path, body=None):
                issue = super().request(method, path, body)
                if method == 'POST':
                    raise TimeoutError('Lost the response after creating the issue')
                return issue

        with tempfile.TemporaryDirectory() as location:
            receipt = Path(location) / 'receipts.json'
            github = DelayedGithub()
            item = {'marker': '<!-- invariant -->', 'title': 'M3 follow',
                    'evidence_marker': '<!-- evidence -->', 'evidence': 'Verified reproduction'}
            with self.assertRaises(TimeoutError):
                reconcile(github, [item], receipt)
            with self.assertRaisesRegex(ValueError, 'earlier filing'):
                reconcile(github, [item], receipt)
            github.visible = True
            self.assertEqual(reconcile(github, [item], receipt), [('unchanged', 123)])
            self.assertEqual(len(github.writes), 1)
