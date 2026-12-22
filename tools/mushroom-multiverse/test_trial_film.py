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

    def test_only_reviewed_public_frames_and_notes(self):
        view = film.manifest(self.qa, self.run)
        self.assertEqual(view['frames'], [self.name, '95-deep-0010.png'])
        self.assertEqual(view['notes'], {self.name: 'Use the torch.'})
        self.assertNotIn(str(self.qa), json.dumps(view))
        self.assertEqual(film.frame(self.qa, self.run, self.name), self.png)
        for name in ('../' + self.name, 'other.png', 'game.log'):
            self.assertIsNone(film.frame(self.qa, self.run, name))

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
