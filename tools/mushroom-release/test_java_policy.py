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
