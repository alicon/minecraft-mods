"""Reconcile calibrated live observer findings into one GitHub issue per kind."""

import argparse
from collections import defaultdict
from contextlib import closing
import json
from pathlib import Path
import re
import sqlite3
import sys
from urllib.error import HTTPError

from calibrate_observer import ALERT_SCORE, CASES_PER_CLASS, FALSE_POSITIVE_LIMIT
from convergence_filing import github_client
from file_violations import Github, filing_lock
from fixtures import read_json, write_json
from kb import DEFAULT_QA_HOME, KNOWLEDGE_DATABASE
from observer import TASTE, prompt_digest, record_queued_frame


LABEL = 'wtf'
SECTION_OPEN = '<!-- mushroom-observer-examples:start -->'
SECTION_CLOSE = '<!-- mushroom-observer-examples:end -->'
KIND = re.compile(r'(?:other:)?[a-z][a-z0-9-]{0,35}\Z')


def calibrated(qa_home):
    receipt_path = (qa_home / KNOWLEDGE_DATABASE).parent / 'observer-calibration.json'
    if not receipt_path.is_file():
        return False
    receipt = read_json(receipt_path)
    return (receipt.get('passed') is True and receipt.get('prompt_sha256') == prompt_digest(TASTE.read_text())
            and receipt.get('known_good') == receipt.get('known_bad') == CASES_PER_CLASS
            and receipt.get('alert_score') == ALERT_SCORE
            and type(receipt.get('false_positives')) is int
            and 0 <= receipt['false_positives'] / CASES_PER_CLASS < FALSE_POSITIVE_LIMIT)


def active_findings(qa_home):
    if not calibrated(qa_home):
        return {}
    database = qa_home / KNOWLEDGE_DATABASE
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        rows = db.execute("""WITH findings AS (
            SELECT *, COUNT(*) OVER (PARTITION BY kind) AS count,
                   ROW_NUMBER() OVER (PARTITION BY kind ORDER BY observed_at DESC, id DESC) AS example
            FROM wtf WHERE purpose = 'live' AND score >= ?
        )
        SELECT id, kind, score, what, revision, tick, screenshot, count FROM findings
        WHERE example <= 5 ORDER BY kind, example""", (ALERT_SCORE,))
        grouped = defaultdict(list)
        for row in rows:
            if KIND.fullmatch(row['kind']):
                grouped[row['kind']].append(dict(row))
    return dict(grouped)


def inline(value):
    return '`' + str(value).replace('`', '').replace('\r', ' ').replace('\n', ' ') + '`'


def location(qa_home, screenshot):
    relative = Path(screenshot).resolve()
    try:
        relative = relative.relative_to(qa_home.resolve())
    except ValueError:
        return 'Native screenshot path is available in the local verdict record.'
    if 'held-out' in relative.parts:
        return 'Held-out screenshot is available to the operator.'
    return 'Screenshot ' + inline(relative.as_posix())


def evidence_body(qa_home, rows):
    lines = [SECTION_OPEN, f'**Total observations at score {ALERT_SCORE} or higher** {rows[0]["count"]}', '',
             '**Recent native examples**', '']
    for row in rows:
        lines.append(f'- Score {row["score"]}, revision {inline(row["revision"][:12])}, tick {row["tick"]}. '
                     f'{inline(row["what"])} {location(qa_home, row["screenshot"])}')
    return '\n'.join([*lines, SECTION_CLOSE])


def replaced_section(body, section):
    if SECTION_OPEN not in body and SECTION_CLOSE not in body:
        return body.rstrip() + '\n\n' + section if body.strip() else section
    before, opening, rest = body.partition(SECTION_OPEN)
    _, closing, after = rest.partition(SECTION_CLOSE)
    if not opening or not closing or SECTION_OPEN in rest or SECTION_CLOSE in after:
        raise ValueError('The existing observer evidence section has inconsistent markers')
    return before + section + after


def publish(github, qa_home, groups, receipt_path):
    if not groups:
        return []
    github.ensure_label()
    issues = list(github.issues(labeled=False))
    registry = read_json(receipt_path) if receipt_path.exists() else {}
    filed = registry.setdefault(github.repository, {})
    results = []
    for kind, rows in groups.items():
        title = f'WTF: {kind}'
        section = evidence_body(qa_home, rows)
        number = filed.get(kind)
        matches = [issue for issue in issues if issue['title'] == title]
        if len(matches) > 1:
            raise ValueError(f'More than one existing issue uses {title}')
        issue = github.request('GET', f'/issues/{number}') if number else next(iter(matches), None)
        if issue:
            if issue.get('title') != title or issue.get('state_reason') == 'duplicate':
                raise ValueError(f'Issue #{issue["number"]} no longer identifies {title}')
            old = issue.get('body') or ''
            body = replaced_section(old, section)
            labels = [label['name'] if isinstance(label, dict) else label for label in issue.get('labels', ())]
            if github.label not in labels:
                github.request('POST', f'/issues/{issue["number"]}/labels', {'labels': [github.label]})
            action = 'unchanged'
            if body != old:
                github.request('PATCH', f'/issues/{issue["number"]}', {'body': body})
                action = 'updated'
        else:
            if kind in filed:
                raise ValueError(f'GitHub has yet to confirm the earlier filing for {title}')
            filed[kind] = None
            write_json(receipt_path, registry)
            try:
                issue = github.request('POST', '/issues',
                                       {'title': title, 'body': section, 'labels': [github.label]})
            except HTTPError as error:
                if 400 <= error.code < 500 and error.code != 408:
                    del filed[kind]
                    write_json(receipt_path, registry)
                raise
            action = 'created'
        filed[kind] = issue['number']
        write_json(receipt_path, registry)
        results.append((action, issue['number']))
    return results


def publish_active(qa_home, repo='alicon/minecraft-mods'):
    state = qa_home / 'knowledge' / 'observer-routing.json'
    with filing_lock(state.with_suffix('.lock')):
        for pending in (state.parent / 'observer-frames').glob('*/*.pending-verdict.json'):
            record_queued_frame(qa_home, pending, finished_only=True)
        groups = active_findings(qa_home)
        if not groups:
            return []
        authenticated = github_client(qa_home)
        github = Github(repo, authenticated.token, label=LABEL, label_description='Live sanity observer finding')
        return publish(github, qa_home, groups, state)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    parser.add_argument('--repo', default='alicon/minecraft-mods')
    parser.add_argument('--apply', action='store_true')
    options = parser.parse_args()
    qa_home = options.qa_home.resolve()
    try:
        if not re.fullmatch(r'[\w.-]+/[\w.-]+', options.repo):
            raise ValueError('Invalid repository')
        if not options.apply:
            groups = active_findings(qa_home)
            print(json.dumps({kind: rows[0]['count'] for kind, rows in groups.items()}, indent=2))
            return 0
        for action, number in publish_active(qa_home, options.repo):
            print(f'{action} #{number}')
    except (OSError, ValueError, sqlite3.Error) as error:
        print(f'Observer routing stopped. {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
