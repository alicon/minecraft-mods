"""Send a score-three request to an opted-in disposable expedition controller."""

from pathlib import Path
import re
import shutil
import subprocess

from file_violations import filing_lock
from fixtures import read_json, write_json
from route_observer import KIND


RECEIPT = 'observer-stop-receipt.json'
REQUEST = 'observer-stop-request.json'


def stop_request(report, identity, tick, kind):
    marker = report / 'observer-stop-enabled'
    if not marker.is_file() or (report / 'status').read_text().strip() != 'ready':
        return False
    owner = marker.read_text().strip()
    if (not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', owner) or (report / 'controller-owner').read_text().strip() != owner
            or not KIND.fullmatch(kind) or not re.fullmatch(r'[a-f0-9]{64}', identity) or type(tick) is not int):
        return False
    with filing_lock(report / 'observer-stop.lock'):
        inbox = report / REQUEST
        if inbox.is_file() or (report / RECEIPT).is_file():
            return False
        write_json(inbox, {'id': identity, 'tick': tick, 'kind': kind, 'owner': owner, 'score': 3})
    return True


def relay_completed(report, thread):
    receipt = report / RECEIPT
    if not receipt.is_file():
        return False
    verdict = read_json(receipt)
    kind, identity = verdict.get('kind', ''), verdict.get('id', '')
    if verdict.get('score') != 3 or not KIND.fullmatch(kind) or not re.fullmatch(r'[a-f0-9]{64}', identity):
        return False
    acknowledgment = report / 'observer-stop-relay.json'
    with filing_lock(report / 'observer-stop-relay.lock'):
        if acknowledgment.is_file():
            return False
        cli = shutil.which('codex') or Path(
            '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex')
        message = (f'Mushroom QA observer completed a safe stop on disposable run {report.name}, '
                   f'kind {kind}, verdict {identity}. Look up the native frame and state card in the knowledge store.')
        subprocess.run([str(cli), 'queue', '--thread', thread, '--message', message],
                       check=True, capture_output=True, timeout=30)
        write_json(acknowledgment, {'verdict': identity, 'thread': thread})
    return True
