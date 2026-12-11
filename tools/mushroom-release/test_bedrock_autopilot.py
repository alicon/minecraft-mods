from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import bedrock_autopilot as autopilot
import main_qualification as main
import release


class BedrockAutopilotTests(unittest.TestCase):
    def test_skips_java_only_commits_when_production_pin_exists(self):
        base, rev = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            queue = home / 'releases'
            directory = queue / 'main-qualification' / rev
            directory.mkdir(parents=True)
            release.save(queue / 'production-background-bedrock.json', {'revision': base})

            with (patch.object(main, 'qualified_source', return_value=(rev, directory, {'harness': {}, 'bedrock-smoke': {}})),
                  patch.object(main, 'advancing', return_value=True),
                  patch.object(autopilot, 'changed_files', return_value=['mods/mushroom-the-yorkie/src/main/java/Foo.java']),
                  patch.object(autopilot, 'build_bundle_from_revision') as build):
                result = autopilot.qualify_and_promote(home)

            self.assertIsNone(result)
            build.assert_not_called()

    def test_promotes_background_bedrock_atomically_after_verified_smoke(self):
        base, rev = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            lane = home / 'background-bedrock'
            lane.mkdir(parents=True)
            release.save(lane / 'config.json', {
                'bundle_sha256': '0' * 64,
                'rejoin_revision': 'c' * 40,
                'rejoin_portal': True,
                'linux_gameplay': {'revision': base, 'source_root': str(lane / 'source' / base), 'addon_sha256': '1' * 64},
                'canary': {'candidate': '0' * 64},
            })
            queue = home / 'releases'
            directory = queue / 'main-qualification' / rev
            directory.mkdir(parents=True)
            release.save(queue / 'production-background-bedrock.json', {'revision': base})

            def fake_build(revision, attempt):
                bundle = attempt / 'bundle.zip'
                bundle.write_bytes(b'bundle-bytes-' + revision.encode())
                return bundle, release.sha(bundle), '2' * 64

            def fake_stage(target_lane, revision):
                staged = target_lane / 'source' / revision
                staged.mkdir(parents=True, exist_ok=True)
                return staged

            def fake_smoke(qa_home, revision, bundle_path, bundle_sha, addon_sha, source_root, log_path):
                log_path.write_text('verified smoke\n')
                return {
                    'smoke': 'owner-walk on dads-beast-linux',
                    'case': 'owner-walk', 'seed': 119, 'observed_seconds': 45.2, 'rounds': 5,
                    'log': str(log_path), 'evidence_sha256': release.sha(log_path), 'verified': True,
                }

            def fake_git(*args, **kwargs):
                if args[:1] == ('show',):
                    return b'# runner file\n'
                raise AssertionError(f'Unexpected git call: {args}')

            with (patch.object(main, 'qualified_source', return_value=(rev, directory, {'harness': {}, 'bedrock-smoke': {}})),
                  patch.object(main, 'advancing', return_value=True),
                  patch.object(autopilot, 'changed_files', return_value=['mods/mushroom-the-yorkie/bedrock/behavior_pack/scripts/main.js']),
                  patch.object(autopilot, 'build_bundle_from_revision', side_effect=fake_build),
                  patch.object(autopilot, 'stage_gameplay_tools', side_effect=fake_stage),
                  patch.object(autopilot, 'run_linux_smoke', side_effect=fake_smoke),
                  patch.object(release, 'require_main_ancestry'),
                  patch.object(release, 'git', side_effect=fake_git)):
                receipt = autopilot.qualify_and_promote(home)

            self.assertIsNotNone(receipt)
            self.assertEqual(receipt['revision'], rev)
            self.assertEqual(receipt['previous_pin'], base)
            self.assertEqual(receipt['rejoin_revision'], 'c' * 40)

            cfg = release.load(lane / 'config.json')
            self.assertEqual(cfg['linux_gameplay']['revision'], rev)
            self.assertEqual(cfg['linux_gameplay']['addon_sha256'], '2' * 64)
            self.assertEqual(cfg['rejoin_revision'], 'c' * 40)
            self.assertTrue(cfg['rejoin_portal'])
            self.assertNotIn('canary', cfg)
            self.assertTrue((lane / f"bundle-{cfg['bundle_sha256']}.zip").is_file())
            for name in autopilot.RUNNER_FILES:
                self.assertEqual((lane / name).read_bytes(), b'# runner file\n')

            prod = release.load(queue / 'production-background-bedrock.json')
            self.assertEqual(prod['revision'], rev)
            self.assertTrue(prod['native']['verified'])
            self.assertEqual(release.load(queue / f'background-bedrock-{rev}/release.json')['status'], 'live')
            self.assertEqual(release.load(directory / 'background-bedrock.json')['state'], 'qualified')

    def test_failed_smoke_preserves_live_pin_and_backs_off(self):
        base, rev = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            lane = home / 'background-bedrock'
            lane.mkdir(parents=True)
            original = {
                'bundle_sha256': '0' * 64,
                'linux_gameplay': {'revision': base, 'source_root': str(lane / 'source' / base), 'addon_sha256': '1' * 64},
            }
            release.save(lane / 'config.json', original)
            queue = home / 'releases'
            directory = queue / 'main-qualification' / rev
            directory.mkdir(parents=True)
            release.save(queue / 'production-background-bedrock.json', {'revision': base})

            def fake_build(revision, attempt):
                bundle = attempt / 'bundle.zip'
                bundle.write_bytes(b'bad-bundle')
                return bundle, release.sha(bundle), '3' * 64

            with (patch.object(main, 'qualified_source', return_value=(rev, directory, {'harness': {}, 'bedrock-smoke': {}})),
                  patch.object(main, 'advancing', return_value=True),
                  patch.object(autopilot, 'changed_files', return_value=['tools/mushroom-qa/background-bedrock/runner.py']),
                  patch.object(autopilot, 'build_bundle_from_revision', side_effect=fake_build),
                  patch.object(autopilot, 'stage_gameplay_tools', return_value=lane / 'source' / rev),
                  patch.object(autopilot, 'run_linux_smoke', side_effect=RuntimeError('smoke failed'))):
                result = autopilot.qualify_and_promote(home)

            self.assertIsNone(result)
            self.assertEqual(release.load(lane / 'config.json'), original)
            self.assertEqual(release.load(queue / 'production-background-bedrock.json')['revision'], base)
            state = release.load(directory / 'background-bedrock.json')
            self.assertEqual(state['state'], 'retrying')
            self.assertEqual(state['attempts'], 1)

    def test_application_pause_and_operator_pause_prevent_promotion(self):
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            (home / 'meta-supervisor').mkdir()
            (home / 'meta-supervisor/application-paused').touch()
            with patch.object(main, 'qualified_source') as query:
                self.assertIsNone(autopilot.qualify_and_promote(home))
            query.assert_not_called()

            (home / 'meta-supervisor/application-paused').unlink()
            lane = home / 'background-bedrock'
            lane.mkdir()
            (lane / 'paused').write_text('operator-pause\n')
            with patch.object(main, 'qualified_source') as query:
                self.assertIsNone(autopilot.qualify_and_promote(home))
            query.assert_not_called()

            # Steward pause should NOT block promoting a fresh build.
            (lane / 'paused').write_text('mushroom-qa-steward\n')
            self.assertFalse(autopilot.operator_paused(lane))


if __name__ == '__main__':
    unittest.main()
