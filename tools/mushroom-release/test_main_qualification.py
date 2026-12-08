import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import main_qualification as main
import release


class MainQualificationTest(unittest.TestCase):
    def test_requires_build_and_harness_for_the_exact_main_commit(self):
        revision = 'a' * 40
        runs = [{'databaseId': 31, 'headSha': revision}]
        build = {'name': 'build (1.21.11, build)', 'conclusion': 'success', 'url': 'https://github.com/build'}
        harness = {'name': 'harness', 'conclusion': 'success', 'url': 'https://github.com/test'}
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            for jobs in ([build], [build, harness], [harness]):
                with patch.object(main.subprocess, 'check_output', side_effect=[json.dumps(runs), json.dumps({
                    'headSha': revision, 'jobs': jobs,
                })]):
                    checks = main.source_checks(root, revision, root)
                if len(jobs) == 2:
                    self.assertIn(f'Revision {revision}', Path(checks['build']['log']).read_text())
                    self.assertEqual(checks['harness']['marker'], 'PASS harness')
                else:
                    self.assertIsNone(checks)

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

            with (patch.object(main, 'source_checks', return_value={'harness': {}, 'build': {}}),
                  patch.object(release, 'submit', side_effect=submit),
                  patch.object(release, 'git', return_value='tools/playtest-harness/src/expedition-home.mjs'),
                  patch.object(main.subprocess, 'run', return_value=main.subprocess.CompletedProcess([], 0)),
                  patch.object(main, 'qualify_native', side_effect=[{'revision': revision}, ForwardCheckFailed('failed'),
                                                                    ForwardCheckFailed('failed')]) as smoke):
                for _ in range(3):  # a failed smoke is retried once, then final
                    main.qualify_main(home, register, revision=revision)
                self.assertEqual([call.args[2] for call in smoke.call_args_list], ['linux', 'mac', 'mac'])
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
