from datetime import datetime, timezone
from contextlib import ExitStack
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

import incident_worker
from incident_candidates import CHECK_FILE, git, replay_check, stage_sources
from incidents import campaign_coach_events, incident_summary, update_incidents
from supervisor import write_json

NOW = 1_800_000_000
SWITCH = 'Switch · Bedrock'
MAC = 'Mac · Bedrock'
WINDOWS = 'Windows · Java'


def stamp(at):
    return datetime.fromtimestamp(at, timezone.utc).isoformat()


def outcome(platform, run, at, *, proof=False, scope='scenario', scenario='Disposable gameplay'):
    return {'key': run, 'run': run, 'platform': platform, 'at': at, 'proof': proof, 'scope': scope,
            'scenario': scenario, 'transition': 'join test world', 'kind': 'Harness transition',
            'status': 'passed' if proof else 'blocked', 'reason': 'Verified gameplay' if proof else 'Join did not finish'}


class IncidentsTest(unittest.TestCase):
    def test_guard_survives_restart_and_escalates_once_without_native_retry(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            guard = {'witness': 'visible-window', 'context': None, 'attempts': 2, 'opened_at': NOW}
            lane = {'state': 'blocked', 'previous_state': 'starting', 'run': 'mac-bedrock-proof',
                    'reason': 'Waiting for a verified menu', 'retry_guard': guard}
            lanes = {MAC: lane}
            agenda = update_incidents(home, {}, lanes, NOW, reports=[], java={})
            agenda = update_incidents(home, json.loads(json.dumps(agenda)), lanes, NOW + 601, reports=[], java={})
            item, = agenda['incidents'].values()
            self.assertEqual(item['latest']['retry_guard'], guard)
            self.assertEqual(item['attempts'], 1)
            self.assertIn('new readiness evidence', incident_worker.native_recovery(item, {'lanes': lanes}, NOW))

    def test_campaign_coach_handoff_requires_two_distinct_native_outcomes(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            report = home / 'mac-java-reports/expedition-survival.Hybrid'
            report.mkdir(parents=True)
            (report / 'source-build.txt').write_text('Revision ' + 'a' * 40 + '\n')
            write_json(report / 'campaign-coach-handoff.json', {'at': stamp(NOW), 'goal': 'prepare-bed'})
            log = report / 'campaign-coach-decisions.jsonl'
            miss = {'event': 'outcome', 'goal': 'prepare-bed', 'result': 'bed-unavailable'}
            rows = [{**miss, 'id': '00000001'}, {**miss, 'id': '00000001'}]
            log.write_text('\n'.join(map(json.dumps, rows)))
            self.assertEqual(list(campaign_coach_events(home, NOW)), [])
            rows[1]['id'] = '00000002'
            log.write_text('\n'.join(map(json.dumps, rows)))
            found, = campaign_coach_events(home, NOW)
            self.assertEqual(found['revision'], 'a' * 40)
            self.assertEqual(len(found['steps']), 2)
            agenda = update_incidents(home, {}, {}, NOW, reports=[found], java={})
            item, = agenda['incidents'].values()
            self.assertTrue(item['latest']['campaign_coach'])

    def test_feeding_review_includes_the_native_gate_and_retains_the_previous_verdict(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            meta = home / 'meta-supervisor'
            root = meta / 'incident-receipts'
            root.mkdir(parents=True)
            receipt = root / 'feeding.json'
            patch_body = b'exact patch bytes'
            receipt.with_suffix('.patch').write_bytes(patch_body)
            write_json(meta / 'incidents.json', {'incidents': {'feeding': {'platform': 'Mac · Java', 'latest': {
                'native_trial': {'recipe': 'java-feeding-v1', 'failure_kind': 'fixture'},
            }}}})
            old = {'decision': 'needs_changes', 'reason': 'Missing native gate context', 'native_check': 'Replay'}
            handoff = {'patch_sha256': hashlib.sha256(patch_body).hexdigest(), 'review': old}
            write_json(receipt.with_suffix('.pr.json'), handoff)
            verdict = {'decision': 'ready_for_native', 'reason': 'Only setup changes', 'native_check': 'Replay on both hosts'}
            activity = incident_worker.Activity(receipt, NOW)
            with patch.object(incident_worker, 'advise', return_value=('test', json.dumps(verdict))) as model:
                incident_worker.review_candidate(home, receipt, {'handoff': handoff}, activity)
                self.assertIn('two rendered native passes on each Java host', model.call_args.args[2])
            self.assertEqual(handoff['review_history'], [old])
            self.assertEqual(handoff['review']['policy'], incident_worker.FEEDING_REVIEW_POLICY)

    def test_only_a_verified_native_candidate_fixture_failure_requests_revision(self):
        revision = 'e' * 40
        mac = {'fixture_offsets': {'candidate': [4, 7]}}
        failure = {'revision': revision, 'outcome': 'failed', 'failure_kind': 'fixture',
                   'seed': 14724, 'run': 'windows-guard', 'assertion': 'No sheep chase'}
        data = {'state': 'withheld', 'candidate': revision, 'trials': {'candidate': mac},
                'windows_trials': {'guard': {'native': failure}}}
        evidence = incident_worker.rejected_native_candidate(data)
        self.assertEqual(evidence['rejected_offsets'], [4, 7])
        self.assertEqual(evidence['rejected_native_trial']['seed'], 14724)
        failure['failure_kind'] = 'controller'
        self.assertEqual(incident_worker.rejected_native_candidate(data), {})

    def test_repeats_survive_restart_and_only_matching_native_proof_resolves(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            state = update_incidents(home, {}, {}, NOW, reports=[outcome(MAC, 'first', NOW - 4)], java={})
            self.assertEqual(state['incidents'], {})
            state = update_incidents(home, json.loads(json.dumps(state)), {}, NOW + 5, reports=[
                outcome(MAC, 'second', NOW + 1),
                outcome(MAC, 'unrelated', NOW + 2, proof=True, scenario='Different test'),
                outcome(SWITCH, 'another-device', NOW + 3, proof=True),
            ], java={})
            identifier, incident = next(iter(state['incidents'].items()))
            self.assertEqual((incident['state'], incident['attempts']), ('open', 2))
            state = update_incidents(home, state, {}, NOW + 30, reports=[
                outcome(MAC, 'second', NOW + 1),
                outcome(MAC, 'third', NOW + 25, proof=True),
            ], java={})
            incident = state['incidents'][identifier]
            self.assertEqual((incident['state'], incident['verification']['run']), ('resolved', 'third'))

    def test_same_coverage_deadline_tracks_the_actual_blocker_without_counting_new_attempts(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            receipts = home / 'incident-receipts'
            receipts.mkdir()
            stale = 'Waiting for a fresh runner observation'
            lane = {'state': 'stale', 'reason': stale}
            def poll(state, after):
                return update_incidents(home, state, {MAC: lane}, NOW + after, reports=[], java={})
            state = poll(poll({}, 0), 601)
            incident, = state['incidents'].values()
            key = incident['id']
            write_json(receipts / (key + '.json'), {'state': 'candidate_ready', 'retry_at': NOW + 900,
                                                     'next_action': 'Stage the recorded candidate.'})
            for after, reason, action in [
                (602, 'The Mac desktop is locked.', 'Unlock'),
                (607, 'Enable Screen & System Audio Recording for the Mushroom Mac QA helper.', 'Screen'),
                (608, 'Enable Accessibility for the Mushroom Mac QA helper.', 'Accessibility'),
                (8100, 'Enable Accessibility for the Mushroom Mac QA helper.', 'Accessibility'),
            ]:
                lane.update(state='blocked', reason=reason)
                state = poll(json.loads(json.dumps(state)), after)
                row, = incident_summary(state, receipts)
                self.assertEqual(row['id'], key)
                self.assertEqual(row['state'], 'operator_needed')
                self.assertEqual(row['reason'], reason)
                self.assertIn(action, row['next_action'])
                self.assertNotIn('next_check_at', row)
                self.assertEqual(row['attempts'], 1)
                self.assertEqual(row['history'][0]['reason'], stale)
            lane.update(state='starting', reason='Opening the disposable save.')
            state = poll(state, 8101)
            row, = incident_summary(state, receipts)
            self.assertEqual(row['state'], 'candidate_ready')
            self.assertEqual(row['next_action'], 'Stage the recorded candidate.')
            self.assertEqual(row['attempts'], 1)
            # Reporting a fresh status is not proof of play.
            lane.update(gameplay={'state': 'active', 'run': 'verified'})
            row, = incident_summary(poll(state, 8102), receipts)
            self.assertEqual((row['state'], row['proof_run']), ('resolved', 'verified'))

    def test_short_lock_can_clear_without_a_ticket_and_a_permission_wait_ends_on_the_next_poll(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            lane = {'state': 'blocked', 'reason': 'The Mac desktop is locked.', 'waiting_for': 'Mac desktop unlock'}
            state = update_incidents(home, {}, {MAC: lane}, NOW, reports=[], java={})
            self.assertFalse(state['incidents'])
            lane = {'state': 'blocked', 'reason': 'Enable Accessibility for the Mushroom Mac QA helper.'}
            state = update_incidents(home, state, {MAC: lane}, NOW + 30, reports=[], java={})
            self.assertEqual(incident_summary(state, home)[0]['state'], 'operator_needed')
            lane = {'state': 'starting', 'reason': 'Opening the disposable save.'}
            state = update_incidents(home, state, {MAC: lane}, NOW + 60, reports=[], java={})
            self.assertEqual(incident_summary(state, home)[0]['state'], 'queued')

    def test_completed_rotation_does_not_age_into_a_coverage_stall(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            label = 'Windows · Bedrock server'
            key = f'{label}|no-native-play'
            lanes = {label: {'state': 'coverage_complete'}}
            reports = [outcome(label, 'bedrock-server-last', NOW, proof=True)]
            state = {'progress': {key: NOW}}
            state = update_incidents(home, state, lanes, NOW + 601, reports=reports, java={})
            self.assertFalse(state['incidents'])
            self.assertNotIn(key, state['progress'])

            # Old receipts are still visible when the next probe becomes due.
            lanes[label] = {'state': 'stale'}
            state = update_incidents(home, state, lanes, NOW + 900, reports=reports, java={})
            self.assertFalse(state['incidents'])
            self.assertEqual(state['progress'][key], NOW + 900)
            state = update_incidents(home, state, lanes, NOW + 1501, reports=reports, java={})
            incident, = state['incidents'].values()
            self.assertEqual(incident['scope'], 'lane')
            self.assertEqual(incident['state'], 'open')

    def test_enabled_java_lane_and_specific_run_have_progress_deadlines(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            lane = {WINDOWS: {'state': 'at_capacity'}}
            busy = {f'{WINDOWS}|r': {'state': 'no_progress', 'reason': 'In place', 'seen': NOW,
                                    'run': 'r', 'platform': WINDOWS}}
            state = update_incidents(home, {}, lane, NOW, reports=[], java=busy)
            self.assertFalse(state['incidents'])
            state = update_incidents(home, state, lane, NOW + 601, reports=[], java=busy)
            self.assertEqual({item['scope'] for item in state['incidents'].values()}, {'run', 'lane'})
            busy[f'{WINDOWS}|r'].update(state='active', seen=NOW + 621)
            state = update_incidents(home, state, lane, NOW + 622, reports=[], java=busy)
            self.assertTrue(all(item['state'] == 'resolved' for item in state['incidents'].values()))

    def test_fresh_qualified_shelter_wait_does_not_open_stall_incidents(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            lane = {WINDOWS: {'state': 'at_capacity'}}
            key = f'{WINDOWS}|r'
            busy = {key: {'state': 'stationary', 'reason': 'Sheltering until it is safe to leave',
                          'seen': NOW, 'run': 'r', 'platform': WINDOWS}}
            state = update_incidents(home, {}, lane, NOW, reports=[], java=busy)
            busy[key]['seen'] = NOW + 601
            state = update_incidents(home, state, lane, NOW + 601, reports=[], java=busy)
            self.assertFalse(state['incidents'])
            busy[key].update(state='no_progress', seen=NOW + 602)
            state = update_incidents(home, state, lane, NOW + 602, reports=[], java=busy)
            busy[key]['seen'] = NOW + 1203
            state = update_incidents(home, state, lane, NOW + 1203, reports=[], java=busy)
            self.assertEqual({item['scope'] for item in state['incidents'].values()}, {'run', 'lane'})

    def test_product_assertion_is_queued_and_requires_same_seed_to_clear(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            failure = {**outcome(MAC, 'broken', NOW - 1), 'seed': '44',
                       'check': 'original-dog-heals', 'kind': 'Product assertion', 'status': 'failed'}
            state = update_incidents(home, {}, {}, NOW, reports=[failure], java={})
            item = next(iter(state['incidents'].values()))
            self.assertEqual(item['state'], 'open')
            unrelated = {**outcome(MAC, 'other-seed', NOW + 1, proof=True),
                         'seed': '45', 'check': 'original-dog-heals'}
            state = update_incidents(home, state, {}, NOW + 2, reports=[unrelated], java={})
            self.assertEqual(next(iter(state['incidents'].values()))['state'], 'open')
            matched = {**unrelated, 'key': 'same-seed', 'run': 'same-seed', 'seed': '44', 'at': NOW + 3}
            state = update_incidents(home, state, {}, NOW + 4, reports=[matched], java={})
            self.assertEqual(next(iter(state['incidents'].values()))['state'], 'resolved')

    def test_finished_java_worker_preserves_short_lived_controller_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            rows = []
            for n in range(2):
                run = f'expedition-survival.win-20261202-12324{n}-abcdef12'
                rows.append({'run': run, 'status': 'failed', 'revision': '1f510134',
                             'controller': f'[{stamp(NOW - 50)}] Run | Started. Stage scouted-trail, policy rules.',
                             'latest': [f'[{stamp(NOW - 4 + n)}] Result | Run stopped. Mushroom did not take the stay cue']})
            snapshot = home / 'hourly-review/windows-checkpoint.json'
            snapshot.parent.mkdir()
            write_json(snapshot, {'observed_at_utc': stamp(NOW), 'runs': rows})
            state = update_incidents(home, {}, {}, NOW, java={})
            item = next(iter(state['incidents'].values()))
            self.assertEqual((item['platform'], item['scenario'], item['kind'], item['attempts']),
                             (WINDOWS, 'scouted-trail', 'Harness transition', 2))
            self.assertEqual(item['latest']['reason'], 'Mushroom did not take the stay cue')

    def test_starting_heartbeat_does_not_reset_first_deadline(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            lane = {SWITCH: {'state': 'running', 'run': 'rig-run', 'observed_at': stamp(NOW)}}
            state = update_incidents(home, {}, lane, NOW, reports=[], java={})
            lane[SWITCH]['observed_at'] = stamp(NOW + 160)
            state = update_incidents(home, state, lane, NOW + 181, reports=[], java={})
            item = next(iter(state['incidents'].values()))
            self.assertEqual(item['latest']['transition'], 'native progress deadline')

    def test_verified_save_progress_keeps_a_slow_bedrock_reopen_under_supervision(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            lane = {'state': 'starting', 'run': 'mac-bedrock-reopen', 'observed_at': stamp(NOW)}
            state = update_incidents(home, {}, {MAC: lane}, NOW, reports=[], java={})
            lane.update(observed_at=stamp(NOW + 175), verified_progress_at=stamp(NOW + 155))
            state = update_incidents(home, state, {MAC: lane}, NOW + 221, reports=[], java={})
            self.assertEqual(state['incidents'], {})
            lane['observed_at'] = stamp(NOW + 335)
            state = update_incidents(home, state, {MAC: lane}, NOW + 336, reports=[], java={})
            item, = state['incidents'].values()
            self.assertEqual(item['latest']['transition'], 'native progress deadline')

    def test_switch_menu_only_receipt_does_not_close_rig_incident(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            state = update_incidents(home, {}, {}, NOW, reports=[
                outcome(SWITCH, 'r1', NOW - 10, scope='rig'), outcome(SWITCH, 'r2', NOW - 9, scope='rig'),
            ], java={})
            path = home / 'switch-evidence/supervised-menu/lane-result.json'
            path.parent.mkdir(parents=True)
            from time import time
            actual = time()
            path.write_text(json.dumps({'run': 'supervised-menu', 'status': 'passed', 'finished_utc': stamp(actual - 1),
                                        'steps': [{'name': 'worlds-after-save'}]}))
            state = update_incidents(home, state, {}, actual, java={})
            self.assertEqual(next(iter(state['incidents'].values()))['state'], 'open')

    def test_worker_records_native_verification_without_dispatching_another_game(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            meta = home / 'meta-supervisor'
            meta.mkdir()
            state = update_incidents(home, {}, {}, NOW, reports=[
                outcome(MAC, 'r1', NOW - 10), outcome(MAC, 'r2', NOW - 9),
            ], java={})
            write_json(meta / 'incidents.json', state)
            called = []
            def reviewer(_home, item, replay):
                called.append(item['id'])
                return {'diagnosis': 'Blocked join', 'proof': 'Exact fixture loaded',
                        'next_action': 'Verify native join', 'action': 'retry_native'}
            incident_worker.run_once(home, NOW, reviewer=reviewer)
            incident_worker.run_once(home, NOW + 10, reviewer=reviewer)
            summary = incident_summary(state, meta / 'incident-receipts')[0]
            self.assertEqual(summary['state'], 'verifying')
            self.assertEqual(summary['owner'], 'QA worker')
            self.assertEqual(len(called), 1)
            receipt = json.loads((meta / 'incident-receipts' / (called[0] + '.json')).read_text())
            self.assertEqual(receipt['recovery'], 'QA worker is awaiting native proof')
            log = json.loads((meta / 'incident-receipts' / (called[0] + '.activity.json')).read_text())
            self.assertIn('finished_at', log)
            self.assertEqual([event['owner'] for event in log['events']], ['QA worker', 'Astra', 'Astra'])
            self.assertIn('native runner', log['events'][-1]['message'])

    def test_software_followup_rechecks_without_repeating_review_on_the_same_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            meta = home / 'meta-supervisor'
            meta.mkdir()
            events = [outcome(MAC, 'r1', NOW - 10), outcome(MAC, 'r2', NOW - 9)]
            state = update_incidents(home, {}, {}, NOW, reports=events, java={})
            write_json(meta / 'incidents.json', state)
            item = next(iter(state['incidents'].values()))
            path = meta / 'incident-receipts' / (item['id'] + '.json')
            plan = {'diagnosis': 'Blocked join', 'proof': 'Exact fixture loaded',
                    'next_action': 'Reproduce the failed join', 'action': 'investigate'}
            with ExitStack() as stack:
                native = stack.enter_context(patch.object(
                    incident_worker, 'native_recovery', return_value='Existing runner is active'))
                stack.enter_context(patch.object(incident_worker, 'software_probe',
                                                  side_effect=[{}, {'server_failure': 'New context'},
                                                               {'server_failure': 'New context'}]))
                stack.enter_context(patch.object(incident_worker, 'try_candidate', return_value={
                    'state': 'investigated', 'reason': 'No supported code change'}))
                reviewer = stack.enter_context(patch.object(incident_worker, 'assess', return_value=plan))
                for tick in (NOW, NOW + 1, NOW + 900, NOW + 1800):
                    incident_worker.run_once(home, tick, reviewer=reviewer)
                self.assertEqual(reviewer.call_count, 2)
                self.assertEqual(native.call_count, 3)
                receipt = json.loads(path.read_text())
                self.assertEqual(receipt['retry_at'], NOW + 2700)
                self.assertEqual(receipt['followups'], 1)
                summary = incident_summary(state, path.parent)[0]
                self.assertEqual(summary['next_check_at'], NOW + 2700)
                self.assertEqual(summary['observed_server_failure'], 'New context')

    def test_operator_step_bypasses_software_followup(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            meta = home / 'meta-supervisor'
            meta.mkdir()
            event = dict(outcome(SWITCH, 'r1', NOW - 1, scope='rig'),
                         operator_step='Return the Switch to Minecraft Worlds', deadline=True)
            state = update_incidents(home, {}, {}, NOW, reports=[event], java={})
            write_json(meta / 'incidents.json', state)
            receipts = meta / 'incident-receipts'
            self.assertEqual(incident_summary(state, receipts)[0]['state'], 'operator_needed')
            with patch.object(incident_worker, 'native_recovery') as native:
                incident_worker.run_once(home, NOW)
                incident_worker.run_once(home, NOW + 900)
                native.assert_not_called()
            self.assertNotIn('next_check_at', incident_summary(state, receipts)[0])

    def test_server_probe_reads_the_actual_assertion_instead_of_the_scenario_name(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            report = home / 'evidence' / 'r1' / 'result.json'
            report.parent.mkdir(parents=True)
            item = {'platform': 'Windows · Bedrock server', 'scope': 'scenario',
                    'latest': {'report': str(report.relative_to(home))}}
            log = report.with_name('server.log')
            log.write_text('[Scripting] MUSHROOM_TEST_FAIL Error: Mushroom slept off the mattress\n')
            self.assertEqual(incident_worker.software_probe(home, item)['server_failure'],
                             'Error: Mushroom slept off the mattress')
            log.write_text('[Scripting] MUSHROOM_PLAY_BYSTANDER {}\n'
                           '[Scripting] MUSHROOM_TEST_FAIL {"error":"input: crosshair blocked {\"target\":1}"}\n'
                           .replace('{"target":1}', '{\\"target\\":1}'))
            self.assertEqual(incident_worker.software_probe(home, item),
                             {'server_failure': 'input: crosshair blocked', 'bystander_recorded': True})

    def test_windows_followup_requests_one_replay_of_the_owned_pinned_case(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            lane = home / 'background-bedrock'
            report = lane / 'evidence' / 'r1' / 'result.json'
            report.parent.mkdir(parents=True)
            bundle = 'a' * 64
            write_json(lane / 'config.json', {'bundle_sha256': bundle})
            write_json(report, {'run': 'r1', 'case': 'guest-walk', 'seed': 304, 'bundle_sha256': bundle})
            item = {'id': 'a' * 16, 'platform': 'Windows · Bedrock server',
                    'latest': {'run': 'r1', 'report': str(report.relative_to(home))}}
            self.assertTrue(incident_worker.queue_windows_reproduction(home, item))
            self.assertFalse(incident_worker.queue_windows_reproduction(home, item))
            request = lane / 'incident-requests' / (item['id'] + '.json')
            self.assertEqual(json.loads(request.read_text()),
                             {'case': 'guest-walk', 'seed': 304, 'bundle_sha256': bundle})

    def test_stage_uses_installed_adapter_and_actual_pool_snapshot(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            repo = root / 'repo'
            repo.mkdir()
            git(repo, 'init', '--quiet')
            runner = repo / 'tools/playtest-harness/switch/lane_supervisor.py'
            runner.parent.mkdir(parents=True)

            def commit(text):
                runner.write_text(text)
                git(repo, 'add', '.')
                git(repo, '-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid',
                    'commit', '--quiet', '-m', text)
                return git(repo, 'rev-parse', 'HEAD', text=True).stdout.strip()

            old = commit('old runner\n')
            git(repo, 'branch', 'codex/switch-death-screen-recovery', old)
            git(repo, 'branch', 'codex/antigravity-mushroom-recovery', old)
            pool = commit('campaign pool\n')
            head = commit('installed switch\n')
            home = root / 'qa'
            meta = home / 'meta-supervisor'
            meta.mkdir(parents=True)
            source = home / 'switch-supervisor/source'
            source.mkdir(parents=True)
            installed = source / runner.name
            installed.write_bytes(runner.read_bytes())
            state = home / 'dads-beast/pool-state.json'
            state.parent.mkdir()
            write_json(state, {'mac': {'latest_revision': pool[:7]}, 'windows': {'latest_revision': pool[:7]}})
            manifest = meta / 'incident-sources/revisions.json'
            stage_sources(meta, repo)
            lanes = json.loads(manifest.read_text())
            self.assertEqual(lanes['Switch · Bedrock']['revision'], head)
            self.assertEqual(lanes['Mac · Java']['revision'], pool)
            self.assertEqual(lanes['Windows · Java']['revision'], pool)
            installed.write_text('local untracked change\n')
            stage_sources(meta, repo)
            self.assertEqual(json.loads(manifest.read_text())['Switch · Bedrock']['revision'], old)

    @unittest.skipUnless(Path('/usr/bin/sandbox-exec').exists(), 'requires the Mac execution sandbox')
    def test_candidate_replay_can_write_scratch_but_cannot_change_reference(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            checkout = root / 'candidate'
            checkout.mkdir()
            reference = root / 'evidence.json'
            reference.write_text('original')
            test = checkout / 'test_isolated.py'
            test.write_text(
                'import tempfile, unittest\n'
                'from pathlib import Path\n'
                'class Candidate(unittest.TestCase):\n'
                '    def test_boundary(self):\n'
                '        with tempfile.TemporaryDirectory() as path:\n'
                '            (Path(path) / "scratch").write_text("ok")\n'
                '        with self.assertRaises(PermissionError):\n'
                '            (Path(__file__).parents[1] / "evidence.json").write_text("changed")\n'
            )
            result = replay_check(root, root, checkout, Path(test.name), 'python')
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            self.assertEqual(reference.read_text(), 'original')

    def test_full_worktree_can_fix_product_javascript_and_produce_a_verifiable_handoff(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            home = root / 'qa'
            home.mkdir()
            (home / 'meta-supervisor').mkdir()
            repo = root / 'source'
            repo.mkdir()
            git(repo, 'init', '--quiet')
            product = Path('mods/mushroom-the-yorkie/bedrock/behavior_pack/scripts')
            (repo / product).mkdir(parents=True)
            (repo / product / 'care.mjs').write_text('export const aligned = false;\n')
            (repo / 'README.md').write_text('Complete repository fixture.\n')
            git(repo, 'add', '.')
            git(repo, '-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid',
                'commit', '--quiet', '-m', 'Incident baseline')
            base = git(repo, 'rev-parse', 'HEAD', text=True).stdout.strip()
            node = Path.home() / 'Library/Application Support/MushroomQA/mac-runtime/bin/node'
            if node.is_file():
                runtime = home / 'mac-runtime/bin'
                runtime.mkdir(parents=True)
                (runtime / 'node').symlink_to(node)
            elif not shutil.which('node'):
                self.skipTest('Node runtime is unavailable')
            stage_sources(home / 'meta-supervisor', repo)
            test = product / 'care.test.mjs'
            def implementation(_argv, _output, _takes_argument, _prompt, checkout, _timeout):
                assert (checkout / '.git').is_file()
                assert (checkout / 'README.md').is_file()
                (checkout / product / 'care.mjs').write_text('export const aligned = true;\n')
                (checkout / test).write_text(
                    "import {test} from 'node:test';\n"
                    "import assert from 'node:assert/strict';\n"
                    "import {aligned} from './care.mjs';\n"
                    "test('doghouse position', () => assert.ok(aligned, 'the doghouse anchor must be aligned'));\n")
                write_json(checkout / CHECK_FILE, {'test': str(test), 'failure': 'the doghouse anchor must be aligned'})
                return 'Implemented a regression', None
            receipt = home / 'receipt.json'
            with patch.object(incident_worker, 'run_provider', side_effect=implementation):
                result = incident_worker.try_candidate(home, {'id': 'a' * 16, 'platform': 'Windows · Bedrock server',
                    'history': [], 'kind': 'Product assertion', 'scenario': 'Doghouse rest'}, {}, receipt)
            self.assertEqual(result['state'], 'candidate verified offline', result)
            handoff = json.loads(receipt.with_suffix('.pr.json').read_text())
            self.assertEqual((handoff['base_revision'], handoff['test']), (base, str(test)))
            self.assertEqual(handoff['native_verification'], 'pending')
            self.assertIn(str(product / 'care.mjs'), receipt.with_suffix('.patch').read_text())
            git(repo, 'bundle', 'verify', str(receipt.with_suffix('.bundle')))
            self.assertEqual((repo / product / 'care.mjs').read_text(), 'export const aligned = false;\n')
            activity = incident_worker.Activity(receipt, NOW)
            verdict = {'decision': 'ready_for_native', 'reason': 'The focused check distinguishes the two anchors.',
                       'native_check': 'Reopen a disposable Bedrock world and observe the doghouse mattress.'}
            with patch.object(incident_worker, 'advise', return_value=('codex-guidance', json.dumps(verdict))) as reviewer:
                incident_worker.review_candidate(home, receipt, result, activity)
                restarted = {'handoff': handoff}
                incident_worker.review_candidate(home, receipt, restarted, activity)
                reviewer.assert_called_once()
                self.assertEqual(reviewer.call_args.args[1], 'incident')
                self.assertEqual(restarted['handoff']['review'], verdict)
            reviewed = json.loads(receipt.with_suffix('.pr.json').read_text())
            self.assertEqual(reviewed['review'], verdict)
            self.assertEqual(reviewed['native_verification'], 'pending')
