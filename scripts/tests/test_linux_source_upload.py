"""Linux source staging through the Mac coordinator and native preparer entry points."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch
import zipfile

BENCH = Path(__file__).resolve().parents[2] / 'tools/mushroom-bench'
sys.path.insert(0, str(BENCH))
from gate_runtime import prepare_linux_revisions

REVISION = 'a' * 40


class SourceUploadTests(unittest.TestCase):
    def test_runtime_miss_streams_canonical_snapshot_and_hit_skips_transfer(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            archive = home / 'canonical.zip'
            archive.write_bytes(b'pinned bytes')
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            worker = Mock(root=home / 'remote/bench', runner=BENCH / 'linux_job.py')
            manifest = dict(bridge='bridge.jar', bridge_sha256='bridge digest', node='node', node_sha256='node digest')
            installed = dict(archive_sha256=digest, bridge_sha256=manifest['bridge_sha256'])
            worker.worker.side_effect = [{}, installed, installed]
            transfers = []

            def command(*args, stdin=None, **kwargs):
                if args[0] == 'cat':
                    return json.dumps(manifest)
                if args[0] == 'sha256sum':
                    return digest.encode()
                if stdin is not None:
                    transfers.append((args, stdin.read()))

            worker.command.side_effect = command
            with patch('gate_runtime.read_json', return_value={'linux_benchmark': {}}), \
                    patch('gate_runtime.LinuxBenchmark', return_value=worker), \
                    patch('gate_runtime.snapshot', return_value=(archive, digest)):
                for _ in range(2):
                    prepare_linux_revisions(home, REVISION, [REVISION])
            self.assertEqual(len(transfers), 1)
            args, data = transfers[0]
            self.assertEqual(args[args.index('--archive') + 1], '-')
            self.assertEqual(data, archive.read_bytes())


@unittest.skipUnless(sys.platform.startswith('linux'), 'native Linux preparation')
class NativeUploadTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.bench = root / 'bench'
        self.bench.mkdir()
        self.bridge = root / 'bridge.jar'
        self.bridge.write_bytes(b'bridge')
        self.node = root / 'node'
        self.node.write_text('#!/bin/sh\nexit 0\n')
        self.node.chmod(0o755)
        self.archive = root / 'canonical.zip'
        with zipfile.ZipFile(self.archive, 'w') as archive:
            archive.writestr('scripts/run-mushroom-java-survival.sh', f"expedition_archive_revision='{REVISION}'")
            archive.writestr('gradlew', '#!/bin/sh\necho \'{"bridge":"' + str(self.bridge) +
                             '","jvm":["-Dmushroom.expedition.survivalTest=true"],"classpath":[]}\' '
                             '> "$MUSHROOM_LINUX_RUNTIME_MANIFEST"\n')
        self.inputs = {}
        for relative in ('qa-bootstrap/selection-snapshots/' + REVISION + '-' + 'b' * 64 + '.zip',
                         'qa-bootstrap/selection-snapshots/tmp-upload', 'qa-bootstrap/selection-snapshots/bridge.jar',
                         'bench/fixtures/keep', 'bench/jobs/active/reports/keep', 'bench/runtime/old/runtime.json'):
            path = root / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(relative.encode())
            self.inputs[path] = path.read_bytes()
        self.inputs[self.archive] = self.archive.read_bytes()
        self.cache = root / 'qa-bootstrap/selection-snapshots'
        (self.cache / 'canonical-link.zip').symlink_to(self.archive)
        self.cache_names = set(self.cache.iterdir())
        self.digest = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        self.args = [sys.executable, '-B', str(BENCH / 'linux_prepare.py'), str(self.bench), '--revision', REVISION,
                     '--archive', '-', '--archive-sha256', self.digest, '--bridge', str(self.bridge),
                     '--bridge-sha256', hashlib.sha256(self.bridge.read_bytes()).hexdigest(), '--node', str(self.node),
                     '--node-sha256', hashlib.sha256(self.node.read_bytes()).hexdigest()]

    def assert_inputs_preserved(self):
        self.assertEqual(set(self.cache.iterdir()), self.cache_names)
        for path, expected in self.inputs.items():
            self.assertEqual(path.read_bytes(), expected)

    def wait_for_private_upload(self, proc):
        # Hold the sender mid-transfer until the real receiver owns an unlinked file on the bench volume.
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and proc.poll() is None:
            for fd in Path(f'/proc/{proc.pid}/fd').glob('*'):
                try:
                    if fd.readlink().parent == self.bench and fd.stat().st_nlink == 0:
                        return
                except FileNotFoundError:
                    pass
            time.sleep(0.01)
        self.fail('Receiver never opened a private archive')

    def test_overlapping_transfers_prepare_the_same_revision(self):
        payload = self.archive.read_bytes()
        with subprocess.Popen(self.args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as first:
            first.stdin.write(payload[:16])
            first.stdin.flush()
            self.wait_for_private_upload(first)
            second = subprocess.run(self.args, input=payload, capture_output=True, timeout=15)
            self.assertEqual(second.returncode, 0, second.stderr)
            _, error = first.communicate(payload[16:], timeout=15)
            self.assertEqual(first.returncode, 0, error)
        final = self.bench / 'runtime' / REVISION / 'runtime.json'
        self.assertEqual(json.loads(final.read_text())['archive_sha256'], self.digest)
        self.assert_inputs_preserved()

    def test_truncation_process_exit_and_retry(self):
        with subprocess.Popen(self.args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
            proc.stdin.write(b'incomplete')
            proc.stdin.flush()
            self.wait_for_private_upload(proc)
            proc.kill()
            proc.communicate(timeout=15)
        invalid = subprocess.run(self.args, input=b'truncated', capture_output=True, timeout=15)
        self.assertNotEqual(invalid.returncode, 0)
        self.assertIn(b'digest check', invalid.stderr)
        self.assertEqual({p.name for p in self.bench.iterdir()}, {'fixtures', 'jobs', 'runtime'})
        final = self.bench / 'runtime' / REVISION / 'runtime.json'
        self.assertFalse(final.exists())
        subprocess.run(self.args, input=self.archive.read_bytes(), check=True, capture_output=True, timeout=15)
        self.assertTrue(final.is_file())
        self.assert_inputs_preserved()

    def test_existing_path_based_controller(self):
        self.args[self.args.index('--archive') + 1] = str(self.archive)
        subprocess.run(self.args, check=True, capture_output=True, timeout=15)
        self.assert_inputs_preserved()
