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

    def mac_trial(self, lane):
        self.ledger.write_bytes(b'')
        source = self.trial(2)
        run = self.bench / lane / self.revision / 'circle' / 'seed-2' / 'timestamp-standing-mac'
        run.mkdir(parents=True)
        report = source.rename(run / source.name)
        self.ledger.write_text(self.ledger.read_text().replace(str(source), str(report)))
        row = dict(host='mac', outcome='pass', returncode=0, timed_out=False, report=str(report), seed=2)
        creative = lane == 'creative'
        receipt = (run / 'creative-result.json' if creative else
                   self.bench / 'results' / self.revision / f'{run.name}.json')
        segment = 'noelle-play' if creative else 'circle'
        self.write(receipt, dict(revision=self.revision, run_id=run.name, scenario='circle' if creative else None,
                   finished_at='2020-03-02T01:01:01+00:00',
                   segments={segment: {'k': 1, 'pass': 1, 'invalid': False, 'runs': [row]}}))
        digest = hashlib.sha256(os.fsencode(report)).hexdigest()
        return report, receipt, self.home / 'chief-of-staff/standing-reviews' / digest

    def test_mac_requires_review_acknowledgment_and_exact_score_in_each_lane(self):
        for lane in ('creative', 'runs'):
            with self.subTest(lane=lane):
                report, receipt, ack = self.mac_trial(lane)
                ship.reclaim_public_frames(self.home)
                self.assertEqual(len(self.frames(report)), 8)
                self.write(ack, b'')
                original = receipt.read_bytes()
                ship.reclaim_public_frames(self.home)
                ship.reclaim_public_frames(self.home)
                self.assertEqual(len(self.frames(report)), 4)
                self.assertEqual(receipt.read_bytes(), original)
                self.assertEqual((report / 'contact-sheet.png').read_bytes(), self.png)
                self.assertEqual((report / 'actions.jsonl').read_bytes(), b'{}\n')
        self.assertEqual(len(self.audit.read_text().splitlines()), 2)

    def test_mac_does_not_infer_a_pass_from_the_ledger_alone(self):
        report, receipt, ack = self.mac_trial('creative')
        self.write(ack, b'')
        record = json.loads(receipt.read_bytes())
        summary = record['segments']['noelle-play']
        row = summary['runs'][0]
        for field, changes in ((record, [dict(scenario='other'), dict(revision='c' * 40), dict(run_id='other'),
                                         dict(finished_at='2099-01-01T00:00:00Z'), dict(segments={})]),
                               (summary, [dict(k=2), {'pass': 0}, dict(invalid=True), dict(runs=[row, row])]),
                               (row, [dict(host='linux'), dict(report='other'), dict(outcome='fail-bot'),
                                      dict(seed=0), dict(timed_out=True), dict(returncode=1)])):
            for change in changes:
                with self.subTest(change=change), patch.dict(field, change):
                    self.write(receipt, record)
                    ship.reclaim_public_frames(self.home)
                    self.assertEqual(len(self.frames(report)), 8)
        self.write(receipt, record)
        os.utime(receipt)
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(report)), 8)
        self.write(receipt, record)
        receipt.symlink_to(receipt.rename(self.home / 'other.json'))
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(report)), 8)

    def test_mac_rejects_redirected_scores_and_unrelated_segments(self):
        report, receipt, ack = self.mac_trial('runs')
        self.write(ack, b'')
        record = json.loads(receipt.read_bytes())
        self.write(receipt, dict(record, segments={'other': record['segments']['circle']}))
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(report)), 8)
        self.write(receipt, record)
        results = self.bench / 'results'
        results.symlink_to(results.rename(self.home / 'elsewhere'))
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(report)), 8)

    def frames(self, report):
        return sorted(path.name for path in (report / 'progress-screenshots').iterdir())

    def reviewed_trial(self):
        self.old = time.time() - 4 * 86400
        self.ledger.write_bytes(b'')
        self.report = report = self.trial(2)
        row = json.loads(self.ledger.read_text())
        self.write(self.ledger, dict(row, reason='slow', why='slow', id='public2', rung='circle'))
        self.write(report / 'postmortem.json', dict(run=report.name, contact_sheet='contact-sheet.png',
                   findings=[{'category': 'pacing', 'frame': '95-deep-0026.png'}]))
        for index in range(7, 80):
            self.write(report / 'progress-screenshots' / f'95-deep-{index:04}.png', self.png)
        digest = hashlib.sha256(os.fsencode(report)).hexdigest()
        claim = self.home / 'tight-loop/claims' / (digest[:24] + '.json')
        ack = self.home / 'chief-of-staff/standing-reviews' / digest
        review = report / 'visual-review.json'
        sheet = self.home / 'tight-loop/sheets/public2.png'
        self.write(claim, dict(state='done', trial=str(report), claim=digest[:24], revision=self.revision,
                   id='public2', rung='circle', evidence=str(report), sheet=str(sheet)))
        self.write(review, {'class': 'slow', 'rule': 'Look up', 'player_would': 'Climb', 'confidence': 1,
                            'evidence_frames': ['95-deep-0005.png']})
        self.write(ack, b'')
        self.write(sheet, self.png)
        return claim, ack, review, sheet

    def test_reviewed_pass_keeps_both_sheet_sources_and_every_named_frame(self):
        claim, ack, review, sheet = self.reviewed_trial()
        original = {p: p.read_bytes() for p in (claim, ack, review, sheet, self.report / 'contact-sheet.png')}
        ship.reclaim_public_frames(self.home)
        frames = self.frames(self.report)
        self.assertLess(len(frames), 81)
        sources = {i * n // 11 for i in range(12) for n in (79, 80) if i * n // 11 < 80}
        for index in sources | {0, 1, 5, 26, 78, 79}:
            self.assertIn(f'95-deep-{index:04}.png', frames)
        self.assertIn('final.png', frames)
        self.assertEqual({p: p.read_bytes() for p in original}, original)
        ship.reclaim_public_frames(self.home)
        record = json.loads(self.audit.read_text())
        self.assertEqual(record['kept'], [n for n in frames if n != 'final.png'])
        self.assertEqual(record['evidence'], {'95-deep-0005.png': hashlib.sha256(self.png).hexdigest()})

    def test_reviewed_pass_requires_a_settled_matching_completed_claim_and_valid_evidence(self):
        claim, ack, review, sheet = self.reviewed_trial()
        for p, changes in ((claim, [{'state': 'claimed'}, {'state': 'expired'}, {'state': 'escalated'},
                                    {'trial': 'elsewhere'}, {'evidence': 'elsewhere'}, {'claim': 'unrelated'},
                                    {'revision': 'b' * 40}, {'id': 'other'}, {'rung': 'other'}]),
                           (review, [{'evidence_frames': []}, {'evidence_frames': ['95-deep-1001.png']}]),
                           (self.ledger, [{'why': 'stuck'}, {'status': 'failed'}, {'outcome': 'fail-bot'}])):
            original = json.loads(p.read_text())
            for change in changes:
                with self.subTest(change=change):
                    self.write(p, dict(original, **change))
                    ship.reclaim_public_frames(self.home)
                    self.assertEqual(len(self.frames(self.report)), 81)
            self.write(p, original)
        for p in (self.report / 'KEEP', self.report / 'mushroom-violations.jsonl', self.report / 'saved-world',
                  self.report.parent / '.mushroom-private-benchmark'):
            self.write(p, b'')
            ship.reclaim_public_frames(self.home)
            self.assertEqual(len(self.frames(self.report)), 81)
            p.unlink()
        for p in (claim, ack, review, sheet, self.report / 'progress-screenshots/95-deep-0025.png'):
            old = p.read_bytes()
            p.unlink()
            if not p.name.startswith('95-deep-'):
                ship.reclaim_public_frames(self.home)
                self.assertEqual(len(self.frames(self.report)), 81)
            self.write(p, old)
            os.utime(p, (time.time() - 86400,) * 2)
            ship.reclaim_public_frames(self.home)
            self.assertEqual(len(self.frames(self.report)), 81)
            self.write(p, old)
        self.assertFalse(self.audit.exists() and self.audit.stat().st_size)

    def test_reopened_claim_stops_retention_at_the_last_check(self):
        claim, _, _, _ = self.reviewed_trial()
        import frame_retention
        plan = frame_retention.reviewed_sample

        def reopen(*args):
            claim.write_text('{"state":"claimed"}')
            return plan(*args)

        with patch.object(frame_retention, 'reviewed_sample', side_effect=reopen):
            ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(self.report)), 81)

    def earlier_sample(self, report, **overrides):
        record = dict(at=self.old, report=str(report.relative_to(self.home)), evidence={},
                      kept=self.frames(report)[:-1], sheet_sha256=hashlib.sha256(self.png).hexdigest())
        with self.audit.open('a') as out:
            out.write(json.dumps({**record, **overrides}) + '\n')

    def test_finish_earlier_unmarked_sample_only_after_rechecking_the_same_clean_pass(self):
        self.earlier_sample(self.report)
        marked = self.trial(2)
        self.earlier_sample(marked, evidence={'95-deep-0002.png': 'retained'})
        self.earlier_sample(self.trial(3), sheet_sha256='changed')
        self.earlier_sample(self.trial(4), kept=self.frames(self.report)[1:-1])
        self.earlier_sample(self.trial(5), at=time.time())
        claimed = self.trial(6)
        self.earlier_sample(claimed)
        self.write(claimed / 'KEEP', b'')
        self.earlier_sample(self.trial(7), evidence=None)
        self.earlier_sample(self.trial(8), at=None)
        self.earlier_sample(self.trial(9), at=0)
        duplicate = self.trial(10)
        self.earlier_sample(duplicate)
        self.earlier_sample(duplicate)
        ship.reclaim_public_frames(self.home)
        self.assertEqual(self.frames(self.report), ['95-deep-0000.png', '95-deep-0003.png',
                                                    '95-deep-0006.png', 'final.png'])
        for line in self.ledger.read_text().splitlines()[1:]:
            self.assertEqual(len(self.frames(Path(json.loads(line)['trial']))), 8)
        self.assertEqual((self.report / 'contact-sheet.png').read_bytes(), self.png)
        self.assertEqual((self.report / 'actions.jsonl').read_bytes(), b'{}\n')
        records = [json.loads(line) for line in self.audit.read_text().splitlines()]
        self.assertEqual(len(records), 12)
        self.assertEqual(records[-1]['removed'], 4)
        self.assertEqual(records[-1]['sheet_sha256'], records[0]['sheet_sha256'])
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.audit.read_text().splitlines()), 12)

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

    def test_only_settled_quick_passes_leave_the_six_hour_review_window(self):
        self.old = time.time() - 7 * 3600
        settled = self.trial(2)
        self.old = time.time() - 5 * 3600
        recent = self.trial(3)
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(settled)), 4)
        self.assertEqual(len(self.frames(recent)), 8)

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

    def release_trial(self, job, n, revision):
        report = self.trial(n)
        run = report.parent.parent
        job.parent.mkdir(parents=True, exist_ok=True)
        run.rename(job)
        score = json.loads((job / 'scored.json').read_text())
        score.update(revision=revision, origin='assisted', segment='reach-portal-room', seed=31,
                     fixture='seed-31-' + 'a' * 16, fixture_sha256='a' * 64, restore_sha256='d' * 64)
        self.write(job / 'scored.json', score)
        with self.releases.open('a') as log:
            log.write(json.dumps(dict(root=str(job), job=score['job'], at=self.old)) + '\n')
        self.ledger.write_bytes(b'')
        return job / score['report']

    def qualified_run(self):
        self.old = time.time() - 3 * 86400
        root = self.home / 'releases/main-qualification' / self.revision
        proof = root / 'linux-x0ubcm52/qualification.json'
        report = self.release_trial(proof.parent / 'run', 8, self.revision)
        log = report / 'playtest.log'
        self.write(proof, dict(source='main', revision=self.revision, target='linux-java',
                               smoke=dict(log=str(log), sha256=hashlib.sha256(log.read_bytes()).hexdigest(),
                                          exit_code=0, marker='Verification | The native game test passed.')))
        self.write(root / 'linux.json', dict(revision=self.revision, state='qualified', receipt=str(proof)))
        return report

    def finished_pair(self):
        self.old = time.time() - 3 * 86400
        work = self.home / 'releases/java-comparisons' / ('b' * 64)
        stage, fixture = 'reach-portal-room', 'seed-31-' + 'a' * 16
        plan = dict(host='linux', stages=[stage], base=self.revision, candidate='e' * 40)
        reports = [self.release_trial(work / f'{stage}-{fixture}-{side}', n, plan[side])
                   for n, side in enumerate(('base', 'candidate'), 2)]
        self.write(work / 'plan.json', plan)
        self.write(work / 'summary.json', {stage: dict(pairs=1, complete=True)})
        self.write(work / f'{stage}-pairs.json', [
            dict(fixture=fixture, fixture_sha256='a' * 64, seed=31, base='pass', candidate='pass')])
        return reports

    def test_released_smoke_and_clean_pair_keep_both_sheets_and_three_native_frames_each(self):
        reports = [self.qualified_run(), *self.finished_pair()]
        ship.reclaim_public_frames(self.home, limit=1)
        self.assertEqual(sorted(len(self.frames(report)) for report in reports), [4, 8, 8])
        ship.reclaim_public_frames(self.home)
        ship.reclaim_public_frames(self.home)
        for report in reports:
            self.assertEqual(len(self.frames(report)), 4)
            self.assertEqual((report / 'contact-sheet.png').read_bytes(), self.png)
            self.assertTrue((report / 'postmortem.json').is_file())
        self.assertEqual(len(self.audit.read_text().splitlines()), 3)

    def test_retain_entire_comparison_if_either_side_is_unsettled_or_different(self):
        reports = self.finished_pair()
        report = reports[1]
        job = report.parent.parent
        work = job.parent
        for path, update in [
                (work / 'summary.json', {'reach-portal-room': {'complete': False}}),
                (work / 'plan.json', {'candidate': 'f' * 40}),
                (job / 'scored.json', {'fixture_sha256': 'c' * 64}),
                (job / 'scored.json', {'restore_sha256': 'c' * 64}),
                (job / 'scored.json', {'outcome': 'fail-bot'}),
                (job / 'scored.json', {'job': 'linux-not-returned'}),
                (job / 'scored.json', {'report': 'reports/../../surprise'}),
                (report / 'postmortem.json', {'findings': ['idle']})]:
            with self.subTest(path=path, update=update):
                old = json.loads(path.read_text())
                self.write(path, {**old, **update})
                ship.reclaim_public_frames(self.home)
                self.assertEqual([len(self.frames(p)) for p in reports], [8, 8])
                self.write(path, old)
        self.write(job / '.mushroom-private-benchmark', {})
        ship.reclaim_public_frames(self.home)
        self.assertEqual([len(self.frames(p)) for p in reports], [8, 8])

    def test_qualification_requires_matching_receipt_and_native_log(self):
        report = self.qualified_run()
        root = report.parents[3]
        old = json.loads((root / 'linux.json').read_text())
        self.write(root / 'linux.json', {**old, 'state': 'waiting'})
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(report)), 8)
        self.write(root / 'linux.json', old)
        self.write(report / 'playtest.log', b'New log\nVerification | The native game test passed.\n')
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(report)), 8)

    def test_release_sweep_requires_a_cold_matching_collection_and_no_claim(self):
        report = self.qualified_run()
        digest = hashlib.sha256(os.fsencode(report)).hexdigest()
        claim = self.home / 'tight-loop/claims' / (digest[:24] + '.json')
        self.write(claim, {})
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(report)), 8)
        claim.unlink()
        score = report.parents[1] / 'scored.json'
        os.utime(score, None)
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(report)), 8)
        os.utime(score, (self.old, self.old))
        self.releases.write_text(self.releases.read_text().replace(str(report.parents[1]), str(report)))
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(report)), 8)

    def test_release_sweep_never_follows_a_redirected_output(self):
        report = self.qualified_run()
        moved = report.rename(self.home / 'unrelated')
        report.symlink_to(moved, target_is_directory=True)
        ship.reclaim_public_frames(self.home)
        self.assertEqual(len(self.frames(moved)), 8)
