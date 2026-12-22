"""Detect repeated QA failures and require native evidence to close them."""

from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import sqlite3

import java_feeding
from campaign_stalls import stall_events
from visual_review import WINDOW as VISUAL_WINDOW, visual_review_events

START_TIMEOUT = 180
NO_PROGRESS_TIMEOUT = 600
REPEAT_WINDOW = 1800
LOOKBACK = 7200
RUNNERS = {
    'Switch · Bedrock': ('switch-evidence', 'supervised-', 'lane-result.json'),
    'Mac · Bedrock': ('mac-bedrock/evidence', 'mac-bedrock-', 'mac-bedrock-result.json'),
    'Windows · Bedrock server': ('background-bedrock/evidence', 'bedrock-server-', 'result.json'),
}
SWITCH_COMPANION_CHECKPOINTS = {
    'feed': {'mushroom-healed-after-feeding'},
    'stay': {'mushroom-sits', 'mushroom-stays-while-owner-leaves', 'original-mushroom-follows-again'},
    'rescue': {'mushroom-healed-after-feeding', 'mushroom-and-supplies-across-ice'},
}


def read_packet(path):
    try:
        packet = json.loads(path.read_text())
        return packet if isinstance(packet, dict) else {}
    except (OSError, ValueError):
        return {}


def timestamp(value):
    try:
        return datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp()
    except (AttributeError, TypeError, ValueError):
        return 0


def signature(reason):
    # Retain the failed assertion or transition while ignoring run-specific values.
    reason = re.sub(r'\{[^}]*\}', '#', reason.lower())
    return re.sub(r'-?\d+(?:\.\d+)?', '#', reason).strip(' .')[:180]


def operator_step(reason):
    if reason.startswith('Minecraft is on a death screen in an unverified world.'):
        return 'Return the Switch to Minecraft Worlds when the console is free'
    if reason == 'The Mac desktop is locked.':
        return 'Unlock the QA Mac. The runner retries automatically.'
    if reason.startswith(('Enable Accessibility', 'Enable Screen & System Audio Recording')) and 'Mushroom Mac QA' in reason:
        return f'Open System Settings → Privacy & Security. {reason}'
    return ''


def switch_recovery_proof(report, steps):
    if 'worlds-after-save' not in steps:
        return False
    case = report.get('companion_case')
    if case is None:
        return any(step.startswith(('movement-confirmed-', 'inventory-')) for step in steps)
    required = SWITCH_COMPANION_CHECKPOINTS.get(case) if isinstance(case, str) else None
    return (required is not None and required <= steps and report.get('disposable') is True
            and report.get('platform') == 'Nintendo Switch'
            and report.get('route') == 'disposable Bedrock Dedicated Server over LAN'
            and bool(report.get('original_dog'))
            and report.get('save_and_quit_verified') is True and not report.get('save_and_quit_error')
            and report.get('server_stop_verified') is True)


def evidence_seed(value):
    return str(value) if re.fullmatch(r"-?\d+", str(value)) else None


def report_events(home, now, *, bedrock=None):
    yield from visual_review_events(home, now)
    yield from stall_events(home, now)
    standalone = (home / 'mac-java-reports').glob('expedition-survival.*/feeding-fixture-build')
    monitored = (home / 'meta-supervisor/native-evaluations').glob('*/monitor-*/reports/*/feeding-fixture-build')
    yield from feeding_events(home, now, standalone)
    yield from feeding_events(home, now, monitored)
    yield from feeding_events(home, now, windows_monitor_reports(home), 'Windows · Java')
    yield from adapter_events(home, now, reports=bedrock)
    yield from terminal_java_events(home, now)
    yield from campaign_coach_events(home, now)
    yield from survival_takeover_events(home, now)


JAVA_RESULT = re.compile(r'^\[([^]]+)\] Result \| Run (?:held|stopped)\. (.+)$')
JAVA_STAGE = re.compile(r'\bStage ([\w-]+), policy ')
JAVA_REPORT = re.compile(r'expedition-survival\.(?:win-\d{8}-\d{6}-[a-f0-9]+|[A-Za-z0-9]+)')
JAVA_TERMINAL_FAILURES = {'failed', 'launch_failed', 'error'}


def log_tail(path, size=12_000):
    try:
        with path.open('rb') as contents:
            contents.seek(max(0, path.stat().st_size - size))
            return contents.read(size).decode('utf-8', 'replace')
    except OSError:
        return ''


def terminal_java_events(home, now):
    def event(platform, run, stage, lines, fallback_at, fallback_reason, report, revision):
        failures = [match for line in lines if isinstance(line, str) and (match := JAVA_RESULT.match(line))]
        at, reason = (timestamp(failures[-1][1]), failures[-1][2]) if failures else (fallback_at, fallback_reason)
        if not reason or not now - LOOKBACK <= at <= now:
            return
        return {'key': f'{platform}|{run}|terminal', 'platform': platform, 'run': run,
                'scenario': stage or 'Java client launch', 'scope': 'scenario', 'status': 'blocked',
                'at': int(at), 'reason': reason[:550], 'transition': signature(reason), 'report': report,
                'revision': revision, 'kind': 'Harness transition', 'steps': []}

    folder = 'hourly-review/windows-checkpoint.json'
    snapshot = read_packet(home / folder)
    for row in snapshot.get('runs', []):
        run = row.get('run') or ''
        if not JAVA_REPORT.fullmatch(run) or not run.startswith('expedition-survival.win-'):
            continue
        if row.get('status') not in JAVA_TERMINAL_FAILURES:
            continue
        stage = JAVA_STAGE.search(row.get('controller') or '')
        if proof := event('Windows · Java', run, stage[1] if stage else None, row.get('latest', []),
                          timestamp(row.get('finished_utc')), row.get('terminal_reason'), folder, row.get('revision')):
            yield proof

    for report in (home / 'mac-java-reports').glob('expedition-survival.*'):
        if not JAVA_REPORT.fullmatch(report.name) or (report / 'feeding-fixture-build').is_file():
            continue
        log = report / 'playtest.log'
        try:
            if log.stat().st_mtime < now - LOOKBACK:
                continue
        except OSError:
            continue
        lines = log_tail(log).splitlines()
        finished = next((line for line in reversed(lines) if 'Verification | The native game test exited with code' in line), '')
        if not finished:
            continue
        stage = re.search(r'^stage=([\w-]+)$', log_tail(report / 'campaign-launch', 500), re.M)
        revision = re.search(r'^Revision ([0-9a-f]{7,40})', log_tail(report / 'source-build.txt', 500))
        reason = next((line.strip() for line in reversed(log_tail(report / 'game.log').splitlines())
                       if 'AssertionError:' in line and 'The Survival controller reported a failure' not in line),
                      'The Java client exited unsuccessfully. See game.log.')
        if proof := event('Mac · Java', report.name, stage[1] if stage else None, lines,
                          timestamp(finished[1:].split(']', 1)[0]), reason,
                          str(log.relative_to(home)), revision[1] if revision else None):
            yield proof


def campaign_coach_events(home, now):
    scenario = "Campaign coach field bed"
    for marker in (home / 'mac-java-reports').glob('expedition-survival.*/campaign-coach-handoff.json'):
        report = marker.parent
        if not JAVA_REPORT.fullmatch(report.name) or report.is_symlink() or marker.is_symlink():
            continue
        evidence = read_packet(marker)
        at = timestamp(evidence.get('at'))
        revision = re.search(r'^Revision ([0-9a-f]{40})$', log_tail(report / 'source-build.txt', 500), re.M)
        if not revision or evidence.get('goal') != 'prepare-bed' or not now - LOOKBACK <= at <= now:
            continue
        outcomes = {}
        for raw in log_tail(report / 'campaign-coach-decisions.jsonl', 8_000).splitlines():
            try:
                row = json.loads(raw)
            except ValueError:
                continue
            if isinstance(row, dict) and row.get('event') == 'outcome' and row.get('goal') == 'prepare-bed':
                ident = row.get('id')
                if isinstance(ident, str) and re.fullmatch(r'[a-f0-9]{8}', ident):
                    outcomes[ident] = row
        misses = [row for row in outcomes.values() if row.get('result') == 'bed-unavailable']
        if len(misses) < 2:
            continue
        if any(row.get('result') == 'bed-packed' for row in outcomes.values()):
            continue
        yield {'key': f'Mac · Java|{report.name}|campaign-coach-bed', 'platform': 'Mac · Java',
               'run': report.name, 'scenario': scenario, 'scope': 'scenario', 'status': 'blocked',
               'kind': 'Harness transition', 'at': int(at), 'reason': 'Two field-bed recovery plans ran out of reachable supplies.',
               'transition': 'campaign coach field bed', 'deadline': True, 'revision': revision[1],
               'report': str(marker.relative_to(home)), 'campaign_coach': True,
               'steps': [{'step': 'prepare-bed', 'reason': 'Portable bed unavailable after local search'} for _ in misses[:3]]}


def survival_takeover_events(home, now):
    for marker in (home / 'meta-supervisor/survival-repairs').glob('*.json'):
        if marker.is_symlink():
            continue
        receipt = read_packet(marker)
        incident, run = receipt.get('id', ''), receipt.get('run', '')
        repair = receipt.get('repair')
        at = timestamp(receipt.get('at'))
        if (not isinstance(incident, str) or not re.fullmatch(r'[a-f0-9-]{36}', incident)
                or marker.stem != incident or not isinstance(run, str) or not JAVA_REPORT.fullmatch(run)
                or not now - LOOKBACK <= at <= now or not isinstance(repair, dict)):
            continue
        platform = 'Windows · Java' if run.startswith('expedition-survival.win-') else 'Mac · Java'
        yield {'key': f'{platform}|{run}|survival-egress|{incident}', 'platform': platform,
               'run': run, 'scenario': f'Survival egress {incident}', 'scope': 'campaign-recovery',
               'status': 'blocked', 'kind': 'Harness transition', 'at': int(at), 'reason': receipt.get('reason', ''),
               'transition': signature(receipt.get('reason', '')), 'deadline': True, 'revision': receipt.get('revision'),
               'report': str(marker.relative_to(home)), 'campaign_recovery': True,
               'steps': [{'step': 'harness repair', 'reason': repair.get('reason')},
                         {'step': 'disposable replay', 'reason': 'Verify egress and a subsequent Rules objective'}]}


def windows_monitor_reports(home):
    receipts = (home / 'meta-supervisor/windows-native-feeding').resolve()
    for evaluation in (home / 'meta-supervisor/native-evaluations').glob('*/evaluation.json'):
        for observation in read_packet(evaluation).get('windows_monitoring', []):
            relative = observation.get('report')
            if not isinstance(relative, str):
                continue
            report = (home / relative).resolve()
            if receipts in report.parents:
                yield report / 'feeding-fixture-build'


def feeding_events(home, now, reports, platform='Mac · Java'):
    for report in reports:
        try:
            at = int(report.with_name('game.log').stat().st_mtime)
        except OSError:
            continue
        if not now - LOOKBACK <= at <= now:
            continue
        code = None
        if platform == 'Windows · Java':
            try:
                code = int(report.with_name('client-exit-code').read_text())
            except (OSError, ValueError):
                continue
        verdict = java_feeding.proof(report.parent, code=code)
        if not verdict:
            continue
        passed = verdict['outcome'] == 'passed'
        details = verdict.get('assertion') or 'The original Mushroom was healed using exactly one meal at camp'
        yield {'key': f'{platform}|{verdict["run"]}|feeding', 'platform': platform,
               'scenario': java_feeding.SCENARIO, 'run': verdict['run'], 'scope': 'scenario',
               'at': at, 'status': verdict['outcome'], 'reason': details, 'transition': signature(details),
               'proof': passed, 'native_trial': verdict, 'seed': evidence_seed(verdict.get('seed')),
               'check': java_feeding.SCENARIO,
               'kind': 'Product assertion' if verdict.get('failure_kind') == 'gameplay' else 'Harness transition',
               'report': str(report.resolve().relative_to(home.resolve())), 'steps': []}


def finished_bedrock_reports(home, now):
    for platform, (directory, prefix, filename) in RUNNERS.items():
        for path in (home / directory).glob(f'{prefix}*/{filename}'):
            try:
                if path.stat().st_mtime < now - LOOKBACK:
                    continue
            except OSError:
                continue
            report = read_packet(path)
            status = report.get('status')
            at = timestamp(report.get('finished_utc') or report.get('observed_at'))
            if status not in {'passed', 'failed', 'blocked'} or not now - LOOKBACK <= at <= now:
                continue
            run = path.parent.name
            if report.get('run', run) != run:
                continue
            yield platform, path, report, at


def adapter_events(home, now, *, reports=None):
    packets = finished_bedrock_reports(home, now) if reports is None else reports
    for platform, path, report, at in packets:
        run = path.parent.name
        status = report['status']
        scenario = str(report.get('scenario') or 'Native test')[:180]
        steps = [step for step in (report.get('steps') or []) if isinstance(step, dict)]
        trace = [{'step': str(step.get('name', ''))[:100],
                  'screen': str(step.get('screen') or '')[:350],
                  'image': Path(str(step.get('image') or '')).name} for step in steps]
        reason = str(report.get('reason') or status)[:550]
        cleanup = str(report.get('save_and_quit_error') or '')[:350]
        seen_steps = {step['step'] for step in trace}
        # Switch recovery proof includes play, followed by return out of the tested world.
        proof = platform != 'Switch · Bedrock' or switch_recovery_proof(report, seen_steps)
        seed = evidence_seed(report.get('variation_seed', report.get('seed')))
        check = report.get('companion_case') or report.get('case') or report.get('qa_check')
        event = {'platform': platform, 'scenario': scenario, 'run': run, 'at': int(at), 'status': status,
                 **({'revision': report['revision']} if 'revision' in report else {}),
                 'seed': seed, 'check': check,
                 'reason': reason, 'report': str(path.relative_to(home)), 'steps': trace[-10:],
                 'proof': status == 'passed' and proof}
        if status == 'passed':
            if proof:
                yield dict(event, key=f'{platform}|{run}|passed')
            continue
        if platform == 'Switch · Bedrock' and 'worlds-after-save' in seen_steps and not cleanup:
            yield dict(event, key=f'{platform}|{run}|saved', proof=True, proof_scope='cleanup',
                       reason='Verified Save & Quit back to Worlds')
        rig = report.get('failure_scope') == 'rig'
        guard = report.get('retry_guard') or {}
        witness = guard.get('witness') if guard.get('attempts', 0) >= 2 else None
        primary = reason.split(' Save & Quit verification also failed.')[0]
        assertion = status == 'failed' and not rig and (platform.startswith('Switch')
            or (platform == 'Windows · Bedrock server' and check and ' failed during ' in primary))
        yield dict(event, key=f'{platform}|{run}|{"retry-guard" if witness else "primary"}',
                   transition=f'no progress after {witness}' if witness else signature(primary),
                   scope='rig' if rig else 'scenario', deadline=bool(witness), retry_guard=guard or None,
                   operator_step=operator_step(primary),
                   kind='Product assertion' if assertion else 'Harness transition')
        if cleanup:
            yield dict(event, key=f'{platform}|{run}|cleanup', reason=cleanup,
                       transition='save and return to worlds', scope='cleanup', kind='Harness transition')


def java_activity(home, now):
    path = home / 'multiverse/audit.sqlite3'
    try:
        with sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=2) as db:
            rows = db.execute('''
                SELECT platform, run_id, state, reason, seen FROM activity a
                WHERE platform IN ('Mac · Java', 'Windows · Java') AND seen BETWEEN ? AND ?
                AND seen = (SELECT MAX(seen) FROM activity WHERE platform=a.platform AND run_id=a.run_id)
            ''', (now - 150, now))
            return {f'{platform}|{run}': {'platform': platform, 'run': run, 'state': state,
                    'reason': reason, 'seen': seen} for platform, run, state, reason, seen in rows}
    except (OSError, sqlite3.Error):
        return {}


def update_incidents(home, saved, lanes, now, *, reports=None, java=None, bedrock=None):
    def belongs_to_runner(item):
        event = item['latest']
        runner = RUNNERS.get(event['platform'])
        return not runner or not event.get('report') or event['run'].startswith(runner[1])

    incidents = {key: item for key, item in saved.get('incidents', {}).items() if belongs_to_runner(item)}
    candidates = {key: item for key, item in saved.get('candidates', {}).items() if belongs_to_runner(item)}
    seen = {key: at for key, at in saved.get('seen', {}).items()
            if at >= now - (VISUAL_WINDOW if key.startswith('visual|') else LOOKBACK)}
    progress = saved.get('progress', {})
    events = list(report_events(home, now, bedrock=bedrock) if reports is None else reports)
    live = java_activity(home, now) if java is None else java
    guarded_receipts = {event['key'] for event in events if event.get('retry_guard')}
    for label, lane in lanes.items():
        guard, run = lane.get('retry_guard'), lane.get('run')
        if label not in RUNNERS or not guard or not run:
            continue
        directory, prefix, filename = RUNNERS[label]
        if not run.startswith(prefix) or '/' in run:
            continue
        key = f'{label}|{run}|retry-guard'
        if key in guarded_receipts:
            continue
        opened = guard.get('opened_at')
        if not isinstance(opened, (int, float)) or not now - LOOKBACK <= opened <= now:
            continue
        witness = guard['witness']
        scope = 'rig' if guard.get('context') is None else 'scenario'
        events.append({'key': key, 'platform': label, 'run': run, 'at': opened,
            'scenario': lane.get('scenario') or 'Native test', 'status': 'blocked', 'scope': scope,
            'kind': 'Harness transition', 'reason': lane.get('reason') or 'Repeated attempts made no verified progress.',
            'transition': f'no progress after {witness}', 'deadline': True, 'retry_guard': guard,
            'report': str(Path(directory) / run / filename), 'steps': []})

    # The timer starts once per owned run and persists across supervisor restarts.
    running = {label: lane for label, lane in lanes.items() if label in RUNNERS
               and not lane.get('retry_guard')
               and (lane.get('state') in {'running', 'starting', 'ready', 'playing'}
                    or lane.get('previous_state') in {'running', 'starting', 'ready', 'playing'}) and lane.get('run')}
    for label, lane in running.items():
        run = lane['run']
        key = f'{label}|{run}'
        progress.setdefault(key, int(timestamp(lane.get('observed_at')) or now))
        verified = timestamp(lane.get('verified_progress_at'))
        if progress[key] < verified <= now:
            progress[key] = verified
        observed = lane.get('gameplay') or {}
        if observed.get('run') == run and observed.get('state') == 'active':
            progress[key] = max(progress[key], observed['seen'])
        if now - progress[key] >= START_TIMEOUT:
            events.append({'key': f'{key}|deadline', 'platform': label, 'run': run, 'at': now,
                'scenario': lane.get('scenario') or 'Native test', 'status': 'blocked', 'scope': 'scenario',
                'kind': 'Harness transition', 'reason': 'The test missed its deadline for verified native progress.',
                'transition': 'native progress deadline', 'deadline': True})
    for key, entry in live.items():
        if entry['state'] == 'stationary':
            # Telemetry only emits this state from current, qualified activity.
            progress.pop(key, None)
        elif entry['state'] in {'attention', 'no_progress'}:
            past = progress.setdefault(key, now)
            if now - past >= NO_PROGRESS_TIMEOUT:
                events.append(dict(entry, key=f'{key}|deadline|{int(past)}', at=now, scenario=entry['run'],
                    status='blocked', scope='run', kind='Gameplay stall', transition='verified Java progress', deadline=True))
        elif entry['state'] == 'active':
            progress.pop(key, None)
            events.append(dict(entry, key=f'{key}|playing|{entry["seen"]}', at=entry['seen'],
                               scenario=entry['run'], status='passed', proof=True))
    active = {f'{label}|{lane["run"]}' for label, lane in running.items()} | live.keys()
    for label in (*RUNNERS, 'Mac · Java', 'Windows · Java'):
        lane = lanes.get(label, {})
        if lane.get('state') in {None, 'unmanaged', 'paused', 'held', 'waiting_for_idle',
                                 'capacity_limited', 'coverage_complete'}:
            continue
        key = f'{label}|no-native-play'
        active.add(key)
        java_play = any(entry['platform'] == label and entry['state'] == 'active' for entry in live.values())
        java_wait = any(entry['platform'] == label and entry['state'] == 'stationary' for entry in live.values())
        native_play = (lane.get('gameplay') or {}).get('state') == 'active'
        passed = max((event['at'] for event in events if event['platform'] == label and event.get('proof')), default=0)
        if java_play or java_wait or native_play:
            progress[key] = now
        elif passed and key in progress:
            # A receipt from before a pause or completed rotation cannot backdate a new deadline.
            progress[key] = max(progress[key], passed)
        since = progress.setdefault(key, now)
        reason = lane.get('reason') or ''
        manual = operator_step(reason)
        if lane.get('retry_guard'):
            continue
        deadline = f'{key}|{since}'
        if not (native_play or java_play):
            # Keep the original failure in history. A new heartbeat updates the current
            # blocker without creating another attempt after the seen-key window expires.
            current = next((item for item in incidents.values() if item['state'] != 'resolved'
                            and item['latest'].get('key') == deadline), None)
            if current:
                if label in RUNNERS and reason:
                    current['latest'] = dict(current['latest'], reason=reason, operator_step=manual)
                continue
        # A brief desktop lock is normal between sessions. Allow the usual grace period.
        urgent = manual and lane.get('waiting_for') != 'Mac desktop unlock'
        if java_play or native_play:
            events.append({'key': f'{key}|verified|{int(now)}', 'platform': label, 'at': now,
                           'run': lane.get('run') or (lane.get('gameplay') or {}).get('run', 'Java native activity'),
                           'scenario': 'Verified native play', 'proof': True, 'lane_proof': True,
                           'status': 'passed', 'reason': 'Native action observed'})
        elif (urgent or now - since >= NO_PROGRESS_TIMEOUT) and (label in RUNNERS or not any(
            item['platform'] == label and item['state'] != 'resolved' and item['scope'] != 'lane'
            for item in incidents.values()
        )):
            events.append({'key': deadline, 'platform': label, 'at': now,
                           'run': lane.get('run') or label, 'scenario': 'Verified native play',
                           'status': 'blocked', 'scope': 'lane', 'kind': 'Gameplay coverage',
                           'reason': (lane.get('reason') if manual or label in RUNNERS else '')
                                     or 'The enabled lane has gone ten minutes without verified play.',
                           'operator_step': manual,
                           'transition': 'verified native play', 'deadline': True})
    progress = {key: value for key, value in progress.items() if key in active}

    for event in sorted(events, key=lambda item: (item['at'], item['key'])):
        if event['key'] in seen:
            continue
        seen[event['key']] = event['at']
        platform, scenario = event['platform'], event['scenario']
        if event.get('proof'):
            def matches(item):
                if item['platform'] != platform or event['at'] <= item['last_at']:
                    return False
                if item['scope'] == 'visual':
                    return False  # Visual improvement needs a matched behavior measurement.
                if event.get('proof_scope'):
                    return item['scope'] == event['proof_scope'] and item['scenario'] == scenario
                if item['scope'] == 'lane':
                    return True
                if event.get('lane_proof') or (item['scope'] != 'rig' and item['scenario'] != scenario):
                    return False
                latest = item['latest']
                if item['kind'] == 'Product assertion' and latest.get('seed') is not None:
                    return (evidence_seed(event.get('seed')) == evidence_seed(latest['seed'])
                            and (not latest.get('check') or event.get('check') == latest['check']))
                return True
            for item in incidents.values():
                if item['state'] != 'resolved' and matches(item):
                    item.update(state='resolved', resolved_at=event['at'], verification=event,
                                next_action='Verified native recovery')
            candidates = {key: value for key, value in candidates.items() if not matches(value)}
            continue
        fingerprint = '|'.join((platform, event['scope'], '' if event['scope'] == 'rig' else scenario,
                                event['transition']))
        seeded_assertion = event['kind'] == 'Product assertion' and event.get('seed') is not None
        if seeded_assertion:
            fingerprint += '|' + str(event['seed'])
        item = next((item for item in incidents.values() if (item['fingerprint'] == fingerprint or
                     (seeded_assertion and item['fingerprint'] == fingerprint.rsplit('|', 1)[0]
                      and evidence_seed(item['latest'].get('seed')) == evidence_seed(event.get('seed'))))
                     and item['state'] != 'resolved'), None)
        visual = event['scope'] == 'visual'
        if item is None:
            item = candidates.get(fingerprint)
            if item is None or (not visual and event['at'] - item['last_at'] > REPEAT_WINDOW):
                item = {'fingerprint': fingerprint, 'platform': platform, 'scenario': scenario,
                        'scope': event['scope'], 'kind': event['kind'], 'first_at': event['at'],
                        'attempts': 0, 'history': []}
        if visual and not item.get('id'):
            item['history'] = [past for past in item['history'] if past['at'] >= now - VISUAL_WINDOW]
            item['attempts'] = len(item['history'])
            item['first_at'] = min([event['at']] + [past['at'] for past in item['history']])
        item['last_at'] = max(event['at'], item.get('last_at', event['at']))
        item['attempts'] += 1
        item['history'] = sorted([*item['history'], event], key=lambda row: row['at'])[-6:]
        item['latest'] = item['history'][-1]
        if item.get('id') or item['attempts'] >= (3 if visual else 2) or event.get('deadline') or seeded_assertion:
            if not item.get('id'):
                incident_id = hashlib.sha256(f'{fingerprint}|{item["first_at"]}'.encode()).hexdigest()[:16]
                item.update(id=incident_id, state='open', owner='QA supervisor',
                            next_action='Review evidence and run the owned recovery')
                incidents[incident_id] = item
            candidates.pop(fingerprint, None)
        else:
            candidates[fingerprint] = item

    incidents = {key: item for key, item in incidents.items()
                 if item['state'] != 'resolved' or item['resolved_at'] >= now - 7 * 86400}
    return {'incidents': incidents, 'seen': seen, 'progress': progress,
            'candidates': {key: item for key, item in candidates.items()
                           if item['last_at'] >= now - (VISUAL_WINDOW if item['scope'] == 'visual' else REPEAT_WINDOW)}}


def incident_summary(state, receipts):
    result = []
    for item in sorted(state['incidents'].values(), key=lambda rule: rule['last_at'], reverse=True):
        review = read_packet(receipts / (item['id'] + '.json'))
        resolved = item['state'] == 'resolved'
        operator = item['latest'].get('operator_step')
        if not operator and review.get('state') == 'operator_needed':
            review = {}
        handoff = (review.get('candidate') or {}).get('handoff')
        native = {}
        revision = (handoff or {}).get('candidate_revision', '')
        if isinstance(revision, str) and java_feeding.REVISION.fullmatch(revision):
            evidence = receipts.parent / 'native-evaluations' / f'{item["id"]}-{revision}' / 'evaluation.json'
            record = read_packet(evidence)
            if record.get('candidate') == revision:
                native = {key: trial['outcome'] for key, trial in record.get('trials', {}).items()}
                handoff = dict(handoff, native_verification=record.get('state', 'pending'))
        result.append({**{key: item[key] for key in ('id', 'platform', 'scenario', 'kind', 'attempts', 'first_at')},
                       'state': 'resolved' if resolved else 'operator_needed' if operator else review.get('state', 'queued'),
                       'owner': item['owner'] if resolved else review.get('owner', 'QA supervisor'),
                       'reason': item['latest']['reason'], 'run': item['latest']['run'],
                       'next_action': item['next_action'] if resolved else operator or review.get('next_action', 'Review the failed transition'),
                       'history': [{key: entry[key] for key in ('run', 'at', 'reason')} for entry in item['history'][-3:]],
                       **({'next_check_at': review['retry_at']} if not resolved and not operator and review.get('retry_at') else {}),
                       **({'observed_server_failure': review['probe']['server_failure']}
                          if review.get('probe', {}).get('server_failure') else {}),
                       **({'recovery': review['recovery']} if review.get('recovery') else {}),
                       **({'review': {k: review['review'][k] for k in ('diagnosis', 'proof')}} if review.get('review') else {}),
                       **({'candidate': review['candidate']['reason']} if review.get('candidate') else {}),
                       **({'candidate_handoff': {key: handoff[key] for key in
                           ('branch', 'candidate_revision', 'test', 'native_verification', 'review') if key in handoff}}
                          if handoff else {}),
                       **({'native_trials': native} if native else {}),
                       **({'proof_run': item['verification']['run'], 'resolved_at': item['resolved_at']} if resolved else {})})
    return result
