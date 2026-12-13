import io
import json
import os
import subprocess
import tempfile
import unittest
import zipfile
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import campaign_comparison
import pool_supervisor as pool


class BenchmarkGateTests(unittest.TestCase):
    def test_campaign_requires_a_pass_for_the_exact_worker_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            revision = 'a' * 40
            current = 'b' * 40
            prefix = revision[:8]
            config = {'fleet_campaign_rollout': {'mac': {'exact_revision': current},
                                                 'windows': {'revision': current}}}
            archive = home / f'expedition-{prefix}.zip'
            with zipfile.ZipFile(archive, 'w') as snapshot:
                snapshot.comment = revision.encode('ascii')
            with patch.object(pool, 'QA_HOME', home), patch.object(pool, 'MAC_RUNTIME', home):
                self.assertIn(f'No benchmark PASS for {revision}', pool.campaign_gate_error('mac', prefix, config))
                self.assertIn(f'No benchmark PASS for {revision}', pool.campaign_gate_error('windows', revision, config))
                gate = home / 'bench' / 'gates' / f'{revision}.json'
                gate.parent.mkdir(parents=True)
                receipt = {'version': 1, 'verdict': 'PASS', 'base': current, 'candidate': revision, 'host': 'mac'}
                gate.write_text(json.dumps(receipt))
                self.assertIsNone(pool.campaign_gate_error('mac', prefix, config))
                self.assertIn('did not grant PASS', pool.campaign_gate_error('windows', revision, config))
                windows = {**receipt, 'host': 'windows', 'verdict': 'REJECT'}
                grouped = {'version': 2, 'candidate': revision, 'hosts': {'mac': receipt, 'windows': windows}}
                gate.write_text(json.dumps(grouped))
                self.assertIsNone(pool.campaign_gate_error('mac', prefix, config))
                self.assertIn('did not grant PASS', pool.campaign_gate_error('windows', revision, config))
                windows['verdict'] = 'PASS'
                gate.write_text(json.dumps(grouped))
                self.assertIsNone(pool.campaign_gate_error('windows', revision, config))
                config['fleet_campaign_rollout']['mac']['exact_revision'] = 'c' * 40
                config['fleet_campaign_rollout']['windows']['revision'] = 'c' * 40
                self.assertIn('different production pin', pool.campaign_gate_error('mac', prefix, config))
                self.assertIn('different production pin', pool.campaign_gate_error('windows', revision, config))
                self.assertIn('Could not identify the current windows Java production pin',
                              pool.campaign_gate_error('windows', revision, {}))
                config['fleet_campaign_rollout']['mac']['exact_revision'] = revision
                self.assertIsNone(pool.campaign_gate_error('mac', prefix, config))
                receipt['candidate'] = 'a' * 39 + 'b'
                gate.write_text(json.dumps(receipt))
                self.assertIn('Could not read the benchmark gate', pool.campaign_gate_error('mac', prefix, config))


class PoolSupervisorTest(unittest.TestCase):
    def setUp(self):
        # The real disk check can reclaim trial worlds from the developer's QA home.
        for name, result in (("campaign_gate_error", None), ("mac_disk_has_room", True)):
            admitted = patch.object(pool, name, return_value=result)
            admitted.start()
            self.addCleanup(admitted.stop)

    def test_supervisor_retries_the_pool_lock_during_a_worker_admission(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            lock = root / "pool-supervisor.lock"
            with lock.open("a") as admission:
                pool.fcntl.flock(admission, pool.fcntl.LOCK_EX)
                def finish_admission(_seconds):
                    pool.fcntl.flock(admission, pool.fcntl.LOCK_UN)

                with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=lock), \
                        patch.object(pool.time, "sleep", side_effect=finish_admission) as wait, \
                        patch.object(pool, "load_config", return_value={"enabled": False}) as load, \
                        redirect_stdout(io.StringIO()):
                    pool.main()

                wait.assert_called_once()
                load.assert_called_once()

    def test_mac_replay_budget_preserves_a_frontier_slot(self):
        self.assertEqual(pool.mac_promotion_tiers(3, 0, 1, 1), ("frontier",))
        self.assertEqual(pool.mac_promotion_tiers(3, 1, 1, 1), ())
        self.assertEqual(pool.mac_promotion_tiers(0, 0, 0, 1), ())
        self.assertEqual(pool.mac_promotion_tiers(0, 0, 2, 0), ("mid", "any"))
        self.assertEqual(pool.mac_promotion_tiers(0, 0, 2, 1), ("frontier", "any"))

    def test_comparison_measures_only_uninterrupted_walk_gaps_and_counts_native_respawns(self):
        with tempfile.TemporaryDirectory() as directory:
            report = Path(directory)
            def walk(seconds, x):
                return {"action": "go_to", "at": f"2026-12-02T19:30:{seconds:02d}Z", "elapsedMs": 500,
                        "args": {"pos": [x, 65, 0]},
                        "observation": {"arrived": True, "position": [x, 65, 0]}}
            events = [
                walk(1, 2),
                {"action": "get_blocks", "observation": {}},
                walk(2, 4),
                {"action": "stationary_activity", "activity": "shelter", "gameTime": 100},
                walk(12, 6),
                {"action": "controller_resume_started"},
                walk(20, 6),
            ]
            (report / "actions.jsonl").write_text("".join(json.dumps(event) + "\n" for event in events))
            (report / "game.log").write_text("Expedition Survival ready: seed=-3 world=world\n"
                                             "Expedition Survival owner respawned in the same save\n")
            request = {"event": "requested", "id": "coach-1", "trigger": "scout stalled"}
            (report / "expedition-review-decisions.jsonl").write_text(json.dumps(request) + "\n")
            evidence = campaign_comparison.run_evidence(report, "rules", {}, "-3")
            self.assertEqual(evidence["walk_target_attempts"], 4)
            self.assertEqual(evidence["repeated_walk_targets"], 1)
            self.assertEqual(evidence["coach_requests"], [request])
            self.assertTrue(evidence["same_start"])
            self.assertEqual(evidence["walk_gap_sample_count"], 1)
            self.assertEqual(evidence["walk_gap_ms_median"], 500)
            self.assertEqual(evidence["walk_gap_ms_p95"], 500)
            self.assertEqual(evidence["native_same_save_respawns"], 1)
            self.assertEqual(evidence["controller_reattachments"], 1)

    def test_campaign_comparison_runs_each_policy_once_on_the_same_archive_and_save(self):
        revision = "abcdef12"
        checkpoint_name = "campaign-checkpoint-1234-56"
        request = {"revision": revision, "checkpoint": checkpoint_name}
        ledger = {}
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            root = runtime / "campaign-comparisons" / revision
            source = root / checkpoint_name
            (source / "world").mkdir(parents=True)
            (source / "world/level.dat").touch()
            (source / "restore.json").write_text(json.dumps({"seed": -3, "campaign": {
                "stage": "expedition", "phase": "iron", "earnedIronPickaxe": True, "hasWaterBucket": True}}))
            archive = root / f"expedition-{revision}.zip"
            archive.touch()
            with patch.object(pool, "MAC_RUNTIME", runtime), patch.object(pool, "save_ledger"), \
                    patch.object(pool, "mac_runner_is_live", return_value=False), \
                    patch.object(pool, "is_local_port_listening", return_value=False) as listening, \
                    patch.object(pool, "spawn_mac_client", return_value={}) as spawn:
                self.assertIsNotNone(pool.launch_campaign_comparison(request, ledger, 29510))
                listening.return_value = True
                self.assertIsNone(pool.launch_campaign_comparison(request, ledger, 29511))
                listening.return_value = False
                self.assertIsNotNone(pool.launch_campaign_comparison(request, ledger, 29511))
                self.assertIsNotNone(pool.launch_campaign_comparison(request, ledger, 29512))
                self.assertIsNone(pool.launch_campaign_comparison(request, ledger, 29513))
                self.assertEqual([call.args[1] for call in spawn.call_args_list], ["hybrid", "rules", "jev"])
                for call in spawn.call_args_list:
                    self.assertEqual(call.kwargs["comparison_archive"], archive)
                    self.assertEqual(call.kwargs["promoted_cp"]["dir"], str(source))

    def test_recovery_comparison_can_resume_a_real_save_after_gear_loss(self):
        revision = "abcdef12"
        name = "campaign-checkpoint-1235-56"
        request = {"revision": revision, "checkpoint": name, "policies": ["fleet-hybrid"]}
        ledger = {}
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            root = runtime / "campaign-comparisons" / revision
            source = root / name
            (source / "world").mkdir(parents=True)
            (source / "world/level.dat").touch()
            (root / f"expedition-{revision}.zip").touch()
            manifest = {"seed": -3, "campaign": {"stage": "expedition", "phase": "iron",
                                                  "recoveryDestination": [8, 72, 10]}}
            (source / "restore.json").write_text(json.dumps(manifest))
            with patch.object(pool, "MAC_RUNTIME", runtime), patch.object(pool, "save_ledger"), \
                    patch.object(pool, "spawn_mac_client", return_value={}) as spawn:
                self.assertIsNone(pool.launch_campaign_comparison(request, ledger, 29515))
                result = pool.launch_campaign_comparison({**request, "resume_recovery": True}, ledger, 29515)
                self.assertEqual(result["milestone"], "iron")
                self.assertEqual(spawn.call_args.kwargs["promoted_cp"]["recoveryDestination"], [8, 72, 10])
                self.assertEqual(spawn.call_args.kwargs["promoted_cp"]["dir"], str(source))

    def test_fleet_pair_preserves_fresh_seed_and_leaves_other_cases_independent(self):
        revision = "abcdef12"
        seed = "-1234"
        request = {"revision": revision, "seed": seed, "policies": ["fleet-hybrid", "rules"]}
        ledger = {}
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            root = runtime / "campaign-comparisons" / revision
            root.mkdir(parents=True)
            archive = root / f"expedition-{revision}.zip"
            archive.touch()
            with patch.multiple(pool, MAC_RUNTIME=runtime, MAC_POOL_ROOT=runtime), \
                    patch.object(pool, "save_ledger"), patch.object(pool, "mac_runner_is_live", return_value=False), \
                    patch.object(pool, "is_local_port_listening", return_value=False) as listening, \
                    patch.object(pool, "spawn_mac_client", return_value={}) as spawn:
                self.assertEqual(pool.launch_campaign_comparison([{}, request], ledger, 29510)["milestone"], "starter")
                listening.return_value = True
                self.assertIsNone(pool.launch_campaign_comparison(request, ledger, 29511))
                paired = {**request, "allow_overlap": True}
                self.assertIsNone(pool.launch_campaign_comparison(paired, ledger, 29511))
                ready = runtime / f"mushroom-pool-{revision}-client-29510/build/playtest-reports/expedition-survival.one/status"
                ready.parent.mkdir(parents=True)
                ready.write_text("ready")
                self.assertIsNotNone(pool.launch_campaign_comparison(paired, ledger, 29511))
                self.assertIsNone(pool.launch_campaign_comparison(paired, ledger, 29513))
                listening.return_value = False
                self.assertIsNone(pool.launch_campaign_comparison(request, ledger, 29513))
                self.assertEqual([call.args[1] for call in spawn.call_args_list], ["fleet-hybrid", "rules"])
                for call in spawn.call_args_list:
                    self.assertEqual(call.args[3], seed)
                    self.assertIsNone(call.kwargs["promoted_cp"])
                    self.assertEqual(call.kwargs["comparison_archive"], archive)

    def test_fleet_default_is_per_lane_and_keeps_its_pinned_archives(self):
        mac_revision, windows_revision = "abcdef12", "b" * 40
        mac_rollout = {"enabled": True, "revision": mac_revision}
        windows_rollout = {"enabled": True, "revision": windows_revision, "sha256": "c" * 64}
        settings = {"fleet_campaign_rollout": {"mac": mac_rollout, "windows": windows_rollout}}
        with tempfile.TemporaryDirectory() as directory:
            broker = Path(directory) / "advise.mjs"
            with patch.object(pool, "fleet_broker_path", return_value=broker), \
                    patch.object(pool, "MAC_RUNTIME", Path(directory)):
                self.assertEqual(pool.fleet_campaign_defaults(settings, mac_revision, windows_revision[:8]),
                                 ({"revision": mac_revision}, {}))
                broker.touch()
                mac, windows = pool.fleet_campaign_defaults(settings, mac_revision, windows_revision[:8])
                self.assertEqual(mac, {"revision": mac_revision})
                self.assertEqual(windows, {"revision": windows_revision, "sha256": "c" * 64})
                self.assertEqual(pool.fleet_campaign_defaults(settings, "fedcba98", "a" * 8), ({}, windows))
                (Path(directory) / f"expedition-{mac_revision}.zip").touch()
                self.assertEqual(pool.fleet_campaign_defaults(settings, "fedcba98", "a" * 8), (mac, windows))
                windows_rollout["enabled"] = False
                self.assertEqual(pool.fleet_campaign_defaults(settings, mac_revision, windows_revision[:8]), (mac, {}))
        with patch.object(pool, "spawn_mac_client") as spawn_mac, patch.object(pool, "spawn_windows_client") as spawn_win:
            pool.spawn_pool_campaign("mac", mac_revision, 29500, "-1", mac)
            pool.spawn_pool_campaign("windows", windows_revision[:8], 29200, "-1", windows)
            pool.spawn_pool_campaign("windows", windows_revision[:8], 29201, "-2")
            spawn_mac.assert_called_once_with(mac_revision, "fleet-hybrid", 29500, "-1")
            spawn_win.assert_any_call(windows_revision, "fleet-hybrid", 29200, "-1",
                                      fleet_snapshot="c" * 64, fleet_default=True)
            spawn_win.assert_any_call(windows_revision[:8], "rules", 29201, "-2")

    def test_mac_campaign_forwards_the_promoted_walking_profile(self):
        profile = {"driver": "baritone", "baritone_sha256": "a" * 64, "bridge_sha256": "b" * 64}
        settings = {"fleet_campaign_rollout": {"mac": {"enabled": True, "revision": "abcdef12",
                                                       "walking_profile": profile}}}
        with patch.object(pool, "spawn_mac_client") as spawn:
            rollout, _ = pool.fleet_campaign_defaults(settings, "abcdef12", "a" * 8)
            pool.spawn_pool_campaign("mac", "abcdef12", 29500, "-1", rollout)
            spawn.assert_called_once_with("abcdef12", "fleet-hybrid", 29500, "-1", walking_profile=profile)

    def test_windows_fleet_canary_dispatches_a_pinned_snapshot_once(self):
        ledger = {}
        request = {"revision": "a" * 40, "sha256": "b" * 64, "seed": "-123"}
        with tempfile.TemporaryDirectory() as directory:
            broker = Path(directory) / "advise-windows-campaign.mjs"
            broker.touch()
            with patch.object(pool, "fleet_broker_path", return_value=broker), patch.object(pool, "save_ledger"), \
                    patch.object(pool, "spawn_windows_client", return_value={"policy": "fleet-hybrid"}) as spawn:
                self.assertIsNone(pool.launch_windows_fleet_canary({**request, "sha256": "bad"}, ledger, 29250))
                self.assertIsNotNone(pool.launch_windows_fleet_canary(request, ledger, 29250))
                self.assertIsNone(pool.launch_windows_fleet_canary(request, ledger, 29251))
                spawn.assert_called_once_with(request["revision"], "fleet-hybrid", 29250, "-123",
                                              fleet_snapshot=request["sha256"])

    def test_windows_fleet_canary_uses_only_the_named_restore_with_its_original_dog_and_bucket(self):
        ledger = {}
        request = {"revision": "a" * 40, "sha256": "b" * 64, "seed": "-123",
                   "checkpoint": "campaign-checkpoint-1234-29220", "dog": "original"}
        checkpoint = {"name": request["checkpoint"], "seed": "-123", "dog": "original", "phase": "iron",
                      "dir": r"C:\qa\checkpoint", "earnedIronPickaxe": True, "hasWaterBucket": True,
                      "retainedBucketKit": True}
        with tempfile.TemporaryDirectory() as directory:
            broker = Path(directory) / "adviser.mjs"
            broker.touch()
            with patch.object(pool, "fleet_broker_path", return_value=broker), patch.object(pool, "save_ledger"), \
                    patch.object(pool, "spawn_windows_client", return_value={}) as spawn:
                self.assertIsNone(pool.launch_windows_fleet_canary(request, ledger, 29250,
                                                                  [{**checkpoint, "dog": "another"}]))
                self.assertIsNone(pool.launch_windows_fleet_canary(request, ledger, 29250,
                                                                  [{**checkpoint, "retainedBucketKit": False}]))
                self.assertIsNotNone(pool.launch_windows_fleet_canary(request, ledger, 29250, [checkpoint]))
                self.assertIsNone(pool.launch_windows_fleet_canary(request, ledger, 29251, [checkpoint]))
                spawn.assert_called_once_with(request["revision"], "fleet-hybrid", 29250, "-123",
                                              fleet_snapshot=request["sha256"],
                                              promoted_cp={**checkpoint, "milestone": "filled-bucket"})

    def test_failed_mac_archive_extract_releases_launch_slot_and_preserves_inputs(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive = root / "expedition-abcdef12.zip"
            archive.touch()
            (root / "mc-agent-mcp-test.jar").touch()
            with patch.multiple(pool, MAC_RUNTIME=root, MAC_POOL_ROOT=root, LOG_DIR=root), \
                    patch.object(pool.subprocess, "run", side_effect=subprocess.TimeoutExpired("unzip", 25)):
                with self.assertRaises(subprocess.TimeoutExpired):
                    pool.spawn_mac_client("abcdef12", "fleet-hybrid", 29520, 5, comparison_archive=archive)
            self.assertFalse((root / "mushroom-pool-abcdef12-client-29520.pending").exists())
            self.assertTrue(archive.is_file())
            self.assertEqual(len(list(root.glob("failed-unpack-mushroom-pool-abcdef12-client-29520-*"))), 1)

    def test_comparison_retries_before_advancing_after_a_setup_only_exit(self):
        revision, save = "abcdef12", "campaign-checkpoint-1234-56"
        key = f"{revision}:{save}"
        ledger = {"mac_campaign_comparisons": {key: {"hybrid": 29515}}}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            archive_root = root / "campaign-comparisons" / revision
            source = archive_root / save
            (source / "world").mkdir(parents=True)
            (source / "world/level.dat").touch()
            (source / "restore.json").write_text(json.dumps({
                "seed": 11, "campaign": {"stage": "expedition", "phase": "iron",
                "earnedIronPickaxe": True, "hasWaterBucket": True}}))
            (archive_root / f"expedition-{revision}.zip").touch()
            reports = root / f"mushroom-pool-{revision}-client-29515" / "build/playtest-reports"
            failed = reports / "expedition-survival.Failed"
            failed.mkdir(parents=True)
            (failed / "playtest.log").write_text("Verification | The native game test exited with code 1.")
            with patch.multiple(pool, MAC_RUNTIME=root, MAC_POOL_ROOT=root), patch.object(pool, "save_ledger"), \
                    patch.object(pool, "mac_runner_is_live", return_value=False), \
                    patch.object(pool, "is_local_port_listening", return_value=False), \
                    patch.object(pool, "spawn_mac_client", return_value={}) as spawn:
                request = {"revision": revision, "checkpoint": save}
                pool.launch_campaign_comparison(request, ledger, 29516)
                self.assertEqual(spawn.call_args.args[1:3], ("hybrid", 29515))
                (reports / "expedition-survival.Retry").mkdir()
                pool.launch_campaign_comparison(request, ledger, 29516)
                self.assertEqual(spawn.call_args.args[1:3], ("rules", 29516))

    def test_windows_vacancies_fill_the_side_quest_quota_before_campaigns(self):
        revision, digest = "a" * 40, "b" * 64
        plan = {"revision": revision, "sha256": digest, "slots": 4, "seed": 14723,
                "stages": ["feeding", "camp-return", "quarry-care", "quarry-wake", "quarry-iron"],
                "seeds": [14723, 14724]}
        win = {"free_gib": 20, "commit_headroom_gib": 24, "latest_revision": "20feb65",
               "active_count": 4, "starting_count": 0, "next_port": 28900,
               "side_quests": [{"playing": True}, {"playing": False}]}
        mac = {"avail_gib": 20, "memory_pressure": 1, "active_count": 2, "starting_count": 0,
               "latest_revision": "20feb65"}
        config = {"windows_target_active": 6, "windows_side_quests": plan}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger"), \
                    patch.object(pool, "inspect_and_reap_mac", return_value=mac), \
                    patch.object(pool, "inspect_and_reap_windows", return_value=win), \
                    patch.object(pool, "load_config", return_value=config), \
                    patch.object(pool, "refresh_windows_checkpoint"), \
                    patch.object(pool, "spawn_windows_client", return_value={}) as spawn, redirect_stdout(io.StringIO()):
                pool.main()
                self.assertEqual([entry.args[2] for entry in spawn.call_args_list], [28900, 28901])
                self.assertTrue(all(entry.kwargs["side_quests"] == plan for entry in spawn.call_args_list))
                spawn.reset_mock()
                win["side_quests"] = [{"playing": True}] * 4
                pool.main()
                self.assertEqual([entry.args[0] for entry in spawn.call_args_list], ["20feb65", "20feb65"])
                self.assertTrue(all("side_quests" not in entry.kwargs for entry in spawn.call_args_list))

    def test_benchmark_side_quest_drain_preserves_the_current_run(self):
        lanes = [{"port": 29159, "playing": True, "progress": {"elapsed_seconds": 90}},
                 {"port": 29160, "playing": True, "progress": {"elapsed_seconds": 60}}]
        with patch.object(pool.subprocess, "run") as remote:
            pool.drain_windows_side_quest_for_benchmark(lanes, 2)
            remote.assert_not_called()
            pool.drain_windows_side_quest_for_benchmark(lanes, 1)
            script = remote.call_args.kwargs["input"]
            self.assertIn("MushroomQA-Pool-29159", script)
            self.assertIn("stop-side-quests", script)
            self.assertNotIn("Stop-ScheduledTask", script)
            remote.reset_mock()
            pool.drain_windows_side_quest_for_benchmark([{**lanes[0], "draining": True}, lanes[1]], 1)
            remote.assert_not_called()

    def test_side_quest_rollout_waits_for_each_replacement_to_pass(self):
        plan = {"revision": "a" * 40, "slots": 2}
        older = [{"port": port, "progress": {"revision": "b" * 40, "passed": 12}}
                 for port in (29159, 29160)]
        with patch.object(pool.subprocess, "run") as remote:
            pool.advance_windows_side_quest_rotation(plan, older)
            self.assertIn("MushroomQA-Pool-29159", remote.call_args.kwargs["input"])
            remote.reset_mock()
            pool.advance_windows_side_quest_rotation(plan, [{**older[0], "draining": True}, older[1]])
            pool.advance_windows_side_quest_rotation(plan, older[1:])
            replacement = {"port": 29161, "progress": {"revision": plan["revision"], "passed": 0}}
            pool.advance_windows_side_quest_rotation(plan, [older[1], replacement])
            remote.assert_not_called()
            replacement["progress"]["passed"] = 1
            pool.advance_windows_side_quest_rotation(plan, [older[1], replacement])
            self.assertIn("MushroomQA-Pool-29160", remote.call_args.kwargs["input"])
            remote.reset_mock()
            replacement["progress"].update(passed=0, active_seconds=60)
            pool.advance_windows_side_quest_rotation({**plan, "adaptive_trips": True}, [older[1], replacement])
            self.assertIn("MushroomQA-Pool-29160", remote.call_args.kwargs["input"])

    def test_side_quest_yield_retries_the_same_campaign_before_counting_it(self):
        plan = {"revision": "a" * 40, "sha256": "b" * 64, "seed": 14723}
        campaign = {"worker": "expedition-20feb65-client-28900", "run": "run", "rank": 0}
        win = {"live_scheduled_ports": [28900], "side_quest_yieldable": [campaign]}
        ledger = {}
        with patch.object(pool, "save_ledger"), \
                patch.object(pool, "request_windows_campaign_yield", side_effect=[False, True]) as yield_run, \
                patch.object(pool.time, "time", side_effect=[0, 30, 121, 350]):
            for _ in range(4):
                pool.reserve_windows_side_quest_vacancy(plan, ledger, win, 1)
        self.assertEqual(len(yield_run.call_args_list), 2)
        self.assertEqual(yield_run.call_args_list[0], yield_run.call_args_list[1])
        self.assertTrue(ledger["windows_side_quest_yield"][campaign["worker"]]["acknowledged"])

    def test_warm_side_quest_workers_do_not_block_a_new_slot(self):
        plan = {"revision": "a" * 40, "sha256": "b" * 64, "slots": 4, "seed": 14723,
                "stages": ["feeding"], "seeds": [14723]}
        win = {"free_gib": 12, "commit_headroom_gib": 16, "latest_revision": "20feb65",
               "active_count": 2, "starting_count": 3, "next_port": 28900,
               "side_quests": [{"playing": False, "progress": {"passed": 1}}] * 3}
        cfg = {"windows_target_active": 6, "windows_max_starting": 3, "windows_side_quests": plan}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger"), \
                    patch.object(pool, "inspect_and_reap_mac", return_value={}), \
                    patch.object(pool, "inspect_and_reap_windows", return_value=win), \
                    patch.object(pool, "load_config", return_value=cfg), \
                    patch.object(pool, "refresh_windows_checkpoint"), \
                    patch.object(pool, "spawn_windows_client", return_value={}) as spawn, redirect_stdout(io.StringIO()):
                pool.main()
                spawn.assert_called_once_with("a" * 40, "rules", 28900, 14723,
                                              feeding_snapshot="b" * 64, managed_feeding=True, side_quests=plan)

    def test_a_managed_campaign_awaiting_recovery_keeps_its_slot(self):
        plan = {"revision": "a" * 40, "sha256": "b" * 64, "slots": 4, "seed": 14723,
                "stages": ["feeding"], "seeds": [14723]}
        win = {"free_gib": 12, "commit_headroom_gib": 16, "latest_revision": "20feb65",
               "active_count": 1, "starting_count": 4, "pool_held_count": 1,
               "side_quests": [{"playing": False, "progress": {"passed": 5}}] * 4}
        mac = {"avail_gib": 20, "memory_pressure": 1, "latest_revision": "20feb65",
               "active_count": 2, "external_active_count": 1, "starting_count": 0, "pool_held_count": 1}
        cfg = {"windows_target_active": 6, "windows_side_quests": plan}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger"), \
                    patch.object(pool, "inspect_and_reap_mac", return_value=mac), \
                    patch.object(pool, "inspect_and_reap_windows", return_value=win), \
                    patch.object(pool, "load_config", return_value=cfg), \
                    patch.object(pool, "refresh_windows_checkpoint"), \
                    patch.object(pool, "spawn_windows_client") as win_spawn, \
                    patch.object(pool, "spawn_mac_client") as mac_spawn, redirect_stdout(io.StringIO()):
                pool.main()
                win_spawn.assert_not_called()
                mac_spawn.assert_not_called()
                state = json.loads((root / "state").read_text())
                self.assertEqual(state["side_quest_allocation"]["in_flight"]["mac"], 2)

    def test_mac_supervisor_leaves_an_independent_native_replay_running(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            independent = root / "native-replay"
            report = independent / "build/playtest-reports/expedition-survival.old"
            report.mkdir(parents=True)
            status = report / "status"
            status.write_text("failed", encoding="utf-8")
            os.utime(status, (100, 100))
            cmd = (f"123 S /jdk/bin/java -Dmushroom.expedition.survivalTest=true "
                   f"-Dfabric.dli.config={independent}/.gradle/loom-cache/config KnotClient")
            with patch.multiple(pool, MAC_POOL_ROOT=root, MAC_RUNTIME=root / "runtime"), \
                    patch.object(pool, "mac_java_process_rows", return_value=[cmd]), \
                    patch.object(pool, "mac_available_memory_gib", return_value=(12, 1)), \
                    patch.object(pool.os, "kill") as kill:
                state = pool.inspect_and_reap_mac({})
            kill.assert_not_called()
            self.assertEqual(state["active_count"], 1)
            self.assertEqual(state["external_active_count"], 1)
            self.assertEqual(state["bench_active_count"], 0)
            self.assertEqual(state["reaped"], [])

    def test_mac_supervisor_counts_a_leased_benchmark_with_an_arbitrary_source_path(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "custom replay" / "source"
            source.mkdir(parents=True)
            encoded = str(source).replace(" ", "@@0020")
            cmd = (f"123 S /jdk/bin/java -Dmushroom.expedition.survivalTest=true "
                   f"-Dfabric.dli.config={encoded}/.gradle/loom-cache/config KnotClient")
            with patch.multiple(pool, MAC_POOL_ROOT=root, MAC_RUNTIME=root / "runtime"), \
                    patch.object(pool, "mac_java_process_rows", return_value=[cmd]), \
                    patch.object(pool, "mac_available_memory_gib", return_value=(12, 1)), \
                    (source / ".mushroom-bench-client.lock").open("a") as lease:
                pool.fcntl.flock(lease, pool.fcntl.LOCK_EX)
                active = pool.inspect_and_reap_mac({})
                self.assertEqual(active["active_count"], 1)
                self.assertEqual(active["bench_active_count"], 1)
                pool.fcntl.flock(lease, pool.fcntl.LOCK_UN)
                released = pool.inspect_and_reap_mac({})
                self.assertEqual(released["active_count"], 1)
                self.assertEqual(released["bench_active_count"], 0)

    def test_mac_runner_requires_a_live_expedition_process_in_the_worker_checkout(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "runner.pid").write_text("12345\n", encoding="utf-8")
            shell = "/bin/sh scripts/run-mushroom-java-survival.sh /tmp/agent.jar"
            node = "/Users/qa/QA Runtime/bin/node tools/playtest-harness/src/expedition-recovery.mjs /tmp/agent.jar"
            with patch.object(pool, "is_pid_alive", return_value=True), \
                    patch.object(pool.subprocess, "check_output") as output:
                output.return_value = "/usr/libexec/amfid\n"
                self.assertFalse(pool.mac_runner_is_live(root))
                output.assert_called_once()
                for command in (shell, node):
                    output.side_effect = [command + "\n", f"p12345\nfcwd\nn{root}\n"]
                    self.assertTrue(pool.mac_runner_is_live(root))
                output.side_effect = [node + "\n", "p12345\nfcwd\nn/tmp/other-worker\n"]
                self.assertFalse(pool.mac_runner_is_live(root))

    def test_fresh_workers_use_rules_and_distinct_seeds(self):
        revision = "efca917"
        mac = {"avail_gib": 20, "memory_pressure": 1, "latest_revision": revision,
               "active_count": 0, "starting_count": 0, "next_port": 29500}
        windows = {"free_gib": 20, "commit_headroom_gib": 20, "latest_revision": revision,
                   "active_count": 0, "starting_count": 0, "next_port": 28500}
        config = {"mac_target_active": 2, "windows_target_active": 2,
                  "windows_matched_trial": {"revision": revision, "seed": "456"}}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger"), \
                    patch.object(pool, "inspect_and_reap_mac", return_value=mac), \
                    patch.object(pool, "inspect_and_reap_windows", return_value=windows), \
                    patch.object(pool, "load_config", return_value=config), \
                    patch.object(pool, "get_openrouter_key", return_value="test-key", create=True), \
                    patch.object(pool, "spawn_mac_client", return_value={}) as mac_spawn, \
                    patch.object(pool, "spawn_windows_client", return_value={}) as windows_spawn, \
                    patch.object(pool, "refresh_windows_checkpoint"), redirect_stdout(io.StringIO()):
                pool.main()
            launches = windows_spawn.call_args_list + mac_spawn.call_args_list
            self.assertEqual(len(launches), 4)
            self.assertTrue(all(call.args[1] == "rules" for call in launches))
            self.assertEqual(len({call.args[3] for call in launches}), 4)

    def test_exhausted_lineage_uses_fresh_run_until_build_changes(self):
        checkpoint = {"dog": "original", "phase": "iron", "dir": "save", "mtime": 0}
        copy = {**checkpoint, "dir": "newer-copy", "mtime": 1}
        ledger = {}
        self.assertEqual(pool.select_frontier_checkpoint([checkpoint], ledger, 2, "a")[1], 0)
        self.assertEqual(pool.select_frontier_checkpoint([copy], ledger, 2, "a")[1], 1)
        self.assertEqual(pool.select_frontier_checkpoint([copy], ledger, 2, "a"), (None, 0))
        self.assertEqual(pool.select_frontier_checkpoint([copy], ledger, 2, "b")[1], 0)

    def test_selected_windows_seed_waits_for_capacity_and_runs_fresh_once(self):
        revision = "efca917"
        seed = "3661977732500149515"
        mac = {"avail_gib": 0, "memory_pressure": 2, "latest_revision": revision,
               "active_count": 0, "starting_count": 0, "next_port": 29500}
        windows = {"free_gib": 20, "commit_headroom_gib": 20, "latest_revision": revision,
                   "active_count": 1, "starting_count": 0, "next_port": 28500}
        config = {"windows_target_active": 1, "windows_priority_seed_once": {"revision": revision, "seed": seed}}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger"), \
                    patch.object(pool, "inspect_and_reap_mac", return_value=mac), \
                    patch.object(pool, "inspect_and_reap_windows", return_value=windows), \
                    patch.object(pool, "load_config", return_value=config), \
                    patch.object(pool, "spawn_windows_client", return_value={"port": 28500}) as spawn, \
                    patch.object(pool, "refresh_windows_checkpoint"), redirect_stdout(io.StringIO()):
                pool.main()
                spawn.assert_not_called()
                windows["active_count"] = 0
                pool.main()
                spawn.assert_called_once_with(revision, "rules", 28500, seed)
                windows["next_port"] += 1
                pool.main()
                self.assertEqual(spawn.call_count, 2)
                self.assertNotEqual(spawn.call_args.args[3], seed)

    def test_native_windows_feeding_uses_exact_snapshot_and_only_one_vacancy(self):
        revision = '1' * 40
        snapshot = 'a' * 64
        request = {"revision": revision, "seed": 14721, "sha256": snapshot}
        mac = {"avail_gib": 0, "memory_pressure": 2, "latest_revision": "abcdef1",
               "active_count": 0, "starting_count": 0, "next_port": 29500}
        windows = {"free_gib": 20, "commit_headroom_gib": 20, "latest_revision": "abcdef1",
                   "active_count": 1, "starting_count": 0, "next_port": 28500}
        config = {"windows_target_active": 1, "windows_native_feeding_once": request}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger"), \
                    patch.object(pool, "inspect_and_reap_mac", return_value=mac), \
                    patch.object(pool, "inspect_and_reap_windows", return_value=windows), \
                    patch.object(pool, "load_config", return_value=config), \
                    patch.object(pool, "spawn_windows_client", return_value={"port": 28500}) as spawn, \
                    patch.object(pool, "refresh_windows_checkpoint"), redirect_stdout(io.StringIO()):
                pool.main()
                spawn.assert_not_called()
                windows["active_count"] = 0
                pool.main()
                spawn.assert_called_once_with(revision, "rules", 28500, 14721, feeding_snapshot=snapshot)
                self.assertIsNone(pool.launch_windows_native_feeding(request, pool.load_ledger(), 28501))
                invalid = {**request, "sha256": "unexpected path"}
                self.assertIsNone(pool.launch_windows_native_feeding(invalid, {}, 28501))

    def test_managed_feeding_retries_the_owned_port_until_acknowledged(self):
        revision, digest = '1' * 40, 'a' * 64
        request = {'revision': revision, 'seed': 14721, 'sha256': digest}
        with tempfile.TemporaryDirectory() as directory:
            logs = Path(directory)
            ledger = {}
            with patch.object(pool, 'LOG_DIR', logs), patch.object(pool, 'save_ledger'), \
                    patch.object(pool, 'spawn_windows_client', return_value={'port': 28500}) as spawn, \
                    patch.object(pool.time, 'time', return_value=1000) as clock:
                pool.launch_windows_native_feeding(request, ledger, 28500, managed=True)
                self.assertIsNone(pool.launch_windows_native_feeding(request, ledger, 28501, managed=True))
                clock.return_value = 1121
                pool.launch_windows_native_feeding(request, ledger, 28501, managed=True)
                self.assertEqual([call.args[2] for call in spawn.call_args_list], [28500, 28500])
                (logs / f'win-28500-rules-staged-feeding-{revision}.log').write_text('MushroomQA-Pool-28500 submitted.')
                clock.return_value = 1242
                self.assertIsNone(pool.launch_windows_native_feeding(request, ledger, 28502, managed=True))
                self.assertEqual(spawn.call_count, 2)

    def test_waiting_managed_feeding_reserves_one_save_boundary_at_capacity(self):
        revision, digest = "1" * 40, "a" * 64
        request = {"revision": revision, "seed": 14721, "sha256": digest, "expires_at": 3000}
        windows = {
            "active_count": 2, "starting_count": 0, "free_gib": 12, "commit_headroom_gib": 40,
            "next_port": 28502, "latest_revision": "abcdef1",
            "yieldable_campaigns": [
                {"worker": "expedition-abcdef1-client-28500", "run": "expedition-survival.win-20261202-010000-aabbccdd"},
                {"worker": "expedition-abcdef1-client-28501", "run": "expedition-survival.win-20261202-010001-ddccbbaa"},
            ],
        }
        mac = {"avail_gib": 0, "memory_pressure": 2, "latest_revision": "abcdef1"}
        config = {"mac_target_active": 0, "windows_target_active": 2, "windows_max_launches_per_tick": 1}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "native-feeding-request.json").write_text(json.dumps(request))
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger", LOG_DIR=root), \
                    patch.object(pool, "inspect_and_reap_mac", return_value=mac), \
                    patch.object(pool, "inspect_and_reap_windows", return_value=windows), \
                    patch.object(pool, "load_config", return_value=config), \
                    patch.object(pool, "request_windows_campaign_yield", side_effect=[False, True], create=True) as ask, \
                    patch.object(pool, "spawn_windows_client", return_value={"port": 28502}) as spawn, \
                    patch.object(pool, "refresh_windows_checkpoint"), \
                    patch.object(pool.time, "time", return_value=1000) as clock, redirect_stdout(io.StringIO()):
                pool.main()
                pool.main()
                ask.assert_called_once()
                spawn.assert_not_called()
                windows["yieldable_campaigns"].pop(0)
                clock.return_value = 1121
                pool.main()
                self.assertEqual(ask.call_count, 2)
                self.assertEqual(ask.call_args_list[0], ask.call_args_list[1])
                windows["active_count"] = 1
                pool.main()
                spawn.assert_called_once_with(revision, "rules", 28502, 14721,
                                              feeding_snapshot=digest, managed_feeding=True)

    def test_completed_trial_keeps_one_vacancy_until_the_comparison_advances(self):
        revision, digest = "1" * 40, "a" * 64
        key = f"{revision}:14721:{digest}"
        request = {"revision": revision, "seed": 14721, "sha256": digest, "expires_at": 3000}
        windows = {
            "active_count": 1, "starting_count": 0, "free_gib": 12, "commit_headroom_gib": 40,
            "next_port": 28502, "latest_revision": "abcdef1", "live_scheduled_ports": [],
        }
        config = {"mac_target_active": 0, "windows_target_active": 2}
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            root = home / "dads-beast"
            root.mkdir()
            (root / "native-feeding-request.json").write_text(json.dumps(request))
            (root / "ledger").write_text(json.dumps({"windows_native_feeding": {key: {"port": 28501}}}))
            (root / f"win-28501-rules-staged-feeding-{revision}.log").write_text("MushroomQA-Pool-28501 submitted.")
            evaluation = home / "meta-supervisor/native-evaluations/comparison/evaluation.json"
            evaluation.parent.mkdir(parents=True)
            receipt = {"revision": revision, "archive_sha256": digest, "seed": 14721}
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger", LOG_DIR=root), \
                    patch.object(pool, "inspect_and_reap_mac", return_value={}), \
                    patch.object(pool, "inspect_and_reap_windows", return_value=windows), \
                    patch.object(pool, "load_config", return_value=config), \
                    patch.object(pool, "spawn_windows_client", return_value={"port": 28502}) as spawn, \
                    patch.object(pool, "refresh_windows_checkpoint"), \
                    patch.object(pool.time, "time", return_value=1000), redirect_stdout(io.StringIO()):
                evaluation.write_text(json.dumps({"state": "awaiting_windows", "windows_request": request}))
                pool.main()
                spawn.assert_not_called()
                evaluation.write_text(json.dumps({"state": "awaiting_windows", "windows_trials": {"baseline": receipt}}))
                pool.main()
                spawn.assert_not_called()
                self.assertFalse(pool.feeding_needs_reserved_slot(request, pool.load_ledger(), [28501]))
                evaluation.write_text(json.dumps({"state": "promoted", "windows_trials": {"guard": receipt}}))
                pool.main()
                spawn.assert_called_once()
                spawn.reset_mock()
                (evaluation.parent.parent / "java-feeding-release.json").write_text(json.dumps({
                    "active": revision, "job": str(evaluation.relative_to(home)),
                }))
                promoted = {"state": "promoted", "candidate": revision, "windows_trials": {"guard": receipt}}
                evaluation.write_text(json.dumps(promoted))
                pool.main()
                spawn.assert_not_called()
                evaluation.write_text(json.dumps({**promoted, "windows_monitor_count": 1}))
                pool.main()
                spawn.assert_called_once()

    def test_explicit_promotion_skip_only_applies_to_the_repeated_dog_and_milestone(self):
        shoreline = {"dog": "shore-dog", "phase": "iron", "hasWaterBucket": True, "earnedIronPickaxe": True,
                     "dir": "shore-save", "mtime": 5}
        other = {"dog": "second-dog", "phase": "iron", "earnedIronPickaxe": True,
                 "dir": "inland-save", "mtime": 6}
        advanced = {**shoreline, "phase": "portal-site", "dir": "verified-portal"}
        skip = {"shore-dog:filled-bucket"}
        first, _ = pool.select_frontier_checkpoint([shoreline, other], {}, 3, "new-build", excluded_keys=skip)
        self.assertEqual(first["dir"], "inland-save")
        second, _ = pool.select_frontier_checkpoint([shoreline, advanced, other], {}, 3, "new-build", excluded_keys=skip)
        self.assertEqual(second["dir"], "verified-portal")
        unrestricted, _ = pool.select_frontier_checkpoint([shoreline, other], {}, 3, "new-build")
        self.assertEqual(unrestricted["dir"], "shore-save")

    def test_mac_priority_checkpoint_required_identity_and_dispatches_once(self):
        requested = {"revision": "2116ec8", "name": "campaign-checkpoint-42-100"}
        old = {"name": requested["name"], "seed": "11", "dog": "original",
               "phase": "iron", "earnedIronPickaxe": True, "dir": "/tmp/iron"}
        newer = {**old, "name": "campaign-checkpoint-43-101", "hasWaterBucket": True}
        ledger = {}
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(pool, "HISTORY_PATH", Path(directory) / "ledger"), \
                patch.object(pool, "spawn_mac_client") as spawn:
            launch = {"port": 29502, "seed": "11"}
            spawn.return_value = launch
            self.assertIsNone(pool.launch_priority_checkpoint(
                requested, "7491792", [old, newer], ledger, 29500, host="mac"))
            self.assertIsNone(pool.launch_priority_checkpoint(
                requested, "2116ec8", [newer], ledger, 29501, host="mac"))
            self.assertEqual(pool.launch_priority_checkpoint(
                requested, "2116ec8", [old, newer], ledger, 29502, host="mac"),
                {**launch, "milestone": "iron-pickaxe"})
            self.assertIsNone(pool.launch_priority_checkpoint(
                requested, "2116ec8", [old, newer], pool.load_ledger(), 29503, host="mac"))
            spawn.assert_called_once_with("2116ec8", "rules", 29502, "11",
                                          promoted_cp={**old, "milestone": "iron-pickaxe"})

    def test_windows_timeout_still_refills_mac(self):
        mac = {"avail_gib": 10, "memory_pressure": 1, "latest_revision": "test",
               "active_count": 0, "starting_count": 0, "next_port": 29500}
        launch = {"host": "mac", "port": 29500}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger"), \
                    patch.object(pool, "inspect_and_reap_mac", return_value=mac), \
                    patch.object(pool, "inspect_and_reap_windows", side_effect=subprocess.TimeoutExpired("test", 1)), \
                    patch.object(pool, "load_config", return_value={"mac_target_active": 1}), \
                    patch.object(pool, "spawn_mac_client", return_value=launch) as mac_spawn, \
                    patch.object(pool, "spawn_windows_client") as windows_spawn, redirect_stdout(io.StringIO()):
                pool.main()
            mac_spawn.assert_called_once()
            windows_spawn.assert_not_called()
            state = json.loads((root / "state").read_text())
            self.assertEqual(state["windows"], {"inspection_error": "TimeoutExpired"})
            self.assertEqual(state["launched"], [launch])

    def test_mac_process_timeout_is_not_treated_as_an_empty_host(self):
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(pool, "MAC_POOL_ROOT", Path(directory)), \
                patch.object(pool.subprocess, "run", side_effect=subprocess.TimeoutExpired("process scan", 5)), \
                patch.object(pool.subprocess, "check_output", side_effect=subprocess.TimeoutExpired("process scan", 5)), \
                patch.object(pool, "mac_available_memory_gib", return_value=(12, 1)):
            self.assertEqual(pool.observe_host(pool.inspect_and_reap_mac, {}),
                             {"inspection_error": "TimeoutExpired"})

    def test_empty_mac_lane_refills_once_when_safe_capacity_returns(self):
        mac = {"avail_gib": 6.7, "memory_pressure": 2, "latest_revision": "test",
               "active_count": 0, "starting_count": 0, "next_port": 29686}
        launch = {"host": "mac", "port": 29686}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger"), \
                    patch.object(pool, "inspect_and_reap_mac", return_value=mac), \
                    patch.object(pool, "inspect_and_reap_windows", return_value={"inspection_error": "offline"}), \
                    patch.object(pool, "load_config", return_value={"mac_target_active": 1}), \
                    patch.object(pool, "spawn_mac_client", return_value=launch) as spawn, redirect_stdout(io.StringIO()):
                pool.main()
                mac["memory_pressure"] = 1
                pool.main()
                spawn.assert_not_called()
                mac["avail_gib"] = 8.5
                pool.main()
                self.assertEqual(json.loads((root / "state").read_text())["launched"], [launch])
                mac["starting_count"] = 1
                pool.main()
                spawn.assert_called_once()

    def test_adaptive_mac_lane_can_grow_past_one_worker_and_reserves_pending_starts(self):
        mac = {"avail_gib": 10, "memory_pressure": 1, "latest_revision": "test",
               "active_count": 2, "starting_count": 0, "next_port": 29686}
        launch = {"host": "mac", "port": 29686}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger"), \
                    patch.object(pool, "inspect_and_reap_mac", return_value=mac), \
                    patch.object(pool, "inspect_and_reap_windows", return_value={"inspection_error": "offline"}), \
                    patch.object(pool, "load_config", return_value={"mac_target_active": None}), \
                    patch.object(pool, "spawn_mac_client", return_value=launch) as spawn, redirect_stdout(io.StringIO()):
                pool.main()
                self.assertEqual(json.loads((root / "state").read_text())["launched"], [launch])
                mac["starting_count"] = 1
                pool.main()
                mac.update(starting_count=0, avail_gib=16, memory_pressure=2)
                pool.main()
                spawn.assert_called_once()

    def test_windows_spends_the_next_available_slot_on_the_requested_checkpoint(self):
        revision = "4d1b0ee"
        checkpoint = {"name": "campaign-checkpoint-42-100", "seed": "11", "dog": "original",
                      "phase": "iron", "earnedIronPickaxe": True, "hasWaterBucket": True, "dir": "saved-world"}
        windows = {"free_gib": 20, "commit_headroom_gib": 20, "latest_revision": revision,
                   "active_count": 0, "starting_count": 0, "next_port": 28500, "checkpoints": [checkpoint]}
        mac = {"avail_gib": 0, "memory_pressure": 3}
        request = {"revision": revision, "name": checkpoint["name"]}
        config = {"windows_target_active": 1, "ratchet_slots": 0, "windows_priority_checkpoint_once": request}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger"), \
                    patch.object(pool, "inspect_and_reap_mac", return_value=mac), \
                    patch.object(pool, "inspect_and_reap_windows", return_value=windows), \
                    patch.object(pool, "sync_frontier_across_machines", return_value=[]), \
                    patch.object(pool, "load_config", return_value=config), \
                    patch.object(pool, "spawn_windows_client", return_value={"port": 28500}) as spawn, \
                    patch.object(pool, "refresh_windows_checkpoint"), redirect_stdout(io.StringIO()):
                pool.main()
                spawn.assert_called_once_with(revision, "rules", 28500, "11",
                                              promoted_cp={**checkpoint, "milestone": "filled-bucket"})
                spawn.reset_mock()
                pool.main()
                self.assertNotIn("promoted_cp", spawn.call_args.kwargs)

    def test_portfolio_demotes_stalled_checkpoint_and_supports_mid_iron_tier(self):
        shoreline = {"dog": "shore-dog", "phase": "iron", "hasWaterBucket": True, "earnedIronPickaxe": True,
                     "dir": "shore-save", "mtime": 5}
        runner_up = {"dog": "second-dog", "phase": "iron", "earnedIronPickaxe": True,
                     "dir": "pickaxe-save", "mtime": 6}
        mid_iron = {"dog": "third-dog", "phase": "iron", "firstIronHome": True,
                    "dir": "iron-home-save", "mtime": 7}
        ledger = {}
        pool.record_checkpoint_memory(ledger, "shore-dog:filled-bucket",
                                      failed_zones=[[9, 63, 99], [11, 63, 100], [24, 63, 98]],
                                      non_advancing_runs=4)
        zones = pool.shared_failed_zones(ledger, "shore-dog:filled-bucket")
        self.assertEqual(zones, [[9, 63, 99], [24, 63, 98]])
        chosen_frontier, _ = pool.select_frontier_checkpoint([shoreline, runner_up, mid_iron], ledger, 3, "rev1",
                                                             tier="frontier")
        self.assertEqual(chosen_frontier["dir"], "pickaxe-save")
        chosen_mid, _ = pool.select_frontier_checkpoint([shoreline, runner_up, mid_iron], ledger, 3, "rev1",
                                                        tier="mid")
        self.assertEqual(chosen_mid["dir"], "iron-home-save")

    def test_iron_home_replay_cap_is_per_lineage_and_revision(self):
        checkpoint = {"dog": "original", "phase": "iron", "firstIronHome": True,
                      "dir": "iron-home-save", "mtime": 1}
        newer_save = {**checkpoint, "dir": "newer-iron-home-save", "mtime": 2}
        another_lineage = {**checkpoint, "dog": "other"}
        ledger = {}

        chosen, count = pool.select_frontier_checkpoint([checkpoint], ledger, 3, "rev1", tier="mid")
        self.assertEqual((chosen["dir"], count), ("iron-home-save", 0))
        chosen, count = pool.select_frontier_checkpoint([newer_save], ledger, 3, "rev1", tier="mid")
        self.assertEqual((chosen["dir"], count), ("newer-iron-home-save", 1))
        self.assertEqual(pool.select_frontier_checkpoint([newer_save], ledger, 3, "rev1", tier="mid"),
                         (None, 0))
        chosen, count = pool.select_frontier_checkpoint([newer_save, another_lineage], ledger, 3, "rev1",
                                                        tier="mid")
        self.assertEqual((chosen["dog"], count), ("other", 0))
        chosen, count = pool.select_frontier_checkpoint([newer_save], ledger, 3, "rev2", tier="mid")
        self.assertEqual((chosen["dir"], count), ("newer-iron-home-save", 0))

    def test_filled_bucket_stops_equivalent_restores_after_two_launches(self):
        checkpoint = {"dog": "same-dog", "phase": "iron", "hasWaterBucket": True,
                      "earnedIronPickaxe": True, "dir": "bucket-save", "mtime": 1}
        next_checkpoint = {**checkpoint, "dir": "newer-copy", "mtime": 2}
        independent = {**checkpoint, "dog": "second-dog", "dir": "another-route"}
        ledger = {}
        for index in range(2):
            choice, offset = pool.select_frontier_checkpoint([checkpoint], ledger, 3, "rev1", tier="frontier")
            self.assertEqual((choice["dir"], offset), ("bucket-save", index))
        self.assertEqual(pool.select_frontier_checkpoint([next_checkpoint], ledger, 3, "rev1", tier="any"),
                         (None, 0))
        choice, offset = pool.select_frontier_checkpoint([checkpoint, independent], ledger, 3, "rev1", tier="frontier")
        self.assertEqual((choice["dir"], offset), ("another-route", 0))
        choice, offset = pool.select_frontier_checkpoint([next_checkpoint], ledger, 3, "rev2", tier="frontier")
        self.assertEqual((choice["dir"], offset), ("newer-copy", 0))

    def test_refresh_windows_checkpoint_includes_quest_projection_script(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            beast = root / "beast"
            multiverse = root / "multiverse"
            beast.mkdir()
            multiverse.mkdir()
            (beast / "worker-report.ps1").write_text("Write-Output '{}'")
            (multiverse / "windows_quests.ps1").write_text("# windows-quest-marker")
            out_path = root / "windows-checkpoint.json"
            with patch.multiple(pool, BEAST_DIR=beast, MULTIVERSE_DIR=multiverse, WIN_CHECKPOINT=out_path), \
                    patch.object(pool.subprocess, "run") as ssh_run:
                ssh_run.return_value.stdout = '{"runs":[]}'
                pool.refresh_windows_checkpoint()
                sent_script = ssh_run.call_args.kwargs["input"]
                self.assertIn("$worker = & {", sent_script)
                self.assertIn("# windows-quest-marker", sent_script)

    def test_steady_state_turnover_refills_frontier_when_all_live_ratchets_are_mid_tier(self):
        revision = "e2170e8"
        frontier_cp = {"name": "cp-fb", "seed": "101", "dog": "fb-dog", "phase": "iron",
                       "earnedIronPickaxe": True, "hasWaterBucket": True, "dir": "fb-save", "mtime": 10}
        mid_cp = {"name": "cp-ih", "seed": "202", "dog": "ih-dog", "phase": "iron",
                  "firstIronHome": True, "dir": "ih-save", "mtime": 20}
        windows = {"free_gib": 16, "commit_headroom_gib": 20, "latest_revision": revision,
                   "active_count": 4, "starting_count": 0, "ratchet_live": 4, "frontier_live": 0,
                   "next_port": 28820, "checkpoints": [frontier_cp, mid_cp]}
        mac = {"avail_gib": 0, "memory_pressure": 4}
        config = {"windows_target_active": 6, "ratchet_slots": 5, "windows_max_launches_per_tick": 1}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock", STATE_PATH=root / "state",
                                HISTORY_PATH=root / "ledger"), \
                    patch.object(pool, "inspect_and_reap_mac", return_value=mac), \
                    patch.object(pool, "inspect_and_reap_windows", return_value=windows), \
                    patch.object(pool, "load_config", return_value=config), \
                    patch.object(pool, "spawn_windows_client", return_value={"port": 28820}) as spawn, \
                    patch.object(pool, "refresh_windows_checkpoint"), redirect_stdout(io.StringIO()):
                pool.main()
            spawn.assert_called_once()
            self.assertEqual(spawn.call_args.kwargs["promoted_cp"]["dir"], "fb-save")

    def test_harvest_rewind_memory_counts_non_advancing_runs_without_failed_zones_across_hosts(self):
        with tempfile.TemporaryDirectory() as directory:
            mac_pool = Path(directory)
            worker = mac_pool / "mushroom-pool-e2170e8-client-29550"
            cp_dir = worker / "build/playtest-reports/promoted-seed/campaign-checkpoint-1"
            cp_dir.mkdir(parents=True)
            (cp_dir / "restore.json").write_text(json.dumps({
                "dog": "mac-dog", "seed": "55",
                "campaign": {"stage": "expedition", "phase": "iron", "earnedIronPickaxe": True},
                "inventory": {"slots": [{"id": "minecraft:water_bucket", "count": 1}]},
            }))
            (cp_dir / "rewind-memory.json").write_text(json.dumps({"attempts": 2, "failedZones": []}))
            ledger = {}
            with patch.object(pool, "MAC_POOL_ROOT", mac_pool), \
                    patch.object(pool, "mac_runner_is_live", return_value=False):
                pool.harvest_mac_rewind_memory(ledger, "e2170e8")
            self.assertEqual(ledger["checkpoint_memory"]["mac-dog:filled-bucket"]["non_advancing_runs"], 1)

            win_outcomes = [{
                "worker_id": "expedition-e2170e8-client-28801",
                "dog": "win-dog",
                "milestone": "filled-bucket",
                "failed_zones": [[12, 64, -30]],
                "advanced": False,
                "finished": True,
            }]
            pool.harvest_windows_rewind_memory(ledger, win_outcomes)
            pool.harvest_windows_rewind_memory(ledger, win_outcomes)
            self.assertEqual(ledger["checkpoint_memory"]["win-dog:filled-bucket"]["non_advancing_runs"], 1)
            self.assertEqual(pool.shared_failed_zones(ledger, "win-dog:filled-bucket"), [[12, 64, -30]])

    def test_superseded_pickaxe_never_outranks_same_dogs_filled_bucket_and_offsets_do_not_overlap(self):
        older_pickaxe = {"dog": "lead-dog", "phase": "iron", "earnedIronPickaxe": True,
                         "dir": "old-pickaxe", "mtime": 1}
        current_bucket = {"dog": "lead-dog", "phase": "iron", "earnedIronPickaxe": True, "hasWaterBucket": True,
                          "dir": "lead-bucket", "mtime": 2}
        ledger = {}
        pool.record_checkpoint_memory(ledger, "lead-dog:filled-bucket", non_advancing_runs=11)
        chosen1, offset1 = pool.select_frontier_checkpoint([older_pickaxe, current_bucket], ledger, 3, "rev1",
                                                           tier="frontier")
        chosen2, offset2 = pool.select_frontier_checkpoint([older_pickaxe, current_bucket], ledger, 3, "rev1",
                                                           tier="frontier")
        self.assertEqual(chosen1["dir"], "lead-bucket")
        self.assertEqual(chosen2["dir"], "lead-bucket")
        self.assertEqual((offset1, offset2), (0, 1))

    def test_stalled_terrain_retires_across_hosts_builds_and_dog_ids(self):
        bucket = {"dog": "replacement", "seed": "55", "phase": "iron",
                  "earnedIronPickaxe": True, "hasWaterBucket": True, "dir": "bucket", "mtime": 10}
        other = {**bucket, "dog": "other", "seed": "56", "dir": "other", "mtime": 1}
        rows = [{"worker_id": f"windows-{i}", "dog": "original", "seed": "55",
                 "milestone": "filled-bucket", "finished": True, "advanced": False,
                 "gameplay_stalled": True} for i in range(5)]
        ledger = {}
        pool.harvest_windows_rewind_memory(ledger, rows)
        pool.harvest_windows_rewind_memory(ledger, rows)
        pool.harvest_windows_rewind_memory(ledger, [
            {**rows[0], "worker_id": "startup-crash", "gameplay_stalled": False},
            {**rows[0], "worker_id": "progress", "advanced": True},
        ])
        self.assertIsNotNone(pool.select_frontier_checkpoint([bucket], ledger, 3, "build-a")[0])
        pool.harvest_windows_rewind_memory(ledger, [{**rows[0], "worker_id": "windows-last"}])
        for tier in ("frontier", "any"):
            self.assertEqual(pool.select_frontier_checkpoint([bucket], ledger, 3, "build-b", tier=tier), (None, 0))
        earlier = {**bucket, "hasWaterBucket": False}
        self.assertEqual(pool.select_frontier_checkpoint([earlier], ledger, 3, "build-b"), (None, 0))
        choice, _ = pool.select_frontier_checkpoint([bucket, other], ledger, 3, "build-b")
        self.assertEqual(choice["dir"], "other")
        advanced = {**bucket, "phase": "portal-site"}
        self.assertEqual(pool.select_frontier_checkpoint([advanced], ledger, 3, "build-b")[0]["milestone"],
                         "portal-site")

    def test_completed_milestone_without_its_saved_kit_is_not_resumed_as_ready(self):
        stale = {"dog": "dog", "seed": "55", "phase": "iron", "earnedIronPickaxe": True,
                 "hasWaterBucket": True, "retainedBucketKit": False, "dir": "stale", "mtime": 10}
        usable = {**stale, "retainedBucketKit": True, "dir": "usable", "mtime": 1}
        self.assertEqual(pool.milestone_for_campaign(stale), "filled-bucket")
        self.assertEqual(pool.select_frontier_checkpoint([stale], {}, 3, "rev"), (None, 0))
        self.assertEqual(pool.select_frontier_checkpoint([stale, usable], {}, 3, "rev")[0]["dir"], "usable")

    def test_restore_tactic_index_does_not_reset_on_build_change(self):
        bucket = {"dog": "original", "seed": "55", "phase": "iron", "earnedIronPickaxe": True,
                  "hasWaterBucket": True, "dir": "bucket", "mtime": 10}
        ledger = {}
        self.assertEqual(pool.select_frontier_checkpoint([bucket], ledger, 3, "build-a")[1], 0)
        self.assertEqual(pool.select_frontier_checkpoint([bucket], ledger, 3, "build-b")[1], 1)

    def test_frontier_sync_candidates_include_unseen_lineages_at_equal_top_rank(self):
        mac = [{"name": "cp-a", "dog": "dog-a", "phase": "iron", "earnedIronPickaxe": True,
                "hasWaterBucket": True, "dir": "/mac/cp-a", "mtime": 10}]
        win = [
            {"name": "cp-a", "dog": "dog-a", "phase": "iron", "earnedIronPickaxe": True,
             "hasWaterBucket": True, "dir": "C:\\win\\cp-a", "mtime": 10},
            {"name": "cp-b", "dog": "dog-b", "phase": "iron", "earnedIronPickaxe": True,
             "hasWaterBucket": True, "dir": "C:\\win\\cp-b", "mtime": 20},
        ]
        win_to_mac, mac_to_win = pool.frontier_sync_candidates(win, mac)
        self.assertEqual([c["dog"] for c in win_to_mac], ["dog-b"])
        self.assertEqual(mac_to_win, [])


if __name__ == "__main__":
    unittest.main()
