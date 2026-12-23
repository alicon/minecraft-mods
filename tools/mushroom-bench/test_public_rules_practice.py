from hashlib import sha256
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from public_rules_practice import nominate, timber_sequence


def event(at, name, observation=None, **fields):
    return dict(t=at, at=f'2026-12-23T00:00:{at:02d}Z', action=name,
                observation=observation, ok=True, **fields)


def wood_history():
    return [
        event(1, 'get_inventory', {'slots': []}),
        event(2, 'observe', {'position': {'x': 0.5, 'y': 64, 'z': 0.5}, 'onGround': True, 'inWorld': True}),
        event(3, 'go_to', {'arrived': True, 'ticks': 11, 'player': {'onGround': True}, 'position': [2.5, 64, 0.5]}),
        event(4, 'break_block', {'broken': True, 'block': 'minecraft:oak_log'}, args={'pos': [4, 65, 0]}),
        event(5, 'get_inventory', {'slots': [{'id': 'minecraft:oak_log', 'count': 1}]}),
    ]


class PublicRulesPractice(unittest.TestCase):
    def setUp(self):
        self.directory = TemporaryDirectory(dir=Path.home())
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name).resolve()

    def report(self, seed, revision='a' * 40, attempt='attempt', stage='S0-adopt'):
        report = self.root / revision / stage / f'seed-{seed}' / attempt / 'reports' / 'expedition-survival.public'
        report.mkdir(parents=True)
        (report / 'status').write_text('finished')
        (report / 'source-build.txt').write_text(f'Revision {revision}\n')
        (report / 'game.log').write_text('Expedition Survival adoption passed: dog=fixture\n'
                                         'Expedition Survival adoption reopened: dog=fixture\n')
        (report / 'actions.jsonl').write_text(''.join(json.dumps(row) + '\n' for row in wood_history()))
        owner = report.parent.parent
        job = 'linux-' + sha256(str(owner).encode()).hexdigest()[:24]
        request = dict(revision=revision, segment=stage, stage='adoption', seed=seed, origin='natural',
                       fixture=f'seed-{seed}', fixture_sha256=None, restore_sha256=None, environment={})
        (owner / 'request.json').write_text(json.dumps(request))
        (owner / 'linux-job.json').write_text(json.dumps(dict(job=job, request=request)))
        score = dict(request, job=job, returncode=0, timed_out=False, outcome='pass', host='linux', platform='linux',
                     report=str(report.relative_to(owner)))
        (owner / 'scored.json').write_text(json.dumps(score))
        return report

    def test_wood_is_walked_to_cut_and_carried(self):
        self.assertEqual(timber_sequence(wood_history()), ('go_to', 'mine_block'))
        with_pickup_walk = wood_history()
        with_pickup_walk.insert(-1, event(5, 'go_to', {
            'arrived': True, 'ticks': 7, 'player': {'onGround': True}, 'position': [3.5, 64, 0.5]}, args={'entityId': 7}))
        self.assertEqual(timber_sequence(with_pickup_walk), ('go_to', 'mine_block', 'go_to'))
        with_pickup_walk[-2]['observation'].update(arrived=False, reason='target entity is gone')
        self.assertEqual(timber_sequence(with_pickup_walk), ('go_to', 'mine_block', 'go_to'))
        with_pickup_walk[-2]['observation'].update(reason='collision')
        self.assertIsNone(timber_sequence(with_pickup_walk))

    def test_weak_native_signals_do_not_qualify(self):
        for row, changes in (
            (2, {'ticks': 0}), (2, {'position': [0.5, 64, 0.5]}),
            (3, {'already': True}), (3, {'block': 'minecraft:stone'}),
            (4, {'slots': []}), (4, {'slots': [{'id': 'minecraft:oak_planks', 'count': 4}]}),
        ):
            with self.subTest(row=row, changes=changes):
                trace = wood_history()
                trace[row]['observation'].update(changes)
                self.assertIsNone(timber_sequence(trace))
        self.assertIsNone(timber_sequence(wood_history()[1:]))
        for takeover in (event(3, 'avatar_skill', state='running'), event(3, 'watcher_wheel', state='yielded')):
            self.assertIsNone(timber_sequence([takeover, *wood_history()]))
        after_cut = wood_history()
        after_cut.insert(-1, event(5, 'move', {'onGround': True}, by='watcher'))
        self.assertIsNone(timber_sequence(after_cut))

    def test_two_starts_on_same_build_without_score_or_registry_write(self):
        first = self.report(4)
        duplicate = self.report(4, attempt='retry')
        other_build = self.report(7, revision='b' * 40)
        native_second = self.report(7)
        self.assertEqual(nominate([first, duplicate, other_build], self.root), [])
        result, = nominate([first, duplicate, other_build, native_second], self.root)
        self.assertEqual((result['drill'], result['starts'], result['situation']), ('log', 2, 'rules'))
        self.assertNotIn('score', result)
        self.assertNotIn('report', result)

    def test_protected_paths_and_unverified_native_results_are_never_read(self):
        protected = self.report(11)
        (protected.parents[2] / '.mushroom-text-only').touch()
        not_verified = self.report(12)
        (not_verified / 'game.log').write_text('Launcher status looks finished\n')
        symlink = self.report(13)
        (symlink / 'actions.jsonl').unlink()
        (symlink / 'actions.jsonl').symlink_to(protected / 'actions.jsonl')
        with patch('public_rules_practice.read_rows', side_effect=AssertionError('unverified evidence opened')):
            self.assertEqual(nominate([protected, not_verified, symlink], self.root), [])

    def test_rejects_copied_attempts_mismatched_builds_and_missing_reopen(self):
        copied = self.report(14)
        source = copied.parent.parent
        renamed = source.parent.parent / 'seed-15' / source.name
        shutil.copytree(source, renamed)
        wrong_build = self.report(16)
        (wrong_build / 'source-build.txt').write_text(f'Revision {"b" * 40}\n')
        no_reopen = self.report(17)
        (no_reopen / 'game.log').write_text('Expedition Survival adoption passed: dog=fixture\n')
        with patch('public_rules_practice.read_rows', side_effect=AssertionError('unverified evidence opened')):
            self.assertEqual(nominate([renamed / copied.relative_to(source), wrong_build, no_reopen], self.root), [])

    def test_rejects_private_metadata_before_reading_game_or_actions(self):
        for index, (name, changes) in enumerate((
            ('request.json', {'environment': {'MUSHROOM_EXPEDITION_PRIVATE_RUN': 'True'}}),
            ('linux-job.json', {'scope': 'held-out'}),
            ('scored.json', {'origin': 'text-only'}),
            ('scored.json', {'heldout': True}),
        ), 21):
            with self.subTest(file=name, changes=changes):
                report = self.report(index)
                metadata = report.parent.parent / name
                metadata.write_text(json.dumps(dict(json.loads(metadata.read_text()), **changes)))
                with patch('public_rules_practice.read_rows', side_effect=AssertionError('private evidence opened')):
                    self.assertEqual(nominate([report], self.root), [])
