from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from threading import Event, Thread
import time
import unittest
from unittest import mock
from urllib.error import HTTPError
from urllib.request import urlopen

import architecture
import server


class ArchitectureTests(unittest.TestCase):
    def test_real_bet_schema_and_partial_roster(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            knowledge = home / 'knowledge'
            knowledge.mkdir()
            (knowledge / 'convergence-config.json').write_text(json.dumps(
                dict(autonomous_selection=True, candidate_lanes=['linux'])))
            with sqlite3.connect(knowledge / 'knowledge.sqlite3') as db:
                db.executescript("""
                    CREATE TABLE run(id);
                    INSERT INTO run VALUES(1);
                    CREATE TABLE candidate_job(issue, segment, category, lineage, reason);
                    CREATE TABLE candidate_bet(issue, lane, state, updated_at);
                    INSERT INTO candidate_bet VALUES (2755, NULL, 'queued', '2026-12-18T12:43:39Z');
                    CREATE TABLE improvement_cycle(hour, snapshot);
                    INSERT INTO improvement_cycle VALUES (1, '{"temperature": 0.4}');
                """)
            summary = architecture._read_knowledge_summary(home)
            self.assertEqual((summary['runs'], summary['bets_queued']), (1, 1))
            self.assertEqual(summary['thermostat']['temperature'], 0.4)
            self.assertEqual(summary['recent_bets'][0]['issue'], 2755)
            ladder = home / 'bench/ladders/linux/v3'
            ladder.mkdir(parents=True)
            (ladder / 'roster-0123456789abcdef.json').touch()
            def worker():
                return next(n for n in architecture.snapshot(home)['nodes'] if n['id'] == 'cd-bet-factory')
            self.assertEqual(worker()['queue_depth'], 1)
            self.assertIn('Linux v3', worker()['stall_reason'])
            (ladder / 'roster.json').touch()
            self.assertIsNone(worker()['stall_reason'])

    def test_empty_home_degrades_gracefully_with_all_loops_and_modalities(self):
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            snap = architecture.snapshot(qa, now=1700000000.0)
            self.assertEqual(snap['version'], architecture.VERSION)
            self.assertEqual(snap['observed_at'], '2023-11-14T22:13:20Z')
            self.assertEqual(len(snap['loops']), 7)
            self.assertEqual(len(snap['modalities']), 7)
            self.assertEqual({m['id'] for m in snap['modalities']}, {
                'lane-mac-java', 'lane-linux-java', 'lane-windows-java',
                'lane-java-daycare', 'lane-mac-bedrock', 'lane-background-bedrock', 'lane-switch-bedrock',
            })
            self.assertGreaterEqual(len(snap['nodes']), 25)
            self.assertGreaterEqual(len(snap['edges']), 20)
            self.assertIn('summary', snap)
            self.assertIn('hosts', snap)
            self.assertIn('queues', snap)
            self.assertIn('models', snap)

    def test_populated_telemetry_synthesizes_calls_slots_handoffs_and_stalls(self):
        now = 1700001000.0
        fresh_iso = architecture._utc_iso(now - 5)
        stale_iso = architecture._utc_iso(now - 600)
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            (qa / 'telemetry/active-calls').mkdir(parents=True)
            (qa / 'dads-beast').mkdir(parents=True)
            (qa / 'tight-loop').mkdir(parents=True)
            (qa / 'brain').mkdir(parents=True)
            (qa / 'noelle-lane').mkdir(parents=True)
            (qa / 'release-autopilot').mkdir(parents=True)
            (qa / 'chief-of-staff').mkdir(parents=True)
            (qa / 'meta-supervisor').mkdir(parents=True)
            (qa / 'mac-bedrock').mkdir(parents=True)
            (qa / 'background-bedrock').mkdir(parents=True)
            (qa / 'switch-supervisor').mkdir(parents=True)

            (qa / 'telemetry/active-calls/call1.json').write_text(json.dumps({
                'id': 'call1',
                'subsystem': 'tight-loop',
                'role': 'worker',
                'harness': 'codex',
                'model': 'gpt-6.2-sol',
                'effort': 'high',
                'target_id': 'expedition-survival.42',
                'rung': 'S2-iron',
                'stage': 'fixing',
                'pid': os.getpid(),
                'started_at': fresh_iso,
                'started_epoch': now - 12.0,
                'timeout_s': 600,
            }))
            (qa / 'telemetry/handoffs.jsonl').write_text(json.dumps({
                'at': fresh_iso,
                'at_epoch': now - 3.0,
                'entity_type': 'trial_claim',
                'entity_id': 'expedition-survival.42',
                'from_node': 'execution-fleet',
                'to_node': 'tight-loop',
                'status': 'claimed',
                'rung': 'S2-iron',
                'summary': 'Queued failure on S2-iron',
            }) + '\n')
            (qa / 'telemetry/host-health.json').write_text(json.dumps({
                'observed_at': fresh_iso,
                'mac': {
                    'cpu_count': 10,
                    'load_avg': [4.2, 3.8, 3.1],
                    'memory': {'total_gib': 32.0, 'available_gib': 15.2, 'used_gib': 16.8, 'pressure': 1},
                    'disk': {'total_gib': 926.0, 'free_gib': 140.0, 'used_pct': 84.9},
                },
                'subsystems': {'watch-all': {'count': 1, 'cpu_pct': 12.0, 'rss_mib': 20.0}},
                'launch_agents': {'com.alicon.mushroom-qa-supervisor': {'pid': 123, 'running': True}},
            }))
            (qa / 'dads-beast/pool-config.json').write_text(json.dumps({
                'bench_slots': {'mac': 4, 'linux': 6, 'windows': 0},
                'bench_work_mix': {'dojo': 1, 'exam': 34, 'exploration': 65},
            }))
            (qa / 'dads-beast/pool-state.json').write_text(json.dumps({
                'at_utc': fresh_iso,
                'dispatch_paused': False,
                'mac': {'avail_gib': 15.2, 'memory_pressure': 1, 'bench_active_count': 1},
                'linux': {'status': 'online', 'available_bytes': 28 * 1024**3, 'bench_active_count': 2,
                          'disk': {'available_bytes': 40 * 1024**3, 'used_bytes': 60 * 1024**3}},
                'windows': {'status': 'offline'},
            }))
            (qa / 'dads-beast/bench-mac-0.lock.owner.json').write_text(json.dumps({
                'lock': 'bench-mac-0.lock',
                'pid': os.getpid(),
                'owner_script': 'standing.py',
                'role': 'exploration',
                'target': 'noelle-zigzag',
                'host': 'mac',
                'slot': 0,
            }))
            (qa / 'tight-loop/heartbeat.json').write_text(json.dumps({
                'at': '2023-11-14T15:29:55',
                'observed_at': fresh_iso,
                'strategy': 'tight-loop-fleet',
                'queued': 4,
                'plateaus': ['S6-end-entry'],
                'workers': {'claim1': 'expedition-survival.42'},
            }))
            (qa / 'brain/watch-all-status.json').write_text(json.dumps({
                'pid': os.getpid(),
                'observed_at': fresh_iso,
                'scan_ms': 11.2,
                'watched': {'expedition-survival.42': {'pid': 999}},
                'active_count': 1,
                'max': 12,
                'budget_phase': 'available',
            }))
            (qa / 'noelle-lane/status.json').write_text(json.dumps({
                'pid': os.getpid(),
                'standing_pid': os.getpid(),
                'active_revision': 'a' * 40,
                'live_pin_revision': 'b' * 40,
                'draining': True,
                'observed_at': fresh_iso,
            }))
            (qa / 'release-autopilot/promote-status.json').write_text(json.dumps({
                'pid': os.getpid(),
                'mode': 'promote',
                'phase': 'promoting',
                'revision': 'b' * 40,
                'target': 'mac-java',
                'step': 'mac-java-bbbbbbbb',
                'updated_at': fresh_iso,
            }))
            (qa / 'chief-of-staff/active-profile.json').write_text(json.dumps({
                'Harness': 'Codex', 'Codex Model': 'gpt-6.2-sol', 'Codex Effort': 'high',
            }))
            (qa / 'chief-of-staff/trial-wake.json').write_text(json.dumps({
                'seen': [],
                'last_wake': now - 30,
                'pending_public': 2,
                'pending_standing': 3,
                'queue_depth': 50,
                'queue_blocked': True,
                'observed_at': fresh_iso,
            }))
            # Stale meta-supervisor heartbeat should surface as a stall
            (qa / 'meta-supervisor/application-status.json').write_text(json.dumps({
                'pid': 123,
                'state': 'running',
                'observed_at': stale_iso,
                'workers': {'coordinator': 456},
            }))
            (qa / 'mac-bedrock/status.json').write_text(json.dumps({
                'status': 'playing', 'scenario': 'adopt-feed', 'observed_at': fresh_iso,
            }))
            (qa / 'background-bedrock/status.json').write_text(json.dumps({
                'status': 'coverage_complete', 'observed_at': fresh_iso,
            }))
            (qa / 'switch-supervisor/paused').write_text('operator paused')
            (qa / 'switch-supervisor/status.json').write_text(json.dumps({
                'status': 'held', 'reason': 'Operator paused', 'observed_at': fresh_iso,
            }))

            snap = architecture.snapshot(qa, now=now)
            self.assertEqual(snap['summary']['active_calls'], 1)
            self.assertGreaterEqual(snap['summary']['live_modalities'], 3)
            self.assertTrue(any(s['node_id'] == 'ms-coordinator' and s['kind'] == 'stale_heartbeat' for s in snap['stalls']))
            self.assertTrue(any(s['node_id'] == 'exec-chief' for s in snap['stalls']))
            self.assertTrue(any(e['entity_id'] == 'expedition-survival.42' for e in snap['recent_entities']))

            mac_mod = next(m for m in snap['modalities'] if m['id'] == 'lane-mac-java')
            self.assertEqual(mac_mod['slots_total'], 4)
            self.assertEqual(mac_mod['slots'][0]['owner_script'], 'standing.py')
            self.assertTrue(mac_mod['slots'][0]['occupied'])

            tl_loop = architecture.loop_detail(qa, 'tight-loop', now=now)
            self.assertIsNotNone(tl_loop)
            self.assertEqual(tl_loop['loop']['id'], 'tight-loop')
            self.assertEqual(len(tl_loop['active_calls']), 1)
            self.assertIsNone(architecture.loop_detail(qa, 'nonexistent'))

    def test_disposable_home_never_reads_live_incidents(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(architecture, 'audit_connect') as connect:
            architecture.snapshot(Path(tmp), now=1700001000.0)
            connect.assert_not_called()

    def test_idle_edges_stay_spartan_and_stale_events_do_not_animate(self):
        now = 1700001000.0
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            (qa / 'telemetry').mkdir(parents=True)
            # Event 5 minutes old should NOT mark edge active (spartan 25s live window)
            (qa / 'telemetry/handoffs.jsonl').write_text(json.dumps({
                'at': architecture._utc_iso(now - 300),
                'at_epoch': now - 300,
                'entity_type': 'trial_claim',
                'entity_id': 'old-trial',
                'from_node': 'execution-fleet',
                'to_node': 'tight-loop',
                'status': 'claimed',
            }) + '\n')
            snap = architecture.snapshot(qa, now=now)
            macro_active = [e for e in snap['edges'] if not e['intra'] and e['active']]
            self.assertEqual(macro_active, [])
            edge_tl = next(e for e in snap['edges'] if e['id'] == 'e-fleet-tl')
            self.assertEqual(edge_tl['live_count'], 0)
            self.assertEqual(edge_tl['recent_count'], 1)
            self.assertFalse(edge_tl['active'])

            # Fresh event 5 seconds ago DOES mark that single edge active
            (qa / 'telemetry/handoffs.jsonl').write_text(json.dumps({
                'at': architecture._utc_iso(now - 5),
                'at_epoch': now - 5,
                'entity_type': 'trial_claim',
                'entity_id': 'fresh-trial',
                'from_node': 'execution-fleet',
                'to_node': 'tight-loop',
                'status': 'claimed',
            }) + '\n')
            snap2 = architecture.snapshot(qa, now=now)
            edge_tl2 = next(e for e in snap2['edges'] if e['id'] == 'e-fleet-tl')
            self.assertEqual(edge_tl2['live_count'], 1)
            self.assertTrue(edge_tl2['active'])

    def test_hub_caches_within_ttl(self):
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            hub = architecture.ArchitectureHub(ttl=10.0)
            p1, j1 = hub.get(qa)
            p2, j2 = hub.get(qa)
            self.assertEqual(p1['observed_epoch'], p2['observed_epoch'])
            self.assertEqual(j1, j2)

    def test_http_endpoints_and_sse_stream_and_auth(self):
        with tempfile.TemporaryDirectory() as tmp:
            qa = Path(tmp)
            with mock.patch.object(server, 'QA_HOME', qa), \
                    mock.patch.object(server, 'ARCHITECTURE_HUB', architecture.ArchitectureHub(ttl=0.1)):
                httpd = ThreadingHTTPServer(('127.0.0.1', 0), server.AuditHTTP)
                httpd.access = 'secret-token-123'
                httpd.cloudflare = None
                httpd.stopping = Event()
                port = httpd.server_address[1]
                worker = Thread(target=httpd.serve_forever, daemon=True)
                worker.start()
                try:
                    # Unauthorized rejected
                    with self.assertRaises(HTTPError) as err:
                        urlopen(f'http://127.0.0.1:{port}/wrong/api/architecture', timeout=5)
                    self.assertEqual(err.exception.code, 404)

                    # Full snapshot
                    with urlopen(f'http://127.0.0.1:{port}/secret-token-123/api/architecture', timeout=5) as resp:
                        self.assertEqual(resp.status, 200)
                        data = json.load(resp)
                        self.assertEqual(len(data['loops']), 7)
                        self.assertEqual(len(data['modalities']), 7)

                    # Focused loop
                    with urlopen(f'http://127.0.0.1:{port}/secret-token-123/api/architecture/loop/tight-loop', timeout=5) as resp:
                        self.assertEqual(resp.status, 200)
                        loop_data = json.load(resp)
                        self.assertEqual(loop_data['loop']['id'], 'tight-loop')

                    # Unknown loop -> 404
                    with self.assertRaises(HTTPError) as err:
                        urlopen(f'http://127.0.0.1:{port}/secret-token-123/api/architecture/loop/bogus', timeout=5)
                    self.assertEqual(err.exception.code, 404)

                    # SSE stream (one frame)
                    with urlopen(f'http://127.0.0.1:{port}/secret-token-123/api/architecture/stream?once=1', timeout=5) as resp:
                        self.assertEqual(resp.status, 200)
                        self.assertIn('text/event-stream', resp.headers.get('Content-Type', ''))
                        body = resp.read().decode('utf-8')
                        self.assertIn('event: snapshot\n', body)
                        data_line = next(line for line in body.splitlines() if line.startswith('data: '))
                        parsed = json.loads(data_line.removeprefix('data: '))
                        self.assertEqual(len(parsed['loops']), 7)
                finally:
                    httpd.stopping.set()
                    httpd.shutdown()
                    httpd.server_close()


if __name__ == '__main__':
    unittest.main()
