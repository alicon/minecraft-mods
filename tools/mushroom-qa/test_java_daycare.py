import unittest

from java_daycare import verified_walk_timing


class DaycareTimingTest(unittest.TestCase):
    DOG = '3ba59d12-3b50-4577-841e-181578f4c3e6'

    def timing(self, nanos=2_250_000_000, dog=DOG):
        return f'Daycare verified walk duration: dog={dog} elapsedNs={nanos}\n'

    def test_reads_only_the_verified_dogs_native_walk_interval(self):
        self.assertEqual(verified_walk_timing(self.timing(), self.DOG), {
            'verified_gameplay_seconds': 2.25, 'longest_verified_play_seconds': 2.25,
        })

    def test_leaves_missing_or_ambiguous_timing_unmeasured(self):
        for marker in ('', self.timing() * 2, self.timing(0), self.timing(601_000_000_000),
                       self.timing(dog='a' * 36), self.timing().strip() + ' extra text'):
            with self.subTest(marker=marker):
                self.assertEqual(verified_walk_timing(marker, self.DOG), {})
