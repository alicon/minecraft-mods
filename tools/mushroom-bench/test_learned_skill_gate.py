"""Synthetic proof shapes exercise rejection. These rows are not benchmark evidence."""

from argparse import Namespace
from contextlib import redirect_stderr
from hashlib import sha256
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from bench import DEFINITIONS, evaluate_gate
from dojo_transfer import compare_dojo, PRODUCTION_CONTROLS
from learned_skill_gate import REGISTRY, checked_registry_arms, earned_starts, registry_delta, verify_registration
from skill_chunks import candidates


BASE, CANDIDATE, LEARNED = 'a' * 40, 'b' * 40, 'c' * 40
OLD_PARAMS, NEW_PARAMS = {'scanRadius': 12}, {'scanRadius': 16}
ENTRY = dict(drill='log', evidence_revision=LEARNED, stage='S0-adopt', situation='rules',
             objective='starter-wood', sequence=['go_to', 'mine_block', 'go_to'], params=NEW_PARAMS)
KEY = (LEARNED, 'S0-adopt', 'rules', 'starter-wood', ('go_to', 'mine_block', 'go_to'))


def write_json(path, payload):
    path.write_text(json.dumps(payload))


def write_rows(path, rows):
    path.write_text(''.join(json.dumps(row) + '\n' for row in rows))


class LearnedSkillGate(unittest.TestCase):
    def setUp(self):
        self.directory = TemporaryDirectory(dir=Path.home())
        self.addCleanup(self.directory.cleanup)
        self.home = Path(self.directory.name).resolve()
        self.proofs = self.home / 'knowledge/candidate-jobs'
        self.proofs.mkdir(parents=True)

    def arm(self, revision, profile, score, *, private=False):
        attempt = self.home / 'bench/runs' / revision / 'dojo-log' / 'seed-100' / 'attempt'
        report = attempt / 'reports' / 'expedition-survival.proof'
        report.mkdir(parents=True)
        digest = 'd' * 64
        job = 'linux-' + sha256(str(attempt).encode()).hexdigest()[:24]
        env = {'MUSHROOM_DOJO_DRILL': 'log', 'MUSHROOM_DOJO_TRIES': '12',
               'MUSHROOM_EXPEDITION_HUD_DEBUG': '1', 'MUSHROOM_EXPEDITION_CHAT_DEBUG': '1'}
        if private:
            env['MUSHROOM_EXPEDITION_PRIVATE_RUN'] = 'true'
        request = dict(revision=revision, origin='assisted', stage='dojo', segment='dojo-log-level-1', seed=100,
                       fixture='seed-100', environment=env, bridge_sha256=digest, fps_cap=60, tick_rate=20)
        write_json(attempt / 'request.json', request)
        write_json(attempt / 'linux-job.json', dict(job=job, request=request))
        write_json(attempt / 'scored.json', dict(request, job=job, report=str(report.relative_to(attempt)),
                                               host='linux', platform='linux', outcome='pass', returncode=0, timed_out=False))
        (report / 'game.log').write_text('Dojo log finished 12 tries\n')
        (report / 'source-build.txt').write_text(f'Revision {revision}\n')
        (report / 'status').write_text('finished\n')
        native = [dict(drill='log', mode='fixed', arm='fixed', origin='assisted', committed_profile=True, dogVariant=False,
                       session_seed=100, arena=index, level=1, fingerprint=f'{index:016x}', params=profile,
                       score=score, production_control=PRODUCTION_CONTROLS['log']) for index in range(12)]
        write_rows(report / 'dojo-results.jsonl', native)
        batch = self.proofs / f'{revision[:4]}.jsonl'
        rows = [dict(row, source_revision=revision, platform='linux', report=str(report), fps_cap=60,
                     tick_rate=20, bridge_sha256=digest, hud_debug=True, chat_debug=True) for row in native]
        write_rows(batch, rows)
        return batch, rows, report

    def test_exact_winning_profile_and_repeated_chunk(self):
        base, _, _ = self.arm(BASE, OLD_PARAMS, 41)
        challenger, _, _ = self.arm(CANDIDATE, NEW_PARAMS, 64)
        args = ([(base, challenger)], BASE, CANDIDATE, 'linux')
        checked = checked_registry_arms(args[0], self.home, *args[1:])
        transfer = compare_dojo(*args)
        declared = registry_delta({}, {'collect_log': ENTRY})
        proof = verify_registration(declared, {KEY: {1, 2}}, checked, transfer)
        self.assertEqual(proof['collect_log']['starts'], 2)
        self.assertEqual(proof['collect_log']['dojo_sha256'], transfer['log']['sha256'])
        with self.assertRaisesRegex(ValueError, 'two distinct'):
            verify_registration(declared, {KEY: {1}}, checked, transfer)
        with self.assertRaisesRegex(ValueError, 'exact registered profile'):
            verify_registration({'collect_log': dict(ENTRY, params=OLD_PARAMS)}, {KEY: {1, 2}}, checked, transfer)

    def test_registry_rejects_null_other_malformed_entries_and_removal(self):
        self.assertEqual(registry_delta({}, {}), {})
        for before, after in (({}, {'collect_log': ENTRY, 'new_null': None}),
                              ({'old_null': None}, {'old_null': None, 'collect_log': ENTRY}),
                              ({}, {'collect_log': dict(ENTRY, unverified_winner=True)}),
                              ({}, {'collect_log': dict(ENTRY, params={'knob': float('nan')})})):
            with self.subTest(after=after), self.assertRaises(ValueError):
                registry_delta(before, after)
        with self.assertRaisesRegex(ValueError, 'cannot remove'):
            registry_delta({'collect_log': ENTRY}, {})

    def test_wood_pickup_skill_requires_the_matching_objective(self):
        entry = dict(ENTRY, situation='skills')
        self.assertEqual(registry_delta({}, {'collect_log': entry}), {'collect_log': entry})
        for unrelated in (dict(entry, objective='reach-another-goal'), dict(entry, situation='watcher', objective='approach')):
            with self.subTest(unrelated=unrelated), self.assertRaisesRegex(ValueError, 'practiced Dojo drill'):
                registry_delta({}, {'collect_log': unrelated})

    def test_registry_detects_nested_type_change_and_checks_winning_profile_type(self):
        before = dict(ENTRY, params={'nested': [{'knob': 1}]})
        after = dict(ENTRY, params={'nested': [{'knob': True}]})
        declared = registry_delta({'collect_log': before}, {'collect_log': after})
        self.assertEqual(list(declared), ['collect_log'])
        digests = dict(base='a', candidate='b')
        checked = {'log': ([before['params']], digests)}
        transfer = {'log': dict(sha256=digests, mean_gain=4, improvement_p=0.01)}
        with self.assertRaisesRegex(ValueError, 'exact registered profile'):
            verify_registration(declared, {KEY: {1, 2}}, checked, transfer)

    def test_tampered_score_wrong_build_and_protected_report(self):
        base, _, _ = self.arm(BASE, OLD_PARAMS, 41)
        challenger, rows, report = self.arm(CANDIDATE, NEW_PARAMS, 64)
        rows[0]['score'] = 100
        write_rows(challenger, rows)
        with self.assertRaisesRegex(ValueError, 'native course outcome'):
            checked_registry_arms([(base, challenger)], self.home, BASE, CANDIDATE, 'linux')
        rows[0]['score'] = 64
        rows[0]['source_revision'] = LEARNED
        write_rows(challenger, rows)
        with self.assertRaisesRegex(ValueError, 'exact public Linux'):
            checked_registry_arms([(base, challenger)], self.home, BASE, CANDIDATE, 'linux')
        rows[0]['source_revision'] = CANDIDATE
        write_rows(challenger, rows)
        (report / '.mushroom-text-only').touch()
        with self.assertRaisesRegex(ValueError, 'public Linux'):
            checked_registry_arms([(base, challenger)], self.home, BASE, CANDIDATE, 'linux')

    def test_native_batches_cannot_omit_attempts_or_use_private_requests(self):
        base, _, _ = self.arm(BASE, OLD_PARAMS, 41)
        challenger, rows, _ = self.arm(CANDIDATE, NEW_PARAMS, 64)
        write_rows(challenger, rows[:-1])
        with self.assertRaisesRegex(ValueError, 'complete native batch'):
            checked_registry_arms([(base, challenger)], self.home, BASE, CANDIDATE, 'linux')
        other = LEARNED
        challenger, _, _ = self.arm(other, NEW_PARAMS, 64, private=True)
        with self.assertRaisesRegex(ValueError, 'admitted drill and build'):
            checked_registry_arms([(base, challenger)], self.home, BASE, other, 'linux')

    def test_native_receipt_and_rows_do_not_exchange_booleans_for_integers(self):
        base, _, _ = self.arm(BASE, OLD_PARAMS, 41)
        challenger, rows, report = self.arm(CANDIDATE, {'nested': [{'knob': 1}]}, 1)
        with self.subTest(field='params'):
            changed = [dict(row, params={'nested': [{'knob': True}]}) for row in rows]
            write_rows(challenger, changed)
            with self.assertRaisesRegex(ValueError, 'native course outcome'):
                checked_registry_arms([(base, challenger)], self.home, BASE, CANDIDATE, 'linux')
        with self.subTest(field='score'):
            write_rows(challenger, [dict(row, score=True) for row in rows])
            with self.assertRaisesRegex(ValueError, 'native course outcome'):
                checked_registry_arms([(base, challenger)], self.home, BASE, CANDIDATE, 'linux')
        write_rows(challenger, rows)
        attempt = report.parent.parent
        for name, value in (('request.json', 1), ('linux-job.json', 1), ('scored.json', True)):
            path = attempt / name
            payload = json.loads(path.read_text())
            target = payload['request'] if name == 'linux-job.json' else payload
            target['witnessed_conditions'] = {'knob': value}
            write_json(path, payload)
        with self.assertRaisesRegex(ValueError, 'admitted drill and build'):
            checked_registry_arms([(base, challenger)], self.home, BASE, CANDIDATE, 'linux')

    def test_a_winning_guard_does_not_register_a_losing_or_unmatched_skill(self):
        digests = dict(base='a', candidate='b')
        checked = {'log': ([NEW_PARAMS], digests)}
        transfer = {'reach-log': dict(sha256=digests, mean_gain=30, improvement_p=0.01)}
        with self.assertRaisesRegex(ValueError, 'own drill'):
            verify_registration({'collect_log': ENTRY}, {KEY: {1, 2}}, checked, transfer)
        transfer['log'] = dict(sha256=digests, mean_gain=2, improvement_p=0.2)
        with self.assertRaisesRegex(ValueError, 'did not win'):
            verify_registration({'collect_log': ENTRY}, {KEY: {1, 2}}, checked, transfer)
        transfer['log'] = dict(sha256=dict(base='other', candidate='b'), mean_gain=2, improvement_p=0.02)
        with self.assertRaisesRegex(ValueError, 'did not win'):
            verify_registration({'collect_log': ENTRY}, {KEY: {1, 2}}, checked, transfer)
        with self.assertRaisesRegex(ValueError, 'practiced Dojo drill'):
            registry_delta({}, {'collect_log': dict(ENTRY, drill='reach-log')})

    def test_earned_proofs_group_by_build_stage_and_actual_seed(self):
        repeats = [(LEARNED, 'S0-adopt', 10, []), (LEARNED, 'S0-adopt', 10, []),
                   (LEARNED, 'S0-adopt', 11, []), (CANDIDATE, 'S0-adopt', 12, []), (LEARNED, 'S1-stone', 13, [])]
        with patch('learned_skill_gate.public_survival_rows', return_value=repeats), \
                patch('learned_skill_gate.timber_sequence', return_value=KEY[-1]):
            starts = earned_starts([], self.home)
        self.assertEqual(starts[KEY], {10, 11})
        self.assertEqual(len(starts), 3)

    def test_a_registry_avatar_sequence_requires_positive_linked_predictions(self):
        walk = dict(t=1, action='avatar_skill', name='go_to', state='succeeded', handle='walk', result={'arrived': True})
        cut = dict(t=3, action='avatar_skill', name='mine_block', state='succeeded', handle='cut',
                   result={'broken': True, 'block': 'minecraft:oak_log'})
        collect = dict(walk, t=5, handle='collect')
        pickup = dict(t=6, action='starter_wood_pickup', cut='cut', walk='collect', drop=7,
                      item='minecraft:oak_log', before=0, after=1)
        gain = dict(t=7, action='objective_progress', objective='starter-wood', completed=4)
        reached = dict(t=0, action='prediction_error', name='go_to', handle='walk', mismatch=False)
        mined = dict(t=2, action='prediction_error', name='mine_block', handle='cut', mismatch=False)
        picked = dict(reached, t=4, handle='collect')
        self.assertEqual(candidates([reached, walk, mined, cut, gain], require_confirmed=True), [])
        self.assertEqual(candidates([reached, walk, mined, cut, collect, pickup, gain], require_confirmed=True), [])
        self.assertEqual(candidates([reached, walk, mined, cut, dict(picked, name='place_water'), collect, pickup, gain],
                                    require_confirmed=True), [])
        chunk, = candidates([reached, walk, mined, cut, picked, collect, pickup, gain], require_confirmed=True)
        self.assertEqual(chunk['sequence'], ['go_to', 'mine_block', 'go_to'])

    def test_integration_keeps_the_natural_gate_required_after_provenance(self):
        base, _, _ = self.arm(BASE, OLD_PARAMS, 41)
        challenger, _, _ = self.arm(CANDIDATE, NEW_PARAMS, 64)
        args = Namespace(claims=['S0-adopt'], host='linux', tick_rate=20, issue=None, override=None,
                         change_kind='fix', full_suite=True, dojo_evidence=[(base, challenger)], skill_reports=[])
        definitions = {item['id']: item for item in json.loads(DEFINITIONS.read_text())}
        receipt = self.home / 'bench/gates' / f'{CANDIDATE}.json'

        def source(*command):
            if command[0] == 'diff':
                return REGISTRY
            if command[0] == 'ls-tree':
                return REGISTRY if CANDIDATE in command else ''
            if command == ('show', f'{CANDIDATE}:{REGISTRY}'):
                return json.dumps({'collect_log': ENTRY})
            raise AssertionError(command)

        with patch('bench.production_pin', return_value=BASE), patch('bench.git', side_effect=source), \
                patch('bench.configured_holdout', side_effect=StopIteration('natural gate remains pending')), \
                patch('learned_skill_gate.earned_starts', return_value={KEY: {1, 2}}), redirect_stderr(io.StringIO()):
            self.assertEqual(evaluate_gate(args, self.home, definitions, CANDIDATE, BASE, receipt), 1)
            failure = json.loads(receipt.read_text())['hosts']['linux']
            self.assertEqual(failure['verdict'], 'REJECT')
            self.assertIn('public reports', failure['reason'])
            args.skill_reports = [self.home / 'synthetic-witness']
            with self.assertRaisesRegex(StopIteration, 'natural gate remains pending'):
                evaluate_gate(args, self.home, definitions, CANDIDATE, BASE, receipt)
        gate = json.loads(receipt.read_text())['hosts']['linux']
        self.assertEqual(gate['skill_registration']['collect_log']['starts'], 2)
        self.assertEqual(gate['verdict'], 'REJECT')
        self.assertIs(gate['watcher_enabled'], False)
        self.assertEqual(gate['reason'], 'Benchmark evaluation in progress')
