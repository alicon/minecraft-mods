"""Versioned QA control contract shared by HTTP, stdio MCP, and the supervisor."""

from contextlib import contextmanager
import fcntl
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sqlite3
import time

RUNNERS = {
    'coordinator': ('QA coordinator', None, 'meta-supervisor/paused', (), ('check',)),
    'java': ('Java worker pool', 'com.alicon.mushroom-qa-pool', 'dads-beast/paused',
             ('Mac · Java', 'Windows · Java'), ('restart', 'pause', 'resume')),
    'switch': ('Switch runner', 'com.alicon.mushroom-switch-supervisor', 'switch-supervisor/paused',
               ('Switch · Bedrock',), ('restart', 'pause', 'resume')),
    'mac-bedrock': ('Mac Bedrock', None, None, ('Mac · Bedrock',), ()),
}
REQUEST_ID = re.compile(r'[A-Za-z0-9_-]{1,80}')
RUNNER_ID = re.compile(r'[a-z][a-z0-9-]{0,39}')
SERVICE_LABEL = re.compile(r'[A-Za-z0-9][A-Za-z0-9.-]{1,119}')
PENDING = ('queued', 'draining')
APPLICATION_PAUSE = 'meta-supervisor/application-paused'
APPLICATION_PAUSE_OWNER = 'mushroom-qa-application'
COMMAND_DEADLINE = 300
COORDINATOR_STALE_SECONDS = 120
SCHEMA = '''CREATE TABLE IF NOT EXISTS commands (
    id TEXT PRIMARY KEY, target TEXT NOT NULL, action TEXT NOT NULL, source TEXT NOT NULL,
    state TEXT NOT NULL, detail TEXT NOT NULL, created REAL NOT NULL, updated REAL NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_command_per_runner ON commands(target)
WHERE state IN ('queued', 'draining');'''


class ControlError(ValueError):
    def __init__(self, message, code=400):
        super().__init__(message)
        self.code = code


@contextmanager
def application_control(home):
    directory = home / 'meta-supervisor'
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / 'application-control.lock').open('a') as lease:
        fcntl.flock(lease, fcntl.LOCK_EX)
        yield


def read_state(path):
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def registry(home):
    runners = RUNNERS.copy()
    config = read_state(home / 'meta-supervisor/config.json')
    adapters = config.get('adapters')
    if not isinstance(adapters, dict):
        return runners
    for platform, adapter in adapters.items():
        if not isinstance(adapter, dict):
            continue
        target, job, pause = (adapter.get(key) for key in ('control_id', 'job', 'pause_file'))
        if not all(isinstance(value, str) for value in (target, job, pause)):
            continue
        if not RUNNER_ID.fullmatch(target) or not SERVICE_LABEL.fullmatch(job):
            continue
        if target in RUNNERS and not (target == 'mac-bedrock' and platform == 'Mac · Bedrock'):
            continue
        if (Path(pause).is_absolute() or Path(pause).name != 'paused'
                or home.resolve() not in (home / pause).resolve().parents):
            continue
        runners[target] = (platform, job, pause, (platform,), ('restart', 'pause', 'resume'))
    return runners


def database_path(home):
    return home / 'meta-supervisor/control.sqlite3'


@contextmanager
def database(home):
    path = database_path(home)
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=5)
    db.row_factory = sqlite3.Row
    try:
        db.executescript(SCHEMA)
        with db:
            yield db
    finally:
        db.close()


def timestamp(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat(timespec='seconds')


def public_command(row):
    result = {key: row[key] for key in ('id', 'target', 'action', 'source', 'state', 'detail')}
    return dict(result, created_at=timestamp(row['created']), updated_at=timestamp(row['updated']))


def describe_lane(runner, lane):
    state = lane.get('state', 'awaiting_observation')
    reason = lane.get('reason') or ''
    label = state.replace('_', ' ').capitalize()
    if state in ('at_capacity', 'playing', 'passed', 'active'):
        return dict(status_label=label, tone='healthy', problem='No issue reported.', next_action='No action needed.')
    if state == 'paused':
        return dict(status_label='Paused', tone='idle', problem=reason or 'Automatic dispatch is paused.',
                    next_action='Choose Resume when the runner can take new tests.')
    if state in ('cooldown', 'waiting_for_idle', 'capacity_limited', 'starting', 'refilling', 'running', 'ready'):
        action = {
            'cooldown': 'Wait for the scheduled retry.',
            'capacity_limited': 'Close unused memory-heavy apps if you want to free a worker slot.',
        }.get(state, 'Let the runner finish starting or checking the test.')
        if runner == 'switch' and 'did not show minecraft' in lane.get('last_problem', reason).casefold():
            action = 'Check the Switch is awake and Minecraft is at its title screen or Worlds. It will retry automatically.'
        return dict(status_label=label, tone='waiting', problem=lane.get('last_problem') or reason or 'Waiting on the runner.', next_action=action)
    if runner == 'mac-bedrock' and lane.get('waiting_for') == 'Mac desktop unlock':
        action = 'Unlock the Mac and leave it at the desktop. The runner retries automatically.'
    elif runner == 'mac-bedrock' and reason.startswith(('Enable Accessibility', 'Enable Screen & System Audio Recording')):
        action = f'On the Mac, open System Settings → Privacy & Security. {reason} The runner retries automatically.'
    elif state == 'unmanaged':
        action = 'Register a test runner on the Mac to enable automatic dispatch.'
    elif state == 'stale' or state.startswith('awaiting_'):
        action = 'Choose Restart safely if the runner does not report on its next check.'
    elif runner == 'switch':
        action = 'Check the Switch screen and controller. The runner will retry automatically.'
    elif lane.get('retry_at'):
        action = 'Check the reported blocker and let the runner retry.'
    else:
        action = 'Check the reported blocker, then choose Restart safely if it persists.'
    return dict(status_label=label, tone='attention', problem=reason or 'The runner has not reported a state.', next_action=action)


def coordinator_health(snapshot, paused):
    if paused:
        return dict(status_label='Paused', tone='idle', problem='Automatic coordinator dispatch is paused.',
                    next_action='Remove the coordinator pause marker on the Mac to resume dispatch.')
    observed = snapshot.get('observed_at')
    try:
        age = time.time() - datetime.fromisoformat(observed).timestamp()
    except (TypeError, ValueError):
        age = float('inf')
    if age > COORDINATOR_STALE_SECONDS:
        return dict(status_label='Stale', tone='attention', problem='The coordinator has not reported in the last two minutes.',
                    next_action='Check the Mushroom QA LaunchAgent on the Mac.')
    return dict(status_label='Running', tone='healthy', problem='No issue reported.', next_action='Use Check now for an immediate refresh.')


def review_backpressure(home):
    lanes = {}
    for host in ('mac', 'linux'):
        status = read_state(home / 'bench' / f'review-backpressure-{host}.json')
        observed = status.get('observed_at')
        if isinstance(observed, (int, float)) and 0 <= time.time() - observed <= COORDINATOR_STALE_SECONDS:
            lanes[host] = {key: status.get(key) for key in ('pending', 'held', 'pause_at', 'resume_at')}
    return lanes


def status(home, can_manage=False):
    snapshot = read_state(home / 'meta-supervisor/status.json')
    lanes = snapshot.get('lanes') or {}
    commands = []
    if database_path(home).is_file():
        with database(home) as db:
            commands = [public_command(row) for row in db.execute('SELECT * FROM commands ORDER BY created DESC, rowid DESC LIMIT 20')]
    runners = []
    for target, (name, _, pause, platforms, actions) in registry(home).items():
        is_paused = bool(pause and (home / pause).exists())
        entries = []
        for platform in platforms:
            lane = lanes.get(platform, {})
            entries.append(dict(lane, platform=platform, **describe_lane(target, lane)))
        runner = dict(id=target, name=name, paused=is_paused, lanes=entries,
                      actions=list(actions) if can_manage else [])
        if target == 'coordinator':
            runner['health'] = coordinator_health(snapshot, is_paused)
        runners.append(runner)
    return {'version': 1, 'observed_at': snapshot.get('observed_at'), 'can_manage': can_manage,
            'runners': runners, 'commands': commands, 'java_frontier': snapshot.get('java_frontier'),
            'providers': read_state(home / 'meta-supervisor/providers.json'),
            'review_backpressure': review_backpressure(home)}


def enqueue(home, data, source, now=None):
    if not isinstance(data, dict) or set(data) != {'request_id', 'target', 'action'}:
        raise ControlError('Supply request_id, target, and action.')
    request_id, target, action = (data[key] for key in ('request_id', 'target', 'action'))
    if not isinstance(request_id, str) or not REQUEST_ID.fullmatch(request_id):
        raise ControlError('Invalid request ID.')
    runners = registry(home)
    if not isinstance(target, str) or target not in runners or action not in runners[target][4]:
        raise ControlError('This action is unavailable for that runner.')
    now = time.time() if now is None else now
    with database(home) as db:
        db.execute('BEGIN IMMEDIATE')
        existing = db.execute('SELECT * FROM commands WHERE id=?', (request_id,)).fetchone()
        if existing:
            if (existing['target'], existing['action']) != (target, action):
                raise ControlError('This request ID already belongs to another action.', 409)
            return public_command(existing)
        if db.execute("SELECT 1 FROM commands WHERE target=? AND state IN ('queued','draining')", (target,)).fetchone():
            raise ControlError('This runner already has a pending action.', 409)
        db.execute('INSERT INTO commands VALUES (?,?,?,?,?,?,?,?)',
                   (request_id, target, action, source, 'queued', 'Waiting for the QA coordinator.', now, now))
        return public_command(db.execute('SELECT * FROM commands WHERE id=?', (request_id,)).fetchone())


def mark_pause(path, marker):
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with path.open('x') as stream:
            stream.write(marker)
    except FileExistsError:
        pass


def marker_is(path, marker):
    try:
        return path.read_text() == marker
    except (OSError, ValueError):
        return False


def apply_command(home, row, now, inspect_job, start_job):
    target, action = row['target'], row['action']
    runner = registry(home).get(target)
    if not runner or action not in runner[4]:
        return 'failed', 'The configured runner is no longer available for this action.'
    _, label, relative_pause, _, _ = runner
    pause = home / relative_pause
    restart_marker = f'control-restart:{row["id"]}'
    if now - row['created'] > COMMAND_DEADLINE:
        if marker_is(pause, restart_marker):
            pause.unlink(missing_ok=True)
        return 'failed', 'Timed out waiting for the runner to finish.'
    if action == 'check':
        return 'applied', 'The coordinator checked the runners.'
    if action in ('resume', 'restart') and (home / APPLICATION_PAUSE).exists():
        return 'failed', 'Start the Mushroom QA application loop before resuming this runner.'
    if action == 'pause':
        if marker_is(pause, APPLICATION_PAUSE_OWNER):
            pause.write_text('operator-pause')
        mark_pause(pause, 'operator-pause')
        return 'applied', 'Paused automatic dispatch. Existing work can finish safely.'
    if action == 'resume':
        pause.unlink(missing_ok=True)
        return 'applied', 'Automatic dispatch resumed.'

    owns_pause = marker_is(pause, restart_marker)
    if pause.exists() and not owns_pause:
        return 'failed', 'Runner is paused. Resume it before restarting.'
    running = inspect_job(label)
    if running is None:
        if owns_pause:
            pause.unlink(missing_ok=True)
        return 'failed', 'The runner service is unavailable.'
    if running:
        if target == 'switch':
            mark_pause(pause, restart_marker)
        return 'draining', 'Waiting for the current dispatcher or test to finish safely.'
    if owns_pause:
        pause.unlink(missing_ok=True)
    if start_job(label):
        return 'applied', 'Runner start requested. Check live status for its next test.'
    return 'failed', 'The local service manager could not start the runner.'


def process_commands(home, now, *, inspect_job, start_job):
    if not database_path(home).exists():
        return
    with database(home) as db:
        # Only the coordinator consumes commands, under its process lock. Leave
        # the database available while the local service manager answers.
        rows = db.execute("SELECT * FROM commands WHERE state IN ('queued','draining') ORDER BY created").fetchall()
        for row in rows:
            try:
                with application_control(home):
                    state, detail = apply_command(home, row, now, inspect_job, start_job)
            except OSError:
                state, detail = 'failed', 'Cannot apply the local runner control.'
            if state != row['state'] or detail != row['detail']:
                db.execute('UPDATE commands SET state=?,detail=?,updated=? WHERE id=?', (state, detail, now, row['id']))
                db.commit()
