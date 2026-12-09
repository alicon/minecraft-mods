import json
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import java_autopilot
import release


def git(repo, *argv):
    return subprocess.run(['git', '-C', str(repo), *argv], check=True, capture_output=True, text=True).stdout.strip()


class FollowLivePinTest(unittest.TestCase):
    def setUp(self):
        self.scratch = TemporaryDirectory()
        root = Path(self.scratch.name)
        self.repo = root / 'repo'
        self.repo.mkdir()
        git(self.repo, 'init', '-q')
        git(self.repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'one')
        self.first = git(self.repo, 'rev-parse', 'HEAD')
        git(self.repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'two')
        self.second = git(self.repo, 'rev-parse', 'HEAD')
        git(self.repo, 'checkout', '-q', '--detach', self.first)
        self.home = root / 'home'
        (self.home / 'releases').mkdir(parents=True)

    def tearDown(self):
        self.scratch.cleanup()

    def pin(self, mac, linux):
        for lane, revision in (('mac', mac), ('linux', linux)):
            (self.home / 'releases' / f'production-{lane}-java.json').write_text(json.dumps({'revision': revision}))

    def test_moves_to_the_shared_live_pin(self):
        self.pin(self.second, self.second)
        with patch.object(release, 'REPO', self.repo):
            self.assertTrue(java_autopilot.follow_live_pin(self.home))
        self.assertEqual(git(self.repo, 'rev-parse', 'HEAD'), self.second)

    def test_waits_while_the_hosts_disagree(self):
        self.pin(self.second, self.first)
        with patch.object(release, 'REPO', self.repo):
            self.assertFalse(java_autopilot.follow_live_pin(self.home))
        self.assertEqual(git(self.repo, 'rev-parse', 'HEAD'), self.first)

    def test_leaves_a_dirty_checkout_alone(self):
        self.pin(self.second, self.second)
        (self.repo / 'scratch.txt').write_text('local work')
        with patch.object(release, 'REPO', self.repo):
            self.assertFalse(java_autopilot.follow_live_pin(self.home))
        self.assertEqual(git(self.repo, 'rev-parse', 'HEAD'), self.first)

    def test_never_moves_back_to_an_older_pin(self):
        git(self.repo, 'checkout', '-q', '--detach', self.second)
        self.pin(self.first, self.first)
        with patch.object(release, 'REPO', self.repo):
            self.assertFalse(java_autopilot.follow_live_pin(self.home))
        self.assertEqual(git(self.repo, 'rev-parse', 'HEAD'), self.second)


class QualificationReceiptTest(unittest.TestCase):
    def test_late_smoke_cannot_replace_a_published_witness(self):
        with TemporaryDirectory() as directory, patch.object(java_autopilot, 'qualified'):
            home = Path(directory)
            queue = home / 'releases'
            revision = 'a' * 40
            candidate_id = f'linux-java-{revision}'
            work = queue / candidate_id
            work.mkdir(parents=True)
            pin = queue / 'production-linux-java.json'
            receipt = work / 'qualification.json'
            alternate = home / 'late-smoke.json'
            original = {'smoke': {'run': 'first'}}
            later = {'smoke': {'run': 'late'}}
            release.save(alternate, later)
            for status, cutover in [('queued', False), ('awaiting-native-canary', True),
                                    ('live', True), ('live', False), ('rolled-back', False)]:
                with self.subTest(status=status, cutover=cutover):
                    release.save(work / 'release.json', {'id': candidate_id, 'target': 'linux-java',
                                                       'revision': revision, 'status': status})
                    release.save(receipt, original)
                    release.save(pin, {'candidate': candidate_id} if cutover else {})
                    java_autopilot.register(home, candidate_id, alternate)
                    self.assertEqual(release.load(receipt), later if status == 'queued' else original)


class FollowLinuxScorerTest(unittest.TestCase):
    def test_reconciles_the_scorer_as_soon_as_the_linux_pin_is_live(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            queue = home / 'releases'
            revision = 'a' * 40
            candidate_id = f'linux-java-{revision}'
            work = queue / candidate_id
            proof = home / 'native-smoke.json'
            pin = queue / 'production-linux-java.json'
            release.save(proof, {'smoke': {'run': 'linux-native-smoke'}})
            release.save(work / 'release.json', {'id': candidate_id, 'target': 'linux-java',
                                               'revision': revision, 'status': 'queued',
                                               'submitted_at': release.timestamp()})

            def publish_pin(home, candidate, work, evidence):
                release.save(pin, {'revision': candidate['revision'], 'native': {'verified': True}})

            def check_scorer_pin(home):
                self.assertEqual(release.load(pin)['revision'], revision)
                self.assertEqual(release.load(work / 'release.json')['status'], 'live')

            with patch.object(java_autopilot, 'qualified'), \
                    patch.object(java_autopilot, 'promote', side_effect=publish_pin), \
                    patch.object(java_autopilot, 'follow_linux_scorer', side_effect=check_scorer_pin) as follow:
                java_autopilot.register_and_promote(home, candidate_id, proof)
                follow.assert_called_once_with(home)

    def test_installs_the_verified_revision_and_records_the_checked_source(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            revision = 'a' * 40
            queue = home / 'releases'
            release.save(queue / 'production-linux-java.json',
                         {'revision': revision, 'native': {'verified': True}})
            pool = release.pool_config(home)
            fleet = {'linux_benchmark': {}, 'fleet_campaign_rollout': {'linux': {'exact_revision': 'b' * 40}}}
            release.save(pool, fleet)
            target = home / 'results.py'
            target.write_bytes(b'old_scorer = True\n')
            expected = b'new_scorer = True\n'
            with patch.object(release, 'git', return_value=expected) as git_source, \
                    patch.object(java_autopilot, 'LinuxBenchmark') as linux:
                worker = linux.return_value
                worker.runner = home / 'linux_job.py'
                worker.command.side_effect = lambda _, *args, payload, timeout: subprocess.check_output(
                    [sys.executable, *args], input=payload, timeout=timeout)
                java_autopilot.follow_linux_scorer(home)
                worker.command.assert_not_called()
                fleet['fleet_campaign_rollout']['linux']['exact_revision'] = revision
                release.save(pool, fleet)
                java_autopilot.follow_linux_scorer(home)
                java_autopilot.follow_linux_scorer(home)
                git_source.assert_called_once_with('show', f'{revision}:tools/mushroom-bench/results.py', timeout=15)
                worker.command.assert_called_once()
            self.assertEqual(target.read_bytes(), expected)
            self.assertEqual(release.load(queue / 'linux-scorer.json'),
                             {'revision': revision, 'sha256': release.sha(target)})


if __name__ == '__main__':
    unittest.main()


class FixtureAdmissionTest(unittest.TestCase):
    def test_background_builder_yields_without_consuming_seeds(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            work = home / 'comparison'
            stage = {'id': 'find-exposed-iron'}
            pool = home / 'dads-beast'
            pool.mkdir()
            marker = home / java_autopilot.MAC_STOP
            marker.parent.mkdir(parents=True)
            with patch.object(java_autopilot, 'practice_cases', return_value=[]), patch.object(java_autopilot, 'snapshot') as snapshot:
                with (pool / 'bench-mac-0.lock').open('a') as seat:
                    java_autopilot.fcntl.flock(seat, java_autopilot.fcntl.LOCK_EX)
                    self.assertEqual(java_autopilot.fresh_cases(stage, work, home, 'abc', 4), [])
                marker.write_text('main release smoke 42')
                self.assertEqual(java_autopilot.fresh_cases(stage, work, home, 'abc', 4), [])
                snapshot.assert_not_called()
            self.assertFalse((work / 'fixtures' / stage['id'] / 'builder-seeds.json').exists())
