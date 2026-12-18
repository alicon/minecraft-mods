"""Run one scheduled Switch scenario and persist a fair, bounded rotation."""

import argparse
from contextlib import contextmanager, suppress
from datetime import datetime, timezone
import fcntl
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import sqlite3
import sys
import time
from types import SimpleNamespace

from lane_lan import discovery_status, verify_causeway
from lane_companion import verify_companion
from lane_recovery import RigBlocked
import lane_trial
from lane_scenarios import LaneSmoke, assert_idle, verify_local
from realm_smoke import Blocked, preflight, screen_reader
from retail_host import WINDOWS_BOOT_ON_DEMAND, WINDOWS_QA_LEASE_WAIT, windows_boot_on_demand, windows_desktop_blocker
from retail_pair import SCENARIO as RETAIL_PAIR, verified_receipts as retail_receipts, verify_retail_pair
from switch_rig import Capture, Controller, rig_lock

try:
    from bedrock_source import verified_revision
except ImportError:
    verified_revision = None

SCENARIOS = {"local": verify_local, "causeway": verify_causeway, "companion": verify_companion,
             "retail-pair": verify_retail_pair}
REGRESSION_PRIORITY_DELAY = 300
FIXED_PASS_LIMIT = 5


class OperatorHold(Blocked):
    pass


def atomic_json(path, value):
    temporary = path.with_name(f".{path.name}.{os.getpid()}")
    try:
        temporary.write_text(json.dumps(value, indent=2) + "\n")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def read_json(path):
    with suppress(FileNotFoundError):
        return json.loads(path.read_text())
    return {}


@lru_cache(maxsize=1)
def harness_digest():
    checkout = Path(__file__).resolve().parent
    digest = hashlib.sha256()
    for name in ("lane_supervisor.py", "lane_lan.py", "lane_companion.py", "lane_scenarios.py"):
        digest.update((checkout / name).read_bytes())
    return digest.hexdigest()


def case_build(scenario):
    return f"{harness_digest()}:{scenario.get('lan', {}).get('addon_sha256', '')}"


def passed_enough(scenario, outcomes):
    if scenario.get("rescue_roundtrip") or scenario.get("kind") not in ("causeway", "companion"):
        return False
    saved = outcomes.get(scenario["id"], {})
    return saved.get("pass_build") == case_build(scenario) and saved.get("build_passes", 0) >= FIXED_PASS_LIMIT


def reviewed_fixture_changed(scenario, outcome):
    previous = outcome.get("tested_catalog_sha256")
    return previous is not None and previous != scenario_digest(scenario)


def scenario_ready(scenario, outcome, now):
    return outcome.get("retry_at", 0) <= now or reviewed_fixture_changed(scenario, outcome)


def select_scenario(scenarios, state, now, *, unavailable=(), information_value=False, gains=None):
    start = state.get("next", 0) % len(scenarios)
    outcomes = state.get("outcomes", {})
    has_generator = not information_value and any(case.get("rescue_roundtrip") for case in scenarios)
    eligible = []
    for offset in range(len(scenarios)):
        index = (start + offset) % len(scenarios)
        scenario = scenarios[index]
        saved = outcomes.get(scenario["id"], {})
        if (scenario["id"] not in unavailable and scenario_ready(scenario, saved, now)
                and not (has_generator and passed_enough(scenario, outcomes))):
            eligible.append((index, scenario))
    for candidate in eligible:
        scenario = candidate[1]
        outcome = outcomes.get(scenario["id"], {})
        if (scenario.get("kind") != "companion" and outcome
                and now - outcome.get("retry_at", now) >= REGRESSION_PRIORITY_DELAY):
            return candidate
    for candidate in eligible:
        scenario = candidate[1]
        outcome = outcomes.get(scenario["id"], {})
        if scenario.get("kind") == "companion" and (
                not outcome or (scenario.get("assignment_id") and outcome.get("status") == "blocked")):
            return candidate
    if gains:
        return max((item for item in eligible if gains.get(item[1]["id"], 1) > 0),
                   key=lambda item: gains.get(item[1]["id"], 1), default=None)
    for candidate in eligible:
        if candidate[1].get("kind") == "companion":
            return candidate
    if eligible:
        return eligible[0]
    if information_value:
        return None
    # When network cases are backing off, keep exercising the physical rig
    # with the already qualified local copy. Respect a failed copy's cooldown.
    local = verified_local_case(scenarios, outcomes)
    return local if local and local[1]["id"] not in unavailable else None


def verified_source_revision():
    if verified_revision:
        return verified_revision(Path(__file__).resolve().parent, 'lane_supervisor.py')
    return None


def select_switch_rung(scenarios, state, now, *, qa_home, revision=None, unavailable=(), rng=None):
    """Select the next Switch scenario using the shared Bedrock rung ladder and variety generator."""
    bench_dir = Path(__file__).resolve().parents[2] / "mushroom-bench"
    if bench_dir.is_dir() and str(bench_dir) not in sys.path:
        sys.path.insert(0, str(bench_dir))
    import bedrock_rungs

    outcomes = state.get("outcomes", {})
    by_id = {scenario["id"]: (idx, scenario) for idx, scenario in enumerate(scenarios)}
    eligible_ids = [
        scenario["id"] for scenario in scenarios
        if scenario["id"] not in unavailable and scenario_ready(scenario, outcomes.get(scenario["id"], {}), now)
    ]
    if not eligible_ids:
        return None, None
    ladder = bedrock_rungs.load_ladder(platform="switch")
    rev = revision or verified_source_revision() or ""
    rung = bedrock_rungs.select_next_rung(qa_home, rev, ladder, rng=rng, allowed_scenarios=eligible_ids)
    if rung is None:
        return None, None
    target_id = rung["id"] if rung["id"] in by_id else rung.get("scenario_id")
    if target_id not in by_id:
        return None, None
    seed = int(hashlib.sha256(f"{rung['id']}:{int(now)}:{state.get('next', 0)}".encode()).hexdigest()[:8], 16) % 1_000_000_000
    variation = bedrock_rungs.generate_variation(rung, seed)
    return by_id[target_id], {"rung_id": rung["id"], "variation": variation, "rung_label": rung["label"]}


def verified_local_case(scenarios, outcomes):
    return next(((index, scenario) for index, scenario in enumerate(scenarios)
                 if scenario.get("kind") == "local"
                 and outcomes.get(scenario["id"], {}).get("status") == "passed"), None)


def scenario_digest(scenario):
    digest = hashlib.sha256(json.dumps(scenario, sort_keys=True).encode())
    if scenario.get("kind") == "retail-pair":
        source = Path(__file__).resolve().parent
        for name in ("retail_fixture.py", "retail_host.py", "retail_lead.py", "retail_pair.py",
                     "retail_windows.ps1", "local_smoke.py", "lane_recovery.py"):
            digest.update((source / name).read_bytes())
    return digest.hexdigest()


def advance(state, index, scenario, report, now):
    outcomes = state.setdefault("outcomes", {})
    old = outcomes.get(scenario["id"], {})
    catalog = (report.get("dispatch") or {}).get("catalog_sha256")
    previous_catalog = old.get("tested_catalog_sha256")
    previous_failures = old.get("failures", 0)
    if catalog and previous_catalog and catalog != previous_catalog:
        previous_failures = 0
    failures = 0 if report["status"] == "passed" else previous_failures + 1
    # A blocked listing must not monopolize the rig. Each retry remains
    # eligible later, with a bounded delay after consecutive problems.
    retry_at = now + (min(900, 30 * (2 ** min(failures - 1, 5))) if failures
                      else scenario.get("min_interval_seconds", 0))
    build = case_build(scenario)
    passes = old.get("build_passes", 0) if old.get("pass_build") == build else 0
    outcomes[scenario["id"]] = {
        "run": report["run"], "status": report["status"], "reason": report["reason"],
        "failures": failures, "retry_at": retry_at,
        "last_pass": now if report["status"] == "passed" else old.get("last_pass", 0),
        "tested_catalog_sha256": catalog,
        "pass_build": build, "build_passes": passes + int(report["status"] == "passed"),
    }
    fingerprint = (report.get("dispatch") or {}).get("input_fingerprint")
    if fingerprint:
        outcomes[scenario["id"]]["input_fingerprint"] = fingerprint
    state["next"] = index + 1
    return state


@contextmanager
def issue_timeout(seconds):
    restarted = False

    def expired(_signal, _frame):
        phase = "replacement LAN attempt" if restarted else "scenario"
        raise Blocked(f"The {phase} reached its {seconds}-second deadline")

    def restart_once():
        nonlocal restarted
        if not restarted:
            restarted = True
            signal.alarm(seconds)

    old = signal.signal(signal.SIGALRM, expired)
    signal.alarm(seconds)
    try:
        yield restart_once
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old)


@contextmanager
def scheduled_tick(lock_file):
    with lock_file.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
        else:
            yield True


def run_case(config, scenario, runtime, directory, dispatch=None):
    report = {
        "run": directory.name, "scenario": scenario["scenario"], "status": "running",
        "world": scenario["world"], "route": scenario["route"], "platform": "Nintendo Switch",
        "disposable": True, "observed_client_version": config["client_version"],
        "input": "SwitchNet slot 2 over ESP32 Wi-Fi and dock USB",
        "steps": [], "started": time.monotonic(),
    }
    if revision := verified_source_revision():
        report['revision'] = revision
    if dispatch:
        report["dispatch"] = dispatch
        report["scenario_id"] = scenario["id"]
        report["config_sha256"] = scenario_digest(scenario)
        if dispatch.get("rung_id"):
            report["rung_id"] = dispatch["rung_id"]
        if dispatch.get("variation"):
            report["variation"] = dispatch["variation"]
    seed_tag = directory.name.rsplit("-", 1)[-1]
    if seed_tag.startswith("s") and seed_tag[1:].isdigit() and scenario.get("assignment_id"):
        report["assignment_id"] = scenario["assignment_id"]
    args = SimpleNamespace(report_dir=directory, controller_host=config["controller_host"],
                           addon_dir=runtime / "addons",
                           recovery_profile=runtime / "recovery-profile.png", qa_account=config.get("qa_account"),
                           **scenario)
    runner = None
    before_scenario = True

    def check_pause():
        if (runtime / "paused").exists():
            raise OperatorHold("The operator requested the rig. QA yielded at a safe point.")

    try:
        check_pause()
        preflight(config["controller_host"])
        reader = [config["ocr"], "--observe"]
        with Capture(config["capture_host"], directory, ssh_config=config.get("capture_ssh_config")) as capture, \
                Controller(config["controller_host"], 2) as control, \
                screen_reader(reader, detailed=True, alternate=[*reader, "--accelerated"]) as recognize:
            runner = LaneSmoke(args, control, capture, recognize, report)
            with issue_timeout(210):
                assert_idle(runner)
            check_pause()
            before_scenario = False
            with issue_timeout(scenario.get("timeout_seconds", 180)) as restart_once:
                runner.args.restart_lan_attempt_deadline = restart_once
                report["reason"] = SCENARIOS[scenario["kind"]](runner, check_pause)
                if scenario["kind"] == "retail-pair":
                    report["retail_host_verified"] = retail_receipts(directory, report)
                report["status"] = "passed"
    except (Exception, KeyboardInterrupt) as error:
        if isinstance(error, OperatorHold):
            report["status"] = "held"
        else:
            report["status"] = "failed" if isinstance(error, AssertionError) else "blocked"
        if isinstance(error, RigBlocked) or (before_scenario and report["status"] == "blocked"):
            report["failure_scope"] = "rig"
        report["reason"] = str(error) or type(error).__name__
        if report.get("save_and_quit_error"):
            if report["status"] == "held":
                report["status"] = "blocked"
            report["reason"] += " Save & Quit verification also failed. " + report["save_and_quit_error"]
        if runner:
            with suppress(OSError):
                runner.record(report["status"], "")
    finally:
        report["elapsed_seconds"] = round(time.monotonic() - report.pop("started"), 2)
        report["finished_utc"] = datetime.now(timezone.utc).isoformat()
        atomic_json(directory / "report.json", report)
        atomic_json(directory / "lane-result.json", report)
    return report


def mission_dispatch(config, runtime, state, now, make_run, local_only, *, unavailable=(), information_value=False, gains=None):
    if not config.get("mission_jobs"):
        return None, None, None
    home = runtime.parent
    # Installed by the QA app. Use the trusted deployment, alongside control.py.
    source = str(home / "meta-supervisor")
    if source not in sys.path:
        sys.path.insert(0, source)
    import mission

    def receipt_for(run, job_id, scenario):
        if Path(run).name != run:
            return None
        path = Path(config["evidence"]) / run / "lane-result.json"
        try:
            raw = path.read_bytes()
            result = json.loads(raw)
        except (OSError, ValueError):
            return None
        if (result.get("run") != run or result.get("scenario_id") != scenario
                or (result.get("dispatch") or {}).get("job_id") != job_id
                or result.get("disposable") is not True
                or result.get("status") not in ("passed", "failed", "blocked", "held")):
            return None
        if result["status"] == "passed":
            if not result.get("save_and_quit_verified"):
                return None
            if scenario == RETAIL_PAIR:
                if not retail_receipts(path.parent, result):
                    return None
            elif scenario != "local" and not result.get("server_stop_verified"):
                return None
        keys = ("status", "reason", "route", "platform", "input", "world", "elapsed_seconds",
                "observed_client_version", "addon_sha256", "config_sha256", "variation_seed",
                "fixture_sha256", "host_platform", "host_client_version", "host_input", "shared_assertions",
                "host_save_and_quit_verified", "host_exit_verified", "host_save_utc",
                "save_and_quit_verified", "server_stop_verified", "verified_gameplay_seconds",
                "longest_verified_play_seconds")
        return dict({key: result[key] for key in keys if key in result}, path=str(path),
                    sha256=hashlib.sha256(raw).hexdigest())

    platform = "Switch · Bedrock"

    def reconcile():
        mission.recover_attempts(home, platform, receipt_for, time.time())

    reconcile()
    outcomes = state.get("outcomes", {})
    cases = [case for case in config["scenarios"]
             if case["id"] not in unavailable and (not local_only or case["kind"] == "local")]
    eligible = {
        case["id"]: case.get("timeout_seconds", 180) + 300 for case in cases
        if scenario_ready(case, outcomes.get(case["id"], {}), now)
        or outcomes.get(case["id"], {}).get("status") == "passed"
    }
    catalogs = {case["id"]: scenario_digest(case) for case in cases}
    assignment = mission.claim_attempt(home, platform, eligible, make_run, now)
    if assignment:
        assignment["catalog_sha256"] = catalogs[assignment["scenario"]]
        return assignment["scenario"], assignment, reconcile
    if (home / "meta-supervisor/application-paused").exists():
        return None, None, None
    # A fixture with old or missing native proof needs time even during a
    # continuous stream of companion checks.
    has_generator = not information_value and any(case.get("rescue_roundtrip") for case in cases)
    ready = [case["id"] for case in cases if case["id"] in eligible
             and scenario_ready(case, outcomes.get(case["id"], {}), now)
             and not (has_generator and passed_enough(case, outcomes))]
    if ready:
        def changed(name):
            previous = outcomes.get(name, {}).get("tested_catalog_sha256")
            return previous is not None and previous != catalogs[name]

        ready = [name for name in ready if changed(name) or (gains or {}).get(name, 1) > 0]
        if not ready:
            return None, None, None
        selected = min(ready, key=lambda name: (not changed(name), -(gains or {}).get(name, 1),
                                               outcomes.get(name, {}).get("last_pass", 0), name))
        return selected, {
            "selection": "Reviewed fixture changed" if changed(selected) else ("Expected novelty" if gains else "Oldest verified coverage"),
            "catalog_sha256": catalogs[selected], "deferred_scenarios": sorted(set(ready) - {selected}),
        }, None
    return None, None, None


def tick(config, runtime):
    status_path = runtime / "status.json"
    scheduler_path = runtime / "rotation.json"
    windows_offline = windows_boot_on_demand(runtime.parent)

    def report_state(status, reason, **details):
        stamp = datetime.now(timezone.utc).isoformat()
        if status == "running":
            details["pid"] = os.getpid()
        fields = {"status": status, "reason": reason, **details}
        if windows_offline:
            fields["windows_retail"] = WINDOWS_BOOT_ON_DEMAND
        previous = read_json(status_path)
        atomic_json(status_path, {**fields, "observed_at": stamp})
        if not config.get("information_value") or fields != {key: value for key, value in previous.items() if key != "observed_at"}:
            print(stamp, status, reason, flush=True)

    if (runtime / "paused").exists():
        report_state("held", "The operator paused automatic Switch testing.")
        return
    space = shutil.disk_usage(runtime).free
    if space < 2 * 1024**3:
        report_state("blocked", f"Evidence storage has {space // 1024**2} MiB free. Testing needs 2048 MiB.")
        return
    state = read_json(scheduler_path)
    now = time.time()
    outcomes = state.get("outcomes", {})
    learning = None
    heartbeat = None
    unavailable_hosts = (RETAIL_PAIR,) if windows_offline else ()
    skipped = unavailable_hosts
    if config.get("information_value"):
        from lane_information import SwitchInformation, case_inputs, gameplay_digest

        source = Path(__file__).resolve().parent
        native_digest = gameplay_digest(source)
        configured = config['scenarios']
        effective = [lane_trial.select_rescue_policy(config, case, runtime, source) for case in configured]
        try:
            learning = SwitchInformation(runtime.parent,
                                         {case['id']: case_inputs(config, case, native_digest) for case in effective},
                                         now, Path(config['evidence']))
        except sqlite3.Error as error:
            report_state("deferred", "The knowledge store is busy. Switch admission will retry.", detail=type(error).__name__)
            return
        for case in configured:
            old = outcomes.get(case['id'])
            if old and learning.changed(case['id'], old):
                old['retry_at'] = 0
        ready = {case['id'] for case in configured if scenario_ready(case, outcomes.get(case['id'], {}), now)}
        allowed, heartbeat = learning.allowed(unavailable_hosts, outcomes, ready)
        if heartbeat in outcomes and outcomes[heartbeat].get('status') == 'passed':
            outcomes[heartbeat]['retry_at'] = 0
        skipped = tuple(name for name in learning.cases if name not in allowed)
        if not allowed and lane_trial.pending(runtime) is None:
            future = [old.get('retry_at', 0) for name, old in outcomes.items()
                      if name in learning.scores and not learning.scores[name]['settled'] and old.get('retry_at', 0) > now]
            if learning.next_heartbeat > now:
                future.append(learning.next_heartbeat)
            report_state("cooldown", "No Switch scenario can add information before a new input or the next heartbeat.",
                         retry_at=min(future, default=None), settled_scenarios=sorted(skipped))
            return
    rig = state.get("rig", {})
    if rig.get("retry_at", 0) > now:
        report_state("cooldown", rig["reason"], retry_at=rig["retry_at"], failure_scope="rig",
                     attempts=rig.get("attempts"))
        return
    retail = next((case for case in config["scenarios"] if case["id"] == RETAIL_PAIR), None)
    desktop_blocker = WINDOWS_BOOT_ON_DEMAND if windows_offline else None
    if retail and RETAIL_PAIR not in skipped and (scenario_ready(retail, outcomes.get(RETAIL_PAIR, {}), now)
                   or (config.get("mission_jobs") and outcomes.get(RETAIL_PAIR, {}).get("status") == "passed")):
        desktop_blocker = windows_desktop_blocker(runtime.parent)
    waiting_for_windows_lease = desktop_blocker == WINDOWS_QA_LEASE_WAIT
    if waiting_for_windows_lease:
        # The previous worker may still have the Switch in its disposable world.
        unavailable = tuple(case["id"] for case in config["scenarios"])
    else:
        unavailable = (*skipped, RETAIL_PAIR) if desktop_blocker else skipped
    comparison = None if waiting_for_windows_lease else lane_trial.pending(runtime)
    gains = dict(learning.gains) if learning else {}
    if learning and heartbeat:
        gains.pop(heartbeat, None)
    rung_meta = None
    if config.get("rung_ladder") and not comparison:
        selected, rung_meta = select_switch_rung(
            config["scenarios"], state, now, qa_home=runtime.parent, unavailable=unavailable,
        )
    else:
        selected = select_scenario(config["scenarios"], state, now, unavailable=unavailable,
                                   information_value=learning is not None, gains=gains)
    local = None if waiting_for_windows_lease else verified_local_case(config["scenarios"], outcomes)
    if local and local[1]['id'] in unavailable:
        local = None
    if comparison:
        request = comparison[1]
        case_id = lane_trial.scenario_id(request["recipe"], request["stage"])
        planned = next((item for item in config["scenarios"] if item["id"] == case_id), {})
    else:
        planned = selected[1] if selected else {}
    server = planned.get("lan", {}).get("server")
    local_reason = None
    if local and state.get("local_after_lan_exhaustion"):
        local_reason = "Both disposable LAN routes failed."
        report_state("deferred", f"{local_reason} Running the verified local Switch case before retrying LAN.")
        selected, comparison = local, None
    elif server and local:
        discovery = discovery_status(server)
        if discovery != "available":
            local_reason = ("Another Bedrock server owns LAN discovery." if discovery == "occupied"
                            else "The disposable Bedrock guest is unavailable for LAN discovery.")
            report_state("deferred", f"{local_reason} Running the verified local Switch case.")
            selected, comparison = local, None

    if comparison:
        request_dir, request = comparison

        def comparison_case(case_config, scenario, case_runtime, directory):
            if not learning:
                return run_case(case_config, scenario, case_runtime, directory)
            try:
                # The existing comparison plan includes one bounded setup retry per stage.
                admission = learning.admit_comparison(scenario['id'], request, time.time(), 2 * len(lane_trial.STAGES))
            except sqlite3.Error as error:
                raise ValueError('Comparison admission could not read the knowledge store') from error
            if admission is None:
                raise ValueError('The pinned Switch comparison exhausted its declared sample budget')
            result = run_case(case_config, scenario, case_runtime, directory, admission)
            try:
                learning.record(request['run'], result, directory / 'lane-result.json')
            except sqlite3.Error as error:
                print(f'Native comparison receipt pending import: {type(error).__name__}', flush=True)
            return result

        with rig_lock():
            label = ("Check Switch rescue controls" if request["recipe"] == lane_trial.RESCUE_RECIPE
                     else "Compare dry causeway behavior")
            report_state("running", "Claimed the rig for a pinned disposable comparison.",
                         run=request["run"], scenario=label)
            result = lane_trial.execute(config, runtime, Path(__file__).resolve().parent,
                                        request_dir, request, comparison_case if learning else run_case)
            if result.get("lan_transport_exhausted"):
                state["local_after_lan_exhaustion"] = True
                atomic_json(scheduler_path, state)
            report_state(result["status"], result["reason"], run=request["run"],
                         scenario=result.get("scenario", label),
                         failure_scope=result.get("failure_scope"))
        return
    # A zero-gain filler must not prevent an explicit mission from claiming a ready case.
    check_missions = config.get("mission_jobs") and (desktop_blocker or any(
        gain == 0 and name in ready and name not in unavailable for name, gain in gains.items()))
    if selected is None and not check_missions:
        if desktop_blocker:
            report_state("deferred", desktop_blocker)
            return
        earliest = min((outcome["retry_at"] for outcome in outcomes.values() if outcome.get("retry_at", 0) > now),
                       default=None)
        report_state("cooldown", "All configured scenarios are waiting for their next bounded retry.",
                     retry_at=earliest)
        return
    with rig_lock():
        if ((runtime / "paused").exists()
                or (runtime.parent / "meta-supervisor/application-paused").exists()):
            return
        cases = {scenario["id"]: (index, scenario) for index, scenario in enumerate(config["scenarios"])}

        def make_run(scenario_id):
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
            run_id = f"supervised-{scenario_id}-{stamp}"
            scenario = cases[scenario_id][1]
            if learning:
                planned = learning.cases[scenario_id]
                return f'{run_id}-s{planned.seed}' if planned.seed is not None else run_id
            seed = scenario.get("first_seed")
            previous = state.get("outcomes", {}).get(scenario_id, {})
            if scenario.get("rescue_roundtrip"):
                seed = int.from_bytes(hashlib.sha256(run_id.encode()).digest()[:8], "big") % 1_000_000_000
                return f"{run_id}-s{seed}"
            if (scenario.get("kind") == "companion" and previous.get("status") not in {"passed", "failed"}
                    and type(seed) is int and 0 <= seed < 1_000_000_000):
                run_id += f"-s{seed}"
            return run_id

        chosen, dispatch, reconcile = mission_dispatch(config, runtime, state, time.time(), make_run, bool(local_reason),
                                                       unavailable=unavailable, information_value=learning is not None, gains=gains)
        if chosen is None and selected is None:
            report_state("deferred", desktop_blocker or "No new information expected from routine Switch trials.")
            return
        index, scenario = cases[chosen] if chosen else selected
        if rung_meta and chosen is None and not local_reason:
            dispatch = {**(dispatch or {}), **rung_meta, "selection": "Switch rung ladder"}
        if config.get("mission_jobs") and local_reason:
            dispatch = {
                **(dispatch or {}), "selection": "Safe local fallback", "reason": local_reason,
                "catalog_sha256": scenario_digest(scenario),
                "deferred_scenarios": sorted(case["id"] for case in config["scenarios"] if "lan" in case),
            }
        scenario = lane_trial.select_rescue_policy(config, scenario, runtime, Path(__file__).parent)
        run_id = (dispatch or {}).get("run") or make_run(scenario["id"])
        if learning:
            try:
                admission = learning.admit(scenario['id'], run_id, time.time(), heartbeat=scenario['id'] == heartbeat)
            except sqlite3.Error as error:
                report_state("deferred", "The knowledge store is busy. Switch admission will retry.", detail=type(error).__name__)
                return
            if admission is None:
                report_state("deferred", "The selected Switch scenario no longer needs a sample.")
                return
            dispatch = {**(dispatch or {}), **admission, 'catalog_sha256': scenario_digest(scenario)}
        directory = Path(config["evidence"]) / run_id
        directory.mkdir(parents=True)
        report_state("running", "Claimed the rig for a disposable scenario.", run=directory.name,
                     scenario=scenario["scenario"])
        if dispatch:
            result = run_case(config, scenario, runtime, directory, dispatch)
        else:
            result = run_case(config, scenario, runtime, directory)
        if learning:
            try:
                learning.record(run_id, result, directory / 'lane-result.json')
            except sqlite3.Error as error:
                print(f'Native scheduling receipt pending import: {type(error).__name__}', flush=True)
        if reconcile:
            reconcile()
        if scenario.get("kind") == "local":
            state.pop("local_after_lan_exhaustion", None)
        if result.get("lan_transport_exhausted"):
            state["local_after_lan_exhaustion"] = True
        if result.get("failure_scope") == "rig":
            if learning:
                # The same unavailable rig can surface different symptoms on successive probes.
                attempts = rig.get("attempts", 0) + 1
                delay = min(3600, 300 * 2 ** min(attempts - 1, 4))
            else:
                attempts = rig.get("attempts", 0) + 1 if rig.get("reason") == result["reason"] else 1
                delay = min(900, 60 * 2 ** min(attempts - 1, 4))
            state["rig"] = {"reason": result["reason"], "retry_at": time.time() + delay, "attempts": attempts}
            atomic_json(scheduler_path, state)
            report_state("cooldown", result["reason"], run=result["run"],
                         retry_at=state["rig"]["retry_at"], failure_scope="rig", attempts=attempts)
        elif result["status"] != "held":
            state.pop("rig", None)
            atomic_json(scheduler_path, advance(state, index, scenario, result, time.time()))
            report_state(result["status"], result["reason"], run=result["run"], scenario=result["scenario"])
        else:
            report_state(result["status"], result["reason"], run=result["run"], scenario=result["scenario"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    args = parser.parse_args()
    runtime = args.config.parent
    config = read_json(args.config)
    if not config.get("scenarios"):
        parser.error("Configure at least one disposable Switch scenario")
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    with scheduled_tick(runtime / "supervisor.lock") as acquired:
        if not acquired:
            return
        try:
            tick(config, runtime)
        except RuntimeError as error:
            if str(error) != "Another harness process holds the Switch":
                raise
            message = "Another owner holds the shared Switch rig lock."
            atomic_json(runtime / "status.json", {"status":"held", "reason":message,
                "observed_at":datetime.now(timezone.utc).isoformat()})
            print(message, flush=True)


if __name__ == "__main__":
    main()
