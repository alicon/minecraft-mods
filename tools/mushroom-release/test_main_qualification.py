from concurrent.futures import FIRST_COMPLETED, wait
import json
import os
from pathlib import Path
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import patch

import main_qualification as main
import release


class MainQualificationTest(unittest.TestCase):
    def test_only_a_bridge_bound_to_the_candidate_patch_tree_can_change_the_pin(self):
        revision = 'a' * 40
        patch_file = 'tools/playtest-harness/patches/mc-agent-mcp-landing.patch'
        lock_file = 'tools/playtest-harness/bridge.json'
        installed, staged = 'b' * 64, 'c' * 64
        tree = 'd' * 40
        with patch.object(release, 'git') as git:
            self.assertEqual(main.bridge_digest(revision, ['tools/playtest-harness/src/a.mjs'], installed), installed)
            with self.assertRaisesRegex(ValueError, 'bridge.json'):
                main.bridge_digest(revision, [patch_file], installed)
            git.assert_not_called()
            for expected, digest in [(tree, staged), ('f' * 40, staged), (tree, 'truncated'), (tree, None)]:
                git.side_effect = [json.dumps({'patch_tree': expected, 'jar_sha256': digest}), tree + '\n']
                if expected == tree and digest == staged:
                    self.assertEqual(main.bridge_digest(revision, [patch_file, lock_file], installed), staged)
                    self.assertEqual([call.args for call in git.call_args_list], [
                        ('show', f'{revision}:{lock_file}'),
                        ('rev-parse', f'{revision}:tools/playtest-harness/patches')])
                else:
                    with self.assertRaises(ValueError):
                        main.bridge_digest(revision, [patch_file, lock_file], installed)

    def test_finished_mac_qualification_keeps_the_report_and_reclaims_its_input_copy(self):
        revision, base = 'a' * 40, 'b' * 40
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            directory = home / 'releases/main-qualification' / revision
            directory.mkdir(parents=True)
            release.save(home / 'releases/production-mac-java.json', {'revision': base})

            def smoke(home, attempt, lane, base, revision, files, checks):
                root = attempt / 'run'
                copy = root / 'fixture-world'
                copy.mkdir(parents=True)
                (copy / 'level.dat').write_bytes(b'input')
                report = root / 'expedition-survival.mac'
                report.mkdir()
                log = report / 'playtest.log'
                log.write_text('native pass')
                release.save(root / 'restore.json', {'source': str(copy.resolve())})
                release.save(root / 'launch.json', {'pid': 99})
                return {'smoke': {'exit_code': 0, 'log': str(log), 'fixture_sha256': 'f' * 64}}

            def register(home, candidate, proof):
                self.assertTrue(proof.is_file())
                self.assertTrue((proof.parent / 'run/fixture-world/level.dat').is_file())

            with (patch.object(main, 'advancing', return_value=True),
                  patch.object(release, 'submit'),
                  patch.object(release, 'git', return_value=''),
                  patch.object(main, 'qualify_native', side_effect=smoke),
                  patch('mac_retention.mac_launcher_alive', return_value=False)):
                main.qualify_lane(home, register, 'mac', revision, directory, {})

            proof = Path(release.load(directory / 'mac.json')['receipt'])
            self.assertTrue(proof.is_file())
            self.assertTrue((proof.parent / 'run/expedition-survival.mac/playtest.log').is_file())
            self.assertFalse((proof.parent / 'run/fixture-world').exists())

    def test_mac_can_register_while_linux_native_smoke_is_still_waiting(self):
        revision, base = 'a' * 40, 'b' * 40
        mac_registered = Event()
        linux_saw_mac = []
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            queue = home / 'releases'
            directory = queue / 'main-qualification' / revision
            directory.mkdir(parents=True)
            for lane in ('mac', 'linux'):
                release.save(queue / f'production-{lane}-java.json', {'revision': base})

            def smoke(home, attempt, lane, base, revision, files, checks):
                if lane == 'linux':
                    linux_saw_mac.append(mac_registered.wait(1))
                return {'target': f'{lane}-java', 'revision': revision}

            def register(home, candidate, proof):
                if candidate == f'mac-java-{revision}':
                    mac_registered.set()

            with (patch.object(main, 'qualified_source', return_value=(revision, directory, {})),
                  patch.object(main, 'advancing', return_value=True),
                  patch.object(release, 'submit'),
                  patch.object(release, 'git', return_value=''),
                  patch.object(main, 'qualify_native', side_effect=smoke)):
                main.qualify_main(home, register)

            self.assertEqual(linux_saw_mac, [True])
            self.assertEqual(release.load(directory / 'mac.json')['state'], 'qualified')
            self.assertEqual(release.load(directory / 'linux.json')['state'], 'qualified')

    def test_idle_linux_host_can_qualify_new_main_while_mac_is_still_in_smoke(self):
        base, first, next_revision = 'a' * 40, 'b' * 40, 'c' * 40
        next_linux_registered = Event()
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            queue = home / 'releases'
            for lane in ('linux', 'mac'):
                release.save(queue / f'production-{lane}-java.json', {'revision': base})

            def select(home, queue, pins, revision):
                if pins == {base}:
                    selected = first
                elif pins == {first}:
                    selected = next_revision
                else:
                    return None
                directory = queue / 'main-qualification' / selected
                directory.mkdir(parents=True, exist_ok=True)
                return selected, directory, {}

            def smoke(home, attempt, lane, base, revision, files, checks):
                if lane == 'mac':
                    self.assertTrue(next_linux_registered.wait(2), 'Linux could not qualify a second commit during Mac smoke')
                return {'revision': revision}

            def register(home, candidate, proof):
                lane = candidate.split('-', 1)[0]
                revision = release.load(proof)['revision']
                release.save(queue / f'production-{lane}-java.json', {'revision': revision})
                if lane == 'linux' and revision == next_revision:
                    next_linux_registered.set()

            with (patch.object(main, 'MAIN_REFRESH_SECONDS', 0.02, create=True),
                  patch.object(main, 'qualified_source', side_effect=select),
                  patch.object(main, 'advancing', return_value=True),
                  patch.object(release, 'submit'),
                  patch.object(release, 'git', return_value=''),
                  patch.object(main, 'qualify_native', side_effect=smoke) as canary):
                main.qualify_main(home, register)

            self.assertCountEqual(
                [(call.args[2], call.args[4]) for call in canary.call_args_list],
                [('mac', first), ('linux', first), ('linux', next_revision)])
            self.assertEqual(release.load(queue / 'production-linux-java.json')['revision'], next_revision)
            self.assertEqual(release.load(queue / 'production-mac-java.json')['revision'], first)

    def test_two_advanced_pins_drain_the_last_canary_before_the_next_ship_pass(self):
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            queue = home / 'releases'
            first, second = 'b' * 40, 'c' * 40
            for lane in ('linux', 'mac'):
                release.save(queue / f'production-{lane}-java.json', {'revision': 'a' * 40})
            finish_mac, finish_linux = Event(), Event()
            completed = []
            passes = iter(range(3))

            def qualify(home, register, host, revision, directory, checks):
                if host == 'mac':
                    self.assertTrue(finish_mac.wait(3))
                elif revision == second:
                    self.assertTrue(finish_linux.wait(3))
                release.save(queue / f'production-{host}-java.json', {'revision': revision})
                completed.append((host, revision))

            def next_completion(active, timeout):
                turn = next(passes)
                if turn == 1:
                    finish_mac.set()
                elif turn == 2:
                    finish_linux.set()
                return wait(active, timeout=2, return_when=FIRST_COMPLETED)

            # Linux finishes first and can take the next commit. Once Mac finishes,
            # let the app reload the newly shared pin before starting a third one.
            with (patch.object(main, 'wait', side_effect=next_completion),
                  patch.object(main, 'qualify_lane', side_effect=qualify),
                  patch.object(main, 'qualified_source', side_effect=[(first, home, {}), (second, home, {}), None]) as select):
                main.qualify_main(home, None)
            self.assertEqual(completed, [('linux', first), ('mac', first), ('linux', second)])
            self.assertEqual(select.call_count, 2)

    def test_stopping_app_finishes_both_inflight_hosts_without_refilling_the_fast_one(self):
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            status = home / 'meta-supervisor/application-status.json'
            finish_mac = Event()
            observed = []

            def qualify(home, register, host, revision, directory, checks):
                if host == 'mac':
                    self.assertTrue(finish_mac.wait(3))
                observed.append((host, revision))

            def wait_for_hosts(active, timeout):
                if not status.exists():
                    done = wait(active, timeout=2, return_when=FIRST_COMPLETED)
                    release.save(status, {'state': 'draining', 'pid': os.getppid(), 'workers': {'ship': os.getpid()}})
                    return done
                finish_mac.set()
                return wait(active, timeout=2)

            with (patch.object(main, 'wait', side_effect=wait_for_hosts),
                  patch.object(main, 'qualify_lane', side_effect=qualify),
                  patch.object(main, 'qualified_source', return_value=('a' * 40, home, {})) as select):
                main.qualify_main(home, None)
            select.assert_called_once()
            self.assertCountEqual(observed, [('linux', 'a' * 40), ('mac', 'a' * 40)])

    def test_withdrawing_queued_smoke_preserves_failures_and_allows_immediate_retry(self):
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            revision, base = 'a' * 40, 'b' * 40
            directory = home / 'releases/main-qualification' / revision
            state = directory / 'linux.json'
            previous = {'base': base, 'revision': revision, 'state': 'waiting', 'failures': 1}
            release.save(state, previous)
            release.save(home / 'releases/production-linux-java.json', {'revision': base})
            with (patch.object(main, 'advancing', return_value=True),
                  patch.object(release, 'submit'), patch.object(release, 'git', return_value='file'),
                  patch.object(main, 'qualify_native', side_effect=[main.CancelledError(), {}]) as smoke):
                main.qualify_lane(home, None, 'linux', revision, directory, {})
                self.assertEqual(release.load(state), previous)
                main.qualify_lane(home, lambda *_: None, 'linux', revision, directory, {})
                self.assertEqual(smoke.call_count, 2)
                self.assertEqual(release.load(state)['state'], 'qualified')

    def test_an_old_drain_status_does_not_suspend_a_new_or_manual_release(self):
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            status = home / 'meta-supervisor/application-status.json'
            for parent, worker in ((0, os.getpid()), (os.getppid(), 0)):
                release.save(status, {'state': 'draining', 'pid': parent, 'workers': {'ship': worker}})
                with patch.object(main, 'qualified_source', return_value=None) as select:
                    main.qualify_main(home, None)
                select.assert_called_once()

    def test_requires_build_and_harness_for_the_exact_main_commit(self):
        revision = 'a' * 40
        runs = [{'databaseId': 31, 'headSha': revision}]
        build = {'name': 'build (1.21.11, build)', 'conclusion': 'success', 'url': 'https://github.com/build'}
        harness = {'name': 'harness', 'conclusion': 'success', 'url': 'https://github.com/test'}
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            for jobs in ([build], [build, harness], [harness]):
                run = {'headSha': revision, 'status': 'completed', 'attempt': 2, 'jobs': jobs}
                with (patch.object(main, 'workflow_request', side_effect=[runs, run]),
                      patch.object(main, 'advancing', return_value=True)):
                    selected = main.qualified_source(root, root, {'b' * 40}, revision)
                if len(jobs) == 2:
                    checks = selected[2]
                    self.assertIn(f'Revision {revision}', Path(checks['build']['log']).read_text())
                    self.assertEqual(checks['harness']['marker'], 'PASS harness')
                else:
                    self.assertIsNone(selected)

    def test_red_tip_and_mismatched_run_do_not_select_an_older_green(self):
        tip, older = 'a' * 40, 'c' * 40
        runs = [{'databaseId': 3, 'headSha': tip}, {'databaseId': 2, 'headSha': older}]
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            for head in (tip, older):
                run = {'headSha': head, 'status': 'completed', 'jobs': [{'name': 'harness', 'conclusion': 'failure'}]}
                with (patch.object(main, 'workflow_request', side_effect=[runs, run]) as request,
                      patch.object(main, 'main_tip', return_value=tip),
                      patch.object(release, 'git', return_value=f'{tip}\n{older}'),
                      patch.object(main, 'advancing', return_value=True)):
                    if head == tip:
                        self.assertIsNone(main.qualified_source(home, home, {'b' * 40}))
                    else:
                        with self.assertRaisesRegex(ValueError, 'different commit'):
                            main.qualified_source(home, home, {'b' * 40})
                    self.assertEqual(request.call_count, 2)
                    self.assertFalse((home / 'main-qualification').exists())

    def test_queued_pushes_cannot_hide_the_last_green_build_or_reuse_a_queued_rerun(self):
        history = [f'{i:040x}' for i in range(17, 0, -1)]
        runs = [dict(databaseId=i, headSha=sha, status='queued') for i, sha in enumerate(history)]
        runs[-1]['status'] = 'completed'
        runs.append(dict(databaseId=400, headSha=history[1], status='completed'))
        viewed = []

        def request(home, action, *args):
            if action == 'list':
                return runs[:int(args[args.index('--limit') + 1])]
            viewed.append(int(args[0]))
            item = next(r for r in runs if r['databaseId'] == viewed[-1])
            if item['status'] == 'queued':
                return dict(item, attempt=1, jobs=[])
            return dict(item, attempt=1,
                        jobs=[dict(name=name, url='https://example.org/build', conclusion='success')
                              for name in main.CHECKS])

        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            with (patch.object(main, 'main_tip', return_value=history[0]),
                  patch.object(release, 'git', return_value='\n'.join(history)),
                  patch.object(main, 'workflow_request', side_effect=request),
                  patch.object(main, 'advancing', return_value=True)):
                selected = main.qualified_source(home, home, {'b' * 40})
            self.assertIsNotNone(selected)
            self.assertEqual(selected[0], history[-1])
            self.assertEqual(viewed, [16])

    def test_pending_tip_qualifies_newest_green_first_parent_for_lagging_host(self):
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            repo = home / 'repo'
            repo.mkdir()

            def git(*args):
                return subprocess.check_output(
                    ['git', '-C', str(repo), '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
                     *args], text=True).strip()

            def commit(message):
                git('commit', '--allow-empty', '-qm', message)
                return git('rev-parse', 'HEAD')

            git('init', '-qb', 'main')
            base = commit('pin')
            green = commit('qualified')
            git('switch', '-qc', 'feature')
            side = commit('side parent')
            git('switch', '-q', 'main')
            tip_parent = commit('still waiting')
            git('merge', '-q', '--no-ff', 'feature', '-m', 'pending tip')
            tip = git('rev-parse', 'HEAD')
            queue = home / 'releases'
            release.save(queue / 'production-mac-java.json', {'revision': tip_parent})
            release.save(queue / 'production-linux-java.json', {'revision': base})
            runs = [dict(databaseId=i, headSha=sha) for i, sha in enumerate(
                [tip, side, base, tip_parent, green, tip_parent], start=1)]
            viewed = []
            listed = []

            def gh(home, action, *args):
                if action == 'list':
                    listed.append(args)
                    return runs
                run_id = int(args[0])
                viewed.append(run_id)
                jobs = [dict(name=name, url=f'https://example.org/{run_id}', conclusion='success')
                        for name in main.CHECKS]
                if run_id in (1, 4):
                    jobs[-1]['conclusion'] = ''
                return dict(headSha=runs[run_id - 1]['headSha'], status='in_progress', attempt=2, jobs=jobs)

            with (patch.object(release, 'REPO', repo),
                  patch.object(main, 'main_tip', return_value=tip),
                  patch.object(main, 'workflow_request', side_effect=gh),
                  patch.object(release, 'submit') as submit,
                  patch.object(main, 'qualify_native', return_value={}) as smoke):
                registered = []
                main.qualify_main(home, lambda _, candidate, proof: registered.append(candidate))
            self.assertEqual(registered, [f'linux-java-{green}'])
            self.assertEqual(smoke.call_args.args[2:5], ('linux', base, green))
            self.assertEqual(submit.call_args.args[0].revision, green)
            self.assertEqual(len(listed), 1)
            self.assertEqual(listed[0], ('--branch', 'main', '--event', 'push', '--workflow', 'build.yml',
                                         '--limit', str(main.MAIN_WINDOW), '--json', 'databaseId,headSha,status'))
            self.assertEqual(viewed, [1, 4, 5])
            self.assertEqual([p.name for p in (queue / 'main-qualification').iterdir()], [green])
            self.assertIn(green, (queue / 'main-qualification' / green / 'ci-5-2/harness.log').read_text())

    def test_same_green_commit_qualifies_mac_and_linux_only_once(self):
        from forward_pass import ForwardCheckFailed

        revision, base = 'a' * 40, 'b' * 40
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            queue = home / 'releases'
            for lane in ('mac', 'linux'):
                release.save(queue / f'production-{lane}-java.json', {'revision': base})

            def submit(args, queue):
                release.save(queue / f'{args.target}-{revision}/release.json', {'status': 'queued'})

            def register(home, candidate, proof):
                target = queue / candidate / 'qualification.json'
                release.save(target, release.load(proof))

            def qualify(home, attempt, lane, base, revision, files, checks):
                if lane == 'mac':
                    raise ForwardCheckFailed('failed')
                return {'revision': revision}

            directory = queue / 'main-qualification' / revision
            directory.mkdir(parents=True)
            with (patch.object(main, 'qualified_source', return_value=(revision, directory, {'harness': {}, 'build': {}})),
                  patch.object(release, 'submit', side_effect=submit),
                  patch.object(release, 'git', return_value='tools/playtest-harness/src/expedition-home.mjs'),
                  patch.object(main.subprocess, 'run', return_value=main.subprocess.CompletedProcess([], 0)),
                  patch.object(main, 'qualify_native', side_effect=qualify) as smoke):
                for _ in range(3):  # a failed smoke is retried once, then final
                    main.qualify_main(home, register, revision=revision)
                self.assertCountEqual([call.args[2] for call in smoke.call_args_list], ['linux', 'mac', 'mac'])
                self.assertEqual(release.load(queue / 'main-qualification' / revision / 'mac.json')['state'], 'failed')
                self.assertTrue((queue / f'linux-java-{revision}/qualification.json').is_file())
                self.assertFalse((queue / f'mac-java-{revision}/qualification.json').exists())

    def test_known_pass_must_come_from_the_public_smoke_pool(self):
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            db = home / 'knowledge/knowledge.sqlite3'
            db.parent.mkdir()
            with sqlite3.connect(db) as connection:
                connection.execute('CREATE TABLE run (fixture, segment, revision, outcome, finished_at)')
                connection.executemany('INSERT INTO run VALUES (?, ?, ?, ?, ?)', [
                    ('sealed', 'iron', 'current', 'pass', '03'),
                    ('pass', 'iron', 'current', 'pass', '02'),
                    ('bad', 'iron', 'current', 'fail-bot', '01'),
                ])
            self.assertEqual(main.smoke_case(home, [('bad',), ('pass',)], 'iron', 'current'), ('pass',))

    def test_stronghold_smoke_uses_the_current_public_kit_before_a_legacy_pass(self):
        with TemporaryDirectory() as scratch:
            home = Path(scratch)

            def fixture(name, torches=0, approach=None):
                directory = home / name
                release.save(directory / 'restore.json', {
                    'inventory': {'slots': [{}, {'id': 'minecraft:torch', 'count': torches}]},
                    'practice': {'approach': approach},
                })
                return (name, 1, directory)

            legacy = fixture('legacy')
            concealed = fixture('concealed', 16, 'concealed-long')
            unlit = fixture('unlit')
            equipped = fixture('equipped', 16)
            db = home / 'knowledge/knowledge.sqlite3'
            db.parent.mkdir()
            with sqlite3.connect(db) as connection:
                connection.execute('CREATE TABLE run (fixture, segment, revision, outcome, finished_at)')
                connection.execute("INSERT INTO run VALUES ('legacy', 'reach-portal-room', 'current', 'pass', '01')")

            def choose(cases):
                return main.smoke_case(home, cases, 'reach-portal-room', 'current')

            self.assertEqual(choose([legacy, concealed, unlit, equipped]), equipped)
            self.assertEqual(choose([unlit, legacy]), legacy)
            self.assertEqual(main.smoke_case(home, [legacy, equipped], 'iron', 'current'), legacy)

    def test_application_pause_stops_discovery(self):
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            marker = home / 'meta-supervisor/application-paused'
            marker.parent.mkdir()
            marker.touch()
            with patch.object(main, 'main_tip') as fetch:
                main.qualify_main(home, lambda *_: self.fail('No release during an operator pause'))
            fetch.assert_not_called()

    def test_recovery_preserves_a_different_operator_hold(self):
        with TemporaryDirectory() as scratch:
            home = Path(scratch)
            marker = home / main.MAC_STOP
            marker.parent.mkdir(parents=True)
            marker.write_text('Operator paused')
            main.clear_interrupted_hold(home)
            with self.assertRaises(OSError), main.native_slot(home, 'mac'):
                self.fail('An operator hold must not be overwritten')
            self.assertEqual(marker.read_text(), 'Operator paused')
            marker.write_text(main.MAC_STOP_OWNER + '123')
            main.clear_interrupted_hold(home)
            self.assertFalse(marker.exists())
            with main.native_slot(home, 'mac'):
                self.assertTrue(marker.is_file())
            self.assertFalse(marker.exists())

    def test_bedrock_source_qualification_requires_harness_and_bedrock_smoke(self):
        revision = 'a' * 40
        runs = [{'databaseId': 41, 'headSha': revision}]
        harness = {'name': 'harness', 'conclusion': 'success', 'url': 'https://github.com/harness'}
        smoke = {'name': 'bedrock-smoke', 'conclusion': 'success', 'url': 'https://github.com/bedrock-smoke'}
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            for jobs in ([harness], [harness, smoke], [smoke]):
                run = {'headSha': revision, 'status': 'completed', 'attempt': 1, 'jobs': jobs}
                with patch.object(main, 'workflow_request', side_effect=[runs, run]):
                    selected = main.qualified_source(
                        root, root, set(), revision, checks=main.BEDROCK_CHECKS)
                if len(jobs) == 2:
                    checks = selected[2]
                    self.assertEqual(checks['harness']['marker'], 'PASS harness')
                    self.assertEqual(checks['bedrock-smoke']['marker'], 'PASS bedrock-smoke')
                else:
                    self.assertIsNone(selected)


class EndPracticeComparisons(unittest.TestCase):
    def setUp(self):
        self.definitions = {name: {} for name in ('clear-caged-crystals', 'clear-end-crystals',
                            'defeat-ender-dragon', 'reach-portal-room', 'find-exposed-iron')}

    def stages(self, *files):
        smoke = main.smoke_rung(files, self.definitions)
        return main.comparison_stages(files, self.definitions, smoke)

    def test_end_changes_get_prepared_replays_without_making_victory_a_release_smoke(self):
        changed = 'tools/playtest-harness/src/expedition-dragon-fight.mjs'
        self.assertEqual('find-exposed-iron', main.smoke_rung([changed], self.definitions))
        self.assertEqual(['defeat-ender-dragon'], self.stages(changed))
        self.assertEqual(['clear-caged-crystals'], self.stages('expedition-end-cage.mjs'))
        self.assertEqual(['clear-end-crystals'], self.stages('expedition-end-crystals.mjs'))
        self.assertEqual(['clear-end-crystals', 'defeat-ender-dragon', 'reach-portal-room'],
                         self.stages('expedition-home.mjs', changed, 'expedition-end-camp.mjs'))
        self.assertEqual(['clear-end-crystals', 'defeat-ender-dragon'],
                         self.stages('entity/ExpeditionEndCrystalClientScenario.java'))
        self.assertEqual(['find-exposed-iron'], self.stages('expedition-dragon-fight.test.js'))
        self.assertEqual(['reach-portal-room'], self.stages('expedition-home.mjs'))

    def test_absent_practice_definition_does_not_make_smoke_unrunnable(self):
        del self.definitions['defeat-ender-dragon']
        self.assertEqual(['find-exposed-iron'], self.stages('expedition-dragon-fight.mjs'))
