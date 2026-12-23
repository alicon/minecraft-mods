from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import bet_queue
from bet_factory import assign, build_directory, claims, command, focused_tests, main, request_build_retry
from bet_selection import confirmed_pass, private_roster
from fixtures import sha256, write_json
from gate_transfer import publish_transfer
from kb import KNOWLEDGE_DATABASE, record_gate_result, writer


BASE = 'a' * 40
CANDIDATE = 'b' * 40
OLD_TIMEOUT = "Command '['/tmp/runtime/bin/node', '--test', '/tmp/candidate/suite.test.mjs']' timed out after 299.9999 seconds"


class BetFactoryTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.database = self.home / KNOWLEDGE_DATABASE

    def register(self, db, issue, **changes):
        bet_queue.register(db, {'target': 'wood', 'hypothesis': f'Proposal {issue}', 'segment': 'S0-adopt',
                                'success': 'Reach stone', 'refuted': 'Still stuck', **changes}, issue)

    def block_build(self, db, issue, *, reason=OLD_TIMEOUT):
        self.register(db, issue)
        db.execute("UPDATE candidate_bet SET state='blocked', base=?, lane='linux' WHERE issue=?", (BASE, issue))
        db.execute('UPDATE candidate_job SET reason=? WHERE issue=?', (reason, issue))
        directory = self.home / 'knowledge/candidate-jobs' / str(issue)
        directory.mkdir(parents=True)
        return directory

    def test_admission_respects_existing_gates_and_paused_windows(self):
        with writer(self.database) as db:
            for number in range(1, 5):
                self.register(db, number)
            bet_queue.begin_gate(db, 1, CANDIDATE, BASE, 'mac')
            rows = assign(db, {'mac': BASE, 'linux': BASE, 'windows': BASE}, {'mac': 8, 'linux': 11, 'windows': 0})
            self.assertEqual([(row['issue'], row['lane'], row['state']) for row in rows],
                             [(1, 'mac', 'gating'), (2, 'linux', 'building'), (3, None, 'queued'), (4, None, 'queued')])
            with self.assertRaisesRegex(ValueError, 'another base or lane'):
                bet_queue.begin_gate(db, 2, CANDIDATE, BASE, 'windows')
            self.assertEqual(rows, assign(db, {'mac': BASE, 'linux': BASE}, {'mac': 8, 'linux': 11}))

    def test_structural_bets_get_the_next_open_lane(self):
        with writer(self.database) as db:
            self.register(db, 1)
            self.register(db, 2)
            self.register(db, 3)
            db.execute("UPDATE candidate_bet SET state='passed', lane='mac' WHERE issue=1")
            db.execute("UPDATE candidate_bet SET novelty='tweak' WHERE issue=2")
            rows = assign(db, {'mac': BASE}, {'mac': 8}, held_out_ready=set())
            self.assertEqual([(row['issue'], row['state']) for row in rows],
                             [(1, 'passed'), (2, 'queued'), (3, 'building')])

    def test_dojo_builder_cannot_edit_the_server_report(self):
        path = 'mods/mushroom-the-yorkie/ExpeditionDojoLessonProgress.java'
        with patch('bet_factory.git', side_effect=['', path]):
            with self.assertRaisesRegex(ValueError, 'measurement path'):
                focused_tests(Path('.'), Path('.'))

    def test_focused_tests_allow_the_full_public_harness_to_finish(self):
        worktree = self.home / 'source'
        harness = worktree / 'tools/playtest-harness'
        src = harness / 'src'
        src.mkdir(parents=True)
        implementation = src / 'gameplay.mjs'
        tests = [src / 'gameplay.test.mjs', src / 'other.test.js']
        for path in (implementation, *tests):
            path.touch()
        changed = 'tools/playtest-harness/src/gameplay.mjs'
        syntax = []

        def run(cwd, *args, timeout=120):
            if '--check' in args:
                syntax.append(args[2])
            if '--test' in args:
                self.assertEqual(cwd, harness)
                self.assertEqual(args[2:], tuple(map(str, tests)))
                if timeout < 462:
                    raise subprocess.TimeoutExpired(args, timeout)
                self.assertLessEqual(timeout, 900)

        with patch('bet_factory.git', side_effect=['', changed, '']), patch('bet_factory.command', side_effect=run):
            self.assertEqual(focused_tests(worktree, self.home), [changed])
        self.assertEqual(syntax, list(map(str, sorted([implementation, *tests]))))

    def test_retry_accepts_the_actual_factory_timeout_and_preserves_its_argv(self):
        def expired(argv, **options):
            raise subprocess.TimeoutExpired(argv, options['timeout'] - 0.000044)

        with patch('bet_factory.subprocess.run', side_effect=expired), self.assertRaises(subprocess.TimeoutExpired) as exc:
            command(self.home, '/tmp/runtime/bin/node', '--test', '/tmp/my suite/a.test.js', '/tmp/b.test.mjs', timeout=300)
        reason = str(exc.exception)
        with writer(self.database) as db:
            self.block_build(db, 1, reason=reason)
            bet_queue.retry_legacy_build(db, 1, BASE, CANDIDATE, 'linux', 1)
            self.assertEqual(db.execute('SELECT worker_reason FROM candidate_build_retry').fetchone(), (reason,))
            self.assertEqual(db.execute('SELECT state, base FROM candidate_bet').fetchone(), ('building', CANDIDATE))

    def test_retry_rejects_malformed_or_non_suite_timeout_commands(self):
        with writer(self.database) as db:
            self.block_build(db, 1)
            for reason in (OLD_TIMEOUT.replace(']', ')'), OLD_TIMEOUT.replace('.test.mjs', '.mjs'),
                           OLD_TIMEOUT.replace('--test', '--check'), OLD_TIMEOUT.replace('299.9999', '900'),
                           OLD_TIMEOUT.replace("'/tmp/candidate/suite.test.mjs'", "'--watch'")):
                with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, 'no legacy five-minute'):
                    db.execute('UPDATE candidate_job SET reason=? WHERE issue=1', (reason,))
                    bet_queue.retry_legacy_build(db, 1, BASE, CANDIDATE, 'linux', 1)
            self.assertEqual(db.execute('SELECT count(*) FROM candidate_build_retry').fetchone(), (0,))

    def test_explicit_retry_cli_rebuilds_only_one_legacy_timeout(self):
        with writer(self.database) as db:
            directory = self.block_build(db, 1)
            self.block_build(db, 2)
        log = directory / 'worker.log'
        log.write_text('previous build evidence\n')
        source = directory / 'source'
        source.mkdir()
        (source / 'old-edit.txt').write_text('previous candidate\n')
        argv = [str(self.home), str(self.home), '1', '--retry-build', '--expected-base', BASE, '--expected-pin', CANDIDATE]
        with (patch('bet_factory.production_pin', return_value=CANDIDATE),
              patch('bet_factory.git') as git, patch('bet_factory.worker') as worker,
              patch('bet_factory.start_workers') as dispatch, redirect_stdout(io.StringIO()) as out):
            main(argv)
            self.assertEqual(json.loads(out.getvalue()),
                             {'issue': 1, 'state': 'building', 'lane': 'linux', 'base': CANDIDATE})
            git.assert_called_once_with(self.home, 'cat-file', '-e', f'{CANDIDATE}^{{commit}}')
            worker.assert_not_called()
            dispatch.assert_not_called()
        with writer(self.database) as db:
            retry, untouched = bet_queue.inventory(db)
            self.assertIsNone(retry['candidate'])
            self.assertIsNone(retry['generation'])
            self.assertEqual((untouched['state'], untouched['worker_reason']), ('blocked', OLD_TIMEOUT))
            self.assertEqual(build_directory(directory, retry), directory / 'retry')
            self.assertEqual(db.execute('SELECT previous_base, worker_reason, retry_base FROM candidate_build_retry')
                             .fetchall(), [(BASE, OLD_TIMEOUT, CANDIDATE)])
        self.assertEqual(log.read_text(), 'previous build evidence\n')
        self.assertEqual((source / 'old-edit.txt').read_text(), 'previous candidate\n')
        (directory / 'retry').symlink_to(source, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'retry directory is protected or linked'):
            build_directory(directory, retry)

    def test_retry_rejects_ineligible_or_changed_attempts(self):
        with writer(self.database) as db:
            directory = self.block_build(db, 1)
            self.block_build(db, 2, reason='node --test timed out after 900 seconds (123 test files)')
        with patch('bet_factory.production_pin', return_value=CANDIDATE), patch('bet_factory.git'):
            with self.assertRaisesRegex(ValueError, 'production pin has changed'):
                request_build_retry(self.home, self.home, 1, BASE, BASE)
            with self.assertRaisesRegex(ValueError, 'expected base and lane'):
                request_build_retry(self.home, self.home, 1, CANDIDATE, CANDIDATE)
            with self.assertRaisesRegex(ValueError, 'no legacy five-minute'):
                request_build_retry(self.home, self.home, 2, BASE, CANDIDATE)
            with writer(self.database) as db:
                db.execute("UPDATE candidate_bet SET candidate=? WHERE issue=2", (CANDIDATE,))
                db.execute('UPDATE candidate_job SET reason=? WHERE issue=2', (OLD_TIMEOUT,))
            with self.assertRaisesRegex(ValueError, 'eligible blocked build'):
                request_build_retry(self.home, self.home, 2, BASE, CANDIDATE)
            with writer(self.database) as db:
                db.execute("UPDATE candidate_bet SET candidate=NULL WHERE issue=2")
            for marker in ('.mushroom-private-benchmark', '.mushroom-text-only'):
                with self.subTest(marker=marker):
                    flag = directory / marker
                    flag.touch()
                    with patch('bet_factory.writer') as store:
                        with self.assertRaisesRegex(ValueError, 'existing public job'):
                            request_build_retry(self.home, self.home, 1, BASE, CANDIDATE)
                        store.assert_not_called()
                    flag.unlink()
            with writer(self.database) as db:
                db.execute("UPDATE candidate_bet SET state='building' WHERE issue=2")
            with self.assertRaisesRegex(ValueError, 'lane or factory is busy'):
                request_build_retry(self.home, self.home, 1, BASE, CANDIDATE)
            with writer(self.database) as db:
                db.execute("UPDATE candidate_bet SET state='blocked' WHERE issue=2")
            request_build_retry(self.home, self.home, 1, BASE, CANDIDATE)
            with self.assertRaisesRegex(ValueError, 'eligible blocked build'):
                request_build_retry(self.home, self.home, 1, CANDIDATE, CANDIDATE)
        with writer(self.database) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM candidate_build_retry').fetchone(), (1,))

    def test_dojo_offer_uses_one_paired_improvement_claim(self):
        row = {'offer_scope': '["reach-portal-room"]', 'offer_claim': 'reach-portal-room'}
        self.assertEqual(claims(row), ['--claim', 'metric:dumb-share:reach-portal-room'])

    def test_current_pass_must_match_the_generation_and_exact_host(self):
        with writer(self.database) as db:
            self.register(db, 1)
            bet_queue.begin_gate(db, 1, CANDIDATE, BASE, 'mac')
        path = self.home / 'bench/gates' / f'{CANDIDATE}.json'
        receipt = {'version': 1, 'candidate': CANDIDATE, 'base': BASE, 'host': 'mac', 'verdict': 'PASS',
                   'at': '2026-12-05T04:00:00+00:00', 'reason': 'Declared improvement measured',
                   'measured_scope': ['S0-adopt']}
        write_json(path, receipt)
        with self.assertRaisesRegex(ValueError, 'currently installed private roster'):
            confirmed_pass(self.home, {'candidate': CANDIDATE, 'lane': 'mac'})
        roster = private_roster(self.home, 'mac')
        write_json(roster, {'version': 1})
        roster.parent.chmod(0o700)
        roster.chmod(0o600)
        receipt.update(held_out={'verdict': 'PASS', 'segments': ['S0-adopt']},
                       held_out_roster={'sha256': sha256(roster)}, overfit_suspect=[], scope=['S0-adopt'])
        record_gate_result(self.home, path, receipt)
        with writer(self.database) as db:
            row, = bet_queue.inventory(db)
        write_json(path, receipt)
        self.assertEqual(confirmed_pass(self.home, row), receipt)
        write_json(path, {**receipt, 'reason': 'different result'})
        with self.assertRaisesRegex(ValueError, 'same measured PASS'):
            confirmed_pass(self.home, row)
        with self.assertRaisesRegex(ValueError, 'currently installed private roster'):
            confirmed_pass(self.home, {**row, 'lane': 'linux'})

    def test_different_profile_cannot_select_or_publish_a_transfer(self):
        path = self.home / 'bench/gates' / f'{CANDIDATE}.json'
        with writer(self.database) as db:
            self.register(db, 1)
            bet_queue.begin_gate(db, 1, CANDIDATE, BASE, 'mac')
            db.execute("INSERT INTO candidate_transfer VALUES (1, 301, '/verified.jar', 'profile')")
        ordinary = {'version': 1, 'candidate': CANDIDATE, 'base': BASE, 'host': 'mac', 'verdict': 'PASS',
                    'at': '2026-12-05T04:00:00+00:00', 'reason': 'Declared improvement measured',
                    'measured_scope': ['S0-adopt']}
        record_gate_result(self.home, path, ordinary)
        with writer(self.database) as db:
            self.assertEqual(bet_queue.inventory(db)[0]['state'], 'gating')
        exact = {**ordinary, 'baritone_sha256': {'candidate': 'profile'}, 'held_out_attempts': ['private-fixture']}
        record_gate_result(self.home, path, exact)
        write_json(path, {'version': 2, 'hosts': {'mac': exact}})
        with writer(self.database) as db:
            row, = bet_queue.inventory(db)
        with patch('gate_transfer.github_client'), patch('gate_transfer.gate_table', return_value='Visible summary'), \
                patch('gate_transfer.post_memo') as publish:
            publish_transfer(self.home, row)
        self.assertEqual(publish.call_args.kwargs['issue'], 301)
        self.assertIn(CANDIDATE, publish.call_args.args[3])
        self.assertIn('private comparison still required', publish.call_args.args[3])
        self.assertNotIn('private-fixture', publish.call_args.args[3])

    def test_recombined_proposals_reference_existing_retired_lineage(self):
        with writer(self.database) as db:
            self.register(db, 1)
            with self.assertRaisesRegex(ValueError, 'not a scored retired candidate'):
                self.register(db, 2, lineage_issue=1)
            db.execute("UPDATE candidate_bet SET state='retired' WHERE issue=1")
            self.register(db, 2, lineage_issue=1)
            self.assertEqual(bet_queue.inventory(db)[1]['lineage'], 1)
