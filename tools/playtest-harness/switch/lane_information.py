"""Apply the shared knowledge-store admission policy to the Switch rotation."""

from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
import sys

from lane_soak import native_case_verified

bench = Path(__file__).resolve().parents[2] / 'mushroom-bench'
if bench.is_dir():
    sys.path.insert(0, str(bench))
from information_value import (expected_novelty, recent_outcomes, HEARTBEAT_SECONDS, fingerprint, finish, heartbeat_ready, history,
                               last_heartbeat, reserve, samples)  # noqa: E402


LANE = 'Switch · Bedrock'
GAMEPLAY_SOURCES = ('lane_companion.py', 'lane_lan.py', 'lane_scenarios.py', 'lane_trial.py', 'lane_recovery.py',
                    'local_smoke.py', 'realm_smoke.py', 'retail_fixture.py', 'retail_host.py', 'retail_lead.py',
                    'retail_pair.py', 'retail_windows.ps1', 'switch_checkpoint.py', 'switch_rig.py')


def hash_json(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def gameplay_digest(source):
    return hash_json({name: sha256((source / name).read_bytes()).hexdigest() for name in GAMEPLAY_SOURCES})


@dataclass(frozen=True)
class Case:
    inputs: dict
    seed: int | None
    kind: str


def case_inputs(config, scenario, native_digest):
    native = {key: value for key, value in scenario.items() if key not in (
        'min_interval_seconds', 'timeout_seconds', 'assignment_id', 'first_seed',
    )}
    lan = native.get('lan', {})
    fixture = hash_json({**native, 'lan': {key: value for key, value in lan.items() if key != 'addon_sha256'}})
    seed = scenario.get('first_seed')
    if scenario['kind'] == 'companion' and (type(seed) is not int or not 0 <= seed < 10**9):
        seed = int(fixture[:12], 16) % 10**9
    build = lan.get('addon_sha256') or scenario.get('retail_pair', {}).get('archive_sha256') or 'vanilla'
    return Case({
        'mod_build': build, 'harness': native_digest,
        'minecraft': '/'.join(filter(None, (config['client_version'], lan.get('server_version')))),
        'scenario': scenario['id'], 'fixture': hash_json([fixture, seed]),
        'platform': 'Nintendo Switch', 'lane': LANE,
    }, seed, scenario['kind'])


class SwitchInformation:
    def __init__(self, home, cases, at, evidence):
        self.home, self.cases, self.at = home, cases, at
        with samples(home, write=True) as db:
            pending = db.execute('SELECT run_id,fingerprint FROM qa_sample WHERE lane=? AND finished IS NULL',
                                 (LANE,)).fetchall()
            for run, key in pending:
                path = evidence / run / 'lane-result.json'
                if Path(run).name != run or not path.is_file():
                    continue
                try:
                    receipt = json.loads(path.read_text())
                    dispatch = receipt['dispatch']
                    if receipt['run'] == run and dispatch.get('input_fingerprint') == key:
                        self.record_receipt(db, run, receipt, path)
                except (OSError, KeyError, TypeError, ValueError):
                    continue
            groups = recent_outcomes(db, LANE, at)
            self.gains = {name: expected_novelty(db, case.inputs, at, groups=groups)
                          for name, case in cases.items()}
            self.scores = {name: history(db, fingerprint(case.inputs)) for name, case in cases.items()}
            self.heartbeat_due = heartbeat_ready(db, LANE, at)
            last = last_heartbeat(db, LANE)
        self.next_heartbeat = at if last is None else last + HEARTBEAT_SECONDS

    def allowed(self, blocked, rotation, ready):
        eligible = {name for name, score in self.scores.items() if not score['settled'] and name not in blocked}
        # A due heartbeat uses an otherwise idle lane and never retries a known failure.
        if any(name in ready for name in eligible) or not self.heartbeat_due:
            return eligible, None
        candidates = [name for name, score in self.scores.items() if name not in blocked
                      and (name in ready or rotation.get(name, {}).get('status') == 'passed')
                      and score['settled'] and not score['known_failure']]
        heartbeat = min(candidates, key=lambda name: (rotation.get(name, {}).get('last_pass', 0), name), default=None)
        return eligible | ({heartbeat} if heartbeat else set()), heartbeat

    def changed(self, name, old):
        return old.get('input_fingerprint') != fingerprint(self.cases[name].inputs)

    def admit(self, name, run, now, *, heartbeat=False):
        case = self.cases[name]
        intent = 'heartbeat' if heartbeat else 'routine'
        receipt = self.reserve_case(case, run, now, intent)
        if receipt and not heartbeat:
            receipt['expected_novelty'] = self.gains[name]
        return receipt

    def admit_comparison(self, name, request, now, budget):
        case = self.cases[name]
        seed = request.get('seed')
        inputs = {**case.inputs, 'fixture': hash_json([case.inputs['fixture'], request['stage'], seed, request['pin']])}
        declared = Case(inputs, seed, case.kind)
        return self.reserve_case(declared, request['run'], now, 'gate', purpose=request['id'], budget=budget)

    def reserve_case(self, case, run, now, intent, **exception):
        inputs = case.inputs
        with samples(self.home, write=True) as db:
            allowed = reserve(db, run, inputs, intent, now, **exception)
        if allowed:
            return {'input_fingerprint': fingerprint(inputs), 'qa_intent': intent, 'qa_inputs': inputs,
                    'qa_seed': case.seed, 'qa_kind': case.kind}
        return None

    @staticmethod
    def record_receipt(db, run, report, path):
        dispatch = report.get('dispatch') or {}
        kind = dispatch.get('qa_kind')
        score = None
        if (native_case_verified(run, report)
                and (kind != 'companion' or report.get('variation_seed') == dispatch.get('qa_seed'))):
            score = 'pass' if report['status'] == 'passed' else 'fail'
        finish(db, run, score, report['finished_utc'], path, reason=report.get('reason'),
               kind='mushroom' if kind == 'companion' else 'harness')

    def record(self, run, report, path):
        with samples(self.home, write=True) as db:
            self.record_receipt(db, run, report, path)
