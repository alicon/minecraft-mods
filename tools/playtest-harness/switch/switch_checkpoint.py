"""Publish a concise rendered Switch result for the local hourly QA reviewer."""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

CHECKPOINT = (Path.home() / "Library/Application Support/MushroomQA/hourly-review"
              / "switch-checkpoint.json")


def publish(report_path, checkpoint=CHECKPOINT):
    report = json.loads(report_path.read_text())
    if report.get("platform") != "Nintendo Switch" or report.get("status") not in {
        "passed", "failed", "blocked",
    }:
        raise ValueError("Expected a finished Nintendo Switch report")
    scenario = "staged Field Guide" if report.get("expected_guide_text") else f'{report["route"]} smoke'
    snapshot = {
        "observed_at_utc": datetime.fromtimestamp(
            report_path.stat().st_mtime, timezone.utc,
        ).isoformat(),
        "platform": report["platform"],
        "client_version": report.get("observed_client_version"),
        "route": report["route"],
        "input": report["input"],
        "world": report["world"],
        "scenario": report.get("scenario", scenario),
        "disposable": report.get("disposable", False),
        "campaign_progress": report.get("campaign_progress"),
        "status": report["status"],
        "reason": report.get("reason"),
        "observations": [step["name"] for step in report["steps"]],
    }
    if report.get("run"):
        snapshot["run"] = report["run"]
    checkpoint.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", dir=checkpoint.parent, delete=False) as output:
        json.dump(snapshot, output, indent=2)
        output.write("\n")
    os.replace(output.name, checkpoint)
    return snapshot


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    publish(args.report)
