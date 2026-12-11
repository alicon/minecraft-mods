import json
import fcntl
import os
import sqlite3
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import call, patch

from audit import SCHEMA, bug_counts, connect, detail, identity, put, records
from datetime import datetime, timezone

from ingest import import_benchmark_failure_sheets, import_gamedir_workspaces, import_fix_receipts, import_mac_bedrock_reports, import_report, import_switch_reports, import_workers
from incident_queue import incident_queue
from quests import describe, local_quest, store_quest, worker_quest
from telemetry import requested_mac_capture, assisted_java_client, bedrock_server_clients, classify, last_gameplay, linux_clients, mac_clients, save, stationary_activity, switch_clients, windows_clients
from timeline_data import stamp, timeline_window

NOW = 1800000000
MAC = "Mac · Java"
SWITCH = "Switch · Bedrock"


class TimelineTest(unittest.TestCase):
    def test_mac_sampler_reads_command_lines_only_for_java_processes(self):
        with patch("telemetry.subprocess.run") as process:
            process.side_effect = [
                subprocess.CompletedProcess([], 0, stdout="123\n456\n", stderr=""),
                subprocess.CompletedProcess([], 0, stdout="S /opt/jdk/bin/java GradleDaemon\n", stderr=""),
            ]
            self.assertEqual(mac_clients(NOW), ({}, True))
            self.assertEqual(process.call_args_list, [
                call(["/usr/bin/pgrep", "-x", "java"], text=True, capture_output=True, timeout=5),
                call(["/bin/ps", "-ww", "-p", "123,456", "-o", "state=,command="],
                     text=True, capture_output=True, timeout=5),
            ])

    def test_git_import_uses_github_when_the_background_checkout_times_out(self):
        from ingest import import_git

        revision = "1" * 40
        entries = [{"sha": revision, "commit": {"author": {"date": stamp(NOW)}, "message": "Harness change"}}]

        def run(command, **options):
            if command[0] == "/usr/bin/git":
                raise subprocess.TimeoutExpired(command, options["timeout"])
            self.assertEqual(command[1:4], ["api", "-X", "GET"])
            return subprocess.CompletedProcess(command, 0, stdout=json.dumps(entries))

        with connect(":memory:") as db, patch("ingest.subprocess.run", side_effect=run):
            db.executescript(SCHEMA)
            import_git(db)
            rows = db.execute("SELECT title, source FROM records WHERE kind = 'harness'").fetchall()
            self.assertEqual([tuple(row) for row in rows], [
                ("Harness change", f"https://github.com/alicon/minecraft-mods/commit/{revision}"),
            ])

    def test_server_lane_requires_owned_native_simulated_gameplay(self):
        with TemporaryDirectory() as directory, connect(":memory:") as db:
            db.executescript(SCHEMA)
            lane = Path(directory) / "background-bedrock"
            run = "bedrock-server-20261202T141928941101Z"
            log = lane / "evidence" / run / "server.log"
            log.parent.mkdir(parents=True)
            (lane / "status.json").write_text(json.dumps({
                "status": "running", "observed_at": NOW, "run": run, "scenario": "Guest walking",
            }))
            log.write_text("Server started.\nQuit correctly\nServer started.\nMUSHROOM_PLAY_ACTION {}\n")
            os.utime(log, (NOW, NOW))
            with patch("telemetry.QA_HOME", Path(directory)), patch("telemetry.time.time", return_value=NOW), \
                    patch("telemetry.subprocess.run") as owner:
                owner.return_value.returncode = 0
                owner.return_value.stdout = "p123\nar\n"
                self.assertEqual(bedrock_server_clients(NOW), ({}, True))
                owner.return_value.returncode = 0
                owner.return_value.stdout = "p123\naw\n"
                runs, complete = bedrock_server_clients(NOW)
                self.assertEqual(runs[run][1], "active")
                save(db, "Bedrock server", NOW, runs, complete)
                current = next(lane for lane in timeline_window(db)["lanes"]
                               if lane["platform"] == "Bedrock server")
                self.assertEqual(current["runs"][0]["quest"]["objective"], "Guest walking")
                log.write_text("MUSHROOM_PLAY_ACTION {}\nQuit correctly\n")
                os.utime(log, (NOW, NOW))
                self.assertEqual(bedrock_server_clients(NOW), ({}, True))

    def test_server_lane_includes_active_bundle_comparisons(self):
        with TemporaryDirectory() as directory:
            lane = Path(directory) / "background-bedrock"
            canary = lane / "canaries" / "crosshair-far-side-v3-smoke-20261202153350"
            canary.mkdir(parents=True)
            (lane / "status.json").write_text('{"status":"passed"}')
            (canary / "result.json").write_text('{"state":"testing"}')
            log = canary / "candidate.log"
            log.write_text("Server started.\nMUSHROOM_PLAY_RESULT {}\n")
            os.utime(log, (NOW, NOW))
            with patch("telemetry.QA_HOME", Path(directory)), patch("telemetry.time.time", return_value=NOW), \
                    patch("telemetry.subprocess.run") as owner:
                owner.return_value.returncode = 0
                owner.return_value.stdout = "p123\naw\n"
                runs, complete = bedrock_server_clients(NOW)
                self.assertTrue(complete)
                self.assertEqual([sample[1] for sample in runs.values()], ["active"])
                self.assertIn("Candidate", next(iter(runs.values()))[3]["objective"])
                (canary / "result.json").write_text('{"state":"verified"}')
                self.assertEqual(bedrock_server_clients(NOW), ({}, True))

    def test_incident_queue_distinguishes_live_agent_offline_candidate_and_verified_proof(self):
        with TemporaryDirectory() as directory, connect(":memory:") as db:
            db.executescript(SCHEMA)
            home = Path(directory)
            meta = home / "meta-supervisor"
            receipts = meta / "incident-receipts"
            receipts.mkdir(parents=True)
            active = "a" * 16
            put(db, "proof", "run", stamp(NOW - 8000), SWITCH, "Native verified", "", "proof-run")
            (meta / "status.json").write_text(json.dumps({"incidents": [
                {"id": active, "platform": MAC, "state": "reviewing", "owner": "Astra"},
                {"id": "b" * 16, "platform": MAC, "state": "investigating", "owner": "QA worker"},
                {"id": "c" * 16, "platform": SWITCH, "state": "candidate_ready"},
                {"id": "d" * 16, "platform": SWITCH, "state": "resolved", "resolved_at": NOW - 8000, "proof_run": "proof-run"},
                {"id": "e" * 16, "platform": MAC, "state": "verifying", "next_check_at": NOW + 60},
                {"id": "f" * 16, "platform": SWITCH, "state": "operator_needed"},
            ]}))
            (receipts / (active + ".activity.json")).write_text(json.dumps({
                "pid": os.getpid(), "started_at": NOW - 30, "owner": "Astra", "stage": "Reviewing evidence",
                "events": [{"at": NOW - 20, "owner": "Astra", "message": "Agent session started"}],
            }))
            with (meta / "incident-worker.lock").open("wb") as lock:
                self.assertEqual(incident_queue(db, home, NOW)["items"][0]["group"], "queued")
                fcntl.flock(lock, fcntl.LOCK_EX)
                live, followup, candidate, native, operator, verified = incident_queue(db, home, NOW)["items"]
                self.assertEqual((live["group"], live["owner"]), ("active", "Astra"))
                self.assertEqual(live["activity"][0]["message"], "Agent session started")
                self.assertEqual((followup["group"], followup["next_actor"]), ("queued", "QA worker"))
                self.assertNotIn("owner", followup)
                self.assertEqual(candidate["group"], "queued")
                self.assertEqual((native["group"], native["next_actor"], native["next_check_at"]),
                                 ("queued", MAC + " runner", NOW + 60))
                self.assertEqual((operator["group"], operator["next_actor"]), ("waiting", "You"))
                self.assertEqual((verified["group"], verified["record_id"]), ("addressed", "proof"))

    def test_failed_public_benchmark_contact_sheet_is_linked_and_sealed_frames_are_not(self):
        with TemporaryDirectory() as directory, connect(":memory:") as db:
            db.executescript(SCHEMA)
            home = Path(directory)
            assets = home / "assets"
            assets.mkdir()
            public = home / "bench/runs/revision/rung/start/attempt/expedition-survival.public"
            sealed = home / "bench/held-out/expedition-survival.sealed"
            marked = public.parent / "expedition-survival.text-only"
            for report in (public, sealed, marked):
                report.mkdir(parents=True)
                (report / "status").write_text("failed")
                (report / "playtest.log").write_text("[2026-12-06T23:00:00Z] Result | Run stopped. Blocked.\n")
                (report / "contact-sheet.png").write_bytes(b"test frame " + report.name.encode())
            (marked / ".mushroom-text-only").touch()
            meta = home / "meta-supervisor"
            meta.mkdir()
            with (meta / "status.json").open("w") as state:
                json.dump({"incidents": [{"id": "a"*16, "platform": "Linux · Java", "run": public.name,
                                          "state": "investigating"}]}, state)
            knowledge = home / "knowledge/knowledge.sqlite3"
            knowledge.parent.mkdir()
            with sqlite3.connect(knowledge) as archive:
                archive.execute("CREATE TABLE run_postmortem (report,host,finished_at)")
                archive.executemany("INSERT INTO run_postmortem VALUES (?, 'linux', datetime('now'))",
                                    [(str(path),) for path in (public, sealed, marked)])
            with patch("ingest.ROOT", home), patch("ingest.QA", home):
                import_benchmark_failure_sheets(db)
            incident, = incident_queue(db, home, NOW)["items"]
            self.assertEqual(list(assets.iterdir()), [assets / incident["contact_sheet"]])
            self.assertEqual({
                row["run_id"] for row in db.execute("SELECT run_id FROM records")
            }, {public.name})

    def test_mac_end_replay_uses_published_report_when_checkout_is_unavailable(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            root = home / "Documents" / "end-checkout"
            shared = home / "mac-java-reports"
            report = shared / "expedition-survival.end-replay"
            report.mkdir(parents=True)
            (report / "source-root").write_text(str(root) + "\n")
            (report / "start").touch()
            (report / "status").write_text("ready")
            (report / "archived-end-start.json").write_text('{"dragonHealth":172}')
            (report / "playtest.log").write_text(
                f"[{stamp(NOW - 20)}] Objective | Defeat the dragon and return with Mushroom.\n"
                f"[{stamp(NOW - 4)}] Action | Struck the perched dragon.\n")
            sibling = shared / "expedition-survival.other"
            sibling.mkdir()
            (sibling / "source-root").write_text(str(root.with_name("another-checkout")))
            (sibling / "start").touch()
            line = f"S /test/jdk/bin/java -Dmushroom.expedition.survivalTest=true -Dfabric.dli.config={root}/.gradle/loom-cache/test"
            with patch("telemetry.QA_HOME", home), patch("telemetry.mac_java_commands", return_value=[line]):
                runs, complete = mac_clients(NOW)
            self.assertTrue(complete)
            self.assertEqual(list(runs), [report.name])
            self.assertEqual(runs[report.name][1], "active")
            self.assertEqual(runs[report.name][3], {
                "kind": "side", "objective": "Defeat the dragon and return with Mushroom.",
            })

    def test_archived_end_replay_keeps_its_objectives_at_the_times_they_were_reported(self):
        with TemporaryDirectory() as directory, connect(":memory:") as db:
            db.executescript(SCHEMA)
            report = Path(directory) / "expedition-survival.end-replay"
            report.mkdir()
            (report / "status").write_text("failed")
            (report / "archived-end-start.json").write_text('{"dragonHealth":172}')
            objectives = ["Defeat the dragon.", "Refill the bucket."]
            (report / "playtest.log").write_text("".join(
                f"[{stamp(NOW - 40 + index * 10)}] Objective | {message}\n"
                for index, message in enumerate(objectives)))
            os.utime(report / "playtest.log", (NOW - 20, NOW - 20))
            import_report(db, report)
            rows = db.execute("SELECT seen,quest FROM quest_observations WHERE run_id=? AND seen<=? ORDER BY seen",
                              (report.name, NOW - 30)).fetchall()
            self.assertEqual([(row["seen"], json.loads(row["quest"])) for row in rows], [
                (NOW - 40, {"kind": "side", "objective": objectives[0]}),
                (NOW - 30, {"kind": "side", "objective": objectives[1]}),
            ])

    def test_incident_projection_keeps_native_proof_link_and_live_review_owner(self):
        with TemporaryDirectory() as directory, connect(":memory:") as db, \
                patch("timeline_data.time.time", return_value=NOW), patch("timeline_data.QA_HOME", Path(directory)):
            db.executescript(SCHEMA)
            status = Path(directory) / "meta-supervisor/status.json"
            status.parent.mkdir()
            put(db, "verified", "run", stamp(NOW - 12), SWITCH, "Verified native run", "Passed", "proof")
            status.write_text(json.dumps({"incidents": [
                {"id": "one", "platform": MAC, "state": "reviewing", "owner": "Astra"},
                {"id": "two", "platform": SWITCH, "state": "resolved", "resolved_at": NOW - 12, "proof_run": "proof"},
            ]}))
            result = timeline_window(db)
            self.assertEqual(result["incidents"][0]["owner"], "Astra")
            self.assertEqual(result["incidents"][1]["record_id"], "verified")
            self.assertEqual(timeline_window(db, focus=NOW - 15)["incidents"], [])

    def test_current_switch_block_and_retry_survive_stale_aggregate_supervision(self):
        with TemporaryDirectory() as directory, connect(":memory:") as db, \
                patch("timeline_data.time.time", return_value=NOW), patch("timeline_data.QA_HOME", Path(directory)):
            db.executescript(SCHEMA)
            status = Path(directory) / "switch-supervisor/status.json"
            status.parent.mkdir()
            status.write_text(json.dumps({
                "observed_at": stamp(NOW), "status": "cooldown", "attempts": 3,
                "retry_at": NOW + 30, "failure_scope": "rig", "reason": "Death screen",
            }))
            lane = next(lane for lane in timeline_window(db)["lanes"] if lane["platform"] == SWITCH)
            self.assertEqual(lane["supervision"], {
                "state": "cooldown", "attempts": 3, "retry_at": NOW + 30,
                "failure_scope": "rig", "reason": "Death screen",
            })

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

    def test_loading_side_run_reports_the_workers_previous_native_result(self):
        result = {"passed": 7, "outcome": "passed", "at": NOW - 12, "stage": "camp-return"}
        row = {"status": "starting", "quest_source": {"launch": {"stage": "feeding"}, "rotation": result}}
        quest = worker_quest(row)
        self.assertEqual(quest["kind"], "side")
        self.assertEqual(quest["rotation"], {"passed": 7, "outcome": "passed", "at": NOW - 12,
                                             "scenario": "Bring Mushroom back to the camp bed"})
        row["quest_source"]["launch"]["stage"] = "expedition"
        self.assertNotIn("rotation", worker_quest(row))

    def test_side_run_reports_solve_pace_before_the_first_pass(self):
        pace = {"target_seconds": 3600, "solve_samples": 0, "avg_solve_seconds": None, "active_seconds": 840}
        row = {"status": "ready", "quest_source": {"launch": {"stage": "iron"}, "pace": pace}}
        self.assertEqual(worker_quest(row)["pace"], pace)
        row["quest_source"]["launch"]["stage"] = "expedition"
        self.assertNotIn("pace", worker_quest(row))

    def test_side_run_ignores_incomplete_rotation_receipts(self):
        row = {"status": "starting", "quest_source": {"launch": {"stage": "feeding"},
              "rotation": {"passed": 7, "outcome": None, "at": 0, "stage": "camp-return"}}}
        self.assertNotIn("rotation", worker_quest(row))

    @patch("telemetry.urllib.request.build_opener")
    @patch("telemetry.switch_rig_locked", return_value=True)
    @patch("telemetry.switch_session")
    @patch("telemetry.time.time", return_value=NOW+.75)
    def test_switch_uses_recent_console_observations_and_separates_rig_use(self, _clock, session, _locked, _opener):
        _opener.side_effect = OSError
        for observation, age, expected in (
            ("joining",0,"starting"),("in_game",-.5,"in_game"),("play",5,"active"),
            ("dead",5,"blocked"),("home",2,"held"),("no_signal",2,"blocked"),
            ("joining",31,"rig_in_use"),("no_signal",121,"rig_in_use"),("play",-4,"rig_in_use"),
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
    @patch("telemetry.time.time", return_value=NOW)
    def test_managed_switch_reports_controller_reassignment_as_startup(self, _clock, session, _locked, _opener):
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

    def test_campaign_milestone_survives_new_attempt_and_no_live_client(self):
        from ingest import record_campaign_save
        with connect(":memory:") as db:
            db.executescript(SCHEMA)
            first, later = "original-fortress", "reopened-fortress"
            receipt = {"seed": "2797461263257254930", "owner": "2654e3c3-150d-3857-a426-0b141796a4e0",
                       "dog": "4d2ea8db-e3e5-4601-909b-22ac0b85532e", "title": "Fortress expedition"}
            for run, when, index in ((first, NOW-240, 7), (later, NOW-60, 6)):
                put(db, identity("run",run), "run", stamp(when), MAC, run, run_id=run)
                record_campaign_save(db, identity("save",run), run, stamp(when), receipt, index)
            data = timeline_window(db)
            self.assertFalse(data["lanes"][0]["runs"])
            self.assertEqual(len(data["campaigns"]), 1)
            self.assertEqual(data["campaigns"][0]["run_record"], identity("run",later))
            self.assertEqual(data["campaigns"][0]["percent"], 37)

    def test_stall_timeout_and_count_follow_verified_attempts(self):
        with connect(":memory:") as db, patch("timeline_data.time.time", return_value=NOW):
            db.executescript(SCHEMA)
            first = NOW - 3600
            for at in range(first, NOW + 1, 60):
                save(db, MAC, at, {"fortress": (first, "attention", "Controller quiet")}, True)

            def visible_run(**options):
                return timeline_window(db, **options)["lanes"][0]["runs"][0]

            original = visible_run(minutes=15)
            self.assertEqual(original["state"], "overdue")
            self.assertEqual(original["recovery"]["since"], first)
            self.assertEqual(original["spans"][0]["state"], "overdue")

            put(db, identity("review"), "guidance", stamp(NOW - 1200), MAC, "Astra reviewed",
                run_id="fortress", meta={"remediation_type": "review", "guidance": "plan"})
            put(db, identity("retreat"), "evidence", stamp(NOW - 900), MAC, "Reached cover",
                run_id="fortress", meta={"remediation_type": "attempt", "resumed": True})
            put(db, identity("retry"), "evidence", stamp(NOW - 600), MAC, "Retry failed",
                run_id="fortress", meta={"remediation_type": "attempt"})

            corrected = visible_run(minutes=60)
            self.assertEqual(corrected["state"], "attention")
            self.assertEqual(corrected["recovery"]["since"], NOW - 900)
            self.assertEqual(corrected["recovery"]["count"], 2)
            self.assertEqual(corrected["recovery"]["latest_attempt"]["title"], "Retry failed")
            self.assertEqual(corrected["recovery"]["review"]["guidance"], "plan")
            self.assertEqual([(part["state"], part["start"], part["end"]) for part in corrected["spans"]], [
                ("attention", first, first + 1800), ("overdue", first + 1800, NOW - 900),
                ("attention", NOW - 900, NOW),
            ])
            prior = visible_run(focus=NOW - 1500, minutes=15)
            self.assertTrue(prior["recovery"]["overdue"])
            self.assertEqual(prior["recovery"]["count"], 0)
            self.assertIsNone(prior["recovery"]["review"])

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
            switch = next(lane for lane in historic["lanes"] if lane["platform"] == SWITCH)
            self.assertTrue(switch["single"])
            self.assertIsNone(switch["observed"])
            self.assertEqual(switch["captures"][0]["id"], shot)
            self.assertEqual(switch["captures"][0]["at"], stamp(NOW - 300))
            threaded_shot = identity("threaded-capture")
            put(db, threaded_shot, "screenshot", stamp(NOW - 45), MAC, "Thread capture",
                run_id="playing", image="thread.png")
            mac = timeline_window(db)["lanes"][0]
            self.assertFalse(mac["captures"])
            self.assertEqual(next(run for run in mac["runs"] if run["run_id"] == "playing")
                             ["events"][0]["id"], threaded_shot)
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
        with patch('telemetry.windows_on_demand', return_value=False):
            runs, complete = windows_clients(NOW)
        self.assertTrue(complete)
        self.assertEqual({run: data[1] for run, data in runs.items()},
                         {"slow-start": "starting", "rewind": "starting", "mining": "active"})

    @patch("telemetry.subprocess.run")
    @patch("telemetry.Path.read_text", return_value="")
    def test_windows_detailed_timeout_retries_live_workers_without_frames(self, _report_script, remote):
        remote.side_effect = [subprocess.TimeoutExpired("windows-report", 14), subprocess.CompletedProcess(
            [], 0, stdout=json.dumps({"runs": [
                {"run": "in-world", "status": "ready", "bridge_listening": True},
                {"run": "stale-report", "status": "ready", "bridge_listening": False},
                {"run": "boot", "status": "starting", "worker_running": True, "bridge_listening": False},
            ]}),
        )]
        with patch('telemetry.windows_on_demand', return_value=False):
            runs, complete = windows_clients(NOW)
        self.assertTrue(complete)
        self.assertEqual({run: data[1] for run, data in runs.items()},
                         {"in-world": "in_game", "boot": "starting"})
        call = remote.call_args.kwargs
        self.assertIn("$includeTimeline = $false", call["input"])
        self.assertIn("$liveTelemetryOnly = $true", call["input"])
        self.assertLess(call["timeout"], 14)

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

    def test_managed_mac_bedrock_keeps_its_run_through_save_and_reopen(self):
        from telemetry import mac_bedrock_clients

        with TemporaryDirectory() as folder:
            home = Path(folder)
            worlds = home / "profile" / "minecraftWorlds"
            world = worlds / "qa"
            runner = home / "mac-bedrock"
            runner.mkdir()
            (runner / "config.json").write_text(json.dumps({"worlds": str(worlds)}))
            status = {
                "status": "playing", "observed_at": stamp(NOW), "run": "mac-bedrock-case",
                "pid": 123, "world": str(world), "reason": "Saving", "scenario": "Movement and reopen",
            }
            (runner / "status.json").write_text(json.dumps(status))
            with patch("telemetry.QA_HOME", home), \
                    patch("telemetry.mac_bedrock_processes", return_value=[(123, "S")]), \
                    patch("telemetry.subprocess.run") as files, (runner / "runner.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                files.return_value.stdout = "p123\n"
                closing, _ = mac_bedrock_clients(NOW)
                self.assertEqual(set(closing), {"mac-bedrock-case"})
                self.assertEqual(closing["mac-bedrock-case"][1], "starting")

                status.update(status="starting", reason="Waiting for the rendered coordinate HUD.")
                del status["pid"], status["world"]
                (runner / "status.json").write_text(json.dumps(status))
                files.return_value.stdout = f"p123\nn{world}/db/LOCK\n"
                reopening, _ = mac_bedrock_clients(NOW)
                self.assertEqual(reopening["mac-bedrock-case"][1:], (
                    "starting", status["reason"], {"kind": "side", "objective": status["scenario"]}))

                unrelated = home / "other-profile" / "minecraftWorlds" / "family"
                files.return_value.stdout = f"p123\nn{unrelated}/db/LOCK\n"
                self.assertNotIn("mac-bedrock-case", mac_bedrock_clients(NOW)[0])
                fcntl.flock(lock, fcntl.LOCK_UN)
                files.return_value.stdout = "p123\n"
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

    def test_import_retains_unassigned_server_and_failed_retail_receipts(self):
        from ingest import import_background_scenario_reports

        with TemporaryDirectory() as folder:
            root = Path(folder)
            for runner, run, filename, platform in (
                ("background-bedrock", "bedrock-server-test", "result.json", "Windows · Bedrock server"),
                ("mac-bedrock", "mac-bedrock-20261201T230559000000Z", "mac-bedrock-result.json", "Mac · Bedrock"),
            ):
                path = root / runner / "evidence" / run / filename
                path.parent.mkdir(parents=True)
                path.write_text(json.dumps({"run": run, "platform": platform, "status": "failed",
                                            "scenario": "Feed Mushroom", "reason": "No meal consumed", "seed": 42}))
            with patch("ingest.QA", root), connect(str(root / "local.sqlite3")) as db:
                db.executescript(SCHEMA)
                for _ in range(2):
                    import_background_scenario_reports(db)
                    import_mac_bedrock_reports(db)
                rows = db.execute("SELECT platform,meta FROM records WHERE kind='evidence' ORDER BY platform").fetchall()
                self.assertEqual([(row[0], json.loads(row[1])["status"]) for row in rows],
                                 [("Bedrock server", "failed"), ("Mac · Bedrock", "failed")])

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
            with patch("telemetry.mac_java_commands", return_value=ps_out.splitlines()), \
                    patch("telemetry.QA_HOME", root / "empty-qa"):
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
            line = (f"S /opt/jdk/bin/java -Dmushroom.expedition.survivalTest=true "
                    f"-Dfabric.dli.config={root}/.gradle/loom-cache/launch.cfg KnotClient")
            with patch("telemetry.mac_java_commands", return_value=[line]), patch("telemetry.QA_HOME", root):
                runs, complete = mac_clients(NOW)
        self.assertTrue(complete)
        self.assertEqual(list(runs), [newer.name])
        self.assertEqual(runs[newer.name][1], "starting")

    def test_mac_benchmark_shows_the_planned_objective_then_finds_its_external_report(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            root = home / "mushroom-bench-example" / "assisted"
            root.mkdir(parents=True)
            attempt = home / "bench/runs" / ("a" * 40) / "S2-iron/seed-1/attempt"
            launch = root / "benchmark-view.json"
            launch.write_text(json.dumps({"report_root": str(attempt), "stage": "iron"}))
            command = (f"S /opt/jdk/bin/java -Dmushroom.expedition.survivalTest=true "
                       f"-Dfabric.dli.config={root}/.gradle/loom-cache/launch.cfg KnotClient")
            with patch("telemetry.mac_java_commands", return_value=[command]), patch("telemetry.QA_HOME", home):
                runs, _ = mac_clients(NOW)
                self.assertEqual(runs[root.name][3]["objective"], "Mine and smelt iron for the expedition kit")

                report = attempt / "expedition-survival.example"
                report.mkdir(parents=True)
                (report / "source-root").write_text(str(root))
                os.utime(report / "source-root", (NOW, NOW))
                (report / "status").write_text("ready")
                (report / "campaign-launch").write_text("stage=iron\n")
                (report / "playtest.log").write_text(
                    f"[{stamp(NOW - 5)}] Objective | Stock Mushroom's camp before mining.\n")
                launch.unlink()  # Existing clients only publish their native source-root marker.
                runs, _ = mac_clients(NOW)
                self.assertEqual(runs[report.name][3]["objective"], "Stock Mushroom's camp before mining.")

    def test_linux_timeline_shows_public_benchmark_objectives_and_anonymizes_unmatched_clients(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            pool = home / "dads-beast/pool-state.json"
            pool.parent.mkdir()
            public, private = ('linux-' + marker * 24 for marker in ('a', 'b'))
            pool.write_text(json.dumps({
                "at_utc": stamp(NOW),
                "linux": {"status": "online", "native_jobs": [
                    {"job": public, "native": "ready"},
                    {"job": private, "native": "ready"},
                ]},
                "windows": {"reason": "booted on demand"},
            }))
            for base, run in (("bench/runs", public), ("bench/held-out/linux/v1/runs", private)):
                receipt = home / base / ("c" * 40) / "S8-dragon/seed-1/attempt/linux-job.json"
                receipt.parent.mkdir(parents=True)
                receipt.write_text(json.dumps({"job": run, "request": {"stage": "generated-end-crystals"}}))
                os.utime(receipt, (NOW, NOW))
            with patch("telemetry.QA_HOME", home), patch("telemetry.subprocess.run") as ssh:
                rows, complete = linux_clients(NOW)
                self.assertEqual(windows_clients(NOW), ({}, True))
                ssh.assert_not_called()
            self.assertTrue(complete)
            self.assertEqual(rows[public][3]["objective"], "Defeat the Ender Dragon and return with Mushroom")
            self.assertNotIn(private, rows)
            self.assertIn("anonymous-linux-benchmark-1", rows)

    def test_configured_windows_offline_skips_ssh_even_without_a_fresh_pool_sample(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            config = home / 'dads-beast/pool-config.json'
            config.parent.mkdir()
            config.write_text('{"dads_beast_os":"linux"}')
            with patch('telemetry.QA_HOME', home), patch('telemetry.subprocess.run') as ssh:
                self.assertEqual(windows_clients(NOW), ({}, True))
                ssh.assert_not_called()

    def test_mac_sampler_counts_private_benchmarks_without_publishing_their_runs(self):
        from telemetry import mac_clients
        with TemporaryDirectory() as directory:
            root = Path(directory)
            workspaces = [root / "starting", root / "older-launcher"]
            for workspace in workspaces:
                workspace.mkdir()
            (workspaces[0] / ".mushroom-private-benchmark").touch()
            report = root / "bench/held-out/mac/v1/runs/expedition-survival.private"
            report.mkdir(parents=True)
            (report / "status").write_text("ready")
            project_reports = workspaces[1] / "build/playtest-reports"
            project_reports.mkdir(parents=True)
            (project_reports / report.name).symlink_to(report, target_is_directory=True)
            commands = [f"S /opt/jdk/bin/java -Dmushroom.expedition.survivalTest=true "
                        f"-Dfabric.dli.config={workspace}/.gradle/loom-cache/launch.cfg KnotClient"
                        for workspace in workspaces]
            with patch("telemetry.mac_java_commands", return_value=commands), patch("telemetry.QA_HOME", root), \
                    patch("telemetry.requested_mac_capture") as capture:
                runs, complete = mac_clients(NOW)
            self.assertTrue(complete)
            self.assertEqual(set(runs), {"private-benchmark-1", "private-benchmark-2"})
            self.assertTrue(all(len(sample) == 3 for sample in runs.values()))
            capture.assert_not_called()

    def test_timed_and_event_captures_respect_per_run_cooldown(self):
        with TemporaryDirectory() as directory:
            report = Path(directory)
            request = report / "campaign-progress-view"
            self.assertIsNone(requested_mac_capture(report, NOW, NOW - 180, "starting", ""))
            self.assertFalse(request.exists())
            requested_mac_capture(report, NOW, NOW - 180, "active", "")
            self.assertEqual(request.read_text().strip(), f"90-timeline-gameplay-{NOW}")
            request.unlink()
            captures = report / "progress-screenshots"
            captures.mkdir()
            frame = captures / "first.png"
            frame.touch()
            os.utime(frame, (NOW - 100, NOW - 100))
            self.assertEqual(requested_mac_capture(report, NOW, NOW - 180, "active", ""), frame)
            self.assertFalse(request.exists())
            log = f"[{stamp(NOW - 20)}] Result | Player adopted Mushroom."
            requested_mac_capture(report, NOW, NOW - 180, "active", log)
            self.assertEqual(request.read_text().strip(), f"90-timeline-milestone-{NOW}")

    def test_run_detail_keeps_player_outcome_separate_from_runner_activity(self):
        with TemporaryDirectory() as directory, connect(":memory:") as db:
            db.executescript(SCHEMA)
            run = "issue158-fortress-replay"
            workspace = Path(directory) / run
            (workspace / "profile/saves").mkdir(parents=True)
            actions = [
                {"at": stamp(NOW - 60), "action": "fortress_covered_walk", "health": 20},
                {"at": stamp(NOW - 50), "action": "salvage_gear_back_behind_cover", "health": 20},
                {"at": stamp(NOW - 20), "action": "bulkhead_sortie_stopped", "health": 0, "reason": "Unsafe"},
            ]
            (workspace / "fortress-lane.jsonl").write_text("\n".join(map(json.dumps, actions)))
            deaths = [{"timeMs": (NOW - 120) * 1000, "text": "Player0 was slain by Blaze"},
                      {"timeMs": (NOW - 22) * 1000, "text": "Player0 was fireballed by Blaze"}]
            (workspace / "first-death.json").write_text(json.dumps({"before": {"dead": True}, "deaths": deaths[:1]}))
            (workspace / "second-death.json").write_text(json.dumps({"before": {"dead": True}, "deaths": deaths}))
            after = {"inWorld": True, "dead": False, "health": 20, "maxHealth": 20, "dimension": "minecraft:overworld"}
            respawn = workspace / "second-respawn.json"
            respawn.write_text(json.dumps({"after": after, "inventory": []}))
            os.utime(respawn, (NOW - 15, NOW - 15))
            db.execute("INSERT INTO activity VALUES (?,?,?,?,?,?)",
                       (MAC, run, NOW - 10, NOW - 180, "attention", "Controller trace silent"))
            for _ in range(2):
                import_gamedir_workspaces(db, Path(directory))
            record = detail(db, identity("run", run))
            self.assertEqual(record["run_detail"]["activity"]["state"], "attention")
            self.assertEqual([item["title"] for item in record["run_detail"]["issues"]],
                             ["Player was fireballed by Blaze", "Player was slain by Blaze"])
            findings = record["meta"]["workspace_findings"]
            self.assertTrue(findings["respawn"]["inventory_empty"])
            self.assertEqual(findings["respawn"]["dimension"], "minecraft:overworld")
            self.assertIn("Recovered dropped gear and brought it back behind cover.", findings["progress"])
            self.assertIn("Blaze rod pickup is unverified.", findings["progress"])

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

    def test_sample_host_health_writes_structured_snapshot(self):
        from types import SimpleNamespace
        from unittest import mock
        import telemetry
        fake_ps = (
            "101 12.5 204800 /usr/bin/python3 /Users/test/Library/Application Support/MushroomQA/meta-supervisor/application.py\n"
            "102 35.0 1048576 /path/to/java -Dfabric.client.gametest net.fabricmc.devlaunchinjector.Main\n"
            "103 4.2 51200 /usr/bin/python3 -u /path/tools/mushroom-watcher/watch_all.py\n"
        )
        fake_launchctl = (
            "101\t0\tcom.alicon.mushroom-qa-supervisor\n"
            "-\t0\tcom.alicon.mushroom-qa-pool\n"
            "999\t0\tcom.apple.Finder\n"
        )
        with TemporaryDirectory() as directory:
            qa = Path(directory)
            with mock.patch.object(telemetry, "_sample_mac_memory", return_value={"total_gib": 32.0, "available_gib": 14.5, "pressure": 1}), \
                    mock.patch.object(telemetry.subprocess, "run", side_effect=[
                        SimpleNamespace(stdout=fake_ps),
                        SimpleNamespace(stdout=fake_launchctl),
                    ]):
                snap = telemetry.sample_host_health(qa, now=1700000000.0)
            written = json.loads((qa / "telemetry/host-health.json").read_text())
            self.assertEqual(written["observed_at"], "2023-11-14T22:13:20Z")
            self.assertEqual(snap["mac"]["memory"]["available_gib"], 14.5)
            self.assertEqual(written["subsystems"]["java-client"]["count"], 1)
            self.assertEqual(written["subsystems"]["java-client"]["rss_mib"], 1024.0)
            self.assertEqual(written["subsystems"]["watch-all"]["count"], 1)
            self.assertTrue(written["launch_agents"]["com.alicon.mushroom-qa-supervisor"]["running"])
            self.assertFalse(written["launch_agents"]["com.alicon.mushroom-qa-pool"]["running"])
            self.assertNotIn("com.apple.Finder", written["launch_agents"])


if __name__ == "__main__":
    unittest.main()
