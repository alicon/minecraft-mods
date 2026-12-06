from io import BytesIO
from pathlib import Path
from subprocess import CalledProcessError
import tarfile
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import Mock, patch

from linux_worker import collect_linux_trial, fetch_report


class LinuxCollectionTests(unittest.TestCase):
    def collect(self, worker, stop):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            request = {'max_ticks': 600, 'tick_rate': 20}
            with patch('linux_worker.fetch_report') as fetch:
                result = collect_linux_trial(worker, 'linux-fixture', request, root, stop, root / 'live')
            fetch.assert_called_once_with(worker, 'linux-fixture', root)
            self.assertEqual(result['outcome'], 'fail-harness')
            self.assertEqual(result['report'], str(root))

    @patch('linux_worker.time.sleep')
    def test_report_export_retries_transient_tar_failure_from_an_empty_stream(self, pause):
        worker = Mock()
        worker.root = Path('/bench')
        attempts = []

        def export(*_args, stdout, **_options):
            attempts.append(stdout.tell())
            if len(attempts) == 1:
                stdout.write(b'incomplete first archive')
                raise CalledProcessError(1, ['tar'])
            with tarfile.open(fileobj=stdout, mode='w') as archive:
                content = b'closed receipt'
                report = tarfile.TarInfo('scored.json')
                report.size = len(content)
                archive.addfile(report, BytesIO(content))

        worker.command.side_effect = export
        with TemporaryDirectory() as temp:
            root = Path(temp)
            fetch_report(worker, 'linux-fixture', root)
            self.assertEqual((root / 'scored.json').read_bytes(), b'closed receipt')
        self.assertEqual(attempts, [0, 0])
        pause.assert_called_once()

    def test_interrupted_trial_collects_evidence_without_stopping_the_removed_unit(self):
        worker = Mock()
        worker.worker.return_value = {'state': 'interrupted'}
        worker.command.side_effect = CalledProcessError(5, ['systemctl', 'stop'])
        self.collect(worker, Event())
        worker.command.assert_not_called()

    def test_unit_removed_between_inspect_and_stop_is_reinspected(self):
        worker = Mock()
        worker.worker.side_effect = [{'state': 'running'}, {'state': 'interrupted'}]
        worker.command.side_effect = CalledProcessError(5, ['systemctl', 'stop'])
        stop = Event()
        stop.set()
        self.collect(worker, stop)
        worker.command.assert_called_once()
        self.assertEqual(worker.worker.call_count, 2)


if __name__ == '__main__':
    unittest.main()
