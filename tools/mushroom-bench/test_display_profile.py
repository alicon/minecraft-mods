from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from display_profile import LIFECYCLE, PROJECTOR, SCENARIO, checkout_blobs, display_runtime
from fixture_adapters import LEGACY_ADAPTERS, git
from java_information import HUD_SOURCE
from results import record_hud_condition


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
                    {HUD_SOURCE, PROJECTOR, SCENARIO}, {HUD_SOURCE, PROJECTOR, LIFECYCLE},
                ))
                for path, digest in checkout_blobs(REPO).items():
                    self.assertEqual(git(REPO, 'rev-parse', f'{runtime}:{path}'), digest)
                self.assertEqual(display_runtime(REPO, runtime), runtime)

    def test_a_hud_run_requires_matching_native_evidence(self):
        with TemporaryDirectory() as scratch:
            report = Path(scratch)
            result = {'report': str(report), 'outcome': 'pass'}
            self.assertEqual(record_hud_condition(result, True)['outcome'], 'fail-harness')
            (report / 'game.log').write_text('[INFO]: Expedition debug HUD setting: on\n')
            self.assertTrue(record_hud_condition(result, True)['hud_debug'])
            self.assertEqual(record_hud_condition(result, False)['outcome'], 'fail-harness')
