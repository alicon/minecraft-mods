from contextlib import ExitStack
import json
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

from audit import SCHEMA, bug_counts, connect, identity, put
from qa_reports import agent_credit, report_bug, report_fix
from scenarios import assign_scenario, scenario_assignments, scenario_catalog

PLATFORM = "Switch · Bedrock"
FINGERPRINT = "companion-feed.one-meal-heals-original-dog"
NOW = "2026-12-02T06:00:00+00:00"


class AgentCreditTest(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        directory = stack.enter_context(tempfile.TemporaryDirectory())
        self.db = stack.enter_context(connect(Path(directory) / "audit.sqlite3"))
        self.db.executescript(SCHEMA)
        self.baseline = self.receipt("baseline", "failed", artifact="a" * 64)
        self.replay = self.receipt("replay", "passed", artifact="b" * 64)
        self.bug = dict(agent="switch-agent", fingerprint=FINGERPRINT, area="Game and pack",
                        title="A meal did not heal the dog", expected="Heal once", actual="No healing",
                        evidence=self.baseline)

    def receipt(self, run, result, artifact, variation="42", platform=PLATFORM):
        key = identity("test-receipt", run)
        put(self.db, key, "evidence", NOW, platform, run, run_id=run, meta={"qa_proof": {
            "scenario": "companion-feed", "variation": variation, "check": FINGERPRINT,
            "artifact": artifact, "result": result}})
        self.db.commit()
        return key

    def submit_bug(self):
        result = report_bug(self.db, self.bug)
        self.db.commit()
        return result

    def fix_data(self):
        return dict(agent="fix-agent", bug_id=self.submit_bug()["bug_id"], commit="d" * 40,
                    artifact="b" * 64, summary="Use the native hit result", baseline=self.baseline, replay=self.replay)

    def test_credit_preserves_first_discovery_and_deduplicates_observations(self):
        original = self.submit_bug()
        retry = report_bug(self.db, dict(self.bug, agent="another-agent", actual="Different wording"))
        self.db.commit()
        self.assertEqual(original, retry)
        observation = self.receipt("second-lane", "failed", "a" * 64, platform="Mac · Java")
        later = report_bug(self.db, dict(self.bug, agent="another-agent", evidence=observation))
        self.assertEqual(later["bug_id"], original["bug_id"])
        self.assertNotEqual(later["report_id"], original["report_id"])
        self.assertEqual(agent_credit(self.db, "switch-agent")["discoveries"], 1)
        self.assertEqual(agent_credit(self.db, "another-agent")["discoveries"], 0)
        self.assertEqual(agent_credit(self.db, "another-agent")["observations"], 1)

    def test_matching_failure_and_replay_earn_single_fix(self):
        submitted = self.fix_data()
        first = report_fix(self.db, submitted)
        self.db.commit()
        second = report_fix(self.db, dict(submitted, agent="other-agent"))
        self.assertEqual(first, second)
        self.assertEqual(first["status"], "verified")
        self.assertEqual(agent_credit(self.db, "fix-agent")["verified_fixes"], 1)
        self.assertEqual(bug_counts(self.db)["by_type"][PLATFORM], 1)

    def test_unmatched_or_wrong_artifact_stays_pending(self):
        submitted = self.fix_data()
        wrong_replay = self.receipt("wrong-replay", "passed", "b" * 64, "24")
        pending = report_fix(self.db, dict(submitted, replay=wrong_replay))
        self.db.commit()
        self.assertEqual(pending["status"], "submitted")
        pending = report_fix(self.db, dict(submitted, artifact="c" * 64))
        self.assertEqual(pending["status"], "submitted")
        self.assertEqual(bug_counts(self.db)["total"], 0)

    def test_missing_receipt_cannot_claim_discovery(self):
        with self.assertRaisesRegex(ValueError, "unavailable"):
            report_bug(self.db, dict(self.bug, evidence="f" * 24))
        self.assertEqual(agent_credit(self.db, "switch-agent")["discoveries"], 0)

    def test_same_seed_replays_the_same_case(self):
        selection = scenario_catalog(PLATFORM, 71)
        self.assertEqual(selection, scenario_catalog(PLATFORM, "71"))
        self.assertIn(selection["launch"], {"switch:feed", "switch:stay", "switch:rescue"})
        self.assertIsNone(scenario_catalog("Mac · Bedrock", 71)["scenario"])
        with self.assertRaises(ValueError):
            scenario_catalog(PLATFORM, True)

    def test_creative_cases_are_explicit_and_leave_default_seed_choices_intact(self):
        lane = 'Mac · Java'
        catalog = scenario_catalog()
        default_catalog = {**catalog, 'cases': [case for case in catalog['cases'] if case.get('suite') != 'creative']}
        seeds = range(71, 79)
        observed = [scenario_catalog(lane, seed) for seed in seeds]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'scenarios.json'
            path.write_text(json.dumps(default_catalog))
            with patch('scenarios.CATALOG', path):
                self.assertEqual(observed, [scenario_catalog(lane, seed) for seed in seeds])
        selection = scenario_catalog(lane, 71, 'creative-portal-round-trip')
        self.assertEqual(selection['launch'], 'java:portal')
        storm = scenario_catalog(lane, 71, 'creative-thunderstorm')
        self.assertEqual(storm['variation']['id'], 'thunderstorm')

    def test_any_lane_can_receive_a_scenario_plan_once(self):
        assignment = dict(agent="coordinator", platform="Mac · Bedrock", scenario="quiet-city", seed=71)
        first = assign_scenario(self.db, assignment)
        self.db.commit()
        second = assign_scenario(self.db, dict(assignment, agent="other-agent"))
        self.assertEqual(first, second)
        self.assertEqual(scenario_assignments(self.db, "Mac · Bedrock"), [dict(first, latest_result=None)])
        self.assertEqual(first["meta"]["selection"]["scenario"], "quiet-city")
        self.assertIsNone(first["meta"]["selection"]["launch"])


if __name__ == "__main__":
    unittest.main()
