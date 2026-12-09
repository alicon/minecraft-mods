"""Deliver public deep-dive completions to the registered Codex chief."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from uuid import UUID

QA = Path.home() / "Library/Application Support/MushroomQA"
HERE = QA / "chief-of-staff"
PUBLIC = QA / "feature-evidence/deep-dive-mode-191"
STATE = HERE / "trial-wake.json"
CODEX = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"
REVIEW = Path.home() / "Documents/Codex/claude-qa-handoff/deep/review_trial.sh"


def save(state):
    temp = STATE.with_suffix(".tmp")
    temp.write_text(json.dumps(state))
    temp.replace(STATE)


def register():
    thread = str(UUID(os.environ["CODEX_THREAD_ID"]))
    # Establish the initial boundary once. Keep pending work on subsequent launches.
    if not STATE.exists():
        save({
            "seen": [p.name for p in PUBLIC.glob("*.complete.json")],
            "last_wake": time.time(),
        })
    temp = HERE / "wake-thread.tmp"
    temp.write_text(thread)
    temp.replace(HERE / "wake-thread")


def tick():
    if not STATE.exists() or not (HERE / "wake-thread").exists():
        return
    profile = HERE / "active-profile.json"
    if not profile.exists() or json.loads(profile.read_text()).get("Harness") != "Codex":
        return
    state = json.loads(STATE.read_text())
    seen = set(state["seen"])
    pending = sorted(p for p in PUBLIC.glob("*.complete.json") if p.name not in seen)
    if not pending and time.time() - state["last_wake"] < 1500:
        return
    prompt = ["Chief-of-staff wake. Continue the standing charter."]
    digest = QA / "meta-supervisor/owner-digest.json"
    if digest.is_file():
        prompt.append(f"Read the current ship, measurement and public frame evidence in {digest}.")
    for path in pending[:8]:
        receipt = json.loads(path.read_text())
        report = Path(receipt["report"]).resolve()
        if not report.is_relative_to((QA / "bench/runs").resolve()):
            raise ValueError(f"unexpected public report in {path}")
        result = subprocess.run([str(REVIEW), str(report)], capture_output=True, text=True,
                                check=True, timeout=120)
        prompt.append(f"Read every reported sheet and the public receipt {path.name} before commenting. "
                      + result.stdout.strip())
        seen.add(path.name)
    subprocess.run([CODEX, "queue", "--thread", (HERE / "wake-thread").read_text().strip(), "--message", "\n".join(prompt),
                    "--resume"], check=True, timeout=30)
    state.update(seen=sorted(seen), last_wake=time.time())
    save(state)


if __name__ == "__main__":
    if sys.argv[1:] == ["register"]:
        register()
    else:
        tick()
