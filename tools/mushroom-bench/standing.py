#!/usr/bin/env python3
"""Refill the reserved native Java slots from a continuous benchmark roster."""

import argparse
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import suppress
from dataclasses import dataclass
from datetime import datetime, timezone
import fcntl
from itertools import zip_longest
from math import lcm
from pathlib import Path
import re
import signal
import sqlite3
import tempfile
from threading import Event
import time

from bench import DEFAULT_QA_HOME, DEFINITIONS, git
from creative_recurrence import fixture_for, generated_case
from creative_rotation import CreativeRotation
from fixtures import K, cases, now, read_json, sha256, write_json
from history import mac_report
from kb import KNOWLEDGE_DATABASE, SCENARIO_CATALOG, record_creative
from mac_retention import discard_mac_fixture_copy
from regression_guards import GUARDS, regression_guards
from replay import SEGMENT as REPLAY_SEGMENT, reproduction
from results import summarize
from windows_worker import collect_windows_trial, launch_windows_trial
from worker import admit_workers, collect_mac_trial, launch_trial, snapshot, unpack


@dataclass(frozen=True)
class Trial:
    label: str
    revision: str
    rate: int
    name: str
    case: tuple
    creative: str = ''


def roster(plan, definitions, fixtures, *, host=None, reduce_regression_guards=False):
    groups = []
    for group in plan:
        label, revision, rate = (group[key] for key in ('label', 'revision', 'tick_rate'))
        if not re.fullmatch(r'[a-f0-9]{40}', revision) or type(rate) is not int or not 1 <= rate <= 1000:
            raise ValueError(f'Expected an exact commit and a valid tick rate for {label}')
        guards = regression_guards(definitions, host, rate) if reduce_regression_guards else {}
        for name in group['segments']:
            starts = cases(fixtures, definitions[name], K)
            if not starts:
                raise ValueError(f'{name} has no native fixtures')
            cadence = guards[name]['standing_cadence'] if name in guards else 1
            groups.append(([Trial(label, revision, rate, name, case) for case in starts], cadence))
    queued = []
    for cycle in range(lcm(*(cadence for _, cadence in groups))):
        cycle_groups = (group[cycle % cadence::cadence] for group, cadence in groups)
        queued.extend(trial for row in zip_longest(*cycle_groups) for trial in row if trial is not None)
    return queued


def is_starting(root):
    for status in root.glob('expedition-survival.*/status'):
        with suppress(OSError):
            if status.read_text().strip() in {'ready', 'resuming', 'finished', 'failed'}:
                return False
    return True


class Backlog:
    def __init__(self, qa, state_dir, plan_path):
        self.qa = qa
        self.bench = qa / 'bench'
        self.pool = qa / 'dads-beast'
        self.state_dir = state_dir
        self.runtime = qa / 'mac-runtime'
        self.jar = max(self.runtime.glob('mc-agent-mcp-*.jar'), key=lambda jar: jar.stat().st_mtime_ns)
        self.bridge_digest = sha256(self.jar)
        self.suite_digest = sha256(DEFINITIONS)
        self.plan_digest = sha256(plan_path)
        self.definitions = {entry['id']: entry for entry in read_json(DEFINITIONS)}
        plan = read_json(plan_path)
        reduce_guards = plan.get('reduce_regression_guards', False)
        if type(reduce_guards) is not bool:
            raise ValueError('reduce_regression_guards must be true or false')
        self.guard_digest = sha256(GUARDS) if reduce_guards else None
        self.rosters = {host: roster(plan[host], self.definitions, self.bench / 'fixtures',
                                     host=host, reduce_regression_guards=reduce_guards)
                        for host in ('mac', 'windows')}
        self.creative = CreativeRotation(qa, plan['mac_creative']) if 'mac_creative' in plan else None
        if self.creative and not self.rosters['mac']:
            raise ValueError('Creative scout dispatch needs a Mac standing roster')
        revisions = {trial.revision for trials in self.rosters.values() for trial in trials}
        if self.creative:
            revisions.add(self.creative.revision)
        self.archives = {}
        for revision in sorted(revisions):
            if (not re.fullmatch(r'[a-f0-9]{40}', revision)
                    or git('rev-parse', '--verify', f'{revision}^{{commit}}') != revision):
                raise ValueError(f'Unknown exact commit {revision}')
            self.archives[revision] = snapshot(revision, self.bench / 'snapshots')
        self.draining = Event()
        # Graceful shutdown stops claims. Native trials keep their original buffers and deadlines.
        self.native_stop = Event()

    def trial_path(self, trial, run_id):
        lane = 'creative' if trial.creative else 'runs'
        name = trial.creative or trial.name
        return self.bench / lane / trial.revision / name / trial.case[0] / run_id

    def receipt_path(self, trial, run_id):
        if trial.creative:
            return self.trial_path(trial, run_id) / 'creative-result.json'
        return self.bench / 'results' / trial.revision / f'{run_id}.json'

    def creative_trial(self, scenario):
        creative = self.creative
        stage, start = creative.start(scenario)
        return Trial('creative-scout', creative.revision, 20, stage, start, creative=scenario)

    def definition(self, trial):
        return self.creative.definition(trial.name, trial.creative) if trial.creative else self.definitions[trial.name]

    def native_trial(self, host, slot, lease, trial, run_id):
        archive, digest = self.archives[trial.revision]
        root = self.trial_path(trial, run_id)
        segment = self.definition(trial)
        if host == 'windows':
            return launch_windows_trial(archive, digest, self.jar, self.bridge_digest, trial.revision, root,
                                        segment, trial.case, slot, trial.rate, self.native_stop)
        with tempfile.TemporaryDirectory(prefix='mushroom-bench-', dir='/private/tmp') as scratch:
            source = Path(scratch)
            unpack(archive, digest, source, trial.revision)
            return launch_trial(self.runtime, self.jar, trial.revision, source, root, segment, trial.case,
                                slot, lease, trial.rate, self.native_stop)

    def recover(self, host, trial, run_id):
        root = self.trial_path(trial, run_id)
        launch = root / 'launch.json'
        if not launch.is_file():
            return None
        request = read_json(launch)
        segment = self.definition(trial)
        if host == 'windows':
            return collect_windows_trial(root, segment, trial.case, request, self.native_stop)
        return collect_mac_trial(root, request, segment, trial.case, self.native_stop)

    def publish(self, host, trial, run_id, began, result, error=None):
        if result is None:
            fixture, seed, path = trial.case
            result = {'host': host, 'fixture': fixture, 'seed': seed,
                      'origin': self.definition(trial)['start']['origin'],
                      'fixture_sha256': read_json(path / 'fixture.json')['sha256_of_tar'] if path else None,
                      'outcome': 'fail-harness', 'category': error or 'Standing trial lost its launcher receipt',
                      'report': str(self.trial_path(trial, run_id)), 'returncode': None, 'timed_out': False}
        write_json(self.receipt_path(trial, run_id), {
            'revision': trial.revision, 'run_id': run_id, 'tick_rate': trial.rate,
            'chat_debug': False, 'hud_debug': False,
            'started_at': began, 'finished_at': now(), 'launcher_policy': 'rules',
            'snapshot_sha256': self.archives[trial.revision][1], 'bridge_sha256': self.bridge_digest,
            'hosts': [host], 'suite_sha256': self.suite_digest, 'standing_backlog': trial.label,
            **({'scenario': trial.creative} if trial.creative else {}),
            'segments': {trial.name: summarize([result])}, 'headline': {'product_of_pass_rates': None},
        })
        discard_mac_fixture_copy(self.trial_path(trial, run_id), result, self.bench / 'retention.jsonl')
        print(f'{host} settled {run_id} {trial.label} {trial.name}/{trial.case[0]} {result["outcome"]}', flush=True)

    def sync_creative(self, state):
        pending = state.get('creative_imports', {})
        for run_id, path in list(pending.items()):
            path = Path(path)
            try:
                receipt = read_json(path)
                summary, = receipt['segments'].values()
                result, = summary['runs']
                report = Path(result['report'])
                native = mac_report(report)
                if native is not None and native.finished_at:
                    if native.revision != receipt['revision']:
                        raise ValueError('The creative report has a different source revision')
                    if native.outcome == 'pass' and result['outcome'] != 'pass':
                        raise ValueError('The launcher passed without the creative case native witness')
                    if generated_case(self.qa, receipt['scenario']) is not None:
                        fixture, metadata = fixture_for(self.qa, receipt['scenario'])
                        replay = reproduction(fixture, metadata['category'],
                                              {**receipt, 'segments': {REPLAY_SEGMENT: summary}})
                        if not replay['native_restore_verified']:
                            raise ValueError('The creative replay did not verify the original save')
                        write_json(path.with_name('reproduction.json'), replay)
                    recorded = record_creative(self.qa / KNOWLEDGE_DATABASE, receipt['scenario'], [report])
                    write_json(path.with_name('knowledge-import.json'), recorded)
                else:
                    write_json(path.with_name('knowledge-import.json'),
                               {'status': 'unavailable', 'reason': 'No completed native report'})
                del pending[run_id]
            except (OSError, TimeoutError, sqlite3.Error) as error:
                print(f'Mac creative import deferred for {run_id}: {error}', flush=True)
            except (KeyError, ValueError) as error:
                write_json(path.with_name('knowledge-import.json'),
                           {'status': 'rejected', 'reason': str(error)})
                del pending[run_id]

    def run_host(self, host):
        trials = self.rosters[host]
        if not trials:
            return
        state_path = self.state_dir / f'{host}-trials.json'
        identity = {'bridge_sha256': self.bridge_digest, 'suite_sha256': self.suite_digest,
                    'archives': {revision: digest for revision, (_, digest) in self.archives.items()}}
        creative = self.creative if host == 'mac' else None
        if creative:
            identity['creative_catalog_sha256'] = sha256(SCENARIO_CATALOG)
        state = (read_json(state_path) if state_path.exists() else
                 {'next': 0, 'live': {}, 'plan_sha256': self.plan_digest,
                  'regression_guards_sha256': self.guard_digest, 'identity': identity})
        if state['plan_sha256'] != self.plan_digest:
            raise ValueError('Use a new state directory when changing a standing roster')
        if state.get('regression_guards_sha256') != self.guard_digest:
            raise ValueError('Use a new state directory when changing the regression guard roster')
        if state['live'] and state['identity'] != identity:
            raise ValueError('Recover outstanding standing trials with their original bridge and suite')
        state['identity'] = identity
        jobs = {}
        next_creative_import = 0
        with ThreadPoolExecutor() as executor:
            for run_id, entry in list(state['live'].items()):
                scenario = entry.get('creative')
                trial = self.creative_trial(scenario) if scenario else trials[entry['index'] % len(trials)]
                receipt = self.receipt_path(trial, run_id)
                if receipt.is_file():
                    if host == 'mac':
                        result, = read_json(receipt)['segments'][trial.name]['runs']
                        discard_mac_fixture_copy(self.trial_path(trial, run_id), result, self.bench / 'retention.jsonl')
                    if scenario:
                        state.setdefault('creative_imports', {})[run_id] = str(receipt)
                    del state['live'][run_id]
                else:
                    jobs[executor.submit(self.recover, host, trial, run_id)] = (run_id, trial, None)
            write_json(state_path, state)
            while jobs or self.may_admit():
                for future in list(jobs):
                    if not future.done():
                        continue
                    run_id, trial, lease = jobs.pop(future)
                    try:
                        result, error = future.result(), None
                    except (OSError, RuntimeError, ValueError) as failure:
                        result, error = None, f'{type(failure).__name__}: {failure}'
                    finally:
                        if lease is not None:
                            lease.close()
                    self.publish(host, trial, run_id, state['live'][run_id]['started_at'], result, error)
                    if trial.creative:
                        state.setdefault('creative_imports', {})[run_id] = str(self.receipt_path(trial, run_id))
                    del state['live'][run_id]
                    write_json(state_path, state)
                if self.may_admit():
                    starting = (sum(is_starting(self.trial_path(trial, run_id))
                                    for run_id, trial, _ in jobs.values()) if host == 'mac' else 0)
                    try:
                        claims = admit_workers(self.pool, len(trials), 0, host, local_starting=starting,
                                               defer_to_gate=True)
                    except TimeoutError:
                        claims = []
                    for slot, lease in claims:
                        index = state['next']
                        selected = creative.next_selection(state.get('creative_cycle', -1)) if creative else None
                        if selected:
                            scenario, cycle = selected
                            trial = self.creative_trial(scenario)
                            state['creative_cycle'] = cycle
                            entry = {'creative': scenario}
                        else:
                            trial = trials[index % len(trials)]
                            state['next'] += 1
                            entry = {'index': index}
                        run_id = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ') + f'-standing-{host}'
                        state['live'][run_id] = {**entry, 'slot': slot, 'started_at': now()}
                        write_json(state_path, state)
                        jobs[executor.submit(self.native_trial, host, slot, lease, trial, run_id)] = (run_id, trial, lease)
                        print(f'{host} admitted slot {slot} {run_id} {trial.label} {trial.name}/{trial.case[0]} '
                              f'at {trial.rate} TPS', flush=True)
                if creative and state.get('creative_imports') and time.monotonic() >= next_creative_import:
                    self.sync_creative(state)
                    write_json(state_path, state)
                    next_creative_import = time.monotonic() + 30
                if jobs:
                    wait(jobs, timeout=1, return_when=FIRST_COMPLETED)
                elif self.may_admit():
                    self.draining.wait(1)

    def may_admit(self):
        return (not self.draining.is_set() and (self.pool / 'paused').is_file()
                and not (self.state_dir / 'stop-standing').exists())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    parser.add_argument('--state-dir', type=Path, required=True)
    parser.add_argument('--plan', type=Path, required=True)
    args = parser.parse_args()
    args.state_dir.mkdir(parents=True, exist_ok=True)
    with (args.state_dir / 'standing.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        backlog = Backlog(args.qa_home, args.state_dir, args.plan)
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, lambda *_: backlog.draining.set())
        print('Standing benchmark archives verified. Waiting for admission.', flush=True)
        with ThreadPoolExecutor(max_workers=2) as executor:
            for future in [executor.submit(backlog.run_host, host) for host in ('mac', 'windows')]:
                future.result()


if __name__ == '__main__':
    main()
