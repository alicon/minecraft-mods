from pathlib import Path
from subprocess import CalledProcessError
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import Mock, patch

from linux_client import RUN_DIRECTORY
from linux_job import stage_workspace
from linux_worker import collect_linux_trial


class LinuxCollectionTests(unittest.TestCase):
    def test_linux_workspace_uses_the_pinned_recorder_when_available(self):
        with TemporaryDirectory() as temp:
            bench = Path(temp)
            source = bench / 'runtime/revision/source'
            for name in ('scripts', 'tools/playtest-harness', RUN_DIRECTORY):
                (source / name).mkdir(parents=True)
            (source / 'scripts/run-mushroom-java-survival.sh').touch()
            (source / RUN_DIRECTORY / 'eula.txt').write_text('eula=true')
            recorder = Path('tools/mushroom-bench/deep_record.py')
            (source / recorder.parent).mkdir()
            (source / recorder).write_text('print("pinned recorder")')
            job = bench / 'job'
            job.mkdir()
            work, _ = stage_workspace(bench, job, 'revision')
            self.assertEqual((work / recorder).read_bytes(), (source / recorder).read_bytes())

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
