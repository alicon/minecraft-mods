"""Forward a registered dojo candidate's exact gate receipt to its owning issue."""

import argparse
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import select
import sys

from convergence_filing import github_client, post_memo
from file_violations import filing_lock
from fixtures import read_json
from gate import gate_table
from kb import KNOWLEDGE_DATABASE, record_gate_generation, writer
from bet_queue import inventory
from thermostat import reconcile_gates


def close_prepared_dojo_transfer(home, row, receipt, directory, digest, github):
    if (row['receipt_issue'] != 301 or row.get('state') != 'promoted'
            or not receipt.get('prepared_ladder') or not receipt.get('dojo_transfer')
            or receipt.get('verdict') != 'PASS' or receipt.get('held_out', {}).get('verdict') != 'PASS'):
        return
    pin = read_json(home / 'releases' / f"production-{row['lane']}-java.json")
    if (pin.get('revision') != row['candidate'] or pin.get('benchmark_gate') != receipt
            or pin.get('owner_cutover')):
        return
    completion = directory / 'promotion'
    post_memo(github, completion, digest, (
        f"The dojo-found change {row['candidate']} passed the public and sealed prepared gate "
        f"and was automatically promoted on {row['lane']}. "
        f"Criterion 3 is met. Receipt SHA-256 {digest}."
    ), marker_namespace='mushroom-dojo-transfer-promotion', issue=301)
    if github.request('GET', '/issues/301')['state'] == 'open':
        github.request('PATCH', '/issues/301', {'state': 'closed', 'state_reason': 'completed'})
    if row.get('offer_drill') and github.request('GET', '/issues/445')['state'] == 'open':
        post_memo(github, directory / 'selection-promotion', digest,
                  f"Automated selection promoted {row['candidate']} on {row['lane']}. See #301.",
                  marker_namespace='mushroom-dojo-selection-promotion', issue=445)
        github.request('PATCH', '/issues/445', {'state': 'closed', 'state_reason': 'completed'})


def publish_transfer(home, row):
    if not row.get('receipt_issue') or not row.get('gate_receipt'):
        return None
    bundle = read_json(Path(row['gate_receipt']))
    receipt = bundle.get('hosts', {}).get(row['lane'], {})
    if (receipt.get('candidate'), receipt.get('base'), receipt.get('host')) != (
            row['candidate'], row['base'], row['lane']):
        return None
    walking = receipt.get('baritone_sha256') or {}
    expected = row.get('profile_sha256')
    if receipt.get('prepared_ladder') and expected is None:
        expected = walking.get('base')
    if walking.get('candidate') != expected:
        return None
    if not receipt.get('measured_scope') or receipt.get('verdict') not in ('PASS', 'REJECT'):
        return None
    digest = sha256(json.dumps(receipt, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    with writer(home / KNOWLEDGE_DATABASE) as db:
        recorded = db.execute('SELECT receipt_sha256 FROM gate_generation WHERE generation=?',
                              (row['generation'],)).fetchone()
    if recorded != (digest,):
        return None
    blind = receipt.get('held_out', {}).get('verdict')
    verdict = receipt['verdict']
    headline = 'Visible PASS · private comparison still required' if verdict == 'PASS' and blind != 'PASS' else verdict
    body = (f'## Java skill transfer · {headline}\n\n'
            f'Candidate `{row["candidate"]}` against `{row["base"]}` on {row["lane"]}. '
            f'Receipt SHA-256 `{digest}`.\n\n{gate_table(receipt)}')
    directory = home / 'knowledge' / 'candidate-jobs' / str(row['issue']) / 'transfer' / digest
    with filing_lock(directory / 'publication.lock'):
        github = github_client(home)
        publication = post_memo(github, directory, digest, body,
                                marker_namespace='mushroom-dojo-transfer', issue=row['receipt_issue'])
        close_prepared_dojo_transfer(home, row, receipt, directory, digest, github)
        return publication


def wait_for_exit(pid):
    with closing(select.kqueue()) as events:
        try:
            events.control([select.kevent(pid, filter=select.KQ_FILTER_PROC, flags=select.KQ_EV_ADD,
                                          fflags=select.KQ_NOTE_EXIT)], 0)
        except ProcessLookupError:
            return
        events.control(None, 1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('home', type=Path)
    parser.add_argument('issue', type=int)
    parser.add_argument('--wait-pid', type=int)
    args = parser.parse_args()
    if args.wait_pid:
        wait_for_exit(args.wait_pid)
    with writer(args.home / KNOWLEDGE_DATABASE) as db:
        reconcile_gates(args.home, db, record_gate_generation)
        row = next(item for item in inventory(db) if item['issue'] == args.issue)
    print(json.dumps(publish_transfer(args.home, row)), file=sys.stdout)


if __name__ == '__main__':
    main()
