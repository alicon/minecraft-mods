from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from uuid import UUID

from contact_sheet import write_png
from creative_recurrence import next_replay, public_replay_path, replay_case
from creative_rotation import CreativeRotation
from fixtures import read_json, write_json
from kb import KNOWLEDGE_DATABASE, creative_findings, record_creative, writer
from standing import Backlog


KIND = 'Could not reach the last known position of the original Mushroom'
OWNER = str(UUID(int=11))
DOG = str(UUID(int=12))
AT = '2026-12-23T01:00:00Z'
PRIVATE_MARKERS = ('.mushroom-private-benchmark', '.mushroom-text-only')


class CreativeRecurrenceTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name).resolve()
        self.db = self.home / KNOWLEDGE_DATABASE

    def native_report(self, label, revision, *, marker=None, manifest_marker=None, terminal=KIND, source='bench'):
        root = self.home / 'bench/runs' / label
        report = root / f'expedition-survival.{label}'
        checkpoint = report / 'campaign-checkpoint-01'
        world = checkpoint / 'world'
        (world / 'region').mkdir(parents=True)
        (world / 'level.dat').write_bytes(b'disposable synthetic native fixture')
        (world / 'region/r.0.0.mca').write_bytes(b'native region placeholder for fixture copy')
        self.addCleanup(lambda: [p.chmod(0o755 if p.is_dir() else 0o644)
                                 for p in self.home.rglob('*') if not p.is_symlink()])
        write_json(checkpoint / 'restore.json', {'source': str(world), 'seed': 25, 'owner': OWNER, 'dog': DOG,
                                                'inventory': {'slots': []}, 'campaign': {'stage': 'iron', 'dog': DOG}})
        if manifest_marker:
            (checkpoint / manifest_marker).touch()
        (report / 'status').write_text('failed')
        (report / 'source-build.txt').write_text(f'Revision {revision}\n')
        (report / 'campaign-launch').write_text('stage=iron\nmode=fresh\n')
        (report / 'playtest.log').write_text(f'[{AT}] Run | Started the Survival controller. Stage iron, policy rules.\n'
                                            f'[{AT}] Result | Run stopped. {terminal}\n'
                                            f'[{AT}] Verification | The native game test exited with code 1.\n')
        (report / 'game.log').write_text('native session completed\n')
        (report / 'actions.jsonl').write_text('{"action":"observe","observation":{"inWorld":true}}\n')
        (report / 'screenshots').mkdir()
        write_png(report / 'screenshots/frame.png', 1, 1, [b'\x34\x56\x78'])
        if marker:
            (root / marker).touch()
        with writer(self.db) as db:
            db.execute('''INSERT INTO run (id, revision, category, report, source, outcome, finished_at)
                          VALUES (?, ?, 'An older category', ?, ?, 'fail-bot', ?)''',
                       (f'{source}:{revision}:{label}:S2-iron:seed-25', revision, str(report), source, AT))
        return report

    def test_only_distinct_public_native_revisions_can_generate_a_case(self):
        original = self.native_report('original', 'a' * 40)
        self.native_report('same-revision', 'a' * 40)
        self.native_report('linux-source', 'b' * 40, source='bench-linux')
        for index, marker in enumerate(PRIVATE_MARKERS):
            self.native_report(f'protected-{index}', 'b' * 40, marker=marker)
        self.assertIsNone(next_replay(self.home))
        self.native_report('other-kind', 'b' * 40, terminal='A different native failure')
        self.assertIsNone(next_replay(self.home))
        self.native_report('second-public', 'c' * 40)
        case = next_replay(self.home)
        self.assertEqual(case['creative']['failure_kind'], KIND)
        replay = replay_case(self.home, case['id'])
        self.assertEqual(replay.metadata['source_report'], str(original))
        self.assertEqual(next_replay(self.home), case)

    def test_marked_manifests_do_not_get_read_or_frozen(self):
        protected = [self.native_report('first', 'a' * 40, manifest_marker=PRIVATE_MARKERS[0]),
                     self.native_report('second', 'b' * 40, manifest_marker=PRIVATE_MARKERS[1])]
        from replay import read_checkpoint
        with patch('replay.read_checkpoint', wraps=read_checkpoint) as read:
            self.assertIsNone(next_replay(self.home))
        for report in protected:
            manifest = report / 'campaign-checkpoint-01/restore.json'
            self.assertFalse(any(call.args[0] == manifest for call in read.call_args_list))
        self.assertFalse((self.home / 'knowledge/replay-fixtures').exists())

    def test_linked_index_sidecar_is_never_opened(self):
        self.native_report('one', 'a' * 40)
        self.native_report('two', 'b' * 40)
        target = self.home / 'unrelated'
        target.write_text('not an index sidecar')
        sidecar = self.db.with_name(self.db.name + '-wal')
        sidecar.unlink(missing_ok=True)
        sidecar.symlink_to(target)
        with patch('creative_recurrence.sqlite3.connect') as connect:
            self.assertIsNone(next_replay(self.home))
        connect.assert_not_called()

    def test_lexical_and_resolved_marked_ancestors_and_links_are_ineligible(self):
        root = self.home / 'bench/runs'
        safe = root / 'public'
        safe.mkdir(parents=True)
        target = safe / 'restore.json'
        target.touch()
        alias = root / 'linked'
        alias.symlink_to(safe, target_is_directory=True)
        for marker in PRIVATE_MARKERS:
            with self.subTest(marker=marker):
                (safe / marker).touch()
                self.assertFalse(public_replay_path(alias / 'restore.json', root))
                self.assertFalse(public_replay_path(target, root))
                (safe / marker).unlink()
        self.assertTrue(public_replay_path(alias / 'restore.json', root))
        self.assertFalse(public_replay_path(root / 'archive.json', self.home / 'elsewhere'))
        final_link = root / 'linked.json'
        final_link.symlink_to(target)
        self.assertFalse(public_replay_path(final_link, root))

    def test_generated_fixture_metadata_is_not_read_under_a_marker(self):
        self.native_report('one', 'a' * 40)
        self.native_report('two', 'b' * 40)
        scenario = next_replay(self.home)['id']
        fixture = replay_case(self.home, scenario).fixture
        for marker in PRIVATE_MARKERS:
            with self.subTest(marker=marker):
                flag = fixture.parent / marker
                flag.touch()
                with patch('creative_recurrence.read_json', wraps=read_json) as opened:
                    with self.assertRaisesRegex(ValueError, 'frozen Creative checkpoint changed'):
                        replay_case(self.home, scenario)
                self.assertNotIn(fixture / 'fixture.json', [call.args[0] for call in opened.call_args_list])
                flag.unlink()

    def test_rejected_frozen_world_is_never_read(self):
        self.native_report('one', 'a' * 40)
        self.native_report('two', 'b' * 40)
        scenario = next_replay(self.home)['id']
        fixture = replay_case(self.home, scenario).fixture
        regions = fixture / 'world/region'
        regions.chmod(0o755)
        for marker in PRIVATE_MARKERS:
            with self.subTest(marker=marker):
                flag = regions / marker
                flag.touch()
                with self.assertRaisesRegex(ValueError, 'frozen Creative checkpoint changed'):
                    replay_case(self.home, scenario)
                flag.unlink()
        (regions / 'linked.mca').symlink_to(self.home / 'elsewhere')
        with self.assertRaisesRegex(ValueError, 'frozen Creative checkpoint changed'):
            replay_case(self.home, scenario)

    def test_same_checkpoint_flows_through_selection_restore_proof_and_knowledge(self):
        self.native_report('one', 'a' * 40)
        self.native_report('two', 'b' * 40)
        case = next_replay(self.home)
        scenario = case['id']
        revision = 'e' * 40
        standing = Backlog.__new__(Backlog)
        standing.qa = self.home
        standing.creative = CreativeRotation(self.home, {'revision': revision, 'seed': 14721})
        write_json(standing.creative.selection_path, {
            'catalog_version': standing.creative.version, 'cycle': 3,
            'scenario': scenario, 'platform': 'Mac · Java', 'adapter': 'java:category-replay'})
        self.assertEqual(standing.creative.next_selection(2), (scenario, 3))
        trial = standing.creative_trial(scenario, seed=999, kit_cycle=0)
        first = replay_case(self.home, scenario)
        self.assertEqual(trial.case, ('saved-checkpoint', 25, first.fixture))
        self.assertEqual(standing.definition(trial)['start']['kind'], 'archive')

        report = self.home / 'bench/creative' / revision / scenario / 'saved-checkpoint' / 'isolated' / 'expedition-survival.replay'
        report.mkdir(parents=True)
        (report / 'status').write_text('failed')
        (report / 'source-build.txt').write_text(f'Revision {revision}\n')
        (report / 'campaign-launch').write_text('stage=iron\nmode=resume\n')
        (report / 'playtest.log').write_text(f'[{AT}] Result | Run stopped. {KIND}\n'
                                            f'[{AT}] Verification | The native game test exited with code 1.\n')
        (report / 'game.log').write_text(f'Expedition Survival ready: seed=25 world=replay owner={OWNER}\n')
        write_json(report / 'restored-checkpoint.json', {'campaign': {'stage': 'iron', 'dog': DOG}})
        (report / 'actions.jsonl').write_text('{"action":"observe","observation":{"inWorld":true}}\n')
        (report / 'screenshots').mkdir()
        write_png(report / 'screenshots/frame.png', 1, 1, [b'\x12\x34\x56'])
        receipt = report.parent / 'creative-result.json'
        result = {'report': str(report), 'host': 'mac', 'seed': 25, 'outcome': 'fail-bot', 'category': KIND,
                  'fixture_sha256': 'wrong'}
        payload = {'revision': revision, 'scenario': scenario, 'run_id': 'isolated',
                   'hosts': ['mac'], 'platform': 'mac',
                   'segments': {'iron': {'runs': [result]}}}
        with self.assertRaisesRegex(ValueError, 'matching native restore receipt'):
            record_creative(self.db, scenario, [report])

        def import_result():
            write_json(receipt, payload)
            standing.sync_creative({'creative_imports': {'probe': str(receipt)}})
            return read_json(receipt.with_name('knowledge-import.json'))

        self.assertEqual(import_result()['status'], 'rejected')
        self.assertFalse(creative_findings(self.db))
        result['fixture_sha256'] = first.metadata['sha256_of_tar']
        payload['hosts'] = ['linux']
        self.assertIn('inconsistent native host', import_result()['reason'])
        self.assertFalse(creative_findings(self.db))
        payload['hosts'] = ['mac']
        result['timed_out'] = True
        self.assertIn('no conclusive native verdict', import_result()['reason'])
        self.assertFalse(creative_findings(self.db))
        result['timed_out'] = False
        self.assertEqual(import_result(), {'reports': 1, 'creative_evidence_added': 1, 'native_runs_added': 1})
        proof = read_json(receipt.with_name('reproduction.json'))
        self.assertTrue(proof['native_restore_verified'])
        self.assertTrue(proof['reproduced'])
        self.assertEqual(import_result()['creative_evidence_added'], 0)
        self.assertEqual(creative_findings(self.db)[0]['failure_kind'], KIND)
        self.assertIsNone(next_replay(self.home))
