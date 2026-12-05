import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from parkour_transfer import verify_parkour_transfer


class ParkourTransferTest(unittest.TestCase):
    def test_requires_distinct_matched_exact_revision_improvements(self):
        with TemporaryDirectory() as folder:
            baseline = Path(folder) / 'base.jsonl'
            candidate = Path(folder) / 'candidate.jsonl'
            profile = {'turnWithTravel': True}
            base = 'a' * 40
            challenger = 'b' * 40

            def rows(revision, score):
                return [dict(source_revision=revision, drill='parkour', arm='fixed', origin='assisted',
                             dogVariant=False, platform='mac', session_seed=6301, arena=index, level=1,
                             fingerprint=f'{index:016x}', score=score, hud_debug=True, fps_cap=60, params=profile,
                             bridge_sha256='d' * 64, tick_rate=20)
                        for index in range(12)]

            def write(path, records):
                path.write_text(''.join(json.dumps(row) + '\n' for row in records))

            before = rows(base, 50)
            after = rows(challenger, 70)
            write(baseline, before)
            write(candidate, after)

            def check():
                return verify_parkour_transfer(baseline, candidate, base, challenger, 'mac', profile, profile)

            self.assertEqual(check()['mean_gain'], 20)
            for field, value in (('level', 3), ('hud_debug', False), ('score', 50),
                                 ('source_revision', 'c' * 40), ('params', {})):
                with self.subTest(field=field):
                    write(candidate, [{**row, field: value} for row in after])
                    with self.assertRaises(ValueError):
                        check()
