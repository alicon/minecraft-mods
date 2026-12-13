import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import Mock, patch

import bedrock_canary as canary
from supervisor import APPLICATION_PAUSE, read_json, write_json


class BedrockPairedCompareTests(unittest.TestCase):
    def test_compare_step_alternates_arms_publishes_summary_and_writes_post_release(self):
        base, candidate = 'a' * 40, 'b' * 40
        order = []

        def fake_bundle(home, rev, scratch):
            p = scratch / f'{rev[:8]}.zip'
            p.write_bytes(rev.encode())
            return p, ('1' if rev == base else '2') * 64, '3' * 64

        def fake_arm(home, work, key, rev, b_path, b_sha, a_sha, case, seed):
            order.append((case, key, rev))
            # Candidate drops on owner-walk (0/2 vs 2/2), passes fetch (2/2 vs 2/2).
            passed = not (case == 'owner-walk' and rev == candidate)
            return {'status': 'passed' if passed else 'failed', 'case': case, 'seed': seed}

        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            for _ in range(4):
                summary = canary.compare_step(
                    home, base, candidate, cases=('owner-walk', 'fetch'), pairs_per_case=2,
                    ensure_bundle_fn=fake_bundle, run_arm_fn=fake_arm,
                )
            self.assertTrue(summary['owner-walk']['complete'])
            self.assertTrue(summary['owner-walk']['clear_drop'])
            self.assertEqual(summary['owner-walk']['base_passes'], 2)
            self.assertEqual(summary['owner-walk']['candidate_passes'], 0)
            self.assertTrue(summary['fetch']['complete'])
            self.assertFalse(summary['fetch']['clear_drop'])
            # Pair 0 ran base then candidate; pair 1 ran candidate then base.
            self.assertEqual([r for c, _, r in order if c == 'owner-walk'], [base, candidate, candidate, base])

            post = read_json(home / f'releases/background-bedrock-{candidate}/post-release.json')
            self.assertEqual(post['fix_forward'], ['owner-walk'])
            self.assertEqual(post['platform'], 'linux-bedrock')

    def test_full_linux_pool_resumes_the_same_arm_without_counting_a_failure(self):
        class CapacityUnavailable(RuntimeError):
            pass

        base, candidate = 'a' * 40, 'b' * 40
        cases = ('guest-walk',)
        order = []

        def launch(_lane, settings, _bundle, case, seed, _seconds, log, **kwargs):
            order.append((settings['revision'], seed))
            self.assertEqual(kwargs['work_type'], 'exam')
            if len(order) == 2:
                raise CapacityUnavailable('all slots busy')
            log.write_text('native pass')
            return 0

        gameplay = Mock(CapacityUnavailable=CapacityUnavailable, run_linux=launch, WORKER_UNAVAILABLE=255)
        rejoin = Mock(WORKER='linux', ARCHIVE='test', ARCHIVE_SHA256='3' * 64)
        runner = Mock()
        runner.verified_play.return_value = {'passed': True}
        runner.play_reason.return_value = 'ok'
        with tempfile.TemporaryDirectory() as directory, patch.object(canary, 'publish_bench_result') as publish, \
                patch.object(canary, 'load_background_modules', return_value=(rejoin, gameplay, runner)):
            home = Path(directory)
            work = canary.comparison_dir(home, base, candidate, cases)
            args = dict(cases=cases, pairs_per_case=1,
                        ensure_bundle_fn=lambda *_: (home / 'bundle.zip', '1' * 64, '2' * 64))
            self.assertEqual(canary.compare_step(home, base, candidate, **args), {})
            pending = work / 'guest-walk-p00-candidate'
            self.assertFalse((pending / 'result.json').exists())
            self.assertFalse((work / 'guest-walk-pairs.json').exists())
            self.assertEqual(read_json(pending / 'deferred.json')['reason'], 'all slots busy')
            result = canary.compare_step(home, base, candidate, **args)
            self.assertTrue(result['guest-walk']['complete'])
            self.assertEqual([rev for rev, _ in order], [base, candidate, candidate])
            self.assertEqual(len({seed for _, seed in order}), 1)
            self.assertFalse((pending / 'deferred.json').exists())
            self.assertEqual(publish.call_count, 2)

    def test_publish_bench_result_writes_shared_json_and_ingests_knowledge_db(self):
        rev = 'c' * 40
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            db = home / 'knowledge/knowledge.sqlite3'
            db.parent.mkdir(parents=True)
            with sqlite3.connect(db) as con:
                con.execute(
                    """CREATE TABLE run (
                        id TEXT PRIMARY KEY, revision TEXT, segment TEXT, fixture TEXT, source TEXT,
                        outcome TEXT, category TEXT, report TEXT, tick_rate INT, finished_at TEXT
                    )"""
                )
            receipt_path = home / 'work/arm/result.json'
            receipt_path.parent.mkdir(parents=True)
            receipt = {
                'run': 'arm', 'status': 'passed', 'reason': 'ok', 'case': 'owner-walk', 'seed': 5000,
                'revision': rev, 'execution_platform': 'linux', 'worker': 'dads-beast-linux',
            }
            write_json(receipt_path, receipt)
            files = canary.publish_bench_result(home, rev, 'run-1', receipt_path, receipt, 1796950000.0)
            self.assertEqual(len(files), 1)
            packet = read_json(files[0])
            self.assertEqual(packet['scope'], 'bedrock')
            self.assertEqual(packet['platform'], 'linux-bedrock')
            self.assertEqual(packet['tick_rate'], 20)
            with sqlite3.connect(db) as con:
                rows = con.execute('SELECT revision, segment, source, outcome FROM run').fetchall()
            self.assertEqual(rows, [(rev, 'owner-walk', 'linux-bedrock', 'pass')])

    def test_tick_respects_pause_and_skips_completed_comparisons(self):
        base, candidate = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            (home / 'releases').mkdir(parents=True, exist_ok=True)
            write_json(home / 'releases/production-background-bedrock.json', {
                'revision': candidate, 'previous_pin': base,
            })
            (home / APPLICATION_PAUSE).parent.mkdir(parents=True, exist_ok=True)
            (home / APPLICATION_PAUSE).touch()
            with patch.object(canary, 'compare_step') as step:
                self.assertIsNone(canary.tick(home))
                step.assert_not_called()
            (home / APPLICATION_PAUSE).unlink()
            post_dir = home / f'releases/background-bedrock-{candidate}'
            post_dir.mkdir(parents=True, exist_ok=True)
            write_json(post_dir / 'post-release.json', {'at': 'done'})
            with patch.object(canary, 'compare_step') as step:
                self.assertIsNone(canary.tick(home))
                step.assert_not_called()

    def test_ensure_bundle_reuses_cached_bundle_from_evidence_without_autopilot(self):
        rev = 'd' * 40
        digest = 'e' * 64
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch)
            lane = home / 'background-bedrock'
            ev = lane / 'evidence/bedrock-server-20261210T000000000000Z'
            ev.mkdir(parents=True)
            cached = lane / f'bundle-{digest}.zip'
            cached.write_bytes(b'cached-zip')
            write_json(ev / 'result.json', {'revision': rev, 'bundle_sha256': digest, 'addon_sha256': 'f' * 64})
            found_path, found_sha, found_addon = canary.ensure_bundle(home, rev, home / 'tmp')
            self.assertEqual((found_path, found_sha, found_addon), (cached, digest, 'f' * 64))


if __name__ == '__main__':
    unittest.main()
