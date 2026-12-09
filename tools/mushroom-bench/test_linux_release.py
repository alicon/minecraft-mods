import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fixtures import write_json
import linux_release
import linux_storage
from linux_storage import RELEASE_AFTER_SECONDS, RUNTIME_IDLE_SECONDS, prune_runtimes, release_verified


def scored_job(bench, name, age):
    job = bench / 'jobs' / name
    report = job / 'reports/expedition-survival.x'
    (report / 'screenshots').mkdir(parents=True)
    (report / 'actions.jsonl').write_text('{"a": 1}\n' * 100)
    (report / 'screenshots/1.png').write_bytes(b'png')
    write_json(job / 'scored.json', {'job': name, 'finished_at': '2026-12-05T00:00:00Z', 'outcome': 'fail-bot',
                                     'report': 'reports/expedition-survival.x'})
    os.utime(job / 'scored.json', (time.time() - age, time.time() - age))
    return job


class ReleaseVerifiedTests(unittest.TestCase):
    def test_deletes_only_files_whose_bytes_match_the_mac_copy(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            job = scored_job(bench, 'linux-a', RELEASE_AFTER_SECONDS + 60)
            mac = Path(folder) / 'mac'
            mac.mkdir()
            (mac / 'reports').symlink_to(job / 'reports')  # identical content for digests
            files = linux_release.digests(mac)
            (mac / 'reports').unlink()
            files['reports/expedition-survival.x/screenshots/1.png'] = '0' * 64  # the Mac copy differs
            outcome = release_verified(bench, 'linux-a', files)
            self.assertEqual((outcome['files'], outcome['kept']), (1, 1))
            self.assertFalse((job / 'reports/expedition-survival.x/actions.jsonl').exists())
            self.assertTrue((job / 'reports/expedition-survival.x/screenshots/1.png').exists())
            self.assertTrue((job / 'scored.json').exists())  # the receipt stays so inspect still says scored

    def test_leaves_recent_jobs_and_paths_outside_reports_alone(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            job = scored_job(bench, 'linux-b', 60)
            self.assertEqual(release_verified(bench, 'linux-b', {'reports/expedition-survival.x/actions.jsonl': 'x'})['reason'],
                             'too recent')
            os.utime(job / 'scored.json', (0, 0))
            outcome = release_verified(bench, 'linux-b', {'scored.json': 'x', '../escape': 'x'})
            self.assertEqual((outcome['files'], outcome['kept']), (0, 2))
            self.assertTrue((job / 'scored.json').exists())


class PruneRuntimeTests(unittest.TestCase):
    def test_keeps_runtimes_in_use_or_recently_prepared(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            old = time.time() - RUNTIME_IDLE_SECONDS - 3600
            for name in ('a' * 40, 'b' * 40, 'c' * 40):
                (bench / 'runtime' / name / 'source').mkdir(parents=True)
                (bench / 'runtime' / name / 'runtime.json').write_text('{}')
                for path in (bench / 'runtime' / name, bench / 'runtime' / name / 'runtime.json'):
                    os.utime(path, (old, old))
            write_json(bench / 'jobs/linux-x/request.json', {'revision': 'a' * 40})  # staged just now
            os.utime(bench / 'runtime' / ('c' * 40) / 'runtime.json')  # prepared just now
            prune_runtimes(bench)
            self.assertEqual(sorted(p.name for p in (bench / 'runtime').iterdir()), ['a' * 40, 'c' * 40])


class FixtureSourceRetentionTests(unittest.TestCase):
    def test_reclaims_only_the_stopped_builder_saves_when_exported(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            saves = []
            old = time.time() - linux_storage.FIXTURE_SOURCE_IDLE_SECONDS - 60
            for index in range(4):
                batch = bench / 'calibration' / f'mushroom-qa-portal-fixtures-{index:012x}'
                source = batch / 'game/saves'
                source.mkdir(parents=True)
                (source / 'level.dat').write_bytes(b'disposable native world')
                export = batch / 'exports/portal/seed-1/restore.json'
                if index != 2:
                    write_json(export, {'seed': 1})
                if index != 3:
                    for path in (batch, source):
                        os.utime(path, (old, old))
                saves.append(source)
            with patch.object(linux_storage, 'volume_has_room', return_value=False), \
                 patch.object(linux_storage.subprocess, 'run', side_effect=[
                     SimpleNamespace(stdout='inactive\n'), SimpleNamespace(stdout='active\n'),
                 ]) as probe:
                linux_storage.reclaim_fixture_sources(bench)
            self.assertEqual(probe.call_count, 2)
            self.assertEqual([path.exists() for path in saves], [False, True, True, True])
            self.assertTrue((saves[0].parents[1] / 'exports/portal/seed-1/restore.json').is_file())


class MacLedgerTests(unittest.TestCase):
    def test_releases_due_jobs_once_and_retries_too_recent_ones(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            for name in ('linux-old', 'linux-new'):
                root = bench / 'runs' / name
                (root / 'reports/r').mkdir(parents=True)
                (root / 'reports/r/actions.jsonl').write_text(name)
                linux_release.record(bench, name, root)
            rows = [json.loads(line) for line in linux_release.ledger(bench).read_text().splitlines()]
            rows[0]['at'] -= RELEASE_AFTER_SECONDS + 10
            linux_release.ledger(bench).write_text(''.join(json.dumps(row) + '\n' for row in rows))

            class Worker:
                calls = []

                def worker(self, operation, job, inputs=None, timeout=None):
                    self.calls.append((operation, job, sorted(inputs)))
                    return {'job': job, 'files': len(inputs), 'bytes': 9, 'kept': 0}

            worker = Worker()
            self.assertEqual([r['job'] for r in linux_release.release_due(worker, bench)], ['linux-old'])
            self.assertEqual(worker.calls, [('release', 'linux-old', ['reports/r/actions.jsonl'])])
            self.assertEqual(linux_release.release_due(worker, bench), [])  # already released, the other not due

    def test_backfill_notes_scored_jobs_once(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            run = bench / 'runs/rev/S1/seed/t'
            run.mkdir(parents=True)
            write_json(run / 'linux-job.json', {'job': 'linux-z', 'request': {}})
            write_json(run / 'scored.json', {})
            self.assertEqual(linux_release.backfill(bench, [bench]), 1)
            self.assertEqual(linux_release.backfill(bench, [bench]), 0)


if __name__ == '__main__':
    unittest.main()
