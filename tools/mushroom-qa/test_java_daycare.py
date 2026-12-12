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

    def test_cupcake_requires_four_crossings_and_the_same_family_after_restart(self):
        from java_daycare import verified_cupcake
        owner, guest, sheep = ['a' * 36, 'b' * 36, 'c' * 36]
        events = [f'Cupcake water crossing {i} dog={self.DOG} sheep={sheep}' for i in range(1, 5)]
        events.append(f'Cupcake chase reopened: dog={self.DOG} owner={owner} guest={guest} sheep={sheep} crossings=4')
        def proof(lines):
            return verified_cupcake('\n'.join(lines), self.DOG, owner, guest)
        self.assertEqual(proof(events), {'cupcake': sheep, 'water_crossings': 4, 'reopened': True})
        for bad in (events[1:], events[:-1], events + events, events[::-1],
                    [*events[:-1], events[-1].replace(sheep, 'd' * 36)],
                    [events[0].replace(self.DOG, guest), *events[1:]]):
            self.assertEqual(proof(bad), {})
