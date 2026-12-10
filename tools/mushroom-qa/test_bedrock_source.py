import hashlib
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

from bedrock_source import HELPER, SWITCH_BENCH_HELPERS, stamp_switch, verified_revision, write_manifest


class BedrockSourceTest(unittest.TestCase):
    def test_standalone_switch_attests_the_vendored_bench_dependencies(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            revision = 'a' * 40
            paths = {
                name: f'tools/playtest-harness/switch/{name}'
                for name in ('lane_supervisor.py', 'switch_rig.py', 'retail_pair.py', 'retail_windows.ps1')
            }
            paths.update({name: f'tools/mushroom-bench/{name}' for name in SWITCH_BENCH_HELPERS})
            for name, source in paths.items():
                (root / name).write_bytes(source.encode())
            allowed = {*paths.values(), HELPER}

            def exact_bytes(repo, sha, source):
                self.assertEqual((repo, sha), (root, revision))
                self.assertIn(source, allowed)
                return source.encode()

            with patch('bedrock_source.git_bytes', side_effect=exact_bytes):
                stamp_switch(root, root, revision)
            self.assertEqual(verified_revision(root, 'lane_supervisor.py'), revision)
            (root / 'idle_score.py').write_text('local change')
            self.assertIsNone(verified_revision(root, 'lane_supervisor.py'))

    def test_only_the_current_complete_source_can_attest_its_revision(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sources = {'lane_supervisor.py': b'official runner', 'retail_pair.py': b'exact driver',
                       'bedrock_source.py': b'receipt helper'}
            for name, content in sources.items():
                (root / name).write_bytes(content)
            revision = 'a' * 40
            self.assertIsNone(verified_revision(root, 'lane_supervisor.py'))
            write_manifest(root, revision, {name: hashlib.sha256(body).hexdigest() for name, body in sources.items()})
            self.assertEqual(verified_revision(root, 'lane_supervisor.py'), revision)
            (root / 'retail_pair.py').write_bytes(b'hot patch')
            self.assertIsNone(verified_revision(root, 'lane_supervisor.py'))
