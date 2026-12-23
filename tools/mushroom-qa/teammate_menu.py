"""Opt-in menu controls for the private disposable Bedrock QA session."""

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import uuid

from control import APPLICATION_PAUSE

OPEN = {'starting', 'ready', 'stopping', 'helper finished'}
OWNER = re.compile(r'[A-Za-z0-9_](?:[A-Za-z0-9_ ]{0,18}[A-Za-z0-9_])?')
RUN = re.compile(r'[a-f0-9]{32}')
JOIN = 'Join with the approved QA profile from a client inside the private Linux job network.'
LABELS = {'starting': 'Starting', 'ready': 'Ready for the approved client', 'stopping': 'Stopping',
          'helper finished': 'PicklesBot left the session', 'stopped': 'Stopped', 'failed': 'Could not start or finish'}


def read_state(path):
    try:
        state = json.loads(path.read_text())
    except (OSError, ValueError):
        return {}
    return state if isinstance(state, dict) else {}


def alive(pid):
    if type(pid) is not int or pid <= 1:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def absolute(value):
    if not isinstance(value, str) or not value:
        raise ValueError('Select absolute paths for the checkout and approved assets.')
    path = Path(value).expanduser()
    if not path.is_absolute():
        raise ValueError('Select absolute paths for the checkout and approved assets.')
    return path


def coordinator(checkout):
    directory = checkout / 'tools/mushroom-qa'
    main = directory / 'application.py'
    if not main.is_file() or not (directory / 'teammate.py').is_file():
        raise ValueError('The approved checkout must include the private teammate coordinator.')
    return main


def digest(path):
    checksum = hashlib.sha256()
    with path.open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            checksum.update(block)
    return checksum.hexdigest()


class PrivateTeammateMenu:
    def __init__(self, home):
        self.home = home
        self.menu = home / 'menu-bar'
        self.approval = self.menu / 'private-teammate.json'
        self.launched = self.menu / 'private-teammate-launch.json'
        self.status_file = home / 'bedrock-teammate/status.json'

    def settings(self):
        raw = read_state(self.approval)
        if raw.get('enabled') is not True:
            return None
        owner = raw.get('owner')
        if not isinstance(owner, str) or not OWNER.fullmatch(owner) or owner.casefold() == 'picklesbot':
            raise ValueError('Approve a distinct offline test profile before starting.')
        try:
            owner_id = uuid.UUID(raw['owner_uuid'])
            if not owner_id.int:
                raise ValueError
        except (KeyError, AttributeError, TypeError, ValueError):
            raise ValueError('Approve the login UUID of the offline test profile.') from None
        main = coordinator(absolute(raw.get('checkout')))
        helper, addon = (absolute(raw.get(key)) for key in ('helper', 'addon'))
        if not helper.is_file() or not addon.is_file():
            raise ValueError('Select the approved Linux helper and add-on files.')
        seconds, lumber, observe = raw.get('seconds', 900), raw.get('lumber', False), raw.get('observe', False)
        if type(seconds) is not int or not 30 <= seconds <= 1200 or type(lumber) is not bool or type(observe) is not bool:
            raise ValueError('Choose 30–1200 seconds and explicitly select any tagged lumber or observation options.')
        settings = {'main': main, 'owner': owner, 'owner_uuid': str(owner_id), 'helper': helper,
                    'addon': addon, 'seconds': seconds, 'lumber': lumber, 'observe': observe,
                    'helper_sha': digest(helper), 'addon_sha': digest(addon)}
        encoded = json.dumps(settings, default=str, sort_keys=True).encode()
        settings['approval'] = hashlib.sha256(encoded).hexdigest()
        return settings

    def paused(self):
        try:
            marker = (self.home / 'background-bedrock/paused').read_text().partition('\n')[0]
        except FileNotFoundError:
            marker = None
        return (self.home / APPLICATION_PAUSE).exists() or marker not in (None, 'mushroom-qa-steward')

    def state(self):
        native = read_state(self.status_file)
        launch = read_state(self.launched)
        requested = launch.get('requested_at')
        recent = type(requested) in (int, float) and 0 <= time.time() - requested < 15
        pending = recent and native.get('pid') != launch.get('pid') and alive(launch.get('pid'))
        return native, launch, pending

    def snapshot(self):
        native, launch, pending = self.state()
        active = native.get('status') in OPEN
        value = native.get('run')
        run = value if isinstance(value, str) and RUN.fullmatch(value) else None
        owned = active and run is not None and native.get('pid') == launch.get('pid') and native.get('owner_uuid') == launch.get('owner_uuid')
        try:
            approved = self.settings()
        except (ValueError, OSError) as error:
            return {'status_label': 'Setup needs attention', 'detail': str(error), 'join_requirement': JOIN,
                    'can_start': False, 'can_stop': owned and native.get('status') != 'stopping',
                    'owner': launch.get('owner') if owned else None, 'run': run if owned else None}
        if not approved and not owned and not pending:
            return None
        same_owner = approved and native.get('owner_uuid') == approved['owner_uuid'] and native.get('owner') == approved['owner']
        if active and not (owned or same_owner):
            return {'status_label': 'Private job in use', 'detail': 'Another approved session owns the job.',
                    'join_requirement': JOIN, 'can_start': False, 'can_stop': False}
        state = 'starting' if pending else native.get('status') if same_owner or owned else None
        paused = self.paused()
        return {'status_label': 'QA is paused' if paused and not (active or pending) else LABELS.get(state, 'Available'),
                'detail': 'Waiting for the private session receipt.' if pending else native.get('reason') if same_owner or owned else '',
                'join_requirement': JOIN, 'can_start': bool(approved and not (paused or active or pending)),
                'can_stop': bool(active and run and (owned or same_owner) and state != 'stopping'),
                'owner': launch.get('owner') if owned or pending else approved['owner'],
                'lumber': launch.get('lumber', False) if owned or pending else approved['lumber'],
                'observe': launch.get('observe', False) if owned or pending else approved['observe'],
                'approval': approved['approval'] if approved else None,
                'run': run if owned or same_owner else None}

    def command(self, main, action, *arguments):
        return [sys.executable, '-E', '-B', str(main), '--qa-home', str(self.home), 'teammate', action, *map(str, arguments)]

    def start(self, approval):
        approved = self.settings()
        if not approved:
            raise RuntimeError('Approve a private Bedrock QA session before starting it.')
        if approved['approval'] != approval:
            raise RuntimeError('The private Bedrock approval changed. Refresh and confirm it again.')
        native, _, pending = self.state()
        if self.paused() or native.get('status') in OPEN or pending:
            raise RuntimeError('The private Bedrock QA job is already held or QA is paused.')
        args = self.command(approved['main'], 'start', '--owner', approved['owner'], '--owner-id', approved['owner_uuid'],
                            '--helper', approved['helper'], '--helper-sha256', approved['helper_sha'],
                            '--addon', approved['addon'], '--addon-sha256', approved['addon_sha'], '--seconds', approved['seconds'])
        if approved['lumber']:
            args.append('--lumber')
        if approved['observe']:
            args.append('--observe')
        self.menu.mkdir(mode=0o700, parents=True, exist_ok=True)
        with (self.menu / 'private-teammate.log').open('ab') as log:
            process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        record = {'pid': process.pid, 'main': str(approved['main']), 'owner': approved['owner'],
                  'owner_uuid': approved['owner_uuid'], 'lumber': approved['lumber'], 'observe': approved['observe'],
                  'requested_at': time.time()}
        temporary = self.launched.with_suffix('.tmp')
        temporary.write_text(json.dumps(record) + '\n')
        temporary.replace(self.launched)

    def stop(self, run):
        view = self.snapshot()
        if not view or not view['can_stop']:
            raise RuntimeError('The menu has no approved private Bedrock session to stop.')
        native, launch, _ = self.state()
        if run != view['run'] or run != native.get('run'):
            raise RuntimeError('The private Bedrock run changed. Refresh before stopping it.')
        if native.get('pid') == launch.get('pid') and native.get('owner_uuid') == launch.get('owner_uuid'):
            main = absolute(launch.get('main'))
        else:
            main = self.settings()['main']
        subprocess.run(self.command(main, 'stop', '--run', run), check=True, timeout=15, capture_output=True, text=True)
