from argparse import Namespace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
import unittest
from unittest.mock import patch

from bench import run
from fixtures import (K, add_practice_fixtures, freeze_segment, practice_cases, practice_start_summary, read_json, sha256,
                      verify_prepared_manifest, write_json)
from heldout import configured_holdout
from kb import KNOWLEDGE_DATABASE, writer
from ladders import (CORE, SPEC, LadderRoster, baseline_scores, expedition_transitions, from_scratch_ready,
                     gate_scoreboard, load_roster, publish_prepared_roster, require_prepared_route, rung_progress,
                     rung_specs, rung_weights, validate_route_rungs)
from memo import ladder_facts, ladder_line, owner_memo, prior_ladder_revisions


REVISION = 'a' * 40
RUNG = 's3-portal-lava-bank'
AT = datetime(2026, 12, 4, 23, tzinfo=timezone.utc)


class RungSchedulingTests(unittest.TestCase):
    def test_prepared_catalog_covers_the_route_and_uses_native_launcher_stages(self):
        repo = CORE.parents[2]
        launcher = (repo / 'scripts/run-mushroom-java-survival.sh').read_text()
        stages = next(line for line in launcher.splitlines() if line.startswith('  assisted|'))
        allowed = set(stages.partition(')')[0].strip().split('|'))
        _, rungs = rung_specs({row['id']: row for row in read_json(CORE)}, 3)
        milestones = [tuple(rung['transition']) for rung in rungs.values() if rung.get('milestone_pass')]
        self.assertEqual(len(milestones), 19)
        self.assertEqual(set(milestones), expedition_transitions())
        self.assertEqual({rung['id'] for rung in rungs.values() if rung.get('before_bed')}, {'craft-bed'})
        self.assertTrue(all(rung['start'] == {'kind': 'archive', 'origin': 'assisted'} for rung in rungs.values()))
        self.assertLessEqual({rung['stage'] for rung in rungs.values()}, allowed)

    def test_full_route_waits_for_every_prepared_rung_to_pass(self):
        definitions = {
            name: {'start': {'origin': 'assisted', 'kind': 'archive'}, 'transition': edge, 'milestone_pass': True}
            for name, edge in (('bed', ['starter', 'stone']), ('pick', ['stone', 'iron']))
        }
        with TemporaryDirectory() as directory:
            home = Path(directory)
            starts = {name: [('seed-1', 1, home / name)] for name in definitions}
            ladder = LadderRoster(home, 'mac', 3, 'digest', 'core', 'definitions', definitions, starts)
            with (patch('ladders.rung_specs', return_value=(3, definitions)),
                  patch('ladders.expedition_transitions', return_value={('starter', 'stone'), ('stone', 'iron')})):
                require_prepared_route(ladder, {})
                mac = home / 'bench/ladders/progress-mac.json'
                linux = home / 'bench/ladders/progress-linux.json'
                write_json(mac, {'version': 3, 'rungs': {'bed': {'passed_once': True}}})
                write_json(linux, {'version': 2, 'rungs': {'pick': {'passed_once': True}}})
                self.assertFalse(from_scratch_ready(home, ladder, {}))
                write_json(linux, {'version': 3, 'rungs': {'pick': {'passed_once': True}}})
                self.assertTrue(from_scratch_ready(home, ladder, {}))
                starts['pick'] = [('seed-1', 1, None)]
                self.assertFalse(from_scratch_ready(home, ladder, {}))

    def test_prepared_restore_attests_stage_recipe_seed_and_bed(self):
        rung = {'id': 'craft-shield', 'stage': 'prepared-craft', 'benchmark_start': 'craft-shield'}
        manifest = {'seed': '14721', 'origin': 'assisted', 'benchmark_start': 'craft-shield',
                    'campaign': {'stage': 'prepared-craft'}, 'inventory': {'slots': [{'id': 'minecraft:white_bed'}]}}
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'restore.json'
            write_json(path, manifest)
            self.assertEqual(verify_prepared_manifest(path, rung, 14721), manifest)
            primary = {**rung, 'milestone_pass': True, 'transition': ['iron-home', 'iron-pickaxe']}
            write_json(path, {**manifest, 'campaign': {'stage': rung['stage'], 'phase': 'iron'}})
            with self.assertRaisesRegex(ValueError, 'starting milestone'):
                verify_prepared_manifest(path, primary, 14721)
            write_json(path, {**manifest, 'campaign': {'stage': rung['stage'], 'phase': 'iron', 'firstIronHome': True}})
            verify_prepared_manifest(path, primary, 14721)
            with self.assertRaisesRegex(ValueError, 'exact stage and seed'):
                verify_prepared_manifest(path, rung, 14722)
            write_json(path, {**manifest, 'benchmark_start': 'craft-iron-pickaxe'})
            with self.assertRaisesRegex(ValueError, 'own prepared starting state'):
                verify_prepared_manifest(path, rung, 14721)
            write_json(path, {**manifest, 'inventory': {'slots': []}})
            with self.assertRaisesRegex(ValueError, 'requires a bed'):
                verify_prepared_manifest(path, rung, 14721)

    def test_freeze_compacts_prepared_mac_regions_before_the_copy_is_read_only(self):
        from fixtures import prepare_restore, tar_digest
        segment = dict(id='craft-shield', stage='prepared-craft', benchmark_start='craft-shield',
                       transition=['iron', 'shield'], start=dict(origin='assisted', kind='archive'))
        with TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'restore.json'
            campaign = dict(stage='prepared-craft', phase='iron')
            write_json(source, dict(seed=37, origin='assisted', benchmark_start='craft-shield',
                                    campaign=campaign, inventory=dict(slots=[dict(id='minecraft:white_bed')])))
            write_json(root / 'restored-checkpoint.json', dict(campaign=campaign))
            world = root / 'world'
            (world / 'region').mkdir(parents=True)
            (world / 'level.dat').write_bytes(b'saved')
            region = world / 'region/r.1.0.mca'
            region.write_bytes(b'block' * 32_768)
            digest = tar_digest(world)
            with patch('fixtures.platform', 'darwin'), patch('fixtures.subprocess.run', side_effect=OSError) as run:
                archive = freeze_segment(root / 'archive', segment, [source], cohort_size=1) / 'seed-37'
            self.assertEqual(run.call_count, 1)
            self.assertEqual(Path(run.call_args.args[0][-2]), region)
            self.assertFalse((archive / 'world/region/r.1.0.mca').stat().st_mode & 0o222)
            self.assertEqual(read_json(archive / 'fixture.json')['sha256_of_tar'], digest)
            self.assertEqual(tar_digest(world), digest)
            restored = Path(read_json(prepare_restore(archive, root / 'copy'))['source'])
            self.assertEqual(tar_digest(restored), digest)

    def test_generated_mac_regions_still_restore_exactly_after_compression_or_a_partial_write(self):
        from fixtures import copy_fixture, prepare_restore, tar_digest
        with TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'restore.json'
            world = root / 'world'
            (world / 'region').mkdir(parents=True)
            (world / 'level.dat').write_bytes(b'header')
            (world / 'session.lock').write_bytes(b'lock')
            (world / 'region/r.0.1.mca').write_bytes(b'tiny')
            region = world / 'region/r.0.0.mca'
            region.write_bytes(b'block' * 32_768)
            original = tar_digest(world)

            for name, system, kind in [('saved', 'darwin', 'generated'), ('partial', 'darwin', 'generated'),
                                       ('plain', 'linux', 'generated'), ('harvest', 'darwin', 'harvested'),
                                       ('other', 'darwin', None)]:
                def compress(args, **kwargs):
                    self.assertEqual(args[:3], ['/usr/bin/ditto', '--noclone', '--hfsCompression'])
                    self.assertEqual(Path(args[-2]), region)
                    target = Path(args[-1])
                    if name == 'partial':
                        target.write_bytes(b'partial')
                        raise OSError('volume cannot compress')
                    target.write_bytes(region.read_bytes())

                with self.subTest(name=name), patch('fixtures.platform', system), \
                        patch('fixtures.subprocess.run', side_effect=compress) as run:
                    evidence = {'practice': {'kind': kind}} if kind else {}
                    archive = root / name
                    copy_fixture(source, archive, {'seed': 37}, 'assisted', evidence)
                    self.assertEqual(run.call_count, int(name in ('saved', 'partial')))
                    self.assertEqual(read_json(archive / 'fixture.json')['sha256_of_tar'], original)
                    restored = Path(read_json(prepare_restore(archive, root / (name + '-client')))['source'])
                    self.assertFalse((restored / 'session.lock').exists())
                    self.assertEqual(tar_digest(restored), original)
                    self.assertEqual(tar_digest(world), original)

    def test_practice_pool_accepts_native_archives_and_keeps_sealed_seeds_private(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            pool = home / 'bench/ladders/mac/v3/practice'
            rung = {'id': 'craft-bed', 'stage': 'prepared-craft', 'benchmark_start': 'craft-bed',
                    'before_bed': True}
            source = home / 'generated/restore.json'
            (source.parent / 'world/region').mkdir(parents=True)
            (source.parent / 'world/region/r.0.0.mca').write_text('region')
            (source.parent / 'world/level.dat').write_text('world')
            campaign = {'stage': rung['stage']}
            save = {'seed': '9', 'origin': 'assisted', 'benchmark_start': rung['id'], 'campaign': campaign}
            write_json(source, save)
            with self.assertRaisesRegex(ValueError, 'native start evidence'):
                add_practice_fixtures(home, pool, rung, [source])
            write_json(source.with_name('restored-checkpoint.json'), {'campaign': campaign})
            paths = add_practice_fixtures(home, pool, rung, [source])
            self.assertEqual(list(practice_cases(pool, rung)), [(paths[0].name, 9, paths[0])])
            self.assertEqual(add_practice_fixtures(home, pool, rung, [source]), paths)
            write_json(home / 'bench/held-out/linux/prepared-v3/roster.json',
                       {'segments': {rung['id']: [{'seed': 10}]}})
            write_json(source, {**save, 'seed': '10'})
            with self.assertRaisesRegex(ValueError, 'sealed cohort'):
                add_practice_fixtures(home, pool, rung, [source])
            source.with_name('restored-checkpoint.json').unlink()
            write_json(source, {**save, 'seed': '11', 'practice': {'kind': 'harvested'}})
            harvested, = add_practice_fixtures(home, pool, rung, [source], harvested=True, from_start='seed-11-a')
            self.assertEqual(read_json(harvested / 'fixture.json')['practice']['kind'], 'harvested')
            self.assertEqual(add_practice_fixtures(home, pool, rung, [source], harvested=True,
                                                   from_start='seed-11-a'), [])
            (source.parent / 'world/level.dat').write_text('different world state')
            other, = add_practice_fixtures(home, pool, rung, [source], harvested=True, from_start='seed-11-b')
            self.assertNotEqual(other, harvested)
            row = practice_start_summary((harvested.name, 11, harvested), {'pass': 1, 'fail': 3, 'unscored': 2})
            self.assertEqual((row['wins'], row['tries'], row['unscored']), (1, 4, 2))

    def test_parks_and_unparks_with_hysteresis_and_ignores_rig_failures(self):
        outcomes = ['pass'] * 8 + ['fail'] * 2
        self.assertFalse(rung_progress(outcomes[:9])['parked'])
        self.assertEqual(rung_progress(outcomes), {
            'parked': True, 'passed_once': True, 'wins': 8, 'tries': 10, 'rate': .8,
        })
        after = outcomes + [None, 'fail', 'fail']
        self.assertTrue(rung_progress(after)['parked'])
        self.assertFalse(rung_progress(after + ['fail'])['parked'])

    def test_maintenance_share_and_learning_weights(self):
        progress = {'stronghold': rung_progress([]),
                    'end': rung_progress(['pass', 'fail']),
                    'portal': rung_progress(['pass'] * 10),
                    'nether': rung_progress(['fail'] * 10)}
        self.assertEqual(rung_weights(progress, 18), ('rung', {'stronghold': .25, 'end': .25}))
        self.assertEqual(rung_weights(progress, 19), ('rung-maintenance', {'portal': 1, 'nether': 1}))

    def test_parked_only_uses_a_heartbeat_while_unfinished_perfect_rungs_can_get_evidence(self):
        parked = {'portal': rung_progress(['pass'] * 10)}
        self.assertEqual(rung_weights(parked, 0), ('rung', {}))
        self.assertEqual(rung_weights(parked, 0, idle_heartbeat=True), ('rung-maintenance', {'portal': 1}))
        perfect = {'end': rung_progress(['pass'] * 4)}
        self.assertGreater(rung_weights(perfect, 0)[1]['end'], 0)

    def test_subskill_alone_cannot_cover_a_milestone(self):
        _, rungs = rung_specs({row['id']: row for row in read_json(CORE)}, 3)
        rungs['clear-end-crystals']['milestone_pass'] = False
        with self.assertRaisesRegex(ValueError, 'missing milestone pass checks: end-crystals'):
            validate_route_rungs(rungs)
        rungs['clear-end-crystals']['milestone_pass'] = True
        rungs['clear-open-crystals']['milestone_pass'] = True
        with self.assertRaisesRegex(ValueError, 'Duplicate milestone pass check'):
            validate_route_rungs(rungs)


class LadderScoreboardTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name).resolve()
        self.root = self.home / 'bench/ladders/mac/v1'
        self.core = {row['id']: row for row in read_json(CORE)}
        self.roster = {'version': 1, 'host': 'mac', 'core_sha256': sha256(CORE),
                       'definitions_sha256': sha256(SPEC), 'rungs': {RUNG: [{'seed': seed} for seed in range(K)]}}
        write_json(self.root / 'roster.json', self.roster)
        self.ladder = load_roster(self.home, 'mac', 1, self.core)

    def test_prepared_private_roster_requires_separate_seeds_and_exact_public_roster(self):
        root = self.home / 'bench/held-out/mac/prepared-v1'
        root.mkdir(parents=True, mode=0o700)
        manifest = root / 'roster.json'
        payload = {'version': 1, 'host': 'mac', 'public_roster': self.ladder.identity,
                   'segments': {RUNG: [{'seed': 100 + i} for i in range(K)]}}
        write_json(manifest, payload)
        manifest.chmod(0o600)
        private = configured_holdout(self.home, 'mac', self.ladder.definitions, ladder=self.ladder)
        self.assertEqual(private.root, root)
        self.assertEqual(len(private.roster[RUNG]), K)
        payload['segments'][RUNG][0]['seed'] = 0
        write_json(manifest, payload)
        manifest.chmod(0o600)
        with self.assertRaisesRegex(ValueError, 'outside the visible roster'):
            configured_holdout(self.home, 'mac', self.ladder.definitions, ladder=self.ladder)

    def test_publishing_prepared_archives_binds_the_sealed_restore_manifest(self):
        self.check_prepared_archives(K)

    def test_publishing_larger_prepared_archive_pairs_freezes_both_cohort_sizes(self):
        self.check_prepared_archives(30)

    def check_prepared_archives(self, size):
        rung = {'id': RUNG, 'parent': 'S3-portal', 'transition': ['portal-site', 'nether'],
                'stage': 'prepared-portal-bank', 'milestone_pass': True, 'native_marker': 'Native prepared frame passed:',
                'start': {'kind': 'archive', 'origin': 'assisted'}}
        catalog = self.home / 'catalog.json'
        write_json(catalog, {'version': 3, 'rungs': [rung]})
        public = self.home / 'bench/ladders/mac/v3/fixtures' / RUNG
        private_root = self.home / 'bench/held-out/mac/prepared-v3'
        private_root.mkdir(parents=True, mode=0o700)
        private = private_root / 'v3/fixtures' / RUNG
        for target, offset in ((public, 0), (private, 100)):
            sources = []
            for seed in range(offset, offset + size):
                name = f'seed-{seed}'
                source = self.home / 'build' / name / 'restore.json'
                world = source.parent / 'world'
                region = world / 'region' / 'r.0.0.mca'
                region.parent.mkdir(parents=True)
                region.write_bytes(b'test region')
                (world / 'level.dat').write_text(name)
                data = {'seed': str(seed), 'origin': 'assisted', 'campaign': {'stage': rung['stage'], 'phase': 'portal-site'},
                        'inventory': {'slots': [{'id': 'minecraft:white_bed'}]}}
                write_json(source, data)
                write_json(source.with_name('restored-checkpoint.json'), {'campaign': data['campaign']})
                sources.append(source)
            freeze_segment(target.parent, rung, sources, cohort_size=size)

        with (patch('ladders.definition_file', return_value=catalog),
              patch('ladders.expedition_transitions', return_value={('portal-site', 'nether')})):
            publish_prepared_roster(self.home, 'mac', 3, self.core, cohort_size=size)
            visible = load_roster(self.home, 'mac', 3, self.core)
            self.assertEqual(visible.cohort_size, size)
            self.assertEqual(len(visible.starts[RUNG]), size)
            if size != K:
                with self.assertRaisesRegex(ValueError, 'size must match'):
                    publish_prepared_roster(self.home, 'mac', 3, self.core, sealed=True, cohort_size=K)
            manifest = publish_prepared_roster(self.home, 'mac', 3, self.core, sealed=True)
            self.assertEqual(manifest.stat().st_mode & 0o077, 0)
            sealed = configured_holdout(self.home, 'mac', visible.definitions, ladder=visible)
            self.assertEqual(len(sealed.roster[RUNG]), size)
            scoped_public = publish_prepared_roster(self.home, 'mac', 3, self.core, scope=[RUNG], cohort_size=size)
            scoped = load_roster(self.home, 'mac', 3, self.core, scope=[RUNG])
            self.assertEqual(scoped.identity['manifest'], scoped_public.name)
            self.assertNotEqual(scoped.identity, visible.identity)
            scoped_private = publish_prepared_roster(self.home, 'mac', 3, self.core, sealed=True, scope=[RUNG])
            self.assertEqual(scoped_private.name, scoped_public.name)
            self.assertEqual(configured_holdout(self.home, 'mac', scoped.definitions, ladder=scoped).roster.keys(),
                             scoped.definitions.keys())
            self.assertEqual(load_roster(self.home, 'mac', 3, self.core).identity, visible.identity)
            if size != K:
                payload = read_json(manifest)
                short = {**payload, 'segments': {RUNG: payload['segments'][RUNG][:-1]}}
                write_json(manifest, short)
                with self.assertRaisesRegex(ValueError, f'needs {size} distinct'):
                    configured_holdout(self.home, 'mac', visible.definitions, ladder=visible)
                write_json(manifest, payload)
            restore = private / 'seed-100/restore.json'
            restore.parent.chmod(0o700)
            write_json(restore, {**read_json(restore), 'inventory': {'slots': []}})
            with self.assertRaisesRegex(ValueError, 'sealed restore identity'):
                configured_holdout(self.home, 'mac', visible.definitions, ladder=visible)

    def receipt(self, name, *, stamp=AT, bridge='bridge', wins=4):
        trials = []
        for index, (fixture, seed, _) in enumerate(self.ladder.starts[RUNG]):
            report = self.root / 'runs' / name / str(index)
            report.mkdir(parents=True, exist_ok=True)
            (report / 'source-build.txt').write_text(f'Revision {REVISION}\n')
            if index < wins:
                (report / 'status').write_text('finished\n')
                (report / 'playtest.log').write_text(self.ladder.definitions[RUNG]['pass']['log_markers'][0] + '\n')
            else:
                (report / 'status').write_text('failed\n')
                (report / 'controller.log').write_text('Error: The frame did not light\n')
            trials.append({'fixture': fixture, 'seed': seed, 'host': self.ladder.host, 'fixture_sha256': None,
                           'report': str(report), 'returncode': 0 if index < wins else 1,
                           'outcome': 'pass' if index < wins else 'fail-bot', 'category': None})
        path = self.root / 'results' / REVISION / f'{name}.json'
        write_json(path, {'revision': REVISION, 'finished_at': stamp.isoformat(), 'scope': 'ladder',
                          'suite_sha256': sha256(CORE), 'bridge_sha256': bridge, 'hosts': [self.ladder.host],
                          'ladder_roster': self.ladder.identity, 'tick_rate': 20,
                          'live_view': False, 'hud_debug': True, 'chat_debug': True,
                          'segments': {RUNG: {'runs': trials}}})
        return path

    def test_native_cohort_pass_counts_toward_route_without_rewriting_practice(self):
        path = self.receipt('complete', wins=1)
        release = self.home / 'releases/production-mac-java.json'
        write_json(release, {'revision': REVISION, 'pin': {'exact_revision': REVISION}, 'native': {'verified': True}})
        progress = self.home / 'bench/ladders/progress-mac.json'
        write_json(progress, {'version': self.ladder.version, 'rungs': {RUNG: {'passed_once': False}}})
        original = progress.read_bytes()
        with patch('ladders.require_prepared_route'):
            self.assertTrue(from_scratch_ready(self.home, self.ladder, self.core))
            self.assertEqual(progress.read_bytes(), original)
            self.receipt('later', wins=0, stamp=AT + timedelta(seconds=1))
            self.assertTrue(from_scratch_ready(self.home, self.ladder, self.core))
            self.assertEqual(baseline_scores(self.ladder, REVISION, AT + timedelta(seconds=1))[RUNG]['pass'], 0)
            payload = read_json(path)
            payload['segments'][RUNG]['runs'][2]['report'] = payload['segments'][RUNG]['runs'][1]['report']
            write_json(path, payload)
            self.assertFalse(from_scratch_ready(self.home, self.ladder, self.core))
            self.receipt('complete', wins=1)
            native = self.root / 'runs/complete/0/playtest.log'
            native.unlink()
            self.assertFalse(from_scratch_ready(self.home, self.ladder, self.core))
            self.receipt('complete', wins=1)
            payload = read_json(path)
            payload['segments'][RUNG]['runs'].pop()
            write_json(path, payload)
            self.assertFalse(from_scratch_ready(self.home, self.ladder, self.core))

    def test_unverified_or_experimental_results_cannot_open_the_route(self):
        receipt = self.receipt('complete', wins=1)
        release = self.home / 'releases/production-mac-java.json'
        pin = 'b' * 40
        with (patch('ladders.require_prepared_route'),
              patch('ladders.prior_ladder_revisions', return_value=[], create=True) as earlier):
            self.assertFalse(from_scratch_ready(self.home, self.ladder, self.core))
            write_json(release, {'revision': pin, 'pin': {'exact_revision': pin}, 'native': {'verified': True}})
            self.assertFalse(from_scratch_ready(self.home, self.ladder, self.core))
            earlier.return_value = [REVISION]
            self.assertTrue(from_scratch_ready(self.home, self.ladder, self.core))
            payload = read_json(receipt)
            override = 'c' * 40
            for trial in payload['segments'][RUNG]['runs']:
                (Path(trial['report']) / 'source-build.txt').write_text(f'Revision {override}\n')
            write_json(receipt, {**payload, 'native_revision': override})
            self.assertFalse(from_scratch_ready(self.home, self.ladder, self.core))
            self.receipt('complete', wins=1)
            payload['ladder_roster']['sha256'] = 'c' * 64
            write_json(receipt, payload)
            self.assertFalse(from_scratch_ready(self.home, self.ladder, self.core))
            self.receipt('complete', wins=1)
            write_json(release, {'revision': pin, 'pin': {'exact_revision': pin}, 'native': {'verified': False}})
            self.assertFalse(from_scratch_ready(self.home, self.ladder, self.core))

    def test_scores_require_frozen_starts_and_native_exact_source(self):
        valid = self.receipt('valid')
        self.receipt('unmatched-bridge', stamp=AT + timedelta(seconds=2), bridge='other', wins=10)
        self.receipt('future', stamp=AT + timedelta(minutes=2), wins=10)
        altered = self.receipt('duplicate', stamp=AT + timedelta(seconds=1), wins=10)
        body = read_json(altered)
        trials = body['segments'][RUNG]['runs']
        trials[-1] = trials[0]
        write_json(altered, body)
        loaded = baseline_scores(self.ladder, REVISION, AT + timedelta(seconds=4), bridge='bridge')
        self.assertEqual(loaded[RUNG], {'pass': 4, 'scored': 10, 'attempt': valid.name,
                                      'sha256': sha256(valid), 'bridge_sha256': 'bridge'})
        result = read_json(valid)
        native = Path(result['segments'][RUNG]['runs'][0]['report']) / 'source-build.txt'
        native.write_text(f'Revision {"b" * 40}\n')
        self.assertEqual(baseline_scores(self.ladder, REVISION, AT, bridge='bridge'), {})

    def test_memo_shows_native_rung_counts_and_keeps_pending_explicit(self):
        self.receipt('complete')
        with writer(self.home / KNOWLEDGE_DATABASE):
            pass
        with patch('memo.production_pin', return_value=REVISION):
            path, _ = owner_memo(self.home, at=AT)
        text = path.read_text()
        self.assertIn('S3.2 Cast from lava bank 4/10', text)
        self.assertIn('S8.1 Quarter health unmeasured', text)
        self.assertIn('Headline product unavailable', text)
        self.assertLessEqual(len(text.splitlines()), 40)

    def test_memo_labels_a_verified_previous_main_rung_after_the_production_pin_moves(self):
        pin = 'b' * 40
        self.receipt('complete')
        core_score = {'cohort': (1, 2, 3, 'bridge')}
        with patch('memo.prior_ladder_revisions', return_value=[REVISION], create=True):
            rows = ladder_facts(self.home, 'mac', pin, AT, core_score)
            different = ladder_facts(self.home, 'mac', pin, AT, {'cohort': (1, 2, 3, 'other')})
            current = ladder_facts(self.home, 'mac', REVISION, AT, core_score)
        self.assertIn('Cast from lava bank 4/10 (earlier build `aaaaaaaa`)', ladder_line('Mac', rows))
        self.assertIn('Quarter health unmeasured', ladder_line('Mac', rows))
        self.assertIn('Cast from lava bank unmeasured', ladder_line('Mac', different))
        self.assertNotIn('earlier build', ladder_line('Mac', current))
        self.assertFalse(baseline_scores(self.ladder, pin, AT))

    def test_ladder_history_walks_main_in_order_and_excludes_a_side_branch(self):
        root = self.home / 'history'
        root.mkdir()

        def git(*args):
            return subprocess.check_output(['git', '-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid',
                                            *args], cwd=root, text=True).strip()

        def commit(name):
            git('commit', '--no-gpg-sign', '--allow-empty', '-q', '-m', name)
            revision = git('rev-parse', 'HEAD')
            (self.root / 'results' / revision).mkdir(parents=True)
            return revision

        git('init', '-q', '-b', 'main')
        first = commit('oldest')
        git('checkout', '-q', '-b', 'candidate')
        commit('experiment')
        git('checkout', '-q', 'main')
        second = commit('newer')
        pin = commit('production')
        with patch('ladders.ROOT', root):
            self.assertEqual(prior_ladder_revisions(self.ladder, pin), [second, first])
            self.assertEqual(prior_ladder_revisions(self.ladder, 'c' * 40), [])

    def test_memo_rechecks_old_rungs_and_ignores_unmerged_candidates(self):
        path = self.receipt('candidate')
        pin = 'b' * 40
        with patch('memo.prior_ladder_revisions', return_value=[], create=True):
            self.assertNotIn('4/10', ladder_line('Mac', ladder_facts(self.home, 'mac', pin, AT, {'cohort': None})))
        source = Path(read_json(path)['segments'][RUNG]['runs'][0]['report']) / 'source-build.txt'
        source.unlink()
        with patch('memo.prior_ladder_revisions', return_value=[REVISION], create=True):
            self.assertNotIn('4/10', ladder_line('Mac', ladder_facts(self.home, 'mac', pin, AT, {'cohort': None})))

    def test_memo_labels_calibration_from_a_separate_exact_revision(self):
        write_json(self.root / 'roster.json', {**self.roster, 'calibration_revision': REVISION})
        self.ladder = load_roster(self.home, 'mac', 1, self.core)
        self.receipt('calibration')
        with writer(self.home / KNOWLEDGE_DATABASE):
            pass
        with patch('memo.production_pin', return_value='b' * 40):
            path, _ = owner_memo(self.home, at=AT)
        self.assertIn('Cast from lava bank 4/10 (calibration `aaaaaaaa`)', path.read_text())

    def test_gate_reports_the_rung_and_the_unmeasured_candidate(self):
        self.receipt('known-base')
        scores, text = gate_scoreboard(self.ladder, {'base': REVISION, 'candidate': 'b' * 40}, AT,
                                       bridge='bridge')
        self.assertEqual(scores['scores']['base'][RUNG]['pass'], 4)
        self.assertFalse(scores['scores']['candidate'])
        self.assertIn('S3-portal rung 2, Cast from lava bank · 4/10 → Unmeasured', text)

    def test_linux_ladder_keeps_its_own_scores_and_requires_all_trials_scorable(self):
        mac = self.ladder
        self.root = self.home / 'bench/ladders/linux/v1'
        write_json(self.root / 'roster.json', {**self.roster, 'host': 'linux'})
        self.ladder = load_roster(self.home, 'linux', 1, self.core)
        valid = self.receipt('linux', wins=6)
        self.assertEqual(baseline_scores(mac, REVISION, AT), {})
        self.assertEqual(baseline_scores(self.ladder, REVISION, AT)[RUNG]['pass'], 6)
        attempt = read_json(valid)
        attempt['segments'][RUNG]['runs'][-1]['outcome'] = 'fail-harness'
        write_json(valid, attempt)
        self.assertEqual(baseline_scores(self.ladder, REVISION, AT), {})

    def test_paired_rungs_refuse_different_starting_worlds(self):
        self.roster['rungs']['s3-portal-prebuilt-frame'] = [{'seed': seed} for seed in range(1, K + 1)]
        write_json(self.root / 'roster.json', self.roster)
        with self.assertRaisesRegex(ValueError, 'same ordered starting worlds'):
            load_roster(self.home, 'mac', 1, self.core)

    def test_ladder_runner_sets_scope_and_yields_to_production_gate(self):
        runtime = self.home / 'mac-runtime'
        runtime.mkdir()
        jar = runtime / 'mc-agent-mcp-test.jar'
        jar.touch()
        archive = runtime / 'fixture.zip'
        archive.touch()
        lease_path = self.home / 'test-slot'
        write_json(self.home / 'dads-beast/pool-config.json',
                   {'bench_work_mix': {'dojo': 60, 'exam': 25, 'exploration': 15}})
        args = Namespace(revision=REVISION, segments=[RUNG], k=1, tick_rate=20, slot_wait=15,
                         baseline=False, host='mac', hud_debug=True, resume=[], reattach=[], reattach_mac=[])

        def finish(runtime, jar, revision, source, root, segment, case, slot, lease, rate, stop):
            watch = '1' if getattr(args, 'watch', False) else '0'
            self.assertEqual(segment['environment'].get('MUSHROOM_EXPEDITION_LIVE_VIEW', '1'), watch)
            self.assertEqual(segment['environment']['MUSHROOM_EXPEDITION_WATCHER'], watch)
            self.assertEqual(segment['environment']['MUSHROOM_EXPEDITION_HUD_DEBUG'], '1')
            self.assertEqual(segment['environment']['MUSHROOM_EXPEDITION_CHAT_DEBUG'], '1')
            self.assertEqual(segment['stage'], 'portal-cast')
            root.mkdir(parents=True, exist_ok=True)
            (root / 'source-build.txt').write_text(f'Revision {revision}\n')
            (root / 'status').write_text('finished\n')
            (root / 'playtest.log').write_text(segment['pass']['log_markers'][0] + '\n')
            return {'fixture': case[0], 'seed': case[1], 'host': 'mac', 'outcome': 'pass',
                    'fixture_sha256': None, 'category': None, 'report': str(root), 'returncode': 0}

        with (patch('bench.git', return_value=REVISION), patch('bench.display_runtime', return_value=REVISION),
              patch('bench.hud_supported', return_value=True), patch('bench.snapshot', return_value=(archive, 'digest')),
              patch('bench.unpack'), patch('bench.mac_trial_disk_has_room', return_value=True),
              patch('bench.record_hud_condition', side_effect=lambda result, _enabled: result),
              patch('bench.launch_trial', side_effect=finish) as launch,
              patch('bench.admit_workers', side_effect=lambda *_args, **_kw: [(0, lease_path.open('a'))]) as admit):
            pilot = run(args, self.home, self.ladder.definitions, ladder=self.ladder)
            self.assertEqual(pilot['segments'][RUNG]['pass'], 1)
            self.assertEqual(baseline_scores(self.ladder, REVISION, datetime.now(timezone.utc)), {})
            args.resume = [self.root / 'results' / REVISION / f'{pilot["run_id"]}.json']
            args.k = K
            result = run(args, self.home, self.ladder.definitions, ladder=self.ladder)
            args.resume = []
            args.k = 1
            args.watch = True
            watched = run(args, self.home, self.ladder.definitions, ladder=self.ladder)
        self.assertTrue(watched['watcher_enabled'])
        self.assertTrue(watched['live_view'])
        self.assertEqual(launch.call_count, K + 1)
        self.assertTrue(all(call.kwargs['defer_to_gate'] and not call.kwargs['gate_priority']
                            for call in admit.call_args_list))
        self.assertEqual(result['scope'], 'ladder')
        self.assertEqual(result['segments'][RUNG]['pass'], K)
        self.assertIsNone(result['headline']['product_of_pass_rates'])
        self.assertFalse((self.home / 'bench/results' / f'{REVISION}.json').exists())
