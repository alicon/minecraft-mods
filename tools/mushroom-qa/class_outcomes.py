"""Public class filing and measurement on the existing incident worker cadence."""
import base64
import hashlib
from pathlib import Path
import re
from urllib.error import HTTPError

from incidents import read_packet
from steward import GitHub, REPO, stamp
from supervisor import write_json
from visual_review import (REVIEW_PROTOCOL, SHA, SLUG, WINDOW, measurement_claim, opportunity,
                           public_trial, validate, validate_measurement)

API = f'/repos/{REPO}'
REF = 'qa/visual-class-proofs'
SAMPLE = 3
COMMENT = re.compile(r'https://github\.com/alicon/minecraft-mods/issues/([1-9][0-9]*)#issuecomment-[0-9]+')


def public_comment(url, issue):
    match = COMMENT.fullmatch(url) if isinstance(url, str) else None
    return bool(match and type(issue) is int and match[1] == str(issue))


def review_thread(worker):
    # Only workers predating rotation lack a per-publication thread.
    path = worker / 'review-issue.json'
    return read_packet(path).get('issue') if path.exists() else 553


def pages(github, route):
    for page in range(1, 101):
        separator = '&' if '?' in route else '?'
        rows = github.call(f'{API}/{route}{separator}per_page=100&page={page}')
        yield from rows
        if len(rows) < 100:
            return
    raise ValueError('GitHub listing exceeded its pagination limit')


def frame_proofs(home, item):
    rows = {}
    for event in item['history']:
        trial = (home / event['report']).parent
        path = trial / 'visual-review.json'
        if (not public_trial(home / 'bench/runs', trial) or path.is_symlink()
                or trial.name != event['run'] or path != home / event['report']):
            continue
        try:
            review = validate(read_packet(path), trial)
            if review['class'] != item['scenario']:
                continue
            frame = trial / 'progress-screenshots' / review['evidence_frames'][0]
            with frame.open('rb') as source:
                pixels = source.read(2_000_001)
            if pixels.startswith(b'\x89PNG\r\n\x1a\n') and len(pixels) <= 2_000_000:
                rows[trial.name] = (trial, frame.name, pixels, event['at'])
        except (OSError, ValueError):
            continue
    last = max((row[3] for row in rows.values()), default=0)
    return sorted((row for row in rows.values() if last - WINDOW <= row[3] <= last), key=lambda row: row[3])


def publish_frames(github, slug, proofs):
    # Use an evidence-only ref. URLs point to an immutable commit and need no Multiverse credentials.
    try:
        parent = github.call(f'{API}/git/ref/heads/{REF}')['object']['sha']
    except HTTPError as error:
        if error.code != 404:
            raise
        parent = None
    entries = []
    for trial, frame, pixels, _ in proofs:
        name = f'{slug}/{trial.name}-{frame}'
        blob = github.call(f'{API}/git/blobs', {'content': base64.b64encode(pixels).decode(), 'encoding': 'base64'})
        entries.append({'path': name, 'mode': '100644', 'type': 'blob', 'sha': blob['sha']})
    tree = {'tree': entries}
    if parent:
        tree['base_tree'] = github.call(f'{API}/git/commits/{parent}')['tree']['sha']
    root = github.call(f'{API}/git/trees', tree)['sha']
    commit = parent
    if root != tree.get('base_tree'):
        commit = github.call(f'{API}/git/commits', {'tree': root, 'parents': [parent] if parent else [],
                                                    'message': f'Public frame proofs for {slug}'})['sha']
        ref = f'refs/heads/{REF}'
        if parent:
            github.call(f'{API}/git/{ref}', {'sha': commit, 'force': False}, 'PATCH')
        else:
            github.call(f'{API}/git/refs', {'ref': ref, 'sha': commit})
    return [f'https://raw.githubusercontent.com/{REPO}/{commit}/{row["path"]}' for row in entries]


def file_class(github, item, author, proofs):
    slug = item['scenario']
    marker = f'<!-- mushroom-visual-class:{slug} -->'
    # Direct listing recovers an already accepted create even before search indexing catches up.
    for issue in pages(github, f'issues?state=all&creator={author}&sort=created&direction=desc'):
        if 'pull_request' not in issue and (issue.get('body') or '').startswith(marker):
            return issue
    if len(proofs) < SAMPLE:
        return None
    chosen = proofs[-SAMPLE:]
    urls = publish_frames(github, slug, chosen)
    images = '\n'.join(f'- {trial.name} · {trial.parents[3].name}\n\n  ![Native frame]({url})'
                       for (trial, _, _, _), url in zip(chosen, urls))
    body = (f'{marker}\nPart of #191 and #553. Filed by Codex for {author}.\n\n'
            f'**{len(proofs)} distinct public trial occurrences with retained frame evidence within 24 hours.**\n\n'
            f'{images}\n\nIn the fix PR body, reference this issue and include '
            f'`<!-- mushroom-visual-fix:{slug} -->` on its own line. The incident worker will compare '
            'public trials with the same stage and launch conditions after a verified Mac Java pin includes the fix.')
    return github.call(f'{API}/issues', {'title': f'Visual QA · {slug}', 'body': body})


def cohort(home, anchor, revision, *, lower=0, upper=float('inf'), newest=False, prefer_before=None):
    """Select trials independently of their visual judgments and gameplay verdict."""
    runs = home / 'bench/runs'
    rows = []
    for trial in (runs / revision / anchor['rung']).glob('*/*/expedition-survival.*'):
        row = opportunity(runs, trial)
        if (row and row['context'] == anchor['context']
                and lower <= row['started'] <= row['at'] <= upper):
            rows.append(row)
    ordered = sorted(rows, key=lambda row: (row['at'], row['trial']), reverse=newest)
    if prefer_before is not None:
        ordered.sort(key=lambda row: row['at'] > prefer_before)
    chosen = {}
    for row in ordered:
        chosen.setdefault(row['seed'], row)
        if len(chosen) == SAMPLE:
            break
    return list(chosen.values())


# A busy visual class can have hundreds of unrelated comments and referenced
# PRs. Read the merge and marker together so a slow issue cannot monopolize the worker.
FIX_QUERY = """
query VisualFixes($owner: String!, $repo: String!, $issue: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    issue(number: $issue) {
      timelineItems(first: 100, after: $cursor, itemTypes: [CROSS_REFERENCED_EVENT]) {
        pageInfo { hasNextPage endCursor }
        nodes {
          ... on CrossReferencedEvent {
            source {
              ... on PullRequest {
                number repository { nameWithOwner } baseRefName mergedAt mergeCommit { oid } body
              }
            }
          }
        }
      }
    }
  }
}
"""


def linked_fix(github, issue, slug):
    marker = f'<!-- mushroom-visual-fix:{slug} -->'
    owner, repo = REPO.split('/')
    cursor = latest = None
    for _ in range(100):
        variables = dict(owner=owner, repo=repo, issue=issue, cursor=cursor)
        result = github.call('/graphql', {'query': FIX_QUERY, 'variables': variables})
        # A partial timeline could point to the wrong fix. Leave the measurement due for retry.
        record = ((result.get('data') or {}).get('repository') or {}).get('issue') or {}
        timeline = record.get('timelineItems') or {}
        if result.get('errors') or not timeline.get('pageInfo') or not isinstance(timeline.get('nodes'), list):
            raise ValueError('Incomplete visual fix query')
        for event in timeline['nodes']:
            if not event:
                raise ValueError('Incomplete visual fix reference')
            pr = event.get('source') or {}
            merge = (pr.get('mergeCommit') or {}).get('oid')
            if ((pr.get('repository') or {}).get('nameWithOwner') == REPO
                    and pr.get('baseRefName') == 'main' and pr.get('mergedAt')
                    and marker in (pr.get('body') or '').splitlines() and re.fullmatch(SHA, merge or '')
                    and (not latest or pr['mergedAt'] > latest['merged_at'])):
                latest = dict(number=pr['number'], merged_at=pr['mergedAt'], merge_commit_sha=merge)
        info = timeline['pageInfo']
        if not info['hasNextPage']:
            return latest
        if not info['endCursor'] or info['endCursor'] == cursor:
            raise ValueError('Incomplete visual fix pagination')
        cursor = info['endCursor']
    raise ValueError('GitHub cross-references exceeded the pagination limit')


def verified_pin(github, home, fix):
    pin = read_packet(home / 'releases/production-mac-java.json')
    live = read_packet(home / 'dads-beast/pool-config.json').get('fleet_campaign_rollout', {}).get('mac', {})
    revision, at = pin.get('revision', ''), stamp(pin.get('at'))
    native = pin.get('native') or {}
    if (not re.fullmatch(SHA, revision) or not at or at < stamp(fix['merged_at'])
            or live.get('exact_revision') != revision or not live.get('enabled') or live != pin.get('pin')
            or native.get('verified') is not True or not native.get('run')):
        return None
    comparison = github.call(f'{API}/compare/{fix["merge_commit_sha"]}...{revision}')
    if comparison.get('status') not in {'identical', 'ahead'}:
        return None
    return {'revision': revision, 'at': at, 'native_run': native['run'], 'fix': fix['merge_commit_sha'],
            'pr': fix['number']}


def outcomes(home, request, rows, previous=()):
    # A public receipt already verified against native frames survives evidence retention.
    reviewed = {row['run']: row for row in previous}
    for row in rows:
        trial = Path(row['trial'])
        if trial.name in reviewed:
            continue
        claim = measurement_claim(request, trial)
        worker = home / 'tight-loop/workers' / claim
        url = read_packet(worker / 'receipt.json').get('result', '')
        issue = review_thread(worker)
        if not public_comment(url, issue) or opportunity(home / 'bench/runs', trial) != row:
            continue
        try:
            review = validate_measurement(read_packet(worker / 'measurement.json'), trial, request['slug'])
        except ValueError:
            continue
        reviewed[trial.name] = {'run': trial.name, 'outcome': review['outcome'], 'url': url, 'thread': issue,
                                'frames': review['evidence_frames']}
    return list(reviewed.values())


def occurrence_bounds(reviews):
    confirmed = sum(row['outcome'] == 'present' for row in reviews)
    return confirmed, confirmed + sum(row['outcome'] == 'unclear' for row in reviews)


def visual_disposition(before, after):
    if len(before) != SAMPLE or len(after) != SAMPLE:
        return None
    old_low, old_high = occurrence_bounds(before)
    new_low, new_high = occurrence_bounds(after)
    if old_low == 0:
        return None
    if new_high < old_low:
        return 'closed'
    if new_low >= old_high:
        return 'open'
    return None


def publish_result(github, case, batch, author):
    before, after = batch['before'], batch['after']
    state = visual_disposition(before, after)
    if state is None:
        return None

    def count(reviews):
        low, high = occurrence_bounds(reviews)
        return f'{low}/{SAMPLE}' if low == high else f'{low}–{high}/{SAMPLE}'

    issue = case['issue']
    marker = f'<!-- mushroom-visual-outcome:{batch["id"]} -->'
    if not any((comment.get('body') or '').startswith(marker) and comment['user']['login'] == author
               for comment in pages(github, f'issues/{issue}/comments')):
        pin = batch['pin']
        lines = [f'{marker}\nCodex for {author} measured {case["slug"]} on {case["anchor"]["rung"]}.',
                 f'Baseline {case["anchor"]["revision"]} had **{count(before)}** occurrences. '
                 f'Qualified Mac build {pin["revision"]} after #{pin["pr"]} had **{count(after)}**. '
                 f'Mac native pin smoke {pin["native_run"]}.',
                 'The observed rate fell.' if state == 'closed' else 'The observed rate held or rose. Recheck the rule and the remaining frame evidence.']
        if any(row['outcome'] == 'unclear' for row in before + after):
            lines.append('The ranges include every possible outcome for unclear frames. Each gives the same direction.')
        if case.get('baseline_after_merge'):
            lines.append(f'{case["baseline_after_merge"]} baseline starts ran after merge using the exact pre-fix revision.')
        lines.extend(f'- {arm} {row["run"]} · {row["outcome"]} · [public frame review]({row["url"]})'
                     for arm, rows in (('Baseline', before), ('Live', after)) for row in rows)
        github.call(f'{API}/issues/{issue}/comments', {'body': '\n\n'.join(lines)})
    if github.call(f'{API}/issues/{issue}')['state'] != state:
        github.call(f'{API}/issues/{issue}', {'state': state, 'state_reason': 'completed' if state == 'closed' else 'reopened'}, 'PATCH')
    return state


def collect_after(home, path, case, pin, previous_finish, now):
    def collection_key(verified):
        lower = max(verified['at'], previous_finish)
        return hashlib.sha256(f'{path.stem}|{verified["revision"]}|{verified["fix"]}|{lower}'.encode()).hexdigest()[:24]

    collections = case.setdefault('collecting', {})
    current = collection_key(pin)
    collections.setdefault(current, {'pin': pin, 'trials': []})
    best = current
    # A newer ship can land before the first replay of an already qualified build finishes.
    # Keep each build's trials together and use the collection furthest along.
    for identity, collection in collections.items():
        verified = collection['pin']
        if verified['fix'] != pin['fix'] or identity != collection_key(verified):
            continue
        selected = {row['seed']: row for row in collection['trials']}
        if len(selected) < SAMPLE:
            lower = max(verified['at'], previous_finish)
            for row in cohort(home, case['anchor'], verified['revision'], lower=lower, upper=now):
                selected.setdefault(row['seed'], row)
                if len(selected) == SAMPLE:
                    break
        collection['trials'] = list(selected.values())
        if len(selected) > len(collections[best]['trials']):
            best = identity
    return best, collections[best]


def request_replay(case, side, revision, since, trials, now):
    """Ask native replay to fill missing public starts. Only cohort() accepts evidence."""
    anchor = case['anchor']
    used = {row['seed'] for row in trials}
    if side == 'after':
        # Match the frozen baseline in preference to generating any new worlds.
        seeds = [row['seed'] for row in case['baseline'] if row['seed'] not in used]
    elif anchor['context']['mode'] == 'restore':
        # The native worker selects distinct saved worlds from public practice.
        # A generated seed alone cannot reproduce a prepared checkpoint.
        seeds = []
    else:
        seeds = []
        for index in range(1, SAMPLE + 1):
            key = f'public:{case["issue"]}:{revision}:{index}'
            seed = str(int.from_bytes(hashlib.sha256(key.encode()).digest()[:8], 'big', signed=True))
            if seed not in used and seed not in seeds:
                seeds.append(seed)
    case['replay'] = {'side': side, 'revision': revision, 'since': since, 'requested': now,
                      'seeds': seeds[:SAMPLE - len(used)]}


def advance(github, home, path, case, author, now):
    case.pop('replay', None)
    if not case.get('anchor'):
        return
    fix = linked_fix(github, case['issue'], case['slug'])
    anchor = case['anchor']
    baseline = case.get('baseline', [])
    if len(baseline) < SAMPLE:
        cutoff = stamp(fix['merged_at']) if fix else None
        # Replay the observed pre-fix source when the fix shipped before three
        # comparable starts ran. Prefer the historical captures when present.
        upper = now if cutoff is None or anchor['at'] <= cutoff else cutoff
        baseline = cohort(home, anchor, anchor['revision'], lower=anchor['at'] - WINDOW,
                          upper=upper, newest=True, prefer_before=cutoff)
        if len(baseline) == SAMPLE:
            case['baseline'] = baseline
            if cutoff is not None:
                case['baseline_after_merge'] = sum(row['at'] > cutoff for row in baseline)
    batches = case.setdefault('batches', [])
    previous = batches[-1] if batches else {}
    if case.get('request', {}).get('protocol') != REVIEW_PROTOCOL:
        case['baseline_reviews'] = [row for row in case.get('baseline_reviews', ()) if row['outcome'] != 'unclear']
        after = [row for row in previous.get('after', ()) if row['outcome'] != 'unclear']
        if previous.get('disposition') == 'inconclusive':
            # Better evidence reopens the same comparison once. Keep the original observations.
            identity = hashlib.sha256(f'{previous["id"]}|{REVIEW_PROTOCOL}'.encode()).hexdigest()[:24]
            batches.append({'id': identity, 'pin': previous['pin'], 'trials': previous['trials'], 'after': after})
        elif previous and not previous.get('finished'):
            previous['after'] = after
    request = {'slug': case['slug'], 'rule': case['rule'], 'id': path.stem,
               'protocol': REVIEW_PROTOCOL, 'reference_trial': anchor['trial']}
    case['request'] = dict(request, trials=[row['trial'] for row in case.get('baseline', [])])
    case['status'] = 'waiting for comparable baseline'
    if len(baseline) < SAMPLE:
        if cutoff is not None and anchor['at'] <= cutoff:
            request_replay(case, 'before', anchor['revision'], anchor['at'] - WINDOW, baseline, now)
        return
    case['baseline_reviews'] = outcomes(home, request, baseline, case.get('baseline_reviews', ()))
    case['status'] = 'waiting for linked merged fix'
    if not fix:
        return
    case['status'] = 'waiting for verified live pin'
    pin = verified_pin(github, home, fix)
    previous = batches[-1] if batches else {}
    can_reassess = (previous.get('disposition') == 'inconclusive'
                    and previous['pin']['fix'] == fix['merge_commit_sha']
                    and visual_disposition(previous['before'], previous['after']))
    pending = previous if previous and (not previous.get('finished') or can_reassess) else None
    if pending:
        # A frozen cohort remains attributable even if production advances while reviews run.
        batch = pending
    else:
        if not pin:
            return
        case['verified_pin'] = pin
        case['status'] = 'waiting for comparable live opportunities'
        if previous.get('pin', {}).get('fix') == pin['fix'] and now < previous['finished'] + WINDOW:
            case['status'] = ('inconclusive frame evidence' if previous.get('disposition') == 'inconclusive'
                              else 'measured; surveillance due after 24 hours')
            return
        identity, collection = collect_after(home, path, case, pin, previous.get('finished', 0), now)
        trials = collection['trials']
        case['available_live_opportunities'] = len(trials)
        if len(trials) < SAMPLE:
            verified = collection['pin']
            request_replay(case, 'after', verified['revision'], max(verified['at'], previous.get('finished', 0)),
                           trials, now)
            case['request']['trials'].extend(row['trial'] for row in trials)
            collection['after'] = outcomes(home, request, trials, collection.get('after', ()))
            return
        batch = {'id': identity, **case['collecting'].pop(identity)}
        batches.append(batch)
    case['request']['trials'].extend(row['trial'] for row in batch['trials'])
    batch['before'] = case['baseline_reviews']
    batch['after'] = outcomes(home, request, batch['trials'], batch.get('after', ()))
    case['status'] = 'waiting for explicit frame reviews'
    # Persist the observations before making any issue state change.
    write_json(path, case)
    state = publish_result(github, case, batch, author)
    if state:
        batch.update(finished=now, disposition=state)
        case['status'] = f'measured; issue {state}'
    elif len(batch['before']) == len(batch['after']) == SAMPLE:
        batch.update(finished=now, disposition='inconclusive')
        case['status'] = 'inconclusive frame evidence'


def step(home, incidents, now, *, github_factory=GitHub):
    """Process one due class under the incident worker lock."""
    folder = home / 'meta-supervisor/visual-classes'
    items = {item['scenario']: item for item in incidents.values()
             if item.get('scope') == 'visual' and re.fullmatch(SLUG, item['scenario'])}
    paths = {path.stem: path for path in folder.glob('*.json') if re.fullmatch(SLUG, path.stem)}
    paths.update({slug: folder / f'{slug}.json' for slug in items if slug not in paths})
    due = sorted((read_packet(path).get('check_after', 0), slug, path) for slug, path in paths.items())
    if not due or due[0][0] > now:
        return
    _, slug, path = due[0]
    folder.mkdir(parents=True, exist_ok=True)
    case = read_packet(path) or {'slug': slug}
    case['check_after'] = now + 300
    try:
        proofs = frame_proofs(home, items[slug]) if slug in items else []
        if not case.get('issue') and len(proofs) < SAMPLE:
            return
        github = github_factory(home)
        author = github.call('/user')['login']
        if not case.get('issue'):
            issue = file_class(github, items[slug], author, proofs)
            case['issue'] = issue['number']
            case['filed_proofs'] = [trial.name for trial, _, _, _ in proofs[-SAMPLE:]]
            write_json(path, case)
        if not case.get('anchor'):
            for trial, _, _, _ in reversed(proofs):
                anchor = opportunity(home / 'bench/runs', trial)
                if anchor:
                    case.update(anchor=anchor, rule=validate(read_packet(trial / 'visual-review.json'), trial)['rule'])
                    break
        case['status'] = 'waiting for a qualifying public baseline trial'
        advance(github, home, path, case, author, now)
        case.pop('error', None)
    except (OSError, ValueError, KeyError, StopIteration) as error:
        case['error'] = f'GitHub HTTP {error.code}' if isinstance(error, HTTPError) else type(error).__name__
    finally:
        write_json(path, case)
