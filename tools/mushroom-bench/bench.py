#!/usr/bin/env python3
"""Run and compare the fixed Mushroom Survival segment benchmark."""

import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from dataclasses import asdict
from datetime import datetime, timezone
import fcntl
from functools import partial
import hashlib
import json
from itertools import zip_longest
from pathlib import Path, PureWindowsPath
import sqlite3
from queue import Empty, Queue
import re
import signal
import subprocess
import sys
import tempfile
from threading import Event, Lock
from uuid import UUID

from bench_mix import mix, request_work
from display_profile import checkout_blobs, display_runtime, runtime_groups as display_runtime_groups
from fixture_adapters import assisted_comparison, prepared_comparison
from fixtures import K, add_practice_fixtures, cases, freeze_segment, now, read_json, sha256, write_json
from gate import (BARITONE_OVERLAY, FIRST_LOOK, METRICS, compare_gate, decisive_gate, gate_conditions, gate_table, post_gate_comment,
                  tick_rate_mismatches, trial_roster)
from gate_runtime import prepare_linux_revisions
from heldout import configured_holdout
from ladders import (available_roster, from_scratch_ready, gate_scoreboard, load_roster, publish_prepared_roster,
                     require_prepared_route, rung_specs)
from information_value import DATABASE, samples
from java_information import hud_supported, java_build, record_gate_start, record_native_sample, world_identity
from java_priority import JavaEvidence, affects, changed_lines, gate_omissions, gate_scope
from linux_worker import launch_linux_trial
from mac_retention import discard_mac_fixture_copy, mac_trial_disk_has_room
from parkour_transfer import AGILITY_PATHS, AGILITY_PROFILE, verify_parkour_transfer
from dojo_transfer import NATURAL_SUITE, compare_dojo
from postmortem_metrics import record_trial
from regression_guards import END_ENTRY, end_entry_gate_trigger, regression_guards
from resource_starts import STAGES as RESOURCE_STAGES, configured_cases, read_roster, score_report
from results import (WALL_TIMEOUT, asserted_native_deadline, classify, compare, headline, read_log,
                     record_chat_condition, record_creative_kit, record_hud_condition, summarize,
                     violation_category, violation_counts, violation_events)
from worker import LinuxBenchmark, REPO, _TrackedLease, admit_workers, clean_source_build, collect_mac_trial, launch_trial, pool_lock, queue_gate_trials, snapshot, unpack

_QA_TOOLS = REPO / 'tools/mushroom-qa'
if _QA_TOOLS.is_dir() and str(_QA_TOOLS) not in sys.path:
    sys.path.insert(0, str(_QA_TOOLS))
try:
    import live_telemetry
except ImportError:
    live_telemetry = None
from pool_supervisor import benchmark_host_receipts, recorded_java_pin
from world_variety import FOCUS_GROUPS, gate_roster, record_traversal, record_world
from windows_worker import collect_windows_trial, launch_windows_trial


DEFAULT_QA_HOME = Path.home() / 'Library/Application Support/MushroomQA'
DEFINITIONS = Path(__file__).resolve().with_name('segments.json')
CLIENT_GAME_TEST = ('mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest/java/'
                    'dev/alicon/mushroomyorkie/entity')
PASSIVE_MONITOR_SOURCES = tuple(f'{CLIENT_GAME_TEST}/{file}.java' for file in (
    'MushroomInvariantMonitor', 'ExpeditionSurvivalClientGameTest',
    'ExpeditionReunionClientScenario', 'ExpeditionEndReturnClientScenario',
))


def git(*args):
    return subprocess.check_output(['git', *args], cwd=REPO, text=True).strip()


class IncompletePreparedRun(ValueError):
    def __init__(self, attempt, k):
        super().__init__(f'The ladder needs {k} scorable trials per rung. Resume from {attempt}')
        self.attempt = attempt


def reclassify_trial(path, trial, case, revision, definition, *, verify_source=False, baritone_sha256=None):
    fixture_id, seed, fixture = case
    timed_out = trial.get('timed_out')
    if timed_out is None:
        # Older results saved the classification but no wall-clock flag.
        timed_out = trial['outcome'] == 'timeout' and (
            trial.get('returncode') is None or trial.get('category') == WALL_TIMEOUT)
    if trial.get('returncode') is None and not timed_out:
        # A canceled or interrupted process produced no final outcome.
        return None
    receipt = None
    if trial.get('host') == 'windows':
        receipt_path = trial.get('ready_receipt')
        if not receipt_path:
            return None
        receipt = read_json(Path(receipt_path))
        if (receipt.get('status') != 'ready' or receipt.get('seed') != str(seed)
                or receipt.get('fixture') != fixture_id or receipt.get('revision') != revision
                or receipt.get('stage') != definition['stage']
                or receipt.get('fixture_sha256') != trial.get('fixture_sha256')):
            raise ValueError(f'Invalid Windows readiness receipt: {receipt_path}')
    digest = read_json(fixture / 'fixture.json')['sha256_of_tar'] if fixture else None
    if trial['seed'] != seed or trial.get('fixture_sha256') != digest:
        raise ValueError(f'Prior attempt has a different start for {fixture_id}: {path}')
    report = Path(trial['report'])
    if not report.is_dir():
        raise ValueError(f'Prior attempt is missing its report: {report}')
    observed = None
    if baritone_sha256:
        settings = report / 'baritone-settings.json'
        observed = read_json(settings) if settings.is_file() else trial.get('baritone_settings') or {}
        if (trial.get('baritone_sha256') != baritone_sha256
                or trial.get('walk_driver') != 'baritone'
                or not isinstance(observed, dict)
                or any(observed.get(key) is not value for key, value in BARITONE_OVERLAY.items())
                or not clean_source_build(report, revision, baritone_sha256)):
            raise ValueError(f'Prior attempt did not verify the Baritone profile: {report}')
    if verify_source:
        source = read_log(report, 'source-build.txt').partition('\n')[0].split(',', 1)[0].strip()
        if source != f'Revision {revision}':
            raise ValueError(f'Prior attempt did not verify native source {revision}: {report}')
        if receipt is not None:
            expected_dog = read_json(fixture / 'restore.json').get('dog') if fixture else None
            if (PureWindowsPath(receipt.get('report', '')).name != report.name
                    or receipt.get('dog') != expected_dog):
                raise ValueError(f'Prior attempt paired a different Windows readiness receipt with {report}')
    outcome, category = classify(report, definition['pass'], trial['returncode'], timed_out)
    if trial.get('kit_id') and definition.get('start', {}).get('origin') != 'assisted':
        return None
    reclassified = {**trial, 'outcome': outcome, 'category': category, 'host': trial.get('host', 'mac'),
                    'mushroom_violations': violation_counts(report), 'player_violations': violation_counts(report, subject='player'),
                    'timed_out': timed_out, 'imported_from': str(path), 'reclassified': True}
    if observed is not None:
        reclassified['baritone_settings'] = observed
    return record_creative_kit(reclassified, report, definition.get('stage'), definition.get('environment', {}))


def without_watcher(attempt, trial):
    """Require an explicit disabled setting or native proof for older Mac and Linux receipts."""
    for row in (attempt, trial):
        if row.get('watcher_enabled') is True:
            return False
    report = Path(trial['report']) if trial.get('report') else None
    if report and any((report / artifact).exists() for artifact in ('bridge.json', 'watcher.jsonl',
                                                                     'watcher-narration.jsonl')):
        return False
    return (attempt.get('watcher_enabled') is False or trial.get('watcher_enabled') is False
            or trial.get('host') == 'windows' or bool(report and (report / 'watcher-disabled').is_file()))


def import_trials(paths, expected, roster, definitions, *, linux_settings=None, baseline=False):
    """Resume only settled cases with the same source, bridge, rate and fixture."""
    collected = {}
    scorable_only = baseline or expected.get('scope') == 'ladder' or bool(expected.get('ladder_roster'))
    key_fields = ('revision', 'tick_rate', 'bridge_sha256', 'suite_sha256', 'snapshot_sha256',
                  'resource_roster', 'held_out_roster', 'baritone_sha256', 'walk_driver', 'native_revision', 'hud_fps_sampled',
                  'world_pool', 'ladder_roster')
    for path in paths:
        previous = read_json(path)
        if (any(previous.get(key) != expected.get(key) for key in key_fields)
                or previous.get('live_view', True) != expected.get('live_view', True)
                or any(previous.get(key, False) != expected.get(key, False)
                       for key in ('chat_debug', 'hud_debug', 'observer_handoff'))
                or expected.get('scope') == 'ladder' and previous.get('hosts') != expected['hosts']
                or expected.get('baritone_sha256') and previous.get('baritone_overlay') != BARITONE_OVERLAY):
            raise ValueError(f'Prior attempt does not match this revision, runtime and suite: {path}')
        for name, segment in previous['segments'].items():
            by_fixture = {case[0]: case for case in roster.get(name, ())}
            for trial in segment['runs']:
                if trial.get('observer_handoff', False) and not expected.get('observer_handoff', False):
                    raise ValueError(f'Prior attempt contains an observer-enabled trial: {path}')
                match = by_fixture.get(trial['fixture'])
                if match is None:
                    continue
                if expected.get('watcher_enabled') is False and not without_watcher(previous, trial):
                    continue
                revision = case_revision(expected, name)
                if scorable_only and trial['outcome'] == 'fail-harness':
                    report = Path(trial['report'])
                    # A failed launch occupies no scored slot. A native stage deadline
                    # can still be reclassified once its build and profile are verified.
                    if (not (report / 'source-build.txt').is_file()
                            or not asserted_native_deadline(read_log(report, 'game.log'))):
                        continue
                if linux_settings:
                    if (trial.get('revision') != revision or trial.get('host') != 'linux'
                            or trial['outcome'] == 'fail-harness'
                            or not linux_evidence_matches(trial, linux_settings)):
                        continue
                item = reclassify_trial(path, trial, match, revision, definitions[name],
                                        verify_source=(linux_settings is not None or bool(expected.get('fixture_adapter'))
                                                       or bool(expected.get('ladder_roster')) or expected.get('scope') == 'ladder'),
                                        baritone_sha256=expected.get('baritone_sha256'))
                if item is None or scorable_only and item['outcome'] == 'fail-harness':
                    continue
                fixture_id = trial['fixture']
                key = name, fixture_id
                if key in collected and collected[key]['report'] != trial['report']:
                    raise ValueError(f'Both prior attempts counted {name}/{fixture_id}')
                collected[key] = item
    return collected


def case_revision(attempt, name):
    adapter = attempt.get('fixture_adapter')
    if adapter and name in adapter['segments']:
        return adapter['runtime_revisions']['base']
    return attempt.get('native_revision', attempt['revision'])


def linux_evidence_matches(trial, settings):
    return (trial.get('display') == settings['display']
            and trial.get('fps_cap') == settings.get('fps_cap', 60)
            and trial.get('heap_mib') == settings.get('heap_mib', 1792))


def import_standing_trials(bench, expected, roster, definitions, already):
    """Reuse native logs from the most recent settled standing trial per fixture."""
    host, = expected['hosts']
    revision = expected['revision']
    fields = ('revision', 'tick_rate', 'bridge_sha256', 'suite_sha256', 'snapshot_sha256', 'hosts', 'launcher_policy')
    wanted = {(name, fixture): seed for name, starts in roster.items() for fixture, seed, _ in starts}
    seen = set(already)
    collected = {}
    for path in sorted((bench / 'results' / revision).glob(f'*-standing-{host}.json'), reverse=True):
        try:
            receipt = read_json(path)
            if (not receipt.get('standing_backlog') or not receipt.get('finished_at')
                    or receipt.get('observer_handoff', False)
                    or receipt.get('run_id') != path.stem
                    or any(receipt.get(key, False) != expected.get(key, False)
                           for key in ('chat_debug', 'hud_debug'))
                    or any(receipt.get(key) != expected[key] for key in fields)):
                continue
            sections = receipt['segments']
            if len(sections) != 1:
                continue
            name, section = next(iter(sections.items()))
            trial, = section['runs']
            key = name, trial['fixture']
            if key not in wanted or key in seen or trial.get('host') != host:
                continue
            # A newer incomplete native run needs remeasurement. Do not fall back
            # to an earlier outcome for the same fixture.
            seen.add(key)
            root = bench / 'runs' / revision / name / trial['fixture'] / path.stem
            report = Path(trial['report']).resolve()
            if not report.is_relative_to(root.resolve()):
                continue
            launch = read_json(root / 'launch.json')
            source = (report / 'source-build.txt').read_text(encoding='utf-8').strip().split(',', 1)[0]
            if (source != f'Revision {revision}' or launch.get('revision') != revision
                    or launch.get('stage') != definitions[name]['stage']
                    or str(launch.get('seed')) != str(wanted[key])):
                continue
            if host == 'windows' and (Path(trial['ready_receipt']).resolve() != (root / 'windows-ready.json').resolve()
                                      or any(launch.get(field) != expected[field] for field in
                                             ('tick_rate', 'snapshot_sha256', 'bridge_sha256'))):
                continue
            verified = import_trials([path], expected, roster, definitions)
            if not tick_rate_mismatches(verified.values(), expected['tick_rate']):
                collected.update(verified)
        except (KeyError, OSError, TypeError, ValueError):
            continue
    return collected


def reattach_requests(paths, bench, output, roster, definitions, collected):
    requests = {}
    for path in paths:
        path = path.resolve()
        if path.name != 'launch.json' or not path.is_relative_to(bench / 'runs' / output['revision']):
            raise ValueError(f'Use a Windows launch receipt under this revision: {path}')
        root = path.parent
        name = root.parent.parent.name
        request = read_json(path)
        case = next((case for case in roster.get(name, ()) if case[0] == root.parent.name), None)
        if case is None or (name, case[0]) in collected:
            raise ValueError(f'Unexpected pending benchmark fixture: {root}')
        fixture_id, seed, fixture = case
        digest = read_json(fixture / 'fixture.json')['sha256_of_tar'] if fixture else None
        if (not re.fullmatch(r'[a-f0-9]{24}', request.get('windows_job', ''))
                or request.get('stage') != definitions[name]['stage']
                or request.get('fixture') != fixture_id or request.get('seed') != str(seed)
                or request.get('fixture_sha256') != digest
                or (request.get('environment', {}).get('MUSHROOM_EXPEDITION_HUD_DEBUG') == '1')
                != output.get('hud_debug', False)
                or request.get('revision') != output.get('native_revision', output['revision'])
                or any(request.get(key) != output[key] for key in ('tick_rate', 'bridge_sha256', 'snapshot_sha256'))):
            raise ValueError(f'Incompatible Windows launch receipt: {path}')
        key = name, fixture_id
        if key in requests:
            raise ValueError(f'Both live tasks claim {name}/{fixture_id}')
        requests[key] = (root, request, case)
    return requests


def mac_reattach_requests(paths, bench, output, roster, definitions, collected, resumed):
    bench = bench.resolve()
    revision = output['revision']
    resumed = {path.resolve() for path in resumed}
    source = bench / 'runs' / revision
    results = bench / 'results' / revision
    requests = {}
    for path in paths:
        path = path.resolve()
        if not path.is_relative_to(source) or len(path.relative_to(source).parts) != 4 or path.name != 'launch.json':
            raise ValueError(f'Use a Mac launch receipt under this revision: {path}')
        name, fixture_id, attempt, _ = path.relative_to(source).parts
        if results / f"{attempt.removesuffix('-mac-recovery')}.json" not in resumed:
            raise ValueError(f'Mac launch receipt must belong to a resumed attempt: {path}')
        request = read_json(path)
        case = next((entry for entry in roster.get(name, ()) if entry[0] == fixture_id), None)
        identity = name, fixture_id
        if (case is None or identity in collected or identity in requests or 'windows_job' in request
                or request.get('revision') != case_revision(output, name) or request.get('seed') != case[1]
                or request.get('stage') != definitions[name]['stage'] or type(request.get('pid')) is not int
                or request.get('hud_debug', False) != output.get('hud_debug', False)
                or request.get('observer_handoff', False) and not output.get('observer_handoff', False)
                or request['pid'] < 2 or output['tick_rate'] != 20):
            raise ValueError(f'Incompatible Mac launch receipt: {path}')
        if case[2]:
            restore = read_json(path.parent / 'restore.json')
            original = read_json(case[2] / 'restore.json')
            restore.pop('source', None)
            original.pop('source', None)
            if restore != original:
                raise ValueError(f'Archived Mac start differs from the frozen fixture: {path}')
        requests[identity] = (path.parent, request, case)
    return requests


def walking_profile(path, host):
    if path is None:
        return None, None
    if host != 'mac':
        raise ValueError('The pinned Baritone walking profile requires the Mac native lane')
    jar = path.resolve(strict=True)
    if not jar.is_file():
        raise ValueError('Select the pinned Fabric Baritone artifact')
    return jar, sha256(jar)



def installed_walk_profile(qa_home, host):
    if host not in ('mac', 'linux'):
        return {}
    config = qa_home / 'dads-beast/pool-config.json'
    if not config.is_file():
        return {}
    rollout = read_json(config).get('fleet_campaign_rollout') or {}
    lane = rollout.get(host) or {}
    return lane.get('walking_profile') or {}


def native_bridge(qa_home, expected=None):
    jars = sorted((qa_home / 'mac-runtime').glob('mc-agent-mcp-*.jar'),
                  key=lambda path: path.stat().st_mtime_ns, reverse=True)
    if expected:
        # Only an explicit digest can select a pre-release JAR. Standing play still sees the installed version.
        jars.extend((qa_home / 'mac-runtime/staged').glob('mc-agent-mcp-*.jar'))
        return next((jar for jar in jars if sha256(jar) == expected), None)
    return jars[0] if jars else None

def run(args, qa_home, definitions, *, replay_case=None, held_out=None, ladder=None):
    if args.slot_wait <= 0:
        raise ValueError('--slot-wait must be positive')
    max_workers = getattr(args, 'max_workers', None)
    if max_workers is not None and max_workers < 1:
        raise ValueError('--max-workers must be positive')
    unknown = (set(args.segments) if args.segments else set()) - definitions.keys()
    if unknown:
        raise ValueError(f'Unknown segments: {", ".join(sorted(unknown))}')
    requested_hud = getattr(args, 'hud_debug', None)
    chat_debug = getattr(args, 'chat_debug', True)
    observer_thread = getattr(args, 'observer_thread', None)
    if observer_thread and (args.host != 'mac' or args.baseline or getattr(args, 'gate_priority', False)
                            or getattr(args, 'resume_standing', False)):
        raise ValueError('Observer handoff uses isolated Mac trials outside the promotion gate')
    resume_standing = getattr(args, 'resume_standing', False)
    baritone_jar, baritone_sha256 = walking_profile(getattr(args, 'baritone_jar', None), args.host)
    if baritone_jar and (resume_standing or getattr(args, 'reattach_mac', ())):
        raise ValueError('The Baritone candidate needs its own exact native benchmark results')
    bench = qa_home / 'bench'
    resource_path = getattr(args, 'resource_roster', None)
    resource_selection = getattr(args, 'resource_case', None)
    if resource_selection and resource_path is None:
        raise ValueError('--resource-case requires --resource-roster')
    resource = read_roster(resource_path, definitions, resource_selection) if resource_path else None
    if ladder and (resource or replay_case or args.baseline
                   or resume_standing or args.host != ladder.host or args.tick_rate != 20
                   or requested_hud is not True or not chat_debug or getattr(args, 'sample_hud_fps', False)
                   or args.reattach or getattr(args, 'reattach_mac', ())):
        raise ValueError('Ladders require their frozen host roster, HUD and chat, and 20 TPS')
    if ladder and held_out and held_out.root.name != f'prepared-v{ladder.version}':
        raise ValueError('A prepared ladder needs its own sealed held-out roster')
    private_resume = held_out and getattr(args, 'gate_priority', False) and all(
        path.resolve().is_relative_to((held_out.evidence / 'results').resolve()) for path in args.resume)
    if held_out and (resource or replay_case or args.baseline or args.host == 'mixed'
                     or resume_standing or args.resume and not private_resume or args.reattach
                     or getattr(args, 'reattach_mac', ())):
        raise ValueError('Held-out gate runs require an isolated native host and its frozen roster')
    if resource and (args.baseline or replay_case is not None or args.host != 'mac' or args.tick_rate != 20
                     or resume_standing or args.reattach or getattr(args, 'reattach_mac', ())
                     or (args.segments and set(args.segments) - set(RESOURCE_STAGES))):
        raise ValueError('Resource rosters use isolated Mac S0/S1 runs at 20 TPS')
    private_resource = bool(resource and resource['cohort'] == 'held-out')
    private = bool(held_out or private_resource)
    watch = getattr(args, 'watch', False)
    if watch and (args.host not in ('mac', 'linux') or private or args.baseline or replay_case
                  or getattr(args, 'gate_priority', False) or getattr(args, 'gate_private_view', False)):
        raise ValueError('--watch requires a public Mac or Linux practice trial')
    live_view = ((args.host != 'linux' or watch) and not private
                 and (not ladder or watch) and not getattr(args, 'gate_private_view', False))
    if not live_view and observer_thread:
        raise ValueError('Observer handoff requires a visible disposable trial')
    observer_options = {'observer_thread': observer_thread} if observer_thread else {}
    if not re.fullmatch(r'[0-9a-fA-F]{7,40}', args.revision):
        raise ValueError('--revision must identify an immutable commit by SHA')
    names_to_run = args.segments or (RESOURCE_STAGES if resource else definitions)
    if not ladder and any(definitions[name].get('stage') == 'expedition'
                          and definitions[name]['start'].get('kind') == 'fresh' for name in names_to_run):
        core = {entry['id']: entry for entry in read_json(DEFINITIONS)}
        prepared = available_roster(qa_home, args.host, core)
        if prepared and prepared.version >= 2 and not from_scratch_ready(qa_home, prepared, core):
            raise ValueError('From-scratch expeditions resume after every prepared rung has a native pass')
    revision = git('rev-parse', '--verify', args.revision + '^{commit}')
    native_revision = display_runtime(REPO, revision, hud=requested_hud is True, chat=chat_debug)
    supports_hud = hud_supported(native_revision)
    hud_debug = supports_hud and requested_hud is not False
    after_promotion = getattr(args, 'after_promotion', False)
    if after_promotion and not args.baseline:
        raise ValueError('--after-promotion requires --baseline')
    omitted_guards = set()
    if after_promotion:
        gate_path = qa_home / 'bench/gates' / f'{revision}.json'
        receipt = benchmark_host_receipts(gate_path, revision).get(args.host, {}) if gate_path.is_file() else {}
        if receipt.get('verdict') == 'PASS':
            omitted_guards.update(gate_omissions(receipt))
        omitted_guards = (omitted_guards | {END_ENTRY}) & set(names_to_run)
        names_to_run = [name for name in names_to_run if name not in omitted_guards]
    home_architect = bool(git('ls-tree', '-r', '--name-only', native_revision,
                              '--', 'tools/playtest-harness/src/expedition-house.mjs'))
    selected = {name: {**item, 'environment': {**item.get('environment', {}),
                                               'MUSHROOM_EXPEDITION_CHAT_DEBUG': '1' if chat_debug else '0',
                                               'MUSHROOM_EXPEDITION_HUD_DEBUG': '1' if hud_debug else '0',
                                               'MUSHROOM_POSTMORTEM_BENCH': '1'}}
                for name, item in definitions.items() if name in names_to_run}
    if ladder:
        for name, segment in selected.items():
            # Native verifiers can append structured evidence after the status text.
            # Receipt scoring still checks the complete configured marker.
            marker = segment['native_marker']
            prefix, separator, _ = marker.partition(': ')
            witness = prefix + ':' if separator else marker
            try:
                git('grep', '-F', '-l', '-e', witness, native_revision, '--', CLIENT_GAME_TEST)
            except subprocess.CalledProcessError as error:
                if error.returncode != 1:
                    raise
                raise ValueError(f'{revision} lacks the native rung verifier for {name}') from error
    for segment in selected.values():
        if (segment['environment'].get('MUSHROOM_EXPEDITION_KIT_ID') and not ladder
                and (segment['start']['origin'] != 'assisted' or private or args.baseline
                     or getattr(args, 'gate_priority', False) or not getattr(args, 'gate_preview', False))):
            raise ValueError('Starter kits are restricted to assisted creative previews')
    if baritone_jar:
        for segment in selected.values():
            segment['baritone_sha256'] = baritone_sha256
            segment['environment'].update(MUSHROOM_EXPEDITION_BARITONE_JAR=str(baritone_jar),
                                          MUSHROOM_EXPEDITION_BARITONE_RENDER_DEBUG='1',
                                          MUSHROOM_EXPEDITION_WALK_DRIVER='baritone')
    if not live_view:
        for segment in selected.values():
            segment['environment']['MUSHROOM_EXPEDITION_LIVE_VIEW'] = '0'
    watcher_enabled = live_view and not private and not args.baseline and not getattr(args, 'gate_priority', False)
    for segment in selected.values():
        segment['environment']['MUSHROOM_EXPEDITION_WATCHER'] = '1' if watcher_enabled else '0'
        if private:
            segment['environment']['MUSHROOM_EXPEDITION_PRIVATE_RUN'] = '1'
        else:
            segment['environment']['MUSHROOM_EXPEDITION_OWNER_THOUGHT_VIEW'] = '1'
        if getattr(args, 'sample_hud_fps', False):
            segment['environment']['MUSHROOM_EXPEDITION_HUD_SAMPLE_FPS'] = '1'
    production_visibility = chat_debug and hud_debug
    if args.baseline and (args.segments is not None or args.k != K or args.tick_rate != 20
                          or not production_visibility or resume_standing):
        raise ValueError('A production baseline requires the full fixed suite at 20 TPS with chat and HUD enabled')
    if resume_standing and args.host == 'mixed':
        raise ValueError('Standing receipts require one benchmark host')
    if baritone_jar and args.baseline and revision != production_pin(qa_home, args.host):
        raise ValueError('Only the live Mac walking profile can write a production baseline')
    status = git('status', '--short', '--untracked-files=all')
    pool = qa_home / 'dads-beast'
    fixtures = bench / 'fixtures'
    runtime = qa_home / 'mac-runtime'
    replay = replay_case is not None
    if replay and (args.baseline or len(selected) != 1):
        raise ValueError('A category replay needs exactly one start outside the frozen suite')
    evidence = qa_home / 'knowledge/replays' if replay else bench
    if held_out:
        evidence = held_out.evidence
        if evidence.is_symlink():
            raise ValueError('Held-out evidence must stay in its private lane')
    elif ladder:
        evidence = ladder.root
    elif resource:
        evidence = bench / 'resource-starts' / f'v{resource["version"]}' / resource['cohort']
        if private:
            evidence.mkdir(parents=True, exist_ok=True, mode=0o700)
            if evidence.stat().st_mode & 0o077:
                raise ValueError('Keep the held-out evidence directory readable only by its operator')
    linux_settings = None
    adapter = None
    if args.baseline:
        config = read_json(pool / 'pool-config.json')
        if args.host == 'linux':
            pin_host, pin = 'Linux', production_pin(qa_home, 'linux')
            linux_settings = config['linux_benchmark']
        else:
            pin_host = 'Mac'
            mac_pin = config.get('fleet_campaign_rollout', {}).get('mac', {})
            pin = mac_pin.get('revision') if mac_pin.get('enabled') else None
            pin = pin or read_json(pool / 'pool-state.json')['mac']['latest_revision']
        if git('rev-parse', '--verify', pin + '^{commit}') != revision:
            raise ValueError(f'{revision} is not the {pin_host} production pin {pin}')
        if args.host in ('mac', 'linux'):
            adapter = assisted_comparison(REPO, args.host, revision, revision, selected, definitions)
    if held_out:
        roster = {name: held_out.roster[name][:args.k] for name in selected}
    elif ladder:
        roster = {name: ladder.starts[name][:args.k] for name in selected}
    elif resource:
        if resource['profiles'].keys() & configured_cases(fixtures, definitions):
            raise ValueError('A resource start reuses a frozen archive seed')
        resource_cases = [(f'seed-{seed}', seed, None) for seed in list(resource['profiles'])[:args.k]]
        roster = {name: resource_cases for name in selected}
    elif getattr(args, 'world_roster', None):
        roster = {name: args.world_roster[name][:args.k] for name in selected}
    else:
        roster = {name: [replay_case] if replay else cases(fixtures, segment, args.k)
                  for name, segment in selected.items()}
    archive, digest = snapshot(native_revision, bench / 'snapshots')
    if adapter:
        adapted_revision = adapter['runtime_revisions']['base']
        adapted_revision = display_runtime(REPO, adapted_revision, hud=hud_debug, chat=chat_debug)
        adapter['runtime_revisions']['base'] = adapted_revision
        adapted_archive, adapted_digest = snapshot(adapted_revision, bench / 'snapshots')
    if args.host == 'linux' and (ladder or native_revision != revision or adapter):
        bridge_source = getattr(args, 'linux_bridge_source', None)
        if bridge_source is None:
            bridge_source = production_pin(qa_home, 'linux') if ladder else revision
        prepare_linux_revisions(qa_home, bridge_source, [native_revision, *([adapted_revision] if adapter else [])])
    bridge_digest = getattr(args, 'bridge_sha256', None)
    if ladder and args.host == 'linux':
        linux_settings = read_json(pool / 'pool-config.json')['linux_benchmark']
        manifest = LinuxBenchmark(linux_settings).worker('runtime', native_revision)
        if bridge_digest and bridge_digest != manifest['bridge_sha256']:
            raise ValueError('The prepared comparison must retain its native bridge')
        bridge_digest = manifest['bridge_sha256']
        baritone_sha256 = manifest.get('baritone_sha256')
    if baritone_jar and args.baseline:
        installed = installed_walk_profile(qa_home, args.host)
        if installed.get('baritone_sha256') != baritone_sha256:
            raise ValueError('The baseline must use the installed walking artifact')
        bridge_digest = installed['bridge_sha256']
    jar = native_bridge(qa_home, bridge_digest)
    if jar is None:
        raise ValueError(f'Missing the selected native bridge in {runtime}')
    run_id = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    results = evidence / 'results'
    attempt = results / revision / f'{run_id}.json'
    output = {
        'revision': revision,
        'run_id': run_id,
        'tick_rate': args.tick_rate,
        'chat_debug': chat_debug,
        'hud_debug': hud_debug,
        'observer_handoff': bool(observer_thread),
        'watcher_enabled': watcher_enabled,
        'postmortem_sampled': True,
        **({'home_architect': True} if home_architect else {}),
        'baritone_overlay': BARITONE_OVERLAY,
        **({'hud_fps_sampled': True} if getattr(args, 'sample_hud_fps', False) else {}),
        'live_view': live_view,
        'started_at': now(),
        'finished_at': None,
        'launcher_policy': 'rules',
        'snapshot_sha256': digest,
        'bridge_sha256': sha256(jar),
        'hosts': ['mac', 'windows'] if args.host == 'mixed' else [args.host],
        **({'platform': 'linux'} if args.host == 'linux' else {}),
        'suite_sha256': None if replay else hashlib.sha256(DEFINITIONS.read_bytes()).hexdigest(),
        'git_status_short': status.splitlines(),
    }
    if baritone_sha256:
        output.update(baritone_sha256=baritone_sha256, walk_driver='baritone')
    if omitted_guards:
        output['omitted_regression_guards'] = sorted(omitted_guards)
    if replay:
        output['scope'] = 'category-replay'
    if getattr(args, 'world_pool', None) and not held_out:
        output['world_pool'] = args.world_pool
        output['scope'] = 'rotating-gate'
    if adapter:
        output['fixture_adapter'] = adapter
    if native_revision != revision:
        output['native_revision'] = native_revision
        output['hud_profile'] = checkout_blobs(REPO)
    if held_out:
        output['scope'] = 'held-out'
        output['held_out_roster'] = held_out.identity
    if resource:
        output['scope'] = 'resource-start'
        output['resource_roster'] = {key: resource[key] for key in ('version', 'cohort', 'sha256', 'selection')}
    if ladder:
        output['ladder_roster'] = ladder.identity
        if not held_out:
            output['scope'] = 'ladder'
    collected = import_trials(args.resume, output, roster, definitions, linux_settings=linux_settings,
                              baseline=args.baseline)
    if resource:
        for item in collected.values():
            item['resource_escape'] = score_report(item['report'], resource['profiles'][item['seed']], item['outcome'])
    reattach = reattach_requests(args.reattach, bench, output, roster, definitions, collected)
    if reattach and 'windows' not in output['hosts']:
        raise ValueError('Windows reattachment requires a Windows or mixed run')
    mac_reattach = mac_reattach_requests(args.reattach_mac, bench, output, roster, definitions, collected, args.resume)
    if mac_reattach and 'mac' not in output['hosts']:
        raise ValueError('Mac reattachment requires a Mac or mixed run')
    if reattach.keys() & mac_reattach.keys():
        raise ValueError('A Mac and Windows reattachment claim the same fixture')
    if resume_standing:
        standing = import_standing_trials(bench, output, roster, definitions,
                                          collected.keys() | reattach.keys() | mac_reattach.keys())
        collected.update(standing)
        output['standing_trials_imported'] = len(standing)
    pending = []
    pending_lock = Lock()
    completed = Queue()
    omitted = []
    # Interleave starts from each stage. Gates pass their information order.
    order = getattr(args, 'weighted_order', None)
    names = [name for name in order if name in roster] if order else sorted(
        roster, key=lambda name: selected[name]['max_ticks'])
    for wave in zip_longest(*(roster[name] for name in names)):
        for name, case in zip(names, wave):
            if case is None:
                continue
            identity = (name, case[0])
            if identity not in collected and identity not in reattach and identity not in mac_reattach:
                requires_mac = args.host == 'mixed' and name == 'S6-end-entry'
                pending.append((name, case, run_id, requires_mac))

    stop = Event()
    gate_priority = getattr(args, 'gate_priority', False)
    work_type = ('dojo' if selected and all(segment.get('stage') == 'dojo' for segment in selected.values())
                 else 'exam' if gate_priority or args.baseline else 'exploration')
    allocation = mix(read_json(pool / 'pool-config.json'), args.host) if (pool / 'pool-config.json').is_file() else None
    gate_queue = (queue_gate_trials(pool, args.host, args.slot_wait, stop)
                  if pending and (work_type == 'exam' and allocation or gate_priority and not allocation)
                  else nullcontext())
    work_queue = request_work(pool, args.host, work_type, bool(pending and allocation))
    gate_request = seat_request = None
    output['work_type'] = work_type
    for segment in selected.values():
        segment['work_type'] = work_type

    def checkpoint(finished=False):
        if finished:
            output['finished_at'] = now()
        output['segments'] = {
            name: summarize([collected[(name, case[0])] for case in roster[name]
                             if (name, case[0]) in collected], segment['start'].get('reason'))
            for name, segment in selected.items()
        }
        output['headline'] = {'product_of_pass_rates': (
            headline(output['segments'].values())
            if not (replay or ladder) and finished and len(selected) == len(definitions) else None)}
        if omitted:
            output['unmeasured_starts'] = omitted
        write_json(attempt, output)

    def work(host, slot, handle):
        with tempfile.TemporaryDirectory(prefix='mushroom-bench-', dir='/private/tmp') as scratch:
            source = Path(scratch) / 'standard'
            source.mkdir()
            assisted_source = Path(scratch) / 'assisted'
            if host == 'mac' or args.tick_rate != 20:
                unpack(archive, digest, source, native_revision)
            if args.tick_rate != 20:
                client_source = source / 'mods/mushroom-the-yorkie/src/versions/1.21.11/clientGametest'
                if not any('MUSHROOM_EXPEDITION_TICK_RATE' in path.read_text(encoding='utf-8')
                           for path in client_source.rglob('*.java')):
                    raise ValueError('The pinned launcher has no native tick-rate support')
            while not stop.is_set():
                if host == 'mac' and not mac_trial_disk_has_room(qa_home):
                    return
                with pending_lock:
                    index = next((i for i, item in enumerate(pending) if host == 'mac' or not item[3]), None)
                    if index is None:
                        return
                    name, case, trial_id, _ = pending.pop(index)
                    if not pending and gate_request is not None:
                        # The last waiting trial owns a slot. Standing work can fill any other slots.
                        gate_request.close()
                    if not pending and seat_request is not None:
                        seat_request.close()
                case_root = evidence / 'runs' / revision / name / case[0] / trial_id
                track_gate = work_type == 'exam' and gate_priority and not private and (qa_home / DATABASE).is_file()
                native_source = case_revision(output, name)
                adapted = adapter and name in adapter['segments']
                identity = f'{host}-{trial_id}-{name}-{case[0]}'
                if track_gate:
                    try:
                        track_gate = record_gate_start(
                            qa_home, identity, name=name, case=case, revision=native_source, rate=args.tick_rate,
                            definition=selected[name], host=host, bridge=output['bridge_sha256'],
                            purpose=run_id, budget=planned)
                    except (OSError, ValueError, sqlite3.Error, subprocess.SubprocessError) as error:
                        track_gate = False
                        print(f'Public gate telemetry could not record a start: {error}', file=sys.stderr)
                if host == 'windows':
                    result = launch_windows_trial(archive, digest, jar, output['bridge_sha256'],
                                                  native_source, case_root, selected[name], case, slot,
                                                  args.tick_rate, stop)
                elif host == 'linux':
                    native_digest = adapted_digest if adapted else digest
                    result = launch_linux_trial(pool, native_digest, output['bridge_sha256'], native_source, case_root,
                                                selected[name], case, slot, args.tick_rate, stop,
                                                settings=linux_settings, watch=watch)
                else:
                    if adapted and not assisted_source.exists():
                        assisted_source.mkdir()
                        unpack(adapted_archive, adapted_digest, assisted_source, adapted_revision)
                    result = launch_trial(runtime, jar, native_source, assisted_source if adapted else source, case_root, selected[name],
                                          case, slot, handle, args.tick_rate, stop, **observer_options)
                result = record_hud_condition(result, hud_debug)
                result = record_world(result, case[1])
                if (getattr(args, 'world_pool', None) or {}).get('focus') == 'terrain-traversal' and name in (
                        'S1-stone', 'S2-iron'):
                    result = record_traversal(result)
                if track_gate:
                    try:
                        with samples(qa_home, write=True) as db:
                            record_native_sample(db, identity, native_source, result, now())
                    except (OSError, ValueError, sqlite3.Error) as error:
                        print(f'Public gate telemetry could not record an outcome: {error}', file=sys.stderr)
                finish_case(host, name, case, trial_id, case_root, result)
                if allocation or host in ('windows', 'linux'):
                    # Recheck memory and any loan before reusing an allocated seat.
                    # A remote lease admits one startup. The next trial needs
                    # a new memory check because the host can change during play.
                    return

    def finish_case(host, name, case, trial_id, root, result):
        if host == 'windows' and args.host == 'mixed' and not result['ready_receipt']:
            with pending_lock:
                pending.insert(0, (name, case, trial_id + '-mac-recovery', True))
            completed.put((name, root, {**result, 'unmeasured': True}))
        else:
            completed.put((name, root, result))

    def recover(name, root, request, case):
        item = collect_windows_trial(root, selected[name], case, request, stop)
        finish_case('windows', name, case, run_id, root, record_chat_condition(record_hud_condition(item, hud_debug), chat_debug))

    def recover_mac(name, root, request, case):
        item = collect_mac_trial(root, request, selected[name], case, stop)
        if item is not None:
            finish_case('mac', name, case, run_id, root, record_chat_condition(record_hud_condition(item, hud_debug), chat_debug))
        elif not stop.is_set():
            print(f'Retry Mac fixture {name}/{case[0]} after missing its native exit marker: {root}', flush=True)
            with pending_lock:
                pending.insert(0, (name, case, run_id, True))

    on_native_receipt = getattr(args, 'on_native_receipt', None)

    def drain():
        while True:
            try:
                name, root, item = completed.get_nowait()
            except Empty:
                break
            if item.get('unmeasured'):
                omitted.append(item)
            else:
                collected[(name, item['fixture'])] = item
                record_trial(qa_home, revision, name, item, now(), private=private)
            if resource:
                item['resource_escape'] = score_report(item['report'], resource['profiles'][item['seed']], item['outcome'])
            if private_resource:
                print(f'{name} {item["resource_escape"]["profile"]} {item["resource_escape"]["outcome"]}', flush=True)
            elif held_out:
                print(f'Held-out {name} {item["outcome"]}', flush=True)
            else:
                print(f'{name} {item["fixture"]} {item["outcome"]} {item["report"]}', flush=True)
            checkpoint()
            if on_native_receipt is not None:
                on_native_receipt(name, item)
            discard_mac_fixture_copy(root, item, bench / 'retention.jsonl')

    checkpoint()
    print(f'Held-out attempt {run_id}' if held_out else f'Attempt {attempt}', flush=True)
    planned = sum(map(len, roster.values()))
    if len(collected) < planned:
        prior = signal.signal(signal.SIGTERM, lambda *_: stop.set())
        jobs = {}
        mac_recovery_jobs = set()
        admission_started = datetime.now(timezone.utc)
        try:
            with gate_queue as gate_request, work_queue as seat_request, ThreadPoolExecutor() as executor:
                try:
                    if reattach:
                        with pool_lock(pool):
                            slots = read_json(pool / 'pool-config.json')['bench_slots']['windows']
                            for (name, _), (root, request, case) in reattach.items():
                                slot = request.get('slot')
                                if type(slot) is not int or not 0 <= slot < slots:
                                    raise ValueError(f'Windows task has no reserved slot: {root}')
                                lock_path = pool / f'bench-windows-{slot}.lock'
                                handle = lock_path.open('a')
                                try:
                                    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                                    if live_telemetry is not None:
                                        live_telemetry.write_slot_owner(
                                            lock_path,
                                            owner_script='bench.py',
                                            role=work_type or 'exam',
                                            target=name,
                                            host='windows',
                                            slot=slot,
                                        )
                                        handle = _TrackedLease(handle, lock_path, os.getpid())
                                    jobs[executor.submit(recover, name, root, request, case)] = handle
                                except BaseException:
                                    handle.close()
                                    raise
                    for (name, _), (root, request, case) in mac_reattach.items():
                        mac_recovery_jobs.add(executor.submit(recover_mac, name, root, request, case))
                    while len(collected) < planned and not stop.is_set():
                        drain()
                        for job in tuple(jobs):
                            if job.done():
                                handle = jobs.pop(job)
                                handle.close()
                                job.result()
                                admission_started = datetime.now(timezone.utc)
                        for recovery in tuple(mac_recovery_jobs):
                            if recovery.done():
                                mac_recovery_jobs.remove(recovery)
                                recovery.result()
                                admission_started = datetime.now(timezone.utc)
                        if len(collected) == planned:
                            break
                        for host in output['hosts']:
                            if host == 'mac' and mac_recovery_jobs:
                                continue
                            with pending_lock:
                                waiting = sum(host == 'mac' or not item[3] for item in pending)
                            if max_workers is not None:
                                # Reattached trials keep their leases and count toward the shared limit.
                                waiting = min(waiting, max_workers - len(jobs) - len(mac_recovery_jobs))
                            if waiting <= 0:
                                continue
                            try:
                                endowment = {'work_type': work_type} if allocation else {}
                                claims = admit_workers(pool, waiting, 0, host, defer_to_gate=not gate_priority,
                                                       gate_priority=gate_priority, **endowment)
                            except TimeoutError:
                                continue
                            for slot, handle in claims:
                                jobs[executor.submit(work, host, slot, handle)] = handle
                                admission_started = datetime.now(timezone.utc)
                        if not (jobs or mac_recovery_jobs) and (datetime.now(timezone.utc) - admission_started).total_seconds() > args.slot_wait:
                            raise TimeoutError('No reserved benchmark slot could admit the outstanding trials')
                        stop.wait(2)
                except BaseException:
                    stop.set()
                    raise
                finally:
                    for job, handle in jobs.items():
                        try:
                            job.result()
                        finally:
                            handle.close()
        finally:
            signal.signal(signal.SIGTERM, prior)
            drain()
    if stop.is_set() or len(collected) != planned:
        raise RuntimeError(f'Benchmark interrupted, partial results are in {attempt}')
    if ladder and sha256(ladder.root / ladder.manifest) != ladder.digest:
        raise ValueError('The frozen ladder roster changed during the measurement')
    checkpoint(finished=True)
    if ladder and any(row['k'] != args.k or row['fail-harness'] for row in output['segments'].values()):
        raise IncompletePreparedRun(attempt, args.k)
    if replay or resource or held_out or ladder or getattr(args, 'gate_preview', False):
        return output
    if args.baseline and any(row['k'] != K or row['fail-harness'] for row in output['segments'].values()):
        raise ValueError(f'The production baseline needs all {K} scorable trials per segment. Resume from {attempt}')
    prefix = 'linux-' if args.host == 'linux' else ''
    canonical = results / f'{prefix}{revision}.json'
    # The full result stays the revision's default after a segment rerun.
    existing = read_json(canonical) if canonical.exists() else None
    if (production_visibility and not observer_thread and not getattr(args, 'sample_hud_fps', False)
            and (args.baseline or args.segments is None and args.k == K or not existing)):
        write_json(canonical, output)
    if args.baseline:
        write_json(results / f'baseline-{prefix}{revision}.json', output)
    print(json.dumps(output['headline']), flush=True)
    return output


def result_path(results, value):
    if Path(value).is_file():
        return Path(value)
    selector = re.fullmatch(r'((?:baseline-)?(?:linux-)?)([0-9a-f]{7,40})', value)
    if selector:
        prefix, sha = selector.groups()
        revision = git('rev-parse', '--verify', sha + '^{commit}')
        return results / f'{prefix}{revision}.json'
    raise ValueError(f'Provide a revision SHA, prefixed result selector or result file: {value}')


def production_pin(qa_home, host):
    config = read_json(qa_home / 'dads-beast/pool-config.json')
    selected = recorded_java_pin(qa_home, config, host)
    return git('rev-parse', '--verify', selected + '^{commit}')


def cached_gate_results(qa_home, revision, args, definitions, selected, *, held_out=None, private_view=False, baritone_sha256=None,
                        bridge_sha256=None, hud_debug=None, world_roster=None, ladder=None):
    if hud_debug is None:
        hud_debug = hud_supported(revision)
    evidence = held_out.evidence if held_out else ladder.root if ladder else qa_home / 'bench'
    root = evidence / 'results'
    live_view = args.host != 'linux' and not private_view and not held_out and not ladder
    prefix = 'linux-' if args.host == 'linux' else ''
    paths = [root / f'{prefix}{revision}.json', *sorted((root / revision).glob('*.json'), reverse=True)]
    bridge = native_bridge(qa_home, bridge_sha256)
    sections, conditions, attempts = {}, {}, []
    combined = {'segments': sections, 'conditions_by_segment': conditions}
    if bridge is None:
        return combined, attempts
    identity = {'revision': revision, 'tick_rate': args.tick_rate, 'hosts': [args.host],
                'suite_sha256': sha256(DEFINITIONS), 'bridge_sha256': sha256(bridge)}
    if held_out:
        identity.update(scope='held-out', held_out_roster=held_out.identity)
    elif ladder:
        identity['scope'] = 'ladder'
    if ladder:
        identity['ladder_roster'] = ladder.identity
    rosters = {}
    linux_settings = (read_json(qa_home / 'dads-beast/pool-config.json')['linux_benchmark']
                      if args.host == 'linux' else None)
    for path in paths:
        if not path.is_file():
            continue
        result = read_json(path)
        if (not result.get('finished_at') or any(result.get(key) != value for key, value in identity.items())
                or result.get('observer_handoff', False)
                or result.get('chat_debug', False) != getattr(args, 'chat_debug', True)
                or result.get('hud_fps_sampled')
                or result.get('hud_debug', False) != hud_debug
                or result.get('baritone_sha256') != baritone_sha256
                or baritone_sha256 and result.get('baritone_overlay') != BARITONE_OVERLAY
                or result.get('walk_driver') != ('baritone' if baritone_sha256 else None)
                or result.get('live_view', True) != live_view):
            continue
        accepted = False
        for name in selected:
            section = result['segments'].get(name)
            if name in sections or not section or section.get('invalid'):
                continue
            runs = section.get('runs', [])
            if any(trial.get('host') != args.host or trial.get('observer_handoff', False)
                   or not without_watcher(result, trial) for trial in runs):
                continue
            if linux_settings and any(not linux_evidence_matches(row, linux_settings) for row in runs):
                continue
            if name not in rosters:
                fixture_cases = (held_out.roster[name] if held_out else ladder.starts[name] if ladder
                                 else world_roster[name] if world_roster
                                 else cases(qa_home / 'bench/fixtures', definitions[name], K))
                fingerprint = sorted((key, seed, definitions[name]['start']['origin'],
                                      read_json(fixture / 'fixture.json')['sha256_of_tar'] if fixture else None)
                                     for key, seed, fixture in fixture_cases)
                rosters[name] = {case[0]: case for case in fixture_cases}, fingerprint
            by_fixture, fingerprint = rosters[name]
            if not fingerprint or trial_roster(runs) != fingerprint:
                continue
            try:
                verified = []
                for trial in runs:
                    report = trial.get('report')
                    if trial['outcome'] == 'fail-harness' and (
                            not report or not asserted_native_deadline(read_log(Path(report), 'game.log'))):
                        verified.append(trial)
                    else:
                        verified.append(reclassify_trial(path, trial, by_fixture[trial['fixture']],
                                                         revision, definitions[name], verify_source=True,
                                                         baritone_sha256=baritone_sha256))
            except (KeyError, OSError, TypeError, ValueError):
                continue
            if any(trial is None for trial in verified) or tick_rate_mismatches(verified, args.tick_rate):
                continue
            corrected = summarize(verified)
            if corrected['invalid']:
                continue
            sections[name] = corrected
            conditions[name] = gate_conditions(result)
            accepted = True
        if accepted:
            combined = {**result, 'segments': sections, 'conditions_by_segment': conditions}
            attempts.append(result['run_id'])
        if len(sections) == len(selected):
            break
    return combined, attempts


def merge_gate_results(before, latest):
    new_conditions = latest.get('conditions_by_segment')
    if new_conditions is None:
        new_conditions = {name: gate_conditions(latest) for name in latest['segments']}
    return {**latest, 'segments': {**before['segments'], **latest['segments']},
            'conditions_by_segment': {**before.get('conditions_by_segment', {}), **new_conditions}}


def comparable_passive_monitor(base, candidate):
    """A passive category can be compared only under the same native monitor."""
    base_sources, candidate_sources = (
        git('ls-tree', revision, '--', *PASSIVE_MONITOR_SOURCES) for revision in (base, candidate))
    return (any(line.endswith('\t' + PASSIVE_MONITOR_SOURCES[0]) for line in base_sources.splitlines())
            and base_sources == candidate_sources)


def gate_category_evidence(definitions, include_passive, name, trial):
    report = Path(trial['report'])
    _, terminal = classify(report, definitions[name]['pass'], trial['returncode'],
                           trial.get('timed_out', False), include_passive=False)
    if terminal:
        yield terminal
    if include_passive:
        yield from (violation_category(event) for event in violation_events(report, subject='mushroom'))


def run_gate(args, qa_home, definitions):
    if not all(re.fullmatch(r'[a-fA-F0-9]{7,40}', ref) for ref in (args.candidate, args.base)):
        raise ValueError('Gate revisions must identify immutable commits by SHA')
    candidate, base = (git('rev-parse', '--verify', ref + '^{commit}') for ref in (args.candidate, args.base))
    version = getattr(args, 'ladder_version', None)
    ladder = None
    scope = getattr(args, 'ready_rungs', None)
    if scope and (version is None or args.override is not None or not args.claims):
        raise ValueError('A scoped prepared gate needs a ladder version and a measured claim')
    if version is not None:
        ladder = load_roster(qa_home, args.host, version, definitions, scope=scope)
    elif args.override is None:
        installed = available_roster(qa_home, args.host, definitions)
        if installed and installed.version >= 2:
            ladder = installed
    if ladder:
        require_prepared_route(ladder, definitions, scope=scope)
    path = qa_home / 'bench/gates' / f'{candidate}.json'
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.with_suffix(f'.{args.host}.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError(f'A benchmark comparison is already running for {candidate} on {args.host}') from error
        if ladder:
            return evaluate_gate(args, qa_home, ladder.definitions, candidate, base, path, ladder=ladder)
        return evaluate_gate(args, qa_home, definitions, candidate, base, path)


def evaluate_gate(args, qa_home, definitions, candidate, base, path, *, ladder=None):
    claim_groups = defaultdict(list)
    if ladder:
        for name, definition in definitions.items():
            if definition.get('parent'):
                claim_groups[definition['parent']].append(name)
    for claim in args.claims:
        if claim not in definitions and not (claim.startswith('category:') and claim[9:].strip()) \
                and not (claim.startswith('metric:') and claim.split(':')[1] in METRICS
                         and claim.count(':') <= 2 and (claim.count(':') == 1
                             or claim.split(':')[2] in definitions or claim.split(':')[2] in claim_groups)):
            raise ValueError(f'Unknown benchmark claim: {claim!r}. Use --claim for category keys containing commas.')
    if base != production_pin(qa_home, args.host):
        raise ValueError('The gate base differs from the current Java production pin')
    holdout = None
    if ladder:
        if args.tick_rate != 20 or not getattr(args, 'hud_debug', False) or not getattr(args, 'chat_debug', True):
            raise ValueError('The prepared promotion gate requires HUD, chat and 20 TPS in both arms')
        holdout = configured_holdout(qa_home, args.host, definitions, ladder=ladder)
        if holdout is None:
            raise ValueError('The prepared promotion gate needs a sealed held-out roster')
    deployed = installed_walk_profile(qa_home, args.host)
    base_jar, base_digest = None, None
    if deployed and args.host == 'mac':
        digest = deployed['baritone_sha256']
        base_jar, base_digest = walking_profile(qa_home / 'mac-runtime' / f'baritone-{digest}.jar', args.host)
        if base_digest != digest:
            raise ValueError('The production walking artifact changed before the gate')
    bridge_digest = deployed.get('bridge_sha256')
    baritone_jar, baritone_sha256 = walking_profile(getattr(args, 'candidate_baritone_jar', None) or base_jar, args.host)
    if ladder and args.host == 'linux':
        base_digest = baritone_sha256 = deployed.get('baritone_sha256')
    profile_change = baritone_sha256 != base_digest
    changed = git('diff', '--no-renames', '--name-only', base, candidate, '--').splitlines()
    full_suite = bool(ladder or getattr(args, 'full_suite', False))
    if args.issue is not None and args.issue <= 0:
        raise ValueError('--issue must identify a positive GitHub issue number')
    if args.override is not None and full_suite:
        raise ValueError('--full-suite needs a measured gate')
    if args.override is not None and (profile_change or not args.override.strip() or args.change_kind != 'infrastructure'
                                      or args.claims or any(p.startswith('mods/') for p in changed)):
        raise ValueError('An override requires a reason and an infrastructure fix without mod changes or claims')
    selected = list(definitions)
    if args.override is not None or (not full_suite and
            not args.claims and not profile_change and all(path.startswith('docs/') and path.endswith('.md') for path in changed)):
        selected = []
    end_entry_check = None
    if END_ENTRY in selected:
        portal_paths = [path for path in changed if affects(path, END_ENTRY)]
        reason = ('declared full-suite comparison' if full_suite else
                  end_entry_gate_trigger(git, base, candidate, portal_paths, args.claims))
        if reason:
            end_entry_check = {'decision': 'measure', 'reason': reason}
        else:
            selected.remove(END_ENTRY)
            end_entry_check = {'decision': 'skip', 'reason': 'no portal-related change or claim'}
    try:
        host_receipts = benchmark_host_receipts(path, candidate)
    except FileNotFoundError:
        host_receipts = {}
    information = {}
    evidence = None
    if selected and not ladder and (qa_home / DATABASE).is_file():
        at = datetime.now(timezone.utc).timestamp()
        with samples(qa_home) as db:
            evidence = JavaEvidence(db, args.host, at)
    if evidence and evidence.by_stage:
        version = java_build(candidate, '')[2]
        weighted_revision = display_runtime(REPO, candidate) if getattr(args, 'hud_debug', False) else candidate
        base_runtime = display_runtime(REPO, base) if getattr(args, 'hud_debug', False) else base
        prior = host_receipts.get(args.host, {}).get('information_selection', {})
        context = {'base': base, 'tick_rate': args.tick_rate, 'claims': sorted(args.claims),
                   'suite': sha256(DEFINITIONS), 'walking_profile': baritone_sha256,
                   'runtime': weighted_revision, 'full_suite': full_suite}
        if prior.get('context') == context:
            selected, information = prior['selected'], prior
        else:
            weights = evidence.stages(weighted_revision, definitions, version, args.tick_rate)
            eligible = {name: weights[name] for name in selected}
            mandatory = set(args.claims) | ({END_ENTRY} if end_entry_check and END_ENTRY in eligible else set())
            if full_suite or profile_change or any(claim.startswith('category:') for claim in args.claims):
                mandatory.update(eligible)
            mandatory.update(name for name in eligible if changed_lines(base_runtime, weighted_revision, name))
            selected = gate_scope(eligible, mandatory)
            information = {'context': context, 'selected': selected, 'mandatory': sorted(set(selected) & mandatory),
                           'omitted': sorted(eligible.keys() - set(selected)),
                           'weights': {name: asdict(value) | {'faded': value.faded}
                                       for name, value in weights.items()}}
    # Leave an interrupted or inconclusive evaluation on the rejecting side.
    metadata = {'version': 1, 'candidate': candidate, 'base': base, 'host': args.host,
                'tick_rate': args.tick_rate, 'at': now(), 'scope': selected,
                'changed_paths': changed, 'change_kind': args.change_kind,
                'baritone_overlay': BARITONE_OVERLAY, 'watcher_enabled': False}
    if end_entry_check:
        metadata['end_entry_regression'] = end_entry_check
    if full_suite:
        metadata['full_suite'] = True
    if ladder:
        metadata['prepared_ladder'] = ladder.identity
        metadata['prepared_cohort_size'] = ladder.cohort_size
    if information:
        metadata['information_selection'] = information
    if args.host == 'linux':
        metadata['platform'] = 'linux'
    if baritone_sha256 and selected:
        metadata['baritone_sha256'] = {'base': base_digest, 'candidate': baritone_sha256}
        metadata['walk_driver'] = {'base': 'baritone' if base_digest else 'rules', 'candidate': 'baritone'}

    def publish(receipt):
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.with_suffix('.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            current = benchmark_host_receipts(path, candidate) if path.is_file() else {}
            current[args.host] = receipt
            write_json(path, {'version': 2, 'candidate': candidate, 'hosts': current})

    parkour_proof = getattr(args, 'parkour_evidence', None)
    dojo_proof = getattr(args, 'dojo_evidence', None)
    skill_reports = getattr(args, 'skill_reports', None)
    from learned_skill_gate import REGISTRY
    registration_gate = REGISTRY in changed
    movement_bet = AGILITY_PATHS.intersection(changed) and AGILITY_PATHS.issubset(
        git('ls-tree', '-r', '--name-only', base, '--', *sorted(AGILITY_PATHS)).splitlines())
    if parkour_proof or dojo_proof or movement_bet or registration_gate or skill_reports:
        try:
            if (not (parkour_proof or dojo_proof) or (not ladder and not NATURAL_SUITE.issubset(selected))
                    or not args.claims or args.change_kind != 'fix'):
                raise ValueError('Dojo transfer needs paired skill evidence and a declared claim across the full suite')
            if registration_gate or skill_reports:
                from learned_skill_gate import checked_registry_arms, earned_starts, registry_delta, verify_registration

                if not registration_gate or not dojo_proof or not skill_reports:
                    raise ValueError('Learned-skill registration needs a changed registry, public reports and paired Dojo proof')

                def registry(revision):
                    if not git('ls-tree', '-r', '--name-only', revision, '--', REGISTRY).strip():
                        return {}
                    return json.loads(git('show', f'{revision}:{REGISTRY}'))

                registrations = registry_delta(registry(base), registry(candidate))
                if not registrations:
                    raise ValueError('The candidate does not declare a new or changed learned skill')
                checked = checked_registry_arms(dojo_proof, qa_home, base, candidate, args.host)
                starts = earned_starts(skill_reports, qa_home / 'bench/runs')
            if dojo_proof:
                metadata['dojo_transfer'] = compare_dojo(dojo_proof, base, candidate, args.host)
                if movement_bet and 'parkour' not in metadata['dojo_transfer'] and not parkour_proof:
                    raise ValueError('A shared agility change needs a matched parkour guard')
            if registration_gate:
                metadata['skill_registration'] = verify_registration(registrations, starts, checked, metadata['dojo_transfer'])
            if parkour_proof:
                def profile(revision):
                    return json.loads(git('show', f'{revision}:{AGILITY_PROFILE}'))
                metadata['parkour_transfer'] = verify_parkour_transfer(
                    *parkour_proof, base, candidate, args.host, profile(base), profile(candidate))
        except (OSError, KeyError, subprocess.CalledProcessError, TypeError, ValueError) as error:
            publish({**metadata, 'verdict': 'REJECT', 'reason': str(error)})
            print(str(error), file=sys.stderr)
            return 1

    if args.issue is not None and selected and args.override is None:
        from bet_queue import begin_gate
        from kb import KNOWLEDGE_DATABASE, writer

        database = qa_home / KNOWLEDGE_DATABASE
        if database.is_file():
            with writer(database) as db:
                if begin_gate(db, args.issue, candidate, base, args.host):
                    metadata['bet_issue'] = args.issue
    publish({**metadata, 'verdict': 'REJECT', 'reason': 'Benchmark evaluation in progress'})
    attempts = {base: [], candidate: []}
    try:
        if not ladder:
            holdout = configured_holdout(qa_home, args.host, definitions) if selected else None
    except (OSError, KeyError, TypeError, ValueError) as error:
        message = 'The installed held-out roster did not validate'
        publish({**metadata, 'verdict': 'REJECT', 'reason': message})
        raise ValueError(message) from error
    visible_roster, world_pool = (None, None)
    if selected and not ladder and getattr(args, 'rotating_worlds', False):
        manifest = qa_home / 'bench/selection/world-rosters' / args.host / f'{base}-{candidate}.json'
        roster_names = list(definitions) if not manifest.is_file() else selected
        visible_roster, world_pool = gate_roster(qa_home / 'bench/fixtures', definitions, roster_names, args.host,
                                                base, candidate, manifest=manifest,
                                                focus=getattr(args, 'world_focus', None))
        if information:
            # Preserve the pinned identities and the requested terrain mix, and
            # use one fixture order for both arms and all retries.
            orders = information.setdefault('visible_order', {})
            for name in selected:
                if evidence and name not in orders:
                    weight = lambda case: evidence.world_weight(
                        weighted_revision, name, json.loads(world_identity(name, case, definitions[name]))['identity'],
                        version, args.tick_rate)
                    starts = visible_roster[name]
                    if name == 'S1-stone' and getattr(args, 'world_focus', None):
                        # Keep terrain-focused starts in the first look.
                        ranked = sorted(starts[:FIRST_LOOK], key=weight, reverse=True)
                        ranked += sorted(starts[FIRST_LOOK:], key=weight, reverse=True)
                    else:
                        ranked = sorted(starts, key=weight, reverse=True)
                    orders[name] = [case[0] for case in ranked]
                if name in orders:
                    positions = {fixture: index for index, fixture in enumerate(orders[name])}
                    visible_roster[name].sort(key=lambda case: positions[case[0]])
            publish({**metadata, 'verdict': 'REJECT', 'reason': 'Benchmark evaluation in progress'})
        metadata['world_pool'] = world_pool
    private_attempts = {base: [], candidate: []}
    preview_receipts = {False: defaultdict(list), True: defaultdict(list)}
    if holdout:
        metadata['held_out_roster'] = holdout.identity
    adapter = (prepared_comparison(REPO, base, candidate, getattr(ladder, 'calibration_revision', None), selected)
               if ladder else assisted_comparison(REPO, args.host, base, candidate, selected, definitions))
    if adapter:
        metadata['fixture_adapter'] = adapter
    gate_hud = getattr(args, 'hud_debug', False)
    metadata['hud_debug'] = gate_hud
    metadata['chat_debug'] = getattr(args, 'chat_debug', True)
    sides = {base: 'base', candidate: 'candidate'}

    def runtime_groups(revision, names):
        return display_runtime_groups(REPO, revision, names, adapter, sides[revision], hud=gate_hud, chat=metadata['chat_debug'])

    def prepared_resume(evidence, runtime, held_out):
        for path in sorted((evidence / 'results' / runtime).glob('*.json'), reverse=True):
            receipt = read_json(path)
            if (receipt.get('ladder_roster') == ladder.identity
                    and receipt.get('held_out_roster') == (held_out.identity if held_out else None)
                    and receipt.get('hosts') == [args.host] and receipt.get('work_type') == 'exam'
                    and receipt.get('watcher_enabled') is False
                    and receipt.get('tick_rate') == args.tick_rate
                    and receipt.get('hud_debug') == gate_hud and receipt.get('chat_debug') == metadata['chat_debug']
                    and receipt.get('bridge_sha256') == sha256(native_bridge(qa_home, bridge_digest))
                    and receipt.get('baritone_sha256') == baritone_sha256
                    and receipt.get('suite_sha256') == sha256(DEFINITIONS)):
                return [path]
        return []

    if selected and gate_hud:
        metadata['hud_profile'] = {'blobs': checkout_blobs(REPO),
                                   'runtimes': {side: runtime_groups(revision, selected)
                                                for revision, side in sides.items()}}

    full_count = ladder.cohort_size if ladder else K

    def measure(revision, names, *, resume_standing=True, held_out=None, k=full_count, resume_preview=True):
        combined = {'segments': {}}
        evidence = held_out.evidence if held_out else ladder.root if ladder else qa_home / 'bench'
        prior = preview_receipts[bool(held_out)]
        runtimes = runtime_groups(revision, names)
        if args.host == 'linux' and gate_hud:
            prepare_linux_revisions(qa_home, base, runtimes)
        for runtime, scope in runtimes.items():
            scopes = None if scope == list(definitions) else scope
            resume = list(prior[runtime]) if k == full_count and resume_preview else []
            if not resume and ladder and k == full_count and resume_preview:
                resume = prepared_resume(evidence, runtime, held_out)
            arm_jar = baritone_jar if revision == candidate else base_jar
            options = argparse.Namespace(revision=runtime, segments=scopes, k=k, tick_rate=args.tick_rate,
                                         baseline=False, host=args.host, slot_wait=args.slot_wait, resume=resume,
                                         reattach=[], reattach_mac=[], baritone_jar=arm_jar, bridge_sha256=bridge_digest,
                                         resume_standing=resume_standing and not ladder and not holdout and not arm_jar,
                                         chat_debug=metadata['chat_debug'], hud_debug=gate_hud,
                                         gate_priority=True, gate_private_view=bool(holdout), gate_preview=k < full_count,
                                         linux_bridge_source=base if ladder else None,
                                         world_roster=visible_roster, world_pool=world_pool,
                                         weighted_order=scope if information else None)
            extra = {'ladder': ladder} if ladder else {}
            if held_out:
                extra['held_out'] = held_out
            try:
                result = run(options, qa_home, definitions, **extra)
            except IncompletePreparedRun as error:
                options.resume = [error.attempt]
                result = run(options, qa_home, definitions, **extra)
            if held_out:
                private_attempts[revision].append(result['run_id'])
            else:
                attempts[revision].append(result['run_id'])
            if k < full_count:
                prior[runtime].append(evidence / 'results' / runtime / f'{result["run_id"]}.json')
            combined = merge_gate_results(combined, result)
        return combined

    def collect_cohort(held_out=None):
        results = []
        for revision in (base, candidate):
            combined = {'segments': {}}
            for runtime, scope in runtime_groups(revision, selected).items():
                options = {'hud_debug': gate_hud}
                if visible_roster:
                    options['world_roster'] = visible_roster
                if holdout:
                    options.update(held_out=held_out, private_view=True)
                digest = baritone_sha256 if revision == candidate else base_digest
                if digest:
                    options['baritone_sha256'] = digest
                if bridge_digest:
                    options['bridge_sha256'] = bridge_digest
                if ladder:
                    options['ladder'] = ladder
                cached, run_ids = cached_gate_results(qa_home, runtime, args, definitions, scope, **options)
                (private_attempts if held_out else attempts)[revision].extend(run_ids)
                if cached['segments']:
                    combined = merge_gate_results(combined, cached)
            results.append(combined)
        return results

    def finish_cohort(results, held_out=None):
        for index, revision in enumerate((base, candidate)):
            missing = [name for name in selected if name not in results[index]['segments']]
            if missing:
                result = measure(revision, missing, held_out=held_out)
                results[index] = merge_gate_results(results[index], result)

    def retry_invalid(results, verdict, held_out=None):
        for i, (revision, side) in enumerate(((base, 'base'), (candidate, 'candidate'))):
            invalid = [name for name in verdict['invalid_segments']
                       if results[i]['segments'][name]['invalid']
                       or verdict['segments'][name].get('tick_rate_mismatches', {}).get(side)]
            if invalid:
                result = measure(revision, invalid, resume_standing=False, held_out=held_out, resume_preview=False)
                results[i] = merge_gate_results(results[i], result)

    def first_look(results, comparison):
        def preview(full, held_out=None, *, names=selected):
            samples = []
            for arm, revision in enumerate((base, candidate)):
                result = {'segments': {}, 'conditions_by_segment': {}}
                for name in names:
                    segment = full[arm]['segments'].get(name)
                    if segment is None:
                        continue
                    if all(name in cached['segments'] for cached in full):
                        result['segments'][name] = segment
                    else:
                        cases_for_segment = (held_out.roster[name] if held_out else visible_roster[name] if visible_roster
                                             else cases(qa_home / 'bench/fixtures', definitions[name], FIRST_LOOK))
                        wanted = {case[0] for case in cases_for_segment[:FIRST_LOOK]}
                        result['segments'][name] = summarize([row for row in segment['runs'] if row['fixture'] in wanted])
                    result['conditions_by_segment'][name] = full[arm]['conditions_by_segment'][name]
                if result['segments']:
                    result.update(next(iter(result['conditions_by_segment'].values())))
                missing = [name for name in names if name not in result['segments']]
                if missing:
                    result = merge_gate_results(result, measure(revision, missing, held_out=held_out, k=FIRST_LOOK))
                samples.append(result)
            return samples

        targets = [name for name in selected if name in args.claims]
        remaining = [name for name in selected if name not in targets]
        if targets and remaining:
            visible = preview(results, names=targets)
            decision = compare_gate(*visible, targets)
            if decisive_gate(decision) == 'REJECT':
                decision.update(reason='Decisive regression on a claimed segment',
                                first_look={'trials_per_segment': FIRST_LOOK, 'verdict': 'REJECT'})
                return decision
            guards = preview(results, names=remaining)
            visible = [merge_gate_results(target, guard) for target, guard in zip(visible, guards)]
        else:
            visible = preview(results)
        decision = comparison(*visible)
        verdict = decisive_gate(decision)
        if verdict == 'PASS' and holdout:
            blind = preview(collect_cohort(holdout), holdout)
            decision = comparison(*visible, held_out=blind)
            verdict = decisive_gate(decision)
        if verdict is None:
            return None
        if verdict == 'REJECT':
            decision.update(verdict='REJECT', reason='Decisive regression at the first paired look')
        decision['first_look'] = {'trials_per_segment': FIRST_LOOK, 'verdict': verdict}
        return decision

    if args.override is not None:
        reason = args.override.strip()
        audit = post_gate_comment(191, f'**Java benchmark emergency override**\n\n'
                                  f'Candidate `{candidate}` against `{base}` on {args.host}.\n\n{reason}')
        metadata['override'] = {**audit, 'reason': reason}
        decision = {'verdict': 'PASS', 'reason': 'emergency infrastructure override',
                    'segments': {}, 'claims': {}}
    elif not selected:
        decision = {'verdict': 'PASS', 'reason': 'no measurable effect', 'segments': {}, 'claims': {}}
    else:
        category_evidence = None
        if any(claim.startswith('category:') for claim in args.claims):
            include_passive = comparable_passive_monitor(base, candidate)
            metadata['passive_categories_comparable'] = include_passive
            category_evidence = partial(gate_category_evidence, definitions, include_passive)

        results = collect_cohort()
        matched = [name for name in selected if all(name in result['segments'] for result in results)]
        early = compare_gate(*results, matched, require_postmortem=True) if matched and not ladder and category_evidence is None else None
        if early and early['regressions']:
            # A measured regression is enough to reject. Only a complete
            # comparison can grant permission to promote.
            decision = early
        else:
            completion_max_ticks = ({name: definitions[name]['max_ticks'] for name in selected}
                             if any(claim.startswith('metric:completion-seconds') for claim in args.claims) else None)
            comparison = partial(compare_gate, segments=selected, claims=args.claims, change_kind=args.change_kind,
                                 category_evidence=category_evidence, require_postmortem=True,
                                 **({'claim_groups': claim_groups} if claim_groups else {}),
                                 **({'max_ticks': completion_max_ticks} if completion_max_ticks else {}))
            try:
                decision = first_look(results, comparison) if not ladder and getattr(args, 'sequential', False) else None
                if decision is None:
                    finish_cohort(results)
                    decision = comparison(*results)
                    if decision['invalid_segments']:
                        retry_invalid(results, decision)
                        decision = comparison(*results)
                if holdout and 'first_look' not in decision and not decision['regressions']:
                    blind = collect_cohort(holdout)
                    finish_cohort(blind, holdout)
                    decision = comparison(*results, held_out=blind)
                    if decision['held_out']['invalid_segments']:
                        retry_invalid(blind, decision['held_out'], holdout)
                        decision = comparison(*results, held_out=blind)
            except (KeyError, OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
                if not holdout:
                    raise
                message = 'Evaluation incomplete. See the private host evidence.'
                publish({**metadata, 'verdict': 'REJECT', 'reason': message})
                write_json(holdout.evidence / 'last-error.json', {'candidate': candidate, 'at': now(), 'error': str(error)})
                return 1
            if holdout:
                metadata['held_out_attempts'] = private_attempts
                if sha256(holdout.root / (ladder.manifest if ladder else 'roster.json')) != holdout.sha256:
                    raise ValueError('The held-out roster changed during the evaluation')
    if ladder and sha256(ladder.root / ladder.manifest) != ladder.digest:
        raise ValueError('The public prepared roster changed during the evaluation')
    if args.override is None and selected and not decision.get('invalid_segments'):
        try:
            from visual_review import index_winners
            index_winners(qa_home / 'bench/runs', results, decision['segments'])
        except (ImportError, OSError, KeyError, ValueError, TypeError, RuntimeError) as error:
            print(f'Optional paired film index unavailable ({type(error).__name__})', file=sys.stderr)
    guards = regression_guards(definitions, args.host, args.tick_rate)
    for name, row in decision['segments'].items():
        if name in guards:
            row['regression_guard'] = guards[name]
    table = gate_table(decision)
    if selected and not ladder and args.tick_rate == 20:
        try:
            ladder = available_roster(qa_home, args.host, definitions)
            if ladder:
                metadata['ladders'], rung_table = gate_scoreboard(
                    ladder, {'base': base, 'candidate': candidate}, datetime.now(timezone.utc),
                    bridge=decision.get('bridge_sha256'))
                table += rung_table
        except (OSError, KeyError, TypeError, ValueError) as error:
            print(f'Ladder scoreboard unavailable. {error}', file=sys.stderr)
    for drill, row in metadata.get('dojo_transfer', {}).items():
        table += f"\nDojo {drill} matched {row['pairs']} courses with a {row['mean_gain']:+.1f}-point change."
    if parkour := metadata.get('parkour_transfer'):
        table += (f"\nMatched parkour gained {parkour['mean_gain']:.1f} points "
                  f"on {parkour['pairs']} courses with one-sided p={parkour['one_sided_p']:.3g}.")
    if metadata.get('passive_categories_comparable') is False:
        table += '\nPassive categories require matching native monitors. Terminal failure counts are comparable.'
    print(table)
    if args.issue is not None and not (args.issue == 191 and args.override is not None):
        try:
            metadata['issue_comment'] = post_gate_comment(
                args.issue, f'Benchmark `{candidate}` against `{base}` on {args.host} at {args.tick_rate} TPS.\n\n{table}')
        except (OSError, ValueError) as error:
            metadata['issue_comment_failed'] = True
            print(f'Gate result could not post to issue #{args.issue}: {type(error).__name__}', file=sys.stderr)
    receipt = {**metadata, **decision, 'measured_scope': list(decision['segments']),
               'completed_at': now(), 'attempts': attempts}
    knowledge = [sys.executable, str(Path(__file__).with_name('kb.py')), '--qa-home', str(qa_home)]
    publish(receipt)
    recorded = subprocess.run([*knowledge, 'record-gate-result', '--gate-file', str(path)],
                              input=json.dumps(receipt), text=True, check=True, stdout=subprocess.PIPE, timeout=18)
    if json.loads(recorded.stdout)['architecture_suspect']:
        try:
            subprocess.run([*knowledge, 'sync-architecture'], check=True, timeout=60)
        except (OSError, subprocess.SubprocessError):
            print('Architecture issue filing is pending. Retry with kb.py sync-architecture.', file=sys.stderr)
    return int(decision['verdict'] != 'PASS')


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    cmds = parser.add_subparsers(dest='command', required=True)
    execute = cmds.add_parser('run')
    execute.add_argument('--revision', required=True)
    execute.add_argument('--segments', type=lambda value: value.split(','))
    execute.add_argument('--k', type=int, help='sample this many starts from the selected roster')
    execute.add_argument('--tick-rate', type=int, default=20, choices=range(1, 1001),
                         metavar='TPS')
    execute.add_argument('--slot-wait', type=int, default=240, metavar='SECONDS')
    execute.add_argument('--max-workers', type=int, help='cap concurrent workers across hosts for this run')
    execute.add_argument('--baseline', action='store_true')
    execute.add_argument('--after-promotion', action='store_true',
                         help='refresh the fixed baseline without repeating End-entry guard coverage')
    execute.add_argument('--baritone-jar', type=Path)
    execute.add_argument('--hud-debug', action=argparse.BooleanOptionalAction, default=True,
                         help='Render the local thought HUD. Turn it off for matched display diagnostics.')
    execute.add_argument('--sample-hud-fps', action='store_true',
                         help='Record native in-world FPS samples for a paired HUD measurement')
    execute.add_argument('--chat-debug', action=argparse.BooleanOptionalAction, default=argparse.SUPPRESS)
    execute.add_argument('--watch', action='store_true',
                         help='share a public Mac or Linux practice trial with the watcher and Multiverse')
    execute.add_argument('--host', choices=('mac', 'windows', 'linux', 'mixed'), default='mac')
    execute.add_argument('--observer-thread', type=UUID,
                         help='observe eligible disposable Mac trials and route calibrated findings')
    execute.add_argument('--resume', action='append', default=[], type=Path, metavar='ATTEMPT_JSON')
    execute.add_argument('--resume-standing', action='store_true',
                         help='reuse matching native trial receipts from the standing backlog')
    execute.add_argument('--reattach', action='append', default=[], type=Path, metavar='WINDOWS_LAUNCH_JSON')
    execute.add_argument('--reattach-mac', action='append', default=[], type=Path, metavar='MAC_LAUNCH_JSON')
    execute.add_argument('--resource-roster', type=Path, help='use a versioned private or creative fresh-start roster')
    execute.add_argument('--resource-case', help='run the named profile from a creative roster')
    execute.add_argument('--ladder-version', type=int, help='measure the named frozen ladder roster version')
    report = cmds.add_parser('report', description=(
        'Compare two results by file or revision SHA. Use linux-<SHA> for a Linux result '
        'and baseline-linux-<SHA> for a frozen Linux baseline.'))
    report.add_argument('before')
    report.add_argument('after')
    holdout = cmds.add_parser('report-holdout', help='diagnose a matched visible and held-out comparison')
    holdout.add_argument('visible_base', type=Path)
    holdout.add_argument('visible_candidate', type=Path)
    holdout.add_argument('held_out_base', type=Path)
    holdout.add_argument('held_out_candidate', type=Path)
    holdout.add_argument('--claim', action='append', default=[], help='one exact segment or category claim (repeatable)')
    holdout.add_argument('--change-kind', choices=('fix', 'refactor', 'infrastructure'), default='fix')
    freeze = cmds.add_parser('freeze')
    freeze.add_argument('segment')
    freeze.add_argument('manifests', type=Path, nargs='+')
    freeze.add_argument('--provenance', type=Path)
    freeze.add_argument('--cohort-size', type=int, default=K, help='size of an archived prepared rung')
    freeze.add_argument('--ladder-version', type=int, help='freeze a prepared archived rung in the specified roster version')
    freeze.add_argument('--host', choices=('mac', 'windows', 'linux'), default='mac')
    visibility = freeze.add_mutually_exclusive_group()
    visibility.add_argument('--sealed', action='store_true', help='freeze into the private prepared cohort')
    visibility.add_argument('--practice', action='store_true', help='add reopened starts for public practice')
    roster = cmds.add_parser('publish-prepared-roster', help='publish a completed immutable prepared route')
    roster.add_argument('--host', choices=('mac', 'windows', 'linux'), required=True)
    roster.add_argument('--ladder-version', type=int, required=True)
    roster.add_argument('--cohort-size', type=int, help='size of each prepared rung in the frozen roster')
    roster.add_argument('--sealed', action='store_true', help='publish the private cohort after its public roster')
    roster.add_argument('--fixture-revision', help='exact public fixture harness reference for older production baselines')
    roster.add_argument('--ready-rungs', nargs='+', help='publish just the prepared rungs in this comparison')
    gate = cmds.add_parser('gate')
    gate.add_argument('--candidate', required=True)
    gate.add_argument('--base', required=True)
    gate.add_argument('--candidate-baritone-jar', type=Path)
    gate.add_argument('--claims', type=lambda value: value.split(','), action='extend', default=[],
                      help='comma-separated claims without embedded commas')
    gate.add_argument('--claim', dest='claims', action='append',
                      help='one exact claim, including any commas in a category key (repeatable)')
    gate.add_argument('--change-kind', choices=('fix', 'refactor', 'infrastructure'), default='fix')
    gate.add_argument('--issue', type=int, help='post the verdict to the owning GitHub issue')
    gate.add_argument('--override', help='reason for an emergency infrastructure repair, posted to #191')
    gate.add_argument('--dojo-evidence', action='append', nargs=2, type=Path, metavar=('BASE_JSONL', 'CANDIDATE_JSONL'),
                      help='repeat for affected drills before the full S0–S8 transfer gate')
    gate.add_argument('--skill-report', dest='skill_reports', action='append', type=Path,
                      help='public native report establishing a candidate learned-skill registration (repeatable)')
    gate.add_argument('--parkour-evidence', nargs=2, type=Path, metavar=('BASE_JSONL', 'CANDIDATE_JSONL'),
                      help='require parkour improvement on the exact SHAs before natural guard runs')
    gate.add_argument('--world-focus', choices=tuple(FOCUS_GROUPS),
                      help='match the selected start geographies in S1')
    gate.add_argument('--chat-debug', action=argparse.BooleanOptionalAction, default=argparse.SUPPRESS)
    gate.set_defaults(hud_debug=True, rotating_worlds=True)
    gate.add_argument('--host', choices=('mac', 'windows', 'linux'), default='mac')
    gate.add_argument('--tick-rate', type=int, choices=range(1, 1001), default=20, metavar='TPS')
    gate.add_argument('--slot-wait', type=int, default=3600, metavar='SECONDS')
    gate.add_argument('--sequential', action=argparse.BooleanOptionalAction, default=True,
                      help='stop at a decisive matched first look and continue close results')
    gate.add_argument('--full-suite', action='store_true',
                      help='declare that the comparison needs every segment, including settled guards')
    gate.add_argument('--ladder-version', type=int, help='compare every rung in an exact prepared roster')
    gate.add_argument('--ready-rungs', nargs='+', help='compare the exact public and sealed roster for these rungs')
    return parser.parse_args()


def main():
    args = parse_args()
    qa_home = args.qa_home.resolve()
    definitions = {item['id']: item for item in read_json(DEFINITIONS)}
    bench = qa_home / 'bench'
    try:
        if args.command == 'run':
            ladder = (load_roster(qa_home, args.host, args.ladder_version, definitions)
                      if args.ladder_version is not None else None)
            full_count = ladder.cohort_size if ladder else K
            args.k = full_count if args.k is None else args.k
            if not 1 <= args.k <= full_count:
                raise ValueError(f'--k must be between 1 and {full_count} for the selected roster')
            run(args, qa_home, ladder.definitions if ladder else definitions, ladder=ladder)
        elif args.command == 'report':
            before, after = (read_json(result_path(bench / 'results', value))
                             for value in (args.before, args.after))
            print(compare(before, after))
        elif args.command == 'report-holdout':
            base, candidate, held_base, held_candidate = (
                read_json(path) for path in (args.visible_base, args.visible_candidate,
                                             args.held_out_base, args.held_out_candidate))
            segments = list(base['segments'])
            if not segments or any(set(result['segments']) != set(segments) or not result.get('finished_at')
                                   for result in (base, candidate, held_base, held_candidate)):
                raise ValueError('Visible and held-out receipts must finish the same segment scope')
            completion_max_ticks = None
            if any(claim.startswith('metric:completion-seconds') for claim in args.claim):
                ladder = base.get('ladder_roster')
                _, specs = rung_specs(definitions, ladder['version']) if ladder else (None, definitions)
                completion_max_ticks = {name: specs[name]['max_ticks'] for name in segments}
            decision = compare_gate(base, candidate, segments, args.claim, change_kind=args.change_kind,
                                    held_out=(held_base, held_candidate), max_ticks=completion_max_ticks)
            print('Holdout comparison (diagnostic)')
            print(gate_table(decision))
            return int(decision['verdict'] != 'PASS')
        elif args.command == 'gate':
            return run_gate(args, qa_home, definitions)
        elif args.command == 'publish-prepared-roster':
            print(publish_prepared_roster(qa_home, args.host, args.ladder_version, definitions,
                                          sealed=args.sealed, fixture_revision=args.fixture_revision,
                                          scope=args.ready_rungs, cohort_size=args.cohort_size))
        else:
            if args.cohort_size != K and (args.ladder_version is None or args.practice or args.cohort_size < K):
                raise ValueError(f'--cohort-size needs an archived prepared rung and at least {K} starts')
            provenance = read_json(args.provenance) if args.provenance else None
            if args.ladder_version is None:
                if args.sealed or args.practice:
                    raise ValueError('--sealed and --practice require a prepared ladder version')
                print(freeze_segment(bench / 'fixtures', definitions[args.segment], args.manifests, provenance))
            else:
                version, rungs = rung_specs(definitions, args.ladder_version)
                if version < 3 or version != args.ladder_version:
                    raise ValueError('Expected the archived prepared rung suite')
                if args.practice:
                    root = bench / 'ladders' / args.host / f'v{version}' / 'practice'
                    for path in add_practice_fixtures(qa_home, root, rungs[args.segment], args.manifests):
                        print(path)
                    return 0
                if args.sealed:
                    private_root = bench / 'held-out' / args.host / f'prepared-v{version}'
                    private_root.mkdir(mode=0o700, parents=True, exist_ok=True)
                    if (private_root.is_symlink() or private_root.parent.is_symlink()
                            or private_root.stat().st_mode & 0o077):
                        raise ValueError('Expected a private prepared fixture directory')
                    root = private_root / f'v{version}'
                else:
                    root = bench / 'ladders' / args.host / f'v{version}'
                print(freeze_segment(root / 'fixtures', rungs[args.segment], args.manifests, provenance,
                                     cohort_size=args.cohort_size))
    except (KeyError, OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        message = f'Sealed fixture freeze failed ({type(error).__name__})' if getattr(args, 'sealed', False) else error
        print(f'Benchmark: {message}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
