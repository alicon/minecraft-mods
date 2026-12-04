import unittest

from gate import compare_gate
from results import fisher_exact


def attempt(passes, *, harness_failures=0, category='route', tick_rate=20):
    trials = []
    for seed in range(10):
        if seed < passes:
            outcome = 'pass'
        elif seed >= 10 - harness_failures:
            outcome = 'fail-harness'
        else:
            outcome = 'fail-bot'
        trials.append({'fixture': f'seed-{seed}', 'seed': seed, 'origin': 'assisted',
                       'fixture_sha256': str(seed) * 64, 'host': 'mac', 'outcome': outcome,
                       'category': category if outcome == 'fail-bot' else None})
    return {'bridge_sha256': 'a' * 64, 'suite_sha256': 'b' * 64, 'tick_rate': tick_rate,
            'segments': {'S4-blaze': {'runs': trials}}}


class GateTests(unittest.TestCase):
    def evaluate(self, base, candidate, claims=(), **kwargs):
        return compare_gate(base, candidate, ('S4-blaze',), claims, **kwargs)

    def test_one_sided_tail_follows_the_candidate_direction(self):
        lower = fisher_exact(9, 1, 4, 6, 'less')
        self.assertLess(lower, 0.10)
        self.assertEqual(lower, fisher_exact(4, 6, 9, 1, 'greater'))
        self.assertGreater(fisher_exact(9, 1, 4, 6, 'greater'), 0.10)
        self.assertEqual(self.evaluate(attempt(9), attempt(4))['regressions'], ['S4-blaze'])
        self.assertEqual(self.evaluate(attempt(4), attempt(9), ('S4-blaze',))['verdict'], 'PASS')

    def test_category_claim_counts_failures_even_when_pass_rates_are_flat(self):
        result = self.evaluate(attempt(2), attempt(2, category='other'), ('category:route',))
        self.assertEqual(result['verdict'], 'PASS')
        self.assertLess(result['claims']['category:route'], 0.10)

    def test_neutral_structural_change_can_pass_while_a_claimed_fix_requires_evidence(self):
        result = self.evaluate(attempt(6), attempt(6), ('S4-blaze',), change_kind='refactor')
        self.assertEqual((result['verdict'], result['reason']), ('PASS', 'no measurable effect'))
        result = self.evaluate(attempt(6), attempt(6), ('S4-blaze',))
        self.assertEqual(result['verdict'], 'REJECT')
        self.assertEqual(self.evaluate(attempt(6), attempt(6))['reason'], 'no measurable effect')

    def test_invalid_segment_blocks_promotion_pending_new_data(self):
        result = self.evaluate(attempt(4), attempt(7, harness_failures=3))
        self.assertEqual(result['verdict'], 'REJECT')
        self.assertEqual(result['invalid_segments'], ['S4-blaze'])

    def test_comparison_verifies_roster_and_conditions(self):
        base = attempt(4)
        with self.assertRaisesRegex(ValueError, 'differs in tick_rate'):
            self.evaluate(base, attempt(4, tick_rate=40))
        wrong = attempt(4)
        wrong['segments']['S4-blaze']['runs'][0]['fixture_sha256'] = 'f' * 64
        with self.assertRaisesRegex(ValueError, 'different or repeated fixtures'):
            self.evaluate(base, wrong)
