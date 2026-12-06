import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from bet_factory import assign
from bet_queue import register
from dojo_dispatch import available_scopes, proposal, qualifying_receipts
from dojo_transfer import PRODUCTION_CONTROLS
from dojo_jobs import append_receipts, confirm_elite, confirmation_candidates, native_rows, resume_stats, run_sessions, tuning_path
from fixtures import sha256, write_json
from kb import KNOWLEDGE_DATABASE, writer


BASE = 'a' * 40


class DojoDispatchTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)

    def test_native_baseline_import_accepts_optional_slot_and_preserves_legacy_rows(self):
        report = self.home / 'native'
        report.mkdir()
        raw = {'drill': 'walk', 'level': 1, 'session_seed': 7, 'arena': 2, 'committed_profile': True}
        (report / 'dojo-results.jsonl').write_text(json.dumps(raw) + '\n')
        result = {'revision': BASE, 'bridge_sha256': 'b' * 64, 'hud_debug': True, 'chat_debug': True}
        attempt = {'outcome': 'pass', 'host': 'mac', 'report': str(report), 'seed': 7}
        baseline = native_rows(result, attempt, 'walk', 1, 1)
        destination = self.home / 'results.jsonl'
        legacy = {'drill': 'walk', 'arena': 2}
        destination.write_text(json.dumps(legacy) + '\n')
        append_receipts(destination, baseline)
        append_receipts(destination, baseline)
        prior, recorded = map(json.loads, destination.read_text().splitlines())
        self.assertEqual(prior, legacy)
        self.assertEqual((recorded['slot'], recorded['source_revision'], recorded['platform']), (None, BASE, 'mac'))

    def confirmation(self, identity, gain, drill='log', *, complete=True, witnessed=True):
        report = self.home / 'reports' / identity
        report.mkdir(parents=True)
        summary = {'drill': drill, 'complete': complete, 'n': 24,
                   'level': 4, 'meanDiff': gain, 'p': 0.01, 'ci95': [gain - 5, gain + 5],
                   'production': {'attempts': 8, 'logApproach': 'direct'},
                   'champion': {'attempts': min(16, 8 + int(gain) // 4), 'logApproach': 'survey'}}
        if witnessed and drill in PRODUCTION_CONTROLS:
            summary['production_control'] = PRODUCTION_CONTROLS[drill]
        source = report / 'dojo-tuning.json'
        write_json(source, {'confirmations': [summary]})
        root = self.home / 'dojo/.confirmations/mac' / BASE
        root.mkdir(parents=True, exist_ok=True)
        write_json(root / f'{identity}.json',
                   {'id': identity, 'lane': 'mac', 'base': BASE, 'summary': summary,
                    'report': str(report), 'sha256': sha256(source)})
        return source

    def test_requires_large_independently_confirmed_gain_and_original_receipt(self):
        self.confirmation('small', 9)
        self.confirmation('unfinished', 32, complete=False)
        self.confirmation('large', 28)
        self.confirmation('changed', 40).write_text('{}')
        self.assertEqual([row['id'] for row in qualifying_receipts(self.home, 'mac', BASE)], ['large'])
        self.assertEqual(list(qualifying_receipts(self.home, 'mac', 'b' * 40)), [])

    def test_a_drill_local_default_cannot_be_offered_as_production(self):
        self.confirmation('walk-default', 40, 'walk')
        self.confirmation('unproven-log', 40, 'log', witnessed=False)
        self.assertEqual(list(qualifying_receipts(self.home, 'mac', BASE)), [])

    def test_uses_weakest_applicable_ready_rung_and_moves_on_to_next_gain(self):
        self.confirmation('strongest', 36)
        self.confirmation('next', 27)
        self.confirmation('small', 9)
        targets = {'find-exposed-iron': {'parent': 'S2-iron'},
                   'reach-portal-room': {'parent': 'S5-eyes'}}
        ladder = SimpleNamespace(definitions=targets, manifest='roster-fixture.json')
        progress = self.home / 'bench/ladders/progress-mac.json'
        progress.parent.mkdir(parents=True)
        write_json(progress, {'version': 3, 'rungs': {'find-exposed-iron': {'rate': 0.6},
                                                    'reach-portal-room': {'rate': 0.4}}})
        with patch('dojo_dispatch.available_scopes', return_value=[ladder]), \
                patch.dict('dojo_dispatch.TRANSFER_TARGETS', {'log': tuple(targets)}), \
                writer(self.home / KNOWLEDGE_DATABASE) as db:
            bet, evidence, claim, _ = proposal(self.home, 'mac', BASE, 3, {}, db)
            self.assertEqual((evidence['id'], claim), ('strongest', 'reach-portal-room'))
            register(db, bet, 1)
            db.execute('INSERT INTO dojo_offer VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                       (1, 'mac', BASE, 'log', 4, 36, 'strongest', 3, '[]', claim))
            db.execute("UPDATE candidate_bet SET state='retired' WHERE issue=1")
            _, evidence, claim, _ = proposal(self.home, 'mac', BASE, 3, {}, db)
            self.assertEqual((evidence['id'], claim), ('next', 'reach-portal-room'))

    def test_wood_confirmation_needs_the_production_approach_and_wood_rung(self):
        source = self.confirmation('advance', 35, 'reach-log')
        receipt_path = self.home / 'dojo/.confirmations/mac' / BASE / 'advance.json'
        receipt = json.loads(receipt_path.read_text())
        summary = receipt['summary']
        summary['champion'] = {'logRoute': 'dig'}
        iron = SimpleNamespace(definitions={'find-exposed-iron': {'parent': 'S2-iron'}},
                               manifest='roster-iron.json')
        wood = SimpleNamespace(definitions={'gather-wood': {'parent': 'S1-stone'}},
                               manifest='roster-wood.json', starts={'gather-wood': []})
        for seed in range(10):
            fixture = self.home / 'fixture-{}'.format(seed)
            fixture.mkdir()
            wood.starts['gather-wood'].append((str(seed), seed, fixture))
            write_json(fixture / 'restore.json', {'fixture_variant': 'ordinary-wood'})

        def set_control(route):
            summary['production'] = {'logRoute': route} if route is not None else None
            write_json(source, {'confirmations': [summary]})
            receipt['sha256'] = sha256(source)
            write_json(receipt_path, receipt)

        with writer(self.home / KNOWLEDGE_DATABASE) as db, \
                patch('dojo_dispatch.available_scopes', return_value=[iron, wood]):
            for invalid in ('direct', None):
                set_control(invalid)
                self.assertIsNone(proposal(self.home, 'mac', BASE, 3, {}, db))
            set_control('harvest')
            self.assertIsNone(proposal(self.home, 'mac', BASE, 3, {}, db))
            for _, _, fixture in wood.starts['gather-wood'][:5]:
                write_json(fixture / 'restore.json', {'fixture_variant': 'leaf-obstruction'})
            _, _, claim, _ = proposal(self.home, 'mac', BASE, 3, {}, db)
            self.assertEqual(claim, 'gather-wood')

        with writer(self.home / KNOWLEDGE_DATABASE) as db, \
                patch('dojo_dispatch.available_scopes', return_value=[iron]):
            self.assertIsNone(proposal(self.home, 'mac', BASE, 3, {}, db))

    def test_confirmation_can_start_from_a_clear_gain_before_a_chain_has_an_elite(self):
        default = {'pathfinder': 'go_to'}
        option = {'pathfinder': 'baritone'}
        tuning = {'members': {'hunt': {'production': {'params': default}, 'elites': {},
                  'history': [
                      {'level': 4, 'candidateParams': default, 'clearWin': True, 'delta': 38},
                      {'level': 4, 'candidateParams': option, 'clearWin': False, 'delta': 45},
                      {'level': 4, 'candidateParams': option, 'clearWin': True, 'delta': 24},
                      {'level': 4, 'candidateParams': option, 'clearWin': True, 'delta': 5},
                  ]}}}
        self.assertEqual(list(confirmation_candidates('log', tuning)), [(4, option, 24)])
        self.assertEqual(list(confirmation_candidates('walk', tuning)), [])

    def test_large_short_round_can_earn_an_independent_confirmation(self):
        production = {'attempts': 8}
        proposal = {'level': 3, 'candidateParams': {'attempts': 16}, 'accepted': True,
                    'clearWin': False, 'delta': 29.5, 'arenas': [1, 2, 3, 4]}
        state = {'production': {'params': production}, 'history': [
            {**proposal, 'delta': 65, 'arenas': [1]},
            {**proposal, 'delta': 19},
            proposal,
        ]}
        self.assertEqual(list(confirmation_candidates('log', state)), [(3, {'attempts': 16}, 29.5)])

    def test_an_alternate_approach_elite_can_earn_a_paired_confirmation(self):
        production = {'unstuck': 'none'}
        alternate = {'unstuck': 'detour'}
        state = {'production': {'params': production}, 'stats': {
            'base': {'params': production, 'level': 3, 'n': 12, 'sum': 480},
        }, 'approachElites': {
            '3': {'detour': {'params': alternate, 'level': 3, 'score': 68, 'samples': 12}},
        }}
        self.assertEqual(list(confirmation_candidates('log', state)), [(3, alternate, 28)])

    def test_a_small_continuation_keeps_the_stats_for_each_approach_elite(self):
        alternate = {'unstuck': 'detour'}
        state = {'level': 3, 'stats': {
            'base': {'params': {'unstuck': 'none'}, 'level': 3, 'n': 12},
            'detour': {'params': alternate, 'level': 3, 'n': 2},
            'higher-level': {'params': alternate, 'level': 4, 'n': 200},
        }, 'approachElites': {'3': {'detour': {'params': alternate}}}}
        self.assertEqual(list(resume_stats(state, limit=1)), ['detour'])

    def test_native_confirmation_is_saved_with_a_verified_file_digest(self):
        report = self.home / 'native-report'
        report.mkdir()
        champion, production = {'attempts': 16}, {'attempts': 8}
        native = report / 'dojo-tuning.json'
        summary = {'drill': 'log', 'level': 3, 'complete': True, 'meanDiff': 25,
                   'p': 0.01, 'ci95': [15, 35], 'champion': champion, 'production': production,
                   'production_control': PRODUCTION_CONTROLS['log']}
        for lane, tries in (('mac', 48), ('linux', 40)):
            with self.subTest(lane=lane):
                state = tuning_path(self.home, BASE, lane, 'log')
                state.parent.mkdir(parents=True, exist_ok=True)
                write_json(state, {'production': {'params': production}, 'history': [
                    {'level': 3, 'candidateParams': champion, 'clearWin': True, 'delta': 25},
                ]})
                summary['n'] = tries // 2
                write_json(native, {'confirmations': [summary]})
                result = {'segments': {'dojo-log-confirm': {'runs': [{'outcome': 'pass', 'report': str(report)}]}}}
                with patch('dojo_jobs.run_sessions', return_value=result) as run:
                    identity = confirm_elite(self.home, {'lane': lane, 'revision': BASE}, [{'drill': 'log', 'tries': 4}])
                self.assertEqual(run.call_args.args[4], tries)
                receipt, = qualifying_receipts(self.home, lane, BASE)
                self.assertEqual((receipt['id'], receipt['sha256'], receipt['summary']), (identity, sha256(native), summary))

    def test_mac_drills_load_the_exact_production_baritone_artifact(self):
        digest = 'b' * 64
        artifact = self.home / 'mac-runtime' / f'baritone-{digest}.jar'
        profile = {'driver': 'baritone', 'baritone_sha256': digest, 'bridge_sha256': 'c' * 64}
        with patch('bench.installed_walk_profile', return_value=profile), \
                patch('bench.walking_profile', return_value=(artifact, digest)) as walking, \
                patch('dojo_jobs.installed', return_value=True), patch('bench.run') as run:
            drills = {'walk': {'drill': 'walk', 'level': 4, 'seeds': [77]}}
            run_sessions(self.home, BASE, 'mac', drills, 24)
        walking.assert_called_once_with(artifact, 'mac')
        options = run.call_args.args[0]
        self.assertEqual(options.baritone_jar, artifact)
        self.assertEqual(options.bridge_sha256, profile['bridge_sha256'])

    def test_a_sealed_roster_needs_a_fixture_reference_that_applies_to_the_pin(self):
        scope = ('reach-portal-room',)
        from ladders import roster_manifest

        directory = self.home / 'bench/ladders/mac/v3'
        directory.mkdir(parents=True)
        write_json(directory / roster_manifest(scope), {'rungs': list(scope)})
        ladder = SimpleNamespace(calibration_revision='b' * 40, definitions={scope[0]: {}})
        with patch('dojo_dispatch.load_roster', return_value=ladder), \
                patch('dojo_dispatch.require_prepared_route'), \
                patch('dojo_dispatch.configured_holdout', return_value=True), \
                patch('dojo_dispatch.prepared_comparison', side_effect=ValueError('invalid reference')) as adapter:
            self.assertEqual(available_scopes(self.home, 'mac', 3, {}, BASE), [])
        self.assertEqual(adapter.call_args.args[1:], (BASE, BASE, ladder.calibration_revision, scope))

    def test_scoped_slots_prefer_strongest_fresh_candidate(self):
        with writer(self.home / KNOWLEDGE_DATABASE) as db:
            for issue, gain, base in ((1, 20, BASE), (2, 32, BASE), (3, 41, 'b' * 40)):
                register(db, {'target': 'iron', 'hypothesis': f'Proposal {issue}', 'segment': 'S2-iron',
                              'success': 'Find ore', 'refuted': 'Still misses ore'}, issue)
                db.execute('INSERT INTO dojo_offer VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                           (issue, 'mac', base, 'walk', 4, gain, str(issue), 3, '[]', 'find-exposed-iron'))
            rows = assign(db, {}, {'mac': 8, 'linux': 11}, scoped_pins={'mac': BASE})
            self.assertEqual([row['issue'] for row in rows if row['state'] == 'building'], [2])
