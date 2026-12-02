import base64
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import java_feeding as feeding
from supervisor import APPLICATION_PAUSE, write_json
import windows_feeding as windows


class WindowsFeedingTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        self.revision = 'a' * 40
        self.archive = 'b' * 64
        self.runner = 'expedition-survival.win-20261202-032553-790ba01a'
        self.fixture = b'pinned fixture'
        self.report = {
            'campaign-launch': 'mode=staged\r\nstage=feeding\r\n',
            'feeding-fixture-build': f'{self.revision} {feeding.sha(self.fixture)}',
            'feeding-companion': 'dabb1234-0000-0000-0000-0123456789cd',
            'status': 'finished', 'client-exit-code': '0', 'controller-exit-code': '0',
            'game.log': ('Expedition Survival ready: seed=14721 world=Codex Expedition Survival '
                         'owner=dabb1234-0000-0000-0000-0123456789ab\n'
                         'Expedition native feeding passed: dog=dabb1234-0000-0000-0000-0123456789cd health=8.0 mutton=1\n'
                         'BUILD SUCCESSFUL in 4s\n'),
        }
        pool = self.home / 'dads-beast'
        pool.mkdir()
        write_json(pool / 'pool-config.json', {'windows_native_feeding_once': {
            'revision': self.revision, 'sha256': self.archive, 'seed': 14721,
        }})
        write_json(pool / 'ratchet-ledger.json', {'windows_native_feeding': {f'{self.revision}:14721': 29100}})
        self.dispatch = pool / 'pool-logs' / f'win-29100-rules-staged-feeding-{self.revision}.log'
        self.dispatch.parent.mkdir()
        self.dispatch.write_text('MushroomQA-Pool-29100 submitted.\n')
        self.receipt = (self.home / 'meta-supervisor/windows-native-feeding'
                        / f'{self.revision}-14721-29100/receipt.json')

    def packet(self):
        return {'run': self.runner, 'sha256': self.archive,
                'files': {name: base64.b64encode(text.encode()).decode() for name, text in self.report.items()}}

    def test_ingests_the_finished_owned_windows_report_once(self):
        fetch = Mock(return_value=self.packet())
        with patch.object(windows, 'git', return_value=SimpleNamespace(stdout=self.fixture)):
            windows.tick(self.home, fetch=fetch)
            windows.tick(self.home, fetch=fetch)
        receipt = windows.read_packet(self.receipt)
        self.assertEqual(receipt['state'], 'verified')
        self.assertEqual((receipt['native']['health'], receipt['native']['mutton']), (8, 1))
        fetch.assert_called_once()

    def test_queued_or_paused_job_does_not_contact_windows(self):
        fetch = Mock()
        self.dispatch.write_text('Only queued\n')
        windows.tick(self.home, fetch=fetch)
        self.dispatch.write_text('MushroomQA-Pool-29100 submitted.\n')
        pause = self.home / APPLICATION_PAUSE
        pause.parent.mkdir()
        pause.touch()
        windows.tick(self.home, fetch=fetch)
        fetch.assert_not_called()

    def test_wrong_archive_and_incomplete_receipts_never_pass(self):
        packet = {**self.packet(), 'sha256': 'c' * 64}
        windows.tick(self.home, fetch=Mock(return_value=packet))
        self.assertFalse(self.receipt.exists())
        self.report.pop('feeding-companion')
        with patch.object(windows, 'git', return_value=SimpleNamespace(stdout=self.fixture)):
            windows.tick(self.home, fetch=Mock(return_value=self.packet()))
        self.assertEqual(windows.read_packet(self.receipt)['state'], 'withheld')

    def test_a_managed_receipt_remains_addressable_after_the_inbox_advances(self):
        pool = self.home / 'dads-beast'
        staged = {'revision': self.revision, 'seed': 14721, 'sha256': self.archive, 'launchers': {'runner': self.archive}}
        write_json(pool / windows.MANAGED, {**staged, 'seed': 14722})
        write_json(pool / 'ratchet-ledger.json', {'windows_native_feeding': {
            f'{self.revision}:14721:{self.archive}': {'port': 29100},
        }})
        self.assertIsNone(windows.request(self.home))
        self.assertEqual(windows.request(self.home, staged)['port'], 29100)


if __name__ == '__main__':
    unittest.main()
