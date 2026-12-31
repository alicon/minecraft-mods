from io import BytesIO
from pathlib import Path
from subprocess import CalledProcessError, TimeoutExpired
import tarfile
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import Mock, call, patch

import linux_worker
from linux_worker import collect_linux_trial, fetch_report, inspect_linux_trial, recover_linux_trial
from linux_benchmark import LinuxBenchmark, RemoteCommandError


class LinuxCollectionTests(unittest.TestCase):
    def test_closed_world_keeps_exact_region_bytes_when_saving_space_on_the_mac(self):
        def compress(source, target):
            # Sparse output represents a smaller file with the same logical contents.
            with target.open('wb') as file:
                file.truncate(source.stat().st_size)
            if source.name == 'changed.mca':
                with target.open('r+b') as file:
                    file.write(b'wrong')
            elif source.name == 'partial.mca':
                raise OSError('Interrupted copy')

        with TemporaryDirectory() as temp:
            report = Path(temp).resolve() / 'report'
            region = report / 'saved-world' / 'region'
            region.mkdir(parents=True)
            for name in ('good.mca', 'changed.mca', 'partial.mca', 'untouched.dat'):
                (region / name).write_bytes(bytes(256 * 1024))
            (region / 'small.mca').write_bytes(b'small')
            (region / 'link.mca').symlink_to(region / 'untouched.dat')
            before = {file.name: file.read_bytes() for file in region.iterdir()}
            size = (region / 'good.mca').stat().st_blocks
            with patch('fixtures.copy_generated_file', side_effect=compress) as copy:
                with patch('fixtures.platform', 'linux'):
                    linux_worker.compact_collected_world(report)
                copy.assert_not_called()
                with patch('fixtures.platform', 'darwin'):
                    linux_worker.compact_collected_world(report)
            self.assertEqual(copy.call_count, 3)
            self.assertEqual(before, {file.name: file.read_bytes() for file in region.iterdir()})
            self.assertTrue((region / 'link.mca').is_symlink())
            self.assertLess((region / 'good.mca').stat().st_blocks, size)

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

    def test_report_transfer_retries_truncated_tar_stream(self):
        worker = Mock(root=Path('/qa'))
        content = b'verified report\n'
        archive = BytesIO()
        with tarfile.open(fileobj=archive, mode='w') as report:
            entry = tarfile.TarInfo('scored.json')
            entry.size = len(content)
            report.addfile(entry, BytesIO(content))

        def transfer(*args, stdout, **kwargs):
            if worker.command.call_count == 1:
                stdout.write(archive.getvalue()[:120])  # truncated tar header/stream
                return
            stdout.write(archive.getvalue())

        worker.command.side_effect = transfer
        with TemporaryDirectory() as temp, patch('linux_worker.time.sleep') as wait:
            root = Path(temp)
            fetch_report(worker, 'linux-fixture', root)
            self.assertEqual((root / 'scored.json').read_bytes(), content)
        self.assertEqual(worker.command.call_count, 2)
        self.assertIn('--exclude=reports/fixture-world', worker.command.call_args.args)
        wait.assert_called_once_with(1)

    def test_inspect_retries_transient_called_process_error(self):
        worker = Mock()
        worker.worker.side_effect = [CalledProcessError(255, ['ssh'], stderr=b'Connection reset'), {'state': 'scored'}]
        with patch('linux_worker.time.sleep') as wait:
            self.assertEqual(inspect_linux_trial(worker, 'linux-fixture'), {'state': 'scored'})
        self.assertEqual(worker.worker.call_count, 2)
        wait.assert_called_once_with(1)

    def test_remote_command_error_retains_sanitized_stderr_diagnostic(self):
        bench = LinuxBenchmark({
            'bench_root': '/qa/bench', 'host': '10.0.0.2', 'user': 'qa',
            'host_key_alias': 'qa-linux', 'known_hosts': '/tmp/kh', 'identity': '/tmp/id',
        })
        self.assertIn('ServerAliveInterval=15', bench.ssh)
        err = CalledProcessError(1, ['ssh'], stderr=b'tar: .: file changed as we read it\n')
        with patch('linux_benchmark.subprocess.run', side_effect=err):
            with self.assertRaises(RemoteCommandError) as ctx:
                bench.command('tar', '-cf', '-', '.')
        self.assertIsInstance(ctx.exception, CalledProcessError)
        self.assertEqual(ctx.exception.returncode, 1)
        self.assertIn('file changed as we read it', str(ctx.exception))

    def test_mismatched_receipt_is_not_recorded_for_release(self):
        worker = Mock()
        worker.worker.return_value = {'state': 'scored', 'receipt': {'job': 'linux-fixture', 'outcome': 'pass'}}
        with TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'scored.json').write_text('{"job": "other", "outcome": "pass"}')
            with patch('linux_worker.fetch_report'), patch('linux_worker.record_collected') as record:
                with self.assertRaises(ValueError):
                    collect_linux_trial(worker, 'linux-fixture', {'max_ticks': 600, 'tick_rate': 20},
                                        root, Event(), root / 'live')
            record.assert_not_called()

    def test_timed_out_client_without_a_window_is_a_harness_failure_not_a_source_evidence_error(self):
        # noelle-stay-wander BSM2rr: GLFW 65543 at startup, receipt said timeout, no Java source evidence.
        worker = Mock()
        receipt = {'job': 'linux-fixture', 'max_ticks': 600, 'tick_rate': 20, 'stage': 'noelle-play', 'outcome': 'timeout', 'report': 'reports/expedition-survival.BSM2rr',
                   'category': 'Benchmark exceeded its wall-clock deadline'}
        worker.worker.return_value = {'state': 'scored', 'receipt': receipt}
        with TemporaryDirectory() as temp:
            root = Path(temp)
            report = root / receipt['report']
            report.mkdir(parents=True)
            (root / 'scored.json').write_text(__import__('json').dumps(receipt))
            (report / 'game.log').write_text(
                'Failed to create window: \n\ncom.mojang.blaze3d.platform.Window$WindowInitFailed: GLFW error 65543: '
                'GLX: Failed to create context: BadValue (integer parameter out of range for operation)\n')
            with patch('linux_worker.fetch_report'), patch('linux_worker.compact_collected_world'), \
                    patch('linux_worker.record_collected'), patch('linux_worker.release_due'), \
                    patch('linux_worker.native_scenario_score', return_value={}), \
                    patch('linux_worker.violation_counts', return_value={}), \
                    patch('linux_worker.record_creative_kit', side_effect=lambda collected, *a: collected):
                result = collect_linux_trial(worker, 'linux-fixture', {'max_ticks': 600, 'tick_rate': 20, 'stage': 'noelle-play'},
                                             root, Event(), root / 'live')
        self.assertEqual(result['outcome'], 'fail-harness')
        self.assertIn('GLFW error 65543', result['category'])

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


class LinuxBridgeTest(unittest.TestCase):
    def launch(self, bridge):
        runtime = {'revision': 'r', 'runtime_sha256': 'x', 'archive_sha256': 'a', 'bridge_sha256': 'linux-bridge'}
        with patch('linux_worker.LinuxBenchmark') as remote:
            remote.return_value.worker.return_value = runtime
            remote.return_value.worker.side_effect = lambda *args: runtime if args[0] == 'runtime' else RuntimeError('stop')
            try:
                linux_worker.launch_linux_trial(Path('/nonexistent/pool'), 'a', bridge, 'r', Path('/tmp'), {},
                                                ('seed-1', 1, None), 4, 20, None, settings={})
            except ValueError as error:
                return str(error)
            except Exception:
                return 'got past the bridge check'

    def test_standing_trusts_the_bridge_linux_was_prepared_with(self):
        self.assertEqual(self.launch(None), 'got past the bridge check')

    def test_an_explicit_mac_bridge_still_must_match(self):
        self.assertIn('Prepare the exact source', self.launch('mac-bridge'))
