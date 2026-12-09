from concurrent.futures import ThreadPoolExecutor
import hashlib
from pathlib import Path
import tempfile
import unittest

import mission
from control import ControlError


class MissionTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.platform = 'Switch · Bedrock'
        self.plan = dict(request_id='job-182', objective='Prioritize guest rejoin on disposable worlds',
                         platforms=['Mac · Java', self.platform], scenarios=['guest-rejoin', 'local'],
                         duration_seconds=1200, max_attempts=3, required_passes=1, priority_seconds=100)

    def claim(self, run, now):
        return mission.claim_attempt(self.home, self.platform, {'local': 400}, lambda _: run, now)

    def read(self, now):
        return mission.inspect_job(self.home, 'job-182', now)

    def edit(self, request, action, now, priority=0):
        return mission.edit(self.home, dict(id='job-182', request_id=request, action=action,
                                            priority_seconds=priority), now)

    def test_retry_preserves_interpreted_plan_and_first_deadline(self):
        first = mission.submit(self.home, self.plan, 'test', 10)
        self.assertEqual(mission.submit(self.home, self.plan, 'test', 35), first)
        with self.assertRaisesRegex(ControlError, 'different plan'):
            mission.submit(self.home, dict(self.plan, required_passes=2), 'test', 35)
        self.assertEqual(first['plan']['policy_version'], mission.POLICY)
        self.assertEqual(first['deadline'], 1210)
        self.assertFalse(self.read(110)['priority_active'])

    def test_recovery_consumes_missing_attempt_then_recovers_native_receipt_once(self):
        mission.submit(self.home, self.plan, 'test', 10)
        result = self.claim('first', 20)
        self.assertEqual(result['scenario'], 'local')
        self.assertIsNone(self.claim('duplicate', 25))
        mission.recover_attempts(self.home, self.platform, lambda *_: None, 30)
        self.assertEqual(self.read(30)['attempts'][0]['state'], 'interrupted')
        self.claim('retry', 31)
        calls = []

        def receipt(*keys):
            calls.append(keys)
            return {'status': 'passed', 'path': 'native-receipt.json', 'elapsed_seconds': 32}

        mission.recover_attempts(self.home, self.platform, receipt, 140)
        mission.recover_attempts(self.home, self.platform, receipt, 141)
        self.assertEqual(calls, [('retry', 'job-182', 'local')])
        self.assertEqual(self.read(141)['state'], 'passed')
        self.assertEqual(self.read(141)['resource_use']['verified_gameplay_seconds'], 0)
        self.assertEqual(self.read(141)['resource_use']['timed_attempts'], 0)

    def test_native_receipt_is_bound_to_job_and_original_bytes(self):
        mission.submit(self.home, self.plan, 'test', 10)
        self.claim('first', 20)
        path = self.home / 'switch-evidence/first/lane-result.json'
        path.parent.mkdir(parents=True)
        original = b'{"run":"first","status":"passed","disposable":true}\n'
        path.write_bytes(original)
        mission.recover_attempts(self.home, self.platform, lambda *_: {
            'status': 'passed', 'path': str(path), 'sha256': hashlib.sha256(original).hexdigest(),
        }, 30)
        self.assertEqual(mission.attempt_receipt(self.home, 'job-182', 'first'), original)
        with self.assertRaises(ControlError):
            mission.attempt_receipt(self.home, 'other-job', 'first')
        path.write_bytes(b'{}')
        with self.assertRaisesRegex(ControlError, 'changed'):
            mission.attempt_receipt(self.home, 'job-182', 'first')

    def test_comparison_receipt_only_opens_records_from_the_comparison_feed(self):
        path = self.home / 'background-bedrock/canaries/candidate/result.json'
        path.parent.mkdir(parents=True)
        path.write_bytes(b'{"state":"rolled_back"}\n')
        record, = mission.repair_evidence(self.home)
        self.assertEqual(mission.repair_receipt(self.home, record['record']), path.read_bytes())
        unrelated = self.home / 'hidden.json'
        unrelated.write_bytes(path.read_bytes())
        with self.assertRaises(ControlError):
            mission.repair_receipt(self.home, unrelated.name)
        path.unlink()
        path.symlink_to(unrelated)
        with self.assertRaises(ControlError):
            mission.repair_receipt(self.home, record['record'])

    def test_unmeasured_interruption_does_not_extend_measured_gameplay(self):
        mission.submit(self.home, dict(self.plan, required_passes=2), 'test', 10)
        self.claim('missing', 20)
        mission.recover_attempts(self.home, self.platform, lambda *_: None, 30)
        for run, start, play in (('first-proof', 31, 12), ('second-proof', 45, 8)):
            self.claim(run, start)
            mission.recover_attempts(self.home, self.platform, lambda *_: {
                'status': 'passed', 'elapsed_seconds': 13, 'verified_gameplay_seconds': play,
                'longest_verified_play_seconds': play,
            }, start + 13)
        self.assertEqual(self.read(60)['resource_use'], {
            'attempts': 3, 'passed': 2, 'timed_attempts': 2, 'runner_seconds': 26,
            'verified_gameplay_seconds': 20, 'longest_verified_play_seconds': 12,
        })

    def test_pause_survives_reconciliation_and_edit_retries(self):
        mission.submit(self.home, self.plan, 'test', 10)
        self.claim('first', 20)
        self.edit('pause-1', 'pause', 25)
        mission.recover_attempts(self.home, self.platform, lambda *_: None, 30)
        self.assertIsNone(self.claim('second', 35))
        self.edit('resume-1', 'resume', 40)
        self.assertEqual(self.edit('pause-1', 'pause', 50)['state'], 'queued')
        self.edit('priority-1', 'prioritize', 70, 100)
        self.assertEqual(self.edit('priority-1', 'prioritize', 90, 100)['priority_until'], 170)
        self.assertIsNone(self.claim('no-time-left', 900))
        mission.expire(self.home, 1210)
        self.assertEqual(self.read(1211)['state'], 'expired')
        mission.expire(self.home, 1212)
        priorities = [event for event in self.read(1212)['events'] if event['kind'] == 'priority_expired']
        self.assertEqual(len(priorities), 1)
        self.assertEqual(priorities[0]['detail']['expired_at'], 170)

    def test_concurrent_claim_only_persists_one_attempt(self):
        mission.submit(self.home, self.plan, 'test', 10)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda run: self.claim(run, 20), ('first', 'second')))
        self.assertEqual(sum(result is not None for result in results), 1)
        self.assertEqual(len(self.read(30)['attempts']), 1)

    def test_rejected_plan_cannot_supply_an_execution_scope(self):
        for data in (dict(self.plan, scenarios=['family-realm']), dict(self.plan, max_attempts=13),
                     dict(self.plan, command='arbitrary')):
            with self.assertRaises(ControlError):
                mission.submit(self.home, data, 'test', 10)
        self.assertFalse(mission.list_jobs(self.home)['jobs'])
