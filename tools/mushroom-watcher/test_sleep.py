import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import sleep


class RecallTest(unittest.TestCase):
    def test_recalls_general_and_matching_lessons_most_backed_first(self):
        lessons = [{'when': 'any', 'lesson': 'Take a concrete step when idle.', 'seen': 10},
                   {'when': 'underwater', 'lesson': 'Check for a ceiling before swimming up.', 'seen': 3},
                   {'when': 'end fight', 'lesson': 'Crystals before the dragon.', 'seen': 6}]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'lessons.json'
            path.write_text(json.dumps(lessons))
            with mock.patch.object(sleep, 'LESSONS', path):
                recalled = sleep.recall('clear-caged-crystals', 'stuck underwater, air low').splitlines()
        self.assertEqual(recalled, ['- (any) Take a concrete step when idle.',
                                    '- (underwater) Check for a ceiling before swimming up.'])

    def test_rung_from_report_path(self):
        report = Path('/runs/pin/clear-caged-crystals/seed-1/attempt/expedition-survival.abc')
        self.assertEqual(sleep.rung_of(report), 'clear-caged-crystals')


if __name__ == '__main__':
    unittest.main()
