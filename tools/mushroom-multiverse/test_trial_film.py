from pathlib import Path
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
