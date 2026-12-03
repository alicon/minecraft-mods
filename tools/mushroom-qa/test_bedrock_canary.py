import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from bedrock_canary import (
    ARC, CASE, FAILURE, FAR_SIDE, FIXTURE, REPOSITION, VERSION,
    advance, choose_plan, compare, controller, proof, propose, rollback_if_regressed, sha,
)


class BedrockCanaryTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.baseline, self.candidate = (Path(scratch.name) / name for name in ('baseline.zip', 'candidate.zip'))
        self.fixture = f'before\n  let sideSteps = 0;\n{REPOSITION}\nafter'.encode()
        self.addon = b'same product build'
        with ZipFile(self.baseline, 'w') as archive:
            archive.writestr(FIXTURE, self.fixture)
            archive.writestr('mushroom.mcaddon', self.addon)
            archive.writestr('scripts/smoke-mushroom-bedrock.py', b'same scorer')

    def test_candidate_changes_only_input_reposition(self):
        propose(self.baseline, self.candidate)
        with ZipFile(self.candidate) as archive:
            self.assertEqual(archive.read(FIXTURE), self.fixture.replace(REPOSITION.encode(), ARC.encode()))
            self.assertEqual(archive.read('mushroom.mcaddon'), self.addon)
            self.assertEqual(archive.read('scripts/smoke-mushroom-bedrock.py'), b'same scorer')
        with self.assertRaisesRegex(ValueError, 'does not match'):
            propose(self.candidate, self.candidate.with_name('wrong.zip'))

    def test_proposals_cannot_insert_code_or_move_beyond_canary_bounds(self):
        for plan in (
            {'ahead': '0.7; otherAction()', 'offsets': [1.5, -1.5, 2]},
            {'ahead': 0.7, 'offsets': [1.5, 1.5, 2]},
            {'ahead': 0.7, 'offsets': [1.5, -1.5, 20]},
        ):
            with self.subTest(plan=plan), self.assertRaises(ValueError):
                controller(plan)

    def test_far_side_route_keeps_the_original_approach_bearing(self):
        propose(self.baseline, self.candidate, FAR_SIDE)
        with ZipFile(self.candidate) as archive:
            source = archive.read(FIXTURE).decode()
            self.assertIn('let bearing;', source)
            self.assertIn('bearing ??= { x: dx / length, z: dz / length };', source)
            self.assertIn('const ahead = [0.65, -1.5, -1.35][step];', source)
            self.assertEqual(archive.read('mushroom.mcaddon'), self.addon)

    def test_app_can_reuse_agent_proposal_after_restart(self):
        prior = {'seed': 336, 'results': {'candidate': {'outcome': 'reproduced'}}}
        root = self.baseline.parent
        directory = root / 'canary'
        with patch('bedrock_canary.advise', return_value=(
            'test-agent', '{"ahead": 0.8, "offsets": [1.6, -1.7, 2]}',
        )) as agent:
            decision = choose_plan(root, directory, prior)
            self.assertEqual(decision['source'], 'test-agent')
            self.assertEqual(choose_plan(root, directory, prior), decision)
            self.assertEqual(agent.call_count, 1)

    def test_transport_timeout_defers_the_trial_with_restart_safe_backoff(self):
        root = self.baseline.parent
        directory = root / 'retry'
        digest = sha(self.baseline.read_bytes())
        trigger = {'run': 'native-run', 'seed': 336}
        with patch('bedrock_canary.transfer', side_effect=subprocess.TimeoutExpired('ssh', 40)):
            for expected in (1, 2):
                compare(root, root, directory, digest, trigger, FAR_SIDE)
                decision = json.loads((directory / 'result.json').read_text())
                self.assertEqual(decision['state'], 'waiting_for_runner')
                self.assertEqual(decision['retries'], expected)
                self.assertEqual(decision['baseline'], digest)

    def test_native_evidence_is_bound_to_seed_and_archive(self):
        build = {'case': 'guest-walk', 'seed': 332, 'seconds': 45, 'sha256': sha(self.addon),
                 'fixtures': {Path(FIXTURE).name: sha(self.fixture)}}
        prefix = f'MUSHROOM_PLAY_BUILD {json.dumps(build)}\n'
        failure = ('[time ERROR] [Scripting] MUSHROOM_TEST_FAIL '
                   '{"case":"guest-walk","seed":332,"phase":"input",'
                   '"error":"input: could not interact at the crosshair"}\n')
        success = ('[time WARN] [Scripting] MUSHROOM_PLAY_PASS {"seed":332,"counts":{"guest-walk":3}}\n'
                   'MUSHROOM_PLAY_OBSERVED_SECONDS 45.1\nQuit correctly\n')
        self.assertEqual(proof(self.baseline, prefix + failure, 1, 'guest-walk', 332), 'reproduced')
        self.assertEqual(proof(self.baseline, prefix + success, 0, 'guest-walk', 332), 'passed')
        self.assertEqual(proof(self.baseline, prefix + success, 0, 'guest-walk', 333), 'unverified')
        self.assertEqual(proof(self.baseline, prefix + success, 1, 'guest-walk', 332), 'unverified')
        propose(self.baseline, self.candidate)
        self.assertEqual(proof(self.candidate, prefix + success, 0, 'guest-walk', 332), 'unverified')

    def test_rollout_checks_exact_receipts_and_reverts_two_independent_recurring_failures(self):
        baseline = sha(self.baseline.read_bytes())
        lane = self.baseline.parent
        directory = lane / 'canaries' / f'{VERSION}-{baseline[:12]}'
        directory.mkdir(parents=True)
        archive = directory / 'candidate.zip'
        propose(self.baseline, archive)
        candidate = sha(archive.read_bytes())
        record = directory / 'result.json'
        result = {'state': 'verified', 'version': VERSION, 'baseline': baseline, 'candidate': candidate}
        record.write_text(json.dumps(result))
        config = {'bundle_sha256': baseline}
        self.assertFalse(advance(lane, config, record))
        result['results'] = {name: {'outcome': outcome} for name, outcome in (
            ('baseline', 'reproduced'), ('candidate', 'passed'), ('guest-guard', 'passed'), ('owner-guard', 'passed'),
        )}
        record.write_text(json.dumps(result))
        self.assertTrue(advance(lane, config, record))
        config = json.loads((lane / 'config.json').read_text())
        self.assertEqual(config['bundle_sha256'], candidate)
        for index, seed in enumerate((332, 332, 333)):
            run = lane / 'evidence' / f'bedrock-server-{index}'
            run.mkdir(parents=True)
            (run / 'result.json').write_text(json.dumps(dict(
                case=CASE, seed=seed, bundle_sha256=candidate, status='failed', reason=FAILURE,
            )))
            self.assertEqual(rollback_if_regressed(lane, config), index == 2)
        self.assertEqual(json.loads(record.read_text())['state'], 'rolled_back')
        self.assertEqual(json.loads((lane / 'config.json').read_text())['bundle_sha256'], baseline)


if __name__ == '__main__':
    unittest.main()
