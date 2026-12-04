import gzip
import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fixtures import prepare_restore, read_json, tar_digest, write_json
from history import Run
from kb import benchmark_runs, category_replay, ingest
from replay import SEGMENT, reproduction, run_replay


class CategoryReplayTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.database = self.root / 'knowledge.sqlite3'
        self.category = 'Error: Could not find a dry landing'
        self.revision = 'a' * 40

    def archive(self, name, stamp, *, locked=False, relocated=False):
        report = self.root / name
        checkpoint = report / 'campaign-checkpoint-1'
        world = checkpoint / 'world'
        (world / 'region').mkdir(parents=True)
        (world / 'level.dat').write_text(name)
        (world / 'region/r.0.0.mca').write_text('region')
        if locked:
            (world / 'session.lock').touch()
        owner = '12345678-0000-0000-0000-000000000001'
        dog = '12345678-0000-0000-0000-000000000002'
        source = f'C:\\QA\\{name}\\{checkpoint.name}\\world' if relocated else str(world)
        write_json(checkpoint / 'restore.json', {'source': source, 'seed': -11, 'owner': owner, 'dog': dog,
                   'inventory': {'slots': []}, 'campaign': {'stage': 'expedition', 'phase': 'iron', 'dog': dog}})
        row = Run(name, self.revision, 'expedition', None, 'pool', 'fail-bot', self.category, str(report),
                  20, f'2026-12-04T00:00:0{stamp}+00:00', self.category)
        ingest(self.database, [('mac', row)])
        return world

    def test_freezes_the_first_usable_checkpoint_and_copies_by_digest(self):
        self.archive('locked', 1, locked=True)
        source = self.archive('earliest-usable', 2, relocated=True)
        self.archive('later', 3)
        fixture = category_replay(self.database, self.category)
        meta = read_json(fixture / 'fixture.json')
        self.assertEqual(meta['source_run'], 'earliest-usable')
        self.assertEqual(meta['start'], 'preceding-checkpoint')
        self.assertEqual(meta['sha256_of_tar'], tar_digest(source))
        self.assertEqual(fixture, category_replay(self.database, self.category))
        scratch = self.root / 'restore-copy'
        scratch.mkdir()
        prepared = read_json(prepare_restore(fixture, scratch))
        self.assertEqual(prepared['source'], str((scratch / 'fixture-world').resolve()))
        self.assertEqual(tar_digest(scratch / 'fixture-world'), meta['sha256_of_tar'])

    def test_category_match_requires_native_identity_and_complete_observation(self):
        self.archive('source', 1)
        fixture = category_replay(self.database, self.category)
        report = self.root / 'new-report'
        report.mkdir()
        (report / 'source-build.txt').write_text(f'Revision {self.revision}\n')
        manifest = read_json(fixture / 'restore.json')
        (report / 'game.log').write_text(f'Expedition Survival ready: seed=-11 world=Copied Survival owner={manifest["owner"]}\n')
        checkpoint = report / 'restored-checkpoint.json'
        write_json(checkpoint, {'campaign': manifest['campaign']})
        row = {'report': str(report), 'seed': -11, 'outcome': 'fail-bot', 'category': self.category,
               'fixture_sha256': read_json(fixture / 'fixture.json')['sha256_of_tar']}
        result = {'revision': self.revision, 'run_id': 'replay', 'scope': 'category-replay',
                  'segments': {SEGMENT: {'runs': [row]}}}
        self.assertIs(reproduction(fixture, self.category, result)['reproduced'], True)
        row['category'] = 'Error: Player ran out of food'
        self.assertIs(reproduction(fixture, self.category, result)['reproduced'], False)
        row['outcome'] = 'timeout'
        self.assertIsNone(reproduction(fixture, self.category, result)['reproduced'])
        row.update(outcome='fail-bot', category=self.category)
        write_json(checkpoint, {'campaign': {**manifest['campaign'], 'dog': 'different native dog'}})
        self.assertIsNone(reproduction(fixture, self.category, result)['reproduced'])
        path = self.root / 'replay.json'
        write_json(path, result)
        with self.assertRaisesRegex(ValueError, 'outside the frozen benchmark'):
            list(benchmark_runs(path))

    def test_separate_archive_requires_the_failure_reports_exact_native_reopen(self):
        source = self.archive('matching-failure', 1)
        manifest = source.parent / 'restore.json'
        data = read_json(manifest)
        report = source.parent.parent
        checkpoint = report / 'restored-checkpoint.json'
        write_json(checkpoint, {'campaign': {**data['campaign'], 'phase': 'stone'}})
        (report / 'game.log').write_text(f'Expedition Survival ready: seed=-11 world=Copied Survival owner={data["owner"]}\n')
        self.assertIsNone(category_replay(self.database, self.category, checkpoint_path=manifest))
        write_json(checkpoint, {'campaign': data['campaign']})
        fixture = category_replay(self.database, self.category, checkpoint_path=manifest)
        self.assertEqual(read_json(fixture / 'fixture.json')['start'], 'native-reopen-checkpoint')

    def test_staged_seed_preserves_archive_game_rule_and_checks_native_mode(self):
        report = self.root / 'staged'
        target = 'Caused by: java.lang.AssertionError: Feeding fixture never observed Mushroom chasing the sheep'
        (report / 'saved-world').mkdir(parents=True)
        owner = '12345678-0000-0000-0000-000000000001'
        (report / 'game.log').write_text(f'Expedition Survival ready: seed=-11 world=Copied Survival owner={owner}\n')
        (report / 'source-build.txt').write_text(f'Revision {self.revision}\n')
        (report / 'campaign-launch').write_text('mode=staged\nstage=feeding\n')
        name = b'minecraft:respawn_radius'
        tag = b'\x03' + len(name).to_bytes(2, 'big') + name
        (report / 'saved-world/level.dat').write_bytes(gzip.compress(tag + b'\x00\x00\x00\x05'))
        row = Run('staged', self.revision, 'feeding', None, 'manual', 'fail-harness', target, str(report),
                  20, '2026-12-04T00:00:01+00:00', target)
        ingest(self.database, [('mac', row)])
        fixture = category_replay(self.database, target, use_seed=True)
        self.assertEqual(read_json(fixture / 'fixture.json')['spawn_radius'], 5)
        trial = {'report': str(report), 'seed': -11, 'outcome': 'fail-harness', 'category': target}
        result = {'revision': self.revision, 'run_id': 'probe', 'segments': {SEGMENT: {'runs': [trial]}}}
        receipt = reproduction(fixture, target, result)
        self.assertTrue(receipt['reproduced'])
        self.assertIsNone(receipt['native_restore_verified'])
        trial.update(host='windows', ready_receipt=None, returncode=1,
                     category='ValueError: Windows client never confirmed readiness on the expected fixture')
        with (report / 'game.log').open('a') as log:
            log.write('Caused by: java.lang.AssertionError: unrelated setup failure\n')
        self.assertIsNone(reproduction(fixture, target, result)['reproduced'])
        with (report / 'game.log').open('a') as log:
            log.write(target + '\n')
        observed = reproduction(fixture, target, result)
        self.assertTrue(observed['reproduced'])
        self.assertEqual(observed['category_evidence'], 'native-terminal-log')
        trial['timed_out'] = True
        self.assertIsNone(reproduction(fixture, target, result)['reproduced'])
        trial['timed_out'] = False
        (report / 'campaign-launch').write_text('mode=fresh\nstage=iron\n')
        self.assertIsNone(reproduction(fixture, target, result)['reproduced'])

    def test_legacy_village_replay_restores_and_verifies_the_native_start(self):
        archived = self.root / 'archive'
        (archived / 'saved-world').mkdir(parents=True)
        header = 'Expedition Survival ready: seed=-11 world=Survival owner=12345678-0000-0000-0000-000000000001\n'
        village = 'village -1024, 0, -416 start -1024, 71, -400'
        origin_log = 'Expedition side trip origin: ' + village + '\n'
        (archived / 'game.log').write_bytes((header + origin_log).replace('\n', '\r\n').encode())
        (archived / 'source-build.txt').write_text(f'Revision {self.revision}\n')
        (archived / 'campaign-launch').write_text('mode=fresh\nstage=iron\n')
        (archived / 'playtest.log').write_text('Stage iron, policy rules.\n')
        name = b'minecraft:respawn_radius'
        tag = b'\x03' + len(name).to_bytes(2, 'big') + name
        (archived / 'saved-world/level.dat').write_bytes(gzip.compress(tag + b'\x00\x00\x00\x00'))
        row = Run('village', self.revision, 'iron', None, 'pool', 'fail-bot', self.category, str(archived),
                  20, '2026-12-04T00:00:01+00:00', self.category)
        ingest(self.database, [('mac', row)])
        fixture = category_replay(self.database, self.category, use_seed=True)
        data = read_json(fixture / 'fixture.json')

        report = self.root / 'replayed'
        report.mkdir()
        (report / 'source-build.txt').write_text(f'Revision {self.revision}\n')
        (report / 'campaign-launch').write_text('mode=fresh\nstage=iron\n')
        (report / 'game.log').write_text(header)
        trial = {'report': str(report), 'seed': -11, 'outcome': 'fail-bot', 'category': self.category}
        result = {'revision': self.revision, 'run_id': 'probe', 'segments': {SEGMENT: {'runs': [trial]}}}
        self.assertIsNone(reproduction(fixture, self.category, result)['reproduced'])
        self.assertEqual(data['side_trip_origin'], village)

        legacy = self.root / 'legacy'
        data.pop('side_trip_origin')
        data['origin'] = 'natural'
        write_json(legacy / 'fixture.json', data)
        self.assertIsNone(reproduction(legacy, self.category, result)['reproduced'])
        (report / 'game.log').write_text(header + origin_log)
        with patch('bench.run', return_value=result) as bench:
            receipt = run_replay(legacy, self.category, self.root, self.revision, 'mac', 3500, 2)
        self.assertTrue(receipt['reproduced'])
        self.assertEqual(receipt['side_trip_origin'], village)
        segment = bench.call_args.args[2][SEGMENT]
        self.assertEqual(segment['start']['origin'], 'assisted')
        self.assertEqual(segment['environment']['MUSHROOM_EXPEDITION_SIDE_TRIP'], '1')
        self.assertEqual(segment['environment']['MUSHROOM_EXPEDITION_SIDE_TRIP_ORIGIN'], 'village')
        (archived / 'game.log').write_text(header)
        with self.assertRaisesRegex(ValueError, 'source game log'):
            reproduction(legacy, self.category, result)

    def test_baritone_seed_replay_requires_the_recorded_artifact_and_native_attestation(self):
        report = self.root / 'baritone-report'
        world = report / 'saved-world'
        world.mkdir(parents=True)
        jar = self.root / 'baritone.jar'
        jar.write_bytes(b'fixture artifact')
        digest = hashlib.sha256(jar.read_bytes()).hexdigest()
        owner = '12345678-0000-0000-0000-000000000001'
        (report / 'game.log').write_text(f'Expedition Survival ready: seed=-11 world=Survival owner={owner}\n')
        source_build = report / 'source-build.txt'
        source_build.write_text(f'Revision {self.revision}\nBaritone 1.17.0 SHA-256 {digest}\n')
        (report / 'campaign-launch').write_text('mode=fresh\nstage=adoption\n')
        (report / 'playtest.log').write_text('Stage adoption, policy rules.\n')
        name = b'minecraft:respawn_radius'
        tag = b'\x03' + len(name).to_bytes(2, 'big') + name
        (world / 'level.dat').write_bytes(gzip.compress(tag + b'\x00\x00\x00\x00'))
        row = Run('baritone', self.revision, 'adoption', None, 'bench', 'fail-bot', self.category,
                  str(report), 20, '2026-12-04T00:00:01+00:00', self.category)
        ingest(self.database, [('mac', row)])
        fixture = category_replay(self.database, self.category, use_seed=True)
        self.assertEqual(read_json(fixture / 'fixture.json')['baritone_sha256'], digest)

        trial = {'report': str(report), 'seed': -11, 'outcome': 'fail-bot', 'category': self.category}
        result = {'revision': self.revision, 'run_id': 'probe', 'baritone_sha256': digest,
                  'segments': {SEGMENT: {'runs': [trial]}}}
        other_jar = self.root / 'other-baritone.jar'
        other_jar.write_bytes(b'different artifact')
        with patch('bench.run', return_value=result) as run:
            for supplied in (None, other_jar):
                with self.assertRaisesRegex(ValueError, 'recorded Baritone artifact'):
                    run_replay(fixture, self.category, self.root, self.revision, 'mac', 6000, 2, baritone_jar=supplied)
            run.assert_not_called()
            receipt = run_replay(fixture, self.category, self.root, self.revision, 'mac', 6000, 2, baritone_jar=jar)
        self.assertTrue(receipt['reproduced'])
        self.assertEqual(receipt['baritone_sha256'], digest)
        self.assertEqual(run.call_args.args[0].baritone_jar, jar.resolve())
        source_build.write_text(f'Revision {self.revision}\n')
        self.assertIsNone(reproduction(fixture, self.category, result)['reproduced'])
        source_build.write_text(f'Revision {self.revision}\nBaritone 1.17.0 SHA-256 {"d" * 64}\n')
        self.assertIsNone(reproduction(fixture, self.category, result)['reproduced'])
