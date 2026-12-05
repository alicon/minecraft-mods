#!/usr/bin/env python3
"""File native Mushroom violations with a verified save and reproduction."""

import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from fixtures import read_json, write_json
from results import normalize_category, violation_events


LABEL = 'mushroom-bug'
DEFAULT_LOCK = Path.home() / 'Library/Application Support/MushroomQA/mushroom-violation-filing.lock'
RECEIPTS = DEFAULT_LOCK.with_suffix('.json')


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
        if not re.fullmatch(r'M[1-7]-[a-z]+', invariant) or not isinstance(snapshot, str):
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
        elif item['evidence_marker'] not in (issue.get('body') or ''):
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


def main():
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
        token = os.environ.get('GH_TOKEN') or os.environ.get('GITHUB_TOKEN')
        if not token:
            raise ValueError('Set GH_TOKEN or GITHUB_TOKEN to file issues')
        with filing_lock(DEFAULT_LOCK):
            for action, number in reconcile(Github(args.repo, token), items, RECEIPTS):
                print(f'{action} #{number}')
    except (OSError, ValueError) as error:
        print(f'Mushroom filing: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
