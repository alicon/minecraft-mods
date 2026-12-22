from contextlib import closing
from pathlib import Path
import sqlite3
import socket
import tempfile
import unittest
from unittest.mock import patch

import release
from java_policy import JAVA_CONTENT


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        self.work = self.home / 'stage'
        self.live = self.home / 'multiverse'
        self.live.mkdir()
        self.source = self.work / 'source' / release.SOURCE
        self.source.mkdir(parents=True)
        (self.live / 'server.py').write_text('previous')
        (self.source / 'server.py').write_text('candidate')
        self.production = self.home / 'production-web.json'
        self.candidate = {
            'id': 'candidate', 'revision': 'candidate', 'based_on': None, 'files': ['server.py'],
            'before': release.fingerprints(self.live, ['server.py']),
            'staged_files': release.fingerprints(self.source, ['server.py']),
        }

    def write_java_archive(self, archive, missing=None):
        with release.zipfile.ZipFile(archive, 'w') as bundle:
            for source, features in JAVA_CONTENT.items():
                bundle.writestr(source, b'\n'.join(
                    fragment for label, fragment in features.items() if label != missing))

    def test_web_smoke_releases_its_disposable_database_and_token_even_on_failure(self):
        live_db = self.live / 'audit.sqlite3'
        with closing(sqlite3.connect(live_db)) as live:
            live.execute('CREATE TABLE events (kind TEXT)')
            live.execute("INSERT INTO events VALUES ('original')")
            live.commit()
        original = live_db.read_bytes()
        copied = []

        def exercise(_port, state, _source):
            copied.append(state)
            self.assertNotEqual(state, self.live)
            with closing(sqlite3.connect(state / 'audit.sqlite3')) as db:
                self.assertEqual(db.execute('SELECT kind FROM events').fetchall(), [('original',)])
                db.execute("INSERT INTO events VALUES ('smoke')")
                db.commit()
            (state / 'lan-token').write_text('temporary')
            if len(copied) == 2:
                raise RuntimeError('site unavailable')

        log = self.work / 'stage.log'
        with log.open('w') as output, patch.object(release.subprocess, 'run'), \
                patch.object(release.subprocess, 'Popen'), patch.object(release, 'wait_for_web', exercise):
            release.stage_web(self.source, self.work, self.home, output)
            self.assertFalse(copied[0].parent.exists())
            with self.assertRaisesRegex(RuntimeError, 'site unavailable'):
                release.stage_web(self.source, self.work, self.home, output)
        self.assertNotEqual(*copied)
        self.assertFalse(copied[1].parent.exists())
        self.assertEqual(live_db.read_bytes(), original)
        self.assertTrue(log.exists())
        self.assertEqual((self.source / 'server.py').read_text(), 'candidate')

    def test_archive_uses_only_matching_snapshot_bytes(self):
        packaged = b'qualified release'
        digest = release.hashlib.sha256(packaged).hexdigest()
        snapshot = self.home / f'rev-{digest}.zip'
        archive = self.work / 'release.zip'
        for cached in (packaged, b'corrupt snapshot'):
            snapshot.write_bytes(cached)
            release.stage_archive(archive, packaged, self.home, 'rev')
            self.assertEqual(archive.read_bytes(), packaged)
            archive.write_bytes(b'changed release copy')
            self.assertEqual(snapshot.read_bytes(), cached)

    def test_java_archive_rejects_missing_gameplay_content(self):
        archive = self.work / 'candidate.zip'
        self.write_java_archive(archive, '#524 diagonal descent')
        with self.assertRaisesRegex(RuntimeError, '#524 diagonal descent'):
            release.verify_java_content(archive)
        self.write_java_archive(archive)
        release.verify_java_content(archive)

    def test_java_stage_preserves_source_when_a_merged_fix_is_missing(self):
        archive = self.work / 'candidate.zip'
        self.write_java_archive(archive, 'ec8d0ab0 defer scent during recovery')
        candidate = {'revision': 'a' * 40, 'target': 'linux-java'}
        with patch.object(release, 'git', return_value=archive.read_bytes()):
            with self.assertRaisesRegex(RuntimeError, 'ec8d0ab0 defer scent during recovery'):
                release.stage_candidate(candidate, self.work, self.home, {})
        self.assertEqual((self.source / 'server.py').read_text(), 'candidate')
        self.assertNotIn('status', candidate)

    def test_java_stages_the_verified_archive_without_extracting_a_second_copy(self):
        archive = self.work / 'candidate.zip'
        self.write_java_archive(archive)
        packaged = archive.read_bytes()
        for lane in ('mac', 'linux'):
            with self.subTest(lane=lane):
                work = self.home / lane
                work.mkdir()
                candidate = {'revision': 'a' * 40, 'target': f'{lane}-java'}
                with patch.object(release, 'git', return_value=packaged):
                    release.stage_candidate(candidate, work, self.home, {})
                self.assertEqual((work / candidate['artifact']).read_bytes(), packaged)
                self.assertEqual(candidate['status'], 'awaiting-native-canary')
                self.assertFalse((work / 'source').exists())

    def test_web_startup_retries_socket_read_timeout(self):
        with patch.object(release, 'request_check', side_effect=[socket.timeout('timed out'), None]) as request, \
                patch.object(release.time, 'sleep'):
            release.wait_for_web(8764, self.live, self.source)
        self.assertEqual(request.call_count, 2)

    def test_new_production_drift_cannot_overwrite_a_release(self):
        (self.live / 'server.py').write_text('other thread')
        with self.assertRaisesRegex(RuntimeError, 'Production changed'):
            release.promote_web(self.candidate, self.work, self.home, self.production)
        self.assertEqual((self.live / 'server.py').read_text(), 'other thread')

    def test_failed_live_check_rolls_back_the_deployed_files(self):
        with patch.object(release, 'restart_web') as restart, patch.object(
            release, 'check_production', side_effect=[RuntimeError('candidate check failed'), None],
        ):
            with self.assertRaisesRegex(RuntimeError, 'candidate check failed'):
                release.promote_web(self.candidate, self.work, self.home, self.production)
        self.assertEqual(restart.call_count, 2)
        self.assertEqual((self.live / 'server.py').read_text(), 'previous')
        self.assertFalse(self.production.exists())
        self.assertFalse(self.production.with_suffix('.pending').exists())

    def test_promotion_records_the_exact_live_files(self):
        with patch.object(release, 'restart_web'), patch.object(release, 'check_production'):
            release.promote_web(self.candidate, self.work, self.home, self.production)
        self.assertEqual((self.live / 'server.py').read_text(), 'candidate')
        self.assertEqual(release.load(self.production)['files'], self.candidate['staged_files'])

    def test_native_receipt_requires_clean_revision_and_gameplay(self):
        (self.work / 'source-build.txt').write_text('Revision candidate\n M dirty-file\n')
        with self.assertRaisesRegex(RuntimeError, 'exact clean staged commit'):
            release.check_native_java(self.candidate, self.work)
        (self.work / 'source-build.txt').write_text('Revision candidate\n')
        (self.work / 'game.log').write_text('World loading finished\n')
        log = self.work / 'playtest.log'
        log.write_text('[time] Run | policy fleet-hybrid.\n')
        with self.assertRaisesRegex(RuntimeError, 'observed Survival progress'):
            release.check_native_java(self.candidate, self.work)
        with log.open('a') as stream:
            stream.write('[time] Action | Crafted 1 × wooden pickaxe.\n')
        self.assertEqual(release.check_native_java(self.candidate, self.work)['run'], 'stage')

    def test_mac_promotion_refuses_an_ungated_candidate_before_installing_anything(self):
        revision = 'a' * 40
        config = release.pool_config(self.home)
        previous = {'enabled': True, 'revision': 'b' * 8, 'exact_revision': 'b' * 40}
        release.save(config, {'fleet_campaign_rollout': {'mac': previous}})
        with self.assertRaisesRegex(RuntimeError, f'No benchmark PASS for {revision}'):
            release.promote_mac_java({'revision': revision, 'before_pin': previous},
                                     self.work, self.home, self.production, self.work)
        self.assertEqual(release.load(config)['fleet_campaign_rollout']['mac'], previous)
        self.assertFalse(self.production.exists())

    def test_mac_promotion_refuses_an_old_gate_after_the_active_pin_changes(self):
        revision = 'a' * 40
        config = release.pool_config(self.home)
        previous = {'enabled': True, 'revision': 'c' * 8, 'exact_revision': 'c' * 40}
        release.save(config, {'fleet_campaign_rollout': {'mac': previous}})
        release.save(self.home / 'bench' / 'gates' / f'{revision}.json', {
            'version': 1, 'verdict': 'PASS', 'base': 'b' * 40, 'candidate': revision, 'host': 'mac',
        })
        with self.assertRaisesRegex(RuntimeError, 'different production pin'):
            release.promote_mac_java({'revision': revision, 'before_pin': previous},
                                     self.work, self.home, self.production, self.work)
        self.assertEqual(release.load(config)['fleet_campaign_rollout']['mac'], previous)
        self.assertFalse(self.production.exists())

    def test_mac_promotion_refuses_a_windows_only_gate(self):
        revision, base = 'a' * 40, 'b' * 40
        config = release.pool_config(self.home)
        previous = {'enabled': True, 'revision': base[:8], 'exact_revision': base}
        release.save(config, {'fleet_campaign_rollout': {'mac': previous}})
        release.save(self.home / 'bench' / 'gates' / f'{revision}.json', {
            'version': 2, 'candidate': revision, 'hosts': {'windows': {
                'version': 1, 'verdict': 'PASS', 'base': base, 'candidate': revision, 'host': 'windows',
            }},
        })
        with self.assertRaisesRegex(RuntimeError, 'did not grant PASS.*on mac'):
            release.promote_mac_java({'revision': revision, 'before_pin': previous},
                                     self.work, self.home, self.production, self.work)
        self.assertEqual(release.load(config)['fleet_campaign_rollout']['mac'], previous)
        self.assertFalse(self.production.exists())


    def test_linux_promotion_uses_the_exact_canary_runtime_and_leaves_mac_alone(self):
        revision, base = 'a' * 40, 'b' * 40
        config = release.pool_config(self.home)
        previous = {'revision': base[:8], 'exact_revision': base}
        mac = {'exact_revision': 'c' * 40, 'enabled': True}
        release.save(config, {'fleet_campaign_rollout': {'linux': previous, 'mac': mac}, 'linux_benchmark': {}})
        gate = {'version': 1, 'verdict': 'PASS', 'base': base, 'candidate': revision, 'host': 'linux',
                'bridge_sha256': 'bridge'}
        release.save(self.home / 'bench' / 'gates' / f'{revision}.json', gate)
        archive = self.work / 'candidate.zip'
        self.write_java_archive(archive)
        report = self.work / 'reports/survival'
        report.mkdir(parents=True)
        (report / 'source-build.txt').write_text(f'Revision {revision}\n')
        (report / 'game.log').write_text('World loading finished\n')
        (report / 'playtest.log').write_text('[time] Run | policy rules.\n[time] Result | Completed Survival.\n')
        launch = self.work / 'linux-job.json'
        release.save(launch, {'request': {'revision': revision, 'runtime_sha256': 'unrelated'}})
        candidate = {'id': 'linux-candidate', 'before_pin': previous, 'revision': revision,
                     'artifact': archive.name, 'sha256': release.sha(archive)}
        with patch.object(release, 'require_main_ancestry'), patch.object(release, 'LinuxBenchmark') as worker:
            runtime = {'runtime_sha256': 'native', 'bridge_sha256': 'bridge', 'archive_sha256': 'other'}
            worker.return_value.worker.return_value = runtime
            with self.assertRaisesRegex(RuntimeError, 'exact native canary'):
                release.promote_java(candidate, self.work, self.home, self.production, report, 'linux')
            self.assertFalse(self.production.exists())
            release.save(launch, {'request': {'revision': revision, 'runtime_sha256': 'native'}})
            with self.assertRaisesRegex(RuntimeError, 'exact native canary'):
                release.promote_java(candidate, self.work, self.home, self.production, report, 'linux')
            self.assertFalse(self.production.exists())
            runtime['archive_sha256'] = candidate['sha256']
            release.promote_java(candidate, self.work, self.home, self.production, report, 'linux')
        self.assertEqual(release.load(config)['fleet_campaign_rollout']['mac'], mac)
        self.assertEqual(release.load(config)['fleet_campaign_rollout']['linux']['exact_revision'], revision)
        self.assertEqual(release.load(self.production)['benchmark_gate'], gate)


    def test_mac_walking_promotion_retains_the_exact_winning_native_profile(self):
        revision, base = 'a' * 40, 'b' * 40
        config = release.pool_config(self.home)
        previous = {'enabled': True, 'revision': base[:8], 'exact_revision': base}
        release.save(config, {'fleet_campaign_rollout': {'mac': previous}})
        jar = self.work / 'baritone.jar'
        jar.write_bytes(b'candidate route library')
        digest = release.sha(jar)
        private = self.home / 'bench/held-out/mac/roster.json'
        release.save(private, {'version': 1})
        private.parent.chmod(0o700)
        private.chmod(0o600)
        gate = {'version': 1, 'verdict': 'PASS', 'base': base, 'candidate': revision, 'host': 'mac',
                'scope': ['S1-stone'], 'overfit_suspect': [],
                'walk_driver': {'base': 'rules', 'candidate': 'baritone'},
                'baritone_sha256': {'base': None, 'candidate': digest}, 'bridge_sha256': 'c' * 64,
                'held_out': {'verdict': 'PASS', 'segments': ['S1-stone']},
                'held_out_roster': {'sha256': release.sha(private)}}
        release.save(self.home / 'bench/gates' / f'{revision}.json', gate)
        archive = self.work / 'candidate.zip'
        self.write_java_archive(archive)
        report = self.work / 'canary'
        report.mkdir()
        (report / 'campaign-launch').write_text('walk_driver=baritone\n')
        (report / 'source-build.txt').write_text(f'Revision {revision}\nBaritone 1.17.0 SHA-256 {digest}\n')
        (report / 'game.log').write_text('World loading finished\n')
        (report / 'playtest.log').write_text('[time] Run | policy fleet-hybrid.\n[time] Result | Completed Survival.\n')
        candidate = {'id': 'mac-candidate', 'before_pin': previous, 'revision': revision,
                     'artifact': archive.name, 'sha256': release.sha(archive)}
        with patch.object(release, 'require_main_ancestry'):
            with self.assertRaisesRegex(RuntimeError, 'exact Baritone artifact'):
                release.promote_mac_java(candidate, self.work, self.home, self.production, report)
            self.assertFalse(self.production.exists())
            with patch.object(release.sys, 'platform', 'darwin'), \
                    patch.object(release.subprocess, 'run', wraps=release.subprocess.run) as run:
                release.promote_mac_java(candidate, self.work, self.home, self.production, report, jar)
        clones = [call.args[0] for call in run.call_args_list if call.args[0][:2] == ['/bin/cp', '-c']]
        self.assertEqual([command[2] for command in clones], [str(archive)])
        self.assertEqual(release.sha(self.home / 'mac-runtime' / archive.name), candidate['sha256'])
        profile = release.load(config)['fleet_campaign_rollout']['mac']['walking_profile']
        self.assertEqual(profile, {'driver': 'baritone', 'baritone_sha256': digest, 'bridge_sha256': 'c' * 64})
        self.assertEqual(release.sha(self.home / 'mac-runtime' / f'baritone-{digest}.jar'), digest)
        self.assertEqual(release.load(self.production)['benchmark_gate'], gate)


    def test_owner_mac_cutover_installs_the_tested_bridge_in_the_walking_profile(self):
        revision, base = 'a' * 40, 'b' * 40
        previous = {'enabled': True, 'exact_revision': base}
        config = release.pool_config(self.home)
        release.save(config, {'fleet_campaign_rollout': {'mac': previous}})
        baritone = self.work / 'baritone.jar'
        bridge = self.work / 'mc-agent-mcp.jar'
        baritone.write_bytes(b'walking artifact')
        bridge.write_bytes(b'canary bridge')
        archive = self.work / 'candidate.zip'
        self.write_java_archive(archive)
        candidate = {'id': 'mac-candidate', 'before_pin': previous, 'revision': revision,
                     'artifact': archive.name, 'sha256': release.sha(archive)}
        report = self.work / 'canary'
        report.mkdir()
        (report / 'campaign-launch').write_text('walk_driver=baritone\n')
        (report / 'source-build.txt').write_text(
            f'Revision {revision}\nBaritone 1.17.0 SHA-256 {release.sha(baritone)}\n')
        (report / 'game.log').write_text('World loading finished\n')
        (report / 'playtest.log').write_text('[time] Run | policy rules.\n[time] Result | Completed Survival.\n')
        with patch.object(release, 'require_main_ancestry'):
            release.promote_mac_java(candidate, self.work, self.home, self.production, report, baritone,
                                     owner_cutover='Owner approved the canary', native_bridge_jar=bridge)
        expected = release.sha(bridge)
        pin = release.load(config)['fleet_campaign_rollout']['mac']
        self.assertEqual(pin['walking_profile']['bridge_sha256'], expected)
        self.assertEqual(release.load(self.production)['native']['bridge_sha256'], expected)
        self.assertEqual(release.sha(self.home / 'mac-runtime' / f'mc-agent-mcp-{expected}.jar'), expected)

    def test_bedrock_targets_stage_without_java_checks(self):
        for target in release.BEDROCK_TARGETS:
            with self.subTest(target=target):
                work = self.home / target
                work.mkdir()
                revision = 'd' * 40
                self.assertTrue(release.QUEUE_ID.fullmatch(f'{target}-{revision}'))
                candidate = {'revision': revision, 'target': target}
                with patch.object(release, 'git', return_value=b'bedrock-zip-bytes'):
                    release.stage_candidate(candidate, work, self.home, {})
                self.assertEqual(candidate['status'], 'awaiting-native-canary')
                self.assertEqual((work / candidate['artifact']).read_bytes(), b'bedrock-zip-bytes')


if __name__ == '__main__':
    unittest.main()
