import fcntl
import hashlib
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import java_autopilot as ship


class PublicFramesTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.home = Path(root.name).resolve()
        self.bench = self.home / 'bench'
        self.ledger = self.home / 'tight-loop/ledger.jsonl'
        self.releases = self.bench / 'linux-collected.jsonl'
        self.audit = self.bench / 'public-frame-retention.jsonl'
        self.revision = 'a' * 40
        self.png = b'\x89PNG\r\n\x1a\n' + bytes(1100) + bytes.fromhex('0000000049454e44ae426082')
        self.old = time.time() - 90000
        self.report = self.trial(1)
        disk = patch.object(ship, 'volume_has_room', return_value=False)
        self.room = disk.start()
        self.addCleanup(disk.stop)

    def write(self, path, data):
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_bytes(data if isinstance(data, bytes) else (json.dumps(data) + '\n').encode())
        os.utime(path, (self.old, self.old))

    def trial(self, n):
        run = self.bench / 'creative' / self.revision / 'circle' / f'seed-{n}' / 'timestamp-standing-linux'
        report = run / 'reports' / f'expedition-survival.public{n}'
        job = f'linux-{n:024x}'
        self.write(run / 'scored.json', dict(revision=self.revision, job=job, host='linux', outcome='pass',
                   returncode=0, timed_out=False, report='reports/' + report.name, seed=n, segment='circle'))
        self.write(report / 'postmortem.json', dict(run=report.name, contact_sheet='contact-sheet.png', findings=[]))
        self.write(report / 'status', b'finished\n')
        self.write(report / 'actions.jsonl', b'{}\n')
        self.write(report / 'playtest.log', b'Verification | The native game test passed.\n')
        self.write(report / 'contact-sheet.png', self.png)
        for index in range(7):
            self.write(report / 'progress-screenshots' / f'95-deep-{index:04}.png', self.png)
        self.write(report / 'progress-screenshots/final.png', self.png)
        self.ledger.parent.mkdir(exist_ok=True)
        for path, row in ((self.ledger, dict(event='trial', trial=str(report), revision=self.revision, status='finished',
                           why=None, outcome='pass', reason='quick pass', completed_at='2020-03-02T01:01:01+00:00')),
                          (self.releases, dict(job=job, released=True, files=20, at=self.old))):
            with path.open('a') as log:
                log.write(json.dumps(row) + '\n')
        return report

    def frames(self, report):
        return sorted(path.name for path in (report / 'progress-screenshots').iterdir())

    def test_cold_quick_pass_keeps_three_samples_and_the_receipts_once(self):
        ship.reclaim_public_frames(self.home)
        self.assertEqual(self.frames(self.report), ['95-deep-0000.png', '95-deep-0003.png',
                                                    '95-deep-0006.png', 'final.png'])
        self.assertEqual((self.report / 'contact-sheet.png').read_bytes(), self.png)
        self.assertEqual((self.report / 'actions.jsonl').read_bytes(), b'{}\n')
        ship.reclaim_public_frames(self.home)
        record = json.loads(self.audit.read_text())
        self.assertEqual(record['removed'], 4)
        self.assertEqual(record['sheet_sha256'], hashlib.sha256(self.png).hexdigest())
        self.assertEqual(record['report'], str(self.report.relative_to(self.home)))

    def test_no_pressure_pause_and_batch_limit(self):
        other = self.trial(2)
        self.room.return_value = True
        ship.reclaim_public_frames(self.home)
        self.assertFalse(self.audit.exists())
        self.room.return_value = False
        pause = self.home / 'meta-supervisor/application-paused'
        self.write(pause, b'')
        ship.reclaim_public_frames(self.home)
        self.assertFalse(self.audit.exists())
        pause.unlink()
        ship.reclaim_public_frames(self.home, limit=1)
        self.assertEqual(sorted(map(len, map(self.frames, (self.report, other)))), [4, 8])

    def test_needs_matching_judgment_score_and_collection(self):
        for path, changes in ((self.ledger, [{'why': 'sampled pass'}, {'outcome': 'fail-bot'},
                                              {'revision': 'c' * 40}, {'completed_at': '2099-01-01T00:00:00+00:00'}]),
                              (self.releases, [{'released': False}, {'files': 0}, {'job': 'other'}]),
                              (self.report.parent.parent / 'scored.json', [{'timed_out': True}, {'returncode': 2},
                               {'report': 'other'}, {'host': 'mac'}, {'outcome': 'fail-harness'}, {'seed': 42}]),
                              (self.report / 'postmortem.json', [{'findings': ['idle']}, {'run': 'other'}])):
            original = json.loads(path.read_text())
            for change in changes:
                with self.subTest(change=change):
                    self.write(path, dict(original, **change))
                    ship.reclaim_public_frames(self.home)
                    self.assertEqual(len(self.frames(self.report)), 8)
            self.write(path, original)

    def test_preserves_claims_review_saves_violations_and_private_paths(self):
        key = hashlib.sha256(os.fsencode(self.report)).hexdigest()[:24]
        for flag in (self.home / 'tight-loop/claims' / (key + '.json'),
                     self.report.parents[2] / '.mushroom-private-benchmark', self.report / '.mushroom-text-only',
                     *(self.report / name for name in ('saved-world', 'visual-review.json', 'KEEP',
                                                       'mushroom-violations.jsonl', 'preserve'))):
            with self.subTest(flag=flag):
                self.write(flag, b'')
                ship.reclaim_public_frames(self.home)
                self.assertEqual(len(self.frames(self.report)), 8)
                flag.unlink()

    def test_rejects_recent_incomplete_or_linked_files(self):
        sheet = self.report / 'contact-sheet.png'
        for data in (b'', self.png[:-4]):
            self.write(sheet, data)
            ship.reclaim_public_frames(self.home)
            self.assertEqual(len(self.frames(self.report)), 8)
        self.write(sheet, self.png)
        frames = self.report / 'progress-screenshots'
        test = frames / '95-deep-0001.png'
        os.utime(test)
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(self.report)), 8)
        test.unlink()
        test.symlink_to(sheet)
        ship.reclaim_public_frames(self.home)
        self.assertTrue(test.is_symlink())
        self.assertEqual(len(self.frames(self.report)), 8)
        test.unlink()
        self.write(test, self.png)
        moved = self.home / 'external'
        frames.rename(moved)
        frames.symlink_to(moved)
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(self.report)), 8)

    def test_busy_sweep_and_recovered_space_stop_without_holding_up_ship(self):
        with (self.bench / 'public-frame-retention.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            ship.reclaim_public_frames(self.home)
            self.assertEqual(len(self.frames(self.report)), 8)
        self.room.side_effect = [False, True]
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(self.report)), 8)

    def test_ignores_out_of_scope_and_relocated_trials(self):
        for segment in ('sealed', 'private', 'held-out'):
            run = self.report.parents[3]
            target = run.with_name(segment)
            run.rename(target)
            self.ledger.write_text(self.ledger.read_text().replace('/circle/', '/' + segment + '/'))
            moved = target / self.report.relative_to(run)
            score = moved.parent.parent / 'scored.json'
            self.write(score, dict(json.loads(score.read_text()), segment=segment))
            ship.reclaim_public_frames(self.home)
            self.assertEqual(len(self.frames(moved)), 8)
            self.ledger.write_text(self.ledger.read_text().replace('/' + segment + '/', '/circle/'))
            target.rename(run)
        self.write(self.report.parent.parent / 'scored.json',
                   dict(json.loads((self.report.parent.parent / 'scored.json').read_text()), segment='circle'))
        old = self.bench.rename(self.home / 'moved')
        self.bench.symlink_to(old)
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(self.report)), 8)
