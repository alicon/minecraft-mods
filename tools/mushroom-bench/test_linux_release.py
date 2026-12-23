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
    def test_completed_runtimes_share_only_identical_read_only_mapped_jars(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder).resolve()

            def mapped_jar(revision, payload, *, pending=False, writable=False):
                runtime = bench / 'runtime' / (revision * 40)
                jar = runtime / linux_storage.MAPPED_JARS / 'net/minecraft/game.jar'
                jar.parent.mkdir(parents=True)
                jar.write_bytes(payload)
                if not writable:
                    jar.chmod(0o444)
                write_json(runtime / 'runtime.json', {'classpath': [str(jar)]})
                if pending:
                    write_json(runtime / 'runtime.pending.json', {})
                return runtime, jar

            _, first = mapped_jar('a', b'mapped')
            _, writing = mapped_jar('b', b'mapped', writable=True)
            _, incomplete = mapped_jar('c', b'mapped', pending=True)
            new, second = mapped_jar('d', b'mapped', pending=True, writable=True)
            changed, different = mapped_jar('e', b'edited', pending=True, writable=True)
            linux_storage.reuse_mapped_jars(bench, new, [str(second)])
            linux_storage.reuse_mapped_jars(bench, changed, [str(different)])

            self.assertTrue(first.samefile(second))
            self.assertFalse(writing.samefile(second))
            self.assertFalse(incomplete.samefile(second))
            self.assertFalse(different.samefile(second))
            self.assertEqual(different.read_bytes(), b'edited')
            self.assertEqual(second.stat().st_mode & 0o222, 0)
            first.unlink()
            self.assertEqual(second.read_bytes(), b'mapped')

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

    def test_sweep_preserves_old_active_and_incomplete_runtimes(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            old = time.time() - RUNTIME_IDLE_SECONDS - 3600
            runtime_root = bench / 'runtime'
            for name in ('a', 'b', 'c', 'd', 'e'):
                runtime = runtime_root / (name * 40)
                runtime.mkdir(parents=True)
                if name != 'b':
                    (runtime / 'runtime.json').write_text('{}')
                    os.utime(runtime / 'runtime.json', (old, old))
                os.utime(runtime, (old, old))
            request = bench / 'jobs/linux-x/request.json'
            write_json(request, {'revision': 'a' * 40})
            os.utime(request, (old, old))

            above_target = SimpleNamespace(f_blocks=100, f_bfree=20, f_bavail=20)
            with patch('mac_disk.os.statvfs', return_value=above_target):
                self.assertTrue(linux_storage.sweep(bench))
            self.assertEqual(sorted(p.name for p in runtime_root.iterdir()),
                             [name * 40 for name in ('a', 'b', 'd', 'e')])

    def test_pressure_evicts_scored_runtimes_oldest_first_while_protecting_active_and_newest(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            now_ts = time.time()
            # Six runtimes inside the 12h window, with disk usage below 70%:
            # - r0 (5h old, scored): should be evicted first under pressure
            # - r1 (4h old, unscored active job): MUST stay protected
            # - r2 (90m old, scored): should be evicted under pressure
            # - r3 (3h old, in-progress build): MUST stay protected
            # - r4 (1h old, newest warm) & r5 (0.5h old, newest warm): MUST stay protected (keep_newest=2)
            specs = [
                ('0' * 40, 5 * 3600, True, False),
                ('1' * 40, 4 * 3600, False, False),
                ('2' * 40, 90 * 60, True, False),
                ('3' * 40, 3 * 3600, None, True),
                ('4' * 40, 3600, True, False),
                ('5' * 40, 1800, True, False),
            ]
            for rev, age, scored, pending in specs:
                rt = bench / 'runtime' / rev
                (rt / 'source').mkdir(parents=True)
                (rt / 'runtime.json').write_text('{}')
                if pending:
                    (rt / 'runtime.pending.json').write_text('{}')
                for path in (rt, rt / 'runtime.json'):
                    os.utime(path, (now_ts - age, now_ts - age))
                if scored is not None:
                    job = bench / 'jobs' / f'linux-{rev[:6]}'
                    write_json(job / 'request.json', {'revision': rev})
                    os.utime(job / 'request.json', (now_ts - age, now_ts - age))
                    if scored:
                        write_json(job / 'scored.json', {'job': job.name, 'finished_at': '2026-12-09T00:00:00Z'})
                        os.utime(job / 'scored.json', (now_ts - age, now_ts - age))
            above_target = SimpleNamespace(f_blocks=100, f_bfree=31, f_bavail=31)
            with patch('mac_disk.os.statvfs', return_value=above_target):
                self.assertTrue(linux_storage.sweep(bench))
            self.assertEqual(
                sorted(p.name for p in (bench / 'runtime').iterdir()),
                ['1' * 40, '3' * 40, '4' * 40, '5' * 40],
            )

    def test_emergency_pressure_evicts_recent_scored_runtimes_past_ten_minutes(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            now_ts = time.time()
            for idx, age in enumerate((1800, 1200, 60)):
                rev = str(idx) * 40
                rt = bench / 'runtime' / rev
                (rt / 'source').mkdir(parents=True)
                (rt / 'runtime.json').write_text('{}')
                for path in (rt, rt / 'runtime.json'):
                    os.utime(path, (now_ts - age, now_ts - age))
                job = bench / 'jobs' / f'linux-{idx}'
                write_json(job / 'request.json', {'revision': rev})
                write_json(job / 'scored.json', {'job': job.name, 'finished_at': '2026-12-09T00:00:00Z'})
                for path in (job / 'request.json', job / 'scored.json'):
                    os.utime(path, (now_ts - age, now_ts - age))
            above_stop = SimpleNamespace(f_blocks=100, f_bfree=14, f_bavail=14)
            with patch('mac_disk.os.statvfs', return_value=above_stop):
                linux_storage.sweep(bench)
            # Only oldest (idx=0, 30m old) evicted; 2 newest warm runtimes (idx=1, idx=2) kept.
            self.assertEqual(
                sorted(p.name for p in (bench / 'runtime').iterdir()),
                ['1' * 40, '2' * 40],
            )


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
    def test_recovery_stops_at_a_run_root_and_skips_source_checkouts(self):
        with TemporaryDirectory() as folder:
            evidence = Path(folder) / 'feature-evidence'
            run = evidence / 'checkpoint' / 'actual-run'
            checkout = evidence / 'checkpoint' / 'source'
            (checkout / '.git').mkdir(parents=True)
            for root in (run, run / 'reports/copied-run', checkout / 'fixtures/mock-run'):
                write_json(root / 'linux-job.json', {'job': root.name})
            self.assertEqual(list(linux_release.job_identities([evidence])), [run / 'linux-job.json'])

    def test_release_recovers_a_scored_copy_outside_the_bench_tree_after_an_interruption(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            bench = home / 'bench'
            bench.mkdir()
            root = home / 'feature-evidence' / 'canary' / 'run'
            (root / 'reports/r').mkdir(parents=True)
            (root / 'reports/r/actions.jsonl').write_text('preserved terrain evidence')
            for name in ('linux-job.json', 'scored.json'):
                write_json(root / name, {'job': 'linux-recovered'})
            old = time.time() - RELEASE_AFTER_SECONDS - 1
            os.utime(root / 'scored.json', (old, old))
            os.utime(root / 'linux-job.json', (old, old))

            class Worker:
                def worker(self, operation, job, inputs=None, timeout=None):
                    return {'job': job, 'files': len(inputs), 'bytes': 26, 'kept': 0}

            recovered = linux_release.release_due(Worker(), bench)
            self.assertEqual([result['job'] for result in recovered], ['linux-recovered'])
            self.assertEqual(linux_release.release_due(Worker(), bench), [])
            self.assertTrue((root / 'reports/r/actions.jsonl').is_file())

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

    def test_private_collection_and_recovery_keep_roots_out_of_the_public_index(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            old = time.time() - RELEASE_AFTER_SECONDS - 60
            direct = bench / 'held-out/linux/v3/runs/S2/seed-987/direct'
            marked = bench / 'alternative/seed-654/marked'
            flagged = bench / 'resource/seed-321/flagged'
            for root in (direct, marked, flagged):
                (root / 'reports/trial').mkdir(parents=True)
                (root / 'reports/trial/trace').write_bytes(b'original')
                job = 'linux-' + root.name
                env = {'MUSHROOM_EXPEDITION_PRIVATE_RUN': '1'} if root == flagged else {}
                write_json(root / 'linux-job.json', {'job': job, 'request': {'environment': env}})
                write_json(root / 'scored.json', {'job': job})
                os.utime(root / 'scored.json', (old, old))
            (marked.parent / '.mushroom-private-benchmark').touch()
            public = linux_release.ledger(bench)
            public.touch()
            with patch('linux_release.time.time', return_value=old):
                linux_release.record(bench, 'linux-direct', direct)
            self.assertEqual(linux_release.backfill(bench, [bench]), 2)
            self.assertEqual(linux_release.backfill(bench, [bench]), 0)
            self.assertEqual(public.read_text(), '')
            private = linux_release.private_ledger(bench)
            self.assertEqual(private.stat().st_mode & 0o777, 0o600)
            self.assertEqual(private.parent.stat().st_mode & 0o777, 0o700)
            self.assertTrue((private.parent / '.mushroom-private-benchmark').is_file())
            self.assertEqual({row['root'] for row in linux_release.pending(bench)}, set(map(str, (direct, marked, flagged))))

            class Worker:
                def worker(self, operation, job, inputs=None, timeout=None):
                    self.files = inputs
                    return {'job': job, 'files': len(inputs), 'bytes': 8}

            worker = Worker()
            self.assertEqual(len(linux_release.release_due(worker, bench)), 3)
            self.assertEqual(linux_release.release_due(worker, bench), [])
            self.assertEqual(list(worker.files), ['reports/trial/trace'])
            self.assertEqual(public.read_text(), '')
            self.assertEqual((direct / 'reports/trial/trace').read_bytes(), b'original')

    def test_legacy_collection_index_becomes_owner_only_without_losing_release_evidence(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            path = linux_release.ledger(bench)
            path.write_text('{"job":"old","released":true}\n')
            path.chmod(0o644)
            linux_release.record(bench, 'linux-new', bench / 'runs/new')
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual([json.loads(line)['job'] for line in path.read_text().splitlines()], ['old', 'linux-new'])

    def test_linked_private_collection_index_never_falls_back_to_public(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            path = linux_release.private_ledger(bench)
            elsewhere = bench / 'other'
            elsewhere.mkdir()
            path.parent.symlink_to(elsewhere, target_is_directory=True)
            linux_release.record(bench, 'linux-secret', bench / 'held-out/seed-99')
            self.assertFalse(linux_release.ledger(bench).exists())
            self.assertFalse(list(elsewhere.iterdir()))

    def test_backfill_notes_scored_jobs_once(self):
        with TemporaryDirectory() as folder:
            bench = Path(folder)
            run = bench / 'runs/rev/S1/seed/t'
            run.mkdir(parents=True)
            write_json(run / 'linux-job.json', {'job': 'linux-z', 'request': {}})
            write_json(run / 'scored.json', {'job': 'linux-other'})
            self.assertEqual(linux_release.backfill(bench, [bench]), 0)
            write_json(run / 'scored.json', {'job': 'linux-z'})
            self.assertEqual(linux_release.backfill(bench, [bench]), 1)
            self.assertEqual(linux_release.backfill(bench, [bench]), 0)


if __name__ == '__main__':
    unittest.main()
