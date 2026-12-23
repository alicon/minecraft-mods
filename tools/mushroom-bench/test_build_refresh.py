"""A moved pin can reuse public source edits, never the result of an earlier gate."""

from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import bet_factory as factory
import bet_queue
from fixtures import read_json
from kb import KNOWLEDGE_DATABASE, writer


class PublicRefreshTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name).resolve()
        self.repo = self.home / 'repo'
        self.job = self.home / 'knowledge/candidate-jobs/11'
        self.job.mkdir(parents=True)
        self.repo.mkdir()
        self.git = lambda *args: factory.git(self.repo, *args)
        self.git('init', '-q', '-b', 'main')
        self.git('config', 'user.name', 'Test')
        self.git('config', 'user.email', 'test@example.org')
        self.git('config', 'commit.gpgsign', 'false')
        self.git('init', '-q', '--bare', str(self.home / 'origin.git'))
        self.git('remote', 'add', 'origin', str(self.home / 'origin.git'))
        self.base = self.commit('play.txt', 'before')
        self.pin = self.commit('other.txt', 'new production')
        self.db = self.home / KNOWLEDGE_DATABASE
        with writer(self.db) as db:
            bet_queue.register(db, dict(hypothesis='build a roof', segment='S4-blaze',
                                        success='stay dry', refuted='stay wet'), 11)
            db.execute("UPDATE candidate_bet SET base=?, state='building', lane='linux' WHERE issue=11", (self.base,))
        self.row = factory.current(self.home, 11)

    def commit(self, name, value):
        (self.repo / name).write_text(value + '\n')
        self.git('add', name)
        self.git('commit', '-qm', value)
        return self.git('rev-parse', 'HEAD')

    def run_build(self, pins, row=None):
        def generate(config, worktree, source, lineage, **kwargs):
            (worktree / 'play.txt').write_text('build shelter\n')

        with patch('bet_factory.production_pin', side_effect=pins), patch('bet_factory.generate', side_effect=generate) as gen, \
                patch('bet_factory.focused_tests', wraps=factory.focused_tests) as checks:
            self.generated = gen
            self.checks = checks
            return factory.tested_candidate(self.home, self.repo, self.job, row or self.row, {})

    def test_mid_build_move_uses_one_generated_change_and_tests_both_exact_sources(self):
        row, target, candidate = self.run_build([self.base, self.pin, self.pin])
        self.assertEqual(self.generated.call_count, 1)
        self.assertEqual(self.checks.call_count, 2)
        self.assertEqual(target, self.job / 'refresh')
        self.assertEqual(factory.build_directory(self.job, row), target)
        self.assertEqual(row['base'], self.pin)
        self.assertEqual((row['state'], row['candidate'], row['generation']), ('building', None, None))
        self.assertEqual(self.git('rev-parse', candidate + '^'), self.pin)
        self.assertEqual(self.git('show', candidate + ':other.txt'), 'new production')
        self.assertEqual(self.git('show', candidate + ':play.txt'), 'build shelter')
        old = read_json(self.job / 'build.json')['candidate']
        self.assertEqual(self.git('rev-parse', old + '^'), self.base)
        with writer(self.db) as db:
            self.assertEqual(db.execute('SELECT previous_base, previous_candidate, tested_base, tested_candidate '
                                        'FROM candidate_build_refresh').fetchall(), [(self.base, old, self.pin, candidate)])
        self.assertFalse(factory.can_refresh(row))
        with patch('bet_factory.production_pin', return_value=self.pin), patch('bet_factory.generate') as gen:
            self.assertEqual(factory.tested_candidate(self.home, self.repo, target, row, {})[2], candidate)
            gen.assert_not_called()

    def test_prelaunch_move_generates_only_on_current_production(self):
        row, _, candidate = self.run_build([self.pin, self.pin])
        self.assertEqual(self.generated.call_count, 1)
        self.assertEqual(self.checks.call_count, 1)
        self.assertEqual(self.generated.call_args.args[2]['base'], self.pin)
        self.assertEqual(self.git('rev-parse', candidate + '^'), self.pin)
        self.assertFalse((self.job / 'source').exists())
        self.assertFalse(factory.can_refresh(row))

    def test_overlapping_edits_or_second_move_cannot_change_admission(self):
        moved = self.commit('play.txt', 'overlap')
        with self.assertRaises((subprocess.CalledProcessError, ValueError)):
            self.run_build([self.base, moved])
        self.assertEqual(factory.current(self.home, 11)['base'], self.base)
        self.assertFalse((self.job / 'refresh/build.json').exists())

    def test_recheck_pin_inside_writer_before_changing_the_job(self):
        moved = self.commit('third.txt', 'newer')
        with self.assertRaisesRegex(ValueError, 'moved during'):
            self.run_build([self.base, self.pin, moved])
        self.assertEqual(factory.current(self.home, 11)['base'], self.base)
        with writer(self.db) as db:
            self.assertFalse(db.execute('SELECT * FROM candidate_build_refresh').fetchall())

    def test_held_out_transfer_and_explicit_retry_never_change_bases(self):
        for key, value in [('receipt_issue', 301), ('generation', 1), ('offer_lane', 'linux'),
                           ('candidate', 'a' * 40), ('profile_path', 'fixed'), ('build_retry_issue', 11),
                           ('state', 'passed'), ('novelty', 'tweak'), ('refreshed_issue', 11)]:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'Production advanced'):
                self.run_build([self.pin], {**self.row, key: value})
        self.generated.assert_not_called()
        self.assertFalse((self.job / 'refresh').exists())

    def test_do_not_replace_preexisting_or_protected_work(self):
        for name in ('source', 'private-recheck.json', 'refresh', '.mushroom-private-benchmark'):
            with self.subTest(name=name):
                marker = self.job / name
                marker.touch()
                with self.assertRaises(ValueError):
                    self.run_build([self.pin])
                self.generated.assert_not_called()
                self.assertEqual(marker.read_bytes(), b'')
                marker.unlink()

    def test_worker_restart_uses_tested_public_edits_even_when_pin_already_advanced(self):
        _, _, first = self.run_build([self.base, self.base])
        self.assertTrue((self.job / 'build.json').is_file())
        row, _, second = self.run_build([self.pin, self.pin, self.pin])
        self.generated.assert_not_called()
        self.assertEqual(self.checks.call_count, 1)
        self.assertNotEqual(first, second)
        self.assertEqual(self.git('rev-parse', second + '^'), self.pin)
        self.assertEqual(row['base'], self.pin)

    def test_existing_receipt_cannot_bypass_public_path_check(self):
        (self.job / 'build.json').write_text('unreadable')
        (self.job / 'private-recheck.json').touch()
        with patch('bet_factory.read_json') as load, self.assertRaisesRegex(ValueError, 'protected'):
            self.run_build([self.pin])
        load.assert_not_called()

    def test_retest_failure_preserves_the_prior_build_without_changing_the_row(self):
        self.run_build([self.base, self.base])
        original = (self.job / 'build.json').read_bytes()
        with patch('bet_factory.production_pin', return_value=self.pin), \
                patch('bet_factory.focused_tests', side_effect=RuntimeError('regression')), \
                self.assertRaisesRegex(RuntimeError, 'regression'):
            factory.tested_candidate(self.home, self.repo, self.job, self.row, {})
        self.assertEqual((self.job / 'build.json').read_bytes(), original)
        self.assertFalse((self.job / 'refresh/build.json').exists())
        self.assertEqual(factory.current(self.home, 11), self.row)

    def test_decline_divergent_production_history(self):
        self.git('checkout', '-q', '--orphan', 'unrelated')
        unrelated = self.commit('new.txt', 'other history')
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_build([unrelated])
        self.assertFalse((self.job / 'refresh').exists())
        self.generated.assert_not_called()

    def test_dispatcher_preserves_in_progress_public_build_only_until_refresh(self):
        with writer(self.db) as db:
            factory.block_stale_builds(db, {'linux': self.pin})
        self.assertEqual(factory.current(self.home, 11), self.row)
        self.run_build([self.pin, self.pin])
        with writer(self.db) as db:
            factory.block_stale_builds(db, {'linux': self.pin})
            self.assertEqual(bet_queue.inventory(db)[0]['state'], 'building')
            factory.block_stale_builds(db, {'linux': 'c' * 40})
            self.assertEqual(bet_queue.inventory(db)[0]['state'], 'blocked')
            self.assertEqual(bet_queue.inventory(db)[0]['worker_reason'], 'Production pin advanced before disposition')

    def test_known_active_gate_keeps_recorded_call_and_candidate(self):
        with writer(self.db) as db:
            bet_queue.begin_gate(db, 11, self.pin, self.base, 'linux')
            before = bet_queue.inventory(db)
            factory.block_stale_builds(db, {'linux': self.pin})
            self.assertEqual(bet_queue.inventory(db), before)
            self.assertEqual(before[0]['state'], 'gating')
            self.assertEqual(before[0]['candidate'], self.pin)

    def trial_patch(self, *, prod_line=1, filename='tools/playtest-harness/src/expedition-navigation.mjs',
                    alter_after_check=False, change_after_pick=None):
        # Both revisions are real commits. The candidate adds a case near the
        # bottom while production moves its line number with an earlier edit.
        lines = [f'const n{i} = {i};' for i in range(40)]
        (self.repo / filename).parent.mkdir(parents=True, exist_ok=True)
        ancestor = self.commit(filename, '\n'.join(lines))
        changed = lines.copy()
        changed[31] = 'const n31 = 310;'
        candidate = self.commit(filename, '\n'.join(changed))
        self.git('checkout', '-q', '-b', 'production', ancestor)
        lines.insert(prod_line, '// new production behavior')
        pin = self.commit(filename, '\n'.join(lines))
        row = {**self.row, 'base': pin}

        def verify(worktree, home):
            self.assertEqual(factory.git(worktree, 'rev-parse', 'HEAD'), pin)
            if alter_after_check:
                (worktree / filename).write_text('unreviewed edit\n')
            factory.git(worktree, 'add', '--all')
            return [filename]

        real_git = factory.git

        def command(directory, *args):
            result = real_git(directory, *args)
            if change_after_pick and args[0] == 'cherry-pick':
                target = directory / (filename if change_after_pick == 'same-file' else 'extra.txt')
                target.write_text('another change\n')
                real_git(directory, 'add', str(target))
            return result

        with patch('bet_factory.focused_tests', side_effect=verify) as checks, patch('bet_factory.git', command):
            fresh = factory.build(self.home, self.repo, self.job, row, {}, carry=candidate)
        checks.assert_called_once()
        self.assertEqual(self.git('rev-parse', fresh + '^'), pin)
        changed.insert(prod_line, '// new production behavior')
        self.assertEqual(self.git('show', fresh + ':' + filename), '\n'.join(changed))
        self.assertEqual(read_json(self.job / 'build.json')['candidate'], fresh)

    def test_independent_edits_in_one_harness_file_rebuild_on_new_pin(self):
        self.trial_patch()

    def test_changed_nearby_context_rejects_even_a_clean_cherry_pick(self):
        with self.assertRaisesRegex(ValueError, 'new pin'):
            self.trial_patch(prod_line=28)
        self.assertFalse((self.job / 'build.json').exists())

    def test_unrelated_change_in_another_file_type_still_requires_the_original_blob(self):
        with self.assertRaisesRegex(ValueError, 'new pin'):
            self.trial_patch(filename='other.js')

    def test_extra_staged_file_cannot_ride_along_on_an_independent_edit(self):
        with self.assertRaisesRegex(ValueError, 'new pin'):
            self.trial_patch(change_after_pick='extra-file')

    def test_rebuilt_tree_is_still_bound_to_the_exact_staged_edit_after_testing(self):
        with self.assertRaisesRegex(ValueError, 'during its rebuild'):
            self.trial_patch(alter_after_check=True)
        self.assertFalse((self.job / 'build.json').exists())

    def test_different_change_on_the_same_path_cannot_pass_the_tree_comparison(self):
        with self.assertRaisesRegex(ValueError, 'new pin'):
            self.trial_patch(change_after_pick='same-file')
        self.assertFalse((self.job / 'build.json').exists())

    def test_moved_mode_symlink_and_protected_edits_cannot_use_a_context_exception(self):
        ordinary = 'tools/playtest-harness/src/expedition-home.mjs'
        for path, mode in ((ordinary, '100755'), (ordinary, '120000'),
                           ('tools/playtest-harness/src/dojo-helper.js', '100644'),
                           ('tools/playtest-harness/src/subdir/extra.js', '100644')):
            with self.subTest(path=path, mode=mode):
                before = f':100644 {mode} {self.base} {self.pin} M\t{path}'
                after = f':100644 {mode} {self.pin} {self.base} M\t{path}'
                with patch('bet_factory.subprocess.check_output') as patch_read:
                    self.assertFalse(factory.same_proposal(self.repo, self.base, before, after))
                    patch_read.assert_not_called()
