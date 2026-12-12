"""Reconcile GitHub with existing QA receipts. Inventory collection never mutates GitHub."""
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
from statistics import median
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))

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
                 comments(last:5){nodes{url body}}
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
        change = dict(number=number, id=prior['id'], reason=reason, at=row['updated_at'])
        if reason == 'completed' and (prior.get('fix_pr') or prior.get('closing_pr')):
            # Closing keywords can fire before the target has even cut over. Keep a review
            # obligation for the chief. A manual closure or a duplicate is never reversed here.
            change.update(check_pr=prior.get('closing_pr') or prior['fix_pr'], acceptance=prior.get('acceptance'))
        changes.append(change)
    return changes


def references(pr):
    numbers = {i['number'] for i in pr['closingIssuesReferences']['nodes']
               if i['repository']['nameWithOwner'] == PROJECT}
    # Credits and a parent epic often precede "Refs". Stop at the end of the actual
    # reference list so incidental comparisons do not acquire someone else's issue.
    lists = re.finditer(r'(?im)(?:^|[.!;]\s+|^[-*]\s+)\s*(?:refs?|references|addresses|'
                        r'relates to|related to|tracks|part of)\s*:?\s*'
                        r'(#\d+\b(?:[ \t]*(?:,|&|and\b)[ \t]*#\d+\b)*)', pr.get('body') or '')
    for match in lists:
        numbers.update(map(int, re.findall(r'#(\d+)', match[1])))
    head = re.match(r'^(?:codex|chief)/(\d+)(?:-|$)', pr.get('headRefName', ''))
    if head:
        numbers.add(int(head[1]))
    return numbers


def workspace(repo, reviewed=None):
    # An old checkout is a lead, never proof of an active lease.
    result = subprocess.run(['git', '-C', str(repo), 'worktree', 'list', '--porcelain'],
                            capture_output=True, check=True, text=True, timeout=20)
    branches = []
    for entry in result.stdout.strip().split('\n\n'):
        details = dict(line.split(' ', 1) for line in entry.splitlines() if ' ' in line)
        branch = details.get('branch', '').removeprefix('refs/heads/')
        if not branch:
            continue
        # Only disregard a previously reviewed checkout while the commit and working tree still match.
        if reviewed and branch in reviewed and reviewed[branch] == details.get('HEAD'):
            status = subprocess.run(['git', '--no-optional-locks', '-C', details['worktree'], 'status', '--porcelain'],
                                    capture_output=True, text=True, timeout=15)
            if status.returncode == 0 and not status.stdout:
                continue
        branches.append(branch)
    return branches


def usage(log):
    """Read bounded CLI metadata, never publish raw prompts, answers or paths."""
    if not log.is_file():
        return {}
    with log.open('rb') as f:
        header = f.read(1024).decode(errors='replace')
        f.seek(max(0, f.seek(0, 2) - 65536))
        tail = f.read().decode(errors='replace')
    model = re.search(r'^model: ([\w.-]+)$', header, re.M)
    effort = re.search(r'^reasoning effort: ([\w.-]+)$', header, re.M)
    tokens = re.findall(r'^tokens used\n([\d,]+)$', tail, re.M)
    return dict(model=model[1] if model else None, effort=effort[1] if effort else None,
                tokens=int(tokens[-1].replace(',', '')) if tokens and tokens[-1].strip(',') else None)


def effort_summary(claims, verdicts):
    """Compare public invariant cases over retained history. A worker receipt is never a resolution."""
    groups = {}
    for number, history in claims.items():
        jobs = [j for j in history if j['attempts']]
        if not jobs:
            continue
        routes = {f"{j.get('model') or 'unknown'} {j.get('effort') or 'unknown'}" for j in jobs}
        route = next(iter(routes)) if len(routes) == 1 else 'mixed routes'
        group = groups.setdefault(route, dict(issues=0, jobs=0, attempts=0, retries=0, reported_tokens=0,
                                  partial_usage=0, timed=0, worker_s=0, escalated=0, verified=0,
                                  reopened=0, resolution_s=[]))
        group['issues'] += 1
        group['escalated'] += any(j['state'] == 'escalated' for j in history)
        for j in jobs:
            group['jobs'] += 1
            group['attempts'] += j['attempts']
            group['retries'] += j['attempts'] - 1
            # CLI logs expose the last call, not spend across a lost attempt.
            group['reported_tokens'] += j.get('last_tokens') or 0
            group['partial_usage'] += j.get('last_tokens') is None or j['attempts'] > 1
            if j.get('started') and j.get('finished', 0) and j['finished'] >= j['started']:
                group['worker_s'] += round(j['finished'] - j['started'])
                group['timed'] += 1
        starts = [j['started'] for j in jobs if j.get('started')]
        if len(starts) != len(jobs):
            continue
        events = [e for e in verdicts if e.get('number') == number and e.get('sent', 0) >= min(starts)]
        closures = [e['sent'] for e in events if e['state'] == 'closed']
        if closures:
            group['verified'] += 1
            group['resolution_s'].append(round(min(closures) - min(starts)))
            group['reopened'] += any(e['state'] == 'open' and e['sent'] > min(closures) for e in events)
    for group in groups.values():
        values = group.pop('resolution_s')
        group['median_resolution_s'] = median(values) if values else None
    return groups


def modified(path):
    try:
        return path.stat().st_mtime
    except FileNotFoundError:
        return None


def application_upgrade(home, receipt, files, actual, status):
    """Recognize a later app release without silently blessing arbitrary changes to the scheduler."""
    app = 'tools/mushroom-qa/application.py'
    if (status['pid'] == receipt['pid'] or set(actual) != set(receipt['files'])
            or {k for k in actual if actual[k] != receipt['files'][k]} != {app}):
        return None
    started = datetime.fromisoformat(status['started_at']).timestamp()
    completed = datetime.fromisoformat(status['last_exit']['trial_judgment']['at']).timestamp()
    if not files[app].stat().st_mtime <= started <= completed:
        return None
    repo = home / 'release-autopilot/source'
    def git(*args):
        return subprocess.run(['git', '--no-replace-objects', '-C', str(repo), *args],
                              capture_output=True, check=True, timeout=5).stdout

    # Compare every monitored file at the same main merge. Never move the installation receipt.
    revision = git('log', '--first-parent', '-1', '--format=%H', 'refs/remotes/origin/main',
                   '--', app).decode().strip()
    if (revision == receipt['revision'] or not re.fullmatch('[a-f0-9]{40}', revision)
            or not re.fullmatch('[a-f0-9]{40}', receipt['revision'])):
        return None
    git('merge-base', '--is-ancestor', receipt['revision'], revision)
    if any(hashlib.sha256(git('show', revision + ':' + k)).hexdigest() != v for k, v in actual.items()):
        return None
    return dict(receipt, revision=revision, at=status['started_at'], files=actual)


def background_pin(home, receipt):
    """The server lane installs a bundle and local readers, with its own native smoke receipt."""
    result = dict(revision=receipt.get('revision'), at=receipt.get('at'), installed=None, files={})
    lane = home / 'background-bedrock'
    try:
        config = read(lane / 'config.json')
        runtime = config['linux_gameplay']
        native = receipt['native']
        bundle = receipt['bundle_sha256']
        if (native['verified'] is not True or runtime['revision'] != receipt['revision']
                or not re.fullmatch('[a-f0-9]{64}', bundle) or config['bundle_sha256'] != bundle
                or not re.fullmatch('[a-f0-9]{64}', receipt['addon_sha256'])
                or runtime['addon_sha256'] != receipt['addon_sha256']):
            return result
        log = Path(native['log']).resolve()
        if (not log.is_relative_to((home / 'releases').resolve()) or not log.is_file()
                or hashlib.sha256(log.read_bytes()).hexdigest() != native['evidence_sha256']
                or hashlib.sha256((lane / f'bundle-{bundle}.zip').read_bytes()).hexdigest() != bundle):
            return result
        files = {'tools/mushroom-qa/background-bedrock/' + name: hashlib.sha256((lane / name).read_bytes()).hexdigest()
                 for name in ('runner.py', 'gameplay.py', 'rejoin.py')}
        result.update(installed=receipt['revision'], files=files)
    except (OSError, KeyError, ValueError, TypeError):
        pass
    return result


def bug_slot(attempts, limit, now):
    """Earliest shared slot under the rolling 24-hour cap. Other workers may take it first."""
    if type(limit) is not int or limit < 1:
        return None
    recent = sorted(t for t in attempts if t > now - 86400)
    return now if len(recent) < limit else recent[-limit] + 86400


def queue_evidence(row, slot, now):
    # Scheduling metadata must never change the assignment key or reset its review deadline.
    retry = max((j.get('retry_at') or 0 for j in row['claims'] if j['state'] == 'pending'), default=0)
    eligible = None if slot is None else max(retry, slot)
    row['eligible_at'] = eligible
    if eligible is None:
        reason = 'New attempts disabled by the daily limit'
    elif eligible <= now:
        reason = 'Waiting for worker capacity and dispatch checks'
    else:
        gate = 'retry delay' if retry > slot else 'shared rolling 24-hour limit'
        when = datetime.fromtimestamp(math.ceil(eligible)).astimezone().strftime('%Y-%m-%d %H:%M:%S %Z')
        reason = f'Earliest possible attempt {when} ({gate})'
    row['evidence'] = [*row.get('evidence', []), reason]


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
    attempts = []
    for f in (home / 'tight-loop/claims').glob('*.json'):
        job = read(f)
        number = (job.get('bug') or {}).get('number')
        if number:
            attempts.extend(job.get('attempt_times', []))
            folder = home / 'tight-loop/workers' / f.stem
            observed = usage(folder / 'worker.log')
            claims[number].append(dict(claim=f.stem, state=job['state'], run=job['id'],
                                       revision=job.get('revision'), attempts=job.get('attempts', 0),
                                       checkout='tl/' + f.stem in running, queued=job['queued'],
                                       assignment=job.get('assignment'), at=job.get('at'),
                                       receipt=job.get('result'), fix=job.get('rung_fix'),
                                       retry_at=job.get('retry_after'), reason=job.get('reason'),
                                       model=observed.get('model') or job.get('model'), effort=observed.get('effort') or job.get('effort'),
                                       last_tokens=observed.get('tokens'), lease_until=job.get('lease_until'),
                                       started=(job.get('attempt_times') or [modified(folder / 'attempted')])[0],
                                       finished=modified(folder / 'receipt.json') or job.get('finished_at'),
                                       created_at=job.get('created_at'), finished_at=job.get('finished_at')))
    pins = {}
    for path in (home / 'releases').glob('production-*.json'):
        receipt = read(path)
        if path.name == 'production-background-bedrock.json':
            pins['background-bedrock'] = background_pin(home, receipt)
            continue
        pins[path.stem.removeprefix('production-')] = dict(revision=receipt.get('revision'),
                                                          at=receipt.get('at'),
                                                          installed=(receipt.get('pin') or {}).get('exact_revision'))
    # QA services are installed directly, outside the Java and Bedrock pin coordinators.
    # Validate the running process and installed files against the deployment receipt.
    state = home / 'tight-loop'
    receipt = read(state / 'backlog/installation.json')
    if receipt:
        files = {'tools/mushroom-tight-loop/tight_loop.py': state / 'app/tight_loop.py',
                 'tools/mushroom-qa/chief-of-staff/trial_wake.py': home / 'chief-of-staff/trial_wake.py'}
        live = False
        try:
            pid = receipt.get('pid')
            if receipt.get('phase') == 'trial_judgment':
                # A new application PID is expected after reboot. Require a fresh successful
                # pass from the running app as well as the original installed file hashes.
                files['tools/mushroom-qa/application.py'] = home / 'meta-supervisor/application.py'
                files['tools/mushroom-tight-loop/backlog.py'] = state / 'app/backlog.py'
                status = read(home / 'meta-supervisor/application-status.json')
                completed = status['last_exit']['trial_judgment']
                if (status['state'] != 'running' or completed['code'] != 0
                        or not 0 <= time.time() - datetime.fromisoformat(completed['at']).timestamp() <= 180):
                    raise ValueError('No recent successful judgment')
                pid = status['pid']
            if type(pid) is not int or not 1 < pid < 2**31:
                raise ValueError('Invalid supervisor PID')
            os.kill(pid, 0)
            actual = {key: hashlib.sha256(path.read_bytes()).hexdigest() for key, path in files.items()}
            if receipt['files'] != actual and receipt.get('phase') == 'trial_judgment':
                receipt = application_upgrade(home, receipt, files, actual, status) or receipt
            live = (0 <= time.time() - (state / 'heartbeat.json').stat().st_mtime <= 180
                    and receipt['files'] == actual)
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
            pass
        pins['mac-supervisor'] = dict(revision=receipt['revision'], at=receipt.get('at'), pid=pid if live else None,
                                      installed=receipt['revision'] if live else None, files=receipt.get('files'))
    return dict(visual=visual, claims=claims, attempts=attempts, rigs=rigs, checkouts=checkouts, pins=pins)


def classify(title, labels):
    if 'epic' in labels or re.match(r'(?i)^(epic|roadmap)\b', title):
        return 'epic'
    if 'mushroom-bug' in labels:
        return 'companion'
    if re.match(r'(?i)^gameplay idea\b', title):
        return 'feature'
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


# Public reports affect ordering only. Do not count a green retry, job and artifact as separate failures.
RUN_REPORT = re.compile(
    r'\[([^\]\n]{1,160})\]\(https://github\.com/' + re.escape(PROJECT) +
    r'/actions/runs/([0-9]+)(?:/[^)\s]*)?\)(\s*(?:failed|reproduced)\b)?', re.I)


def sightings_in(body, comments):
    runs = {m[2] for text in [body, *(c.get('body') or '' for c in comments)]
            for m in RUN_REPORT.finditer(text)
            if m[3] or re.search(r'\bfailure (archive|log|report)\b', m[1], re.I)}
    return body.count('<!-- mushroom-evidence:') + len(runs)


def describe(issue, local, prs, previous, now):
    number = issue['number']
    title, body = issue['title'], issue.get('body') or ''
    labels = [item['name'] for item in issue['labels']['nodes']]
    assignees = [item['login'] for item in issue['assignees']['nodes']]
    case = local['visual'].get(number)
    rig = local['rigs'].get(number)
    kind = 'visual' if case else classify(title, labels)
    owner, action, acceptance = ACTIONS[kind]
    jobs = sorted(local['claims'].get(number, []), key=lambda j: j.get('created_at') or j.get('at') or j['queued'])
    active = [j for j in jobs if j['state'] in ('pending', 'claimed')]
    state, blocker = 'triage', None
    if kind == 'epic':
        state = 'planning'
    if jobs:
        state = 'needs-replay'
        action = 'Review the last attempt and verify the unresolved cases on an affected build'
    if jobs and jobs[-1]['state'] == 'escalated':
        state, owner, blocker = 'escalated', 'Chief of staff', jobs[-1]['reason']
        action = 'Change the hypothesis or collect fresh evidence before retrying'
    if case:
        state, blocker = 'needs-replay', case['status']
    if rig and rig['held']:
        state, blocker = 'blocked', rig['lane'] + ' held by steward'
    if prs:
        state, action = 'in-review', 'Check PR status and outstanding acceptance criteria before scheduling work'
    if active:
        state = 'working' if any(j['state'] == 'claimed' for j in active) else 'queued'
        action = active[-1].get('assignment') or action
    if assignees:
        owner, state, action = ', '.join(assignees), 'assigned', 'Respect the named assignee and check for a handoff'
    held = {label.lower() for label in labels} & {'hold', 'paused', 'on hold', 'do not automate', 'wontfix', 'duplicate'}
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
    sightings = sightings_in(body, issue['comments']['nodes'])
    priority = 20 * (kind == 'companion') + 10 * bool(re.search('(?i)death|lost|damage|drown|dragon|stuck', title))
    priority += min(sightings, 10) + min(age, 60)
    # A poll or an unrelated GitHub edit must not postpone an overdue review.
    same = previous.get('id') == issue['id'] and previous.get('review_state', previous.get('state')) == state
    deadline = previous['review_at'] if same else now + (86400 if kind == 'epic' or assignees else 21600)
    comments = issue['comments']['nodes']
    return dict(id=issue['id'], number=number, title=title, updated=issue['updatedAt'], created=issue['createdAt'],
                labels=labels, kind=kind, state=state, owner=owner, next_action=action, acceptance=acceptance,
                blocker=blocker, dependencies=dependencies, review_at=deadline, priority=priority, sightings=sightings,
                unmet=len(outstanding), linked=links, reopened_at=reopened[-1]['createdAt'] if reopened else None,
                last_comment=comments[-1]['url'] if comments else None, claims=jobs, prs=prs, visual=case,
                checkouts=local['checkouts'].get(number, 0), body_hash=hashlib.sha256(body.encode()).hexdigest())


def check_deployments(repo, pins, fix, *, release_repo=None):
    """Compare actual file blobs on every named target. Never infer content solely from ancestry."""
    def git(*args):
        return subprocess.run(['git', '--no-replace-objects', '-C', str(checkout), *args], check=True, capture_output=True,
                              text=True, timeout=10).stdout.strip()

    targets = {}
    for host in fix['targets']:
        pin = pins.get(host, {})
        rev = pin.get('revision')
        state = 'unverified'
        files = {}
        if rev and pin.get('installed') == rev and re.fullmatch('[0-9a-f]{40}', rev):
            checkout = repo
            try:
                # The release service can advance while all worker checkouts are idle.
                # Inspect the identical object in the local release clone, never a branch tip.
                if release_repo and (release_repo / '.git').exists():
                    try:
                        git('cat-file', '-e', rev + '^{commit}')
                    except subprocess.CalledProcessError:
                        checkout = release_repo
                git('merge-base', '--is-ancestor', fix['merge'], rev)
                for name, fragment in fix['checks'].items():
                    content = git('show', rev + ':' + name)
                    found = fragment in content
                    if host in ('mac-supervisor', 'background-bedrock'):
                        expected = subprocess.run(['git', '--no-replace-objects', '-C', str(checkout), 'show', rev + ':' + name],
                                                  check=True, capture_output=True, timeout=10).stdout
                        found = found and pin['files'].get(name) == hashlib.sha256(expected).hexdigest()
                    files[name] = dict(blob=git('rev-parse', rev + ':' + name), found=found)
                state = 'present' if files and all(x['found'] for x in files.values()) else 'changed'
            except subprocess.CalledProcessError as error:
                state = 'missing' if error.returncode == 1 else 'unverified'
        targets[host] = dict(revision=rev, state=state, files=files)
    return targets


def apply_plan(row, plan, repo, pins, before, now, *, release_repo=None):
    row['evidence'] = plan.get('evidence', [])
    row['acceptance'] = plan['acceptance']
    row['fix_pr'] = plan.get('pr')
    if row['state'] == 'escalated' and row['claims'][-1].get('assignment') != plan['next_action']:
        row.update(state='needs-replay', blocker=None)
    if row['state'] not in ('needs-replay', 'triage', 'awaiting-deployment', 'awaiting-replay', 'queued', 'working'):
        return
    row.update(owner=plan['owner'], next_action=plan['next_action'], review_at=plan['review_at'])
    if 'merge' not in plan:
        return
    targets = check_deployments(repo, pins, plan, release_repo=release_repo)
    row['deployments'] = targets
    if not targets or any(x['state'] != 'present' for x in targets.values()):
        row.update(state='awaiting-deployment', blocker='Verify target pins and the fix in each installed revision')
        return
    if row['state'] not in ('queued', 'working'):
        row['state'] = 'awaiting-replay'
    # A new release alone is not a reason to buy another worker. Compare the affected file contents.
    signature = {host: v['files'] for host, v in targets.items()}
    row['content_id'] = hashlib.sha256(json.dumps(signature, sort_keys=True).encode()).hexdigest()
    if before.get('content_id') == row['content_id']:
        row['replay_build'] = before.get('replay_build')
    elif before.get('content_id') or plan.get('queue_initial'):
        row['replay_build'] = ', '.join(f"{host} {v['revision']}" for host, v in targets.items())


def record_review(directory, number, key, action, evidence, hours, now=None, *, closure=None):
    """Accept a dated disposition only for the current review ticket, without rewriting deployment plans."""
    now = int(time.time() if now is None else now)
    if not (1 <= hours <= 168 and 0 < len(action.strip()) <= 400 and 0 < len(evidence.strip()) <= 400):
        raise ValueError('Supply a next action, evidence and review interval of 1 to 168 hours')
    with (directory / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        snapshot = read(directory / 'snapshot.json')
        path = directory / 'reviews.json'
        reviews = read(path)
        ticket = next((r for r in snapshot.get('handoffs', [])
                       if r['number'] == number and r['key'] == key), None)
        if not 0 <= now - snapshot.get('observed_at', 0) <= 2 * INTERVAL:
            raise ValueError('Stale inventory')
        if not ticket or reviews.get(str(number), {}).get('key') == key:
            raise ValueError('Missing, changed or already handled review')
        if ((directory.parent / 'PAUSE').exists() or snapshot.get('unavailable')
                or read(directory / 'settings.json').get('mode') != 'active'
                or read(directory / 'status.json').get('failures')):
            raise ValueError('Reviews paused')
        if closure is not None and (not ticket.get('check_pr') or closure not in ('verified', 'intentional')):
            raise ValueError('Only a closure ticket can receive a reviewed closure decision')
        reviews[str(number)] = dict(ticket, at=now, review_at=now + hours * 3600, decision=closure,
                                    next_action=action, evidence=evidence)
        atomic(path, reviews)


QUEUE_DELAY = 'Review waiting for the chief queue to clear'


def review_tickets(items, order, directory, settings, unavailable, now, home):
    reviews = read(directory / 'reviews.json')
    deliveries = read(home / 'chief-of-staff/trial-wake.json')
    counts = Counter(deliveries.get('reviews_sent', []))
    try:
        observed = datetime.fromisoformat(deliveries['observed_at'].replace('Z', '+00:00')).timestamp()
        busy = deliveries.get('queue_blocked') is True and 0 <= now - observed <= INTERVAL
    except (KeyError, AttributeError, ValueError, TypeError):
        busy = False
    by_number = {r['number']: r for r in items}
    tickets = []
    for n in order:
        row = by_number[n]
        if row['checkouts'] or row['visual'] or row.get('report') or row.get('fix_pr') or row['blocker']:
            continue
        review = reviews.get(str(n), {})
        stamp = dict(number=n, node=row['id'], body=row['body_hash'], reopened=row['reopened_at'])
        if all(review.get(k) == v for k, v in stamp.items()):
            row.update(next_action=review['next_action'], review_at=review['review_at'],
                       evidence=[review['evidence']])
        if row['review_at'] <= now and settings.get('mode') == 'active' and not unavailable:
            key = hashlib.sha256(json.dumps([stamp, row['review_at']], sort_keys=True).encode()).hexdigest()[:24]
            # Keep the original key valid if a late disposition arrives. Do not dispatch a third time.
            tickets.append(dict(stamp, key=key))
            last = deliveries.get('review_sent_at', {}).get(key)
            if busy and not counts[key] and now - row['review_at'] >= 1800:
                # The review is delayed. Keep its original owner, action, state and delivery key.
                row['blocker'] = QUEUE_DELAY
            if counts[key] >= 2 and last and now - last >= 7200:
                row.update(review_state=row['state'], state='escalated', owner='Chief of staff',
                           blocker='No decision recorded after two review requests',
                           next_action='Check the chief queue and record a decision for the outstanding ticket')
    return tickets


def closure_tickets(history, issues, adjudicated, directory, now):
    """Review PR-linked departures outside the open count. Never reverse a human decision."""
    reviews = read(directory / 'reviews.json')
    tickets = []
    for event in history:
        if not event.get('check_pr') or event.get('decision') or not event.get('owner'):
            continue
        n = event['number']
        if n in issues:
            event.update(decision='reopened')
            continue
        if (event['id'], event['at']) in adjudicated:
            event.update(decision='verified')
            continue
        stamp = dict(number=n, node=event['id'], closed_at=event['at'], check_pr=event['check_pr'])
        review = reviews.get(str(n), {})
        if all(review.get(k) == v for k, v in stamp.items()):
            event.update(next_action=review['next_action'], evidence=review['evidence'], review_at=review['review_at'])
            if review.get('decision'):
                event.update(decision=review['decision'])
                continue
        if now >= event['review_at']:
            key = hashlib.sha256(json.dumps([stamp, event['review_at']], sort_keys=True).encode()).hexdigest()[:24]
            tickets.append(dict(stamp, key=key))
    return tickets


def reconcile(home, repo, call, old, now, directory):
    settings = read(directory / 'settings.json')
    plans = read(directory / 'plans.json')
    issues = collect(call, 'issues')
    pulls = collect(call, 'pullRequests')
    changes = departed(call, old, issues)
    verdicts = [read(p) for p in (directory / 'verdicts').glob('*.json')]
    adjudicated = {(v['node'], v.get('updated_at')) for v in verdicts if v.get('sent') and v.get('state') == 'closed'}
    for change in changes:
        if change.get('check_pr') and (change['id'], change['at']) not in adjudicated:
            change.update(owner='Chief of staff', review_at=now,
                          next_action='Check the closing event against the PR, installed targets and trigger evidence')
    refs = defaultdict(list)
    closing = {}
    for pr in pulls.values():
        for link in pr['closingIssuesReferences']['nodes']:
            if link['repository']['nameWithOwner'] == PROJECT:
                closing[link['number']] = pr['number']
        for number in references(pr):
            refs[number].append(pr['number'])
    reviewed = settings.get('reviewed_checkouts')
    repositories = {'workers': repo}
    # The installed release checkout shares the chief and integration worktrees. The standing
    # Noelle runner and tight-loop workers each have their own repository.
    for name in ('release-autopilot', 'noelle-lane'):
        root = home / name / 'source'
        if root.exists() or name in settings.get('required_repositories', []):
            repositories[name] = root
    branches, unavailable = [], {}
    for scope, checkout in repositories.items():
        try:
            branches.extend(workspace(checkout, reviewed))
        except (OSError, subprocess.SubprocessError) as exc:
            # Preserve the GitHub inventory, but withhold new assignments while ownership is uncertain.
            unavailable[scope] = error_context(exc) or type(exc).__name__
    local = local_state(home, branches)
    slot = bug_slot(local['attempts'], settings.get('daily_attempts', 4), now)
    prior = {item['number']: item for item in old.get('items', [])}
    items = [describe(issue, local, sorted(refs[n]), prior.get(n, {}), now) for n, issue in issues.items()]
    dependents = Counter(d for row in items for d in row['dependencies'])
    for row in items:
        before = prior.get(row['number'], {})
        if row['number'] in closing:
            row['closing_pr'] = closing[row['number']]
        if 'mushroom-bug' in row['labels']:
            from tight_loop import bug_report
            row['report'] = bug_report(issues[row['number']])
        plan = plans.get(str(row['number']))
        if plan:
            apply_plan(row, plan, repo, local['pins'], before, now, release_repo=repositories.get('release-autopilot'))
        if row['state'] == 'queued':
            queue_evidence(row, slot, now)
        row['changed_at'] = now if before.get('body_hash') != row['body_hash'] else before.get('changed_at', now)
        row['open_links'] = [n for n in row['linked'] if n in issues]
        row['priority'] += min(20, 5 * dependents[row['number']])
        pending = [n for n in row['dependencies'] if n in issues]
        if pending and row['state'] in ('triage', 'needs-replay', 'awaiting-replay'):
            row.update(state='blocked', blocker='Waiting for ' + ', '.join(f'#{n}' for n in pending),
                       next_action='Review open dependencies and check whether the issue can proceed')
            if prior.get(row['number'], {}).get('state') == 'blocked':
                row['review_at'] = prior[row['number']]['review_at']
    items.sort(key=lambda row: (-row['priority'], row['number']))
    # Reserve one review in five for the oldest waiting work, even if fresh incidents dominate priority.
    waiting = [r for r in items if r['state'] in ('triage', 'needs-replay', 'planning', 'awaiting-replay')]
    oldest = sorted(waiting, key=lambda r: (r['review_at'], r['created']))
    order = []
    while waiting:
        row = oldest[0] if len(order) % 5 == 4 else waiting[0]
        order.append(row['number'])
        oldest.remove(row)
        waiting.remove(row)
    tickets = review_tickets(items, order, directory, settings, unavailable, now, home)
    history = old.get('history', []) + changes
    closures = closure_tickets(history, issues, adjudicated, directory, now)
    if settings.get('mode') == 'active' and not unavailable:
        tickets = closures + tickets
    review_delays = sum(row.get('blocker') == QUEUE_DELAY for row in items)
    import digest
    as_of = datetime.fromtimestamp(now, timezone.utc).astimezone()
    play = digest.play_totals(digest.recent_ledger(home / 'tight-loop/ledger.jsonl', as_of))
    # Keep a week of bounded per-scan receipts so a restart cannot erase the unattended proof.
    heartbeat = read(home / 'tight-loop/heartbeat.json')
    # The one-shot judgment process exits while the observer is still fetching GitHub.
    # Its parent can already be launchd. Use the verified current app or record an unknown PID.
    supervisor = local['pins'].get('mac-supervisor', {}).get('pid')
    sample = dict(at=now, supervisor=supervisor, mode=settings.get('mode', 'observe'),
                  issues=len(items), missing_owners=sum(not r['owner'] for r in items),
                  overdue=sum(r['review_at'] <= now for r in items),
                  workers=len(heartbeat.get('workers', {})), heartbeat=heartbeat.get('at'),
                  claims=sum(len(r['claims']) for r in items),
                  conflicts=[r['number'] for r in items if sum(j['state'] in ('pending', 'claimed')
                             for j in r['claims']) > 1],
                  unavailable=sorted(unavailable),
                  prior_failures=read(directory / 'status.json').get('failures', 0))
    samples = [v for v in old.get('samples', []) if now - 7 * 86400 < v['at'] < now]
    return dict(version=1, handoffs=tickets, review_delays=review_delays, samples=(samples + [sample])[-1440:], unavailable=unavailable, play=play, as_of=as_of.isoformat(), review_order=order, mode=settings.get('mode', 'observe'), observed_at=now, pins=local['pins'], issues=len(items), prs=len(pulls),
                counts=dict(Counter(row['state'] for row in items)), items=items,
                effort=effort_summary(local['claims'], verdicts),
                history=history)


def error_context(exc):
    if not isinstance(exc, subprocess.CalledProcessError):
        return None
    # Distinguish GitHub, local Git and access failures without copying CLI output or credentials.
    cmd = exc.cmd
    text = (exc.stderr or '').lower()
    category = next((word for word in ('operation not permitted', 'permission denied', 'not a git repository',
                                       'could not resolve', 'authentication', 'rate limit', 'timeout', 'http 403',
                                       'http 404', 'http 502', 'http 500', 'http 401', 'not found') if word in text),
                    'other')
    return dict(program=Path(cmd[0]).name, operation=next((x for x in cmd if x in
                ('graphql', 'worktree', 'merge-base', 'show', 'rev-parse', 'api')), 'other'),
                code=exc.returncode, category=category)


def refresh(home, directory, repo, call, now=None, force=False):
    now = int(time.time() if now is None else now)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        status = read(directory / 'status.json')
        if not force and now < status.get('next_at', 0):
            return
        try:
            snapshot = reconcile(home, repo, call, read(directory / 'snapshot.json'), now, directory)
            atomic(directory / 'snapshot.json', snapshot)
        except Exception as exc:
            failures = status.get('failures', 0) + 1
            atomic(directory / 'status.json', dict(at=now, failures=failures, error=type(exc).__name__,
                                                   context=error_context(exc),
                                                   next_at=now + min(3600, 60 * 2 ** min(failures - 1, 6))))
            raise
        atomic(directory / 'status.json', dict(at=now, failures=0, next_at=now + INTERVAL))
        return snapshot


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    if len(sys.argv) > 1 and sys.argv[1] == 'review':
        parser.add_argument('review')
        parser.add_argument('number', type=int)
        parser.add_argument('key')
        parser.add_argument('--next', required=True)
        parser.add_argument('--evidence', required=True)
        parser.add_argument('--hours', required=True, type=int)
        parser.add_argument('--closure', choices=['verified', 'intentional'])
        args = parser.parse_args()
        directory = Path(__file__).resolve().parent.parent / 'backlog'
        record_review(directory, args.number, args.key, args.next, args.evidence, args.hours, closure=args.closure)
        raise SystemExit(0)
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
