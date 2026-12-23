from datetime import datetime, timezone
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

import providers
import supervisor

NOW = 1_800_000_000
STAMP = datetime.fromtimestamp(NOW, timezone.utc).isoformat()


class SupervisorTest(unittest.TestCase):
    def test_terminal_bedrock_receipts_use_the_shared_bench_and_keep_native_provenance(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            revision = 'a' * 40
            sources = {
                'switch-evidence/supervised-switch/lane-result.json': {
                    'run': 'supervised-switch', 'scenario_id': 'stay', 'status': 'passed',
                    'finished_utc': STAMP, 'platform': 'Nintendo Switch', 'variation_seed': 42,
                    'route': 'disposable Bedrock Dedicated Server over LAN', 'addon_sha256': 'b' * 64,
                    'retail_host_verified': True, 'host_input': 'Native Windows keyboard and mouse',
                },
                'mac-bedrock/evidence/mac-bedrock-mac/mac-bedrock-result.json': {
                    'run': 'mac-bedrock-mac', 'scenario': 'Retail movement', 'status': 'blocked',
                    'observed_at': STAMP, 'reason': 'No game window was available', 'failure_scope': 'rig',
                },
                'background-bedrock/evidence/bedrock-server-bds/result.json': {
                    'run': 'bedrock-server-bds', 'case': 'mixed', 'status': 'failed',
                    'observed_at': STAMP, 'reason': 'Expected Mushroom to stay at step 32',
                    'platform': 'Windows · Bedrock server', 'worker': 'dads-beast-linux',
                    'execution_platform': 'linux', 'bundle_sha256': 'c' * 64,
                },
            }
            for relative, report in sources.items():
                path = home / relative
                path.parent.mkdir(parents=True)
                supervisor.write_json(path, {**report, 'revision': revision})
                os.utime(path, (NOW, NOW))
            with patch.object(sys, 'argv', ['supervisor.py', '--qa-home', str(home)]), \
                 patch.object(supervisor.time, 'time', return_value=NOW), \
                 patch.object(supervisor, 'reconcile', return_value={'lanes': {}}), \
                 patch.object(supervisor, 'watchdog', return_value=[]), patch.object(supervisor, 'process_commands'):
                supervisor.main()
                paths = sorted((home / 'bench/results' / revision).glob('bedrock-*.json'))
                self.assertEqual(len(paths), 4)
                before = [path.stat().st_mtime_ns for path in paths]
                supervisor.main()
                self.assertEqual([path.stat().st_mtime_ns for path in paths], before)
            packets = {packet['platform']: packet for packet in map(supervisor.read_json, paths)}
            self.assertEqual(set(packets), {'switch', 'mac-bedrock', 'linux-bedrock', 'windows-bedrock'})
            self.assertTrue(all(packet['scope'] == 'bedrock' and packet['revision'] == revision
                                for packet in packets.values()))
            switch = packets['switch']['segments']['stay']
            self.assertEqual((switch['pass'], switch['runs'][0]['seed'], switch['runs'][0]['addon_sha256']),
                             (1, 42, 'b' * 64))
            windows = packets['windows-bedrock']['segments']['stay']
            self.assertEqual((windows['pass'], windows['runs'][0]['input']), (1, 'Native Windows keyboard and mouse'))
            mac = packets['mac-bedrock']['segments']['Retail movement']
            self.assertEqual((mac['fail-harness'], mac['pass_rate']), (1, None))
            bds = packets['linux-bedrock']['segments']['mixed']
            self.assertEqual(bds['failure_categories'], {'Expected Mushroom to stay at step N': 1})
            self.assertEqual(bds['runs'][0]['bundle_sha256'], 'c' * 64)

    def test_native_gameplay_assertions_reach_shared_bedrock_result(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            revision = 'a' * 40
            native = home / 'background-bedrock/evidence/bedrock-server-gameplay/result.json'
            proof = {'observed_seconds': 46.1, 'rounds': 1, 'cases': {'fetch': {
                'rounds': 1, 'sample': {'round': 1, 'tick': 400, 'observation': {'returned': 1}},
            }}}
            source = {'revision': revision, 'status': 'passed', 'execution_platform': 'linux',
                      'case': 'fetch', 'gameplay_evidence': proof}
            supervisor.publish_bedrock_results(home, [('Windows · Bedrock server', native, source, NOW)])
            packet = supervisor.read_json(home / 'bench/results' / revision / 'bedrock-linux-bedrock-bedrock-server-gameplay.json')
            self.assertEqual(packet['segments']['fetch']['runs'][0]['gameplay_evidence'], proof)

    def test_mac_bedrock_invariant_in_shared_receipt_requires_typed_native_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            revision = 'a' * 40
            terminal = []
            for run, status, invariant in [('mac-bedrock-real', 'failed', 'M1-exists'),
                                           ('mac-bedrock-untyped', 'failed', 'unknown'),
                                           ('mac-bedrock-blocked', 'blocked', 'M6-care')]:
                native = home / 'mac-bedrock/evidence' / run / 'mac-bedrock-result.json'
                source = {'revision': revision, 'status': status, 'scenario_id': 'adopt',
                          'mushroom_invariant': invariant, 'reason': 'Rendered checkpoint failed'}
                terminal.append(('Mac · Bedrock', native, source, NOW))
            supervisor.publish_bedrock_results(home, terminal)
            root = home / 'bench/results' / revision
            def result(run):
                return supervisor.read_json(root / f'bedrock-mac-bedrock-mac-bedrock-{run}.json')['segments']['adopt']
            self.assertEqual(result('real')['mushroom_violations_by_id'], {'M1-exists': 1})
            self.assertEqual(result('real')['fail-mushroom'], 1)
            self.assertEqual(result('untyped')['mushroom_violations'], 0)
            self.assertEqual(result('blocked')['mushroom_violations'], 0)
            self.assertEqual(result('blocked')['fail-harness'], 1)

    def test_frontier_age_survives_the_supervisor_start(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / 'pool.log'
            entries = [(NOW - 900, 'iron-pickaxe'), (NOW - 750, 'filled-bucket'), (NOW - 2, 'filled-bucket')]
            log.write_text('\n'.join(json.dumps({'at_utc': datetime.fromtimestamp(at, timezone.utc).isoformat(),
                'frontier_checkpoint': {'milestone': milestone}}) for at, milestone in entries))
            self.assertEqual(supervisor.first_recent_frontier(log, 'filled-bucket', NOW), NOW - 750)

    def test_java_reports_capacity_without_dispatching_workers(self):
        healthy = {'active_count': 1, 'starting_count': 0, 'avail_gib': 12, 'latest_revision': 'abc1234'}
        for delta, state in (
            ({}, 'refilling'), ({'starting_count': 1}, 'at_capacity'),
            ({'memory_pressure': 2}, 'capacity_limited'), ({'avail_gib': 7}, 'capacity_limited'),
        ):
            result = supervisor.java_status('mac', dict(healthy, **delta), {}, 20)
            self.assertEqual(result['state'], state)
        with tempfile.TemporaryDirectory() as tmp, patch.object(supervisor, 'request_job') as dispatch:
            home = Path(tmp)
            (home / 'dads-beast').mkdir()
            supervisor.write_json(home / 'dads-beast/pool-state.json', {
                'at_utc': '2000-01-01T00:00:00+00:00', 'mac': healthy,
            })
            observed = supervisor.reconcile(home, {}, {}, NOW, act=True)
            self.assertEqual(observed['lanes']['Mac · Java']['state'], 'stale')
            dispatch.assert_not_called()

    def test_explicitly_disabled_java_lane_is_not_reported_at_capacity(self):
        sample = {'active_count': 0, 'starting_count': 0, 'latest_revision': 'abc1234'}
        status = supervisor.java_status('mac', sample, {'mac_target_active': 0}, 1)
        self.assertEqual(status['state'], 'paused')
        self.assertIn('target is zero', status['reason'])

    def test_adaptive_java_lane_reports_headroom_for_another_start(self):
        sample = {'active_count': 2, 'starting_count': 0, 'latest_revision': 'abc1234',
                  'memory_pressure': 1, 'avail_gib': 10}
        config = {'mac_target_active': None}
        ready = supervisor.java_status('mac', sample, config, 1)
        self.assertEqual((ready['target'], ready['state']), (None, 'refilling'))
        waiting = supervisor.java_status('mac', dict(sample, starting_count=1), config, 1)
        self.assertEqual(waiting['state'], 'capacity_limited')
        self.assertIn('10.5 GiB', waiting['reason'])

    def test_switch_pause_and_cooldown_preserve_runner_ownership(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(supervisor, 'request_job') as dispatch:
            root = Path(tmp)
            switch = root / 'switch-supervisor'
            switch.mkdir()
            supervisor.write_json(switch / 'status.json', {'status': 'cooldown', 'observed_at': STAMP})
            result = supervisor.reconcile(root, {}, {}, NOW, act=True)
            self.assertEqual(result['lanes']['Switch · Bedrock']['state'], 'cooldown')
            self.assertEqual(result['lanes']['Mac · Bedrock']['state'], 'unmanaged')
            self.assertNotIn(supervisor.SWITCH_JOB, [call.args[0] for call in dispatch.call_args_list])
            stale = supervisor.reconcile(root, {}, {}, NOW + 200, act=True)
            self.assertEqual(stale['lanes']['Switch · Bedrock']['state'], 'stale')
            self.assertNotIn(supervisor.SWITCH_JOB, [call.args[0] for call in dispatch.call_args_list])
            (switch / 'paused').touch()
            result = supervisor.reconcile(root, {}, {}, NOW + 200, act=True)
            self.assertEqual(result['lanes']['Switch · Bedrock']['state'], 'paused')
            self.assertNotIn(supervisor.SWITCH_JOB, [call.args[0] for call in dispatch.call_args_list])

    def test_a_stale_bedrock_observation_does_not_start_a_second_experiment(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(supervisor, 'request_job') as dispatch:
            root = Path(tmp)
            supervisor.write_json(root / 'status.json', dict(status='running', observed_at=STAMP))
            for label, job in [('Windows · Bedrock server', supervisor.SERVER_JOB), ('Mac · Bedrock', supervisor.RETAIL_JOB)]:
                adapter = dict(job=job, status_file='status.json')
                result = supervisor.reconcile(root, {}, {'adapters': {label: adapter}}, NOW + 400, act=True)
                self.assertEqual(result['lanes'][label]['state'], 'stale')
            dispatch.assert_not_called()

    def test_custom_adapter_and_provider_independent_refill(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(supervisor, 'request_job') as dispatch:
            root = Path(tmp)
            config = {'adapters': {'Bedrock · Server': {'job': 'example.bds', 'status_file': 'bds.json'}}}
            result = supervisor.reconcile(root, {}, config, NOW, act=True)
            self.assertEqual(result['lanes']['Bedrock · Server']['state'], 'awaiting_driver')
            self.assertEqual({call.args[0] for call in dispatch.call_args_list},
                             {'example.bds'})

    def test_request_respects_running_service_and_persisted_retry_limit(self):
        state = {'example.qa': {'at': NOW, 'result': 'requested'}}
        with patch.object(supervisor, 'launchctl') as launch:
            supervisor.request_job('example.qa', state, NOW + 20)
            launch.assert_not_called()
            launch.return_value = subprocess.CompletedProcess([], 0, 'state = running\n', '')
            supervisor.request_job('example.qa', state, NOW + 65)
            launch.assert_called_once_with('print', supervisor.job_target('example.qa'))

    def test_managed_mac_bedrock_prefers_its_own_state_to_unrelated_activity(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(supervisor, 'bedrock_observations',
                return_value={'Mac · Bedrock': {'state': 'in_game', 'reason': 'Another save', 'run': 'retail'}}):
            root = Path(tmp)
            supervisor.write_json(root / 'bedrock.json', {'status': 'blocked', 'reason': 'Fixture unavailable',
                                    'observed_at': STAMP})
            config = {'adapters': {'Mac · Bedrock': {'job': 'example.mac-bedrock', 'status_file': 'bedrock.json'}}}
            self.assertEqual(supervisor.reconcile(root, {}, config, NOW, act=False)['lanes']['Mac · Bedrock'],
                             {'state': 'blocked', 'reason': 'Fixture unavailable', 'observed_at': STAMP})
            self.assertEqual(supervisor.reconcile(root, {}, config, NOW + 200, act=False)['lanes']['Mac · Bedrock']['state'], 'stale')


class ProviderTest(unittest.TestCase):
    def test_default_codex_runtime_comes_only_from_the_cli_header(self):
        header = 'OpenAI Codex v0.173.0-alpha.4.1\n--------\nmodel: gpt-6.2-sol\nreasoning effort: none'
        output = header + '\n--------\nuser\nmodel: misleading\nreasoning effort: high'
        settings = {'model': 'gpt-6.2-sol', 'effort': 'none'}
        self.assertEqual(providers.codex_runtime(output), settings)
        self.assertEqual(providers.codex_runtime(header), {})
        with tempfile.TemporaryDirectory() as tmp, patch.object(providers, 'run_provider') as run:
            root = Path(tmp)

            def evaluate(*args, on_runtime):
                on_runtime(settings)
                return 'A test suggestion', None

            run.side_effect = evaluate
            self.assertEqual(providers.advise(root, 'research', 'test'), ('codex', 'A test suggestion'))
            self.assertEqual(supervisor.read_json(root / 'providers.json')['codex']['runtime'], settings)

    def test_guidance_and_implementation_select_distinct_profiles(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(providers, 'run_provider') as run:
            run.return_value = ('A focused experiment', None)
            self.assertEqual(providers.advise(Path(tmp), 'guidance', 'test')[0], 'codex-guidance')
            self.assertEqual(providers.advise(Path(tmp), 'implementation', 'test')[0], 'codex-implementation')
            self.assertIn('gpt-6.2-astra', run.call_args_list[0].args[0])
            self.assertIn('gpt-6.2-sol', run.call_args_list[1].args[0])

    def test_configured_provider_can_be_connected_without_code_changes(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(providers, 'run_provider') as run:
            root = Path(tmp)
            supervisor.write_json(root / 'config.json', {'profiles': {'research': ['example']},
                'providers': {'example': {'argv': ['/bin/example', '--print']}}})
            run.return_value = ('A test suggestion', None)
            self.assertEqual(providers.advise(root, 'research', 'test'), ('example', 'A test suggestion'))
            self.assertEqual(run.call_args.args[:3], (['/bin/example', '--print'], None, False))

    def test_hourly_uses_carbon_then_falls_back_after_quota(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(providers, 'run_provider') as run:
            run.side_effect = [(None, 'capacity'), ('## Decision\nRepeat the fixture', None)]
            name, answer = providers.advise(Path(tmp), 'hourly', 'test', ('## Decision',))
            self.assertEqual(name, 'codex')
            self.assertIn('gemini-4-carbon-medium', run.call_args_list[0].args[0])
            self.assertEqual(supervisor.read_json(Path(tmp) / 'providers.json')['carbon']['status'], 'capacity')
            self.assertIn('Repeat the fixture', answer)

    def test_campaign_adviser_retries_transient_timeouts_without_reopening_capacity_failures(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(providers, 'run_provider') as run:
            root = Path(tmp)
            state = root / 'providers.json'
            supervisor.write_json(state, {
                'codex-terra': {'status': 'timeout', 'checked_at': NOW - 50, 'retry_at': NOW + 850},
                'codex-luna': {'status': 'capacity', 'checked_at': NOW - 50, 'retry_at': NOW + 850},
            })
            run.side_effect = [(None, 'timeout'), ('Continue to the safe ledge', None)]
            with patch.object(providers.time, 'time', return_value=NOW):
                with self.assertRaises(RuntimeError):
                    providers.advise(root, 'campaign-vision', 'test')
            run.assert_called_once()
            self.assertIn('gpt-6.1-terra', run.call_args.args[0])
            self.assertEqual(supervisor.read_json(state)['codex-terra']['retry_at'], NOW + 45)
            with patch.object(providers.time, 'time', return_value=NOW + 20):
                with self.assertRaises(RuntimeError):
                    providers.advise(root, 'campaign-vision', 'test')
            run.assert_called_once()
            with patch.object(providers.time, 'time', return_value=NOW + 46):
                self.assertEqual(providers.advise(root, 'campaign-vision', 'test')[0], 'codex-terra')

    def test_research_prefers_codex_and_empty_reply_does_not_count(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(providers, 'run_provider') as run:
            run.side_effect = [('', None), ('A safer scenario', None)]
            self.assertEqual(providers.advise(Path(tmp), 'research', 'test'), ('carbon', 'A safer scenario'))
            self.assertIn('exec', run.call_args_list[0].args[0])

    def test_inference_json_routes_profiles_to_agy_with_images_and_events(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(providers, 'run_provider') as run:
            qa = Path(tmp)
            meta = qa / 'meta-supervisor'
            supervisor.write_json(qa / 'inference.json', {'harness': 'agy', 'agy_model': 'gemini-4-neon', 'agy_effort': 'high'})
            frame = qa / 'frame.png'
            frame.write_bytes(b'\x89PNG')
            run.return_value = ('{"score":0}', None)
            events = []
            provider, answer = providers.advise(meta, 'campaign-vision', 'Inspect', images=[frame], on_event=events.append)
            self.assertEqual(provider, 'agy-vision')
            self.assertEqual(answer, '{"score":0}')
            argv = run.call_args.args[0]
            prompt = run.call_args.args[3]
            self.assertIn('--add-dir', argv)
            self.assertIn('stream-json', argv)
            self.assertIn(str(frame.resolve()), prompt)

    def test_run_provider_parses_agy_json_envelope_and_usage(self):
        with tempfile.TemporaryDirectory() as tmp:
            script = Path(tmp) / 'fake-agy'
            script.write_text(
                "#!/bin/sh\ncat >/dev/null\ncat <<'EOF'\n"
                '{"conversation_id":"c1","status":"SUCCESS","response":"{\\"ok\\":true}","usage":{"input_tokens":10,"cache_read_tokens":4,"output_tokens":3}}\n'
                "EOF\n"
            )
            script.chmod(0o755)
            events = []
            argv = providers.agy_harness.build_agy_command(script, output_format='json')
            answer, error = providers.run_provider(argv, None, False, 'hello', tmp, 10, on_event=events.append)
            self.assertIsNone(error)
            self.assertEqual(answer, '{"ok":true}')
            self.assertEqual(events[-1], {'type': 'turn.completed',
                                          'usage': {'input_tokens': 10, 'cached_input_tokens': 4, 'output_tokens': 3}})


if __name__ == '__main__':
    unittest.main()
