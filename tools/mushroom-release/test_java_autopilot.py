import json
import subprocess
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
