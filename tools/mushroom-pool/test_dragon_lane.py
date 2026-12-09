import base64
import io
import json
import re
import tempfile
import unittest
import zipfile
from contextlib import ExitStack, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pool_supervisor as pool


MAC_PIN = "321abcd"
MAC_COMMIT = MAC_PIN.ljust(40, "a")
WINDOWS_PIN = "b" * 40
WINDOWS_DIGEST = "c" * 64
NEWEST_SNAPSHOT = "765abcd"


class DragonLaneTest(unittest.TestCase):
    def start_pool(self, root, config, mac, windows, stack):
        stack.enter_context(patch.multiple(pool, BEAST_DIR=root, LOCK_PATH=root / "lock",
                                          STATE_PATH=root / "state.json", HISTORY_PATH=root / "ledger.json",
                                          MAC_RUNTIME=root, QA_HOME=root))
        with zipfile.ZipFile(root / f"expedition-{MAC_PIN}.zip", "w") as snapshot:
            snapshot.comment = MAC_COMMIT.encode("ascii")
        stack.enter_context(patch.object(pool, "load_config", return_value=config))
        stack.enter_context(patch.object(pool, "inspect_and_reap_mac", return_value=mac))
        stack.enter_context(patch.object(pool, "inspect_and_reap_windows", return_value=windows))
        stack.enter_context(patch.object(pool, "refresh_windows_checkpoint"))
        stack.enter_context(patch.object(pool, "managed_feeding_request", return_value=None))
        stack.enter_context(patch.object(pool.mac_side_trips, "reconcile"))
        stack.enter_context(patch.object(pool.mac_side_trips, "plan", return_value=None))
        stack.enter_context(redirect_stdout(io.StringIO()))

    def test_first_claim_for_benchmark_then_fresh_rules_on_pinned_archives(self):
        checkpoint = {"name": "campaign-checkpoint-42-100", "seed": "11", "dog": "original", "phase": "iron",
                      "earnedIronPickaxe": True, "hasWaterBucket": True, "dir": "saved-world"}
        cfg = {
            "java_dragon_lane": True,
            "bench_slots": {"mac": 1, "windows": 3},
            "mac_target_active": 3, "windows_target_active": 6,
            "mac_max_launches_per_tick": 1, "windows_max_launches_per_tick": 1,
            "frontier_slots": "frozen", "mac_frontier_slots": "frozen",
            "ratchet_slots": "frozen", "mac_ratchet_slots": "frozen", "max_promotions_per_checkpoint": "frozen",
            "mac_campaign_comparison": {"revision": NEWEST_SNAPSHOT, "checkpoint": checkpoint["name"]},
            "mac_priority_checkpoint_once": {"revision": MAC_PIN, "name": checkpoint["name"]},
            "windows_priority_checkpoint_once": {"revision": WINDOWS_PIN, "name": checkpoint["name"]},
            "windows_priority_seed_once": {"revision": WINDOWS_PIN, "seed": "321"},
            "windows_fleet_canary": {"revision": "d" * 40, "sha256": "e" * 64, "seed": 412},
            "fleet_campaign_rollout": {
                "mac": {"enabled": True, "revision": MAC_PIN},
                "windows": {"enabled": True, "revision": WINDOWS_PIN, "sha256": WINDOWS_DIGEST},
            },
        }
        mac = {"avail_gib": 8.2, "memory_pressure": 1, "latest_revision": NEWEST_SNAPSHOT,
               "active_count": 0, "starting_count": 0, "next_port": 29686, "checkpoints": [checkpoint]}
        windows = {"free_gib": 13.3, "commit_headroom_gib": 22, "latest_revision": NEWEST_SNAPSHOT,
                   "active_count": 0, "starting_count": 0, "next_port": 28500, "checkpoints": [checkpoint]}
        with tempfile.TemporaryDirectory() as directory, ExitStack() as stack:
            root = Path(directory)
            self.start_pool(root, cfg, mac, windows, stack)
            old_ledger = {"promotions_by_revision": {MAC_PIN: {"original:filled-bucket": 2}},
                          "terrain_stalls": {"11:filled-bucket": list(range(9))}}
            (root / "ledger.json").write_text(json.dumps(old_ledger))
            disabled = [
                stack.enter_context(patch.object(pool, method, side_effect=AssertionError(method)))
                for method in ("harvest_mac_rewind_memory", "harvest_windows_rewind_memory",
                               "sync_frontier_across_machines", "launch_campaign_comparison",
                               "launch_priority_checkpoint", "launch_priority_windows_seed",
                               "select_frontier_checkpoint", "launch_windows_fleet_canary", "fleet_broker_path")
            ]
            mac_spawn = stack.enter_context(patch.object(pool, "spawn_mac_client", return_value={"host": "mac"}))
            win_spawn = stack.enter_context(patch.object(pool, "spawn_windows_client", return_value={"host": "windows"}))
            pool.main()
            first = json.loads((root / "state.json").read_text())
            self.assertEqual(first["bench_slots"], {"mac": 1, "windows": 3})
            self.assertEqual(first["java_dragon_lane"]["reserved_before_exploration"], first["bench_slots"])
            self.assertEqual(first["launched"], [])
            mac_spawn.assert_not_called()
            win_spawn.assert_not_called()

            mac.update(avail_gib=12, bench_active_count=1, active_count=1)
            windows.update(free_gib=13, bench_active_count=3)
            pool.main()
            blocked = json.loads((root / "state.json").read_text())
            self.assertEqual(blocked["launched"], [])
            self.assertEqual(set(blocked["campaign_gate_errors"]), {"mac", "windows"})
            for error in blocked["campaign_gate_errors"].values():
                self.assertIn("No benchmark PASS", error)
            gates = root / "bench" / "gates"
            gates.mkdir(parents=True)
            for host, revision in (("mac", MAC_COMMIT), ("windows", WINDOWS_PIN)):
                (gates / f"{revision}.json").write_text(json.dumps({
                    "version": 1, "candidate": revision, "base": "a" * 40, "host": host, "verdict": "PASS",
                }))
            below_ceiling = SimpleNamespace(f_blocks=100, f_bfree=16, f_bavail=16)
            at_ceiling = SimpleNamespace(f_blocks=100, f_bfree=15, f_bavail=15)
            with patch("mac_disk.os.statvfs", side_effect=[below_ceiling, at_ceiling]):
                pool.main()
            disk_blocked = json.loads((root / "state.json").read_text())
            self.assertIn("85%", disk_blocked["mac"]["disk_admission_error"])
            self.assertEqual(disk_blocked["launched"], [{"host": "windows"}])
            mac_spawn.assert_not_called()
            win_spawn.reset_mock()

            with patch("mac_disk.os.statvfs", return_value=below_ceiling):
                pool.main()
            second = json.loads((root / "state.json").read_text())
            self.assertEqual(second["java_dragon_lane"]["exploration_revision"],
                             {"mac": MAC_PIN, "windows": WINDOWS_PIN})
            self.assertEqual(second["java_dragon_lane"]["reserved_before_exploration"], {"mac": 0, "windows": 0})
            self.assertEqual(second["campaign_default"], {"mac": "rules", "windows": "rules"})
            self.assertEqual(second["retired_terrain_count"], 0)
            self.assertEqual(second["launched"], [{"host": "windows"}, {"host": "mac"}])
            self.assertEqual(mac_spawn.call_args.args[:3], (MAC_PIN, "rules", 29686))
            self.assertEqual(mac_spawn.call_args.kwargs, {})
            self.assertEqual(win_spawn.call_args.args[:3], (WINDOWS_PIN, "rules", 28500))
            self.assertEqual(win_spawn.call_args.kwargs,
                             {"fleet_snapshot": WINDOWS_DIGEST, "fleet_default": True})
            self.assertTrue(all(not call.called for call in disabled))
            ledger = json.loads((root / "ledger.json").read_text())
            self.assertEqual(ledger["promotions_by_revision"], old_ledger["promotions_by_revision"])
            self.assertEqual(ledger["terrain_stalls"], old_ledger["terrain_stalls"])

    def test_side_quests_keep_their_own_pin_when_exploration_is_unpinned(self):
        side = {"revision": WINDOWS_PIN, "sha256": WINDOWS_DIGEST,
                "seed": 14725, "seeds": [14725], "stages": ["feeding"], "slots": 1}
        cfg = {"java_dragon_lane": True, "bench_slots": {"windows": 1},
               "windows_target_active": 3, "windows_side_quests": side}
        mac = {"inspection_error": "offline"}
        windows = {"free_gib": 20, "commit_headroom_gib": 20, "latest_revision": NEWEST_SNAPSHOT,
                   "active_count": 0, "starting_count": 0, "next_port": 28500}
        with tempfile.TemporaryDirectory() as directory, ExitStack() as stack:
            root = Path(directory)
            self.start_pool(root, cfg, mac, windows, stack)
            mac_spawn = stack.enter_context(patch.object(pool, "spawn_mac_client"))
            win_spawn = stack.enter_context(patch.object(pool, "spawn_windows_client", return_value={"host": "windows"}))
            pool.main()
            state = json.loads((root / "state.json").read_text())
            self.assertEqual(state["java_dragon_lane"]["exploration_revision"], {"mac": None, "windows": None})
            self.assertEqual(state["side_quest_allocation"]["windows_target"], 1)
            mac_spawn.assert_not_called()
            win_spawn.assert_called_once_with(WINDOWS_PIN, "rules", 28500, 14725,
                                              feeding_snapshot=WINDOWS_DIGEST, managed_feeding=True, side_quests=side)

    def test_windows_rules_launch_verifies_archive_and_starts_no_adviser(self):
        with tempfile.TemporaryDirectory() as directory, ExitStack() as stack:
            stack.enter_context(patch.object(pool, "LOG_DIR", Path(directory)))
            stack.enter_context(patch.object(pool, "ssh_base_cmd", return_value=["ssh", "fixture-host"]))
            broker = stack.enter_context(patch.object(pool, "fleet_broker_path"))
            process = stack.enter_context(patch.object(pool.subprocess, "Popen"))
            launch = pool.spawn_windows_client(WINDOWS_PIN, "rules", 28500, 123,
                                               fleet_snapshot=WINDOWS_DIGEST, fleet_default=True)
            process.assert_called_once()
            broker.assert_not_called()
            submitted = process.return_value.stdin.write.call_args.args[0]
            registration = base64.b64decode(submitted).decode()
            payload = re.search(r"^\$script = \[Convert\]::FromBase64String\('([^']+)'\)", registration, re.MULTILINE)[1]
            worker = base64.b64decode(payload).decode()
            self.assertIn(f"expedition-{WINDOWS_PIN}-{WINDOWS_DIGEST}.zip", worker)
            self.assertIn(f".Hash -ne '{WINDOWS_DIGEST}'", worker)
            self.assertIn("-Stage 'expedition' -Policy 'rules'", worker)
            self.assertEqual(launch["snapshot_sha256"], WINDOWS_DIGEST)
