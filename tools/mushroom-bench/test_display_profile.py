import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from display_profile import AUTHOR, CHAT_LAUNCH, LIFECYCLE, PROJECTOR, SCENARIO, WORLD_VARIETY, checkout_blobs, display_runtime
from fixture_adapters import LEGACY_ADAPTERS, git
from java_information import HUD_SOURCE
from results import record_hud_condition
from verify_launch_frames import PNG, PNG_END, check_frame, native_report


REPO = Path(__file__).resolve().parents[2]


class ThoughtDisplayTests(unittest.TestCase):
    def test_exact_legacy_runtime_adds_only_the_shared_display_and_hook(self):
        for host in ('mac', 'windows'):
            with self.subTest(host=host):
                revision = LEGACY_ADAPTERS[host][0]
                try:
                    git(REPO, 'cat-file', '-e', revision + '^{commit}')
                except ValueError:
                    self.skipTest('Legacy production objects are not included in this checkout')
                runtime = display_runtime(REPO, revision)
                self.assertEqual(git(REPO, 'rev-parse', runtime + '^'), revision)
                self.assertIn(set(git(REPO, 'diff', '--name-only', revision, runtime).splitlines()), (
                    {HUD_SOURCE, PROJECTOR, WORLD_VARIETY, SCENARIO}, {HUD_SOURCE, PROJECTOR, WORLD_VARIETY, SCENARIO, LIFECYCLE},
                ))
                for path, digest in checkout_blobs(REPO).items():
                    self.assertEqual(git(REPO, 'rev-parse', f'{runtime}:{path}'), digest)
                scenario = git(REPO, 'show', f'{runtime}:{SCENARIO}')
                self.assertIn('live-view-enabled', scenario)
                self.assertIn('campaignCheckpoints == null && "ready".equals(result)', scenario)
                self.assertEqual(display_runtime(REPO, runtime), runtime)

    def test_candidate_display_code_survives_the_gate_runtime(self):
        with TemporaryDirectory() as scratch:
            repo = Path(scratch)
            git(repo, 'init', '--quiet')
            lifecycle = repo / LIFECYCLE
            lifecycle.parent.mkdir(parents=True)
            (repo / SCENARIO).write_text('class ExpeditionSurvivalClientGameTest {}\n')
            lifecycle.write_text(
                'class ExpeditionClientLifecycle {\n'
                '\tstatic void configureClient() {\n'
                '\t\t\tclient.options.framerateLimit().set(framerate);\n'
                '\t}\n}\n'
            )
            for path in (HUD_SOURCE, PROJECTOR, WORLD_VARIETY):
                file = repo / path
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text((REPO / path).read_text())
            git(repo, 'add', '.')
            env = {**os.environ, **AUTHOR}
            git(repo, 'commit', '-qm', 'Launcher and fallback HUD', env=env)
            for path in (HUD_SOURCE, PROJECTOR):
                with (repo / path).open('a', encoding='utf-8') as output:
                    output.write('// Candidate gameplay feedback\n')
            git(repo, 'commit', '-qam', 'Candidate HUD bet', env=env)
            candidate = git(repo, 'rev-parse', 'HEAD')
            edited = {path: git(repo, 'rev-parse', f'{candidate}:{path}') for path in (HUD_SOURCE, PROJECTOR)}
            git(repo, 'update-ref', 'HEAD', f'{candidate}^', candidate)
            runtime = display_runtime(repo, candidate)
            self.assertEqual(git(repo, 'rev-parse', f'{runtime}^'), candidate)
            for path, blob in edited.items():
                self.assertEqual(git(repo, 'rev-parse', f'{runtime}:{path}'), blob)
            self.assertEqual(display_runtime(repo, runtime), runtime)

    def test_old_staged_arms_enable_chat_without_changing_gameplay_files(self):
        revision = LEGACY_ADAPTERS['mac'][0]
        try:
            git(REPO, 'cat-file', '-e', revision + '^{commit}')
        except ValueError:
            self.skipTest('Legacy production objects are not included in this checkout')
        runtime = display_runtime(REPO, revision, hud=False, chat=True)
        changed = set(git(REPO, 'diff', '--no-renames', '--name-only', revision, runtime).splitlines())
        self.assertEqual(changed, set(CHAT_LAUNCH))
        for path, replacements in CHAT_LAUNCH.items():
            code = git(REPO, 'show', f'{runtime}:{path}')
            for before, after in replacements:
                self.assertNotIn(before, code)
                if after:
                    self.assertIn(after, code)
        self.assertEqual(display_runtime(REPO, runtime, hud=False, chat=True), runtime)

    def test_a_hud_run_requires_matching_native_evidence(self):
        with TemporaryDirectory() as scratch:
            report = Path(scratch)
            result = {'report': str(report), 'outcome': 'pass'}
            self.assertEqual(record_hud_condition(result, True)['outcome'], 'fail-harness')
            (report / 'game.log').write_text('[INFO]: Expedition debug HUD setting: on\n')
            self.assertTrue(record_hud_condition(result, True)['hud_debug'])
            self.assertEqual(record_hud_condition(result, False)['outcome'], 'fail-harness')

    def test_launcher_frame_witness_requires_a_complete_reply_and_no_scored_watcher(self):
        with TemporaryDirectory() as scratch:
            job = Path(scratch)
            report = job / 'reports' / 'expedition-survival.smoke'
            report.mkdir(parents=True)
            self.assertEqual(native_report(job, job), report)
            revision = 'f' * 40
            (report / 'source-build.txt').write_text(f'Revision {revision}\n')
            (report / 'live-view-enabled').touch()
            (report / 'watcher-disabled').touch()
            frames = report / 'progress-screenshots'
            frames.mkdir()
            png = frames / '00-launcher-frame-smoke.png'
            png.write_bytes(PNG)
            with self.assertRaisesRegex(ValueError, 'complete PNG'):
                check_frame(report, 'gate', revision, None)
            png.write_bytes(PNG + PNG_END)
            request = report / 'campaign-progress-view'
            request.touch()
            with self.assertRaisesRegex(ValueError, 'request pending'):
                check_frame(report, 'gate', revision, None)
            request.unlink()
            check_frame(report, 'gate', revision, None)
            (report / 'bridge.json').touch()
            with self.assertRaisesRegex(ValueError, 'watcher disabled'):
                check_frame(report, 'gate', revision, None)
