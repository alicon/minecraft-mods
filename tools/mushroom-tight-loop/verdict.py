"""Apply a single reviewed public evidence packet. Read-only unless explicitly applied."""
import argparse
import fcntl
import hashlib
import json
import re
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import backlog as b

HOLD = {'hold', 'paused', 'on hold', 'do not automate', 'wontfix', 'duplicate'}


def verify(plan, targets, packet):
    """Require the failure condition on the deployed content, separately for each target."""
    if packet.get('reviewed') is not True or packet['action'] not in ('close', 'reopen'):
        return 'chief review required'
    if not all(plan.get(k) for k in ('original', 'regression', 'pr', 'merge', 'acceptance', 'trigger', 'targets')):
        return 'missing acceptance criteria'
    runs = packet['replays']
    if plan.get('failure', 'mod-defect') not in ('mod-defect', 'bot-failure', 'setup-failure'):
        return 'unknown failure'
    if not runs or len({r['run'] for r in runs}) != len(runs):
        return 'distinct replays required'
    for r in runs:
        host = r['target']
        if host not in plan['targets'] or targets.get(host, {}).get('state') != 'present' or (
                not r['revision'] or r['revision'] != targets[host]['revision']):
            return 'awaiting deployment'
        if r.get('public') is not True or not r.get('run') or not r.get('evidence'):
            return 'public evidence required'
        if r.get('exposed') is not True or r.get('trigger') != plan['trigger']:
            return 'missing exposure'
        if r['outcome'] != 'pass' and r['outcome'] != plan.get('failure', 'mod-defect'):
            return r['outcome'] or 'inconclusive'
    if packet['action'] == 'close':
        if packet.get('complete') is not True or {r['target'] for r in runs} != set(plan['targets']):
            return 'unmet acceptance criteria'
        if any(r['outcome'] != 'pass' for r in runs):
            return 'failure still present'
    elif not any(r['outcome'] != 'pass' for r in runs):
        return 'no regression'
    return None


def deliver(directory, plan, targets, packet, call, apply=False):
    """One event per packet. Recheck the actual node before changing its state or adding a comment."""
    if reason := verify(plan, targets, packet):
        return reason
    n = packet['number']
    if type(n) is not int or n <= 0:
        raise ValueError('Invalid issue number')
    path = f'repos/{b.PROJECT}/issues/{n}'
    closing = packet['action'] == 'close'
    state, reason = ('closed', 'completed') if closing else ('open', 'reopened')
    key = hashlib.sha256(json.dumps([plan, packet], sort_keys=True).encode()).hexdigest()
    marker = f'<!-- mushroom-verdict:{key} -->'
    event = directory / f'{key}.json'
    runs = packet['replays']
    with (directory / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        existing = b.read(event)
        if existing.get('sent'):
            return 'already delivered'
        prior = [b.read(p) for p in directory.glob('*.json') if p != event]
        closed = [r for r in prior if r.get('node') == plan['node'] and r.get('state') == 'closed' and r.get('sent')]
        if not closing:
            if not closed:
                return 'review external closure'
            used = {run for receipt in closed for run in receipt['runs']}
            if any(r['run'] in used for r in runs if r['outcome'] != 'pass'):
                return 'fresh evidence required'
        author = call('api', 'user')['login']
        pages = call('api', path + '/comments', '--paginate', '--slurp')
        sent = any(c['user']['login'] == author and (c['body'] or '').startswith(marker)
                   for page in pages for c in page)
        issue = call('api', path)
        if (issue['node_id'] != plan['node'] or issue['url'] != 'https://api.github.com/' + path
                or 'pull_request' in issue or issue['assignees'] or issue.get('locked')
                or any(label['name'].lower() in HOLD for label in issue['labels'])
                or issue.get('state_reason') in ('not_planned', 'duplicate')):
            return 'protected issue'
        if not apply:
            return 'preview ' + packet['action']
        if issue['state'] != state:
            if sent or existing.get('changed') or issue['updated_at'] != packet['updated_at']:
                return 'review newer activity'
            if not closing and issue['updated_at'] != max(closed, key=lambda r: r['sent'])['updated_at']:
                return 'review external closure'
            existing = dict(number=n, node=plan['node'], state=state, runs=[r['run'] for r in runs],
                            packet=packet, pr=plan['pr'])
            b.atomic(event, existing)
            issue = call('api', path, '-X', 'PATCH', '-f', 'state=' + state, '-f', 'state_reason=' + reason)
            if issue['state'] != state or issue['node_id'] != plan['node']:
                return 'verify transition'
            existing['changed'] = issue['updated_at']
            b.atomic(event, existing)
        elif not existing:
            return 'external transition'
        if not sent:
            lines = [marker, f'Codex for @{author}. ' + ('Verified fix.' if closing else 'Confirmed recurrence.'),
                     f"Original {plan['original']}. Regression check {plan['regression']}. "
                     f"PR #{plan['pr']} at `{plan['merge']}`.", plan['acceptance']]
            lines.extend(f"- {r['target']} `{r['revision']}` · {r['run']} · {r['trigger']} · "
                         f"{r['outcome']} · {r['evidence']}" for r in runs)
            call('api', path + '/comments', '-f', 'body=' + '\n'.join(lines))
        current = call('api', path)
        if current['state'] != state:
            return 'review newer activity'
        b.atomic(event, dict(existing, sent=time.time(), updated_at=current['updated_at']))
        return state


def coverage(directory, packet, now=None):
    """Turn a reviewed miss into one bounded, local detector assignment. Never mutate GitHub."""
    now = int(time.time() if now is None else now)
    number = packet.get('number')
    if (type(number) is not int or number <= 0 or packet.get('action') != 'coverage'
            or packet.get('public') is not True or packet.get('reviewed') is not True
            or packet.get('exposed') is not False or not re.fullmatch('[a-f0-9]{40}', packet.get('revision', ''))
            or not re.fullmatch('[a-zA-Z0-9_-]{1,96}', packet.get('run', ''))
            or any(not isinstance(packet.get(k), str) or not 0 < len(packet[k].strip()) <= 300
                   for k in ('evidence', 'trigger', 'experiment', 'fault'))):
        raise ValueError('A reviewed public miss, exact build and deliberate fault are required')
    with (directory / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        config = b.read(directory / 'settings.json')
        snapshot = b.read(directory / 'snapshot.json')
        row = next((r for r in snapshot.get('items', []) if r['number'] == number), None)
        if (config.get('mode') != 'active' and not (config.get('mode') == 'pilot' and number in config.get('issues', []))
                or (directory.parent / 'PAUSE').exists() or snapshot.get('unavailable')
                or b.read(directory / 'status.json').get('failures')
                or not 0 <= now - snapshot.get('observed_at', 0) <= 1200 or not row
                or row['updated'] != packet.get('updated_at') or row.get('prs') or row.get('visual')
                or row.get('checkouts') or row.get('blocker')
                or row['state'] not in ('triage', 'needs-replay', 'awaiting-replay')):
            raise ValueError('Check ownership, open work, freshness and holds before assigning coverage')
        path = directory / 'plans.json'
        plans = b.read(path)
        plan = plans[str(number)]
        if plan.get('node', row['id']) != row['id']:
            raise ValueError('Wrong issue identity')
        misses = plan.setdefault('misses', [])
        if any(m['run'] == packet['run'] and m['revision'] == packet['revision'] for m in misses):
            return 'already queued'
        misses.append({k: packet[k] for k in ('run', 'revision', 'trigger', 'evidence', 'experiment', 'fault')})
        plan.setdefault('evidence', []).append(f"{packet['run']} on {packet['revision'][:8]} missed "
                                               f"{packet['trigger']}. {packet['evidence']}")
        plan.update(node=row['id'], owner='Harness QA', review_at=now,
                    next_action=f"Build a detector for {packet['trigger']}. {packet['experiment']}. "
                                f"Prove it with a controlled fault. {packet['fault']}. "
                                "Keep the original issue open until a native replay reaches the trigger.")
        b.atomic(path, plans)
        b.atomic(directory / 'status.json', dict(b.read(directory / 'status.json'), next_at=0))
    return 'queued'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('packet', type=Path)
    parser.add_argument('--home', required=True, type=Path)
    parser.add_argument('--repo', required=True, type=Path)
    parser.add_argument('--gh', default='gh')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    directory = args.home / 'tight-loop/backlog'
    packet = b.read(args.packet)
    number = packet['number']
    if packet.get('action') == 'coverage':
        if not args.apply:
            raise SystemExit('Coverage is local only. Use --apply to queue a reviewed miss.')
        print(coverage(directory, packet))
        return
    plan = b.read(directory / 'plans.json')[str(number)]
    config = b.read(directory / 'settings.json')
    out = directory / 'verdicts'
    out.mkdir(exist_ok=True, mode=0o700)
    snapshot = b.read(directory / 'snapshot.json')
    row = next((i for i in snapshot.get('items', []) if i['number'] == number), None)
    if args.apply and (snapshot.get('unavailable') or not 0 <= time.time() - snapshot.get('observed_at', 0) <= 1200
                       or b.read(directory / 'status.json').get('failures')
                       or (row and (row.get('prs') or row.get('blocker') or row.get('checkouts')
                                    or row['state'] in ('assigned', 'queued', 'working', 'held') or row.get('visual')))):
        raise SystemExit('Refresh inventory and review outstanding work')
    if args.apply and (config.get('mode') not in ('pilot', 'active') or number not in config.get('issues', [])
                       or (directory.parent / 'PAUSE').exists()):
        raise SystemExit('Issue outside active scope')
    call = lambda *cmd: b.github(args.gh, *cmd)
    pr = call('api', f"repos/{b.PROJECT}/pulls/{plan['pr']}")
    if not pr['merged'] or pr['base']['ref'] != 'main' or pr['merge_commit_sha'] != plan['merge']:
        raise SystemExit('Verify merged PR')
    pins = b.local_state(args.home, [])['pins']
    targets = b.check_deployments(args.repo, pins, plan, release_repo=args.home / 'release-autopilot/source')
    print(deliver(out, plan, targets, packet, call, args.apply))


if __name__ == '__main__':
    main()
