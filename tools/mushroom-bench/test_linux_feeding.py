"""Check the pinned Linux runner against the real feeding launch contract."""

import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from linux_client import RUN_DIRECTORY, TASK_ARGS, launch
from linux_job import stage_workspace


class LinuxFeeding(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.source = self.root / 'runtime/rev/source'
        self.job = self.root / 'job'
        self.job.mkdir()
        self.fixture = Path('mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest/java/'
                            'dev/alicon/mushroomyorkie/entity/ExpeditionFeedingClientScenario.java')
        self.profile = Path('tools/playtest-harness/fixtures/java-feeding-isolation.json')
        repo = Path(__file__).resolve().parents[2]
        for path in (self.fixture, self.profile, Path('scripts/run-mushroom-java-survival.sh')):
            (self.source / path).parent.mkdir(parents=True, exist_ok=True)
            (self.source / path).write_bytes((repo / path).read_bytes())
        (self.source / RUN_DIRECTORY).mkdir(parents=True)
        (self.source / RUN_DIRECTORY / 'eula.txt').touch()
        self.manifest = self.root / 'runtime.json'
        self.manifest.write_text(json.dumps(dict(java='java', bridge='jar', baritone='baritone',
                                                 jvm=[], classpath=[], main='main', args=[])))
        self.args = [*TASK_ARGS, '-Pyorkie_expedition_agent_jar=jar',
                     '--init-script', 'scripts/mushroom-feeding-config.init.gradle',
                     '-Pyorkie_expedition_baritone_jar=baritone', '-Pyorkie_expedition_baritone_bridge_port=2345']
        self.env = dict(MUSHROOM_EXPEDITION_STAGE='feeding', MUSHROOM_LINUX_HEAP_MIB='1792',
                        MUSHROOM_EXPEDITION_STATUS=str(self.job / 'status'),
                        MUSHROOM_EXPEDITION_BRIDGE_PORT='1234', MUSHROOM_EXPEDITION_BARITONE_PORT='2345')

    def test_workspace_includes_pinned_fixture(self):
        work, _ = stage_workspace(self.root, self.job, 'rev', 'feeding')
        self.assertEqual((work / self.fixture).read_bytes(), (self.source / self.fixture).read_bytes())

    def test_native_profile_is_scoped_and_never_overwrites(self):
        work, _ = stage_workspace(self.root, self.job, 'rev', 'feeding')
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(work)
        config = RUN_DIRECTORY / 'config/mushroom_yorkie.json'
        with patch('os.execve') as execute, patch('os.chdir'):
            with self.assertRaises(ValueError):
                launch(self.manifest, self.args, dict(self.env, MUSHROOM_EXPEDITION_STAGE='stone'))
            launch(self.manifest, self.args, self.env)
            self.assertEqual(config.read_bytes(), self.profile.read_bytes())
            config.write_text('{}')
            with self.assertRaises(ValueError):
                launch(self.manifest, self.args, self.env)
            self.assertEqual(config.read_text(), '{}')
            execute.assert_called_once()
