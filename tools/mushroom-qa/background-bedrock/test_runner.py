from hashlib import sha256
import json
import os
from collections import Counter
from contextlib import contextmanager, nullcontext
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import call, patch
from zipfile import ZipFile

import gameplay
from install import REPO, stage_gameplay_tools
import rejoin
import runner
from runner import CASES, LABEL, MIXED, MIXED_CASES, play_reason, read_json, tick, verified_play, write_json

FEED = dict(healthBefore=14, healthAfter=17, maxHealth=20, treatsBefore=2, treatsAfter=1, orderedSit=False)
OWNER_FOLLOW = dict(ownerAdvance=9.1, dogAdvance=7.4, ownerDistance=2.4, unleashed=True)
WALK = dict(walkerRole="owner", walkerAdvance=8.3, dogAdvance=3.1, leadsAfterAttach=0,
            healthBefore=17, healthAfter=20, maxHealth=20, treatsAfter=0, walkerHeldLead=True,
            ownerRetained=True, harnessRetained=True, leadReleased=True, leadsRecovered=1, ownerFollow=OWNER_FOLLOW)
OBSERVATIONS = {
    "survival-feed": FEED,
    "creative-feed": dict(FEED, treatsAfter=2),
    "owner-walk": WALK,
    "guest-walk": dict(WALK, walkerRole="guest", ownerFollow=dict(OWNER_FOLLOW, guestDistance=6.3),
                       bystander=dict(healthBefore=20, healthAfter=20, orderedSit=True)),
    "fetch": dict(item="mushroom_yorkie:yorkie_ball", label="Autoplay toy 33-3", afterThrow=0,
                  returned=1, dogHasToy=False, loose=False),
    "sleep-flight": dict(sleepSamples=12, dawnFlight="flying", landed=True),
}


def play_log(case="owner-walk", seed=119, observations=None):
    if observations is None:
        observations = OBSERVATIONS if case == MIXED else {case: OBSERVATIONS[case]}
    rounds = list(observations.items()) if isinstance(observations, dict) else list(observations)
    records = ["MUSHROOM_PLAY_BUILD " + json.dumps(dict(case=None if case == MIXED else case, seed=seed))]
    for index, (name, observation) in enumerate(rounds, 1):
        setup = dict(case=name, phase="setup", round=index, tick=index * 50 - 10)
        if name in ("survival-feed", "creative-feed") and observation:
            full = observation.get("healthBefore") == observation.get("maxHealth")
            setup["variant"] = not full
            observation = dict(interactionAccepted=True, startedFullHealth=full,
                               startTick=index * 50 - 4, endTick=index * 50) | observation
        records.append("[server] MUSHROOM_PLAY_ACTION " + json.dumps(setup))
        payload = {"case": name, "round": index, "tick": index * 50, "observation": observation}
        records.append("[server] MUSHROOM_PLAY_RESULT " + json.dumps(payload))
    finished = dict(seed=seed, rounds=len(rounds), counts=Counter(name for name, _ in rounds))
    records.append("[server] MUSHROOM_PLAY_PASS " + json.dumps(finished))
    records.extend((f"MUSHROOM_PLAY_OBSERVED_SECONDS {150 if case == MIXED else 46.0}", "Quit correctly"))
    return "\n".join(records)


PROOF = play_log()


class BackgroundBedrockTest(unittest.TestCase):
    def test_feeding_requires_independent_setup_and_interaction_before_credit(self):
        case = "survival-feed"
        log = play_log(case, observations=[(case, FEED), (case, FEED)])
        action = next(line for line in log.splitlines() if "PLAY_ACTION" in line)
        for damaged in (log.replace(action, ""), log.replace(action, action + "\n" + action),
                        log.replace('"tick": 90', '"tick": 49'), log.replace('"startTick": 96', '"startTick": 46'),
                        log.replace('"endTick": 100', '"endTick": 99'), log.replace('"variant": true', '"variant": false'),
                        log.replace('"interactionAccepted": true, ', ''), log.replace('"startedFullHealth": false', '"startedFullHealth": true'),
                        log.replace('"phase": "setup"', '"phase": "other"')):
            with self.subTest(change=damaged[:200]):
                self.assertNotEqual(log, damaged)
                self.assertIsNone(verified_play(damaged, case, 119))
        proof = verified_play(log, case, 119)
        self.assertEqual((12, 8), (proof['cases'][case]['setup_ticks'], proof['cases'][case]['interaction_ticks']))
        reason = play_reason(proof)
        self.assertIn('simulated', reason)
        self.assertIn('12 setup ticks', reason)
        self.assertIn('8 interaction ticks', reason)
        self.assertIn('controlled clock', play_reason(verified_play(play_log(MIXED), MIXED, 119)))

    def test_report_counts_time_between_rounds_only_when_the_setup_waits(self):
        case = "survival-feed"
        log = play_log(case, observations=[(case, FEED), (case, FEED)])
        delayed = verified_play(log, case, 119)
        self.assertEqual(delayed['timing'], dict(first_setup_tick=40, last_result_tick=100, gap_ticks=40))
        self.assertIn('40 ticks between rounds', play_reason(delayed))
        # Tick 50 is both a result and the next reset. The shared boundary costs no extra tick.
        contiguous = log.replace('"tick": 90', '"tick": 50').replace('"startTick": 96', '"startTick": 56')
        contiguous = contiguous.replace('"tick": 100', '"tick": 60').replace('"endTick": 100', '"endTick": 60')
        proof = verified_play(contiguous, case, 119)
        self.assertEqual(proof['timing'], dict(first_setup_tick=40, last_result_tick=60, gap_ticks=0))
        self.assertIn('20 ticks from 40 to 60', play_reason(proof))
        self.assertIn('each new setup began on the preceding result tick', play_reason(proof))
        self.assertNotIn('each new setup', play_reason(verified_play(PROOF, "owner-walk", 119)))

    def test_guest_walk_pass_requires_the_unleashed_dog_to_reach_its_owner(self):
        case = "guest-walk"
        valid = OBSERVATIONS[case]
        missing = {key: value for key, value in valid.items() if key != "ownerFollow"}
        self.assertIsNone(verified_play(play_log(case, observations={case: missing}), case, 119))
        self.assertIn("followed the owner unleashed", play_reason(verified_play(play_log(case), case, 119)))
        for key, value in (("dogAdvance", 0), ("ownerAdvance", 1), ("ownerDistance", 5),
                           ("guestDistance", 2), ("unleashed", False)):
            with self.subTest(key=key):
                sample = dict(valid, ownerFollow=dict(valid["ownerFollow"], **{key: value}))
                self.assertIsNone(verified_play(play_log(case, observations={case: sample}), case, 119))

    def test_mixed_run_names_both_modes_and_reports_verified_feeding_rounds(self):
        full_health = dict(FEED, healthBefore=20, healthAfter=20)
        observations = [*OBSERVATIONS.items(), ("survival-feed", full_health)]
        with TemporaryDirectory() as folder:
            home = Path(folder)
            write_json(home / "config.json", {"bundle_sha256": "a" * 64})
            write_json(home / "rotation.json", {"next": 2})

            def run(_home, _bundle, case, seed, log):
                self.assertEqual(case, MIXED)
                log.write_text(play_log(case, seed, observations))
                return 0

            with patch("runner.run_remote", side_effect=run):
                tick(home)
            report = read_json(home / "status.json")
        self.assertEqual(report["scenario"], "Mixed Survival and Creative companion expedition circuit")
        self.assertEqual(report["status"], "passed")
        feed = report["gameplay_evidence"]["cases"]["survival-feed"]
        self.assertEqual((feed["rounds"], feed["healed_rounds"]), (2, 1))
        self.assertIn("Health increased in 1 of 2 rounds and one treat was consumed each time", report["reason"])
        self.assertIn("The dog started at full health in 1 of 2 rounds.", report["reason"])
        self.assertIn("Round 1 showed health 14 to 17, treats 2 to 1", report["reason"])
        self.assertIn("the treat count stayed unchanged each time", report["reason"])

    def test_mixed_coverage_is_backfilled_for_the_pinned_bundle(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            bundle = "a" * 64
            date = 100
            write_json(home / "config.json", {"bundle_sha256": bundle, "rejoin_revision": "b" * 40})
            write_json(home / "rotation.json", {"next": 99, "bundle_sha256": bundle, "rejoin_next_at": date + 60,
                       "passes": {case: 5 for case, _ in CASES}})
            for seed in range(6):
                receipt = home / f"evidence/fresh-{seed}/result.json"
                receipt.parent.mkdir(parents=True)
                write_json(receipt,
                           {"bundle_sha256": bundle, "case": MIXED, "status": "passed", "seed": seed,
                            "gameplay_evidence": {"rounds": 6}})
            with patch("runner.time.time", return_value=date), patch("runner.run_remote") as run,                     patch("runner.tick_rejoin") as rejoin:
                tick(home)
                run.assert_not_called()
                rejoin.assert_not_called()
            self.assertEqual(read_json(home / "status.json")["status"], "coverage_complete")
            self.assertEqual(read_json(home / "rotation.json")["passes"][MIXED], 5)
            self.assertEqual(read_json(home / "rotation.json")["next"], 99)
            with patch("runner.time.time", return_value=date + 60), patch("runner.tick_rejoin") as rejoin:
                tick(home)
                rejoin.assert_called_once()

    def test_the_fifth_mixed_pass_finishes_ordinary_coverage(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            bundle = "a" * 64
            write_json(home / "config.json", {"bundle_sha256": bundle})
            write_json(home / "rotation.json", {"next": 7, "bundle_sha256": bundle,
                       "passes": {MIXED: 4, **{case: 5 for case, _ in CASES}}})

            def exercise(_home, _bundle, case, seed, log):
                self.assertEqual(case, MIXED)
                log.write_text(play_log(case, seed))
                return 0

            with patch("runner.run_remote", side_effect=exercise) as run:
                tick(home)
                tick(home)
                run.assert_called_once()
            self.assertEqual(read_json(home / "status.json")["status"], "coverage_complete")

    def test_a_feeding_pass_requires_an_observed_heal_in_each_mode(self):
        for case in ("survival-feed", "creative-feed"):
            with self.subTest(case=case):
                full_health = dict(OBSERVATIONS[case], healthBefore=20, healthAfter=20)
                self.assertIsNone(verified_play(play_log(case, observations={case: full_health}), case, 119))
                mixed = dict(OBSERVATIONS, **{case: full_health})
                self.assertIsNone(verified_play(play_log(MIXED, observations=mixed), MIXED, 119))
                both = [(case, full_health), (case, OBSERVATIONS[case])]
                proof = verified_play(play_log(case, observations=both), case, 119)
                self.assertEqual(proof["cases"][case]["healed_rounds"], 1)

    def test_generated_circuit_requires_every_goal_and_longer_active_play(self):
        output = play_log(MIXED, 33)
        proof = verified_play(output, MIXED, 33)
        self.assertEqual(set(proof["cases"]), MIXED_CASES)
        self.assertEqual(proof["rounds"], 6)
        self.assertEqual(proof["cases"]["guest-walk"]["sample"]["observation"]["bystander"]["healthAfter"], 20)
        reason = play_reason(proof)
        self.assertIn("health 14 to 17, treats 2 to 1", reason)
        self.assertIn("bystander stayed seated and unhurt", reason)
        self.assertIn("1 original returned", reason)
        for name in MIXED_CASES:
            with self.subTest(missing=name):
                remaining = {key: value for key, value in OBSERVATIONS.items() if key != name}
                self.assertIsNone(verified_play(play_log(MIXED, 33, remaining), MIXED, 33))
        self.assertIsNone(verified_play(output.replace("SECONDS 150", "SECONDS 45"), MIXED, 33))
        without_bystander = dict(OBSERVATIONS, **{"guest-walk": dict(WALK, walkerRole="guest")})
        self.assertIsNone(verified_play(play_log(MIXED, 33, without_bystander), MIXED, 33))

    def test_duration_and_named_rounds_cannot_replace_assertion_evidence(self):
        for case, field, wrong in (
            ("survival-feed", "treatsAfter", 2), ("creative-feed", "treatsAfter", 1),
            ("owner-walk", "dogAdvance", 0), ("guest-walk", "ownerRetained", False),
            ("fetch", "returned", 2), ("sleep-flight", "dawnFlight", "ground"),
        ):
            with self.subTest(case=case):
                observations = {**OBSERVATIONS, case: dict(OBSERVATIONS[case], **{field: wrong})}
                self.assertIsNone(verified_play(play_log(MIXED, 33, observations), MIXED, 33))
        self.assertIsNone(verified_play(play_log(observations={"owner-walk": None}), "owner-walk", 119))
        self.assertIsNone(verified_play(PROOF.replace('"rounds": 1', '"rounds": 2'), "owner-walk", 119))

    def test_proof_requires_exact_case_seed_elapsed_and_clean_exit(self):
        self.assertTrue(verified_play(PROOF, "owner-walk", 119))
        self.assertFalse(verified_play(PROOF, "guest-walk", 119))
        self.assertFalse(verified_play(PROOF, "owner-walk", 120))
        self.assertFalse(verified_play(PROOF.replace("46.0", "44.0"), "owner-walk", 119))
        self.assertFalse(verified_play(PROOF.replace("Quit correctly", ""), "owner-walk", 119))
        self.assertFalse(verified_play(PROOF.replace("MUSHROOM_PLAY_PASS", "MUSHROOM_TEST_FAIL"), "owner-walk", 119))

    @staticmethod
    def linux_rotation(home):
        settings = dict(revision="b" * 40, source_root=str(REPO), addon_sha256="c" * 64)
        write_json(home / "config.json", dict(bundle_sha256="a" * 64, linux_gameplay=settings))
        return settings

    @staticmethod
    def repeat_failure(_home, _settings, _bundle, _case, seed, _seconds, log, *, on_admitted):
        on_admitted()
        message = {"phase": "play", "error": f"Dog still waiting on tick {seed}"}
        log.write_text("[server] MUSHROOM_TEST_FAIL " + json.dumps(message) + "\n")
        return 1

    def test_routine_draw_ranks_a_fresh_scenario_above_a_repeated_failure(self):
        with TemporaryDirectory() as folder, patch("gameplay.run_linux", side_effect=self.repeat_failure):
            home = Path(folder)
            self.linux_rotation(home)
            for index in (0, 4):
                write_json(home / "rotation.json", dict(read_json(home / "rotation.json"), next=index))
                tick(home)
            write_json(home / "rotation.json", dict(read_json(home / "rotation.json"), next=12))
            tick(home)
            report = read_json(home / "status.json")
            self.assertNotEqual(report["case"], "owner-walk")
            self.assertEqual(report["seed"], 131)
            self.assertAlmostEqual(report["expected_novelty"]["owner-walk"], 2/3)
            self.assertEqual(report["expected_novelty"][report["case"]], 1.0)
            self.assertEqual(report["draw"], {"axis": "case", "index": 12, "seed": 131})
            self.assertEqual(read_json(home / "evidence" / report["run"] / "result.json"), report)

    def test_repeated_failure_holds_only_ordinary_work_until_expiry_or_build_change(self):
        with TemporaryDirectory() as folder, patch("runner.time.time", return_value=100) as clock, \
                patch("gameplay.run_linux", side_effect=self.repeat_failure) as worker:
            home = Path(folder)
            settings = self.linux_rotation(home)
            passes = {case: 5 for case, _ in CASES}
            write_json(home / "rotation.json", dict(passes={**passes, MIXED: 0}, bundle_sha256="a" * 64))
            for _ in range(6):
                tick(home)
            self.assertEqual(worker.call_count, 5)
            self.assertEqual(read_json(home / "status.json")["status"], "cooldown")
            self.assertEqual(read_json(home / "rotation.json")["next"], 5)
            clock.return_value += 6 * 3600 + 1
            tick(home)
            self.assertEqual(worker.call_count, 6)
            self.assertEqual(read_json(home / "status.json")["expected_novelty"], {MIXED: 1.0})
            for _ in range(4):
                tick(home)
            settings["revision"] = "d" * 40
            write_json(home / "config.json", dict(bundle_sha256="a" * 64, linux_gameplay=settings))
            tick(home)
            self.assertEqual(worker.call_count, 11)
            self.assertEqual(read_json(home / "status.json")["expected_novelty"], {MIXED: 1.0})

    def test_directed_and_blocked_work_cannot_spend_or_teach_a_routine_draw(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            self.linux_rotation(home)
            request = home / "incident-requests" / ("c" * 16 + ".json")
            request.parent.mkdir()
            write_json(request, dict(case="owner-walk", seed=127, bundle_sha256="a" * 64))
            with patch("gameplay.run_linux", side_effect=self.repeat_failure):
                tick(home)
            self.assertNotIn("expected_novelty", read_json(home / "status.json"))
            self.assertEqual(read_json(home / "rotation.json")["next"], 0)
            with patch("gameplay.run_linux", side_effect=OSError("preflight")):
                tick(home)
            rotation = read_json(home / "rotation.json")
            self.assertEqual(rotation["novelty"]["samples"], [])
            with patch("gameplay.run_linux", side_effect=gameplay.WorkerUnavailable("busy")):
                write_json(home / "rotation.json", dict(rotation, retry_at=0))
                tick(home)
            deferred = read_json(home / "rotation.json")
            self.assertEqual(deferred["next"], rotation["next"])
            self.assertEqual(deferred["novelty"], rotation["novelty"])

    def test_missing_scorer_defers_without_losing_evidence_or_delaying_an_incident(self):
        with TemporaryDirectory() as folder, patch("gameplay.run_linux", side_effect=self.repeat_failure) as worker:
            home = Path(folder)
            self.linux_rotation(home)
            tick(home)
            rotation = read_json(home / "rotation.json")
            with patch.dict(sys.modules, {"information_value": None}):
                tick(home)
                self.assertEqual(worker.call_count, 1)
                self.assertEqual(read_json(home / "status.json")["status"], "cooldown")
                self.assertEqual(read_json(home / "rotation.json"), rotation)
                request = home / "incident-requests" / ("d" * 16 + ".json")
                request.parent.mkdir()
                write_json(request, dict(case="owner-walk", seed=127, bundle_sha256="a" * 64))
                tick(home)
            self.assertEqual(worker.call_count, 2)
            self.assertTrue(read_json(request)["finished"])
            self.assertEqual(read_json(home / "rotation.json")["novelty"], rotation["novelty"])

    def test_failed_case_is_recorded_and_rotation_advances(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            write_json(home / "config.json", {"bundle_sha256": "a" * 64})

            def fail(_home, _bundle, _case, _seed, log):
                log.write_text('[server] MUSHROOM_TEST_FAIL {"phase":"input","error":"Could not interact"}\n')
                return 1

            with patch("runner.run_remote", side_effect=fail):
                tick(home)
            report = read_json(home / "status.json")
            self.assertEqual(report["status"], "failed")
            self.assertIn("Could not interact", report["reason"])
            self.assertEqual(read_json(home / "rotation.json")["next"], 1)
            self.assertEqual(read_json(home / "rotation.json")["retry_at"], 0)
            self.assertEqual(read_json(home / "evidence" / report["run"] / "result.json"), report)

    def test_paused_runner_does_not_contact_worker(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            write_json(home / "config.json", {"rejoin_revision": "a" * 40})
            (home / "paused").touch()
            with patch("runner.run_remote") as launch, patch("rejoin.run") as headless:
                tick(home)
            launch.assert_not_called()
            headless.assert_not_called()
            self.assertEqual(read_json(home / "status.json")["status"], "paused")

    def test_due_rejoin_and_avatar_walk_share_the_existing_cadence(self):
        for joined, walked in ((True, True), (True, False), (False, False)):
            with self.subTest(joined=joined, walked=walked), TemporaryDirectory() as folder:
                home = Path(folder)
                revision = "a" * 40
                write_json(home / "config.json", {"rejoin_revision": revision})
                write_json(home / "rotation.json", {"next": 99, "retry_at": 200, "reason": "old cooldown"})
                (home / "paused").write_text("mushroom-qa-steward\npaused")
                with patch("runner.time.time", return_value=100), patch("rejoin.run", side_effect=[joined, walked]) as worker:
                    tick(home)
                    report = read_json(home / "status.json")
                    directory = home / "evidence" / report["run"]
                    expected_calls = [call(home, revision, directory)]
                    if joined:
                        expected_calls.append(call(home, revision, directory, avatar_walk=True))
                    self.assertEqual(worker.call_args_list, expected_calls)
                    self.assertEqual((report["rejoin_passed"], report["avatar_walk_passed"]), (joined, walked))
                    passed = joined and walked
                    self.assertEqual((report["status"], report["case"], report["trigger"]),
                                     ("passed" if passed else "blocked", rejoin.CASE, "rotation"))
                    self.assertEqual(read_json(directory / "result.json"), report)
                    rotation = read_json(home / "rotation.json")
                    interval = rejoin.CADENCE if passed else rejoin.RETRY
                    self.assertEqual((rotation["next"], rotation["rejoin_next_at"]), (99, 100 + interval))
                    tick(home)
                    self.assertEqual(worker.call_args_list, expected_calls)

    def test_due_portal_probe_uses_the_pinned_gameplay_bundle_and_same_cadence(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            revision, bundle, addon = "a" * 40, "b" * 64, "c" * 64
            write_json(home / "config.json", {"rejoin_revision": revision, "rejoin_portal": True,
                                               "bundle_sha256": bundle,
                                               "linux_gameplay": {"addon_sha256": addon}})
            write_json(home / "rotation.json", {"next": 99, "rejoin_next_at": 0})
            with patch("runner.time.time", return_value=100), patch("rejoin.run", return_value=True) as worker:
                tick(home)
            report = read_json(home / "status.json")
            directory = home / "evidence" / report["run"]
            self.assertEqual(worker.call_args_list, [
                call(home, revision, directory), call(home, revision, directory, avatar_walk=True),
                call(home, revision, directory, companion_bundle=(bundle, addon)),
                call(home, revision, directory, companion_bundle=(bundle, addon), paired=True),
            ])
            self.assertTrue(report["portal_rejoin_passed"])
            self.assertTrue(report["paired_rejoin_passed"])
            self.assertIn("guest tried", report["reason"])
            self.assertIn("rejoined", report["reason"])
            self.assertFalse(report["retail"])
            self.assertEqual(report["portal_addon_sha256"], addon)
            self.assertEqual(read_json(home / "rotation.json")["rejoin_next_at"], 100 + rejoin.CADENCE)

    def test_portal_uses_only_the_exact_installed_addon(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            staging = home / "bundle.zip"
            addon = b"pinned Bedrock addon bytes"
            addon_digest = sha256(addon).hexdigest()
            with ZipFile(staging, "w") as bundle:
                bundle.writestr("mushroom.mcaddon", addon)
            digest = sha256(staging.read_bytes()).hexdigest()
            bundle = staging.rename(home / f"bundle-{digest}.zip")
            self.assertEqual(rejoin.pinned_companion_addon(home, digest, addon_digest), addon)
            with self.assertRaisesRegex(ValueError, "add-on does not match"):
                rejoin.pinned_companion_addon(home, digest, "0" * 64)
            bundle.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "bundle does not match"):
                rejoin.pinned_companion_addon(home, digest, addon_digest)

    def test_portal_receipt_preserves_the_same_player_and_dog_on_both_visits(self):
        client = {"route": "loopback NetherNet"}
        server = {"ownerId": "owner", "dogId": "dog", "ownerDimension": "minecraft:nether",
                  "dogDimension": "minecraft:nether", "sitting": False, "distance": 1.8, "health": 20}
        visits = [{"client": client, "server": server}, {"client": client, "server": dict(server)}]
        for distance in (3.5272499685880585, 4):
            with self.subTest(distance=distance):
                visits[1]["server"]["distance"] = distance
                self.assertTrue(rejoin.verified_portal_rejoin(visits))
        for key, value in (("dogId", "replacement"), ("ownerId", "visitor"),
                           ("dogDimension", "minecraft:overworld"), ("sitting", True),
                           ("distance", float("nan")), ("distance", 4.01), ("health", 17)):
            with self.subTest(key=key):
                self.assertFalse(rejoin.verified_portal_rejoin(
                    [visits[0], {"client": client, "server": dict(server, **{key: value})}]))
        self.assertFalse(rejoin.verified_portal_rejoin([visits[0]]))

    def test_avatar_walk_requires_server_movement_on_a_disposable_target(self):
        start = dict(x=.5, y=-60, z=.5)
        server = dict(player="PicklesBot", start=start, end=dict(start, z=2.7))
        report = dict(client={"route": "loopback NetherNet"}, server=server)
        self.assertTrue(rejoin.verified_avatar_walk(report))
        self.assertFalse(rejoin.verified_avatar_walk(dict(report, server=dict(server, end=start))))
        self.assertFalse(rejoin.verified_avatar_walk(dict(report, server=dict(server, end=dict(start, z=float("nan"))))))
        self.assertFalse(rejoin.verified_avatar_walk(dict(report, client={"route": "test Realm"})))

    def test_server_preflight_preserves_the_failing_assertion(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            write_json(home / "config.json", {"bundle_sha256": "a" * 64})

            def fail(_home, _bundle, _case, _seed, log):
                log.write_text('[server] MUSHROOM_TEST_FAIL Error: Mushroom slept off the doghouse mattress: {"x":6}\n')
                return 1

            with patch("runner.run_remote", side_effect=fail):
                tick(home)
            report = read_json(home / "status.json")
            self.assertEqual(report["status"], "blocked")
            self.assertIn("blocked during server preflight", report["reason"])
            self.assertIn("Mushroom slept off the doghouse mattress", report["reason"])

    def test_linux_gameplay_receipt_names_the_actual_worker_and_input_digests(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            bundle = "a" * 64
            settings = {"source_root": folder, "revision": "b" * 40, "addon_sha256": "c" * 64}
            write_json(home / "config.json", {"bundle_sha256": bundle, "linux_gameplay": settings})

            def run(_home, _settings, _bundle, _case, _seed, _seconds, log, *, on_admitted):
                self.assertEqual(read_json(home / "status.json")["status"], "starting")
                on_admitted()
                self.assertEqual(read_json(home / "status.json")["status"], "running")
                log.write_text(PROOF)
                return 0

            with patch("gameplay.run_linux", side_effect=run) as linux, patch("runner.run_remote") as wsl:
                tick(home)
                linux.assert_called_once()
                self.assertEqual(linux.call_args.args[:6], (home, settings, bundle, "owner-walk", 119, 45))
                wsl.assert_not_called()
            report = read_json(home / "status.json")
            self.assertEqual((report["status"], report["execution_platform"], report["worker"]),
                             ("passed", "linux", rejoin.WORKER))
            self.assertEqual(report["revision"], settings["revision"])
            self.assertEqual(report["addon_sha256"], settings["addon_sha256"])
            self.assertEqual(report["bundle_sha256"], bundle)
            self.assertEqual(report["server_sha256"], rejoin.ARCHIVE_SHA256)
        self.assertEqual(report["gameplay_evidence"]["cases"]["owner-walk"]["sample"]["observation"], WALK)
        self.assertIn("Survival companion follow (1)", report["reason"])

    def test_linux_gameplay_installs_pinned_helpers_beside_runner(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()
            staged = stage_gameplay_tools(home, revision)
            self.assertEqual(staged, home / "source" / revision)
            self.assertEqual(stage_gameplay_tools(home, revision), staged)
            relative = "tools/mushroom-bench/bench_mix.py"
            exact = subprocess.check_output(["git", "show", f"{revision}:{relative}"], cwd=REPO)
            self.assertEqual((staged / relative).read_bytes(), exact)
            self.assertTrue((staged / "tools/mushroom-pool/linux_benchmark.py").is_file())

    def test_linux_gameplay_missing_installed_helpers_defers_instead_of_crashing(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            bundle = "a" * 64
            settings = {"source_root": folder, "revision": "b" * 40, "addon_sha256": "c" * 64}
            write_json(home / "config.json", {"bundle_sha256": bundle, "linux_gameplay": settings})
            with patch.object(sys, "path", list(sys.path)), patch.dict(sys.modules, {"bench_mix": None}):
                tick(home)
            report = read_json(home / "status.json")
            self.assertEqual((report["status"], report["case"], report["seed"]), ("cooldown", "owner-walk", 119))
            self.assertIn("installed Linux benchmark helpers", report["reason"])
            evidence = home / "evidence" / report["run"]
            self.assertEqual(read_json(evidence / "deferred.json"), report)
            self.assertFalse((evidence / "result.json").exists())

    def test_post_release_pair_requests_an_exam_seat_but_yields_to_smoke(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            def admit(pool, wanted, timeout, host, **kwargs):
                self.assertEqual(kwargs, dict(work_type='exam', defer_to_gate=True))
                raise TimeoutError('busy')
            modules = {'bench_mix': SimpleNamespace(request_work=lambda *_: nullcontext()),
                       'worker': SimpleNamespace(admit_workers=admit)}
            with patch.object(sys, 'path', list(sys.path)), patch.dict(sys.modules, modules), \
                    patch('rejoin.linux_worker', return_value=SimpleNamespace(root=home)), \
                    patch.object(gameplay, 'CAPACITY_WAIT_SECONDS', 0), self.assertRaises(gameplay.CapacityUnavailable):
                gameplay.run_linux(home, {'source_root': folder}, 'a' * 64, 'guest-walk', 123, 45,
                                   home / 'pair.log', work_type='exam')

    def test_release_smoke_advertises_priority_only_while_waiting(self):
        demand = []

        @contextmanager
        def request_work(pool, host, role):
            demand.append(role)
            try:
                yield
            finally:
                demand.remove(role)

        def admit(pool, wanted, timeout, host, **kwargs):
            self.assertIn('release', demand)
            self.assertTrue(kwargs['release_smoke'] and kwargs['gate_priority'])
            raise TimeoutError('busy')

        with TemporaryDirectory() as folder:
            home = Path(folder)
            modules = {'bench_mix': SimpleNamespace(request_work=request_work),
                       'worker': SimpleNamespace(admit_workers=admit)}
            with patch.object(sys, 'path', list(sys.path)), patch.dict(sys.modules, modules), \
                    patch('rejoin.linux_worker', return_value=SimpleNamespace(root=home)), \
                    patch.object(gameplay, 'CAPACITY_WAIT_SECONDS', 0), self.assertRaises(gameplay.CapacityUnavailable):
                gameplay.run_linux(home, {'source_root': folder}, 'a'*64, 'owner-walk', 119, 45,
                                   home / 'smoke.log', work_type='exam', gate_priority=True)
            self.assertEqual(demand, [])

    def test_linux_capacity_wait_keeps_demand_and_retries_the_same_request(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            bundle = "a" * 64
            settings = {"source_root": folder, "revision": "b" * 40, "addon_sha256": "c" * 64}
            write_json(home / "config.json", {"bundle_sha256": bundle, "linux_gameplay": settings})
            (home / "incident-requests").mkdir()
            request = home / "incident-requests" / ("b" * 16 + ".json")
            write_json(request, {"case": "guest-walk", "seed": 3872, "bundle_sha256": bundle})
            clock = [100]
            attempts = []
            demand = []

            @contextmanager
            def request_work(_pool, host, role):
                demand.append(("start", host, role))
                try:
                    yield
                finally:
                    demand.append(("end", host, role))

            def unavailable(_pool, _wanted, timeout, host, *, defer_to_gate, work_type, bedrock_waiter=False):
                self.assertEqual(work_type, "exploration")
                self.assertTrue(defer_to_gate)
                self.assertEqual(host, "linux")
                self.assertEqual(bedrock_waiter, bool(attempts))
                expected = [("start", "linux", "exploration")]
                if attempts:
                    expected.append(("start", "linux", "bedrock"))
                self.assertEqual(demand, expected)
                attempts.append(timeout)
                clock[0] += timeout
                raise TimeoutError("No reserved linux benchmark slot")

            modules = {"bench_mix": SimpleNamespace(request_work=request_work),
                       "worker": SimpleNamespace(admit_workers=unavailable)}
            with patch.object(sys, "path", list(sys.path)), patch.dict(sys.modules, modules), \
                    patch("rejoin.linux_worker", return_value=SimpleNamespace(root=home)), \
                    patch("time.monotonic", side_effect=lambda: clock[0]), \
                    patch("time.sleep", side_effect=lambda seconds: clock.__setitem__(0, clock[0] + seconds)), \
                    patch("runner.time.time", side_effect=lambda: clock[0]):
                tick(home)
            report = read_json(home / "status.json")
            self.assertEqual(report["status"], "cooldown")
            self.assertLessEqual(report["retry_at"] - clock[0], 60)
            self.assertGreater(len(attempts), 1)
            self.assertEqual(demand, [("start", "linux", "exploration"), ("start", "linux", "bedrock"),
                                      ("end", "linux", "bedrock"), ("end", "linux", "exploration")])
            self.assertEqual(read_json(request)["seed"], 3872)
            self.assertFalse(read_json(request).get("finished"))
            self.assertFalse((home / "evidence" / report["run"] / "result.json").exists())

    def test_ssh_unavailable_defers_the_same_directed_request(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            bundle = "a" * 64
            write_json(home / "config.json", {"bundle_sha256": bundle})
            (home / "incident-requests").mkdir()
            request = home / "incident-requests" / ("b" * 16 + ".json")
            write_json(request, {"case": "owner-walk", "seed": 119, "bundle_sha256": bundle})
            with patch("runner.time.time", return_value=100), \
                    patch("runner.run_remote", return_value=gameplay.WORKER_UNAVAILABLE) as wsl:
                tick(home)
                report = read_json(home / "status.json")
                self.assertEqual(report["status"], "cooldown")
                self.assertEqual(report["retry_at"], 100 + gameplay.RETRY_SECONDS)
                self.assertFalse(read_json(request).get("finished"))
                evidence = home / "evidence" / report["run"]
                self.assertFalse((evidence / "result.json").exists())
                self.assertEqual(read_json(evidence / "deferred.json"), report)
                tick(home)
                wsl.assert_called_once()

            def retry(_home, _bundle, case, seed, log):
                self.assertEqual((case, seed), ("owner-walk", 119))
                log.write_text(PROOF)
                return 0

            with patch("runner.time.time", return_value=100 + gameplay.RETRY_SECONDS), \
                    patch("runner.run_remote", side_effect=retry):
                tick(home)
            self.assertTrue(read_json(request)["finished"])
            self.assertEqual(read_json(home / "status.json")["status"], "passed")

    def test_directed_incident_replays_once_and_preserves_regular_rotation(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            bundle = "a" * 64
            write_json(home / "config.json", {"bundle_sha256": bundle})
            (home / "incident-requests").mkdir()
            request = home / "incident-requests" / ("a" * 16 + ".json")
            write_json(request, {"case": "guest-walk", "seed": 304, "bundle_sha256": bundle})

            def replay(run_home, pinned_bundle, case, seed, log):
                self.assertEqual(read_json(run_home / "status.json")["incident_id"], request.stem)
                self.assertEqual((pinned_bundle, case, seed), (bundle, "guest-walk", 304))
                log.write_text(play_log(case, seed))
                return 0

            with patch("runner.run_remote", side_effect=replay):
                tick(home)
            report = read_json(home / "status.json")
            self.assertEqual((report["status"], report["incident_id"]), ("passed", request.stem))
            self.assertTrue(read_json(request)["finished"])
            self.assertEqual(read_json(home / "rotation.json")["next"], 0)
            with patch("runner.run_remote", return_value=0) as regularly_scheduled:
                tick(home)
            self.assertEqual(regularly_scheduled.call_args.args[2:4], ("owner-walk", 119))

    def test_directed_scenario_reads_multiverse_and_runs_once(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            home = root / "background-bedrock"
            home.mkdir()
            database = root / "multiverse"
            database.mkdir()
            key = "a" * 24
            selection = {"scenario": "companion-feed", "launch": "background-bedrock:survival-feed", "seed": 14721}
            with sqlite3.connect(database / "audit.sqlite3") as db:
                db.execute("CREATE TABLE records (id,meta,kind,platform,at)")
                db.execute("INSERT INTO records VALUES (?,?,?,?,?)",
                           (key, json.dumps({"selection": selection}), "qa-assignment", LABEL, "today"))
            write_json(home / "config.json", {"bundle_sha256": "a" * 64})

            def replay(_home, _bundle, case, seed, log):
                log.write_text(play_log(case, seed))
                return 0

            with patch("runner.run_remote", side_effect=replay) as worker:
                tick(home)
                self.assertEqual(worker.call_args.args[2:4], ("survival-feed", 14721))
                result = read_json(home / "status.json")
                self.assertEqual((result.get("status"), result.get("assignment_id")), ("passed", key))
                tick(home)
                self.assertEqual(worker.call_args.args[2:4], ("owner-walk", 119))

    def test_feeding_receipt_rejects_zero_tick_or_unaccepted_interactions(self):
        from runner import verified_observation

        valid = {
            "healthBefore": 14, "healthAfter": 17, "maxHealth": 20,
            "treatsBefore": 2, "treatsAfter": 1, "orderedSit": False,
            "interactionAccepted": True, "startedFullHealth": False, "startTick": 100, "endTick": 108,
        }
        self.assertTrue(verified_observation("survival-feed", valid))
        self.assertFalse(verified_observation("survival-feed", {**valid, "interactionAccepted": False}))
        self.assertFalse(verified_observation("survival-feed", {**valid, "endTick": 100}))
        self.assertFalse(verified_observation("survival-feed", {**valid, "endTick": 99}))
        full = {**valid, "healthBefore": 20, "healthAfter": 20, "startedFullHealth": True}
        self.assertTrue(verified_observation("survival-feed", full))


class MacStaysAwake(unittest.TestCase):
    def test_a_check_holds_off_sleep_until_the_runner_exits(self):
        held = []
        with TemporaryDirectory() as home, \
                patch.object(runner, "__file__", str(Path(home) / "runner.py")), \
                patch.object(runner.sys, "platform", "darwin"), \
                patch.object(runner.subprocess, "Popen", side_effect=lambda command: held.append(command)), \
                patch.object(runner, "tick", side_effect=lambda _: self.assertTrue(held)) as ran:
            runner.main()
        ran.assert_called_once()
        self.assertEqual(held, [["/usr/bin/caffeinate", "-is", "-w", str(os.getpid())]])


class PairedRejoin(unittest.TestCase):
    def test_rejects_missed_walk_identity_swap_missing_terrain_or_no_restart(self):
        client = dict(route='loopback NetherNet', gameVersion='1.26.70', protocol=2259, dimension=0,
                      chunk=[1,0], world='local')
        point = dict(x=1, y=2, z=1)
        before = dict(owner='a', dog='d', health=20, players=1, rejoined=False,
                      start=point, end=dict(point,z=4))
        guest = dict(before, players=2, guest='b')
        witness = dict(client, dog="pet")
        family = dict(owner="owner", guest="guest", dog="pet", health=20, ticks=30)
        carry = dict(owner=witness, guest=witness, server=dict(family, guestTried=True, walked=3))
        first = dict(owner=client, guest=client, owner_walk=before, guest_walk=guest, carry=carry)
        second = dict(first, owner_walk=dict(before, rejoined=True), guest_walk=dict(guest, rejoined=True),
                      carry=dict(carry, server=dict(family, followed=True, guestTried=True)))
        self.assertTrue(rejoin.verified_pair([first,second]))
        for change in (dict(guest='a'), dict(guest='c'), dict(owner='other'), dict(dog='new'), dict(health=0),
                       dict(end=point),dict(players=1),dict(rejoined=False),dict(end=dict(point,z=float('nan')))):
            self.assertFalse(rejoin.verified_pair([first,dict(second,guest_walk=dict(second['guest_walk'],**change))]))
        self.assertFalse(rejoin.verified_pair([first,dict(second,guest=dict(client,chunk=[]))]))
        self.assertFalse(rejoin.verified_pair([first,dict(second,owner=dict(client,route='test Realm'))]))
        self.assertFalse(rejoin.verified_pair([first]))
        self.assertFalse(rejoin.verified_pair([first, dict(second, carry={})]))
        for change in (dict(guestTried=False), dict(ticks=2), dict(walked=0), dict(walked=float("nan"))):
            bad = dict(carry, server=dict(carry["server"], **change))
            self.assertFalse(rejoin.verified_pair([dict(first, carry=bad), second]))
        self.assertFalse(rejoin.verified_pair([first, dict(second, carry=dict(carry, server=dict(family, followed=True)))]))
        for change in (dict(guestTried=False), dict(followed=False), dict(ticks=0), dict(health=19), dict(owner="stranger"), dict(dog="clone")):
            bad = dict(carry, server=dict(second["carry"]["server"], **change))
            self.assertFalse(rejoin.verified_pair([first, dict(second, carry=bad)]))
        for change in (dict(dog="clone"), dict(route="test Realm"), dict(chunk=[])):
            self.assertFalse(rejoin.verified_pair([dict(first, carry=dict(carry, guest=dict(witness, **change))), second]))
