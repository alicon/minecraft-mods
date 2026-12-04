"""Escalate repeated campaign failures to the existing incident queue."""

from datetime import datetime, timezone
from pathlib import Path
import json
import math
import re
import tempfile


WINDOW = 300
MAX_SPREAD = 8
SCENARIO = 'Campaign recovery escalation'
RUN = re.compile(r'expedition-survival\.[A-Za-z0-9-]+')
EVENT = re.compile(r'^\[([^]]+)\] Fortress \| (.+)$')
STALL = re.compile(r'Previous objective ([\w-]+): stalled\.')
EXIT = re.compile(r'Local navigation: no verified exit after (\d+) verified steps\.')
GOAL = re.compile(r'[a-z][a-z0-9-]{0,63}')
NO_OUTCOME = {'no-progress', 'no-safe-task-boundary', 'route-target-unverified',
              'unsuitable-at-boundary', 'evidence-unavailable', 'execution-failed'}
VERIFIED_OUTCOME = {'made-progress', 'bed-packed', 'route-target-verified'}


def read_packet(path):
    try:
        packet = json.loads(path.read_text())
        return packet if isinstance(packet, dict) else {}
    except (OSError, ValueError):
        return {}


def publish(path, packet):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as handle:
        json.dump(packet, handle, indent=2)
        handle.write('\n')
    Path(handle.name).replace(path)


def tail(path, limit):
    try:
        with path.open('rb') as stream:
            size = stream.seek(0, 2)
            stream.seek(max(0, size - limit))
            if size > limit:
                stream.readline()
            return stream.read(limit).decode(errors='replace').splitlines()
    except OSError:
        return []


def time_of(value):
    try:
        return int(datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp())
    except (AttributeError, ValueError):
        return 0


def json_rows(path, limit, now, *, match=None):
    for line in tail(path, limit):
        if match and match not in line:
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict) and now - WINDOW <= time_of(row.get('at')) <= now:
            yield row


def position_samples(report, now):
    samples = []
    for row in json_rows(report / 'actions.jsonl', 5_000_000, now, match='"action":"observe"'):
        if sample := native_position(row):
            samples.append(sample)
    return samples


def native_position(row):
    observation = row.get('observation') or {}
    position = observation.get('position') or {}
    coords = [position.get(axis) for axis in 'xyz']
    if observation.get('inWorld') and all(type(value) in (int, float) and math.isfinite(value) for value in coords):
        return {'at': row['at'], 'tick': observation.get('gameTime'), 'position': coords,
                'dimension': observation.get('dimension'), 'food': observation.get('food'),
                'health': observation.get('health')}


def position_after(path, target):
    """Seek near the earlier failure without loading the growing action log."""
    stamp = re.compile(rb'^\{"at":"([^"]+)"')
    try:
        with path.open('rb') as stream:
            low, high = 0, stream.seek(0, 2)
            while high - low > 1_000_000:
                middle = (low + high) // 2
                stream.seek(middle)
                stream.readline()
                line = stream.readline()
                match = stamp.match(line)
                if match and time_of(match[1].decode()) < target:
                    low = middle
                else:
                    high = middle
            stream.seek(low)
            if low:
                stream.readline()
            stop = stream.tell() + 8_000_000
            while stream.tell() < stop and (line := stream.readline()):
                if b'"action":"observe"' not in line[:160]:
                    continue
                row = json.loads(line)
                at = time_of(row.get('at'))
                if at > target + 15:
                    return
                if at >= target and (sample := native_position(row)):
                    return sample
    except (OSError, ValueError):
        return


def displacement(samples):
    baseline = samples[0]['position']
    return round(max(math.dist(point['position'], baseline) for point in samples), 1)


def inspect(report, now, providers):
    failures = []
    for line in tail(report / 'playtest.log', 32_000):
        event = EVENT.match(line)
        if not event or not now - WINDOW <= time_of(event[1]) <= now:
            continue
        if match := STALL.search(event[2]):
            failures.append({'at': event[1], 'event': 'objective stalled', 'objective': match[1]})
        elif match := EXIT.fullmatch(event[2]):
            failures.append({'at': event[1], 'event': 'exit unresolved', 'walks': int(match[1])})
    candidate_stalls = sum(event['event'] == 'objective stalled' for event in failures)
    candidate_exits = len(failures) - candidate_stalls
    if candidate_stalls < 2 or candidate_exits < 2 and candidate_stalls < 4:
        return
    samples = position_samples(report, now)
    if len(samples) < 5 or now - time_of(samples[-1]['at']) > 15:
        return
    latest = samples[-1]
    local = []
    for point in reversed(samples):
        if point['dimension'] != latest['dimension'] or math.dist(point['position'], latest['position']) > MAX_SPREAD:
            break
        local.append(point)
    if len(local) < 5:
        return
    since = time_of(local[-1]['at'])
    failures = [event for event in failures if time_of(event['at']) >= since - 10]
    stalls = [row for row in failures if row['event'] == 'objective stalled']
    exits = [row for row in failures if row['event'] == 'exit unresolved']
    if len(stalls) < 2 or len(exits) < 2 and len(stalls) < 4:
        return
    checkpoints = [position_after(report / 'actions.jsonl', time_of(event['at'])) for event in (stalls[0], stalls[-1])]
    if any(point is None or point['dimension'] != latest['dimension'] for point in checkpoints):
        return
    spread = displacement([*checkpoints, *reversed(local)])
    if spread > MAX_SPREAD:
        return
    advice = []
    for row in json_rows(report / 'expedition-review-decisions.jsonl', 48_000, now):
        result = row.get('result') if row.get('event') == 'outcome' else row.get('event')
        if result in {'no-progress', 'no-acceptance-record', 'unavailable'}:
            advice.append({'at': row['at'], 'result': result, 'goal': row.get('goal')})
    policy = read_packet(report / 'expedition-objective.json')
    build = tail(report / 'source-build.txt', 800)
    revision = next((match[1] for line in build if (match := re.match(r'^Revision ([0-9a-f]{40})\b', line))), None)
    return {
        'run': report.name, 'opened_at': now, 'status': 'escalated',
        'reason': 'Repeated objective and navigation failures without leaving the same local area',
        'source_revision': revision, 'checkout_modified': any(line.lstrip().startswith(('M ', '?? ')) for line in build),
        'policy_revision': policy.get('revision'), 'objective': policy.get('objective'),
        'failed_objective': stalls[-1]['objective'],
        'stall_count': len(stalls), 'exit_failure_count': len(exits), 'observed_spread': spread,
        'position_sample_count': len(local) + len(checkpoints), 'first': checkpoints[0], 'latest': latest,
        'objective_stall_positions': checkpoints,
        'attempts': failures[-10:],
        'adviser_failures': advice[-10:],
        'providers': {name: {key: state.get(key) for key in ('status', 'retry_at')}
                      for name in ('codex-terra', 'codex-luna') if isinstance(state := providers.get(name), dict)},
        'recovery_contract': [
            'Identify which transition failed: recommendation, dispatch, available action, or verification.',
            'Describe a materially different recovery capability or change to how the harness selects and verifies actions.',
            'Use a disposable replay. Require a verified exit from the stuck area and completion of a subsequent objective.',
            'Movement, camera sweeps, advice, or another policy revision alone do not close this incident.',
        ],
    }


def same_episode(prior, packet, now):
    start = prior.get('opened_at')
    latest = prior.get('latest')
    position = latest.get('position') if isinstance(latest, dict) else None
    return (prior.get('status') == 'escalated' and isinstance(start, int) and now - WINDOW <= start <= now
            and isinstance(position, list) and len(position) == 3
            and all(type(axis) in (int, float) and math.isfinite(axis) for axis in position)
            and latest.get('dimension') == packet['latest']['dimension']
            and (prior.get('failed_objective') or prior.get('objective')) == packet['failed_objective']
            and math.dist(position, packet['latest']['position']) <= MAX_SPREAD)


def observe_campaigns(home, roots, now):
    providers = read_packet(home / 'meta-supervisor/providers.json')
    queue = home / 'strategy-research/campaign-stalls'
    for root in roots:
        for report in root.glob('expedition-survival.*'):
            if not RUN.fullmatch(report.name) or report.is_symlink():
                continue
            try:
                if (report / 'status').read_text().strip() != 'ready':
                    continue
            except OSError:
                continue
            marker = report / 'campaign-stall-handoff.json'
            packet = inspect(report, now, providers)
            if not packet:
                continue
            legacy = queue / (report.name + '.json')
            existing = [read_packet(path) for path in [legacy, *queue.glob(report.name + '--*.json')]]
            duplicate = next((prior for prior in existing if same_episode(prior, packet, now)), None)
            if duplicate:
                packet = duplicate
            else:
                path = queue / f'{report.name}--{packet["opened_at"]}.json'
                publish(path, packet)
            handoff = {key: packet[key] for key in ('opened_at', 'status', 'latest', 'objective_stall_positions') if key in packet}
            handoff['objective'] = packet.get('failed_objective') or packet.get('objective')
            if read_packet(marker) != handoff:
                publish(marker, handoff)


def observe_fleet_outcomes(home, pool_root, now):
    """Escalate repeated failed goals even when the Java controller keeps moving."""
    queue = home / 'strategy-research/campaign-stalls'
    for root in pool_root.glob('mushroom-pool-*-client-*'):
        for report in (root / 'build/playtest-reports').glob('expedition-survival.*'):
            trace = report / 'expedition-review-decisions.jsonl'
            try:
                if (not RUN.fullmatch(report.name) or report.is_symlink()
                        or trace.stat().st_mtime < now - WINDOW
                        or 'stage=expedition' not in (report / 'campaign-launch').read_text().splitlines()):
                    continue
            except OSError:
                continue
            attempts = {}
            for row in json_rows(trace, 48_000, now):
                goal, attempt = row.get('goal'), row.get('id')
                if (row.get('event') != 'outcome' or not isinstance(goal, str) or not GOAL.fullmatch(goal)
                        or not isinstance(attempt, str) or not attempt):
                    continue
                if row.get('result') in VERIFIED_OUTCOME:
                    attempts[goal] = {}
                    for path in queue.glob(f'{report.name}--outcome-{goal}--*.json'):
                        prior = read_packet(path)
                        at = time_of(row['at'])
                        if prior.get('status') == 'escalated' and not prior.get('resolved_at') and at > prior['opened_at']:
                            publish(path, {**prior, 'resolved_at': at, 'verified': row['result']})
                elif row.get('result') in NO_OUTCOME:
                    attempts.setdefault(goal, {})[attempt] = row
            for goal, unique in attempts.items():
                if len(unique) < 2:
                    continue
                paths = list(queue.glob(f'{report.name}--outcome-{goal}--*.json'))
                prior = max((read_packet(path) for path in paths), key=lambda row: row.get('opened_at', 0), default={})
                if prior.get('status') == 'escalated' and not prior.get('resolved_at'):
                    continue
                recent = [row for row in unique.values() if time_of(row['at']) > prior.get('resolved_at', 0)]
                if len(recent) < 2:
                    continue
                started = time_of(recent[0]['at'])
                revision = re.search(r'^Revision ([0-9a-f]{40})\b', '\n'.join(tail(report / 'source-build.txt', 800)), re.M)
                packet = {'run': report.name, 'opened_at': started, 'status': 'escalated',
                          'reason': f'Repeated {goal} attempts ended without a verified objective outcome.',
                          'source_revision': revision[1] if revision else None, 'failed_objective': goal,
                          'attempts': [{key: row[key] for key in ('at', 'id', 'result')} for row in recent[-8:]]}
                publish(queue / f'{report.name}--outcome-{goal}--{started}.json', packet)


def stall_events(home, now):
    directory = home / 'strategy-research/campaign-stalls'
    for path in directory.glob('expedition-survival.*.json'):
        if path.is_symlink():
            continue
        packet = read_packet(path)
        run = packet.get('run', '')
        start = packet.get('opened_at')
        goal = packet.get('failed_objective')
        outcome = isinstance(goal, str) and GOAL.fullmatch(goal) and path.stem == f'{run}--outcome-{goal}--{start}'
        if (not isinstance(run, str) or not RUN.fullmatch(run) or (not outcome and path.stem not in (run, f'{run}--{start}')) or type(start) is not int
                or not 0 < start <= now or packet.get('status') != 'escalated' or not isinstance(packet.get('reason'), str)):
            continue
        scenario = f'{SCENARIO} · {run} · {start}' + (f' · {goal}' if outcome else '')
        event = {
            'key': f'Mac · Java|{run}|recovery-escalation|{start}', 'platform': 'Mac · Java', 'run': run,
            'at': start, 'scenario': scenario, 'status': 'blocked', 'scope': 'campaign-recovery',
            'kind': 'Harness transition', 'reason': packet['reason'], 'deadline': True,
            'transition': 'repeated unverified objective outcome' if outcome else 'repeated local recovery without verified progress',
            'revision': packet.get('source_revision'), 'report': str(path.relative_to(home)),
            'steps': ([{'step': row['result'], 'at': row['at']} for row in packet['attempts']] if outcome
                      else [{'step': 'escalate campaign recovery', 'reason': packet['reason']}]),
            'campaign_recovery': True,
        }
        if outcome:
            event['key'] += '|' + goal
            event['objective_recovery'] = goal
        yield event
        if outcome and start < (resolved := packet.get('resolved_at', 0)) <= now:
            yield dict(event, key=event['key'] + '|verified', at=resolved, status='passed', proof=True,
                       proof_scope='campaign-recovery', reason=packet['verified'])
