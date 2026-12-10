import json
from hashlib import sha256
from pathlib import Path
import tempfile
import unittest

from tight_loop import discover_replays


class ReplayReceiptTest(unittest.TestCase):
    def test_native_linux_archive_is_linked_once_to_its_public_failed_start(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory).resolve()
            runs = home / 'bench/runs'
            revision, candidate = 'a' * 40, 'b' * 40
            rung = 'earn-blaze-rod'
            tag = sha256(('d' * 64 + 'c' * 64).encode()).hexdigest()[:16]
            fixture = f'seed-123-{tag}'
            original = runs / revision / rung / fixture / 'stamp/expedition-survival.original'
            original.mkdir(parents=True)
            archive = home / 'feature-evidence/blaze' / candidate / 'original'
            root = archive / 'run'
            report = root / 'reports/expedition-survival.replayed'
            report.mkdir(parents=True)

            def write(path, value):
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(value))

            rows = [dict(event='trial', at='2026-12-09T01:00:00+00:00', rung=rung,
                         revision=revision, trial=str(original), status='failed')]
            write(archive / 'complete.json', dict(host='linux', report=str(report), revision=candidate, fixture=fixture))
            write(home / f'bench/ladders/mac/v3/practice/{rung}/{fixture}/fixture.json',
                  dict(origin='assisted', seed=123, sha256_of_tar='c' * 64, restore_sha256='d' * 64))
            request = dict(revision=candidate, segment=rung, seed=123, fixture=fixture,
                           fixture_sha256='c' * 64, restore_sha256='d' * 64, environment={})
            score = dict(request, host='linux', outcome='pass', returncode=0, timed_out=False,
                         report=str(report.relative_to(root)), started_at='2026-12-09T02:00:00Z')
            write(root / 'request.json', request)
            write(root / 'scored.json', score)
            pin = home / 'releases/production-linux-java.json'
            write(pin, dict(revision=candidate, at='2026-12-09T01:30:00Z'))
            (report / 'source-build.txt').write_text(f'Revision {candidate}\n')
            (report / 'status').write_text('finished')
            log = report / 'playtest.log'
            pass_line = '[2026-12-09T02:15:00Z] Verification | The native game test passed.\n'
            marker = f'Benchmark native | Expedition native prepared fortress passed: {rung}\n'
            log.write_text(pass_line + marker)

            def discover(history=rows):
                return list(discover_replays(home, runs, history, {'failed'}))

            replay, = discover()
            self.assertEqual(replay['original_trial'], str(original))
            self.assertEqual(replay['revision'], candidate)
            self.assertTrue(replay['production_verified'])
            self.assertEqual(discover(rows + [replay]), [])

            write(pin, dict(revision=candidate, at='2026-12-09T03:30:00Z'))
            self.assertFalse(discover()[0]['production_verified'])
            write(root / 'request.json', dict(request, fixture_sha256='e' * 64))
            self.assertEqual(discover(), [])
            write(root / 'request.json', request)
            log.write_text(pass_line)
            self.assertEqual(discover(), [])
            log.write_text(pass_line + marker)
            (report / '.mushroom-private-benchmark').touch()
            self.assertEqual(discover(), [])
