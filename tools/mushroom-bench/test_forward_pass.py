from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from forward_pass import ForwardConflict, gate_digest, git, land_on_main, merge_tree, promote, promotion_matches


class ForwardPassTest(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.repo = Path(scratch.name)
        git(self.repo, 'init', '--quiet')
        git(self.repo, 'config', 'user.name', 'QA')
        git(self.repo, 'config', 'user.email', 'qa@example.invalid')
        (self.repo / 'walker').write_text('old approach\n')
        self.base = self.commit('control')
        (self.repo / 'walker').write_text('measured approach\n')
        self.candidate = self.commit('candidate')
        git(self.repo, 'checkout', '--quiet', '--detach', self.base)
        (self.repo / 'other').write_text('owner release\n')
        self.live = self.commit('owner release')

    def commit(self, message):
        git(self.repo, 'add', '.')
        git(self.repo, 'commit', '--quiet', '-m', message)
        return git(self.repo, 'rev-parse', 'HEAD')

    def test_applies_only_measured_changes_to_current_tree(self):
        tree = merge_tree(self.repo, self.live, self.candidate, base=self.base)
        revision = git(self.repo, 'commit-tree', tree, '-p', self.live, '-m', 'forward port')
        self.assertEqual(git(self.repo, 'show', f'{revision}:walker'), 'measured approach')
        self.assertEqual(git(self.repo, 'show', f'{revision}:other'), 'owner release')
        self.assertEqual(git(self.repo, 'rev-parse', f'{revision}^'), self.live)

    def test_landing_preserves_the_exact_checked_commit_and_newer_main(self):
        with TemporaryDirectory() as origin:
            git(self.repo, 'init', '--bare', '--quiet', origin)
            git(self.repo, 'remote', 'add', 'origin', origin)
            git(self.repo, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
            (self.repo / 'main-only').write_text('later main change\n')
            main = self.commit('main advanced independently')
            git(self.repo, 'push', 'origin', f'{main}:refs/heads/main')
            tree = merge_tree(self.repo, self.live, self.candidate, base=self.base)
            checked = git(self.repo, 'commit-tree', tree, '-p', self.live, '-m', 'checked forward port')
            land_on_main(self.repo, self.repo, {'issue': 301}, self.live, checked)
            self.assertEqual(git(self.repo, 'show', 'origin/main:main-only'), 'later main change')
            self.assertEqual(git(self.repo, 'rev-parse', 'origin/main^2'), checked)

    def test_conflict_opens_review_without_building_or_pinning(self):
        (self.repo / 'walker').write_text('a different released approach\n')
        self.live = self.commit('overlapping release')
        row = {'candidate': self.candidate, 'base': self.base, 'lane': 'linux'}
        with patch('forward_pass.conflict_pr', return_value='https://example.invalid/review') as conflict, \
                patch('forward_pass.check_source') as build:
            with self.assertRaisesRegex(ForwardConflict, 'example.invalid/review'):
                promote(self.repo, self.repo, self.repo, row, {}, {}, self.live)
        conflict.assert_called_once_with(self.repo, self.repo, row, self.live, self.candidate)
        build.assert_not_called()

    def test_receipt_proves_original_pass_and_forwarded_pin(self):
        row = {'candidate': self.candidate, 'base': self.base}
        gate = {'verdict': 'PASS'}
        pin = {'revision': self.live, 'qualified_release': {'forwarded_gate': {
            **row, 'receipt_sha256': gate_digest(gate)}}}
        self.assertTrue(promotion_matches(pin, row, gate))
        self.assertFalse(promotion_matches(pin, row, {**gate, 'verdict': 'REJECT'}))


if __name__ == '__main__':
    unittest.main()
