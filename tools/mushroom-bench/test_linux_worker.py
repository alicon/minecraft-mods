from io import BytesIO
from pathlib import Path
from subprocess import CalledProcessError, TimeoutExpired
import tarfile
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import Mock, call, patch

from linux_worker import collect_linux_trial, fetch_report, recover_linux_trial


class LinuxCollectionTests(unittest.TestCase):
    def test_report_transfer_retries_with_a_clean_archive(self):
        worker = Mock(root=Path('/qa'))
        content = b'native proof\n'
        archive = BytesIO()
        with tarfile.open(fileobj=archive, mode='w') as report:
            entry = tarfile.TarInfo('playtest.log')
            entry.size = len(content)
            report.addfile(entry, BytesIO(content))

        def transfer(*args, stdout, **kwargs):
            if worker.command.call_count == 1:
                stdout.write(b'partial transfer')
                raise CalledProcessError(1, args)
            stdout.write(archive.getvalue())

        worker.command.side_effect = transfer
        with TemporaryDirectory() as temp, patch('linux_worker.time.sleep') as wait:
            root = Path(temp)
            fetch_report(worker, 'linux-fixture', root)
            self.assertEqual((root / 'playtest.log').read_bytes(), content)
        self.assertEqual(worker.command.call_count, 2)
        wait.assert_called_once_with(1)

    def collect(self, worker, stop):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            request = {'max_ticks': 600, 'tick_rate': 20}
            with patch('linux_worker.fetch_report') as fetch:
                result = collect_linux_trial(worker, 'linux-fixture', request, root, stop, root / 'live')
            fetch.assert_called_once_with(worker, 'linux-fixture', root)
            self.assertEqual(result['outcome'], 'fail-harness')
            self.assertEqual(result['report'], str(root))

    def test_interrupted_trial_collects_evidence_without_stopping_the_removed_unit(self):
        worker = Mock()
        worker.worker.return_value = {'state': 'interrupted'}
        worker.command.side_effect = CalledProcessError(5, ['systemctl', 'stop'])
        self.collect(worker, Event())
        worker.command.assert_not_called()

    def test_status_timeout_while_running_retries_the_read_and_collects_the_same_job(self):
        worker = Mock()
        worker.worker.side_effect = [{'state': 'running'}, TimeoutExpired(['inspect'], 20), {'state': 'interrupted'}]
        stop = Mock(wraps=Event())
        stop.wait.return_value = False
        with patch('linux_worker.time.sleep') as wait:
            self.collect(worker, stop)
        worker.command.assert_not_called()
        self.assertEqual(worker.worker.call_args_list, [call('inspect', 'linux-fixture')] * 3)
        wait.assert_called_once_with(1)

    def test_persistent_status_timeout_stops_retrying_without_stopping_the_unobserved_job(self):
        worker = Mock()
        worker.worker.side_effect = TimeoutExpired(['inspect'], 20)
        with TemporaryDirectory() as temp, patch('linux_worker.time.sleep') as wait:
            root = Path(temp)
            with self.assertRaises(TimeoutExpired):
                collect_linux_trial(worker, 'linux-fixture', {'max_ticks': 600, 'tick_rate': 20},
                                    root, Event(), root / 'live')
        self.assertEqual(worker.worker.call_args_list, [call('inspect', 'linux-fixture')] * 3)
        self.assertEqual(wait.call_args_list, [call(1), call(2)])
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

    def test_recovery_starts_only_the_existing_staged_job(self):
        pool = Path('/qa/dads-beast')
        root = Path('/qa/bench/runs/frozen-attempt')
        request = {'display': 'xvfb'}
        identity = {'job': 'linux-fixture', 'request': request}
        for state in ('staged', 'running', 'scored', 'interrupted'):
            with self.subTest(state=state), patch('linux_worker.read_json', side_effect=[
                    identity, {'linux_benchmark': {}}
            ]), patch('linux_worker.LinuxBenchmark') as remote, patch('linux_worker.collect_linux_trial') as collect:
                worker = remote.return_value
                worker.worker.return_value = {'state': state}
                stop = Event()
                recover_linux_trial(pool, root, stop)
                if state == 'staged':
                    worker.command.assert_called_once()
                    self.assertIn('--unit=mushroom-qa-linux-fixture.service', worker.command.call_args.args)
                    self.assertEqual(worker.command.call_args.args[-1], identity['job'])
                else:
                    worker.command.assert_not_called()
                collect.assert_called_once_with(worker, identity['job'], request, root, stop, Path('/qa/bench/linux-live'))


if __name__ == '__main__':
    unittest.main()
