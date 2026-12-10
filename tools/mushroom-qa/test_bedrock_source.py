import hashlib
import tempfile
from pathlib import Path
import unittest

from bedrock_source import verified_revision, write_manifest


class BedrockSourceTest(unittest.TestCase):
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
