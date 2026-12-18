import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


@unittest.skipUnless(shutil.which('zsh'), 'The trial reviewer runs under zsh')
class ReviewTrialTests(unittest.TestCase):
    def test_matching_native_score_explains_a_disconnected_controller(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            trial = root / 'reports' / 'expedition-survival.JXa7Ao'
            trial.mkdir(parents=True)
            (trial / 'controller.log').write_text('TypeError: fetch failed\n')
            script = Path(__file__).with_name('review_trial.sh')

            def review():
                return subprocess.check_output(['zsh', str(script), str(trial)], text=True,
                                               env={**os.environ, 'TIGHT_LOOP_HOME': directory})

            (trial / 'actions.jsonl').write_text('')
            (trial / 'game.log').write_text('[17:58:54] [Server thread/INFO] Player0 tried to swim in lava\n')
            self.assertIn('verified death:lava', review())
            score = root / 'scored.json'
            reason = 'The Survival controller did not finish the selected stage within its window'
            row = {'report': str(trial.relative_to(root)), 'outcome': 'timeout', 'category': reason}
            score.write_text(json.dumps(row))
            self.assertIn(f' | {reason} | sheet: none', review())
            for invalid in ('{', json.dumps({**row, 'report': 'reports/expedition-survival.other'}),
                            json.dumps({**row, 'outcome': 'pass', 'category': None})):
                score.write_text(invalid)
                self.assertIn(' | TypeError: fetch failed | sheet: none', review())

    def test_native_sequence_fills_an_empty_recording(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            review = root / 'review_trial.sh'
            shutil.copy(Path(__file__).with_name(review.name), review)
            (root / 'sweep.py').write_text("print('example')")
            contact = root / 'contact_sheet'
            contact.write_text('#!/bin/sh\noutput=$1\nshift 3\nprintf "%s\\n" "$@" > "$output"\n')
            contact.chmod(0o755)
            trial = root / 'expedition-survival.example'
            native = trial / 'screenshots'
            native.mkdir(parents=True)
            shots = [native / f'{i:04d}_expedition-survival-forest-fire-{stage}.png'
                     for i, stage in enumerate(('ignition', 'threat', 'outcome'))]
            for shot in shots:
                shot.touch()
            (native / 'private.png').touch()
            (native / '9999_expedition-survival-link.png').symlink_to(shots[0])

            def frames():
                result = subprocess.check_output(['zsh', str(review), str(trial)], text=True,
                                                 env={**os.environ, 'TIGHT_LOOP_HOME': directory})
                return list(map(Path, Path(result.split('sheet: ')[-1].strip()).read_text().splitlines()))

            self.assertEqual(frames(), shots)
            deep = trial / 'progress-screenshots' / '95-deep-01.png'
            deep.parent.mkdir()
            deep.touch()
            self.assertEqual(frames(), [deep, shots[-1]])
