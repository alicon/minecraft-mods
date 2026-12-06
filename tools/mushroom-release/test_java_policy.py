import tempfile
from pathlib import Path
import unittest

from java_policy import matched_stage, qualified
from release import sha


class JavaPolicyTest(unittest.TestCase):
    def pairs(self, outcomes):
        return [{'fixture_sha256': f'{i:064x}', 'base': base, 'candidate': candidate}
                for i, (base, candidate) in enumerate(outcomes)]

    def test_only_clear_paired_regression_rolls_back(self):
        loss = ('pass', 'fail-bot')
        tie = ('pass', 'pass')
        self.assertTrue(matched_stage(self.pairs([loss] * 5 + [tie] * 3))['clear_drop'])
        self.assertFalse(matched_stage(self.pairs([loss] * 4 + [tie] * 4))['clear_drop'])
        self.assertFalse(matched_stage(self.pairs([loss] * 5 + [tie] * 2))['clear_drop'])
        self.assertFalse(matched_stage(self.pairs([loss] * 5 + [('pass', 'fail-harness')] * 3))['clear_drop'])
        self.assertFalse(matched_stage(self.pairs([loss] * 6 + [('fail-bot', 'pass')] * 2))['clear_drop'])

    def test_qualification_uses_one_exact_smoke(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'checks.log'
            revision = 'a' * 40
            path.write_text(f'Revision {revision}\nVerified specific fixture\n')
            check = {'log': str(path), 'sha256': sha(path), 'marker': 'Verified specific fixture', 'exit_code': 0}
            candidate = {'revision': revision, 'target': 'mac-java'}
            evidence = {**candidate, 'build': check, 'tests': [check], 'smoke': {**check, 'name': 'creeper escape'},
                        'bridge_sha256': 'b' * 64, 'baritone_sha256': 'c' * 64, 'stages': ['locate-stronghold']}
            self.assertTrue(qualified(candidate, evidence, sha)['verified'])
            with self.assertRaisesRegex(ValueError, 'another commit'):
                qualified({**candidate, 'revision': 'd' * 40}, evidence, sha)
            path.write_text('Different evidence')
            with self.assertRaisesRegex(ValueError, 'changed'):
                qualified(candidate, evidence, sha)

    def test_regression_restores_only_its_still_current_pin(self):
        from unittest.mock import patch

        from java_autopilot import restore_previous
        import release

        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            config = release.pool_config(home)
            staged = home / 'release'
            staged.mkdir()
            rollback, candidate = 'a' * 40, 'b' * 40
            profile = {'bridge_sha256': 'c' * 64, 'baritone_sha256': 'd' * 64}
            old = {'exact_revision': rollback, 'walking_profile': profile}
            new = {'exact_revision': candidate, 'walking_profile': profile}
            mac = {'exact_revision': 'e' * 40}
            path = home / 'releases' / 'production-linux-java.json'
            case = {'target': 'linux-java', 'revision': candidate}
            release.save(config, {'fleet_campaign_rollout': {'linux': new, 'mac': mac}, 'linux_benchmark': {}})
            release.save(path, {'revision': candidate, 'pin': new, 'previous_pin': old})
            release.save(staged / 'production-before.json', {'revision': rollback, 'pin': old})
            self.assertFalse(restore_previous(home, case, staged, {'stage': {'clear_drop': False}}))
            with patch('java_autopilot.LinuxBenchmark') as worker:
                worker.return_value.worker.return_value = profile
                self.assertTrue(restore_previous(home, case, staged, {'stage': {'clear_drop': True}}))
                self.assertFalse(restore_previous(home, case, staged, {'stage': {'clear_drop': True}}))
            self.assertEqual(release.load(config)['fleet_campaign_rollout'], {'linux': old, 'mac': mac})
            self.assertEqual(release.load(path)['automatic_rollback_from'], candidate)
