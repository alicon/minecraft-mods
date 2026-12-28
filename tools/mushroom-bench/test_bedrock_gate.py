from __future__ import annotations

import io
import json
from contextlib import redirect_stdout
from pathlib import Path
import tempfile
import unittest

import bedrock_gate as bg
from gate import compare_gate
from results import summarize


def _write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2) + '\n', encoding='utf-8')


def _write_bedrock_result(
    qa_home: Path,
    revision: str,
    run_id: str,
    *,
    platform: str = 'switch',
    host: str = 'switch',
    lane: str = 'Switch · Bedrock',
    segment: str = 'causeway',
    outcome: str = 'pass',
    seed: int = 1,
    fixture: str = 'causeway-world',
    fixture_sha256: str | None = 'f' * 64,
    server_sha256: str | None = None,
    addon_sha256: str = 'a' * 64,
    finished_at: str = '2026-12-12T04:00:00+00:00',
    category: str | None = None,
    observer_handoff: bool = False,
    watcher_enabled: bool = False,
) -> Path:
    trial = {
        'host': host,
        'platform': platform,
        'lane': lane,
        'outcome': outcome,
        'category': category if outcome != 'pass' else None,
        'seed': seed,
        'fixture': fixture,
        'fixture_sha256': fixture_sha256,
        'addon_sha256': addon_sha256,
        'origin': 'prepared',
    }
    if server_sha256 is not None:
        trial['server_sha256'] = server_sha256
    receipt = {
        'revision': revision,
        'run_id': run_id,
        'platform': platform,
        'lane': lane,
        'hosts': [host],
        'scope': 'bedrock',
        'finished_at': finished_at,
        'segments': {segment: summarize([trial])},
        'headline': {'product_of_pass_rates': None},
    }
    if observer_handoff:
        receipt['observer_handoff'] = True
    if watcher_enabled:
        receipt['watcher_enabled'] = True
    path = qa_home / 'bench' / 'results' / revision / f'bedrock-{platform}-{run_id}.json'
    _write_json(path, receipt)
    return path


class BedrockGateTests(unittest.TestCase):
    def test_shared_compare_gate_supports_bedrock_platform_and_lane(self):
        def arm(passes, *, platform='switch', lane='Switch · Bedrock', host='switch'):
            runs = []
            for seed in range(6):
                outcome = 'pass' if seed < passes else 'fail-mushroom'
                runs.append({
                    'fixture': f'causeway-{seed}',
                    'seed': seed,
                    'origin': 'prepared',
                    'fixture_sha256': f'{seed:064d}',
                    'host': host,
                    'platform': platform,
                    'lane': lane,
                    'outcome': outcome,
                    'category': None if outcome == 'pass' else 'stalled-west',
                })
            return {
                'scope': 'bedrock',
                'platform': platform,
                'lane': lane,
                'hosts': [host],
                'suite_sha256': '1' * 64,
                'segments': {'causeway': summarize(runs)},
            }

        decision = compare_gate(arm(1), arm(5), ('causeway',), ('causeway',))
        self.assertEqual(decision['verdict'], 'PASS')
        self.assertEqual(decision['scope'], 'bedrock')
        self.assertEqual(decision['platform'], 'switch')
        self.assertEqual(decision['lane'], 'Switch · Bedrock')

        with self.assertRaisesRegex(ValueError, 'platform'):
            compare_gate(arm(1, platform='switch'), arm(5, platform='linux-bedrock', host='linux'), ('causeway',))

        with self.assertRaisesRegex(ValueError, 'lane'):
            compare_gate(arm(1, lane='Switch · Bedrock'), arm(5, lane='Other Lane'), ('causeway',))

        watcher_cand = arm(5)
        watcher_cand['watcher_enabled'] = True
        with self.assertRaisesRegex(ValueError, 'watcher disabled'):
            compare_gate(arm(1), watcher_cand, ('causeway',), ('causeway',))

    def test_owner_smoke_path_accepts_verified_pass_and_rejects_unverified(self):
        cand = 'b' * 40
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            rejected = bg.evaluate_owner_smoke(home, platform='switch', candidate=cand)
            self.assertEqual(rejected['verdict'], 'REJECT')
            self.assertEqual(rejected['path'], 'owner-smoke')

            _write_bedrock_result(home, cand, 'run-watcher', outcome='pass', watcher_enabled=True)
            still_rejected = bg.evaluate_owner_smoke(home, platform='switch', candidate=cand)
            self.assertEqual(still_rejected['verdict'], 'REJECT')

            _write_bedrock_result(home, cand, 'run-clean', outcome='pass', addon_sha256='c' * 64)
            passed = bg.evaluate_owner_smoke(home, platform='switch', candidate=cand, addon_sha256='c' * 64)
            self.assertEqual(passed['verdict'], 'PASS')
            self.assertEqual(passed['platform'], 'switch')
            self.assertEqual(len(passed['smoke_trials']), 1)

            direct = bg.evaluate_owner_smoke(
                home, platform='linux-bedrock', candidate=cand, addon_sha256='d' * 64,
                smoke_receipt={'case': 'owner-walk', 'verified': True, 'addon_sha256': 'd' * 64},
            )
            self.assertEqual(direct['verdict'], 'PASS')

            bad_direct = bg.evaluate_owner_smoke(
                home, platform='linux-bedrock', candidate=cand, addon_sha256='d' * 64,
                smoke_receipt={'case': 'owner-walk', 'verified': True, 'addon_sha256': 'e' * 64},
            )
            self.assertEqual(bad_direct['verdict'], 'REJECT')

    def test_agent_rung_gate_uses_shared_results_and_writes_verifiable_receipt(self):
        base, cand = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            for seed in range(6):
                _write_bedrock_result(
                    home, base, f'base-s{seed}', platform='linux-bedrock', host='linux',
                    lane='Linux · Bedrock', segment='owner-walk',
                    outcome='pass' if seed < 1 else 'fail-mushroom', seed=seed,
                    addon_sha256='1' * 64, category='dog-stalled',
                )
                _write_bedrock_result(
                    home, cand, f'cand-s{seed}', platform='linux-bedrock', host='linux',
                    lane='Linux · Bedrock', segment='owner-walk',
                    outcome='pass' if seed < 5 else 'fail-mushroom', seed=seed,
                    addon_sha256='2' * 64, category='dog-stalled',
                )

            decision = bg.evaluate_bedrock_rung_gate(
                home, platform='linux-bedrock', base=base, candidate=cand,
                claims=('owner-walk',), base_addon_sha256='1' * 64, candidate_addon_sha256='2' * 64,
            )
            self.assertEqual(decision['verdict'], 'PASS')
            self.assertEqual(decision['path'], 'rung-gate')
            self.assertEqual(decision['platform'], 'linux-bedrock')
            self.assertEqual(decision['matched_pairs'], 6)
            self.assertIn('owner-walk', decision['table'])

            written = bg.write_gate_receipt(home, decision)
            self.assertTrue(written.is_file())
            verified = bg.require_bedrock_gate_pass(
                home, cand, platform='linux-bedrock', base=base, addon_sha256='2' * 64,
            )
            self.assertEqual(verified['verdict'], 'PASS')

            with self.assertRaisesRegex(RuntimeError, 'was evaluated against'):
                bg.require_bedrock_gate_pass(home, cand, platform='linux-bedrock', base='c' * 40)

    def test_agent_rung_gate_rejects_regression(self):
        base, cand = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            for seed in range(6):
                _write_bedrock_result(home, base, f'b{seed}', segment='causeway', outcome='pass', seed=seed)
                _write_bedrock_result(
                    home, cand, f'c{seed}', segment='causeway',
                    outcome='pass' if seed < 1 else 'fail-mushroom', seed=seed, category='stalled',
                )
            decision = bg.evaluate_bedrock_rung_gate(home, platform='switch', base=base, candidate=cand)
            self.assertEqual(decision['verdict'], 'REJECT')
            self.assertIn('causeway', decision['regressions'])

    def test_rung_gate_requires_every_requested_segment_and_matching_starts(self):
        base, cand = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            for seed in range(4):
                _write_bedrock_result(home, base, f'base-{seed}', seed=seed)
                _write_bedrock_result(home, cand, f'candidate-{seed}', seed=seed)

            def evaluate(segments=None):
                return bg.evaluate_bedrock_rung_gate(home, platform='switch', base=base, candidate=cand,
                                                    segments=segments, change_kind='refactor')

            self.assertEqual(evaluate()['verdict'], 'PASS')
            with self.subTest('one explicitly requested scenario was never run'):
                decision = evaluate(['causeway', 'companion-rescue'])
                self.assertEqual(decision['verdict'], 'REJECT')
                self.assertIn('companion-rescue', decision['reason'])

            terrain = _write_bedrock_result(home, base, 'base-rescue', segment='companion-rescue')
            with self.subTest('an implicit scenario is missing on one arm'):
                decision = evaluate()
                self.assertEqual(decision['verdict'], 'REJECT')
                self.assertIn('companion-rescue', decision['reason'])
                self.assertEqual(evaluate(['causeway'])['verdict'], 'PASS')
            terrain.unlink()

            original = home / 'bench/results' / cand / 'bedrock-switch-candidate-3.json'
            original.unlink()
            with self.subTest('one expected frozen start is missing'):
                decision = evaluate()
                self.assertEqual(decision['verdict'], 'REJECT')
                self.assertEqual(decision['incomplete_segments']['causeway']['baseline_only'], 1)
            _write_bedrock_result(home, cand, 'candidate-3', seed=3, fixture_sha256='c' * 64)
            with self.subTest('matching seed with a different fixture is not a match'):
                decision = evaluate()
                self.assertEqual(decision['verdict'], 'REJECT')
                self.assertEqual(decision['incomplete_segments']['causeway']['candidate_only'], 1)

    def test_gate_requires_a_fixture_or_a_seed_and_linux_bds_archive(self):
        base, cand = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            lanes = (('linux-bedrock', 'linux', 'Linux · Bedrock'), ('switch', 'switch', 'Switch · Bedrock'),
                     ('mac-bedrock', 'mac', 'Mac · Bedrock'), ('windows-bedrock', 'windows', 'Windows · Bedrock'))
            for platform, host, lane in lanes:
                for revision in (base, cand):
                    for seed in range(4):
                        _write_bedrock_result(home, revision, f'episode-{seed}', platform=platform,
                                              host=host, lane=lane, seed=seed, fixture_sha256=None,
                                              server_sha256='a' * 64)
                decision = bg.evaluate_bedrock_rung_gate(home, platform=platform, base=base, candidate=cand,
                                                        change_kind='refactor')
                self.assertEqual(decision['verdict'], 'PASS' if platform == 'linux-bedrock' else 'REJECT')
            _write_bedrock_result(home, cand, 'episode-3', platform='linux-bedrock', host='linux',
                                  lane='Linux · Bedrock', seed=3, fixture_sha256=None)
            decision = bg.evaluate_bedrock_rung_gate(home, platform='linux-bedrock', base=base, candidate=cand,
                                                    change_kind='refactor')
            self.assertEqual(decision['verdict'], 'REJECT')
            self.assertEqual(decision['incomplete_segments']['causeway']['unidentified'], 1)

    def test_switch_causeway_comparison_bridges_into_shared_gate(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            comp = home / 'switch-supervisor' / 'native-comparisons' / 'causeway-fix-1'
            pin = {
                'client': '26.70',
                'verifier_sha256': 'v' * 64,
                'fixture_sha256': 'f' * 64,
                'baseline_pack': '1' * 64,
                'candidate_pack': '2' * 64,
            }
            _write_json(comp / 'comparison.json', {
                'id': 'causeway-fix-1',
                'recipe': 'switch-dry-causeway-round-trip-v2',
                'state': 'verified',
                'pin': pin,
            })
            _write_json(comp / 'baseline' / 'result.json', {
                'request': {'run': 'supervised-causeway-1', 'stage': 'baseline'},
                'native': {
                    'run': 'supervised-causeway-1',
                    'status': 'failed',
                    'reason': 'Mushroom did not reach the dry east bank in 20 seconds',
                    'world': 'Mushroom Switch Expedition QA (companion)',
                    'addon_sha256': '1' * 64,
                },
            })
            _write_json(comp / 'candidate' / 'result.json', {
                'request': {'run': 'supervised-causeway-candidate-2', 'stage': 'candidate'},
                'native': {
                    'run': 'supervised-causeway-candidate-2',
                    'status': 'passed',
                    'world': 'Mushroom Switch Expedition QA (companion)',
                    'addon_sha256': '2' * 64,
                },
            })
            _write_json(comp / 'guard' / 'result.json', {
                'request': {'run': 'supervised-causeway-candidate-3', 'stage': 'guard'},
                'native': {
                    'run': 'supervised-causeway-candidate-3',
                    'status': 'passed',
                    'world': 'Mushroom Switch Expedition QA (companion)',
                    'addon_sha256': '2' * 64,
                },
            })

            decision = bg.evaluate_switch_comparison_gate(home, 'causeway-fix-1')
            self.assertEqual(decision['verdict'], 'PASS')
            self.assertEqual(decision['platform'], 'switch')
            self.assertEqual(decision['guard_outcome'], 'pass')

            _write_json(comp / 'guard' / 'result.json', {
                'request': {'run': 'supervised-causeway-candidate-3', 'stage': 'guard'},
                'native': {
                    'run': 'supervised-causeway-candidate-3',
                    'status': 'failed',
                    'reason': 'Mushroom stalled on guard leg',
                    'world': 'Mushroom Switch Expedition QA (companion)',
                    'addon_sha256': '2' * 64,
                },
            })
            failed_guard = bg.evaluate_switch_comparison_gate(home, 'causeway-fix-1')
            self.assertEqual(failed_guard['verdict'], 'REJECT')
            self.assertIn('guard', failed_guard['reason'])

    def test_cli_writes_receipt_and_prints_json(self):
        base, cand = 'a' * 40, 'b' * 40
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            for seed in range(3):
                _write_bedrock_result(home, base, f'b{seed}', segment='causeway', outcome='fail-mushroom', seed=seed)
                _write_bedrock_result(home, cand, f'c{seed}', segment='causeway', outcome='pass', seed=seed)
            buf = io.StringIO()
            with redirect_stdout(buf):
                rc = bg.main([
                    '--qa-home', str(home),
                    '--platform', 'switch',
                    '--change-origin', 'agent',
                    '--base', base,
                    '--candidate', cand,
                    '--write-receipt',
                    '--json',
                ])
            self.assertEqual(rc, 0)
            payload = json.loads(buf.getvalue())
            self.assertEqual(payload['verdict'], 'PASS')
            self.assertTrue(Path(payload['receipt_path']).is_file())


if __name__ == '__main__':
    unittest.main()
