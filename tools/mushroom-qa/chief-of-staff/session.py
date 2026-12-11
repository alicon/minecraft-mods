#!/usr/bin/env python3
"""Run inside the iTerm window: keep the chief-of-staff Claude Code session going.

Resumes the same conversation every time (one fixed session id), and starts it with the charter as a
self-paced /loop. If Claude exits (`exit`, crash), it relaunches after a short pause unless the owner
has switched the session off. Close the window to kill it; the keeper opens a fresh one.
"""
import json
import fcntl
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import uuid

QA = Path.home() / 'Library/Application Support/MushroomQA'
HERE = QA / 'chief-of-staff'
OFF = QA / 'chief-of-staff-off'
HARNESS_PAUSED = QA / 'meta-supervisor/application-paused'
CLAUDE = Path.home() / '.local/bin/claude'
AGY = Path(shutil.which('agy') or str(Path.home() / '.local/bin/agy'))


def session_id():
    path = HERE / 'session-id'
    if not path.exists():
        path.write_text(str(uuid.uuid4()) + '\n')
    return path.read_text().strip()


def known(identity):
    # Claude stores each conversation as <id>.jsonl under the project folder for the working directory.
    return any((Path.home() / '.claude/projects').glob(f'*/{identity}.jsonl'))


def hold_the_seat():
    """Only one chief of staff at a time: every wrapper holds this lock for its whole life, and a second one
    (a double-opened window, a stray relaunch) exits at once instead of resuming the same conversation."""
    HERE.mkdir(parents=True, exist_ok=True)
    seat = open(HERE / 'session.lock', 'a')
    try:
        fcntl.flock(seat, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        seat.close()
        return None
    return seat


CODEX = Path('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex')


def profile():
    path = HERE / 'profile.json'
    return json.loads(path.read_text()) if path.exists() else {}


def agy_started():
    return (HERE / 'agy-started').exists()


def command(settings, charter):
    harness = settings.get('Harness', 'Claude')
    model = settings.get(harness + ' Model', 'Default')
    effort = settings.get(harness + ' Effort', 'Default')
    args = [] if model == 'Default' else ['--model', model]
    if harness == 'Codex':
        if effort != 'Default':
            args.extend(['-c', f'model_reasoning_effort="{effort}"'])
        return [str(CODEX), *args, 'Read CLAUDE-TO-CODEX-HANDOFF.md and the current plans. ' + charter]
    if harness.lower() in ('antigravity', 'agy'):
        if effort != 'Default' and not str(model).startswith('gemini-pro-orchestrator'):
            args.extend(['--effort', effort])
        if agy_started():
            return [str(AGY), *args, '--mode', 'auto', '--continue']
        prompt = ('Use your schedule tool to self-pace every few minutes and follow this charter:\n\n'
                  + charter)
        return [str(AGY), *args, '--mode', 'auto', '--prompt-interactive', prompt]
    if effort != 'Default':
        args.extend(['--effort', effort])
    identity = session_id()
    resume = ['--resume', identity] if known(identity) else ['--session-id', identity]
    return [str(CLAUDE), *args, *resume, '--name', 'Mushroom chief of staff',
            '--permission-mode', 'auto', f'/loop {charter}']


def main():
    seat = hold_the_seat()
    if seat is None:
        print('Another chief-of-staff session is already running. This window can be closed.')
        return 0
    (HERE / 'session.pid').write_text(f'{os.getpid()}\n')
    # Its own folder: Claude trusts the home folder only per session, which would stop every relaunch at a
    # prompt. The folder's memory/ is linked to the owner's main memory, and ~/.claude/CLAUDE.md still applies.
    folder = Path.home() / 'Documents/Codex/mushroom-chief-of-staff'
    folder.mkdir(parents=True, exist_ok=True)
    os.chdir(folder)
    charter = (HERE / 'charter.md').read_text()
    failures = 0
    while not OFF.exists() and not HARNESS_PAUSED.exists():
        settings = profile()
        receipt = HERE / 'active-profile.tmp'
        receipt.write_text(json.dumps(settings))
        receipt.replace(HERE / 'active-profile.json')
        started = time.time()
        code = subprocess.call(command(settings, charter), pass_fds=(seat.fileno(),))
        quick = time.time() - started < 20
        harness = settings.get('Harness', 'Claude').lower()
        if harness in ('antigravity', 'agy') and not quick:
            (HERE / 'agy-started').write_text('1\n')
        failures = failures + 1 if quick and code != 0 else 0
        if failures >= 3 and harness != 'codex':
            # A resume that keeps failing at once means the stored conversation is unusable: start a new one.
            if harness in ('antigravity', 'agy'):
                (HERE / 'agy-started').unlink(missing_ok=True)
            else:
                (HERE / 'session-id').unlink(missing_ok=True)
            failures = 0
        print('\nChief of staff session ended. Relaunching in 5 s (close this window or use the menu to stop).')
        time.sleep(5)
    print('Chief of staff is switched off.')


if __name__ == '__main__':
    sys.exit(main())
