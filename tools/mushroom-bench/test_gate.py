from argparse import Namespace
from contextlib import ExitStack, redirect_stdout
import io
from pathlib import Path
import sqlite3
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from bench import (DEFINITIONS, cached_gate_results, evaluate_gate, gate_category_evidence, import_trials, main,
                   import_standing_trials, parse_args, reclassify_trial)
from fixtures import read_json, sha256, write_json
from fixture_adapters import git as fixture_git, prepared_comparison
from gate import FIRST_LOOK, compare_gate, decisive_gate, gate_conditions, gate_table
from heldout import HeldOut
from ladders import rung_specs
from pool_supervisor import require_benchmark_pass
from results import OWNER_DEATH_CATEGORY, classify, fisher_exact, summarize


def attempt(passes, *, harness_failures=0, category='route', tick_rate=20, host='mac', size=10):
    trials = []
    for seed in range(size):
        if seed < passes:
            outcome = 'pass'
        elif seed >= size - harness_failures:
            outcome = 'fail-harness'
        else:
            outcome = 'fail-bot'
        trials.append({'fixture': f'seed-{seed}', 'seed': seed, 'origin': 'assisted',
                       'fixture_sha256': str(seed) * 64, 'host': host, 'outcome': outcome,
                       'category': category if outcome == 'fail-bot' else None})
    return {'bridge_sha256': 'a' * 64, 'suite_sha256': 'b' * 64, 'tick_rate': tick_rate, 'hosts': [host],
            'segments': {'S4-blaze': summarize(trials)}}


def cohort(before, after, *, offset=0, category='route', size=10):
    results = []
    for side, passes in enumerate((before, after)):
        result = attempt(passes, category=category if side else 'route', size=size)
        result.update(revision='cd'[side] * 40, snapshot_sha256='ef'[side] * 64, launcher_policy='rules',
                      finished_at='2026-12-04T20:00:00Z')
        if offset:
            for trial in result['segments']['S4-blaze']['runs']:
                trial.update(seed=trial['seed'] + offset, fixture=f"holdout-{trial['fixture']}",
                             fixture_sha256='holdout-' + trial['fixture_sha256'])
        results.append(result)
    return results


class GateTests(unittest.TestCase):
    def test_resume_checks_the_native_baritone_proof_from_linux(self):
        with tempfile.TemporaryDirectory() as location:
            report = Path(location)
            revision, driver = 'a' * 40, 'b' * 64
            (report / 'source-build.txt').write_text(f'Revision {revision}\nBaritone 1.17.0 SHA-256 {driver}\n')
            (report / 'campaign-launch').write_text('walk_driver=baritone\n')
            definition = {'pass': {}, 'stage': 'stone', 'start': {'origin': 'natural'}}
            trial = {'host': 'linux', 'seed': 1, 'report': str(report), 'outcome': 'pass', 'returncode': 0,
                     'baritone_sha256': driver, 'walk_driver': 'baritone'}
            settings = report / 'baritone-settings.json'
            write_json(settings, {'renderGoal': True, 'renderPath': True})
            with patch('bench.classify', return_value=('pass', None)):
                replay = reclassify_trial(report, trial, ('seed-1', 1, None), revision, definition,
                                          verify_source=True, baritone_sha256=driver)
            self.assertEqual(replay['baritone_settings'], {'renderGoal': True, 'renderPath': True})
            write_json(settings, {'renderGoal': True, 'renderPath': False})
            with self.assertRaisesRegex(ValueError, 'did not verify the Baritone profile'):
                reclassify_trial(report, trial, ('seed-1', 1, None), revision, definition,
                                 verify_source=True, baritone_sha256=driver)

    def test_prepared_resume_requeues_a_failed_launch_before_baritone_attestation(self):
        with tempfile.TemporaryDirectory() as location:
            root = Path(location)
            report = root / 'failed-launch'
            report.mkdir()
            definition = {'pass': {}, 'stage': 'stone', 'start': {'origin': 'assisted'}}
            revision, baritone = 'a' * 40, 'b' * 64
            (report / 'source-build.txt').write_text(f'Revision {revision}\n')
            (report / 'game.log').write_text('Client launcher exited before world creation\n')
            receipt = {'revision': revision, 'tick_rate': 20, 'scope': 'ladder', 'hosts': ['mac'],
                       'baritone_sha256': baritone, 'baritone_overlay': {'renderGoal': True, 'renderPath': True}}
            trial = {'host': 'mac', 'fixture': 'seed-1', 'seed': 1, 'report': str(report), 'outcome': 'fail-harness',
                     'returncode': 1, 'baritone_sha256': baritone, 'walk_driver': 'baritone'}
            attempt = root / 'attempt.json'
            write_json(attempt, {**receipt, 'segments': {'iron': {'runs': [trial]}}})
            self.assertEqual(import_trials([attempt], receipt, {'iron': [('seed-1', 1, None)]},
                                           {'iron': definition}), {})

    def test_fixture_runtime_keeps_the_different_walking_code_in_each_arm(self):
        with tempfile.TemporaryDirectory() as location:
            repo = Path(location)
            fixture_git(repo, 'init', '-q')
            fixture_git(repo, 'config', 'user.email', 'qa@invalid')
            fixture_git(repo, 'config', 'user.name', 'QA Test')
            path = 'tools/playtest-harness/src/expedition-supplies.mjs'
            script = repo / path
            script.parent.mkdir(parents=True)

            def commit(walk, fixture):
                script.write_text(f'{walk}\n' + 'common\n' * 12 + f'{fixture}\n')
                fixture_git(repo, 'add', path)
                fixture_git(repo, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Test revision')
                return fixture_git(repo, 'rev-parse', 'HEAD')

            original_base = commit('rules', 'legacy')
            reference = commit('rules', 'restored')
            for advance in (False, True):
                with self.subTest(advanced_production=advance):
                    subprocess.run(['git', 'checkout', '--detach', '-q', original_base], cwd=repo, check=True)
                    if advance:
                        watcher = repo / 'watcher.txt'
                        watcher.write_text('New production watcher')
                        fixture_git(repo, 'add', str(watcher))
                    base = commit('current-rules', 'legacy') if advance else original_base
                    candidate = commit('baritone', 'legacy')
                    adapter = prepared_comparison(repo, base, candidate, reference, ['find-exposed-iron'])
                    runtimes = adapter['runtime_revisions']
                    for side, revision, walking in (
                        ('base', base, 'current-rules' if advance else 'rules'),
                        ('candidate', candidate, 'baritone'),
                    ):
                        self.assertEqual(fixture_git(repo, 'rev-parse', runtimes[side] + '^'), revision)
                        content = fixture_git(repo, 'show', f'{runtimes[side]}:{path}').splitlines()
                        self.assertEqual((content[0], content[-1]), (walking, 'restored'))
                        if advance:
                            self.assertEqual(fixture_git(repo, 'show', f'{runtimes[side]}:watcher.txt'),
                                             'New production watcher')


    def test_scoped_release_requires_both_exact_rosters(self):
        with tempfile.TemporaryDirectory() as location:
            home = Path(location)
            base, candidate = 'a' * 40, 'b' * 40
            name = 'roster-0123456789abcdef.json'
            public = home / 'bench/ladders/mac/v3' / name
            sealed = home / 'bench/held-out/mac/prepared-v3' / name
            rungs = ['find-exposed-iron']
            write_json(public, {'rungs': dict.fromkeys(rungs)})
            write_json(sealed, {'version': 3})
            sealed.parent.parent.chmod(0o700)
            sealed.parent.chmod(0o700)
            sealed.chmod(0o600)
            receipt = {'version': 1, 'candidate': candidate, 'base': base, 'host': 'mac', 'verdict': 'PASS',
                       'full_suite': True, 'scope': rungs, 'measured_scope': rungs,
                       'prepared_ladder': {'version': 3, 'manifest': name, 'sha256': sha256(public)},
                       'held_out': {'verdict': 'PASS', 'segments': rungs}, 'overfit_suspect': [],
                       'held_out_roster': {'sha256': sha256(sealed)}}
            write_json(home / 'bench/gates' / f'{candidate}.json', receipt)
            self.assertEqual(require_benchmark_pass(home, candidate, host='mac', base=base), receipt)
            sealed.chmod(0o644)
            with self.assertRaisesRegex(RuntimeError, 'held-out comparison'):
                require_benchmark_pass(home, candidate, host='mac', base=base)

    def test_prepared_gate_keeps_every_rung_and_all_30_pairs_in_both_cohorts(self):
        names = ('mine-iron', 'light-portal')
        definitions = {name: {'start': {'origin': 'assisted'}, 'parent': parent}
                       for name, parent in zip(names, ('S2-iron', 'S3-portal'))}
        public, private = cohort(6, 15, size=30), cohort(6, 15, offset=200, size=30)
        for arm in (*public, *private):
            scored = arm['segments'].pop('S4-blaze')
            arm['segments'] = dict.fromkeys(names, scored)
        result = self.check_prepared_gate(definitions, public, private, 30, 'mine-iron', expected=0)
        self.assertEqual(result['held_out']['verdict'], 'PASS')

    def test_prepared_gate_rejects_visible_only_gain_across_the_full_route(self):
        core = {row['id']: row for row in read_json(DEFINITIONS)}
        _, rungs = rung_specs(core, 3)
        self.assertEqual({spec['parent'] for spec in rungs.values()}, set(core))
        definitions = {name: {**spec, 'start': {'origin': 'assisted'}} for name, spec in rungs.items()}
        target = 'mine-three-iron'
        public, private = cohort(2, 8), cohort(2, 2, offset=200)
        for pair in (public, private):
            baseline = pair[0]['segments']['S4-blaze']
            for arm in pair:
                target_score = arm['segments']['S4-blaze']
                arm['segments'] = {name: target_score if name == target else baseline for name in rungs}
        result = self.check_prepared_gate(definitions, public, private, 10, target, expected=1)
        self.assertEqual(result['verdict'], 'REJECT')
        self.assertIn('overfit-suspect', result['reason'])
        self.assertEqual(result['overfit_suspect'], [target])
        for decision, rates in ((result, (0.2, 0.8)), (result['held_out'], (0.2, 0.2))):
            self.assertEqual(set(decision['segments']), set(rungs))
            row = decision['segments'][target]
            self.assertEqual((row['base_rate'], row['candidate_rate']), rates)

    def check_prepared_gate(self, definitions, public, private, size, claim, expected):
        base, candidate = (arm['revision'] for arm in public)
        args = Namespace(claims=[claim], host='mac', tick_rate=20, issue=None, override=None,
                         change_kind='fix', slot_wait=5, sequential=True, hud_debug=True)
        logged = []

        def measure(options, _home, _definitions, *, held_out=None, ladder=None):
            self.assertIsNotNone(ladder)
            self.assertEqual(options.k, size)
            self.assertFalse(options.gate_preview)
            logged.append((options.revision, options.segments, bool(held_out)))
            result = next(arm for arm in (private if held_out else public) if arm['revision'] == options.revision)
            return {**result, 'run_id': f'attempt-{len(logged)}'}

        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()) as output:
            home = Path(tmp)
            visible_manifest = home / 'bench/ladders/mac/v3/roster.json'
            sealed = home / 'bench/held-out/mac/prepared-v3/roster.json'
            write_json(visible_manifest, {'version': 3, 'rungs': dict.fromkeys(definitions)})
            write_json(sealed, {'version': 3})
            ladder = SimpleNamespace(root=visible_manifest.parent, manifest=visible_manifest.name, digest=sha256(visible_manifest),
                                     identity={'version': 3, 'sha256': sha256(visible_manifest)}, cohort_size=size)
            holdout = HeldOut(sealed.parent, 3, sha256(sealed), {})
            path = home / 'bench/gates' / f'{candidate}.json'
            with ExitStack() as mocks:
                for target, value in (
                    ('bench.production_pin', base),
                    ('bench.git', 'tools/playtest-harness/controller.mjs'),
                    ('bench.checkout_blobs', {}),
                    ('bench.configured_holdout', holdout),
                    ('bench.cached_gate_results', ({'segments': {}}, [])),
                ):
                    mocks.enter_context(patch(target, return_value=value))
                mocks.enter_context(patch('bench.display_runtime_groups',
                                          side_effect=lambda _, rev, scope, *args, **kwargs: {rev: scope}))
                mocks.enter_context(patch('bench.run', side_effect=measure))
                self.assertEqual(evaluate_gate(args, home, definitions, candidate, base, path, ladder=ladder), expected)
            result = read_json(path)['hosts']['mac']
            self.assertEqual(result['prepared_ladder'], ladder.identity)
            self.assertEqual(result['prepared_cohort_size'], size)
            self.assertEqual(result['measured_scope'], list(definitions))
            self.assertNotIn('first_look', result)
            self.assertEqual(logged, [(head, None, sealed) for sealed in (False, True)
                                      for head in (base, candidate)])
            if expected:
                self.assertIn('overfit-suspect', output.getvalue())
                self.assertNotIn('holdout-seed-', output.getvalue() + path.read_text())
                with self.assertRaisesRegex(RuntimeError, 'did not grant PASS'):
                    require_benchmark_pass(home, candidate, host='mac', base=base)
            return result

    def test_observer_evidence_cannot_grant_promotion(self):
        base, candidate = attempt(0), attempt(10)
        candidate['observer_handoff'] = True
        with self.assertRaisesRegex(ValueError, 'observer intervention'):
            compare_gate(base, candidate, ('S4-blaze',), ('S4-blaze',))
        candidate.pop('observer_handoff')
        candidate['segments']['S4-blaze']['runs'][0]['observer_handoff'] = True
        with self.assertRaisesRegex(ValueError, 'observer intervention'):
            compare_gate(base, candidate, ('S4-blaze',), ('S4-blaze',))

    def test_watcher_assisted_evidence_cannot_grant_promotion(self):
        base, candidate = attempt(0), attempt(10)
        for evidence in (base, candidate['segments']['S4-blaze']['runs'][0]):
            evidence['watcher_enabled'] = True
            with self.assertRaisesRegex(ValueError, 'watcher disabled'):
                compare_gate(base, candidate, ('S4-blaze',), ('S4-blaze',))
            evidence.pop('watcher_enabled')

    def test_natural_postmortem_checks_matching_starts_only(self):
        base, candidate = attempt(10), attempt(10)
        for arm, seconds in ((base, 5), (candidate, 12)):
            trials = arm['segments']['S4-blaze']['runs']
            for trial in trials:
                trial['postmortem'] = {'span_seconds': 60, 'dumb_seconds': seconds}
            arm['segments']['S0-adopt'] = summarize([
                {**trial, 'origin': 'natural'} for trial in trials])
        decision = compare_gate(base, candidate, ('S0-adopt', 'S4-blaze'), require_postmortem=True)
        self.assertEqual(decision['verdict'], 'REJECT')
        self.assertEqual(decision['regressions'], ['S0-adopt'])
        self.assertEqual(decision['segments']['S0-adopt']['dumb_seconds_per_hour']['candidate'], 720)
        self.assertAlmostEqual(decision['segments']['S0-adopt']['dumb_seconds_per_hour']['regression_p'], 1 / 1024)
        for trial in candidate['segments']['S0-adopt']['runs'][1:]:
            trial['postmortem'] = {'span_seconds': 60, 'dumb_seconds': 5}
        noise = compare_gate(base, candidate, ('S0-adopt',), require_postmortem=True)
        self.assertEqual(noise['segments']['S0-adopt']['dumb_seconds_per_hour']['regression_p'], 0.5)
        self.assertEqual(noise['regressions'], [])
        candidate['segments']['S0-adopt']['runs'][0].pop('postmortem')
        decision = compare_gate(base, candidate, ('S0-adopt',), require_postmortem=True)
        self.assertEqual(decision['invalid_segments'], ['S0-adopt'])

    def evaluate(self, base, candidate, claims=(), **kwargs):
        return compare_gate(base, candidate, ('S4-blaze',), claims, **kwargs)

    def test_idle_stall_claim_uses_both_arms_even_when_objective_rates_tie(self):
        base, candidate = cohort(10, 10)
        for arm, penalty in ((base, 30), (candidate, 2)):
            for trial in arm['segments']['S4-blaze']['runs']:
                trial.update(idle_seconds=penalty, idle_penalty=penalty, play_score=100 - penalty)
        claim = 'category:idle-stall'
        result = self.evaluate(base, candidate, (claim,))
        self.assertEqual(result['verdict'], 'PASS')
        self.assertEqual(result['category_counts'][claim], {'base': 10, 'candidate': 0})
        self.assertEqual(self.evaluate(candidate, candidate, (claim,))['verdict'], 'REJECT')
        candidate['segments']['S4-blaze']['runs'][0].update(idle_seconds=None, idle_penalty=None, play_score=None)
        incomplete = self.evaluate(base, candidate, (claim,))
        self.assertEqual(incomplete['verdict'], 'REJECT')
        self.assertTrue(incomplete['segments']['S4-blaze']['idle_trace_missing'])

    def test_large_first_look_changes_can_stop_and_close_returns_need_the_rest(self):
        def look(before, after, offset=0):
            arms = cohort(before, after, offset=offset)
            for arm in arms:
                row = arm['segments']['S4-blaze']
                arm['segments']['S4-blaze'] = summarize(row['runs'][:FIRST_LOOK])
            return arms

        claim = ('S4-blaze',)
        self.assertEqual(decisive_gate(self.evaluate(*look(0, 5), claim)), 'PASS')
        self.assertEqual(decisive_gate(self.evaluate(*look(5, 0), claim)), 'REJECT')
        self.assertEqual(decisive_gate(self.evaluate(*look(0, 4), claim)), 'PASS')
        self.assertEqual(decisive_gate(self.evaluate(*look(4, 0), claim)), 'REJECT')
        self.assertIsNone(decisive_gate(self.evaluate(*look(1, 2), claim)))
        self.assertIsNone(decisive_gate(self.evaluate(*look(0, 5), claim, held_out=look(0, 1, offset=101))))

    def test_native_first_look_skips_or_resumes_the_full_cohort(self):
        name = 'S4-blaze'
        definition = next(item for item in read_json(DEFINITIONS) if item['id'] == name)
        for early_win, private_roster in ((True, True), (True, False), (False, False)):
            visible = cohort(0, 8)
            blind = cohort(0, 8, offset=101)
            base, candidate = [arm['revision'] for arm in visible]
            options = Namespace(claims=[name], host='mac', tick_rate=20, issue=None, override=None,
                                change_kind='fix', slot_wait=5, sequential=True)
            recorded = []

            def measure(args, _home, _definitions, *, held_out=None):
                source = blind if held_out else visible
                result = next(arm for arm in source if arm['revision'] == args.revision)
                rows = list(result['segments'][name]['runs'][:args.k])
                if args.k == FIRST_LOOK and args.revision == candidate and not early_win:
                    rows = [row if index == 0 else {**row, 'outcome': 'fail-bot', 'category': 'route'}
                            for index, row in enumerate(rows)]
                recorded.append((args.k, args.resume, bool(held_out)))
                return {**result, 'run_id': f'run-{len(recorded)}', 'segments': {name: summarize(rows)}}

            with tempfile.TemporaryDirectory() as temp, redirect_stdout(io.StringIO()):
                home = Path(temp)
                gate = home / 'bench/gates' / f'{candidate}.json'
                holdout = None
                if private_roster:
                    manifest = home / 'bench/held-out/mac/roster.json'
                    write_json(manifest, {'version': 1})
                    rows = blind[0]['segments'][name]['runs']
                    holdout = HeldOut(manifest.parent, 1, sha256(manifest),
                                      {name: [(row['fixture'], row['seed'], None) for row in rows]})
                with patch('bench.production_pin', return_value=base), \
                        patch('bench.git', return_value='tools/playtest-harness/controller.mjs'), \
                        patch('bench.assisted_comparison', return_value=None), \
                        patch('bench.configured_holdout', return_value=holdout), \
                        patch('bench.cached_gate_results', return_value=({'segments': {}}, [])), \
                        patch('bench.run', side_effect=measure):
                    self.assertEqual(evaluate_gate(options, home, {name: definition}, candidate, base, gate), 0)
                receipt = read_json(gate)['hosts']['mac']
                if private_roster:
                    self.assertEqual(recorded, [(FIRST_LOOK, [], False)] * 2 + [(FIRST_LOOK, [], True)] * 2)
                    self.assertEqual(receipt['first_look']['verdict'], 'PASS')
                elif early_win:
                    self.assertEqual(recorded, [(FIRST_LOOK, [], False)] * 2)
                    self.assertEqual(receipt['first_look']['verdict'], 'PASS')
                else:
                    self.assertEqual([k for k, _, _ in recorded], [FIRST_LOOK, FIRST_LOOK, 10, 10])
                    self.assertEqual([paths[0].stem for _, paths, _ in recorded[2:]], ['run-1', 'run-2'])
                    self.assertNotIn('first_look', receipt)

    def test_native_first_look_can_reject_a_target_before_running_other_segments(self):
        definitions = {item['id']: item for item in read_json(DEFINITIONS)
                       if item['id'] in ('S4-blaze', 'S5-eyes')}
        visible = cohort(4, 0)
        base, candidate = [arm['revision'] for arm in visible]
        options = Namespace(claims=['S4-blaze'], host='mac', tick_rate=20, issue=191, override=None,
                            change_kind='fix', slot_wait=5, sequential=True)

        def measure(args, *_):
            self.assertEqual(args.segments, ['S4-blaze'])
            self.assertEqual(args.k, FIRST_LOOK)
            result = next(arm for arm in visible if arm['revision'] == args.revision)
            return {**result, 'run_id': args.revision, 'segments': {
                'S4-blaze': summarize(result['segments']['S4-blaze']['runs'][:args.k])}}

        with tempfile.TemporaryDirectory() as temp, redirect_stdout(io.StringIO()):
            home = Path(temp)
            receipt = home / 'bench/gates' / f'{candidate}.json'
            with patch('bench.production_pin', return_value=base), \
                    patch('bench.git', return_value='controller.mjs'), \
                    patch('bench.assisted_comparison', return_value=None), \
                    patch('bench.configured_holdout', return_value=None), \
                    patch('bench.cached_gate_results', return_value=({'segments': {}}, [])), \
                    patch('bench.run', side_effect=measure) as native, \
                    patch('bench.post_gate_comment', side_effect=OSError('network down')):
                self.assertEqual(evaluate_gate(options, home, definitions, candidate, base, receipt), 1)
            self.assertEqual(native.call_count, 2)
            result = read_json(receipt)['hosts']['mac']
            self.assertEqual(result['measured_scope'], ['S4-blaze'])
            self.assertEqual(result['first_look']['verdict'], 'REJECT')
            self.assertTrue(result['issue_comment_failed'])

    def test_gate_rejects_different_baritone_overlay_settings(self):
        base, candidate = cohort(0, 5)
        candidate['baritone_overlay'] = {'renderGoal': False, 'renderPath': False}
        with self.assertRaisesRegex(ValueError, 'differs in baritone_overlay'):
            self.evaluate(base, candidate, ('S4-blaze',))

    def test_linux_gate_keeps_display_and_capacity_conditions_matched(self):
        before, after = attempt(0, host='linux'), attempt(5, host='linux')
        for arm in (before, after):
            for row in arm['segments']['S4-blaze']['runs']:
                row.update(display='nvidia', fps_cap=60, heap_mib=1792)
        self.assertEqual(self.evaluate(before, after, ('S4-blaze',))['verdict'], 'PASS')
        after['segments']['S4-blaze']['runs'][0]['display'] = 'xvfb'
        with self.assertRaisesRegex(ValueError, 'display conditions differ'):
            self.evaluate(before, after, ('S4-blaze',))

    def test_held_out_gate_rejects_visible_only_improvement(self):
        visible = cohort(2, 8)
        held_out = cohort(2, 2, offset=101)
        result = self.evaluate(*visible, change_kind='refactor', held_out=held_out)
        self.assertEqual(result['verdict'], 'REJECT')
        self.assertEqual(result['overfit_suspect'], ['S4-blaze'])
        self.assertEqual(result['held_out']['segments']['S4-blaze']['candidate_rate'], 0.2)
        table = gate_table(result)
        self.assertIn('Held-out results', table)
        self.assertIn('overfit-suspect', table)
        self.assertNotIn('holdout-seed-1', table)
        self.assertEqual(self.evaluate(*visible, held_out=cohort(2, 8, offset=101))['verdict'], 'PASS')

    def test_held_out_gate_blocks_visible_only_category_fix(self):
        visible = cohort(2, 2, category='different failure')
        result = self.evaluate(*visible, ('category:route',), held_out=cohort(2, 2, offset=101))
        self.assertEqual(result['verdict'], 'REJECT')
        self.assertEqual(result['overfit_suspect'], ['category:route'])

    def test_held_out_gate_rejects_regression_even_if_visible_rates_are_flat(self):
        result = self.evaluate(*cohort(10, 10), held_out=cohort(10, 4, offset=101))
        self.assertEqual(result['verdict'], 'REJECT')
        self.assertEqual(result['held_out']['regressions'], ['S4-blaze'])
        self.assertEqual(result['overfit_suspect'], [])

    def test_held_out_gate_rejects_reused_seeds_and_reused_archives(self):
        visible = cohort(2, 8)
        held_out = cohort(2, 8, offset=101)
        for result in held_out:
            result['segments']['S4-blaze']['runs'][0]['seed'] = 0
        with self.assertRaisesRegex(ValueError, 'reuse visible seeds'):
            self.evaluate(*visible, held_out=held_out)
        held_out = cohort(2, 8, offset=101)
        for result, control in zip(held_out, visible):
            result['segments']['S4-blaze']['runs'][0]['fixture_sha256'] = (
                control['segments']['S4-blaze']['runs'][0]['fixture_sha256'])
        with self.assertRaisesRegex(ValueError, 'reuse visible seeds'):
            self.evaluate(*visible, held_out=held_out)

    def test_held_out_gate_rejects_an_unmatched_candidate_artifact(self):
        held_out = cohort(2, 8, offset=101)
        held_out[1]['snapshot_sha256'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'snapshot_sha256'):
            self.evaluate(*cohort(2, 8), held_out=held_out)

    def test_holdout_report_cli_prints_an_overfit_verdict_without_writing_a_gate(self):
        with tempfile.TemporaryDirectory() as temp, redirect_stdout(io.StringIO()) as output:
            root = Path(temp)
            paths = [root / f'{index}.json' for index in range(4)]
            for path, result in zip(paths, [*cohort(2, 8), *cohort(2, 2, offset=101)]):
                write_json(path, result)
            args = ['bench.py', '--qa-home', str(root), 'report-holdout', *(str(path) for path in paths)]
            with patch('sys.argv', args):
                self.assertEqual(main(), 1)
            self.assertIn('**REJECT** · overfit-suspect', output.getvalue())
            self.assertFalse((root / 'bench/gates').exists())

    def test_native_gate_rejects_visible_only_gain_when_a_private_roster_is_installed(self):
        name = 'S0-adopt'
        definition = next(row for row in read_json(DEFINITIONS) if row['id'] == name)
        visible, blind = cohort(2, 8), cohort(2, 2, offset=900)
        for result in [*visible, *blind]:
            result['segments'][name] = result['segments'].pop('S4-blaze')
        base, candidate = (result['revision'] for result in visible)
        options = Namespace(claims=[name], host='mac', tick_rate=20, issue=None, override=None,
                            change_kind='fix', slot_wait=5)
        attempts = []

        def measure(args, _root, _definitions, *, held_out=None):
            self.assertEqual(bool(held_out), len(attempts) >= 2)
            self.assertTrue(args.gate_private_view)
            self.assertFalse(args.resume_standing)
            attempts.append(args.revision)
            selected = blind if held_out else visible
            return {**next(result for result in selected if result['revision'] == args.revision),
                    'run_id': f'run-{len(attempts)}'}

        with tempfile.TemporaryDirectory() as temp, redirect_stdout(io.StringIO()) as rendered:
            root = Path(temp)
            path = root / 'bench/gates' / f'{candidate}.json'
            roster = root / 'bench/held-out/mac/roster.json'
            roster.parent.mkdir(parents=True, mode=0o700)
            write_json(roster, {'host': 'mac', 'version': 1,
                                'segments': {name: [{'seed': 900 + index} for index in range(10)]}})
            with patch('bench.production_pin', return_value=base), \
                    patch('bench.git', return_value='tools/playtest-harness/controller.mjs'), \
                    patch('bench.assisted_comparison', return_value=None), \
                    patch('bench.cached_gate_results', return_value=({'segments': {}}, [])), \
                    patch('bench.run', side_effect=measure):
                self.assertEqual(evaluate_gate(options, root, {name: definition}, candidate, base, path), 1)

            self.assertEqual(attempts, [base, candidate, base, candidate])
            self.assertIn('overfit-suspect', rendered.getvalue())
            self.assertNotIn('holdout-seed-1', path.read_text())
            receipt = read_json(path)['hosts']['mac']
            self.assertEqual(receipt['verdict'], 'REJECT')
            self.assertEqual(receipt['held_out_roster']['sha256'], sha256(roster))
            self.assertEqual(receipt['held_out']['segments'][name]['candidate_rate'], 0.2)
            self.assertEqual(receipt['overfit_suspect'], [name])
            with self.assertRaisesRegex(RuntimeError, 'did not grant PASS'):
                require_benchmark_pass(root, candidate, host='mac', base=base)

    def test_held_out_identity_is_matched_per_segment_across_fixture_adapters(self):
        visible, blind = cohort(2, 8), cohort(2, 8, offset=900)
        for result in [*visible, *blind]:
            result['conditions_by_segment'] = {'S4-blaze': gate_conditions(result)}
        blind[1]['conditions_by_segment']['S4-blaze']['snapshot_sha256'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'snapshot_sha256 for S4-blaze'):
            self.evaluate(*visible, held_out=blind)

    def test_promotion_requires_the_current_held_out_roster_on_a_new_pin(self):
        base, candidate = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            path = root / 'bench/gates' / f'{candidate}.json'
            receipt = {'version': 1, 'host': 'mac', 'base': base, 'candidate': candidate,
                       'verdict': 'PASS', 'scope': ['S0-adopt']}
            write_json(path, receipt)
            self.assertEqual(require_benchmark_pass(root, candidate, host='mac', base=base), receipt)
            roster = root / 'bench/held-out/mac/roster.json'
            roster.parent.mkdir(parents=True, mode=0o700)
            with self.assertRaisesRegex(RuntimeError, 'lacks the current held-out comparison'):
                require_benchmark_pass(root, candidate, host='mac', base=base)
            write_json(roster, {'version': 1})
            with self.assertRaisesRegex(RuntimeError, 'lacks the current held-out comparison'):
                require_benchmark_pass(root, candidate, host='mac', base=base)
            self.assertEqual(require_benchmark_pass(root, candidate, host='mac'), receipt)
            receipt.update(held_out={'verdict': 'PASS', 'segments': {'S0-adopt': {}}},
                           held_out_roster={'sha256': sha256(roster)}, overfit_suspect=[])
            write_json(path, receipt)
            self.assertEqual(require_benchmark_pass(root, candidate, host='mac', base=base), receipt)
            write_json(roster, {'version': 2})
            with self.assertRaisesRegex(RuntimeError, 'lacks the current held-out comparison'):
                require_benchmark_pass(root, candidate, host='mac', base=base)

    def test_qualified_end_entry_guard_still_blocks_a_regression(self):
        name = 'S6-end-entry'
        definition = next(row for row in read_json(DEFINITIONS) if row['id'] == name)
        base, candidate = 'a' * 40, 'b' * 40
        args = Namespace(claims=[], host='mac', tick_rate=20, issue=None,
                         override=None, change_kind='refactor')
        results = []
        for passes in (10, 4):
            result = attempt(passes)
            result['segments'][name] = result['segments'].pop('S4-blaze')
            results.append((result, []))
        with tempfile.TemporaryDirectory() as temp, redirect_stdout(io.StringIO()) as rendered:
            root = Path(temp)
            path = root / 'bench/gates' / f'{candidate}.json'
            with patch('bench.production_pin', return_value=base), \
                    patch('bench.git', return_value='tools/playtest-harness/src/expedition-end-entry.mjs'), \
                    patch('bench.cached_gate_results', side_effect=results):
                self.assertEqual(evaluate_gate(args, root, {name: definition}, candidate, base, path), 1)
            receipt = read_json(path)['hosts']['mac']
            self.assertEqual(receipt['regressions'], [name])
            self.assertIn('S6-end-entry (regression guard)', rendered.getvalue())
            self.assertEqual(receipt['segments'][name]['regression_guard']['standing_cadence'], 3)

    def test_unrelated_gate_only_collects_the_open_segment(self):
        guard, target = 'S6-end-entry', 'S4-blaze'
        definitions = {row['id']: row for row in read_json(DEFINITIONS) if row['id'] in (guard, target)}
        arms = cohort(0, 8)
        base, candidate = [arm['revision'] for arm in arms]
        args = Namespace(claims=[target], host='mac', tick_rate=20, issue=None,
                         override=None, change_kind='fix')
        with tempfile.TemporaryDirectory() as temp, redirect_stdout(io.StringIO()):
            root = Path(temp)
            path = root / 'bench/gates' / f'{candidate}.json'
            with patch('bench.production_pin', return_value=base), \
                    patch('bench.git', side_effect=['tools/playtest-harness/src/expedition-craft.mjs', '']), \
                    patch('bench.cached_gate_results', side_effect=[(arm, []) for arm in arms]) as cached, \
                    patch('bench.run') as native:
                self.assertEqual(evaluate_gate(args, root, definitions, candidate, base, path), 0)
            native.assert_not_called()
            self.assertEqual([call.args[4] for call in cached.call_args_list], [[target], [target]])
            receipt = read_json(path)['hosts']['mac']
            self.assertEqual(receipt['measured_scope'], [target])
            self.assertEqual(receipt['end_entry_regression']['decision'], 'skip')

    def test_gate_uses_scored_history_to_fade_an_unchanged_ordinary_stage(self):
        from information_value import reserve, samples

        quiet, target = 'S3-portal', 'S4-blaze'
        definitions = {row['id']: row for row in read_json(DEFINITIONS) if row['id'] in (quiet, target)}
        arms = cohort(0, 8)
        base, candidate = [arm['revision'] for arm in arms]
        args = Namespace(claims=[target], host='mac', tick_rate=20, issue=None,
                         override=None, change_kind='fix')
        with tempfile.TemporaryDirectory() as temp, redirect_stdout(io.StringIO()):
            root = Path(temp)
            path = root / 'bench/gates' / f'{candidate}.json'
            with samples(root, write=True) as db:
                for index in range(15):
                    inputs = {'mod_build': 'mod', 'harness': 'bot', 'minecraft': '1.21.11',
                              'scenario': quiet, 'fixture': f'fixture-{index}', 'platform': 'mac',
                              'lane': 'Mac · Java'}
                    run = f'scored-{index}'
                    reserve(db, run, inputs, 'gate', 1764986400 + index, purpose='old control', budget=15,
                            world='{"revision":"' + base + '","tick_rate":20}')
                    db.execute('UPDATE qa_sample SET outcome=? WHERE run_id=?', ('fail', run))
            with patch('bench.production_pin', return_value=base), \
                    patch('bench.java_build', return_value=('mod', 'bot', '1.21.11')), \
                    patch('bench.git', return_value='tools/playtest-harness/src/test-helper.mjs'), \
                    patch('bench.changed_lines', return_value=0), \
                    patch('java_priority.changed_lines', return_value=0), \
                    patch('bench.cached_gate_results', side_effect=[(arm, []) for arm in arms]) as cached:
                self.assertEqual(evaluate_gate(args, root, definitions, candidate, base, path), 0)
            self.assertEqual([call.args[4] for call in cached.call_args_list], [[target], [target]])
            weight = read_json(path)['hosts']['mac']['information_selection']
            self.assertEqual(weight['omitted'], [quiet])
            self.assertEqual(weight['mandatory'], [target])
            self.assertTrue(weight['weights'][quiet]['faded'])

    def test_legacy_adapter_is_used_only_for_assisted_starts_on_both_arms(self):
        base, candidate, adapted_base, adapted_candidate = (char * 40 for char in 'abcd')
        natural, assisted = 'S3-portal', 'S4-blaze'
        definitions = {natural: {'start': {'origin': 'natural'}},
                       assisted: {'start': {'origin': 'assisted'}}}
        args = Namespace(claims=[], host='windows', tick_rate=20, issue=None, override=None,
                         change_kind='refactor', slot_wait=5)
        adapter = {'origin': 'assisted', 'segments': [assisted], 'approved_adapter_sha': adapted_base,
                   'diff_sha256': 'e' * 64,
                   'runtime_revisions': {'base': adapted_base, 'candidate': adapted_candidate}}
        scheduled = [(base, [natural]), (adapted_base, [assisted]),
                     (candidate, [natural]), (adapted_candidate, [assisted])]

        def measure(options, *_):
            result = attempt(10, host='windows')
            segment, = options.segments
            trials = result['segments'][assisted]['runs']
            for trial in trials:
                trial['origin'] = definitions[segment]['start']['origin']
                trial['postmortem'] = {'span_seconds': 60, 'dumb_seconds': 0}
            result['segments'] = {segment: summarize(trials)}
            return {**result, 'run_id': options.revision}

        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()):
            root = Path(tmp)
            path = root / 'bench' / 'gates' / f'{candidate}.json'
            with patch('bench.production_pin', return_value=base), \
                    patch('bench.git', return_value='tools/playtest-harness/controller.mjs'), \
                    patch('bench.assisted_comparison', return_value=adapter), \
                    patch('bench.cached_gate_results', return_value=({'segments': {}}, [])) as cache, \
                    patch('bench.run', side_effect=measure) as run:
                self.assertEqual(evaluate_gate(args, root, definitions, candidate, base, path), 0)
            self.assertEqual([(call.args[1], call.args[4]) for call in cache.call_args_list], scheduled)
            self.assertEqual([(call.args[0].revision, call.args[0].segments)
                              for call in run.call_args_list], scheduled)
            receipt = read_json(path)['hosts']['windows']
            self.assertEqual((receipt['base'], receipt['candidate']), (base, candidate))
            self.assertEqual(receipt['fixture_adapter'], adapter)

    def test_one_sided_tail_follows_the_candidate_direction(self):
        lower = fisher_exact(9, 1, 4, 6, 'less')
        self.assertLess(lower, 0.10)
        self.assertEqual(lower, fisher_exact(4, 6, 9, 1, 'greater'))
        self.assertGreater(fisher_exact(9, 1, 4, 6, 'greater'), 0.10)
        self.assertEqual(self.evaluate(attempt(9), attempt(4))['regressions'], ['S4-blaze'])
        self.assertEqual(self.evaluate(attempt(4), attempt(9), ('S4-blaze',))['verdict'], 'PASS')

    def test_metric_claim_passes_on_paired_less_idle_time_with_flat_pass_rates(self):
        with tempfile.TemporaryDirectory() as directory:
            base, candidate = attempt(2), attempt(2)
            for side, arm in ((0, base), (1, candidate)):
                for trial in arm['segments']['S4-blaze']['runs']:
                    report = Path(directory) / f"{side}-{trial['fixture']}"
                    report.mkdir()
                    still = 60 if side == 0 else 25 + trial['seed']
                    rows = [{'at': f'2026-12-05T11:00:{t:02d}Z', 'action': 'observe',
                             'observation': {'position': {'x': 0, 'y': 64, 'z': 0}}} for t in range(0, still, 2)]
                    rows.append({'at': f'2026-12-05T11:0{1 + (still >= 60)}:{still % 60:02d}Z', 'action': 'go_to',
                                 'args': {'pos': [5, 64, 0]}, 'observation': {'arrived': True}})
                    rows += [{'at': f'2026-12-05T11:0{3 + i // 60}:{i % 60:02d}Z', 'action': 'go_to',
                              'args': {'pos': [i, 64, 0]}, 'observation': {'arrived': True, 'position': [i, 64, 0]}}
                             for i in range(0, 100, 2)]
                    (report / 'actions.jsonl').write_text(''.join(__import__('json').dumps(r) + '\n' for r in rows))
                    trial['report'] = str(report)
            result = self.evaluate(base, candidate, ('metric:dumb-share',), change_kind='fix')
        self.assertEqual(result['verdict'], 'PASS')
        self.assertEqual(result['unmet_claims'], [])
        self.assertEqual(result['metric_effects']['metric:dumb-share']['pairs'], 10)
        self.assertLess(result['metric_effects']['metric:dumb-share']['mean_difference'], 0)
        self.assertLess(result['claims']['metric:dumb-share'], 0.01)

    def test_completion_seconds_detects_a_faster_clear_when_both_arms_always_pass(self):
        with tempfile.TemporaryDirectory() as directory:
            base, candidate = attempt(10), attempt(10)
            for side, arm in enumerate((base, candidate)):
                for trial in arm['segments']['S4-blaze']['runs']:
                    report = Path(directory) / f"{side}-{trial['fixture']}"
                    report.mkdir()
                    seconds = 25 if side == 0 else 10
                    (report / 'playtest.log').write_text(
                        '[2026-12-06T10:00:00Z] Run | Started the Survival controller. Stage test.\n'
                        f'[2026-12-06T10:00:{seconds:02d}Z] Result | The controller finished its stage. '
                        'The game test is checking the outcome.\n')
                    trial['report'] = str(report)
            claim = 'metric:completion-seconds:S4-blaze'
            result = self.evaluate(base, candidate, (claim,), change_kind='fix', max_ticks={'S4-blaze': 2400})
        self.assertEqual(result['verdict'], 'PASS')
        self.assertEqual(result['metric_effects'][claim],
                         {'pairs': 10, 'expected_pairs': 10, 'mean_difference': -15.0,
                          'limits_seconds': {'S4-blaze': 120.0}})
        self.assertEqual(result['segments']['S4-blaze']['base_counts']['passes'], 10)
        self.assertEqual(result['segments']['S4-blaze']['candidate_counts']['passes'], 10)

    def test_completion_seconds_includes_failed_starts(self):
        base, candidate = attempt(10), attempt(9)
        for arm, elapsed in ((base, 40), (candidate, 35)):
            for trial in arm['segments']['S4-blaze']['runs']:
                trial['elapsed'] = elapsed
        claim = 'metric:completion-seconds:S4-blaze'
        with patch('gate.completion_seconds', side_effect=lambda trial, cache: (
                trial['elapsed'] if trial['outcome'] == 'pass' else None)):
            result = self.evaluate(base, candidate, (claim,), change_kind='fix', max_ticks={'S4-blaze': 2400})
        self.assertEqual(result['verdict'], 'REJECT')
        self.assertEqual(result['segments']['S4-blaze']['candidate_counts']['passes'], 9)
        self.assertEqual(result['metric_effects'][claim]['pairs'], 10)
        self.assertEqual(result['metric_effects'][claim]['mean_difference'], 3.5)

    def test_completion_seconds_requires_timing_for_every_native_pass(self):
        base, candidate = attempt(10), attempt(10)
        for arm, elapsed in ((base, 40), (candidate, 30)):
            for trial in arm['segments']['S4-blaze']['runs']:
                trial['elapsed'] = elapsed
        candidate['segments']['S4-blaze']['runs'][-1]['elapsed'] = None
        claim = 'metric:completion-seconds:S4-blaze'
        with patch('gate.completion_seconds', side_effect=lambda trial, cache: trial['elapsed']):
            result = self.evaluate(base, candidate, (claim,), change_kind='fix', max_ticks={'S4-blaze': 2400})
        self.assertEqual(result['verdict'], 'REJECT')
        self.assertEqual(result['metric_effects'][claim]['pairs'], 9)
        self.assertEqual(result['metric_effects'][claim]['expected_pairs'], 10)
        self.assertIsNone(result['claims'][claim])

    def test_metric_claim_without_logs_is_unmet_not_a_pass(self):
        result = self.evaluate(attempt(2), attempt(2), ('metric:dumb-share',), change_kind='fix')
        self.assertEqual(result['verdict'], 'REJECT')
        self.assertEqual(result['unmet_claims'], ['metric:dumb-share'])

    def test_metric_claims_must_name_a_known_metric_and_segment(self):
        for claim in ('metric:vibes', 'metric:dumb-share:S9-moon'):
            with self.assertRaises(ValueError):
                self.evaluate(attempt(2), attempt(2), (claim,))

    def test_stage_regression_still_rejects_a_metric_win(self):
        result = self.evaluate(attempt(8), attempt(1), ('metric:dumb-share',), change_kind='fix')
        self.assertEqual(result['verdict'], 'REJECT')
        self.assertEqual(result['reason'], 'Measured regression')

    def test_category_claim_counts_failures_even_when_pass_rates_are_flat(self):
        result = self.evaluate(attempt(2), attempt(2, category='other'), ('category:route',))
        self.assertEqual(result['verdict'], 'PASS')
        self.assertLess(result['claims']['category:route'], 0.10)

    def test_gate_preserves_eligible_counts_and_fingerprints_frozen_starts(self):
        first, last = attempt(4, harness_failures=1), attempt(5)
        result = self.evaluate(first, last)
        row = result['segments']['S4-blaze']
        self.assertEqual(row['base_counts'], {'passes': 4, 'trials': 9})
        self.assertEqual(row['candidate_counts'], {'passes': 5, 'trials': 10})
        self.assertEqual(self.evaluate(last, first)['roster_sha256'], result['roster_sha256'])
        for arm in (first, last):
            arm['segments']['S4-blaze']['runs'][0]['fixture_sha256'] = 'f' * 64
        self.assertNotEqual(self.evaluate(first, last)['roster_sha256'], result['roster_sha256'])

    def test_passive_stay_event_cannot_hide_an_unchanged_owner_death(self):
        claim = f'category:{OWNER_DEATH_CATEGORY}'
        criteria = {'status': 'finished', 'log_markers': ['Benchmark native | Exit']}
        definitions = {'S8-dragon': {'pass': criteria}}
        candidate, base = 'a' * 40, 'b' * 40
        args = Namespace(claims=[claim], host='mac', tick_rate=20, issue=None,
                         override=None, change_kind='fix')

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            def native_attempt(side, with_events):
                result = attempt(0)
                runs = result['segments']['S4-blaze']['runs']
                for index, trial in enumerate(runs):
                    report = root / f'{side}-{index}'
                    report.mkdir()
                    (report / 'status').write_text('failed')
                    (report / 'game.log').write_text(
                        'Caused by: java.lang.AssertionError: The Survival player is dead\n')
                    if index < with_events:
                        (report / 'mushroom-violations.jsonl').write_text(
                            '{"id":"M7-stay","detail":"Moved away from the stay position"}\n')
                    outcome, category = classify(report, criteria, 1)
                    trial.update(outcome=outcome, category=category, report=str(report), returncode=1)
                result['segments'] = {'S8-dragon': summarize(runs)}
                return result, []

            before, after = native_attempt('base', 0), native_attempt('candidate', 6)
            path = root / 'bench/gates' / f'{candidate}.json'
            with patch('bench.production_pin', return_value=base), \
                    patch('bench.git', return_value='tools/playtest-harness/controller.mjs'), \
                    patch('bench.cached_gate_results', side_effect=[before, after]), redirect_stdout(io.StringIO()):
                self.assertEqual(evaluate_gate(args, root, definitions, candidate, base, path), 1)
            receipt = read_json(path)['hosts']['mac']
            self.assertEqual(receipt['category_counts'][claim], {'base': 10, 'candidate': 10})
            self.assertEqual(receipt['unmet_claims'], [claim])
            with sqlite3.connect(root / 'knowledge/knowledge.sqlite3') as db:
                self.assertEqual(db.execute('SELECT count(*) FROM decision').fetchone(), (0,))
                self.assertEqual(db.execute('SELECT category, rate_before, rate_after, effective FROM fix_attempt').fetchall(),
                                 [(OWNER_DEATH_CATEGORY, 1.0, 1.0, 0)])

    def test_passive_category_uses_each_eligible_run_with_a_comparable_monitor(self):
        claim = 'category:M7-stay: Moved away from the stay position'
        criteria = {'status': 'finished', 'log_markers': []}
        definitions = {'S4-blaze': {'pass': criteria}}
        event = '{"id":"M7-stay","detail":"Moved away from the stay position"}\n'
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            clean = root / 'clean'
            observed = root / 'observed'
            for report in (clean, observed):
                report.mkdir()
                (report / 'status').write_text('finished')
            (observed / 'mushroom-violations.jsonl').write_text(event * 2)
            base, candidate = attempt(10), attempt(10)
            for result, marked in ((base, 6), (candidate, 0)):
                for index, trial in enumerate(result['segments']['S4-blaze']['runs']):
                    trial.update(report=str(observed if index < marked else clean), returncode=0)

            for comparable, expected_count, verdict in ((True, 6, 'PASS'), (False, 0, 'REJECT')):
                with self.subTest(comparable=comparable):
                    def evidence(name, trial):
                        return gate_category_evidence(definitions, comparable, name, trial)

                    result = self.evaluate(base, candidate, (claim,), category_evidence=evidence)
                    self.assertEqual(result['category_counts'][claim], {'base': expected_count, 'candidate': 0})
                    self.assertEqual(result['verdict'], verdict)

    def test_exact_category_claim_keeps_commas_and_combines_with_segment_claims(self):
        category = 'category:Error: Could not gather wool, leather, string and black dye for Mushroom’s expedition gear'
        argv = ['bench.py', 'gate', '--candidate', 'a' * 40, '--base', 'b' * 40,
                '--claims', 'S3-portal,S5-eyes', '--claim', category, '--claim', 'S7-crystals']
        with patch('sys.argv', argv):
            self.assertEqual(parse_args().claims, ['S3-portal', 'S5-eyes', category, 'S7-crystals'])
        with patch('sys.argv', argv[:6] + ['--claim', category]):
            self.assertEqual(parse_args().claims, [category])
        with patch('sys.argv', argv[:6] + ['--claims', category]):
            split = parse_args()
        with tempfile.TemporaryDirectory() as tmp, patch('bench.production_pin') as pin:
            root = Path(tmp)
            with self.assertRaisesRegex(ValueError, 'Use --claim for category keys containing commas'):
                evaluate_gate(split, root, {}, split.candidate, split.base, root / f'{split.candidate}.json')
            pin.assert_not_called()

    def test_category_claim_requires_fewer_failures_even_with_more_scorable_runs(self):
        def many_segments(harness_failures, route_counts):
            result = attempt(0, harness_failures=harness_failures, category='other')
            trials = result['segments']['S4-blaze']['runs']
            result['segments'] = {
                f'S{segment}': summarize([
                    {**trial, 'category': 'route'} if index < count else trial
                    for index, trial in enumerate(trials)
                ]) for segment, count in enumerate(route_counts)
            }
            return result

        base = many_segments(2, [7] * 9)
        claim = 'category:route'
        for extra in (False, True):
            with self.subTest(extra=extra):
                candidate = many_segments(0, [7 + extra] + [7] * 8)
                count = 63 + extra
                result = compare_gate(base, candidate, list(base['segments']), [claim])
                self.assertLess(result['claims'][claim], 0.10)
                self.assertEqual(result['verdict'], 'REJECT')
                self.assertEqual(result['unmet_claims'], [claim])
                self.assertEqual(result['category_counts'][claim], {'base': 63, 'candidate': count})
                self.assertIn(f'count 63 → {count}', gate_table(result))

    def test_neutral_structural_change_can_pass_while_a_claimed_fix_requires_evidence(self):
        result = self.evaluate(attempt(6), attempt(6), ('S4-blaze',), change_kind='refactor')
        self.assertEqual((result['verdict'], result['reason']), ('PASS', 'no measurable effect'))
        result = self.evaluate(attempt(6), attempt(6), ('S4-blaze',))
        self.assertEqual(result['verdict'], 'REJECT')
        self.assertEqual(self.evaluate(attempt(6), attempt(6))['reason'], 'no measurable effect')

    def test_invalid_segment_blocks_promotion_pending_new_data(self):
        result = self.evaluate(attempt(4), attempt(7, harness_failures=3))
        self.assertEqual(result['verdict'], 'REJECT')
        self.assertEqual(result['invalid_segments'], ['S4-blaze'])

    def test_comparison_verifies_roster_and_conditions(self):
        base = attempt(4)
        with self.assertRaisesRegex(ValueError, 'differs in tick_rate'):
            self.evaluate(base, attempt(4, tick_rate=40))
        with self.assertRaisesRegex(ValueError, 'differs in hosts'):
            self.evaluate(base, attempt(4, host='windows'))
        wrong = attempt(4)
        wrong['segments']['S4-blaze']['runs'][0]['fixture_sha256'] = 'f' * 64
        with self.assertRaisesRegex(ValueError, 'different or repeated fixtures'):
            self.evaluate(base, wrong)

    def test_resumed_receipts_cannot_use_trials_from_another_host(self):
        base, candidate = attempt(4, host='windows'), attempt(4, host='windows')
        candidate['segments']['S4-blaze']['runs'][0]['host'] = 'mac'
        with self.assertRaisesRegex(ValueError, 'another host for S4-blaze'):
            self.evaluate(base, candidate)

    def test_gate_checks_the_native_rate_even_when_requested_rates_match(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            configured = root / 'configured'
            different = root / 'different'
            configured.mkdir()
            different.mkdir()
            (configured / 'playtest.log').write_bytes(b'[date] Tick rate | 40\r\n')
            (different / 'playtest.log').write_text('[date] Tick rate | 20\n')
            base, candidate = attempt(5, tick_rate=40), attempt(5, tick_rate=40)
            for result in (base, candidate):
                for trial in result['segments']['S4-blaze']['runs']:
                    trial['report'] = str(configured)
            self.assertEqual(self.evaluate(base, candidate)['verdict'], 'PASS')
            rows = candidate['segments']['S4-blaze']['runs']
            rows[0]['report'] = str(different)
            rows[1]['report'] = str(root / 'missing')
            decision = self.evaluate(base, candidate)
            self.assertEqual(decision['verdict'], 'REJECT')
            self.assertEqual(decision['invalid_segments'], ['S4-blaze'])
            self.assertEqual(decision['segments']['S4-blaze']['tick_rate_mismatches'],
                             {'base': [], 'candidate': ['seed-0', 'seed-1']})

    def test_cache_skips_windows_attempt_with_a_mac_trial(self):
        candidate = 'a' * 40
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bridge = root / 'mac-runtime/mc-agent-mcp-proof.jar'
            bridge.parent.mkdir()
            bridge.write_bytes(b'bridge')
            data = attempt(4, host='windows')
            data['segments']['S4-blaze']['runs'][0]['host'] = 'mac'
            data.update(revision=candidate, finished_at='finished', suite_sha256=sha256(DEFINITIONS),
                        bridge_sha256=sha256(bridge))
            write_json(root / 'bench/results' / f'{candidate}.json', data)
            args = Namespace(host='windows', tick_rate=20)
            result, receipts = cached_gate_results(root, candidate, args, {'S4-blaze': {}}, ['S4-blaze'])
            self.assertEqual(result['segments'], {})
            self.assertEqual(receipts, [])

    def test_cache_rescores_native_deadline_recorded_as_transport_failure(self):
        revision = 'a' * 40
        category = 'The Survival controller did not finish the selected stage within its window'
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bridge = root / 'mac-runtime/mc-agent-mcp-proof.jar'
            bridge.parent.mkdir()
            bridge.write_bytes(b'bridge')
            data = attempt(9, harness_failures=1)
            runs = data['segments']['S4-blaze']['runs']
            for trial in runs:
                report = root / 'reports' / trial['fixture']
                report.mkdir(parents=True)
                (report / 'watcher-disabled').touch()
                (report / 'source-build.txt').write_text(f'Revision {revision}\n')
                terminal = trial['outcome'] == 'fail-harness'
                (report / 'status').write_text('failed' if terminal else 'finished')
                if terminal:
                    (report / 'game.log').write_text(f'Caused by: java.lang.AssertionError: {category}\n')
                    (report / 'playtest.log').write_text('[time] Result | Run stopped. fetch failed\n')
                trial.update(fixture_sha256=None, report=str(report), returncode=int(terminal))
            data.update(revision=revision, run_id='cached', finished_at='finished',
                        suite_sha256=sha256(DEFINITIONS), bridge_sha256=sha256(bridge), chat_debug=True)
            write_json(root / 'bench/results' / f'{revision}.json', data)
            definitions = {'S4-blaze': {'start': {'origin': 'assisted'},
                                       'pass': {'status': 'finished', 'log_markers': []}}}
            starts = [(trial['fixture'], trial['seed'], None) for trial in runs]
            with patch('bench.cases', return_value=starts):
                result, receipts = cached_gate_results(
                    root, revision, Namespace(host='mac', tick_rate=20, chat_debug=True), definitions, ['S4-blaze'])
            self.assertEqual(receipts, ['cached'])
            scored = result['segments']['S4-blaze']
            self.assertEqual(scored['pass_rate'], 0.9)
            self.assertEqual(scored['runs'][-1]['category'], category)
            (Path(runs[0]['report']) / 'watcher.jsonl').write_text('{"frames":4}\n')
            with patch('bench.cases', return_value=starts):
                result, receipts = cached_gate_results(
                    root, revision, Namespace(host='mac', tick_rate=20, chat_debug=True), definitions, ['S4-blaze'])
            self.assertEqual((result['segments'], receipts), ({}, []))

    def test_cached_segment_reclassifies_the_native_report_and_requires_matching_readiness(self):
        revision, name = 'a' * 40, 'S1-stone'
        definitions = {name: {'start': {'origin': 'natural'}, 'stage': 'stone',
                              'pass': {'status': 'finished', 'log_markers': ['Native win']}}}
        args = Namespace(host='windows', tick_rate=20, chat_debug=True)
        with tempfile.TemporaryDirectory() as tmp, patch('bench.cases', return_value=[('seed-1', 1, None)]):
            root = Path(tmp)
            bridge = root / 'mac-runtime/mc-agent-mcp-proof.jar'
            bridge.parent.mkdir()
            bridge.write_bytes(b'bridge')
            report = root / 'expedition-survival.win-20261204-021707-b9cc4f65'
            report.mkdir()
            (report / 'source-build.txt').write_text(f'Revision {revision}\n')
            (report / 'status').write_text('failed\n')
            (report / 'controller.log').write_text('Error: Stone ran out\n')
            ready_path = root / 'windows-ready.json'
            ready = {'status': 'ready', 'seed': '1', 'fixture': 'seed-1', 'revision': revision, 'stage': 'iron',
                     'fixture_sha256': None, 'report': f'C:\\reports\\{report.name}'}
            trial = {'host': 'windows', 'origin': 'natural', 'seed': 1, 'fixture': 'seed-1',
                     'fixture_sha256': None, 'outcome': 'pass', 'category': None, 'returncode': 1, 'report': str(report),
                     'ready_receipt': str(ready_path)}
            write_json(root / 'bench/results' / f'{revision}.json',
                       {'revision': revision, 'run_id': 'cached', 'finished_at': 'done', 'tick_rate': 20,
                        'hosts': ['windows'], 'suite_sha256': sha256(DEFINITIONS), 'bridge_sha256': sha256(bridge),
                        'chat_debug': True,
                        'segments': {name: summarize([trial])}})
            write_json(ready_path, ready)
            result, receipts = cached_gate_results(root, revision, args, definitions, [name])
            self.assertEqual((result['segments'], receipts), ({}, []))
            write_json(ready_path, {**ready, 'stage': 'stone', 'report': 'C:\\reports\\wrong-run'})
            result, receipts = cached_gate_results(root, revision, args, definitions, [name])
            self.assertEqual((result['segments'], receipts), ({}, []))
            write_json(ready_path, {**ready, 'stage': 'stone'})
            result, receipts = cached_gate_results(root, revision, args, definitions, [name])
            self.assertEqual(receipts, ['cached'])
            self.assertEqual(result['segments'][name]['runs'][0]['outcome'], 'fail-bot')
            self.assertEqual(result['segments'][name]['pass'], 0)

    def test_standing_resume_reuses_latest_exact_native_log_and_remeasures_missing(self):
        revision, name = 'a' * 40, 'S2-iron'
        expected = {'revision': revision, 'tick_rate': 20, 'bridge_sha256': 'b' * 64, 'suite_sha256': 'c' * 64,
                    'snapshot_sha256': 'd' * 64, 'hosts': ['mac'], 'launcher_policy': 'rules'}
        roster = {name: [('seed-1', 1, None), ('seed-2', 2, None), ('seed-3', 3, None)]}
        definitions = {name: {'stage': 'iron', 'pass': {'status': 'finished', 'log_markers': ['Native win']}}}
        with tempfile.TemporaryDirectory() as tmp:
            bench = Path(tmp)

            def save(seed, at, *, complete=True, marker='', **changes):
                run_id = f'{at}-standing-mac'
                trial = bench / 'runs' / revision / name / f'seed-{seed}' / run_id
                report = trial / 'expedition-survival.abcdef'
                report.mkdir(parents=True)
                write_json(trial / 'launch.json', {'revision': revision, 'stage': 'iron', 'seed': seed})
                if complete:
                    (report / 'source-build.txt').write_text(f'Revision {revision}\n')
                    (report / 'status').write_text('finished\n')
                    (report / 'playtest.log').write_text('Native win\n' + marker)
                path = bench / 'results' / revision / f'{run_id}.json'
                row = {'host': 'mac', 'fixture': f'seed-{seed}', 'seed': seed, 'fixture_sha256': None,
                       'outcome': 'fail-bot', 'returncode': 0, 'report': str(report)}
                write_json(path, {**expected, **changes, 'finished_at': 'done', 'run_id': run_id,
                                  'standing_backlog': 'frozen-control', 'segments': {name: {'runs': [row]}}})
                return path

            save(1, '001')
            latest = save(1, '002')
            save(1, '003', tick_rate=40)
            with_hud = save(1, '006', hud_debug=True)
            save(1, '007', chat_debug=True)
            save(2, '004')
            save(2, '005', complete=False)
            save(3, '008')
            save(3, '009', marker='[date] Tick rate | 60\n')
            imported = import_standing_trials(bench, expected, roster, definitions, set())
            self.assertEqual(list(imported), [(name, 'seed-1')])
            self.assertEqual(imported[name, 'seed-1']['imported_from'], str(latest))
            self.assertEqual(imported[name, 'seed-1']['outcome'], 'pass')
            imported = import_standing_trials(bench, {**expected, 'hud_debug': True}, roster, definitions, set())
            self.assertEqual(imported[name, 'seed-1']['imported_from'], str(with_hud))

    def test_clean_cached_results_cannot_authorize_unmeasured_segments(self):
        base, candidate = 'a' * 40, 'b' * 40
        selected = {'S4-blaze': {}, 'S5-eyes': {}}
        args = Namespace(host='mac', tick_rate=20, issue=None, override=None,
                         claims=[], change_kind='fix', slot_wait=1)
        cached = [(attempt(10), ['base-S4']), (attempt(10), ['candidate-S4'])]
        before, after = attempt(10), attempt(0)
        for data, name in ((before, 'base-S5'), (after, 'candidate-S5')):
            data['segments']['S5-eyes'] = data['segments'].pop('S4-blaze')
            data['run_id'] = name
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / 'bench/gates' / f'{candidate}.json'
            with patch('bench.production_pin', return_value=base), \
                    patch('bench.git', return_value='tools/playtest-harness/controller.mjs'), \
                    patch('bench.cached_gate_results', side_effect=cached), \
                    patch('bench.run', side_effect=[before, after]) as run, redirect_stdout(io.StringIO()):
                self.assertEqual(evaluate_gate(args, root, selected, candidate, base, path), 1)
            self.assertEqual([call.args[0].segments for call in run.call_args_list], [['S5-eyes'], ['S5-eyes']])
            self.assertTrue(all(call.args[0].gate_priority for call in run.call_args_list))
            receipt = read_json(path)['hosts']['mac']
            self.assertEqual(receipt['regressions'], ['S5-eyes'])
            self.assertEqual(receipt['measured_scope'], list(selected))

    def test_invalid_segment_is_remeasured_without_standing_receipts(self):
        base, candidate = 'a' * 40, 'b' * 40
        selected = {'S4-blaze': {}}
        args = Namespace(host='mac', tick_rate=20, issue=None, override=None,
                         claims=[], change_kind='fix', slot_wait=1)
        rerun = {**attempt(0), 'run_id': 'rerun'}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / 'bench/gates' / f'{candidate}.json'
            (root / 'playtest.log').write_text('[date] Tick rate | 60\n')
            wrong_rate = attempt(0)
            wrong_rate['segments']['S4-blaze']['runs'][0]['report'] = str(root)
            for invalid_result in (attempt(0, harness_failures=3), wrong_rate):
                invalid = {**invalid_result, 'run_id': 'invalid'}
                cached = [(attempt(10), ['base-S4']), ({'segments': {}}, [])]
                with self.subTest(invalid=invalid_result['segments']['S4-blaze']['invalid']), \
                        patch('bench.production_pin', return_value=base), \
                        patch('bench.git', return_value='tools/playtest-harness/controller.mjs'), \
                        patch('bench.cached_gate_results', side_effect=cached), \
                        patch('bench.run', side_effect=[invalid, rerun]) as run, redirect_stdout(io.StringIO()):
                    self.assertEqual(evaluate_gate(args, root, selected, candidate, base, path), 1)
                self.assertEqual([call.args[0].revision for call in run.call_args_list], [candidate, candidate])
                self.assertEqual([call.args[0].resume_standing for call in run.call_args_list], [True, False])

    def test_windows_publication_preserves_an_existing_mac_grant(self):
        candidate, mac_base, windows_base = 'a' * 40, 'b' * 40, 'c' * 40
        args = Namespace(host='windows', tick_rate=20, issue=None, override=None,
                         claims=[], change_kind='infrastructure', slot_wait=1)
        existing = {'version': 1, 'candidate': candidate, 'base': mac_base, 'host': 'mac', 'verdict': 'PASS'}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / 'bench/gates' / f'{candidate}.json'
            write_json(path, existing)
            with patch('bench.production_pin', return_value=windows_base), \
                    patch('bench.git', return_value='docs/TESTING.md'), redirect_stdout(io.StringIO()):
                self.assertEqual(evaluate_gate(args, root, {}, candidate, windows_base, path), 0)
            effective = read_json(path)['hosts']
            self.assertEqual(effective['mac'], existing)
            self.assertEqual(effective['windows']['base'], windows_base)
            self.assertEqual(effective['windows']['verdict'], 'PASS')


class FilmReviewTests(unittest.TestCase):
    def test_tags_describe_public_failures_without_altering_outcomes(self):
        from gate import cohort_table
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            write_json(path/'postmortem.json', {'verified_tags': {'death:lava': {}, 'dark-no-light': {}}})
            write_json(path/'visual-review.json', {'class':'lost-companion'})
            (path/'game.log').write_text('[17:58:54] [Server thread/INFO] (Minecraft) Player0 tried to swim in lava\n')
            (path/'actions.jsonl').write_text('{"at":"2026-12-01T00:00:00Z","action":"passage_light","block_light":0,"sky_light":0,"light_items":0}\n')
            before, after = attempt(3), attempt(8)
            before['segments']['S4-blaze']['runs'][-1]['report'] = folder
            after['segments']['S4-blaze']['runs'][0]['report'] = folder
            def compare():
                return compare_gate(before,after,['S4-blaze'])
            summary = compare()
            self.assertEqual(summary['segments']['S4-blaze']['film_tags'],
                             {'base': {'death:lava':1,'dark-no-light':1}, 'candidate':{}})
            self.assertIn('death:lava',str(cohort_table(summary)))
            (path/'game.log').unlink()
            self.assertEqual(compare()['segments']['S4-blaze']['film_tags']['base'], {'dark-no-light':1})
            (path/'.mushroom-private-benchmark').touch()
            self.assertNotIn('film_tags', compare()['segments']['S4-blaze'])

    def test_notices_count_events_per_strategy_even_on_passes_and_exclude_private_traces(self):
        from gate import cohort_table
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            before, after = attempt(3), attempt(8)
            after['segments']['S4-blaze']['runs'][0]['report'] = folder
            (path/'actions.jsonl').write_text(
                '{"at":"2026-12-01T00:00:00Z","action":"noticed","kind":"repeated_block","count":3}\n'
                '{"at":"2026-12-01T00:00:03Z","action":"noticed","kind":"repeated_block","count":6}\n'
                '{"at":"2026-12-01T00:00:03Z","action":"noticed","kind":"bad | text"}\n{')
            summary = compare_gate(before, after, ['S4-blaze'])
            self.assertEqual(summary['segments']['S4-blaze']['notices'], {'base':{},'candidate':{'repeated_block':2}})
            self.assertIn('candidate notices · repeated_block ×2', str(cohort_table(summary)))
            (path/'.mushroom-private-benchmark').touch()
            private = compare_gate(before, after, ['S4-blaze'])
            self.assertEqual(summary['verdict'], private['verdict'])
            self.assertNotIn('notices', private['segments']['S4-blaze'])

class PairedReviewTests(unittest.TestCase):
    def test_review_compares_only_public_same_fixture_across_arms_with_twelve_frames_total(self):
        from visual_review import index_winners, paired_frames
        with tempfile.TemporaryDirectory() as folder:
            runs = Path(folder)/'bench/runs'
            arms = [attempt(0, size=1), attempt(1, size=1)]
            reports = []
            for rev, arm in zip(('a'*40,'b'*40), arms):
                trial = runs/rev/'S4-blaze'/'seed-0'/'attempt'/('expedition-survival.'+rev[:6])
                frames = trial/'progress-screenshots'
                frames.mkdir(parents=True)
                for n in range(15):
                    (frames/f'95-deep-{n:04}.png').touch()
                reports.append(trial)
                arm['segments']['S4-blaze']['runs'][0]['report'] = str(trial)
            lost, won = reports
            winner = arms[1]['segments']['S4-blaze']['runs'][0]
            winner['fixture_sha256'] = '1'*64
            index_winners(runs, arms, ['S4-blaze'])
            self.assertFalse(paired_frames(runs, lost))
            winner['fixture_sha256'] = '0'*64
            index_winners(runs, arms, ['S4-blaze'])
            frames = paired_frames(runs, lost)
            self.assertEqual([p.parents[1] for p in frames], [lost]*6 + [won]*6)
            self.assertEqual(frames[-1].name,'95-deep-0014.png')
            for image in sorted((won/'progress-screenshots').glob('*.png'))[4:]:
                image.unlink()
            self.assertEqual(len(paired_frames(runs, lost)), 8)
            (won/'.mushroom-private-benchmark').touch()
            self.assertFalse(paired_frames(runs, lost))
