#!/usr/bin/env python3
"""Refill the reserved native Java slots from a continuous benchmark roster."""

import argparse
from collections import Counter, defaultdict
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import ExitStack, suppress
from dataclasses import dataclass, replace
from datetime import datetime, timezone
import fcntl
from itertools import zip_longest
import json
from math import lcm
from pathlib import Path
from random import Random
import re
import signal
import sqlite3
import subprocess
import tempfile
from threading import Event
from typing import Optional
import time
from uuid import UUID

from bench import DEFAULT_QA_HOME, DEFINITIONS, git
from creative_recurrence import next_replay, replay_case
from creative_rotation import CreativeRotation, NATIVE_PROOF
from display_profile import display_runtime
from gate_runtime import prepare_linux_revisions
from fixtures import (K, add_practice_fixtures, cases, has_harvested_start, now, practice_cases, practice_start_summary,
                      read_json, sha256, write_json)
from history import mac_report
from information_value import HEARTBEAT_SECONDS, fingerprint, heartbeat_ready, history, reserve, samples
from java_information import (chat_debug_value, choose_trial, hud_debug_value, java_inputs, needs_rig_review,
                              record_java_result, world_identity)
from java_priority import JavaEvidence
from thermostat import heat_requests_variety
from kb import (KNOWLEDGE_DATABASE, SCENARIO_CATALOG, public_creative_path, public_creative_report,
                record_creative)
from ladders import (MAINTENANCE_INTERVAL, from_scratch_ready, load_practice_catalog, load_roster,
                     rung_progress, rung_weights)
from linux_worker import launch_linux_trial, recover_linux_trial
from mac_retention import MAC_DISK_CEILING_PERCENT, discard_mac_fixture_copy, volume_has_room
from postmortem_metrics import record_trial
from regression_guards import END_ENTRY, GUARDS, regression_guards
from replay import SEGMENT as REPLAY_SEGMENT, reproduction
from results import record_chat_condition, record_hud_condition, summarize
from review_backpressure import ReviewBackpressure
from windows_worker import collect_windows_trial, launch_windows_trial
from world_variety import fresh_seed, recent_worlds, record_world, seed_case

FAST_FAILURE_LIMIT = 5
FAST_FAILURE_PAUSE = 600
from worker import REPO, admit_workers, benchmark_slots, collect_mac_trial, launch_trial, snapshot, unpack
from bench_mix import request_work


HOSTS = ('mac', 'windows', 'linux')
TRIAL_MIX_SHARES = {'balanced': 65, 'noelle-first': 75, 'bug-hunter': 85, 'dragon-push': 20}
NATURAL_ROUTE = 'expedition-from-scratch'
NATURAL_WITNESS = 'Expedition Survival dragon victory reopened and archived:'
NATURAL_DEFINITION = {
    'id': NATURAL_ROUTE, 'stage': 'expedition', 'max_ticks': 300_000,
    'start': {'kind': 'fresh', 'origin': 'natural'},
    'pass': {'status': 'finished', 'native_markers': [NATURAL_WITNESS],
             'log_markers': ['Benchmark native | ' + NATURAL_WITNESS]},
}


@dataclass(frozen=True)
class Trial:
    label: str
    revision: str
    rate: int
    name: str
    case: tuple
    creative: str = ''
    heartbeat_only: bool = False
    exploration: bool = False
    kit_cycle: Optional[int] = None


def roster(plan, definitions, fixtures, *, host=None, reduce_regression_guards=False, ladder=None):
    groups = []
    for group in plan:
        label, revision, rate = (group[key] for key in ('label', 'revision', 'tick_rate'))
        if not re.fullmatch(r'[a-f0-9]{40}', revision) or type(rate) is not int or not 1 <= rate <= 1000:
            raise ValueError(f'Expected an exact commit and a valid tick rate for {label}')
        guards = regression_guards(definitions, host, rate) if reduce_regression_guards else {}
        for name in group['segments']:
            starts = ladder.starts[name] if ladder else cases(fixtures, definitions[name], K)
            if not starts:
                raise ValueError(f'{name} has no native fixtures')
            cadence = guards[name]['standing_cadence'] if name in guards else 1
            groups.append(([Trial(label, revision, rate, name, case,
                                  heartbeat_only=group.get('heartbeat_only', False)) for case in starts], cadence))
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


def creative_eligibility(qa, plan):
    """Give scenario scout the same creative inputs that standing uses."""
    rotation = CreativeRotation(qa, plan['mac_creative'])
    jar = max((qa / 'mac-runtime').glob('mc-agent-mcp-*.jar'), key=lambda path: path.stat().st_mtime_ns)
    bridge = sha256(jar)
    new_inputs_only = plan.get('new_inputs_only', False)
    managed = {name: rotation.stage(name) for name in rotation.adapters if rotation.stage(name) in NATIVE_PROOF}
    try:
        replay = next_replay(qa)
    except (OSError, KeyError, ValueError, sqlite3.Error) as error:
        print(f'Creative checkpoint preparation deferred: {type(error).__name__}', file=sys.stderr)
        replay = None
    replay_input = {'replay': replay} if replay else {}
    if plan.get('information_value') and plan.get('world_variety', True):
        return {'managed': list(rotation.adapters), 'eligible': list(managed), 'fingerprints': {}, **replay_input}
    available, heartbeat, inputs = [], [], {}
    with samples(qa, write=True) as db:
        due = heartbeat_ready(db, 'Mac · Java', time.time())
        for name, stage in managed.items():
            trial = Trial('creative-scout', rotation.revision, 20, stage,
                          (f'seed-{rotation.seed}', rotation.seed, None), creative=name)
            cycles = range(len(rotation.kits[name])) if name in rotation.kits else [None]
            for cycle in cycles:
                definition = rotation.definition(stage, name, kit_cycle=cycle)
                definition = {**definition, 'environment': {
                    **definition.get('environment', {}), 'MUSHROOM_EXPEDITION_HUD_DEBUG': '1',
                }}
                key = fingerprint(java_inputs(trial, definition, 'mac', bridge))
                inputs.setdefault(name, key)
                if needs_rig_review(db, key):
                    continue
                score = history(db, key)
                if not score['settled'] and (not new_inputs_only or not score['n']):
                    available.append(name)
                    break
                if due and score['settled'] and not score['known_failure'] and name not in heartbeat:
                    heartbeat.append(name)
    return {'managed': list(managed), 'eligible': available or heartbeat, 'fingerprints': inputs, **replay_input}


class Backlog:
    def __init__(self, qa, state_dir, plan_path, *, creative_share=None, trial_mix_file=None):
        self.qa = qa
        self.bench = qa / 'bench'
        self.pool = qa / 'dads-beast'
        self.state_dir = state_dir
        self.runtime = qa / 'mac-runtime'
        self.jar = max(self.runtime.glob('mc-agent-mcp-*.jar'), key=lambda jar: jar.stat().st_mtime_ns)
        self.bridge_digest = sha256(self.jar)
        self.suite_digest = sha256(DEFINITIONS)
        self.plan_digest = sha256(plan_path)
        self.core = {entry['id']: entry for entry in read_json(DEFINITIONS)}
        self.definitions = dict(self.core)
        plan = read_json(plan_path)
        self.observer_thread = UUID(plan['mac_observer_thread']) if 'mac_observer_thread' in plan else None
        self.information_value = plan.get('information_value', False)
        if type(self.information_value) is not bool:
            raise ValueError('information_value must be true or false')
        self.confirm_public_failures = plan.get('confirm_public_failures') is True
        self.new_inputs_only = plan.get('new_inputs_only', False)
        if type(self.new_inputs_only) is not bool or (self.new_inputs_only and not self.information_value):
            raise ValueError('new_inputs_only requires information-value scheduling')
        reduce_guards = plan.get('reduce_regression_guards', False)
        if type(reduce_guards) is not bool:
            raise ValueError('reduce_regression_guards must be true or false')
        self.guard_digest = sha256(GUARDS) if reduce_guards else None
        self.pins = read_json(self.pool / 'pool-config.json').get('fleet_campaign_rollout', {})
        self.ladders = {}
        self.practice_hosts = set()
        self.practice_successors = {}
        for host in HOSTS:
            if plan.get('ladder_version') is not None and plan.get(host):
                if plan.get('practice_pools'):
                    ladder = load_practice_catalog(qa, host, plan['ladder_version'], self.definitions)
                    if len(plan[host]) != 1 or plan[host][0]['segments'] != ['all']:
                        raise ValueError('Public practice needs one exact lane pin and every prepared rung')
                    self.practice_hosts.add(host)
                    milestones = {spec['transition'][0]: spec for spec in ladder.definitions.values()
                                  if spec.get('milestone_pass')}
                    self.practice_successors[host] = {
                        spec['id']: milestones[spec['transition'][1]]
                        for spec in milestones.values() if spec['transition'][1] in milestones
                    }
                else:
                    ladder = load_roster(qa, host, plan['ladder_version'], self.definitions)
                if any(definition['start']['origin'] != 'assisted' for definition in ladder.definitions.values()):
                    raise ValueError('Standing ladder practice needs prepared starts throughout')
                self.ladders[host] = ladder
        for ladder in self.ladders.values():
            self.definitions.update(ladder.definitions)
        self.rosters = {}
        for host in HOSTS:
            groups = plan.get(host, [])
            ladder = self.ladders.get(host)
            if host in self.practice_hosts:
                group, = groups
                rate = group['tick_rate']
                if type(rate) is not int or not 1 <= rate <= 1000:
                    raise ValueError('Expected a valid tick rate for prepared practice')
                self.rosters[host] = [Trial(group['label'], group['revision'], rate, name, (None, None, None))
                                      for name in ladder.definitions]
            else:
                self.rosters[host] = roster(groups, self.definitions, self.bench / 'fixtures',
                                            host=host, reduce_regression_guards=reduce_guards, ladder=ladder)
        if not self.information_value:
            if self.practice_hosts:
                raise ValueError('Public practice needs information-value scheduling')
            if any(trial.heartbeat_only for trials in self.rosters.values() for trial in trials):
                raise ValueError('Heartbeat-only groups require information-value scheduling')
        self.creative = CreativeRotation(qa, plan['mac_creative']) if 'mac_creative' in plan else None
        # #875: the Noelle lane can run creative scenarios on Linux too (same Java scenarios).
        self.creative_hosts = set(plan.get('creative_hosts', ['mac']))
        if not self.creative_hosts <= set(HOSTS):
            raise ValueError('creative_hosts names an unknown host')
        if self.creative and not self.rosters['mac']:
            raise ValueError('Creative scout dispatch needs a Mac standing roster')
        revisions = {trial.revision for trials in self.rosters.values() for trial in trials}
        if self.creative:
            revisions.add(self.creative.revision)
        self.archives = {}
        self.native_revisions = {}
        self.world_variety = plan.get('world_variety', True)
        self.creative_share = creative_share
        self.trial_mix_file = trial_mix_file
        if creative_share is not None and (not 0 < creative_share < 100
                                           or not (self.creative and self.information_value and self.world_variety)):
            raise ValueError('A creative share requires a percentage from 1 to 99 and a fresh-world creative roster')
        for revision in sorted(revisions):
            if (not re.fullmatch(r'[a-f0-9]{40}', revision)
                    or git('rev-parse', '--verify', f'{revision}^{{commit}}') != revision):
                raise ValueError(f'Unknown exact commit {revision}')
            native_revision = display_runtime(REPO, revision, chat=True)
            self.native_revisions[revision] = native_revision
            self.archives[revision] = snapshot(native_revision, self.bench / 'snapshots')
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

    def creative_trial(self, scenario, seed=None, kit_cycle=None):
        creative = self.creative
        if checkpoint := replay_case(self.qa, scenario):
            return Trial('creative-scout', creative.revision, 20, checkpoint.metadata['stage'],
                         ('saved-checkpoint', checkpoint.metadata['seed'], checkpoint.fixture),
                         creative=scenario, exploration=True)
        seed = creative.seed if seed is None else seed
        return Trial('creative-scout', creative.revision, 20, creative.stage(scenario),
                     (f'seed-{seed}', seed, None), creative=scenario, exploration=True, kit_cycle=kit_cycle if scenario in creative.kits else None)

    def definition(self, trial, host=None):
        if trial.creative:
            definition = self.creative.definition(trial.name, trial.creative, kit_cycle=trial.kit_cycle)
        else:
            definition = NATURAL_DEFINITION if trial.name == NATURAL_ROUTE else self.definitions[trial.name]
        if trial.revision not in getattr(self, 'native_revisions', {}):
            return definition
        environment = {'MUSHROOM_EXPEDITION_LIVE_VIEW': '1', **definition.get('environment', {}),
                       'MUSHROOM_EXPEDITION_HUD_DEBUG': '1'}
        # Both hosts send their recordings to the Mac. Sample background scouts
        # budgeted for more than a Minecraft day when the collection disk is tight.
        background = trial.heartbeat_only or trial.label == 'world-exploration'
        long_scout = trial.label == 'creative-scout' and definition.get('max_ticks', 0) > 24000
        if (background and host == 'linux') or (
                (background or long_scout) and host in ('mac', 'linux')
                and not volume_has_room(self.qa, MAC_DISK_CEILING_PERCENT - 1)):
            environment.setdefault('MUSHROOM_DEEP_DIVE_PERIOD', '12')
        pin = getattr(self, 'pins', {}).get(host, {})
        if ((pin.get('exact_revision') == trial.revision or host in getattr(self, 'practice_hosts', set()))
                and (pin.get('walking_profile') or {}).get('driver') == 'baritone'):
            environment['MUSHROOM_EXPEDITION_WALK_DRIVER'] = 'baritone'
        return {**definition, 'environment': environment}


    def native_trial(self, host, slot, lease, trial, run_id):
        archive, digest = self.archives[trial.revision]
        root = self.trial_path(trial, run_id)
        segment = self.definition(trial, host)
        if successor := self.practice_successor(host, trial):
            pool = self.ladders[host].root / 'practice'
            if not has_harvested_start(pool, successor, trial.case[1], trial.case[0]):
                segment = {**segment, 'environment': {**segment.get('environment', {}),
                           'MUSHROOM_BENCH_PRACTICE_NEXT_START': successor['benchmark_start']}}
        revision = self.native_revisions[trial.revision]
        if host == 'windows':
            return launch_windows_trial(archive, digest, self.jar, self.bridge_digest, revision, root,
                                        segment, trial.case, slot, trial.rate, self.native_stop)
        if host == 'linux':
            if revision != trial.revision:
                prepare_linux_revisions(self.qa, trial.revision, [revision])
            return launch_linux_trial(self.pool, digest, None, revision, root,
                                      segment, trial.case, slot, trial.rate, self.native_stop, watch=segment.get('environment', {}).get('MUSHROOM_EXPEDITION_LIVE_VIEW') != '0')
        pin = self.pins.get('mac', {})
        profile = pin.get('walking_profile') or {}
        if ((pin.get('exact_revision') == trial.revision or host in getattr(self, 'practice_hosts', set()))
                and profile.get('driver') == 'baritone'):
            walking_digest = profile['baritone_sha256']
            artifact = self.runtime / f'baritone-{walking_digest}.jar'
            if sha256(artifact) != walking_digest:
                raise ValueError('The Mac production Baritone artifact differs from its pin')
            segment.update(baritone_sha256=walking_digest)
            segment['environment'].update(MUSHROOM_EXPEDITION_BARITONE_JAR=str(artifact),
                                          MUSHROOM_EXPEDITION_WALK_DRIVER='baritone')
        with tempfile.TemporaryDirectory(prefix='mushroom-bench-', dir='/private/tmp') as scratch:
            source = Path(scratch)
            unpack(archive, digest, source, revision)
            observer = {'observer_thread': self.observer_thread} if self.observer_thread else {}
            return launch_trial(self.runtime, self.jar, revision, source, root, segment, trial.case,
                                slot, lease, trial.rate, self.native_stop, **observer)

    def practice_successor(self, host, trial):
        return getattr(self, 'practice_successors', {}).get(host, {}).get(trial.name)

    def harvest_practice(self, host, trial, result):
        successor = self.practice_successor(host, trial)
        if successor is None or result['outcome'] != 'pass':
            return
        manifest = Path(result['report']) / 'prepared-next/restore.json'
        if not manifest.is_file():
            return
        try:
            if int(read_json(manifest)['seed']) != trial.case[1]:
                raise ValueError('The native handoff came from a different seed')
            pool = self.ladders[host].root / 'practice'
            for archive in add_practice_fixtures(self.qa, pool, successor, [manifest],
                                                 harvested=True, from_start=trial.case[0]):
                print(f'{host} harvested {successor["id"]}/{archive.name}', flush=True)
        except (OSError, ValueError, KeyError) as error:
            print(f'{host} practice handoff skipped: {error}', flush=True)

    def recover(self, host, trial, run_id):
        root = self.trial_path(trial, run_id)
        if host == 'linux':
            return recover_linux_trial(self.pool, root, self.native_stop) if (root / 'linux-job.json').is_file() else None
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
        definition = self.definition(trial)
        chat_debug = chat_debug_value(definition) != '0'
        hud_debug = hud_debug_value(trial.revision, definition) == '1'
        result = record_hud_condition(result, hud_debug)
        result = record_world(record_chat_condition(result, chat_debug), trial.case[1])
        self.harvest_practice(host, trial, result)
        finished = now()
        qa_home = self.bench.parent
        record_trial(qa_home, trial.revision, trial.name, result, finished)
        native_rev = getattr(self, 'native_revisions', {}).get(trial.revision, trial.revision)
        write_json(self.receipt_path(trial, run_id), {
            'revision': trial.revision, 'run_id': run_id, 'tick_rate': trial.rate,
            **({'native_revision': native_rev} if native_rev != trial.revision else {}),
            'chat_debug': chat_debug, 'hud_debug': hud_debug,
            'started_at': began, 'finished_at': finished, 'launcher_policy': 'rules',
            'observer_handoff': result.get('observer_handoff', False),
            'snapshot_sha256': self.archives[trial.revision][1], 'bridge_sha256': self.bridge_digest,
            'hosts': [host], 'suite_sha256': self.suite_digest, 'standing_backlog': trial.label,
            **({'live_view': result.get('owner_live_view', False), 'platform': 'linux'} if host == 'linux' else {}),
            **({'scenario': trial.creative} if trial.creative else {}),
            **({'kit_id': result['kit_id']} if result.get('kit_id') else {}),
            'segments': {trial.name: summarize([result])}, 'headline': {'product_of_pass_rates': None},
        })
        discard_mac_fixture_copy(self.trial_path(trial, run_id), result, self.bench / 'retention.jsonl')
        print(f'{host} settled {run_id} {trial.label} {trial.name}/{trial.case[0]} {result["outcome"]}', flush=True)

    def sync_creative(self, state):
        pending = state.get('creative_imports', {})
        for run_id, path in list(pending.items()):
            path = Path(path)
            if not public_creative_path(path):
                # Do not open a protected receipt or write a sidecar in its directory.
                del pending[run_id]
                continue
            try:
                receipt = read_json(path)
                summary, = receipt['segments'].values()
                result, = summary['runs']
                report = Path(result['report'])
                if (any(row.get('private') or row.get('sealed')
                        or not isinstance(row.get('environment', {}), dict)
                        or row.get('environment', {}).get('MUSHROOM_EXPEDITION_PRIVATE_RUN') == '1'
                        for row in (receipt, result)) or not public_creative_report(report)):
                    raise ValueError('Creative intake requires public native evidence')
                host = result.get('host', 'mac')
                if (host not in ('mac', 'linux') or receipt.get('hosts', [host]) != [host]
                        or receipt.get('platform', host) != host):
                    raise ValueError('Creative evidence has inconsistent native host labels')
                native = mac_report(report)
                if native is not None and native.finished_at:
                    if native.revision != receipt.get('native_revision', receipt['revision']):
                        raise ValueError('The creative report has a different source revision')
                    if native.outcome == 'pass' and result['outcome'] != 'pass':
                        raise ValueError('The launcher passed without the creative case native witness')
                    verified = None
                    if checkpoint := replay_case(self.qa, receipt['scenario']):
                        verified = reproduction(checkpoint.fixture, checkpoint.metadata['category'], {
                            **receipt, 'revision': native.revision,
                            'segments': {REPLAY_SEGMENT: {'runs': [{
                                **result, 'category': native.category, 'outcome': native.outcome,
                            }]}},
                        })
                        if not verified['native_restore_verified']:
                            raise ValueError('The Creative replay did not verify the original checkpoint')
                        write_json(path.with_name('reproduction.json'), verified)
                        if verified['reproduced'] is None:
                            raise ValueError('The Creative replay has no conclusive native verdict')
                    recorded = record_creative(self.qa / KNOWLEDGE_DATABASE, receipt['scenario'], [report], host=host,
                                               baritone_sha256=result.get('baritone_sha256'), archived_replay=verified)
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

    def target_creative_share(self):
        fallback = getattr(self, 'creative_share', None)
        if fallback is not None and getattr(self, 'trial_mix_file', None) is not None:
            with suppress(OSError, ValueError, TypeError):
                settings = read_json(self.trial_mix_file)
                if isinstance(settings, dict) and isinstance(settings.get('trial_mix'), str):
                    return TRIAL_MIX_SHARES.get(settings['trial_mix'], fallback)
        return fallback

    def confirmation_trial(self, db, trials, state, host, active, at, evidence):
        """Spend at most one in five routine starts confirming a fresh public failure."""
        from java_information import JAVA_LANES
        lane = JAVA_LANES[host]
        recent = db.execute("""SELECT purpose FROM qa_sample WHERE lane=? AND intent='routine'
                               ORDER BY started DESC LIMIT 4""", (lane,))
        if any(purpose and purpose.startswith('confirm:') for purpose, in recent):
            return None
        rows = db.execute("""
            SELECT run_id, fingerprint, identity FROM qa_sample JOIN qa_sample_world USING (run_id)
            WHERE lane=? AND intent='routine' AND purpose IS NULL AND outcome='fail'
              AND started >= ? AND run_id LIKE ? ORDER BY started DESC LIMIT 32
        """, (lane, at - 86400, '%-standing-' + host))
        for run, key, identity in rows:
            if key in active or not identity.startswith('{'):
                continue
            world = json.loads(identity)
            seed = world.get('seed')
            if type(seed) is not int or world.get('fixture') != f'seed-{seed}':
                continue
            if db.execute('SELECT 1 FROM qa_sample WHERE fingerprint=? AND run_id!=? LIMIT 1',
                          (key, run)).fetchone() or needs_rig_review(db, key):
                continue
            for index in range(state['next'], state['next'] + len(trials)):
                template = trials[index % len(trials)]
                if (template.name != world.get('scenario') or template.name not in ('S0-adopt', 'S1-stone')
                        or self.native_revisions[template.revision] != world.get('revision')):
                    continue
                trial = replace(template, label='world-exploration', case=seed_case(seed),
                                heartbeat_only=False, exploration=True)
                definition = self.definition(trial, host)
                env = definition.get('environment', {})
                if (definition['start']['origin'] != 'natural' or env.get('MUSHROOM_EXPEDITION_PRIVATE_RUN') == '1'
                        or env.get('MUSHROOM_EXPEDITION_POLICY', 'rules') != 'rules'):
                    continue
                inputs = java_inputs(trial, definition, host, self.bridge_digest,
                                     observer_handoff=host == 'mac' and self.observer_thread is not None)
                if fingerprint(inputs) == key and not evidence.fixture(trial.revision, inputs).faded:
                    return trial, dict(index=index, seed=seed, confirmation_of=run), inputs, 'routine'
        return None

    def information_trial(self, host, state, trials, selected, run_id, inputs_cache, *, share=None):
        if host in getattr(self, 'ladders', {}):
            return self.rung_trial(host, state, trials, run_id, inputs_cache)
        prefer_creative = None
        if share is None:
            share = getattr(self, 'creative_share', None)
        if share is not None and host in self.creative_hosts:
            prefer_creative = state.get('creative_credit', 0) + share >= 100
            if selected is None:
                # The next scout update changes the activity. In the meantime its approved case can use another world.
                selected = self.creative.next_selection(-1)
                if selected and replay_case(self.qa, selected[0]):
                    selected = None

        def candidate_entries():
            if selected:
                scenario, cycle = selected
                entry = {'creative': scenario, 'cycle': cycle}
                if variety and not replay_case(self.qa, scenario):
                    preset = self.creative.preset(scenario)
                    group = self.creative.natural_groups.get(scenario) or ('peaks' if preset == 'mountain-climb' else None)
                    entry['seed'] = fresh_seed(seen, biomes, group=group, village=preset == 'near-village')
                kit_cycle = state.get('creative_kit_cycles', {}).get(scenario, 0)
                yield self.creative_trial(scenario, entry.get('seed'), kit_cycle), entry
            positions = range(state['next'], state['next'] + len(trials))
            if variety:
                natural = [index for index in positions
                           if self.definition(trials[index % len(trials)])['start']['kind'] == 'fresh']
                if natural:
                    index = min(natural, key=lambda index: scenarios[trials[index % len(trials)].name])
                    seed = fresh_seed(seen, biomes)
                    yield replace(trials[index % len(trials)], label='world-exploration', case=seed_case(seed),
                                  heartbeat_only=False, exploration=True), {'index': index, 'seed': seed}
            for index in positions:
                yield trials[index % len(trials)], {'index': index}

        def candidates():
            observer_handoff = host == 'mac' and self.observer_thread is not None
            for trial, entry in candidate_entries():
                if 'seed' in entry:
                    inputs = java_inputs(trial, self.definition(trial, host), host, self.bridge_digest,
                                         observer_handoff=observer_handoff)
                else:
                    if trial not in inputs_cache:
                        inputs_cache[trial] = java_inputs(trial, self.definition(trial, host), host, self.bridge_digest,
                                                         observer_handoff=observer_handoff)
                    inputs = inputs_cache[trial]
                yield trial, entry, inputs

        active = {entry.get('input_fingerprint') for entry in state['live'].values()}
        at = time.time()
        with samples(self.qa, write=True) as db:
            variety = getattr(self, 'world_variety', False)
            if variety:
                seen, biomes, scenarios = recent_worlds(db, at)
            evidence = JavaEvidence(db, host, at, runtimes=self.native_revisions)
            target = None
            if (variety and getattr(self, 'confirm_public_failures', False)
                    and not prefer_creative and host in ('mac', 'linux')):
                target = self.confirmation_trial(db, trials, state, host, active, at, evidence)
            if target is None:
                target = choose_trial(db, candidates(), active, host, at, new_inputs_only=self.new_inputs_only,
                                      explore=heat_requests_variety(db, at), evidence=evidence,
                                      prefer_creative=prefer_creative)
            if target is None:
                return None
            trial, entry, inputs, intent = target
            weight = evidence.fixture(trial.revision, inputs)
            purpose = 'confirm:' + entry['confirmation_of'] if 'confirmation_of' in entry else None
            if not reserve(db, run_id, inputs, intent, at, purpose=purpose,
                           world=world_identity(trial.creative or trial.name, trial.case, self.definition(trial),
                                                home=self.qa, revision=self.native_revisions[trial.revision],
                                                tick_rate=trial.rate),
                           priority=weight):
                return None
        entry.update(input_fingerprint=fingerprint(inputs), qa_intent=intent, information_weight=weight.weight)
        return trial, entry

    def recover_rung_start(self, host, template, entry):
        fixture_id = entry.get('prepared_start')
        if fixture_id is None:
            return template
        pool = self.ladders[host].root / 'practice'
        for case in practice_cases(pool, self.ladders[host].definitions[template.name]):
            if case[0] == fixture_id:
                return replace(template, case=case)
        raise ValueError(f'Missing archived practice start for {template.name}: {fixture_id}')

    def rung_trial(self, host, state, trials, run_id, inputs_cache):
        from java_information import JAVA_LANES

        ladder = self.ladders[host]
        purpose = f'prepared-ladder/v{ladder.version}'
        at = time.time()
        active = {entry.get('input_fingerprint') for entry in state['live'].values()}
        rotating = host in getattr(self, 'practice_hosts', set())
        positions = range(state['next'], state['next'] + len(trials))
        live = {}
        for active_run, entry in state['live'].items():
            if not entry.get('natural_route'):
                trial = trials[entry['index'] % len(trials)]
                live[active_run] = (trial.name, entry.get('prepared_start', trial.case[0]),
                                    entry.get('practice_seed', trial.case[1]))
        with samples(self.qa, write=True) as db:
            counts = {trial.name: [] for trial in trials}
            start_outcomes = defaultdict(Counter)
            rows = db.execute(
                """SELECT json_extract(inputs, '$.scenario'), outcome, fingerprint, finished, intent, started,
                          qa_sample.run_id, json_extract(qa_sample_world.identity, '$.fixture'),
                          CASE WHEN finished IS NULL THEN json_extract(qa_sample_world.identity, '$.seed') END
                   FROM qa_sample LEFT JOIN qa_sample_world USING (run_id)
                   WHERE lane=? AND purpose=? ORDER BY started, qa_sample.run_id""",
                (JAVA_LANES[host], purpose)).fetchall()
            since_maintenance = 0
            last_maintenance = None
            for name, outcome, key, finished, intent, started, active_run, fixture, seed in rows:
                if intent == 'rung-maintenance':
                    since_maintenance = 0
                    last_maintenance = started
                else:
                    since_maintenance += 1
                if name in counts:
                    counts[name].append(outcome)
                if finished is not None and fixture:
                    start_outcomes[name, fixture][outcome or 'unscored'] += 1
                if finished is None:
                    active.add(key)
                    if fixture and active_run not in live:
                        live[active_run] = (name, fixture, seed)
            # Count both sides of a rolling dispatcher handoff. Round up to fit whole seats.
            live_rungs = Counter(name for name, _, _ in live.values())
            max_same_rung = (len(live) + 3) // 3
            live_starts = {(name, fixture) for name, fixture, _ in live.values()}
            live_seeds = {(name, seed) for name, _, seed in live.values()}
            progress = {name: rung_progress(outcomes) for name, outcomes in counts.items()}
            eligible = defaultdict(list)
            pools = {}
            has_active_starts = False
            for index in positions:
                template = trials[index % len(trials)]
                if rotating:
                    starts = list(practice_cases(ladder.root / 'practice', ladder.definitions[template.name]))
                    pools[template.name] = starts
                    if len(starts) < 2:
                        continue
                else:
                    starts = [template.case]
                if starts and rung_weights({template.name: progress[template.name]}, 0)[1]:
                    has_active_starts = True
                if live_rungs[template.name] >= max_same_rung:
                    continue
                for case in starts:
                    trial = replace(template, case=case) if rotating else template
                    if (trial.name, trial.case[0]) in live_starts:
                        continue
                    if trial not in inputs_cache:
                        inputs_cache[trial] = java_inputs(trial, self.definition(trial, host), host, self.bridge_digest)
                    inputs = inputs_cache[trial]
                    key = fingerprint(inputs)
                    if key not in active and not needs_rig_review(db, key):
                        eligible[trial.name].append((trial, index, inputs, key))
            intent, weights = rung_weights(
                {name: progress[name] for name in eligible},
                since_maintenance,
                idle_heartbeat=not has_active_starts and (
                    last_maintenance is None or at >= last_maintenance + HEARTBEAT_SECONDS),
            )
            public = {}
            for name, score in progress.items():
                definition = ladder.definitions[name]
                public[name] = {**score, 'label': definition['label']}
                if rotating:
                    public[name]['start_count'] = len(pools[name])
                    public[name]['starts'] = [
                        practice_start_summary(case, start_outcomes[name, case[0]]) for case in pools[name]
                    ]
                if edge := definition.get('transition'):
                    public[name].update(transition=edge, milestone_pass=definition.get('milestone_pass', False))
            write_json(self.bench / 'ladders' / f'progress-{host}.json',
                       {'version': ladder.version, 'host': host, 'rungs': public, 'updated_at': now()})
            last_natural = state.get('natural_at_rung')
            route = replace(ladder, starts=pools) if rotating else ladder
            if (ladder.version >= 3 and host in ('mac', 'linux')
                    and (last_natural is None or len(rows) - last_natural >= MAINTENANCE_INTERVAL)
                    and not any(entry.get('natural_route') for entry in state['live'].values())
                    and from_scratch_ready(self.qa, route, self.core)):
                seen, biomes, _ = recent_worlds(db, at)
                seed = fresh_seed(seen, biomes)
                trial = self.natural_trial(trials, seed)
                inputs = java_inputs(trial, self.definition(trial, host), host, self.bridge_digest)
                if reserve(db, run_id, inputs, 'routine', at,
                           world=world_identity(trial.name, trial.case, self.definition(trial))):
                    return trial, {'index': state['next'], 'seed': seed, 'natural_route': True,
                                   'natural_at_rung': len(rows), 'qa_intent': 'routine',
                                   'input_fingerprint': fingerprint(inputs)}
            if not weights:
                return None
            names = list(weights)
            rng = Random(run_id)
            selected = rng.choices(names, weights=[weights[name] for name in names], k=1)[0]
            starts = eligible[selected]
            fresh_seeds = [entry for entry in starts if (selected, entry[0].case[1]) not in live_seeds]
            trial, index, inputs, key = rng.choice(fresh_seeds or starts)
            if not reserve(db, run_id, inputs, intent, at, purpose=purpose,
                           world=world_identity(trial.name, trial.case, self.definition(trial),
                                                home=self.qa, revision=trial.revision, tick_rate=trial.rate)):
                return None
        entry = {'index': index, 'input_fingerprint': key, 'qa_intent': intent,
                 'information_weight': weights[selected]}
        if rotating:
            entry.update(prepared_start=trial.case[0], practice_seed=trial.case[1])
        return trial, entry

    @staticmethod
    def natural_trial(trials, seed):
        return Trial('natural-expedition', trials[0].revision, 20, NATURAL_ROUTE, seed_case(seed), exploration=True)

    def sync_information(self, state):
        pending = state.get('information_imports', {})
        if not pending:
            return
        try:
            with samples(self.qa, write=True) as db:
                for run_id, path in pending.items():
                    record_java_result(db, run_id, Path(path))
        except (OSError, ValueError, sqlite3.Error) as error:
            print(f'Standing scheduling receipt import deferred: {error}', flush=True)
        else:
            pending.clear()

    def run_host(self, host):
        trials = self.rosters[host]
        if not trials:
            return
        state_path = self.state_dir / f'{host}-trials.json'
        review_pressure = ReviewBackpressure(self.qa, host) if host in {'mac', 'linux'} else None
        identity = {'bridge_sha256': self.bridge_digest, 'suite_sha256': self.suite_digest,
                    'archives': {revision: digest for revision, (_, digest) in self.archives.items()}}
        if host in getattr(self, 'practice_hosts', set()):
            identity['practice_catalog'] = self.ladders[host].definitions_digest
        creative = self.creative if host in getattr(self, 'creative_hosts', {'mac'}) else None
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
        next_information_import = 0
        information_retry_at = 0
        information = getattr(self, 'information_value', False)
        ordinary = [index for index, trial in enumerate(trials) if trial.name != END_ENTRY]
        inputs_cache = {}
        requesting = False
        with ExitStack() as demand, ThreadPoolExecutor() as executor:
            for run_id, entry in list(state['live'].items()):
                scenario = entry.get('creative')
                seed = entry.get('seed')
                if entry.get('natural_route'):
                    trial = self.natural_trial(trials, seed)
                elif scenario:
                    trial = self.creative_trial(scenario, seed, entry.get('kit_cycle'))
                else:
                    trial = self.recover_rung_start(host, trials[entry['index'] % len(trials)], entry)
                if seed is not None and not scenario and not entry.get('natural_route'):
                    trial = replace(trial, label='world-exploration', case=seed_case(seed), heartbeat_only=False, exploration=True)
                receipt = self.receipt_path(trial, run_id)
                if receipt.is_file():
                    if host == 'mac':
                        result, = read_json(receipt)['segments'][trial.name]['runs']
                        discard_mac_fixture_copy(self.trial_path(trial, run_id), result, self.bench / 'retention.jsonl')
                    if scenario:
                        state.setdefault('creative_imports', {})[run_id] = str(receipt)
                    if entry.get('input_fingerprint'):
                        state.setdefault('information_imports', {})[run_id] = str(receipt)
                    del state['live'][run_id]
                else:
                    jobs[executor.submit(self.recover, host, trial, run_id)] = (run_id, trial, None)
            write_json(state_path, state)
            fast_failures = 0
            while jobs or self.may_admit():
                for future in list(jobs):
                    if not future.done():
                        continue
                    run_id, trial, lease = jobs.pop(future)
                    try:
                        result, error = future.result(), None
                    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as failure:
                        result, error = None, f'{type(failure).__name__}: {failure}'
                    finally:
                        if lease is not None:
                            lease.close()
                    self.publish(host, trial, run_id, state['live'][run_id]['started_at'], result, error)
                    # One general brake: a host whose launches keep failing before a trial even starts is broken,
                    # not unlucky. Stop admitting there for a while instead of burning thousands of empty receipts.
                    fast_failures = fast_failures + 1 if error is not None else 0
                    if fast_failures >= FAST_FAILURE_LIMIT:
                        information_retry_at = time.monotonic() + FAST_FAILURE_PAUSE
                        print(f'{host} paused admission for {FAST_FAILURE_PAUSE}s after {fast_failures} launch '
                              f'failures in a row: {error}', flush=True)
                        fast_failures = 0
                    if trial.creative:
                        state.setdefault('creative_imports', {})[run_id] = str(self.receipt_path(trial, run_id))
                    if state['live'][run_id].get('input_fingerprint'):
                        state.setdefault('information_imports', {})[run_id] = str(self.receipt_path(trial, run_id))
                    del state['live'][run_id]
                    write_json(state_path, state)
                if state.get('information_imports') and time.monotonic() >= next_information_import:
                    self.sync_information(state)
                    write_json(state_path, state)
                    next_information_import = time.monotonic() + (5 if state['information_imports'] else 0)
                admits_new = self.may_admit() and (review_pressure is None or review_pressure.allows_admission())
                if admits_new != requesting:
                    if admits_new:
                        demand.enter_context(request_work(self.pool, host, 'exploration'))
                    else:
                        demand.close()
                    requesting = admits_new
                if admits_new and time.monotonic() >= information_retry_at:
                    starting = (sum(is_starting(self.trial_path(trial, run_id))
                                    for run_id, trial, _ in jobs.values()) if host == 'mac' else 0)
                    try:
                        claims = admit_workers(self.pool, len(trials), 0, host, local_starting=starting,
                                               defer_to_gate=True)
                    except TimeoutError:
                        claims = []
                    for slot, lease in claims:
                        index = state['next']
                        share = self.target_creative_share() if creative else None
                        selected = creative.next_selection(state.get('creative_cycle', -1)) if creative else None
                        if selected and host != 'mac' and replay_case(self.qa, selected[0]):
                            selected = None
                        run_id = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ') + f'-standing-{host}'
                        if information:
                            if time.monotonic() < information_retry_at:
                                lease.close()
                                continue
                            try:
                                admitted = self.information_trial(host, state, trials, selected, run_id, inputs_cache,
                                                                  share=share)
                            except sqlite3.Error as error:
                                lease.close()
                                information_retry_at = time.monotonic() + 15
                                print(f'Standing admission deferred while the knowledge store is busy: {error}', flush=True)
                                continue
                            except (OSError, RuntimeError, ValueError):
                                lease.close()
                                raise
                            if admitted is None:
                                lease.close()
                                continue
                            trial, entry = admitted
                        elif selected:
                            scenario, cycle = selected
                            kit_cycle = state.get('creative_kit_cycles', {}).get(scenario, 0)
                            trial = self.creative_trial(scenario, kit_cycle=kit_cycle)
                            entry = {'creative': scenario, 'cycle': cycle}
                        else:
                            if not ordinary:
                                lease.close()
                                continue
                            # Keep original roster indices so old live trials can still reattach.
                            index += min((position - index) % len(trials) for position in ordinary)
                            trial = trials[index % len(trials)]
                            entry = {'index': index}
                        if 'cycle' in entry:
                            state['creative_cycle'] = entry.pop('cycle')
                            if trial.kit_cycle is not None:
                                entry['kit_cycle'] = trial.kit_cycle
                                state.setdefault('creative_kit_cycles', {})[trial.creative] = trial.kit_cycle + 1
                        elif entry.get('natural_route'):
                            state['natural_at_rung'] = entry['natural_at_rung']
                        else:
                            state['next'] = entry['index'] + 1
                        if share is not None:
                            credit = state.get('creative_credit', 0) + share
                            if trial.creative:
                                credit -= 100
                            # An unavailable lane can fall behind by one start without dominating the next wave.
                            state['creative_credit'] = max(-100, min(100, credit))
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
                and not (self.pool.parent / 'meta-supervisor/application-paused').exists()
                and not (self.state_dir / 'stop-standing').exists())


def run_hosts(backlog, heartbeat=None):
    """Drain both hosts together on a pin change, shutdown or host failure."""
    with ThreadPoolExecutor(max_workers=len(HOSTS)) as executor:
        pending = {executor.submit(backlog.run_host, host) for host in HOSTS}
        try:
            while pending:
                if heartbeat:
                    heartbeat(backlog.draining)
                done, pending = wait(pending, timeout=60 if heartbeat else None, return_when=FIRST_COMPLETED)
                for future in done:
                    future.result()
        finally:
            backlog.draining.set()


def main(argv=None, *, heartbeat=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    parser.add_argument('--state-dir', type=Path, required=True)
    parser.add_argument('--plan', type=Path, required=True)
    parser.add_argument('--creative-eligibility', action='store_true')
    parser.add_argument('--creative-share', type=int, help='Target percentage of standing starts for creative scenarios')
    parser.add_argument('--trial-mix-file', type=Path, help='Read the trial mix for each fresh admission')
    args = parser.parse_args(argv)
    if args.creative_eligibility:
        print(json.dumps(creative_eligibility(args.qa_home, read_json(args.plan))))
        return
    args.state_dir.mkdir(parents=True, exist_ok=True)
    with (args.state_dir / 'standing.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        backlog = Backlog(args.qa_home, args.state_dir, args.plan, creative_share=args.creative_share,
                          trial_mix_file=args.trial_mix_file)
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, lambda *_: backlog.draining.set())
        print('Standing benchmark archives verified. Waiting for admission.', flush=True)
        run_hosts(backlog, heartbeat)


if __name__ == '__main__':
    main()
