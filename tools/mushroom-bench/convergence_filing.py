"""Publish a completed convergence review and record its structural bets."""

from datetime import datetime, timezone
from hashlib import sha256
import os
import shutil
import subprocess
from urllib.error import HTTPError

import bet_queue

from file_violations import Github, filing_lock, reconcile
from fixtures import read_json, write_json
from kb import KNOWLEDGE_DATABASE, record_structural_bet
from plateau import LAST_REVIEW, REQUEST, finish_review


EPIC = 191
REPOSITORY = 'alicon/minecraft-mods'
LABEL = 'structural-bet'


def github_client(qa_home):
    token = os.environ.get('GH_TOKEN') or os.environ.get('GITHUB_TOKEN')
    if not token:
        gh = shutil.which('gh') or qa_home / 'hourly-review/gh'
        try:
            auth = subprocess.run([gh, 'auth', 'token', '--hostname', 'github.com'],
                                  capture_output=True, text=True, check=True, timeout=15)
        except (OSError, subprocess.SubprocessError) as error:
            raise ValueError('Authenticate GitHub before publishing the convergence review') from error
        token = auth.stdout.strip()
    if not token:
        raise ValueError('GitHub did not provide a token for convergence publication')
    return Github(REPOSITORY, token, label=LABEL, label_color='5319e7',
                  label_description='A measured structural experiment from convergence review')


def issue_item(bet, request_id):
    identity = sha256(' '.join(bet['hypothesis'].lower().split()).encode()).hexdigest()
    if 'lens' in bet:
        _, identity = bet_queue.proposal_key(bet)
    marker = f'<!-- mushroom-structural-bet:{identity} -->'
    target = f'Segment `{bet["segment"]}`'
    if bet['category']:
        target += f' and failure category `{bet["category"]}`'
    body = (f'Part of epic #191 and the convergence review in #198. Request `{request_id}`.\n\n'
            f'**Owner** Sol\n\n**Hypothesis** {bet["hypothesis"]}\n\n'
            f'**Benchmark experiment** {target}. {bet["experiment"]}\n\n'
            f'**Expected change** {bet["expected_change"]}\n\n'
            f'**Success** {bet["success"]}\n\n**Refuted when** {bet["refuted"]}\n\n'
            'Use the exact #194 gate on the candidate before promoting this change.')
    if 'lens' in bet:
        body += (f'\n\n**Lens** {bet["lens"]} · {bet["novelty"]}\n\n'
                 f'**Target** {bet["target"]}\n\n**Mechanism** {bet["mechanism"]}')
        if lineage := bet.get('lineage_issue'):
            body += f'\n\n**Lineage** #{lineage}'
    fingerprint = sha256(body.encode()).hexdigest()
    return {'marker': marker, 'evidence_marker': f'<!-- mushroom-bet-proof:{fingerprint} -->',
            'title': f'Structural bet · {bet["title"]} [{identity[:8]}]', 'evidence': body}


def comment_with_marker(github, marker, issue=EPIC):
    for page in range(1, 101):
        batch = github.request('GET', f'/issues/{issue}/comments?per_page=100&page={page}')
        for comment in batch:
            if marker in (comment.get('body') or ''):
                return comment
        if len(batch) < 100:
            return None
    raise ValueError('Search exceeded the epic comment page limit')


def post_memo(github, root, request_id, body, *, marker_namespace='mushroom-convergence', issue=EPIC):
    marker = f'<!-- {marker_namespace}:{request_id} -->'
    checkpoint = root / 'memo-publication.json'
    if checkpoint.is_file():
        receipt = read_json(checkpoint)
        if receipt.get('id'):
            comment = github.request('GET', f'/issues/comments/{receipt["id"]}')
            if (marker not in (comment.get('body') or '') or comment['html_url'] != receipt['url']
                    or not comment['issue_url'].endswith(f'/issues/{issue}')):
                raise ValueError('The saved memo receipt points to a different review')
            return receipt
    else:
        receipt = {}
    existing = comment_with_marker(github, marker, issue)
    if existing is None:
        if receipt.get('sending'):
            raise ValueError('GitHub has not confirmed the earlier convergence memo attempt')
        write_json(checkpoint, {'sending': True})
        try:
            existing = github.request('POST', f'/issues/{issue}/comments', {'body': marker + '\n\n' + body})
        except HTTPError as error:
            if 400 <= error.code < 500 and error.code != 408:
                checkpoint.unlink()
            raise
    receipt = {'id': existing['id'], 'url': existing['html_url'], 'author': existing['user']['login']}
    write_json(checkpoint, receipt)
    return receipt


def publication_bets(root, proposals, indices):
    plan = root / 'publication-plan.json'
    if plan.is_file():
        previous = read_json(plan)['published_proposals']
        if indices is not None and indices != previous:
            raise ValueError('The proposed publication already has a different selection')
        indices = previous
    else:
        indices = list(range(1, len(proposals) + 1)) if indices is None else indices
        if len(set(indices)) != len(indices) or any(not 1 <= value <= len(proposals) for value in indices):
            raise ValueError('Select the original review proposal numbers once each')
        write_json(plan, {'published_proposals': indices})
    return [proposals[number - 1] for number in indices]


def publish_review(qa_home, root, receipt, headings, github, indices=None):
    review = read_json(root / 'review.json')
    independent_lenses = receipt.get('provider') == 'codex-independent-lenses'
    diagnosis = {} if independent_lenses else read_json(root / 'capability-diagnosis.json')
    request_id = receipt['request_id']
    database = qa_home / KNOWLEDGE_DATABASE
    with filing_lock(root / 'publication.lock'):
        pending = qa_home / 'knowledge' / REQUEST
        last = qa_home / 'knowledge' / LAST_REVIEW
        if (not pending.is_file() or read_json(pending)['id'] != request_id) and (
                not last.is_file() or read_json(last)['id'] != request_id):
            raise ValueError('The report does not match the pending or last completed review request')

        proposals = publication_bets(root, review['bets'], indices)
        items = [issue_item(bet, request_id) for bet in proposals]
        issue_receipts = root / 'structural-bets.json'
        reconcile(github, items, issue_receipts)
        issued = read_json(issue_receipts).get(github.repository, {}) if items else {}
        bets = []
        for bet, item in zip(proposals, items):
            number = issued[item['marker']]
            link = f'https://github.com/{github.repository}/issues/{number}'
            hypothesis_id = record_structural_bet(database, bet, number, link)
            bets.append({'number': number, 'url': link, 'hypothesis_id': hypothesis_id, 'title': bet['title']})

        sections = [f'## {title}\n\n{review[key]}' for key, title in headings.items() if review.get(key)]
        if independent_lenses:
            sources = ('Four fresh read-only sessions examined the visible evidence independently. '
                       'The queue selected distinct mechanisms across targets and lenses.')
        else:
            identified = 'identified a navigation gap' if diagnosis['navigation_gap'] else 'did not identify a navigation gap'
            sources = (f'The first read-only pass {identified}. It used the measured categories and pinned controller '
                       f'`{receipt["source_revision"]}` before loading the existing hypothesis list.')
        sources += f' Evidence SHA-256 `{receipt["evidence_sha256"]}`.'
        links = [f'- [{bet["title"]}]({bet["url"]}) · hypothesis {bet["hypothesis_id"]}' for bet in bets]
        sections.extend([f'## Independent check\n\n{sources}',
                         '## Structural bets\n\n' + ('\n'.join(links) if links else 'No experiment was proposed.')])
        memo = post_memo(github, root, request_id, '## Mushroom QA convergence review\n\n' + '\n\n'.join(sections))
        finish_review(qa_home, request_id, memo['url'], datetime.now(timezone.utc))
        publication = {'request_id': request_id, 'memo': memo, 'bets': bets}
        write_json(root / 'publication.json', publication)
        return publication
