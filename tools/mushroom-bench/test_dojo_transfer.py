import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from dojo_transfer import NATURAL_SUITE, compare_dojo


class DojoTransferTest(unittest.TestCase):
    def test_win_cannot_hide_a_guard_regression(self):
        with TemporaryDirectory() as folder:
            def arm(drill, name, score, *, chat=True):
                path = Path(folder) / f'{drill}-{name}'
                rows = [dict(drill=drill, source_revision=name, platform='mac', arm='fixed',
                             origin='assisted', committed_profile=True, session_seed=301, arena=k,
                             level=2, fingerprint=f'{k:016x}', fps_cap=60, hud_debug=True, chat_debug=chat,
                             tick_rate=20, bridge_sha256='e' * 64, score=score) for k in range(12)]
                path.write_text(''.join(json.dumps(row) + '\n' for row in rows))
                return path

            win = (arm('walk', 'base', 40), arm('walk', 'candidate', 60))
            guard = (arm('parkour', 'base', 75), arm('parkour', 'candidate', 74))
            self.assertEqual(compare_dojo([win], 'base', 'candidate', 'mac')['walk']['mean_gain'], 20)
            with self.assertRaisesRegex(ValueError, 'regressed'):
                compare_dojo([win, guard], 'base', 'candidate', 'mac')
            with self.assertRaisesRegex(ValueError, 'chat settings must match'):
                compare_dojo([(win[0], arm('walk', 'candidate', 60, chat=False))], 'base', 'candidate', 'mac')
        definitions = Path(__file__).with_name('segments.json')
        self.assertEqual(NATURAL_SUITE, {entry['id'] for entry in json.loads(definitions.read_text())})
