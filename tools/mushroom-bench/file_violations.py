#!/usr/bin/env python3
"""File native Mushroom violations with a verified save and reproduction."""

import argparse
from contextlib import contextmanager
import fcntl
import hashlib
from itertools import chain
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from fixtures import read_json, write_json
from results import normalize_category, read_log, violation_events


LABEL = 'mushroom-bug'
DEFAULT_LOCK = Path.home() / 'Library/Application Support/MushroomQA/mushroom-violation-filing.lock'
RECEIPTS = DEFAULT_LOCK.with_suffix('.json')
SWEEP_STATE = DEFAULT_LOCK.with_name('mushroom-violation-sweep.json')
RUNS = DEFAULT_LOCK.parent / 'bench/runs'
# Creative (Noelle) lane: bench/creative/<revision>/<scenario>/<seed>/<run>, one level shallower than runs.
CREATIVE = DEFAULT_LOCK.parent / 'bench/creative'
GH_BINARY = Path.home() / 'Documents/Codex/2026-11-24/yo/work/github-cli/gh_2.105.0_macOS_arm64/bin/gh'
# Keep recurring issues readable and under GitHub's body limit; later sightings only count as unchanged.
EVIDENCE_CAP = 20


class Github:
    def __init__(self, repository, token, *, label=LABEL, label_color='d73a4a',
                 label_description='Observed Mushroom invariant violation'):
        self.repository = repository
        self.token = token
        self.label = label
        self.label_color = label_color
        self.label_description = label_description

    def request(self, method, path, body=None):
        url = 'https://api.github.com/repos/' + self.repository + path
        request = Request(url, method=method, data=json.dumps(body).encode() if body is not None else None,
                          headers={'Accept': 'application/vnd.github+json', 'Authorization': 'Bearer ' + self.token,
                                   'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json'})
        with urlopen(request, timeout=20) as response:
            return json.load(response)

    def issues(self, *, labeled=True):
        labels = f'&labels={self.label}' if labeled else ''
        for page in range(1, 101):
            batch = self.request('GET', f'/issues?state=all{labels}&per_page=100&page={page}')
            yield from (issue for issue in batch
                        if 'pull_request' not in issue and issue.get('state_reason') != 'duplicate')
            if len(batch) < 100:
                return
        raise ValueError('Search exceeded the issue page limit')

    def ensure_label(self):
        try:
            self.request('GET', '/labels/' + self.label)
        except HTTPError as error:
            if error.code != 404:
                raise
            try:
                self.request('POST', '/labels', {'name': self.label, 'color': self.label_color,
                                                  'description': self.label_description})
            except HTTPError as conflict:
                if conflict.code != 422:
                    raise
                self.request('GET', '/labels/' + self.label)


@contextmanager
def filing_lock(path, *, blocking=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + 15
    with path.open('a') as handle:
        while True:
            try:
                mode = fcntl.LOCK_EX if blocking else fcntl.LOCK_EX | fcntl.LOCK_NB
                fcntl.flock(handle, mode)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise TimeoutError(f'Another issue filing run still holds {path.name}')
                time.sleep(0.2)
        yield


def observations(report, fixture, revision):
    report = report.resolve()
    seen = set()
    for event in violation_events(report):
        invariant = event['id']
        snapshot = event.get('snapshot')
        if not re.fullmatch(r'M[1-9][0-9]*-[a-z-]+', invariant) or not isinstance(snapshot, str):
            continue
        resolved = (report / snapshot).resolve()
        if (not resolved.is_relative_to(report / 'violation-snapshots')
                or not (resolved / 'level.dat').is_file() or (resolved / 'session.lock').exists()):
            continue
        detail = normalize_category(event['detail'])
        identity = hashlib.sha256(f'{invariant}\n{detail}'.encode()).hexdigest()
        if identity in seen:
            continue
        seen.add(identity)
        fingerprint = hashlib.sha256(f'{identity}\n{revision}\n{fixture}\n{resolved}'.encode()).hexdigest()
        yield {
            'marker': f'<!-- mushroom-invariant:{identity} -->',
            'evidence_marker': f'<!-- mushroom-evidence:{fingerprint} -->',
            'title': f'Mushroom {invariant} · {detail}'[:240],
            'evidence': (
                f'- Revision `{revision}`\n'
                f'- Fixture `{fixture}`\n'
                f'- Report `{report}`\n'
                f'- Closed snapshot `{resolved}`\n'
                f'- Observation `{event["detail"]}`\n'
                f'- Tick `{event.get("tick", "unknown")}`'
            ),
        }

    yield from death_observations(report, fixture, revision, seen)


def death_observations(report, fixture, revision, seen=None):
    """Mushroom deaths (mushroom-deaths.jsonl) file as invariant M0-death; no save snapshot is needed."""
    seen = set() if seen is None else seen
    for line in read_log(report, 'mushroom-deaths.jsonl').splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        cause = event.get('cause') if isinstance(event, dict) else None
        if not isinstance(cause, str) or not cause.strip():
            continue
        detail = normalize_category(re.sub(r'^Mushroom\s+', '', cause.strip()))
        identity = hashlib.sha256(f'M0-death\n{detail}'.encode()).hexdigest()
        if identity in seen:
            continue
        seen.add(identity)
        fingerprint = hashlib.sha256(f'{identity}\n{revision}\n{fixture}\n{report}'.encode()).hexdigest()
        yield {
            'marker': f'<!-- mushroom-invariant:{identity} -->',
            'evidence_marker': f'<!-- mushroom-evidence:{fingerprint} -->',
            'title': f'Mushroom M0-death · {detail}'[:240],
            'evidence': (
                f'- Revision `{revision}`\n'
                f'- Fixture `{fixture}`\n'
                f'- Report `{report}`\n'
                f'- Cause `{cause}` ({event.get("source", "unknown")})\n'
                f'- Position `{event.get("dimension", "?")} {event.get("dog_pos", "?")}`\n'
                f'- Tick `{event.get("tick", "unknown")}`'
            ),
        }


def reconcile(github, items, receipt_path):
    if not items:
        return []
    github.ensure_label()
    existing = list(github.issues())
    filing_state = read_json(receipt_path) if receipt_path.exists() else {}
    filed = filing_state.setdefault(github.repository, {})
    receipts = []
    for item in items:
        marker = item['marker']
        number = filed.get(marker)
        if number is not None:
            issue = github.request('GET', f'/issues/{number}')
            if marker not in (issue.get('body') or '') or issue.get('state_reason') == 'duplicate':
                raise ValueError(f'Filing receipt #{number} no longer identifies {item["title"]}')
        else:
            issue = next((issue for issue in existing if marker in (issue.get('body') or '')), None)
        if issue is None:
            title_matches = [issue for issue in existing if issue['title'] == item['title']]
            if len(title_matches) > 1:
                raise ValueError(f'More than one issue uses title {item["title"]}')
            issue = title_matches[0] if title_matches else None
        evidence = item['evidence_marker'] + '\n' + item['evidence']
        if issue is None:
            if marker in filed:
                raise ValueError(f'GitHub has yet to confirm the earlier filing of {item["title"]}')
            # The label-filtered list can lag immediately after GitHub accepts a write.
            filed[marker] = None
            write_json(receipt_path, filing_state)
            try:
                receipt = github.request('POST', '/issues', {
                    'title': item['title'], 'body': marker + '\n\n' + evidence, 'labels': [github.label],
                })
            except HTTPError as error:
                if 400 <= error.code < 500 and error.code != 408:
                    del filed[marker]
                    write_json(receipt_path, filing_state)
                raise
            filed[marker] = receipt['number']
            write_json(receipt_path, filing_state)
            existing.append(receipt)
            receipts.append(('created', receipt['number']))
        elif (item['evidence_marker'] not in (issue.get('body') or '')
              and (issue.get('body') or '').count('<!-- mushroom-evidence:') < EVIDENCE_CAP):
            old = issue.get('body') or ''
            if item['marker'] not in old:
                old += '\n\n' + item['marker']
            issue['body'] = old + '\n\n' + evidence
            github.request('PATCH', f'/issues/{issue["number"]}', {'body': issue['body']})
            receipts.append(('updated', issue['number']))
        else:
            receipts.append(('unchanged', issue['number']))
        if issue is not None and filed.get(marker) != issue['number']:
            filed[marker] = issue['number']
            write_json(receipt_path, filing_state)
    return receipts


def github_token():
    token = os.environ.get('GH_TOKEN') or os.environ.get('GITHUB_TOKEN')
    if token:
        return token
    import subprocess
    gh = os.environ.get('MUSHROOM_GH') or (str(GH_BINARY) if GH_BINARY.is_file() else 'gh')
    try:
        return subprocess.run([gh, 'auth', 'token'], capture_output=True, text=True, check=True,
                              timeout=20).stdout.strip() or None
    except (OSError, subprocess.SubprocessError):
        return None


def finished_trials(runs, since):
    """Completed public reports, including worker exports nested under reports/, oldest first."""
    root = runs.resolve()
    private_parts = {'held-out', 'sealed'}
    if private_parts.intersection(root.parts):
        return []
    found = []
    reports = chain(runs.glob('*/*/*/*/*'), runs.glob('*/*/*/*/reports/*'))
    for trial in reports:
        revision = trial.relative_to(runs).parts[0]
        if not trial.is_dir() or not re.fullmatch(r'[0-9a-f]{40}', revision):
            continue
        report = trial.resolve()
        if not report.is_relative_to(root) or private_parts.intersection(report.parts):
            continue
        if read_log(report, 'status').strip() not in ('finished', 'failed'):
            continue
        logs = [trial / name for name in ('mushroom-violations.jsonl', 'mushroom-deaths.jsonl') if (trial / name).is_file()]
        if not logs:
            continue
        changed = max(path.stat().st_mtime for path in logs)
        if since <= changed:
            found.append((changed, trial))
    return [trial for _, trial in sorted(found)]


def sweep(runs, since, github, state_path=SWEEP_STATE, receipt_path=RECEIPTS, prefix=''):
    """File every finished trial once. State lists trials already filed, so reruns are cheap."""
    state = read_json(state_path) if state_path.exists() else {'done': []}
    done = set(state['done'])
    results = []
    for trial in finished_trials(runs, since):
        key = prefix + str(trial.relative_to(runs))
        if key in done:
            continue
        revision, _, fixture = trial.relative_to(runs).parts[:3]
        items = list(observations(trial, fixture, revision))
        results += reconcile(github, items, receipt_path)
        done.add(key)
        state['done'] = sorted(done)
        write_json(state_path, state)
    return results


def main():
    if '--sweep' in sys.argv[1:]:
        return sweep_main()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path)
    parser.add_argument('--fixture', required=True)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--repo', default='alicon/minecraft-mods')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    try:
        if not re.fullmatch(r'[0-9a-f]{40}', args.revision):
            raise ValueError('Pass the full observed revision SHA')
        if not re.fullmatch(r'[\w./-]+', args.fixture) or not re.fullmatch(r'[\w.-]+/[\w.-]+', args.repo):
            raise ValueError('Invalid fixture or repository')
        items = list(observations(args.report.resolve(), args.fixture, args.revision))
        if not args.apply:
            print(json.dumps(items, indent=2))
            return 0
        token = github_token()
        if not token:
            raise ValueError('Set GH_TOKEN or GITHUB_TOKEN to file issues')
        with filing_lock(DEFAULT_LOCK):
            for action, number in reconcile(Github(args.repo, token), items, RECEIPTS):
                print(f'{action} #{number}')
    except (OSError, ValueError) as error:
        print(f'Mushroom filing: {error}', file=sys.stderr)
        return 1
    return 0


def sweep_main():
    parser = argparse.ArgumentParser(description='File violations and deaths from every finished bench trial.')
    parser.add_argument('--sweep', action='store_true', required=True)
    parser.add_argument('--runs', type=Path, default=RUNS)
    parser.add_argument('--since', default='2026-12-04', help='ISO date; older trials are ignored')
    parser.add_argument('--repo', default='alicon/minecraft-mods')
    args = parser.parse_args()
    try:
        from datetime import datetime
        since = datetime.fromisoformat(args.since).timestamp()
        token = github_token()
        if not token:
            raise ValueError('No GitHub token (GH_TOKEN, GITHUB_TOKEN or gh auth token)')
        with filing_lock(DEFAULT_LOCK):
            github = Github(args.repo, token)
            results = sweep(args.runs, since, github)
            if args.runs == RUNS and CREATIVE.is_dir():
                results += sweep(CREATIVE, since, github, prefix='creative/')
            for action, number in results:
                if action != 'unchanged':
                    print(f'{action} #{number}')
    except (OSError, ValueError, TimeoutError) as error:
        print(f'Mushroom filing sweep: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
