from pathlib import Path
import hashlib
import json
import os
import sqlite3
import tempfile
import unittest

import trial_film as film


class TrialFilmTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.qa = Path(temp.name).resolve()
        self.run = 'expedition-survival.demo'
        self.report = self.qa / 'bench/runs/rev/stage/seed/attempt-standing-linux/reports' / self.run
        self.frames = self.report / 'progress-screenshots'
        self.frames.mkdir(parents=True)
        self.name = '95-deep-0001.png'
        self.png = b'\x89PNG\r\n\x1a\nframe'
        for name in (self.name, '95-deep-0010.png', 'other.png'):
            (self.frames / name).write_bytes(self.png)
        self.db = self.qa / 'knowledge/knowledge.sqlite3'
        self.db.parent.mkdir()
        with sqlite3.connect(self.db) as db:
            db.execute('CREATE TABLE run_postmortem(report PRIMARY KEY)')
            db.execute('INSERT INTO run_postmortem VALUES (?)', (str(self.report),))
        (self.report / 'visual-review.json').write_text(json.dumps({
            'class': 'missed-lighting', 'rule': 'Use the torch.', 'evidence_frames': [self.name]}))

    def test_dojo_only_counts_recent_public_film_findings_with_playable_citations(self):
        import dojo
        import time
        claims = self.qa / 'tight-loop/claims'
        claims.mkdir(parents=True)
        key = hashlib.sha256(str(self.report).encode()).hexdigest()[:24]
        path = claims / (key + '.json')
        job = dict(claim=key, why='failed', state='done', rung='stage', trial=str(self.report), finished_at=time.time())
        path.write_text(json.dumps(job))
        note = dict(cause='The scout never lit the tunnel.', tag='missed-lighting',
                    first_frame=self.name, confidence=.92)
        (self.report / 'postmortem.json').write_text(json.dumps(dict(run=self.run, film_review=note)))
        (claims / ('f' * 24 + '.json')).write_text(json.dumps(job))
        self.assertEqual(film.reviewer_tags(self.qa), [dict(drill='stage', tag='missed-lighting', count=1)])
        self.assertEqual(dojo.summary(self.qa)['verified_tags'], [])
        for change in (dict(finished_at=time.time() - 8 * 86400), dict(why='passed'), dict(state='claimed'),
                       dict(rung='other'), dict(trial=42), dict(finished_at='today')):
            path.write_text(json.dumps({**job, **change}))
            self.assertEqual(film.reviewer_tags(self.qa), [], change)
        path.write_text(json.dumps(job))
        private = self.report.parent / '.mushroom-private-benchmark'
        private.touch()
        self.assertEqual(film.reviewer_tags(self.qa), [])
        private.unlink()
        (self.frames / self.name).unlink()
        self.assertEqual(film.reviewer_tags(self.qa), [])

    def test_store_image_clones_on_mac_and_keeps_an_independent_copy(self):
        import ingest
        from unittest.mock import patch
        source = self.frames / self.name
        root = self.qa / 'multiverse'
        (root / 'assets').mkdir(parents=True)
        with patch.object(ingest, 'ROOT', root), patch.object(ingest.sys, 'platform', 'darwin'), \
                patch.object(ingest.subprocess, 'run', wraps=ingest.subprocess.run) as run:
            saved = ingest.store_image(source)
            self.assertEqual(saved, hashlib.sha256(self.png).hexdigest()[:32] + '.png')
            self.assertEqual(ingest.store_image(source), saved)
            self.assertEqual(run.call_count, 1)
            self.assertEqual(run.call_args.args[0][:2], ['/bin/cp', '-c'])
        asset = root / 'assets' / saved
        self.assertEqual(asset.stat().st_mode & 0o777, 0o600)
        self.assertFalse(source.samefile(asset))
        source.write_bytes(b'replaced')
        self.assertEqual(asset.read_bytes(), self.png)

    def test_store_image_publishes_verified_bytes_even_when_capture_changes(self):
        import ingest
        from unittest.mock import patch
        source = self.frames / self.name
        root = self.qa / 'multiverse'
        (root / 'assets').mkdir(parents=True)

        def changed(command, **kwargs):
            source.write_bytes(b'X' * len(self.png))
            Path(command[-1]).write_bytes(source.read_bytes())
            return ingest.subprocess.CompletedProcess(command, 0)

        with patch.object(ingest, 'ROOT', root), patch.object(ingest.sys, 'platform', 'darwin'), \
                patch.object(ingest.subprocess, 'run', side_effect=changed) as run:
            name = ingest.store_image(source)
            run.assert_called_once()
        self.assertEqual(name, hashlib.sha256(self.png).hexdigest()[:32] + '.png')
        self.assertEqual((root / 'assets' / name).read_bytes(), self.png)
        self.assertEqual(list((root / 'assets').iterdir()), [root / 'assets' / name])

    def test_store_image_works_without_clone_support(self):
        import ingest
        from unittest.mock import patch
        source = self.frames / self.name
        for platform in ['linux', 'darwin']:
            root = self.qa / platform
            (root / 'assets').mkdir(parents=True)
            with patch.object(ingest, 'ROOT', root), patch.object(ingest.sys, 'platform', platform), \
                    patch.object(ingest.subprocess, 'run', side_effect=OSError('unsupported')) as run:
                name = ingest.store_image(source)
                self.assertEqual(run.call_count, int(platform == 'darwin'))
                self.assertEqual((root / 'assets' / name).read_bytes(), self.png)
                link = self.qa / (platform + '.png')
                link.symlink_to(source)
                self.assertEqual(ingest.store_image(link), '')

    def test_indexed_creative_failures_are_imported_and_playable_on_both_hosts(self):
        import audit
        import ingest
        from unittest.mock import patch
        root = self.qa / 'multiverse'
        (root / 'assets').mkdir(parents=True)
        base = self.qa / 'bench/creative' / ('b' * 40) / 'creative-cave'
        with sqlite3.connect(self.db) as index, audit.connect(':memory:') as db:
            db.executescript(audit.SCHEMA)
            index.execute('DROP TABLE run_postmortem')
            index.execute('CREATE TABLE run_postmortem(report PRIMARY KEY,host,finished_at)')
            for host in ('mac', 'linux'):
                run = 'expedition-survival.' + host
                path = base / 'seed--42' / ('20261218T014116.003200Z-standing-' + host)
                report = (path / 'reports' if host == 'linux' else path) / run
                (report / 'progress-screenshots').mkdir(parents=True)
                (report / 'progress-screenshots' / self.name).write_bytes(self.png)
                (report / 'contact-sheet.png').write_bytes(self.png)
                (report / 'status').write_text('failed')
                (report / 'playtest.log').write_text('[2026-12-18T01:41:16Z] Result | Run stopped. Blocked.\n')
                index.execute("INSERT INTO run_postmortem VALUES (?, ?, datetime('now'))", (str(report), host))
                index.commit()
                self.assertEqual(film.public_report(self.qa, run), report)
                self.assertEqual(film.manifest(self.qa, run)['frames'], [self.name])
                self.assertEqual(film.frame(self.qa, run, self.name), self.png)
                for marker in ('.mushroom-private-benchmark', '.mushroom-text-only'):
                    flag = base / marker
                    flag.touch()
                    self.assertIsNone(film.manifest(self.qa, run))
                    self.assertIsNone(film.frame(self.qa, run, self.name))
                    with patch.object(ingest, 'QA', self.qa), patch.object(ingest, 'ROOT', root):
                        ingest.import_benchmark_failure_sheets(db)
                    self.assertFalse(list((root / 'assets').iterdir()))
                    flag.unlink()
            with patch.object(ingest, 'QA', self.qa), patch.object(ingest, 'ROOT', root):
                ingest.import_benchmark_failure_sheets(db)
            self.assertEqual({r['run_id'] for r in db.execute("SELECT run_id FROM records")},
                             {'expedition-survival.mac', 'expedition-survival.linux'})

    def test_creative_films_require_a_unique_public_standing_path(self):
        root = self.qa / 'bench/creative' / ('a' * 40)
        with sqlite3.connect(self.db) as db:
            for branch in ('held-out/seed-1/20261218T014116.003200Z-standing-mac',
                           'creative-cave/seed-1/experiment', 'creative-cave/seed-1/20261218T014116.003200Z-standing-linux'):
                report = root / branch / self.run
                report.mkdir(parents=True)
                db.execute('UPDATE run_postmortem SET report=?', (str(report),))
                db.commit()
                self.assertIsNone(film.public_report(self.qa, self.run))
            report = root / 'creative-cave/seed-1/20261218T014116.003200Z-standing-mac' / self.run
            report.parent.mkdir()
            report.symlink_to(self.report, target_is_directory=True)
            db.execute('UPDATE run_postmortem SET report=?', (str(report),))
            db.commit()
            self.assertIsNone(film.public_report(self.qa, self.run))
            report.unlink()
            report.mkdir()
            db.execute('INSERT INTO run_postmortem VALUES (?)', (str(self.report),))
            db.commit()
            self.assertIsNone(film.public_report(self.qa, self.run))

    def test_public_linux_benchmark_without_standing_suffix_remains_visible(self):
        folder = self.qa / 'bench/runs' / ('d' * 40) / 'S2-iron/seed--42/20261222T183351.692620Z/reports'
        folder.mkdir(parents=True)
        report = self.report.rename(folder / self.run)
        with sqlite3.connect(self.db) as db:
            db.execute("UPDATE run_postmortem SET report=?", (str(report),))
        self.assertEqual(film.frame(self.qa, self.run, self.name), self.png)
        (folder.parent / '.mushroom-text-only').touch()
        self.assertIsNone(film.manifest(self.qa, self.run))

    def test_only_reviewed_public_frames_and_notes(self):
        view = film.manifest(self.qa, self.run)
        self.assertEqual(view['frames'], [self.name, '95-deep-0010.png'])
        self.assertEqual(view['notes'], {self.name: 'Use the torch.'})
        self.assertNotIn(str(self.qa), json.dumps(view))
        self.assertEqual(film.frame(self.qa, self.run, self.name), self.png)
        for name in ('../' + self.name, 'other.png', 'game.log'):
            self.assertIsNone(film.frame(self.qa, self.run, name))

    def test_imported_unscored_practice_requires_original_public_receipt(self):
        revision = 'a' * 40
        attempt = '20261206T004352.218260Z-standing-mac'
        report = self.qa / 'bench/runs' / revision / 'stage/seed-123' / attempt / self.run
        report.parent.mkdir(parents=True)
        self.report.rename(report)
        (report / 'status').write_text('failed')
        with sqlite3.connect(self.db) as db:
            db.execute('DELETE FROM run_postmortem')
        audit = self.qa / 'multiverse/audit.sqlite3'
        audit.parent.mkdir()
        with sqlite3.connect(audit) as db:
            db.execute('CREATE TABLE imports(source PRIMARY KEY)')
            db.execute('INSERT INTO imports VALUES (?)', (str(report),))
        receipt = self.qa / 'bench/results' / revision / (attempt + '.json')
        receipt.parent.mkdir(parents=True)
        trial = dict(host='mac', outcome='fail-harness', report=str(report))
        data = dict(revision=revision, run_id=attempt, standing_backlog='prepared-practice',
                    finished_at='2026-12-06T01:00:33Z', segments={'stage': dict(runs=[trial])})
        self.assertIsNone(film.manifest(self.qa, self.run))
        receipt.write_text(json.dumps(data))
        self.assertEqual(film.frame(self.qa, self.run, self.name), self.png)
        flag = report.parent / '.mushroom-text-only'
        flag.touch()
        self.assertIsNone(film.manifest(self.qa, self.run))
        flag.unlink()
        for invalid in (dict(scope='held-out'), dict(standing_backlog='other'), dict(revision='b' * 40),
                        dict(run_id='different'), dict(finished_at=''), dict(segments=None),
                        dict(segments={'stage': dict(runs=[{**trial, 'report': 'different'}])})):
            receipt.write_text(json.dumps({**data, **invalid}))
            self.assertIsNone(film.manifest(self.qa, self.run), invalid)
        target = receipt.rename(self.qa / 'other.json')
        target.write_text(json.dumps(data))
        receipt.symlink_to(target)
        self.assertIsNone(film.manifest(self.qa, self.run))
        with sqlite3.connect(self.db) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM run_postmortem').fetchone()[0], 0)

    def test_independent_review_of_an_archived_timeline_frame(self):
        # lHZYY4 predates deep recording. Its original timeline images are still playable.
        for frame in self.frames.glob('95-deep-*.png'):
            frame.unlink()
        photo = self.frames / '90-timeline-gameplay-1796518104.png'
        photo.write_bytes(self.png)
        shot = self.report / 'screenshots' / '0000_expedition-survival-failure.png'
        shot.parent.mkdir()
        shot.write_bytes(self.png)
        note = dict(first_frame=photo.name, cause='Tunnel unlit.', tag='dark-no-light', confidence=.95)
        def cause(item):
            (self.report / 'postmortem.json').write_text(json.dumps(dict(run=self.run, film_review=item)))
            return film.manifest(self.qa, self.run).get('cause')
        self.assertEqual(cause(note)['first_frame'], photo.name)
        self.assertIsNone(cause({**note, 'first_frame': shot.name}))
        self.assertIsNone(cause({**note, 'confidence': False}))
        (self.frames / self.name).write_bytes(self.png)
        self.assertIsNone(cause(note))

    def test_cause_matches_the_current_review_frame_and_run(self):
        path = self.report / 'postmortem.json'
        note = dict(first_frame=self.name, cause='The player dug in darkness.', tag='missed-lighting',
                    seconds_from_first_frame=3.5, private_data='never export')
        path.write_text(json.dumps(dict(run=self.run, film_review=note)))
        view = film.manifest(self.qa, self.run)
        self.assertEqual(view['cause'], {k: v for k, v in note.items() if k != 'private_data'})
        self.assertEqual(view['notes'][self.name], 'Use the torch.')
        for run, change in [('other', {}), (self.run, dict(tag='wrong-tool')),
                            (self.run, dict(first_frame='95-deep-0010.png')), (self.run, dict(cause=[]))]:
            path.write_text(json.dumps(dict(run=run, film_review={**note, **change})))
            self.assertIsNone(film.manifest(self.qa, self.run).get('cause'))
        path.write_text('{')
        self.assertTrue(film.manifest(self.qa, self.run)['frames'])

    def test_finding_can_have_its_own_frame_without_a_coaching_suggestion(self):
        path = self.report / 'postmortem.json'
        note = dict(first_frame='95-deep-0010.png', cause='The ceiling blocked the stairs.',
                    tag='blocked-headroom', confidence=0.88, seconds_from_first_frame=12)
        path.write_text(json.dumps(dict(run=self.run, film_review=note)))
        # A suggestion on an earlier frame is separate evidence.
        view = film.manifest(self.qa, self.run)
        self.assertEqual(view['cause']['first_frame'], note['first_frame'])
        self.assertEqual(view['notes'], {self.name: 'Use the torch.'})
        (self.report / 'visual-review.json').unlink()
        view = film.manifest(self.qa, self.run)
        self.assertEqual(view['cause']['cause'], note['cause'])
        self.assertEqual(view['notes'], {})
        for change in (dict(confidence=True), dict(confidence=-1), dict(tag='not a class'),
                       dict(first_frame='95-deep-0009.png'), dict(cause='two\nlines')):
            path.write_text(json.dumps(dict(run=self.run, film_review={**note, **change})))
            self.assertNotIn('cause', film.manifest(self.qa, self.run))

    def test_public_mac_visual_replay_needs_completed_claim_and_live_privacy_check(self):
        from unittest.mock import patch
        import ingest
        import audit
        trial = self.qa / 'bench/runs' / ('a' * 40) / 'rung/seed/20261218T123721.384673Z-visual-dodge'/ self.run
        trial.parent.mkdir(parents=True)
        self.report.rename(trial)
        with sqlite3.connect(self.db) as db:
            db.execute('DELETE FROM run_postmortem')
        claims = self.qa / 'tight-loop/claims'
        claims.mkdir(parents=True)
        key = hashlib.sha256(str(trial).encode()).hexdigest()[:24]
        claim = claims / (key + '.json')
        job = dict(claim=key, state='claimed', why='failed', trial=str(trial), revision='a'*40, rung='rung')
        claim.write_text(json.dumps(job))
        (trial/'status').write_text('failed')
        (trial/'contact-sheet.png').write_bytes(self.png)
        (trial/'playtest.log').write_text('Result | Run stopped.')
        root = self.qa / 'multiverse'
        (root / 'assets').mkdir(parents=True)
        with sqlite3.connect(root / 'audit.sqlite3') as db, patch.object(ingest, 'QA', self.qa), patch.object(ingest, 'ROOT', root):
            db.executescript(audit.SCHEMA)
            ingest.import_benchmark_failure_sheets(db)
            self.assertFalse(db.execute('SELECT count(*) FROM records').fetchone()[0])
            claim.write_text(json.dumps(dict(job, state='done')))
            ingest.import_benchmark_failure_sheets(db)
            self.assertEqual(db.execute("SELECT platform FROM records WHERE kind='run'").fetchone(), ('Mac · Java',))
        self.assertEqual(film.frame(self.qa, self.run, self.name), self.png)
        (trial.parent / '.mushroom-private-benchmark').touch()
        self.assertIsNone(film.frame(self.qa, self.run, self.name))

    def test_bad_notes_do_not_hide_playable_mac_frames(self):
        mac = self.report.parents[1] / self.run
        self.report.rename(mac)
        with sqlite3.connect(self.db) as db:
            db.execute("UPDATE run_postmortem SET report=?", (str(mac),))
        (mac / 'visual-review.json').write_text('{')
        for second, name in enumerate((self.name, '95-deep-0010.png')):
            os.utime(mac / 'progress-screenshots' / name, (1, 1 + second * 5))
        view = film.manifest(self.qa, self.run)
        self.assertEqual(view['notes'], {})
        self.assertEqual(view['elapsed'], [0, 5])

    def test_privacy_checked_again_after_manifest(self):
        self.assertTrue(film.manifest(self.qa, self.run))
        for marker in ('.mushroom-private-benchmark', '.mushroom-text-only'):
            flag = self.report.parents[3] / marker
            flag.touch()
            self.assertIsNone(film.manifest(self.qa, self.run))
            self.assertIsNone(film.frame(self.qa, self.run, self.name))
            flag.unlink()
        frame = self.frames / self.name
        frame.unlink()
        frame.symlink_to(self.frames / 'other.png')
        self.assertIsNone(film.frame(self.qa, self.run, self.name))
        self.assertNotIn(self.name, film.manifest(self.qa, self.run)['frames'])
        with sqlite3.connect(self.db) as db:
            db.execute("DELETE FROM run_postmortem")
        self.assertIsNone(film.manifest(self.qa, self.run))
