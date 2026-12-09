#!/usr/bin/env python3
"""Keep one chief-of-staff Claude Code session open in iTerm while the QA harness runs.

launchd runs this forever (KeepAlive). Every few seconds it decides whether the session should exist:
  on  = the QA application is not paused AND the owner has not switched the session off.
While on, if no session wrapper is alive (window closed, process killed), it opens a new iTerm window
running session.py. While off, it stops any running session. Typing `exit` inside Claude is handled
by session.py, which relaunches Claude in the same window.

    keeper.py run          # what launchd runs
    keeper.py on|off       # the kill switch (also in the Mushroom QA menu)
    keeper.py status
"""
import json
import os
from pathlib import Path
import shlex
import signal
import subprocess
import sys
import time

QA = Path.home() / 'Library/Application Support/MushroomQA'
HERE = QA / 'chief-of-staff'
OFF = QA / 'chief-of-staff-off'                 # owner kill switch, toggled from the menu
HARNESS_PAUSED = QA / 'meta-supervisor/application-paused'
PIDFILE = HERE / 'session.pid'
LOG = HERE / 'keeper.log'
OPEN_BACKOFF = 45                                # seconds between window launches, so a crash never storms


def log(message):
    with LOG.open('a') as out:
        out.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {message}\n")


def wanted():
    return not OFF.exists() and not HARNESS_PAUSED.exists()


def session_pid():
    try:
        pid = int(PIDFILE.read_text().strip())
        cmd = subprocess.run(['/bin/ps', '-o', 'command=', '-p', str(pid)], capture_output=True, text=True)
        if not cmd.stdout.strip().endswith(' -I ' + str(HERE / 'session.py')) or os.getpgid(pid) != pid:
            return None
        return pid
    except (OSError, ValueError):
        return None


def profile_changed():
    def read(name):
        path = HERE / name
        return json.loads(path.read_text()) if path.exists() else {}
    return read('profile.json') != read('active-profile.json')


def open_window():
    session = shlex.quote(str(HERE / 'session.py'))
    command = '/bin/zsh -lc ' + shlex.quote('exec /usr/bin/python3 -I ' + session)
    script = ('tell application "iTerm"\n  activate\n'
              '  create window with default profile command ' + json.dumps(command) + '\nend tell')
    result = subprocess.run(['/usr/bin/osascript', '-e', script], capture_output=True, text=True, timeout=60)
    log(f'opened iTerm window rc={result.returncode} {result.stderr.strip()[:200]}')


def stop_session(pid):
    try:
        os.killpg(os.getpgid(pid), signal.SIGTERM)
    except OSError:
        pass
    log(f'stopped session {pid} (switched off)')


def run():
    HERE.mkdir(parents=True, exist_ok=True)
    log('keeper started')
    last_open = 0.0
    wake = None
    next_check = 0.0
    while True:
        pid = session_pid()
        if pid and wanted() and profile_changed():
            stop_session(pid)
            last_open = 0
        elif wanted():
            if pid is None and time.time() - last_open >= OPEN_BACKOFF:
                last_open = time.time()
                try:
                    open_window()
                except (OSError, subprocess.SubprocessError) as error:
                    log(f'could not open iTerm: {error}')
        elif pid is not None:
            stop_session(pid)
        if wake is not None and wake.poll() is not None:
            if wake.returncode:
                log(f"trial wake exited {wake.returncode}")
            wake = None
        if pid and wanted() and wake is None and time.monotonic() >= next_check:
            next_check = time.monotonic() + 15
            wake = subprocess.Popen([sys.executable, "-I", str(HERE / "trial_wake.py")])
        time.sleep(5)


def main():
    action = sys.argv[1] if len(sys.argv) > 1 else 'status'
    if action == 'run':
        run()
    elif action == 'off':
        OFF.write_text('1\n')
        print('chief of staff: off')
    elif action == 'on':
        OFF.unlink(missing_ok=True)
        print('chief of staff: on')
    else:
        print(json.dumps({'switch': 'off' if OFF.exists() else 'on', 'harness_paused': HARNESS_PAUSED.exists(),
                          'session_pid': session_pid(), 'wanted': wanted()}))


if __name__ == '__main__':
    main()
