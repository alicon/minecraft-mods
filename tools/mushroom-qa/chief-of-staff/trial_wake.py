"""Deliver public trial completions to the registered Codex chief."""
from datetime import datetime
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
Queue = None
if (HERE / "wake_queue.py").is_file():
    sys.path[:0] = [str(HERE), str(HERE / "lib")]
    from wake_queue import Queue

WAKE = "Chief-of-staff wake. Continue the standing charter."
CODEX = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"
REVIEW = Path.home() / "Documents/Codex/claude-qa-handoff/deep/review_trial.sh"
FALLBACK_SECONDS = 1500
BATCH = 8

bench = Path(__file__).resolve().parents[2] / 'mushroom-bench'
if not (bench / 'results.py').is_file():
    bench = QA / 'release-autopilot/source/tools/mushroom-bench'
bench_results = None
if (bench / 'results.py').is_file():
    sys.path.insert(0, str(bench))
    import results as bench_results

review_module = Path(__file__).resolve().parents[1]
if not (review_module / 'visual_review.py').is_file():
    review_module = QA / 'meta-supervisor'
validate_visual_review = None
if (review_module / 'visual_review.py').is_file():
    sys.path.insert(0, str(review_module))
    from visual_review import validate as validate_visual_review


def review_trial(report):
    result = subprocess.run([str(REVIEW), str(report)], capture_output=True, text=True,
                            check=True, timeout=120)
    line = result.stdout.strip()
    stats, separator, summary = line.partition(' | ')
    error, sheet_separator, sheet = summary.partition(' | sheet: ')
    if (bench_results is not None and separator and sheet_separator and bench_results.TRANSPORT.search(error)
            and bench_results.asserted_native_deadline(bench_results.read_log(report, 'game.log'))):
        # Use the benchmark's precedence when the native game closes the bridge at its deadline.
        outcome, reason = bench_results.classify(report, {'status': 'finished', 'log_markers': []}, 1)
        if outcome == 'timeout':
            return f'{stats}{separator}{reason}{sheet_separator}{sheet}'
    return line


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


def has_visual_judgment(report):
    review = report / 'visual-review.json'
    if validate_visual_review is None or review.is_symlink() or not review.is_file():
        return False
    try:
        validate_visual_review(json.loads(review.read_text()), report)
    except (OSError, ValueError, RuntimeError):
        return False
    return True


def standing_trials(offset, since, limit):
    """Read only completed public standing trials from the existing review ledger."""
    ledger = QA / 'tight-loop/ledger.jsonl'
    if not limit or not ledger.is_file():
        return [], offset
    if offset is None or offset > ledger.stat().st_size:
        offset = 0
    reports = []
    roots = [(QA / leaf).resolve() for leaf in ('bench/runs', 'bench/creative')]
    with ledger.open('rb') as stream:
        stream.seek(offset)
        while len(reports) < limit:
            line = stream.readline()
            if not line.endswith(b'\n'):
                break
            offset = stream.tell()
            try:
                row = json.loads(line)
                if not isinstance(row, dict) or row.get('event') != 'trial':
                    continue
                completed = datetime.fromisoformat(row['completed_at']).timestamp()
                report = Path(row['trial']).resolve()
            except (ValueError, TypeError, KeyError):
                continue
            parent = report.parent
            if parent.name == 'reports':
                # The judgment ledger records every Linux settlement. Wake on reviewable findings.
                if not parent.parent.name.endswith('-standing-linux') or not row.get('why'):
                    continue
                parent = parent.parent
            if (completed >= since and parent.name.endswith(('-standing-mac', '-standing-linux'))
                    and report.name.startswith('expedition-survival.') and report.is_dir()
                    and any(report.is_relative_to(root) for root in roots)
                    and not has_visual_judgment(report)):
                reports.append(report)
    return reports, offset


def tick():
    if not STATE.exists() or not (HERE / "wake-thread").exists():
        return
    profile = HERE / "active-profile.json"
    if not profile.exists() or json.loads(profile.read_text()).get("Harness") != "Codex":
        return
    state = json.loads(STATE.read_text())
    seen = set(state["seen"])
    pending = sorted((p for p in PUBLIC.glob("*.complete.json") if p.name not in seen), reverse=True)[:BATCH]
    old_offset = state.get('standing_offset')
    since = state['last_wake'] - FALLBACK_SECONDS if old_offset is None else 0
    standing, offset = standing_trials(old_offset, since, BATCH - len(pending))
    if not pending and not standing and time.time() - state["last_wake"] < FALLBACK_SECONDS:
        if offset != old_offset:
            state['standing_offset'] = offset
            save(state)
        return
    if time.time() < state.get("backoff_until", 0):  # #874: no 15 s retry storms
        return
    thread = (HERE / "wake-thread").read_text().strip()
    # Keep completions on disk while an earlier wake is still queued.
    if Queue is not None:
        with Queue(thread) as queue:
            pending_submissions = list(queue.submissions())
        if len(pending_submissions) >= 50 or any(
                len(item['input']) == 1 and item['input'][0].get('type') == 'text'
                and item['input'][0]['text'].split('\n', 1)[0] == WAKE for item in pending_submissions):
            return
    prompt = [WAKE]
    digest = QA / "meta-supervisor/owner-digest.json"
    if digest.is_file():
        prompt.append(f"Read the current ship, measurement and public frame evidence in {digest}.")
    for path in pending:
        receipt = json.loads(path.read_text())
        report = Path(receipt["report"]).resolve()
        if not report.is_relative_to((QA / "bench/runs").resolve()):
            raise ValueError(f"unexpected public report in {path}")
        prompt.append(f"Read every reported sheet and the public receipt {path.name} before commenting. "
                      + review_trial(report))
        seen.add(path.name)
    for report in standing:
        prompt.append(f"Read the standing trial report at {report} and its sheet before commenting. "
                      + review_trial(report))
    try:
        subprocess.run([CODEX, "queue", "--thread", thread, "--message", "\n".join(prompt),
                        "--resume"], check=True, timeout=30)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        delay = min(1800, max(60, state.get("backoff", 30) * 2))
        state.update(backoff=delay, backoff_until=time.time() + delay)
        save(state)
        raise
    state.update(seen=sorted(seen), standing_offset=offset, last_wake=time.time(), backoff=30, backoff_until=0)
    save(state)


if __name__ == "__main__":
    if sys.argv[1:] == ["register"]:
        register()
    else:
        tick()
