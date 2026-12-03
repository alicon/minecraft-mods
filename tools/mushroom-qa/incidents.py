"""Detect repeated QA failures and require native evidence to close them."""

from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import sqlite3

import java_feeding
from campaign_stalls import stall_events

START_TIMEOUT = 180
NO_PROGRESS_TIMEOUT = 600
REPEAT_WINDOW = 1800
LOOKBACK = 7200
RUNNERS = {
    'Switch · Bedrock': ('switch-evidence', 'supervised-', 'lane-result.json'),
    'Mac · Bedrock': ('mac-bedrock/evidence', 'mac-bedrock-', 'mac-bedrock-result.json'),
    'Windows · Bedrock server': ('background-bedrock/evidence', 'bedrock-server-', 'result.json'),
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
    if reason.startswith('Enable Accessibility and Screen & System Audio Recording'):
        return 'Enable Accessibility and Screen Recording for Mushroom Mac QA in System Settings'
    return ''


def report_events(home, now):
    yield from stall_events(home, now)
    standalone = (home / 'mac-java-reports').glob('expedition-survival.*/feeding-fixture-build')
    monitored = (home / 'meta-supervisor/native-evaluations').glob('*/monitor-*/reports/*/feeding-fixture-build')
    yield from feeding_events(home, now, standalone)
    yield from feeding_events(home, now, monitored)
    yield from feeding_events(home, now, windows_monitor_reports(home), 'Windows · Java')
    yield from adapter_events(home, now)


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
               'proof': passed, 'native_trial': verdict,
               'kind': 'Product assertion' if verdict.get('failure_kind') == 'gameplay' else 'Harness transition',
               'report': str(report.resolve().relative_to(home.resolve())), 'steps': []}


def adapter_events(home, now):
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
            scenario = str(report.get('scenario') or 'Native test')[:180]
            steps = [step for step in (report.get('steps') or []) if isinstance(step, dict)]
            trace = [{'step': str(step.get('name', ''))[:100],
                      'screen': str(step.get('screen') or '')[:350],
                      'image': Path(str(step.get('image') or '')).name} for step in steps]
            reason = str(report.get('reason') or status)[:550]
            cleanup = str(report.get('save_and_quit_error') or '')[:350]
            seen_steps = {step['step'] for step in trace}
            # Switch recovery proof includes play, followed by return out of the tested world.
            proof = (platform != 'Switch · Bedrock' or 'worlds-after-save' in seen_steps
                     and any(step.startswith(('movement-confirmed-', 'inventory-')) for step in seen_steps))
            event = {'platform': platform, 'scenario': scenario, 'run': run, 'at': int(at), 'status': status,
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
            primary = reason.split(' Save & Quit verification also failed.')[0]
            yield dict(event, key=f'{platform}|{run}|primary',
                       transition=signature(primary), scope='rig' if rig else 'scenario',
                       operator_step=operator_step(primary),
                       kind='Product assertion' if status == 'failed' and platform.startswith('Switch') and not rig
                       else 'Harness transition')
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


def update_incidents(home, saved, lanes, now, *, reports=None, java=None):
    def belongs_to_runner(item):
        event = item['latest']
        runner = RUNNERS.get(event['platform'])
        return not runner or not event.get('report') or event['run'].startswith(runner[1])

    incidents = {key: item for key, item in saved.get('incidents', {}).items() if belongs_to_runner(item)}
    candidates = {key: item for key, item in saved.get('candidates', {}).items() if belongs_to_runner(item)}
    seen = {key: at for key, at in saved.get('seen', {}).items() if at >= now - LOOKBACK}
    progress = saved.get('progress', {})
    events = list(report_events(home, now) if reports is None else reports)
    live = java_activity(home, now) if java is None else java

    # The timer starts once per owned run and persists across supervisor restarts.
    running = {label: lane for label, lane in lanes.items() if label in RUNNERS
               and (lane.get('state') in {'running', 'starting', 'ready', 'playing'}
                    or lane.get('previous_state') in {'running', 'starting', 'ready', 'playing'}) and lane.get('run')}
    for label, lane in running.items():
        run = lane['run']
        key = f'{label}|{run}'
        past = progress.setdefault(key, int(timestamp(lane.get('observed_at')) or now))
        observed = lane.get('gameplay') or {}
        if observed.get('run') == run and observed.get('state') == 'active':
            progress[key] = max(past, observed['seen'])
        if now - progress[key] >= START_TIMEOUT:
            events.append({'key': f'{key}|deadline', 'platform': label, 'run': run, 'at': now,
                'scenario': lane.get('scenario') or 'Native test', 'status': 'blocked', 'scope': 'scenario',
                'kind': 'Harness transition', 'reason': 'The test missed its deadline for verified native progress.',
                'transition': 'native progress deadline', 'deadline': True})
    for key, entry in live.items():
        if entry['state'] in {'attention', 'no_progress', 'stationary'}:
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
        if lane.get('state') in {None, 'unmanaged', 'paused', 'held', 'waiting_for_idle', 'capacity_limited'}:
            continue
        key = f'{label}|no-native-play'
        active.add(key)
        java_play = any(entry['platform'] == label and entry['state'] == 'active' for entry in live.values())
        native_play = (lane.get('gameplay') or {}).get('state') == 'active'
        passed = max((event['at'] for event in events if event['platform'] == label and event.get('proof')), default=0)
        if java_play or native_play:
            progress[key] = now
        elif passed:
            progress[key] = max(progress.get(key, 0), passed)
        since = progress.setdefault(key, now)
        manual = operator_step(lane.get('reason') or '')
        if java_play or native_play:
            events.append({'key': f'{key}|verified|{int(now)}', 'platform': label, 'at': now,
                           'run': lane.get('run') or (lane.get('gameplay') or {}).get('run', 'Java native activity'),
                           'scenario': 'Verified native play', 'proof': True, 'lane_proof': True,
                           'status': 'passed', 'reason': 'Native action observed'})
        elif (manual or now - since >= NO_PROGRESS_TIMEOUT) and not any(
            item['platform'] == label and item['state'] != 'resolved' and item['scope'] != 'lane'
            for item in incidents.values()
        ):
            events.append({'key': f'{key}|{since}', 'platform': label, 'at': now,
                           'run': lane.get('run') or label, 'scenario': 'Verified native play',
                           'status': 'blocked', 'scope': 'lane', 'kind': 'Gameplay coverage',
                           'reason': lane['reason'] if manual else 'The enabled lane has gone ten minutes without verified play.',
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
                if event.get('proof_scope'):
                    return item['scope'] == event['proof_scope'] and item['scenario'] == scenario
                if item['scope'] == 'lane':
                    return True
                return not event.get('lane_proof') and (item['scope'] == 'rig' or item['scenario'] == scenario)
            for item in incidents.values():
                if item['state'] != 'resolved' and matches(item):
                    item.update(state='resolved', resolved_at=event['at'], verification=event,
                                next_action='Verified native recovery')
            candidates = {key: value for key, value in candidates.items() if not matches(value)}
            continue
        fingerprint = '|'.join((platform, event['scope'], '' if event['scope'] == 'rig' else scenario,
                                event['transition']))
        item = next((item for item in incidents.values() if item['fingerprint'] == fingerprint
                     and item['state'] != 'resolved'), None)
        if item is None:
            item = candidates.get(fingerprint)
            if item is None or event['at'] - item['last_at'] > REPEAT_WINDOW:
                item = {'fingerprint': fingerprint, 'platform': platform, 'scenario': scenario,
                        'scope': event['scope'], 'kind': event['kind'], 'first_at': event['at'],
                        'attempts': 0, 'history': []}
        item['last_at'] = event['at']
        item['attempts'] += 1
        item['latest'] = event
        item['history'] = [*item['history'][-5:], event]
        if item.get('id') or item['attempts'] >= 2 or event.get('deadline'):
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
            'candidates': {key: item for key, item in candidates.items() if item['last_at'] >= now - REPEAT_WINDOW}}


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
