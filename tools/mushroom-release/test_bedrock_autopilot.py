from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import bedrock_autopilot as autopilot
import main_qualification as main
import release


class BedrockAutopilotTests(unittest.TestCase):
    def test_automatic_rejoin_archive_has_all_fixtures_and_tracks_changes(self):
        from fnmatch import fnmatch
        for name in ('guest', 'owner-portal', 'carry'):
            path = f'scripts/fixtures/mushroom-bedrock-{name}-rejoin.js'
            self.assertTrue(autopilot.matches_paths([path], autopilot.REJOIN_PATHS))
            self.assertTrue(any(fnmatch(path, pattern) for pattern in autopilot.REJOIN_FILES))

    def test_changed_client_can_build_from_lane_toolchain_without_shell_path(self):
        with tempfile.TemporaryDirectory() as scratch, patch.object(autopilot.shutil, 'which', return_value=None):
            lane = Path(scratch)
            binary = lane / 'go/bin/go'
            self.assertIsNone(autopilot.go_tool(lane))
            binary.parent.mkdir(parents=True)
            binary.touch(mode=0o700)
            self.assertEqual(str(binary), autopilot.go_tool(lane))

    def test_explicit_mac_release_uses_its_production_pin_and_only_ships_mac(self):
        base, revision = 'a' * 40, 'b' * 40
        checks = {'harness': {}, 'bedrock-smoke': {}}
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            queue = home / 'releases'
            release.save(queue / 'production-mac-bedrock.json', {'revision': base})
            release.save(queue / 'production-switch-bedrock.json', {'revision': 'c' * 40})
            changed = ['tools/mushroom-qa/mac-bedrock/ocr.py']
            with (patch.object(main, 'qualified_source', return_value=(revision, queue, checks)) as qualify,
                  patch.object(autopilot, 'changed_files', return_value=changed),
                  patch.object(autopilot, 'promote_mac_bedrock') as mac,
                  patch.object(autopilot, 'promote_switch_bedrock') as switch):
                autopilot.main_cli(['--qa-home', str(home), '--target', 'mac-bedrock', '--revision', revision])
            qualify.assert_called_once_with(home, queue, {base}, revision, checks=main.BEDROCK_CHECKS)
            mac.assert_called_once_with(home, revision, changed, checks, force=False)
            switch.assert_not_called()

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

    def test_smoke_uses_staged_benchmark_even_after_loading_an_older_promotion_gate(self):
        # Production already has results and the pool cached when staging a new worker.
        installed_results = sys.modules['results']
        installed_pool = sys.modules['pool_supervisor']
        modules = autopilot.load_background_modules()
        gameplay = modules[1]
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            bench = home / 'tools/mushroom-bench'
            pool = home / 'tools/mushroom-pool'
            bench.mkdir(parents=True)
            pool.mkdir()
            (bench / 'results.py').write_text('staged_result = "new"\n')
            (pool / 'pool_supervisor.py').write_text('staged_pool = "pool"\n')
            (bench / 'bench_mix.py').write_text('from contextlib import nullcontext as request_work\n')
            (bench / 'worker.py').write_text(
                'from results import staged_result\n'
                'from pool_supervisor import staged_pool\n'
                'def admit_workers(*args, **kwargs): pass\n'
            )
            before_path = list(sys.path)
            before_modules = {name: sys.modules.get(name) for name in ('worker', 'bench_mix')}
            def stop_before_ssh(*args):
                self.assertEqual(sys.modules['results'].staged_result, 'new')
                self.assertEqual(sys.modules['pool_supervisor'].staged_pool, 'pool')
                self.assertEqual(Path(sys.modules['worker'].__file__).parent, bench)
                raise gameplay.CapacityUnavailable('no seat')

            with (patch.object(autopilot, 'load_background_modules', return_value=modules),
                  patch.object(gameplay.rejoin, 'linux_worker', side_effect=stop_before_ssh)):
                with self.assertRaisesRegex(gameplay.CapacityUnavailable, 'no seat'):
                    autopilot.run_linux_smoke(home, 'b'*40, home / 'bundle', 'c'*64, 'd'*64, home, home / 'log')
            self.assertEqual(sys.path, before_path)
            self.assertIs(sys.modules['results'], installed_results)
            self.assertIs(sys.modules['pool_supervisor'], installed_pool)
            for name, module in before_modules.items():
                self.assertIs(sys.modules.get(name), module)

    def test_busy_linux_worker_retries_without_spending_a_native_attempt(self):
        base, rev = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            lane = home / 'background-bedrock'
            lane.mkdir()
            queue = home / 'releases'
            directory = queue / 'main-qualification' / rev
            directory.mkdir(parents=True)
            pin = queue / 'production-background-bedrock.json'
            release.save(pin, {'revision': base})
            state = directory / 'background-bedrock.json'
            release.save(state, {'base': base, 'revision': rev, 'attempts': 1, 'state': 'retrying'})
            modules = autopilot.load_background_modules()
            gameplay = modules[1]
            busy = gameplay.CapacityUnavailable('No reserved Linux seat')
            with (patch.object(main, 'qualified_source', return_value=(rev, directory, {})),
                  patch.object(main, 'advancing', return_value=True),
                  patch.object(autopilot, 'changed_files', return_value=['tools/mushroom-qa/background-bedrock/runner.py']),
                  patch.object(autopilot, 'build_bundle_from_revision', return_value=(home / 'bundle.zip', '3'*64, '4'*64)),
                  patch.object(autopilot, 'stage_gameplay_tools', return_value=lane),
                  patch.object(autopilot, 'load_background_modules', return_value=modules),
                  patch.object(gameplay, 'run_linux', side_effect=busy) as run,
                  patch.object(autopilot.time, 'time', return_value=1000)):
                self.assertIsNone(autopilot.qualify_and_promote(home))
                self.assertIsNone(autopilot.qualify_and_promote(home))
            run.assert_called_once()
            self.assertEqual(release.load(pin), {'revision': base})
            status = release.load(state)
            self.assertEqual((status['state'], status['attempts'], status['retry_at']),
                             ('retrying', 1, 1000 + busy.retry_seconds))
            self.assertEqual(status['error'], str(busy))
            self.assertEqual(release.load(home / 'release-autopilot/bedrock-promote-status.json')['phase'], 'retrying')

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

    def test_refresh_mcworld_addon_updates_packs_manifest_versions_and_probe(self):
        import io
        import json
        from zipfile import ZipFile

        def make_mcpack(uuid, version, kind, extra_file):
            buf = io.BytesIO()
            with ZipFile(buf, 'w') as z:
                z.writestr('manifest.json', json.dumps({
                    'header': {'uuid': uuid, 'version': version},
                    'modules': [{'type': kind}],
                }))
                z.writestr(extra_file[0], extra_file[1])
            return buf.getvalue()

        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            mcworld = root / 'fixture.mcworld'
            with ZipFile(mcworld, 'w') as z:
                z.writestr('db/CURRENT', b'MANIFEST-000001\n')
                z.writestr('levelname.txt', b'Mushroom QA')
                z.writestr('world_behavior_packs.json', json.dumps([
                    {'pack_id': 'beh-uuid', 'version': [0, 1, 10]},
                    {'pack_id': 'probe-uuid', 'version': [1, 0, 0]},
                ]))
                z.writestr('world_resource_packs.json', json.dumps([
                    {'pack_id': 'res-uuid', 'version': [0, 1, 10]},
                ]))
                z.writestr('behavior_packs/mushroom_the_yorkie/scripts/old.js', b'old')
                z.writestr('resource_packs/mushroom_the_yorkie/old.txt', b'old')
                z.writestr('behavior_packs/bedrock_smoke_test/scripts/probe.js', b'old-probe')

            addon = root / 'mushroom.mcaddon'
            with ZipFile(addon, 'w') as z:
                z.writestr('mushroom-data.mcpack', make_mcpack('beh-uuid', [0, 1, 16], 'data', ('scripts/new.js', b'new')))
                z.writestr('mushroom-res.mcpack', make_mcpack('res-uuid', [0, 1, 16], 'resources', ('new.txt', b'new')))

            out = root / 'updated.mcworld'
            digest = autopilot.refresh_mcworld_addon(mcworld, addon, out, probe_script=b'new-probe')
            self.assertEqual(digest, release.sha(out))
            with ZipFile(out) as z:
                names = set(z.namelist())
                self.assertIn('db/CURRENT', names)
                self.assertIn('behavior_packs/mushroom_the_yorkie/scripts/new.js', names)
                self.assertNotIn('behavior_packs/mushroom_the_yorkie/scripts/old.js', names)
                self.assertIn('resource_packs/mushroom_the_yorkie/new.txt', names)
                self.assertEqual(z.read('behavior_packs/bedrock_smoke_test/scripts/probe.js'), b'new-probe')
                beh_links = json.loads(z.read('world_behavior_packs.json'))
                self.assertEqual(beh_links[0]['version'], [0, 1, 16])
                self.assertEqual(beh_links[1]['version'], [1, 0, 0])
                res_links = json.loads(z.read('world_resource_packs.json'))
                self.assertEqual(res_links[0]['version'], [0, 1, 16])

    def test_runner_only_promotions_keep_the_installed_pack_and_world_hashes(self):
        old, new = 'b' * 40, 'c' * 40
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            switch, mac = home / 'switch-supervisor', home / 'mac-bedrock'
            (switch / 'source').mkdir(parents=True)
            (switch / 'addons').mkdir()
            mac.mkdir()
            addon = home / 'pack.mcaddon'
            addon.write_bytes(b'pack on main')
            digest = release.sha(addon)
            installed = switch / 'addons' / f'mushroom-{digest}.mcaddon'
            installed.write_bytes(addon.read_bytes())
            release.save(switch / 'config.json', {'scenarios': [
                {'lan': {'addon_sha256': digest, 'candidate': {'addon_sha256': 'd' * 64}}}]})
            release.save(home / 'releases/production-switch-bedrock.json', {'revision': old, 'addon_sha256': None})
            world = mac / 'base.mcworld'
            world.write_bytes(b'base world')
            release.save(mac / 'config.json', dict(fixture=str(world), fixture_sha256=release.sha(world)))
            release.save(home / 'releases/production-mac-bedrock.json', dict(
                revision=old, addon_sha256=digest, fixtures={'fixture': release.sha(world)}))

            def fake_git(*args, **kwargs):
                if args[0] == 'ls-tree':
                    return 'tools/playtest-harness/switch/lane_supervisor.py\n'
                if args[0] == 'show':
                    return b'pass\n'
                raise AssertionError(args)

            with (patch.object(release, 'require_main_ancestry'), patch.object(release, 'git', side_effect=fake_git),
                  patch.object(main, 'advancing', return_value=True),
                  patch.object(autopilot, 'build_addon_from_revision', return_value=(addon, digest))):
                sw = autopilot.promote_switch_bedrock(home, new, ['tools/playtest-harness/switch/lane_lan.py'], {})
                desktop = autopilot.promote_mac_bedrock(home, new, ['tools/mushroom-qa/mac-bedrock/runner.py'], {})
            self.assertEqual(sw['addon_sha256'], release.sha(installed))
            lan = release.load(switch / 'config.json')['scenarios'][0]['lan']
            self.assertEqual(lan['candidate']['addon_sha256'], 'd' * 64)
            self.assertEqual(desktop['addon_sha256'], digest)
            self.assertEqual(desktop['fixtures'], {'fixture': release.sha(world)})

    def test_promote_mac_and_switch_bedrock_stamp_sources_and_preserve_switch_pause(self):
        base, rev = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            mac = home / 'mac-bedrock'
            mac.mkdir()
            release.save(mac / 'config.json', {'fixture': str(mac / 'missing.mcworld'), 'scenario_fixtures': {}})
            release.save(mac / 'bench-source.json', {'revision': base, 'files': {}})

            switch = home / 'switch-supervisor'
            (switch / 'source').mkdir(parents=True)
            (switch / 'paused').write_text('Operator paused\n')
            release.save(switch / 'config.json', {
                'scenarios': [{'id': 'causeway', 'lan': {'addon_sha256': '0' * 64}}]
            })

            def fake_git(*args, **kwargs):
                if args[:2] == ('ls-tree', '--name-only'):
                    return 'tools/playtest-harness/switch/lane_supervisor.py\ntools/playtest-harness/switch/retail_windows.ps1\n'
                if args[:1] == ('show',):
                    return f'# {args[1]}\n'.encode()
                raise AssertionError(f'Unexpected git call: {args}')

            def fake_addon(revision, tmp):
                path = tmp / 'mushroom.mcaddon'
                path.write_bytes(b'addon-' + revision.encode())
                return path, release.sha(path)

            with (patch.object(release, 'require_main_ancestry'),
                  patch.object(release, 'git', side_effect=fake_git),
                  patch.object(main, 'advancing', return_value=True),
                  patch.object(autopilot, 'build_addon_from_revision', side_effect=fake_addon)):
                mac_rec = autopilot.promote_mac_bedrock(home, rev, ['tools/mushroom-qa/mac-bedrock/runner.py'], {})
                sw_rec = autopilot.promote_switch_bedrock(home, rev, ['mods/mushroom-the-yorkie/bedrock/x'], {})

            self.assertEqual(mac_rec['revision'], rev)
            self.assertEqual(release.load(mac / 'bench-source.json')['revision'], rev)
            self.assertEqual(release.load(home / 'releases/production-mac-bedrock.json')['revision'], rev)

            self.assertEqual(sw_rec['revision'], rev)
            self.assertTrue(sw_rec['paused_preserved'])
            self.assertEqual((switch / 'paused').read_text(), 'Operator paused\n')
            self.assertEqual(release.load(switch / 'source/bench-source.json')['revision'], rev)
            self.assertEqual(
                release.load(switch / 'config.json')['scenarios'][0]['lan']['addon_sha256'],
                sw_rec['addon_sha256'],
            )


class BedrockAutopilotStageHeartbeatTests(unittest.TestCase):
    def test_publish_stage_writes_bedrock_status_atomically(self):
        import json
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            ok = autopilot.publish_stage(home, 'linux-smoke', revision='b' * 40, step='owner-walk')
            self.assertTrue(ok)
            data = json.loads((home / 'release-autopilot/bedrock-promote-status.json').read_text())
            self.assertEqual(data['mode'], 'bedrock-promote')
            self.assertEqual(data['target'], autopilot.TARGET)
            self.assertEqual(data['phase'], 'linux-smoke')
            self.assertEqual(data['step'], 'owner-walk')
            self.assertTrue(data['updated_at'].endswith('Z'))


class BedrockPromotionGatePolicyTests(unittest.TestCase):
    def test_agent_change_origin_requires_verified_bedrock_rung_gate(self):
        base, rev = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            switch = home / 'switch-supervisor'
            (switch / 'source').mkdir(parents=True)
            release.save(switch / 'config.json', {'scenarios': []})
            release.save(home / 'releases/production-switch-bedrock.json', {'revision': base})

            with (patch.object(release, 'require_main_ancestry'),
                  patch.object(main, 'advancing', return_value=True)):
                with self.assertRaisesRegex(RuntimeError, 'rung gate receipt'):
                    autopilot.promote_switch_bedrock(
                        home, rev, ['mods/mushroom-the-yorkie/bedrock/x'], {}, change_origin='agent',
                    )

            gate_receipt = {
                'version': 1,
                'scope': 'bedrock',
                'path': 'rung-gate',
                'change_origin': 'agent',
                'platform': 'switch',
                'base': base,
                'candidate': rev,
                'verdict': 'PASS',
                'reason': 'Declared improvement measured',
            }
            autopilot.bedrock_gate.write_gate_receipt(home, gate_receipt)

            def fake_git(*args, **kwargs):
                if args[:2] == ('ls-tree', '--name-only'):
                    return 'tools/playtest-harness/switch/lane_supervisor.py\n'
                if args[:1] == ('show',):
                    return f'# {args[1]}\n'.encode()
                raise AssertionError(f'Unexpected git call: {args}')

            def fake_addon(revision, scratch):
                path = scratch / 'mushroom.mcaddon'
                path.write_bytes(b'addon-' + revision.encode())
                return path, release.sha(path)

            with (patch.object(release, 'require_main_ancestry'),
                  patch.object(release, 'git', side_effect=fake_git),
                  patch.object(main, 'advancing', return_value=True),
                  patch.object(autopilot, 'build_addon_from_revision', side_effect=fake_addon)):
                receipt = autopilot.promote_switch_bedrock(
                    home, rev, ['mods/mushroom-the-yorkie/bedrock/x'], {}, change_origin='agent',
                )
            self.assertEqual(receipt['revision'], rev)
            self.assertEqual(receipt['change_origin'], 'agent')
            self.assertEqual(receipt['gate']['path'], 'rung-gate')
            self.assertEqual(receipt['gate']['verdict'], 'PASS')


if __name__ == '__main__':
    unittest.main()
