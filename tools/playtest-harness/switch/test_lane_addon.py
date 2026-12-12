from contextlib import contextmanager, redirect_stdout
from hashlib import sha256
from io import BytesIO, StringIO
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from zipfile import ZipFile

from lane_addon import MARKER, install_copy, pack_bytes
from lane_lan import Blocked, ServiceNotReady, lan


def archive(files):
    raw = BytesIO()
    with ZipFile(raw, 'w') as out:
        for name, data in files.items():
            out.writestr(name, data)
    return raw.getvalue()


def manifest(uuid, version):
    return json.dumps({'header': {'uuid': uuid, 'version': version}})


class SwitchAddonTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.world = self.root / 'worlds/Mushroom Switch Expedition QA'
        self.world.mkdir(parents=True)
        (self.root / '.lane-copy').touch()
        probe = self.root / 'behavior_packs/bedrock_smoke_test'
        probe.mkdir(parents=True)
        (probe / 'manifest.json').write_text(manifest('probe', [1, 0, 0]))
        self.probe = probe / 'probe.js'
        self.probe.write_text('untouched')
        packs = {}
        for kind, role in [('behavior', 'data'), ('resource', 'resources')]:
            path = self.root / f'{kind}_packs/mushroom_the_yorkie'
            path.mkdir(parents=True)
            (path / 'stale').touch()
            (path / 'manifest.json').write_text(manifest(kind, [0, 1, 16]))
            links = [{'pack_id': kind, 'version': [0, 1, 16]}]
            if kind == 'behavior':
                links.append({'pack_id': 'probe', 'version': [1, 0, 0]})
            (self.world / f'world_{kind}_packs.json').write_text(json.dumps(links))
            packs[f'mushroom-the-yorkie-{role}.mcpack'] = archive({
                'manifest.json': manifest(kind, [0, 1, 19]), 'current': kind,
            })
        self.data = archive(packs)
        self.digest = sha256(self.data).hexdigest()
        self.file = self.root / f'mushroom-{self.digest}.mcaddon'
        self.file.write_bytes(self.data)
        self.scripts = str(Path(__file__).resolve().parents[3] / 'scripts')

    def install(self, data, size):
        with patch.object(sys, 'path', [self.scripts, *sys.path]), redirect_stdout(StringIO()) as output:
            install_copy(self.root, data, self.digest, size)
        return output.getvalue()

    def test_only_the_disposable_copy_gets_both_new_packs_and_the_native_probe(self):
        source = BytesIO(pack_bytes(self.root, self.digest) + b'stop\n')
        self.assertEqual(self.install(source, len(self.data)), f'{MARKER} {self.digest}\n')
        self.assertEqual(source.read(), b'stop\n')
        for kind in ('behavior', 'resource'):
            path = self.root / f'{kind}_packs/mushroom_the_yorkie'
            self.assertFalse((path / 'stale').exists())
            self.assertEqual((path / 'current').read_text(), kind)
            links = json.loads((self.world / f'world_{kind}_packs.json').read_text())
            self.assertEqual(links[0], {'pack_id': kind, 'version': [0, 1, 19]})
            if kind == 'behavior':
                self.assertEqual(links[1:], [{'pack_id': 'probe', 'version': [1, 0, 0]}])
        self.assertEqual(self.probe.read_text(), 'untouched')

    def test_refuses_a_missing_mismatched_or_truncated_pack_and_an_unmarked_world(self):
        for digest in ('../unexpected', '0' * 64, None):
            with self.assertRaises(ValueError):
                pack_bytes(self.root, digest)
        self.file.write_bytes(b'stale')
        with self.assertRaises(ValueError):
            pack_bytes(self.root, self.digest)
        for data in (self.data[:-1], b'X' + self.data[1:]):
            with self.assertRaises(ValueError):
                self.install(BytesIO(data), len(self.data))
        (self.root / '.lane-copy').unlink()
        with self.assertRaises(ValueError):
            self.install(BytesIO(self.data), len(self.data))
        self.assertTrue((self.root / 'behavior_packs/mushroom_the_yorkie/stale').exists())

    def test_old_server_cannot_claim_the_requested_addon_or_reach_the_relay(self):
        args = SimpleNamespace(lan={'server': {}, 'addon_sha256': self.digest}, addon_dir=self.root)
        runner = SimpleNamespace(args=args, directory=self.root, report={'addon_sha256': 'prior'})
        server = Mock()
        server.poll.return_value = 2
        server.stdin = BytesIO()

        @contextmanager
        def service(command, log, **kwargs):
            self.assertEqual(command[-1], f'copy@{self.digest}@{len(self.data)}')
            log.write_text('No guest support')
            yield server

        with patch('lane_lan.ssh', return_value=['ssh']), patch('lane_lan.service', service):
            with self.assertRaises(ServiceNotReady), lan(runner, Mock(), server_run='copy'):
                self.fail('An unverified server reached gameplay')
        self.assertEqual(server.stdin.getvalue(), self.data)
        self.assertNotIn('addon_sha256', runner.report)
        self.file.unlink()
        with self.assertRaises(Blocked), lan(runner, Mock(), server_run='copy'):
            self.fail('A missing local pack reached gameplay')
