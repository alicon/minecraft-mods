"""Reconcile GitHub with existing QA receipts. Inventory collection never mutates GitHub."""
import argparse
from collections import Counter, defaultdict
from datetime import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

PROJECT = 'alicon/minecraft-mods'
INTERVAL = 600
PAGE = '''query($cursor:String) {
  repository(owner:"alicon", name:"minecraft-mods") {
    CONNECTION(first:50, after:$cursor, states:OPEN, orderBy:{field:CREATED_AT,direction:ASC}) {
      totalCount pageInfo { endCursor hasNextPage }
      nodes { id number title body updatedAt createdAt state FIELDS }
    }
  }
}'''
FIELDS = {
    'issues': '''assignees(first:10){nodes{login}} labels(first:50){nodes{name}}
                 comments(last:1){nodes{url}}
                 timelineItems(last:1,itemTypes:[REOPENED_EVENT]){nodes{... on ReopenedEvent {createdAt}}}''',
    'pullRequests': '''headRefName headRefOid closingIssuesReferences(first:50){
                       nodes{number repository{nameWithOwner}}}''',
}


def read(path, default=None):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return {} if default is None else default


def atomic(path, data):
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as f:
        json.dump(data, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)


def github(gh, *args):
    return json.loads(subprocess.run([gh, *args], capture_output=True, check=True, text=True, timeout=40).stdout)


def collect(call, name):
    query = PAGE.replace('CONNECTION', name).replace('FIELDS', FIELDS[name])
    rows, cursors, count = {}, set(), None
    cursor = None
    while True:
        args = ['api', 'graphql', '-f', 'query=' + query]
        if cursor:
            args += ['-f', 'cursor=' + cursor]
        response = call(*args)
        if response.get('errors'):
            raise ValueError('Incomplete GitHub query')
        page = response['data']['repository'][name]
        if count is None:
            count = page['totalCount']
        if count != page['totalCount']:
            raise ValueError('GitHub inventory changed during paging')
        for row in page['nodes']:
            if row['state'] != 'OPEN' or row['number'] in rows or not row['id']:
                raise ValueError('Invalid or repeated GitHub item')
            rows[row['number']] = row
        if not page['pageInfo']['hasNextPage']:
            break
        cursor = page['pageInfo']['endCursor']
        if not cursor or cursor in cursors:
            raise ValueError('Missing or repeated GitHub cursor')
        cursors.add(cursor)
    if len(rows) != count:
        raise ValueError('Partial GitHub inventory')
    return rows


def departed(call, old, issues):
    """Never infer completion from a missing listing. Confirm identity, state and reason separately."""
    changes = []
    for prior in old.get('items', []):
        number = prior['number']
        if number in issues and issues[number]['id'] == prior['id']:
            continue
        row = call('api', f'repos/{PROJECT}/issues/{number}')
        if row['node_id'] != prior['id']:
            raise ValueError('Issue identity changed')
        if row['url'] != f'https://api.github.com/repos/{PROJECT}/issues/{number}':
            reason = 'transferred'
        elif row['state'] == 'closed':
            reason = row.get('state_reason') or 'closed'
        else:
            raise ValueError('Missing open issue')
        changes.append(dict(number=number, id=prior['id'], reason=reason, at=row['updated_at']))
    return changes


def references(pr):
    numbers = {i['number'] for i in pr['closingIssuesReferences']['nodes']
               if i['repository']['nameWithOwner'] == PROJECT}
    for line in (pr.get('body') or '').splitlines():
        if re.match(r'(?i)^\s*(?:refs?|references|addresses|relates to)\b', line):
            numbers.update(map(int, re.findall(r'(?<![\w/.-])#(\d+)\b', line)))
    return numbers


def workspace(repo):
    # An old checkout is a lead, never proof of an active lease.
    result = subprocess.run(['git', '-C', str(repo), 'worktree', 'list', '--porcelain'],
                            capture_output=True, check=True, text=True, timeout=20)
    return [line.removeprefix('branch refs/heads/') for line in result.stdout.splitlines()
            if line.startswith('branch refs/heads/')]


def local_state(home, branches):
    meta = home / 'meta-supervisor'
    visual, claims, rigs, checkouts = {}, defaultdict(list), {}, Counter()
    incidents = read(meta / 'incidents.json').get('incidents', {})
    linked = {r['scenario']: r for r in incidents.values() if r.get('scope') == 'visual'}
    for f in (meta / 'visual-classes').glob('*.json'):
        case = read(f)
        if case.get('issue') and case.get('slug') == f.stem:
            visual[case['issue']] = dict(slug=f.stem, status=case.get('status'),
                                         incident=linked.get(f.stem, {}).get('id'))
    for lane, item in read(meta / 'steward.json').get('lanes', {}).items():
        if item.get('issue'):
            rigs[item['issue']] = dict(lane=lane, held=not item.get('resumed_at'))
    running = set(branches)
    for branch in running:
        match = re.match(r'^[^/]+/(?:[a-z]+-)*(\d+)(?:-|$)', branch)
        if match:
            checkouts[int(match[1])] += 1
    for f in (home / 'tight-loop/claims').glob('*.json'):
        job = read(f)
        number = (job.get('bug') or {}).get('number')
        if number:
            claims[number].append(dict(claim=f.stem, state=job['state'], run=job['id'],
                                       revision=job.get('revision'), attempts=job.get('attempts', 0),
                                       checkout='tl/' + f.stem in running, queued=job['queued'],
                                       receipt=job.get('result'), fix=job.get('rung_fix'),
                                       retry_at=job.get('retry_after'), reason=job.get('reason'),
                                       model=job.get('model'), lease_until=job.get('lease_until')))
    pins = {}
    for path in (home / 'releases').glob('production-*.json'):
        receipt = read(path)
        pins[path.stem.removeprefix('production-')] = dict(revision=receipt.get('revision'),
                                                          at=receipt.get('at'))
    return dict(visual=visual, claims=claims, rigs=rigs, checkouts=checkouts, pins=pins)


def classify(title, labels):
    if 'epic' in labels or re.match(r'(?i)^(epic|roadmap)\b', title):
        return 'epic'
    if 'mushroom-bug' in labels:
        return 'companion'
    if re.search(r'(?i)(coverage stalled|lane looped|desktop is locked|hdmi|handshake)', title):
        return 'infrastructure'
    if re.search(r'(?i)guest|multiplayer|rejoin|realm|two.client', title):
        return 'multiplayer'
    if 'enhancement' in labels or 'structural-bet' in labels:
        return 'feature'
    if re.search(r'(?i)harness|benchmark|watcher|\bQA\b|automation|telemetry|multiverse|smoke', title):
        return 'harness'
    return 'gameplay'


ACTIONS = {
    'epic': ('Chief of staff', 'Review unmet criteria and assign the next dependency',
             'Every linked acceptance gate has a verified result'),
    'companion': ('Mushroom QA', 'Reproduce the reported event with the original dog',
                  'Observe the same trigger and verify the original dog is safe on the affected release'),
    'infrastructure': ('Fleet steward', 'Check device readiness and the last failed checkpoint',
                       'The affected lane advances beyond that checkpoint on the real device'),
    'multiplayer': ('Multiplayer QA', 'Reproduce with independent owner and guest clients',
                    'Both clients agree after disconnect, rejoin and reload'),
    'feature': ('Chief of staff', 'Identify the first unmet player-facing requirement',
                'Demonstrate the requested behavior on each affected target'),
    'harness': ('Harness QA', 'Reproduce with isolated state and a recorded input',
                'The original repro passes after a restart and a deliberate fault is detected'),
    'gameplay': ('Gameplay QA', 'Check existing evidence and reproduce the reported behavior',
                 'A targeted replay reaches the trigger and meets the issue criteria on the affected build'),
    'visual': ('Visual reviewer', 'Compare matching public opportunities before and after deployment',
               'Three independent observations on each side meet the existing visual rule'),
}


def describe(issue, local, prs, previous, now):
    number = issue['number']
    title, body = issue['title'], issue.get('body') or ''
    labels = [item['name'] for item in issue['labels']['nodes']]
    assignees = [item['login'] for item in issue['assignees']['nodes']]
    case = local['visual'].get(number)
    rig = local['rigs'].get(number)
    kind = 'visual' if case else classify(title, labels)
    owner, action, acceptance = ACTIONS[kind]
    jobs = sorted(local['claims'].get(number, []), key=lambda j: j['queued'])
    active = [j for j in jobs if j['state'] in ('pending', 'claimed')]
    state, blocker = 'triage', None
    if kind == 'epic':
        state = 'planning'
    if jobs:
        state = 'needs-replay'
        action = 'Review the last attempt and verify the unresolved cases on an affected build'
    if case:
        state, blocker = 'needs-replay', case['status']
    if rig and rig['held']:
        state, blocker = 'blocked', rig['lane'] + ' held by steward'
    if prs:
        state, action = 'in-review', 'Check PR status and outstanding acceptance criteria before scheduling work'
    if active:
        state, action = 'working', 'Collect the active worker receipt before scheduling another attempt'
    if assignees:
        owner, state, action = ', '.join(assignees), 'assigned', 'Respect the named assignee and check for a handoff'
    held = set(labels) & {'hold', 'paused', 'on hold', 'do not automate', 'wontfix', 'duplicate'}
    if held:
        state, blocker = 'held', ', '.join(sorted(held))
        action = 'Check for a human decision before scheduling work'
    outstanding = re.findall(r'^\s*[-*] \[ \] (.+)$', body, re.M)
    if outstanding:
        acceptance = outstanding[0][:300]
    links = sorted(set(map(int, re.findall(r'(?<![\w/.-])#(\d+)\b', body))) - {number})
    reopened = issue.get('timelineItems', {}).get('nodes', [])
    dependencies = sorted(set(map(int, re.findall(r'(?i)\b(?:blocked by|depends on|requires)\s+#(\d+)', body))))
    created = datetime.fromisoformat(issue['createdAt'].replace('Z', '+00:00')).timestamp()
    age = max(0, int((now - created) / 86400))
    sightings = body.count('<!-- mushroom-evidence:')
    priority = 20 * (kind == 'companion') + 10 * bool(re.search('(?i)death|lost|damage|drown|dragon|stuck', title))
    priority += min(sightings, 10) + min(age, 60)
    # A poll or an unrelated GitHub edit must not postpone an overdue review.
    same = previous.get('id') == issue['id'] and previous.get('state') == state
    deadline = previous['review_at'] if same else now + (86400 if kind == 'epic' or assignees else 21600)
    comments = issue['comments']['nodes']
    return dict(id=issue['id'], number=number, title=title, updated=issue['updatedAt'], created=issue['createdAt'],
                labels=labels, kind=kind, state=state, owner=owner, next_action=action, acceptance=acceptance,
                blocker=blocker, dependencies=dependencies, review_at=deadline, priority=priority, sightings=sightings,
                unmet=len(outstanding), linked=links, reopened_at=reopened[-1]['createdAt'] if reopened else None,
                last_comment=comments[-1]['url'] if comments else None, claims=jobs, prs=prs, visual=case,
                checkouts=local['checkouts'].get(number, 0), body_hash=hashlib.sha256(body.encode()).hexdigest())


def reconcile(home, repo, call, old, now):
    issues = collect(call, 'issues')
    pulls = collect(call, 'pullRequests')
    changes = departed(call, old, issues)
    refs = defaultdict(list)
    for pr in pulls.values():
        for number in references(pr):
            refs[number].append(pr['number'])
    branches = workspace(repo)
    if (home / 'tight-loop').is_dir():
        source = Path.home() / 'Documents/Codex/2026-11-24/yo/minecraft-mods-git'
        if home == Path.home() / 'Library/Application Support/MushroomQA' and source != repo and (source / '.git').exists():
            branches.extend(workspace(source))
    local = local_state(home, branches)
    prior = {item['number']: item for item in old.get('items', [])}
    items = [describe(issue, local, sorted(refs[n]), prior.get(n, {}), now) for n, issue in issues.items()]
    dependents = Counter(d for row in items for d in row['dependencies'])
    for row in items:
        before = prior.get(row['number'], {})
        row['changed_at'] = now if before.get('body_hash') != row['body_hash'] else before.get('changed_at', now)
        row['open_links'] = [n for n in row['linked'] if n in issues]
        row['priority'] += min(20, 5 * dependents[row['number']])
        pending = [n for n in row['dependencies'] if n in issues]
        if pending and row['state'] == 'triage':
            row.update(state='blocked', blocker='Waiting for ' + ', '.join(f'#{n}' for n in pending),
                       next_action='Review open dependencies and check whether the issue can proceed')
            if prior.get(row['number'], {}).get('state') == 'blocked':
                row['review_at'] = prior[row['number']]['review_at']
    items.sort(key=lambda row: (-row['priority'], row['number']))
    # Reserve one review in five for the oldest waiting work, even if fresh incidents dominate priority.
    waiting = [r for r in items if r['state'] in ('triage', 'needs-replay', 'planning')]
    oldest = sorted(waiting, key=lambda r: (r['review_at'], r['created']))
    order = []
    while waiting:
        row = oldest[0] if len(order) % 5 == 4 else waiting[0]
        order.append(row['number'])
        oldest.remove(row)
        waiting.remove(row)
    return dict(version=1, review_order=order, mode='observe', observed_at=now, pins=local['pins'], issues=len(items), prs=len(pulls),
                counts=dict(Counter(row['state'] for row in items)), items=items,
                history=old.get('history', []) + changes)


def refresh(home, directory, repo, call, now=None, force=False):
    now = int(time.time() if now is None else now)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        status = read(directory / 'status.json')
        if not force and now < status.get('next_at', 0):
            return
        try:
            snapshot = reconcile(home, repo, call, read(directory / 'snapshot.json'), now)
            atomic(directory / 'snapshot.json', snapshot)
        except Exception as exc:
            failures = status.get('failures', 0) + 1
            atomic(directory / 'status.json', dict(at=now, failures=failures, error=type(exc).__name__,
                                                   next_at=now + min(3600, 60 * 2 ** min(failures - 1, 6))))
            raise
        atomic(directory / 'status.json', dict(at=now, failures=0, next_at=now + INTERVAL))
        return snapshot


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--home', type=Path, required=True)
    parser.add_argument('--repo', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--gh', default='gh')
    parser.add_argument('--force', action='store_true')
    args = parser.parse_args()
    try:
        result = refresh(args.home, args.output, args.repo, lambda *cmd: github(args.gh, *cmd), force=args.force)
    except BlockingIOError:
        raise SystemExit(0)
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as exc:
        raise SystemExit('Backlog inventory deferred: ' + type(exc).__name__)
    if result:
        print(json.dumps({k: result[k] for k in ('mode', 'observed_at', 'issues', 'prs', 'counts')}))
