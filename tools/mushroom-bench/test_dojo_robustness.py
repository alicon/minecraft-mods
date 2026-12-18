import unittest
from dojo_robustness import compare, draw, AXES


class StressTest(unittest.TestCase):
    def test_draw_is_replayable_and_covers_each_axis(self):
        samples = [draw(i) for i in range(100)]
        self.assertEqual(set(samples), set(AXES))
        self.assertEqual(samples, [draw(i) for i in range(100)])

    def test_only_measured_matched_pairs_count(self):
        def row(axis, score):
            return dict(arena=1, fingerprint='a'*16, level=1, session_seed=120, drill='walk', score=score,
                        source_revision='b'*40, platform='linux', bridge_sha256='c'*64, tick_rate=20,
                        stress=dict(axis=axis, seed=121, inputs=4, requested_ms=0 if axis=='clean' else 240,
                                    elapsed_ms=0 if axis=='clean' else 245))
        base, stress, restored = row('clean',90), row('input-jitter',75), row('clean',85)
        result = compare([base],[stress],[restored],'input-jitter')
        self.assertEqual((result['clean'],result['perturbed'],result['restored']), (90,75,85))
        for bad in (dict(fingerprint='bad'),dict(bridge_sha256='changed'),dict(source_revision='other'),
                    dict(stress={**stress['stress'], 'elapsed_ms':0})):
            with self.assertRaises(ValueError):
                compare([base],[{**stress,**bad}],[restored],'input-jitter')
        with self.assertRaises(ValueError):
            compare([base],[stress],[stress],'input-jitter')

    def test_measured_native_settings_and_stalls(self):
        from dojo_robustness import measurements
        from tempfile import TemporaryDirectory
        from pathlib import Path
        with TemporaryDirectory() as folder:
            report = Path(folder)
            game = report / 'game.log'
            for axis, settings, delay in [('distance', (60,4,5), 0), ('low-fps', (20,12,8), 0),
                                          ('chunk-load', (60,12,8), 100), ('tick-spike', (60,12,8), 160)]:
                game.write_text('Dojo practice axis=%s fps=%d render=%d simulation=%d\n' % (axis,*settings))
                if delay:
                    with self.assertRaises(ValueError):
                        measurements(report, axis)
                    with game.open('a') as handle:
                        handle.write(f'Dojo practice {axis} elapsed_ms={delay}\n')
                self.assertEqual(measurements(report, axis)['options'], list(settings))
        self.assertNotIn('chunk-load', {draw(i, 'parkour') for i in range(100)})

    def test_only_a_different_terrain_in_the_last_clean_run_gets_one_retry(self):
        from dojo_robustness import retry_restore
        def arm(fingerprint='a',rev='b'):
            return dict(options=[60,5,12],rows=[dict(arena=1, fingerprint=fingerprint, level=1, session_seed=120,
                drill='walk',source_revision=rev,platform='linux',bridge_sha256='c'*64,tick_rate=20)])
        self.assertTrue(retry_restore(arm(),arm(),arm('other')))
        self.assertFalse(retry_restore(arm(),arm('other'),arm()))
        self.assertFalse(retry_restore(arm(),arm(),arm()))
        self.assertFalse(retry_restore(arm(),arm(),arm('other','new')))
        self.assertFalse(retry_restore(arm(),arm(),dict(arm('other'),options=[20,5,12])))
