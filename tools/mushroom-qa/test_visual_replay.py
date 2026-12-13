from contextlib import nullcontext
from datetime import datetime, timezone
from pathlib import Path
import os
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import native_replay
from supervisor import read_json, write_json
import visual_replay as replay
from visual_review import opportunity


BASE, LIVE, FIX = 'a' * 40, 'b' * 40, 'c' * 40
NOW = 1800000000


class VisualReplay(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.meta = self.home / 'meta-supervisor'
        self.records = self.meta / 'native-evaluations/visual'
        self.runs = self.home / 'bench/runs'
        self.path = self.meta / 'visual-classes/pacing.json'
        self.path.parent.mkdir(parents=True)
        self.pause = self.home / 'dads-beast/paused'
        self.pause.parent.mkdir()
        self.pause.write_text('ordinary dispatch off')
        lane = self.home / 'noelle-lane'
        lane.mkdir()
        write_json(lane / 'status.json', dict(standing_pid=3, observed_at=datetime.fromtimestamp(
            NOW, timezone.utc).isoformat()))
        self.reference = self.natural(BASE, 1)
        self.request = dict(side='before', revision=BASE, requested=NOW, since=NOW - 500, seeds=['-3', '4'])
        self.case = dict(slug='pacing', replay=self.request, anchor=opportunity(self.runs, self.reference))
        write_json(self.path, self.case)

    def natural(self, rev, seed):
        path = self.runs / rev / 'S1-stone' / f'seed-{seed}' / 'start' / 'expedition-survival.example'
        path.mkdir(parents=True)
        for name, text in [('status', 'failed'), ('start', ''), ('source-build.txt', f'Revision {rev}'),
                           ('campaign-launch', 'mode=fresh\nstage=stone\nwalk_driver=baritone\n'),
                           ('playtest.log', 'Started the Survival controller. Stage stone, policy rules.')]:
            (path / name).write_text(text)
            os.utime(path / name, (NOW, NOW))
        return path

    def test_existing_work_and_private_sources_are_never_replayed(self):
        self.assertEqual(replay.missing(self.home, self.path, NOW)['seed'], '-3')
        self.natural(BASE, -3)
        self.assertEqual(replay.missing(self.home, self.path, NOW)['seed'], '4')
        (self.reference / '.mushroom-private-benchmark').touch()
        self.assertIsNone(replay.missing(self.home, self.path, NOW))
        (self.reference / '.mushroom-private-benchmark').unlink()
        self.natural(BASE, 10)
        self.assertIsNone(replay.next_job(self.home, self.records, NOW))

    def test_requires_recent_request_and_matching_source(self):
        self.assertIsNone(replay.missing(self.home, self.path, NOW + 3601))
        self.request.update(revision=LIVE)
        write_json(self.path, self.case)
        self.assertIsNone(replay.missing(self.home, self.path, NOW))
        self.request.update(side='after')
        self.case.update(verified_pin=dict(fix=FIX), collecting={'old': dict(pin=dict(revision=LIVE, fix=BASE))})
        write_json(self.path, self.case)
        self.assertIsNone(replay.missing(self.home, self.path, NOW))
        self.case['collecting']['old']['pin']['fix'] = FIX
        write_json(self.path, self.case)
        self.assertEqual(replay.missing(self.home, self.path, NOW)['revision'], LIVE)

    def test_finish_a_verified_comparison_before_starting_another_baseline(self):
        # #1076 needed one final seed. A new baseline sorted ahead of it by name.
        last = self.path.with_name('premature-handoff.json')
        case = dict(self.case, slug=last.stem, verified_pin=dict(fix=FIX),
                    collecting={'known': dict(pin=dict(revision=LIVE, fix=FIX))},
                    replay=dict(self.request, side='after', revision=LIVE, seeds=['1', '2', '3']))
        write_json(last, case)
        self.records.mkdir(parents=True)
        write_json(self.records / last.name, dict(started=NOW - 60))
        self.natural(LIVE, 1)
        self.natural(LIVE, 2)
        path, job = replay.next_job(self.home, self.records, NOW)
        self.assertEqual((path, job['seed']), (last, '3'))
        # The actual public cohort wins over the stale three-seed request.
        self.natural(LIVE, 3)
        self.assertEqual(replay.next_job(self.home, self.records, NOW)[0], self.path)

    def test_choose_the_nearest_live_verdict_then_the_least_recently_served(self):
        for slug, revision in [('first', LIVE), ('second', FIX)]:
            path = self.path.with_name(slug + '.json')
            write_json(path, dict(self.case, slug=slug, verified_pin=dict(fix=FIX),
                                   collecting={'live': dict(pin=dict(revision=revision, fix=FIX))},
                                   replay=dict(self.request, side='after', revision=revision)))
        self.records.mkdir(parents=True)
        write_json(self.records / 'second.json', dict(started=NOW - 60))
        self.natural(FIX, 1)
        self.assertEqual(replay.next_job(self.home, self.records, NOW)[0].stem, 'second')
        self.natural(LIVE, 1)
        self.assertEqual(replay.next_job(self.home, self.records, NOW)[0].stem, 'first')

    def test_respects_application_pause_standing_drain_and_ordinary_dispatch(self):
        self.assertTrue(replay.enabled(self.home, NOW))
        self.assertFalse(replay.enabled(self.home, NOW + 181))
        pause = self.home / replay.APPLICATION_PAUSE
        pause.touch()
        self.assertFalse(replay.enabled(self.home, NOW))
        pause.unlink()
        lane = self.home / 'noelle-lane/status.json'
        write_json(lane, dict(read_json(lane), draining=True))
        self.assertFalse(replay.enabled(self.home, NOW))
        write_json(lane, dict(read_json(lane), draining=False))
        self.pause.unlink()
        self.assertFalse(replay.enabled(self.home, NOW))

    def test_reserved_seat_yields_to_release_rechecks_demand_and_throttles_failed_starts(self):
        mix, pressure, worker = Mock(), Mock(), Mock()
        mix.request_work.return_value = nullcontext()
        modules = dict(bench_mix=mix, review_backpressure=pressure, worker=worker)
        previous = sys.path.copy()
        self.addCleanup(setattr, sys, 'path', previous)
        with patch.dict(sys.modules, modules), patch.object(replay.time, 'time', return_value=NOW), \
                patch.object(replay, 'run', side_effect=ValueError('missing profile')) as run:
            pressure.ReviewBackpressure.return_value.allows_admission.return_value = False
            native_replay.tick(self.home, NOW)
            worker.admit_workers.assert_not_called()
            pressure.ReviewBackpressure.return_value.allows_admission.return_value = True
            worker.admit_workers.side_effect = TimeoutError()
            native_replay.tick(self.home, NOW)
            self.assertTrue(worker.admit_workers.call_args.kwargs['defer_to_gate'])
            run.assert_not_called()

            def concurrent_trial(*args, **kwargs):
                self.natural(BASE, -3)
                return [(2, nullcontext())]

            worker.admit_workers.side_effect = concurrent_trial
            native_replay.tick(self.home, NOW)
            run.assert_not_called()
            worker.admit_workers.side_effect = None
            worker.admit_workers.return_value = [(3, nullcontext())]
            native_replay.tick(self.home, NOW)
            run.assert_called_once()
            receipt = read_json(self.records / self.path.name)
            self.assertEqual((receipt['seed'], receipt['slot'], receipt['error']), ('4', 3, 'missing profile'))
            self.assertIsNone(replay.next_job(self.home, self.records, NOW + 1799))
            self.assertTrue(replay.next_job(self.home, self.records, NOW + 1800))
            self.assertEqual(read_json(self.path), self.case)
            self.assertEqual(self.pause.read_text(), 'ordinary dispatch off')

    def restored(self, rev, seed, archive):
        path = self.reference if (rev, seed) == (BASE, 1) else self.natural(rev, seed)
        root = self.runs / rev / 'clear-end-crystals' / archive / 'stamp'
        root.mkdir(parents=True, exist_ok=True)
        trial = root / path.name
        path.rename(trial)
        (trial / 'campaign-launch').write_text('mode=restore\nstage=prepared-end-arena\nwalk_driver=baritone\n')
        (trial / 'playtest.log').write_text('Started the Survival controller. Stage prepared-end-arena, policy hybrid.')
        return trial

    def test_replay_missing_prepared_world_from_public_practice_then_match_exact_archive(self):
        def start(seed, suffix):
            key = f'seed-{seed}-' + suffix * 16
            path = self.home / 'bench/ladders/mac/v3/practice/clear-end-crystals' / key
            (path / 'world').mkdir(parents=True)
            write_json(path / 'fixture.json', dict(origin='assisted', seed=seed, practice=dict(kind='generated')))
            return key, seed, path

        first, other, chosen = start(1, 'a'), start(1, 'b'), start(-3, 'c')
        anchor = opportunity(self.runs, self.restored(BASE, 1, first[0]))
        self.case.update(anchor=anchor)
        self.request.update(seeds=[])
        write_json(self.path, self.case)
        segment = dict(id='clear-end-crystals', stage='prepared-end-arena', start=dict(kind='restore'))
        bench, fixtures, ladders, worker, variety = (Mock() for _ in range(5))
        bench.installed_walk_profile.return_value = dict(baritone_sha256='a' * 64, bridge_sha256='a' * 64)
        fixtures.sha256.return_value = 'a' * 64
        fixtures.read_json.return_value = []
        fixtures.practice_cases.return_value = [first, other, chosen]
        catalog = ladders.load_practice_catalog.return_value
        catalog.root = chosen[2].parents[2]
        catalog.definitions = {'clear-end-crystals': segment}
        worker.snapshot.return_value = ('source.zip', 'checksum')
        worker.launch_trial.side_effect = lambda *args: dict(report=str(self.restored(BASE, -3, chosen[0])))
        modules = dict(bench=bench, worker=worker, fixtures=fixtures, world_variety=variety, ladders=ladders)
        with patch.dict(sys.modules, modules), patch.object(replay.time, 'time', return_value=NOW), \
                patch.object(replay.subprocess, 'run'), \
                patch.object(replay.tempfile, 'TemporaryDirectory', return_value=nullcontext(str(self.home))):
            flag = chosen[2] / '.mushroom-private-benchmark'
            flag.touch()
            self.assertIsNone(replay.missing(self.home, self.path, NOW))
            flag.unlink()
            job = replay.missing(self.home, self.path, NOW)
            self.assertEqual((job['seed'], job['archive']), ('-3', chosen[0]))
            receipt = self.records / self.path.name
            self.records.mkdir(parents=True)
            row = replay.run(self.home, job, 1, None, replay.Event(), receipt, {})
            launch = worker.launch_trial.call_args.args
            self.assertEqual(launch[6], chosen)
            self.assertEqual(launch[5]['environment']['MUSHROOM_EXPEDITION_POLICY'], 'hybrid')
            self.assertEqual(row['context'], anchor['context'])
            variety.seed_case.assert_not_called()
            fixtures.verify_prepared_manifest.assert_called_with(chosen[2] / 'restore.json', segment, -3)
            self.request.update(side='after', revision=LIVE, seeds=['1'])
            self.case.update(baseline=[anchor, row], verified_pin=dict(fix=FIX),
                             collecting={'current': dict(pin=dict(revision=LIVE, fix=FIX))})
            write_json(self.path, self.case)
            self.assertEqual(replay.missing(self.home, self.path, NOW)['archive'], first[0])
            fixtures.practice_cases.return_value = [other, chosen]
            self.assertIsNone(replay.missing(self.home, self.path, NOW))
            fixtures.practice_cases.side_effect = ValueError('bad archive')
            other_path = self.path.with_name('forage.json')
            fresh = self.natural(BASE, 4)
            write_json(other_path, dict(slug=other_path.stem, anchor=opportunity(self.runs, fresh),
                                        replay=dict(self.request, side='before', revision=BASE)))
            self.assertEqual(replay.next_job(self.home, self.records, NOW)[0], other_path)
            self.assertEqual(read_json(receipt)['error'], 'bad archive')

    def test_fresh_replay_uses_exact_source_and_records_the_failed_trial_without_a_judgment(self):
        bench, worker, fixtures, variety = Mock(), Mock(), Mock(), Mock()
        bench.installed_walk_profile.return_value = dict(baritone_sha256='a' * 64, bridge_sha256='a' * 64)
        fixtures.sha256.return_value = 'a' * 64
        fixtures.read_json.return_value = [dict(id='S1-stone', stage='stone', start=dict(kind='fresh'))]
        variety.seed_case.return_value = ('seed--3', -3, None)
        worker.snapshot.return_value = ('source.zip', 'checksum')
        worker.launch_trial.side_effect = lambda *args: dict(report=str(self.natural(BASE, -3)))
        self.records.mkdir(parents=True)
        job = replay.missing(self.home, self.path, NOW)
        receipt = self.records / self.path.name
        modules = dict(bench=bench, worker=worker, fixtures=fixtures, world_variety=variety)
        with patch.dict(sys.modules, modules), patch.object(replay.time, 'time', return_value=NOW), \
                patch.object(replay.subprocess, 'run'), patch.object(replay.tempfile, 'TemporaryDirectory',
                                                                      return_value=nullcontext(str(self.home))):
            row = replay.run(self.home, job, 1, None, replay.Event(), receipt, {})
        worker.snapshot.assert_called_once_with(BASE, self.home / 'bench/snapshots')
        args = worker.launch_trial.call_args.args
        self.assertEqual((args[2], args[6], args[7]), (BASE, ('seed--3', -3, None), 1))
        self.assertEqual(args[5]['environment']['MUSHROOM_EXPEDITION_LIVE_VIEW'], '1')
        self.assertEqual(row['seed'], '-3')
        self.assertEqual(read_json(receipt)['snapshot_sha256'], 'checksum')
        self.assertEqual(read_json(self.path), self.case)
