import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from audit import SCHEMA, bug_counts, connect, detail, identity, put, records
from datetime import datetime, timezone

from ingest import import_fix_receipts, import_mac_bedrock_reports, import_switch_reports, import_workers
from quests import describe, local_quest, store_quest, worker_quest
from telemetry import assisted_java_client, classify, last_gameplay, save, stationary_activity, switch_clients, windows_clients
from timeline_data import stamp, timeline_window

NOW = 1800000000
MAC = "Mac · Java"
SWITCH = "Switch · Bedrock"


class TimelineTest(unittest.TestCase):
    def test_supervisor_reason_is_visible_only_for_fresh_live_lanes(self):
        with TemporaryDirectory() as directory, connect(":memory:") as db, \
                patch("timeline_data.time.time", return_value=NOW), patch("timeline_data.QA_HOME", Path(directory)):
            db.executescript(SCHEMA)
            status = Path(directory) / "meta-supervisor/status.json"
            status.parent.mkdir()
            lanes = {"Mac · Bedrock": {"state": "unmanaged", "reason": "No native driver"}}
            def mac(result):
                return next(lane for lane in result["lanes"] if lane["platform"] == "Mac · Bedrock")
            status.write_text(json.dumps({"observed_at": stamp(NOW), "lanes": lanes}))
            self.assertEqual(mac(timeline_window(db))["supervision"], lanes["Mac · Bedrock"])
            self.assertNotIn("supervision", mac(timeline_window(db, focus=NOW - 10)))
            status.write_text(json.dumps({"observed_at": stamp(NOW - 151), "lanes": lanes}))
            self.assertNotIn("supervision", mac(timeline_window(db)))

    def test_main_quest_distinguishes_restored_position_and_advancement(self):
        restored = {"stage":"expedition","phase":"iron","earnedIronPickaxe":True}
        saved = {**restored, "hasWaterBucket":True}
        quest = describe({"stage":"expedition","mode":"restore"}, restored=restored, saved=[saved])
        self.assertEqual((quest["start"],quest["index"],quest["advanced"]), (4,5,1))
        self.assertGreater(quest["percent"], 0)
        self.assertLess(quest["percent"], 100)
        side = describe({"stage":"expedition","mode":"restore","drill":"recovery"},
                        "[2026-11-30T19:00:00Z] Objective | Verify recovery from player death.",
                        restored=restored, saved=[saved])
        self.assertEqual(side, {"kind":"side","objective":"Verify recovery from player death."})

    def test_quest_hover_projection_uses_the_requested_time(self):
        with connect(":memory:") as db, patch("timeline_data.time.time", return_value=NOW):
            db.executescript(SCHEMA)
            started = NOW-400
            save(db,MAC,NOW-65,{"run":(started,"active","Movement")},True)
            save(db,MAC,NOW-10,{"run":(started,"active","Movement")},True)
            earlier = describe({"stage":"expedition","mode":"fresh"})
            later = describe({"stage":"expedition","mode":"fresh"},
                             saved=[{"stage":"expedition","phase":"portal-site"}])
            store_quest(db,MAC,"run",NOW-65,earlier)
            store_quest(db,MAC,"run",NOW-10,later)
            self.assertEqual(timeline_window(db,focus=NOW-50)["lanes"][0]["runs"][0]["quest"],earlier)
            self.assertEqual(timeline_window(db)["lanes"][0]["runs"][0]["quest"],later)

    def test_verified_fix_counts_are_distinct_across_platforms(self):
        with connect(":memory:") as db:
            db.executescript(SCHEMA)
            for platform in (MAC,"Windows · Java"):
                put(db,identity("fix",platform),"bugfix",stamp(NOW),platform,"Verified recovery",
                    meta={"fix_id":"recovery"})
            counts=bug_counts(db)
            self.assertEqual(counts["total"],1)
            self.assertEqual(counts["by_type"]["Java"],1)
            self.assertEqual(counts["by_type"]["Mac"],1)
            self.assertEqual(counts["by_type"]["PC"],1)
            self.assertEqual(counts["by_type"]["Switch"],0)
            listing = records(db, kind="bugfix", q="recovery")
            self.assertEqual(listing["total"], 1)
            self.assertEqual(set(listing["items"][0]["meta"]["evidence"]), {MAC,"Windows · Java"})
            self.assertEqual(records(db, kind="bugfix", platform="Windows · Java")["total"], 1)

    def test_followup_fix_receipt_adds_platform_evidence_once(self):
        with connect(":memory:") as db:
            db.executescript(SCHEMA)
            fix = {"key":"cross-platform","title":"Recall succeeds","body":"The failing case passed with the patch.",
                   "area":"Game and pack","verification":"Staged game test","platforms":[MAC]}
            for platform in (MAC,"Windows · Java",MAC):
                receipt = dict(fix,platforms=[platform])
                link = "https://github.com/alicon/minecraft-mods/issues/158#" + platform
                import_fix_receipts(db, {"body":"before and after results\n```multiverse-fix\n"
                                         + json.dumps(receipt) + "\n```\nfollow-up", "createdAt":stamp(NOW),"url":link})
            counts = bug_counts(db)
            self.assertEqual((counts["total"],counts["by_area"]["Game and pack"]), (1,1))
            window = records(db,kind="bugfix",platform="Windows · Java")["items"]
            self.assertEqual(len(detail(db,window[0]["id"])["meta"]["evidence"]), 2)

    def test_windows_archive_uses_stage_when_reported(self):
        row = {"campaign_mode":"restore","controller":"[2026-11-30T19:00:00Z] Run | Started. Stage expedition, policy rules.",
               "latest":["[2026-11-30T19:00:00Z] Objective | Scout a portal approach."]}
        quest = worker_quest(row)
        self.assertEqual((quest["kind"],quest["objective"],quest["percent"]), ("main","Scout a portal approach.",None))
        self.assertEqual(worker_quest({"campaign_mode":"restore"})["kind"],"unknown")

    @patch("telemetry.urllib.request.build_opener")
    @patch("telemetry.switch_rig_locked", return_value=True)
    @patch("telemetry.switch_session")
    def test_switch_uses_recent_console_observations_and_separates_rig_use(self, session, _locked, _opener):
        _opener.side_effect = OSError
        for observation, age, expected in (
            ("joining",0,"starting"),("in_game",10,"in_game"),("play",5,"active"),
            ("dead",5,"blocked"),("joining",121,"rig_in_use"),
        ):
            session.return_value = {"run":"fresh-switch-test","scenario":"Fresh Normal Survival",
                                    "observation":observation,"observed_at":NOW-age}
            runs, complete = switch_clients(NOW)
            self.assertTrue(complete)
            self.assertEqual(runs["fresh-switch-test"][1],expected)
            self.assertEqual(runs["fresh-switch-test"][3],{"kind":"side","objective":"Fresh Normal Survival"})
        session.return_value = None
        runs, _ = switch_clients(NOW)
        self.assertEqual(runs["switch-controller"][1],"rig_in_use")

    @patch("telemetry.urllib.request.build_opener", side_effect=OSError)
    @patch("telemetry.switch_rig_locked", return_value=True)
    @patch("telemetry.switch_session")
    def test_managed_switch_reports_controller_reassignment_as_startup(self, session, _locked, _opener):
        session.return_value = {"run":"supervised-causeway-20261202T013630567484Z",
                                "observation":"controller","observed_at":NOW - 3}
        runs, _ = switch_clients(NOW)
        self.assertEqual(next(iter(runs.values()))[1:3], ("starting", "Assigning the Switch controller"))
        session.return_value["run"] = "manual-switch-test"
        runs, _ = switch_clients(NOW)
        self.assertEqual(next(iter(runs.values()))[1], "blocked")

    @patch("telemetry.read", return_value='{"status":"failed", "scenario":"Prior Switch test"}')
    @patch("telemetry.switch_rig_locked", return_value=False)
    @patch("telemetry.urllib.request.build_opener")
    def test_switch_finished_failure_does_not_create_a_live_run(self, opener, _lock, _read):
        response = opener.return_value.open.return_value.__enter__.return_value
        response.read.return_value = '{"wifi_connected":true, "controller_client_connected":false}'
        self.assertEqual(switch_clients(NOW), ({}, True))

    @patch("telemetry.read_json")
    def test_assisted_session_requires_its_live_java_profile(self, read_json):
        read_json.return_value = {"profile":"/tmp/assisted/profile", "run":"nether-resume",
                                  "observed_at":stamp(NOW-5), "verified_phase":"nether",
                                  "observation":"Same dog reopened in the Nether"}
        wrong = "S /jdk/bin/java --gameDir /tmp/assisted/profile-other"
        right = "S /jdk/bin/java --gameDir /tmp/assisted/profile --width 900"
        self.assertEqual(assisted_java_client([wrong],NOW), {})
        attempt = assisted_java_client([right],NOW)["nether-resume"]
        self.assertEqual(attempt[:3],(NOW-5,"assisted","Same dog reopened in the Nether"))
        self.assertEqual((attempt[3]["mode"],attempt[3]["index"]),("assisted",7))
        paused = assisted_java_client(["T" + right[1:]],NOW)["nether-resume"]
        self.assertEqual(paused[:3],(NOW-5,"held","Assisted client paused"))

    def test_switch_archive_reports_objective_without_reusing_the_live_rig_id(self):
        with TemporaryDirectory() as directory, connect(":memory:") as db:
            db.executescript(SCHEMA)
            report_dir = Path(directory)/"switch-survival-20261130T193000Z"
            report_dir.mkdir()
            (report_dir/"report.json").write_text(json.dumps({
                "platform":"Nintendo Switch", "world":"Test World", "scenario":"Fresh Survival", "status":"ended",
                "steps":[{"name":"player-died"}],
            }))
            with patch("ingest.SWITCH",Path(directory)):
                import_switch_reports(db)
            run = detail(db, identity("run",report_dir.name))
            self.assertEqual(run["quest"],{"kind":"side","objective":"Fresh Survival"})
            self.assertIn("death screen",run["body"])
            report_path = report_dir/"report.json"
            report = json.loads(report_path.read_text())
            report_path.write_text(json.dumps(dict(report,status="running")))
            (report_dir/"crafting-result.json").write_text(json.dumps({
                "platform":"Nintendo Switch", "world":"Test World", "status":"passed",
                "reason":"The player respawned and crafted a table.",
            }))
            with patch("ingest.SWITCH",Path(directory)):
                import_switch_reports(db)
            run = detail(db,identity("run",report_dir.name))
            self.assertIn("crafted a table",run["body"])
            self.assertEqual(run["meta"]["status"],"passed")
            retreat = report_dir/"retreat-result.json"
            retreat.write_text(json.dumps({
                "platform":"Nintendo Switch", "world":"Test World", "status":"passed",
                "scenario":"Retreat and save", "reason":"The player retreated and saved.",
            }))
            later = (report_dir/"crafting-result.json").stat().st_mtime + 1
            os.utime(retreat,(later,later))
            with patch("ingest.SWITCH",Path(directory)):
                import_switch_reports(db)
            run = detail(db,identity("run",report_dir.name))
            self.assertIn("retreated and saved",run["body"])
            self.assertEqual(len([event for event in run["timeline"] if event["kind"]=="evidence"]),2)

    def test_current_and_historical_views(self):
        with connect(":memory:") as db, patch("timeline_data.time.time", return_value=NOW):
            db.executescript(SCHEMA)
            start = NOW - 1200
            save(db, MAC, NOW - 300, {
                "ended": (start, "active", "Movement"),
                "unconfirmed": (start, "active", "Movement"),
            }, True)
            save(db, MAC, NOW - 65, {"ended": (start, "active", "Movement")}, False)
            save(db, MAC, NOW - 40, {
                "playing": (start, "active", "Movement"),
                "waiting": (start, "stalled", "No movement"),
            }, False)
            # Successfully observe the old client leave but not the unsampled one.
            db.execute("INSERT INTO activity VALUES (?,?,?,?,?,?)",
                       (MAC, "ended", NOW - 39, start, "ended", "Process exited"))
            shot = identity("capture")
            put(db, shot, "screenshot", stamp(NOW - 300), SWITCH, "Switch capture",
                run_id="switch-local-survival", image="capture.png")

            live = timeline_window(db)
            self.assertEqual({r["run_id"]: r["state"] for r in live["lanes"][0]["runs"]},
                             {"playing": "active", "waiting": "no_progress"})
            historic = timeline_window(db, focus=NOW - 40)
            self.assertIn("ended", [r["run_id"] for r in historic["lanes"][0]["runs"]])
            switch = historic["lanes"][-1]
            self.assertTrue(switch["single"])
            self.assertIsNone(switch["observed"])
            self.assertEqual(switch["captures"][0]["id"], shot)
            self.assertEqual(switch["captures"][0]["at"], stamp(NOW - 300))
            self.assertEqual(db.execute("SELECT run_id FROM records WHERE id=?",
                                        (identity("run", "playing"),)).fetchone()[0], "playing")

    def test_fresh_activity_does_not_override_an_explicit_hold(self):
        self.assertEqual(classify("held", NOW, NOW)[0], "held")
        self.assertEqual(classify("running", NOW - 60, NOW)[0], "active")
        self.assertEqual(classify("running", NOW - 121, NOW, trace_age=0)[0], "no_progress")
        self.assertEqual(classify("running", 0, NOW)[0], "no_progress")
        self.assertEqual(classify("running", 0, NOW, trace_age=299)[0], "no_progress")
        self.assertEqual(classify("running", 0, NOW, trace_age=300)[0], "attention")

    def test_stationary_heartbeat_is_not_gameplay(self):
        def observation(at, x):
            return {"at": at, "action": "observe", "ok": True,
                    "observation": {"inWorld": True, "position": {"x": x, "y": 64, "z": 0}}}

        first = observation(NOW - 60, 4.1)
        self.assertEqual(last_gameplay([], [first, observation(NOW, 4.3)]), 0)
        self.assertEqual(last_gameplay([], [first, observation(NOW, 5.1)]), NOW)

    def test_stationary_reason_requires_fresh_evidence_and_yields_to_later_gameplay(self):
        record = {"action": "stationary_activity", "activity": "smelting", "ok": True, "at": NOW - 3}
        activity = stationary_activity([record], NOW)
        self.assertEqual(classify("ready", NOW - 4, NOW, stationary=activity), ("stationary", "Smelting iron"))
        self.assertEqual(classify("ready", NOW - 2, NOW, stationary=activity)[0], "active")
        self.assertIsNone(stationary_activity([record], NOW + 15))

    def test_daylight_wait_requires_an_advancing_clock(self):
        record = {"action": "stationary_activity", "activity": "daylight", "ok": True,
                  "at": NOW - 3, "gameTime": 18000}
        self.assertIsNone(stationary_activity([record, {**record, "at": NOW}], NOW))
        self.assertEqual(stationary_activity([record, {**record, "at": NOW, "gameTime": 18030}], NOW),
                         (NOW, "Waiting for daylight"))

    def test_sleeping_ends_when_the_bed_screen_closes(self):
        sleep = {"action": "observe", "at": NOW - 2, "ok": True,
                 "observation": {"inWorld": True, "screen": "InBedChatScreen"}}
        self.assertEqual(stationary_activity([sleep], NOW), (NOW - 2, "Sleeping in a bed"))
        self.assertIsNone(stationary_activity([sleep, {**sleep, "at": NOW, "observation": {"inWorld": True}}], NOW))

    def test_sustained_no_progress_escalates_without_treating_sample_gaps_as_evidence(self):
        with connect(":memory:") as db, patch("timeline_data.time.time", return_value=NOW):
            db.executescript(SCHEMA)
            for age in range(315, 0, -45):
                sample = {"quiet": (NOW - 360, "no_progress", "No movement")}
                if age in {315, 45}:
                    sample["gap"] = sample["quiet"]
                save(db, MAC, NOW - age, sample, False)
            save(db, MAC, NOW, {run: (NOW - 360, "no_progress", "No movement")
                                for run in ("quiet", "gap")}, True)
            states = {run["run_id"]: run["state"] for run in timeline_window(db)["lanes"][0]["runs"]}
            self.assertEqual(states, {"quiet": "attention", "gap": "no_progress"})

    @patch("telemetry.subprocess.run")
    @patch("telemetry.Path.read_text", return_value="")
    def test_windows_start_requires_a_live_worker(self, _report_script, remote):
        remote.return_value.stdout = json.dumps({"runs": [
            {"run": "slow-start", "status": "starting", "worker_running": True,
             "bridge_listening": False, "report_age_seconds": 800},
            {"run": "dead-start", "status": "starting", "worker_running": False,
             "bridge_listening": False, "report_age_seconds": 30},
            {"run": "rewind", "status": "resuming", "worker_running": True,
             "bridge_listening": False, "report_age_seconds": 40},
            {"run": "mining", "status": "ready", "bridge_listening": True, "action_age_seconds": 2,
             "timeline_actions": [{"at": NOW - 2, "action": "break_block", "ok": True,
                                   "observation": {"broken": True}}]},
        ]})
        runs, complete = windows_clients(NOW)
        self.assertTrue(complete)
        self.assertEqual({run: data[1] for run, data in runs.items()},
                         {"slow-start": "starting", "rewind": "starting", "mining": "active"})

    def test_local_quest_reads_inventory_slots_for_iron_pickaxe_and_filled_bucket(self):
        with TemporaryDirectory() as directory:
            report = Path(directory) / "expedition-survival.bucket"
            cp = report / "campaign-checkpoint-1796079192902-56035"
            (cp / "world").mkdir(parents=True)
            (cp / "world" / "level.dat").write_text("world")
            (report / "campaign-launch").write_text("mode=restore\nstage=expedition\n")
            (report / "restored-checkpoint.json").write_text(json.dumps({
                "campaign": {"stage": "expedition", "phase": "iron", "firstIronHome": True, "earnedIronPickaxe": True},
            }))
            (cp / "restore.json").write_text(json.dumps({
                "campaign": {"stage": "expedition", "phase": "iron", "firstIronHome": True},
                "inventory": {"slots": [{"id": "minecraft:iron_pickaxe", "count": 1},
                                        {"id": "minecraft:water_bucket", "count": 1}]},
            }))
            quest = local_quest(report, "[2026-11-30T19:00:00Z] Objective | Scout a dry Nether portal approach with Mushroom.", "ready")
            self.assertEqual((quest["start"], quest["index"], quest["advanced"]), (4, 5, 1))

    def test_import_workers_preserves_policy_and_updates_quest_milestone(self):
        with TemporaryDirectory() as directory, connect(":memory:") as db:
            db.executescript(SCHEMA)
            review_dir = Path(directory)
            store_quest(db, "Windows · Java", "win-run", NOW - 60,
                        {"kind": "main", "objective": "Reach the End and return with Mushroom",
                         "start": None, "index": None, "mode": "restore", "percent": None, "advanced": None})
            (review_dir / "windows-checkpoint.json").write_text(json.dumps({
                "observed_at_utc": stamp(NOW),
                "runs": [{
                    "run": "win-run",
                    "status": "ready",
                    "campaign_mode": "restore",
                    "rewind_reason": "gameplay-stall",
                    "restored_checkpoint_verified": True,
                    "checkpoints": 1,
                    "revision": "4e96dd3",
                    "action_age_seconds": 2,
                    "controller": "[2026-11-30T19:00:00Z] Run | Started the Survival controller. Stage expedition, policy jev.",
                    "latest": ["[2026-11-30T19:05:00Z] Objective | Scout a dry Nether portal approach with Mushroom."],
                    "quest_source": {
                        "launch": {"mode": "restore", "stage": "expedition"},
                        "restored": {"stage": "expedition", "phase": "iron", "earnedIronPickaxe": True},
                        "saved": [{"stage": "expedition", "phase": "iron", "earnedIronPickaxe": True, "hasWaterBucket": True}],
                    },
                }],
            }))
            with patch("ingest.REVIEW", review_dir), patch("ingest.SWITCH", review_dir / "no-switch"):
                import_workers(db)
            listed = records(db, kind="run", platform="Windows · Java")["items"][0]
            self.assertEqual(listed["meta"]["policy"], "jev")
            self.assertEqual(listed["meta"]["started"], "2026-11-30T19:00:00+00:00")
            self.assertNotIn("gameplay-stall", listed["body"])
            self.assertEqual(listed["display_title"], "Windows · Java · Restored survival expedition")
            self.assertEqual((listed["quest"]["start"], listed["quest"]["index"], listed["quest"]["advanced"]), (4, 5, 1))

    @patch("telemetry.urllib.request.build_opener")
    @patch("telemetry.switch_rig_locked", return_value=True)
    @patch("telemetry.switch_session")
    def test_switch_campaign_progress_projects_main_quest_milestone(self, session, _locked, _opener):
        _opener.side_effect = OSError
        session.return_value = {
            "run": "switch-ratchet-iron",
            "scenario": "Scout a dry Nether portal approach with Mushroom",
            "observation": "play",
            "observed_at": NOW - 5,
            "campaign_progress": {
                "mode": "restore",
                "restored": {"stage": "expedition", "phase": "iron", "earnedIronPickaxe": True},
                "saved": [{"stage": "expedition", "phase": "portal-site"}],
            },
        }
        runs, complete = switch_clients(NOW)
        self.assertTrue(complete)
        quest = runs["switch-ratchet-iron"][3]
        self.assertEqual((quest["kind"], quest["start"], quest["index"], quest["advanced"]), ("main", 4, 6, 2))

    def test_mac_bedrock_requires_an_open_world_to_show_in_game(self):
        from telemetry import mac_bedrock_clients
        with TemporaryDirectory() as folder:
            world = Path(folder) / "minecraftWorlds" / "qa"
            (world / "db").mkdir(parents=True)
            (world / "levelname.txt").write_text("Disposable world")
            with patch("telemetry.mac_bedrock_processes", return_value=[(123, "S")]), \
                    patch("telemetry.subprocess.run") as lsof:
                lsof.return_value.stdout = f"p123\nn{world}/db/LOCK\n"
                live, complete = mac_bedrock_clients(NOW)
                self.assertTrue(complete)
                self.assertEqual(live["mac-bedrock-client-123"][1], "in_game")
                self.assertIn("Disposable world", live["mac-bedrock-client-123"][2])
                lsof.return_value.stdout = "p123\n"
                closed, _ = mac_bedrock_clients(NOW)
                self.assertEqual(closed["mac-bedrock-client-123"][1], "held")

    def test_managed_mac_bedrock_credits_only_its_exact_open_save(self):
        from telemetry import mac_bedrock_clients
        with TemporaryDirectory() as folder:
            root = Path(folder)
            world = root / "minecraftWorlds" / "qa"
            (world / "db").mkdir(parents=True)
            (world / "levelname.txt").write_text("Disposable world")
            status = {"status": "playing", "observed_at": datetime.fromtimestamp(NOW, timezone.utc).isoformat(),
                      "run": "mac-bedrock-case", "pid": 123, "world": str(world), "reason": "HUD verified"}
            with patch("telemetry.mac_bedrock_processes", return_value=[(123, "S")]), \
                    patch("telemetry.read_json", return_value=status), patch("telemetry.subprocess.run") as lsof:
                lsof.return_value.stdout = f"p123\nn{world}/db/LOCK\n"
                self.assertEqual(mac_bedrock_clients(NOW)[0]["mac-bedrock-case"][1], "in_game")
                self.assertNotIn("mac-bedrock-case", mac_bedrock_clients(NOW + 121)[0])
                status["world"] = str(world.with_name("another-world"))
                self.assertNotIn("mac-bedrock-case", mac_bedrock_clients(NOW)[0])

    def test_mac_bedrock_permission_block_is_not_an_idle_hold(self):
        from telemetry import mac_bedrock_clients

        report = {"status": "blocked", "reason": "Enable Accessibility", "observed_at": stamp(NOW)}
        with patch("telemetry.read_json", return_value=report), \
                patch("telemetry.mac_bedrock_processes", return_value=[(123, "S")]), \
                patch("telemetry.subprocess.run") as files:
            files.return_value.stdout = ""
            runs, _ = mac_bedrock_clients(NOW)
            self.assertEqual(runs["mac-bedrock-client-123"][1:3], ("blocked", "Enable Accessibility"))
            stale, _ = mac_bedrock_clients(NOW + 121)
            self.assertEqual(stale["mac-bedrock-client-123"][1], "held")

    def test_mac_bedrock_receipt_is_imported_once_under_its_run(self):
        from audit import connect
        with TemporaryDirectory() as folder:
            root = Path(folder)
            name = "mac-bedrock-20261201T230559000000Z"
            run = root / "mac-bedrock/evidence" / name
            run.mkdir(parents=True)
            (run / "mac-bedrock-result.json").write_text(json.dumps({
                "run": name, "status": "passed", "reason": "Saved position verified", "scenario": "Reopen"}))
            with patch("ingest.QA", root), connect(str(root / "local.sqlite3")) as db:
                db.executescript(SCHEMA)
                import_mac_bedrock_reports(db)
                import_mac_bedrock_reports(db)
                rows = db.execute("SELECT kind,platform,body FROM records WHERE run_id=? ORDER BY kind", (name,)).fetchall()
                self.assertEqual([(r[0], r[1]) for r in rows], [("evidence", "Mac · Bedrock"), ("run", "Mac · Bedrock")])
                self.assertIn("Saved position verified", rows[0][2])

    def test_dashboard_health_reconciles_live_rows_and_detects_stale_imports(self):
        from audit import connect
        from health import dashboard_health
        from timeline_data import PLATFORMS, SAMPLE_TTL
        with TemporaryDirectory() as directory:
            path = Path(directory) / "qa.sqlite3"
            with connect(str(path)) as db:
                db.executescript(SCHEMA)
                db.executemany("INSERT INTO metadata VALUES (?,?)",
                               [(f"telemetry:{platform}", str(NOW)) for platform in PLATFORMS])
                db.execute("INSERT INTO metadata VALUES ('last_sync',?)", (stamp(NOW - 720),))
                db.executemany("INSERT INTO activity VALUES (?,?,?,?,?,?)", [
                    ("Mac · Java", "live", NOW, NOW, "held", ""),
                    ("Mac · Java", "old", NOW - SAMPLE_TTL - 1, NOW - 720, "active", ""),
                    ("Mac · Java", "ended", NOW - 5, NOW - 720, "active", ""),
                    ("Mac · Java", "ended", NOW, NOW - 720, "ended", ""),
                ])
            result = dashboard_health(path, NOW, expected_mac_java=2)
        self.assertEqual(result["live_by_platform"], {"Mac · Java": {"held": 1}})
        self.assertEqual(result["alerts"], ["multiverse_import_stale", "multiverse_mac_java_mismatch"])

    def test_classify_treats_freshly_booted_client_within_grace_window_as_starting(self):
        self.assertEqual(classify("ready", 0, NOW, began=NOW - 45)[0], "starting")
        self.assertEqual(classify("ready", 0, NOW, began=NOW - 130)[0], "no_progress")

    def test_mac_clients_discovers_unregistered_gamedir_runclient_and_custom_jsonl_movement(self):
        from telemetry import mac_clients
        with TemporaryDirectory() as directory:
            root = Path(directory)
            active_ws = root / "issue158-ranged-loot-restore.wKj9PIoh"
            (active_ws / "profile" / "saves" / "Codex Expedition Survival").mkdir(parents=True)
            (active_ws / "reopen-verified.json").write_text(json.dumps({"dimension": "minecraft:the_nether"}))
            trace_file = active_ws / "bastion-home-for-bow.jsonl"
            trace_file.write_text(
                json.dumps({"at": stamp(NOW - 10), "action": "return_to_portal", "pos": [15, 60, 0], "tick": 100}) + "\n" +
                json.dumps({"at": stamp(NOW - 5), "action": "return_to_portal", "pos": [14, 61, 0], "tick": 120}) + "\n"
            )
            os.utime(trace_file, (NOW - 5, NOW - 5))
            paused_ws = root / "native-portal-lava-reproduction"
            (paused_ws / "profile" / "saves" / "Codex Expedition Survival").mkdir(parents=True)
            ps_out = (
                f"S /opt/jdk/bin/java -Dfabric.dli.main=net.fabricmc.loader.impl.launch.knot.KnotClient --gameDir {active_ws / 'profile'} --quickPlaySingleplayer Codex\n"
                f"T /opt/jdk/bin/java -Dfabric.dli.main=net.fabricmc.loader.impl.launch.knot.KnotClient --gameDir {paused_ws / 'profile'} --quickPlaySingleplayer Codex\n"
            )
            with patch("telemetry.subprocess.run") as ps_mock, \
                    patch("telemetry.QA_HOME", root / "empty-qa"):
                ps_mock.return_value.stdout = ps_out
                runs, complete = mac_clients(NOW)
            self.assertTrue(complete)
            self.assertIn("issue158-ranged-loot-restore.wKj9PIoh", runs)
            self.assertEqual(runs["issue158-ranged-loot-restore.wKj9PIoh"][1], "active")
            self.assertEqual(runs["issue158-ranged-loot-restore.wKj9PIoh"][3]["index"], 7)
            self.assertEqual(runs["native-portal-lava-reproduction"][1], "held")

    def test_mac_sampler_reports_starting_client_while_the_survival_report_boots(self):
        from telemetry import mac_clients
        with TemporaryDirectory() as directory:
            root = Path(directory)
            older = root / "build/playtest-reports/expedition-survival.older"
            newer = older.with_name("expedition-survival.newer")
            older.mkdir(parents=True)
            newer.mkdir()
            (older / "status").write_text("finished")
            (newer / "start").touch()
            os.utime(older / "status", (NOW - 10, NOW - 10))
            os.utime(newer / "start", (NOW, NOW))
            with patch("telemetry.subprocess.run") as ps_mock, patch("telemetry.QA_HOME", root):
                ps_mock.return_value.stdout = (
                    f"S /opt/jdk/bin/java -Dmushroom.expedition.survivalTest=true "
                    f"-Dfabric.dli.config={root}/.gradle/loom-cache/launch.cfg KnotClient\n"
                )
                runs, complete = mac_clients(NOW)
        self.assertTrue(complete)
        self.assertEqual(list(runs), [newer.name])
        self.assertEqual(runs[newer.name][1], "starting")

    def test_reports_discovers_issue158_and_nested_checkout_playtest_reports(self):
        from ingest import reports
        with TemporaryDirectory() as directory:
            tmp = Path(directory)
            r1 = tmp / "issue158-ranged.abc" / "checkout" / "build" / "playtest-reports" / "expedition-survival.one"
            r2 = tmp / "mushroom-28799.xyz" / "sub" / "checkout" / "build" / "playtest-reports" / "expedition-survival.two"
            r1.mkdir(parents=True)
            r2.mkdir(parents=True)
            found = {p.name for p in reports(tmp_root=tmp)}
            self.assertTrue({"expedition-survival.one", "expedition-survival.two"}.issubset(found))


if __name__ == "__main__":
    unittest.main()
