#!/usr/bin/env python3
"""Own the unattended Minecraft QA loop under one durable application service."""

import argparse
from datetime import datetime, timezone
import fcntl
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import time

from supervisor import EXPERIMENT_JOBS, QA_HOME, job_target, read_json, write_json
from mission import MISSION, expire
from approvals import execute_approved_budgets
from control import APPLICATION_PAUSE, APPLICATION_PAUSE_OWNER, application_control, mark_pause, marker_is, registry

LABEL = 'com.alicon.mushroom-qa-supervisor'
JAVA_RELEASE_MODES = {'ship': 'promote', 'release_compare': 'compare'}
BEDROCK_RELEASE_MODES = {'bedrock_ship': 'promote'}
PHASES = {
    'coordinator': 'supervisor.py',
    **dict.fromkeys(JAVA_RELEASE_MODES, 'java_autopilot.py'),
    **dict.fromkeys(BEDROCK_RELEASE_MODES, 'bedrock_autopilot.py'),
    'agent': 'incident_worker.py',
    'trial_judgment': 'tight-loop/app/tight_loop.py',
    'bedrock_canary': 'bedrock_canary.py',
    'native_replay': 'native_replay.py',
    **{phase: script for phase, (_, script, _) in EXPERIMENT_JOBS.items()},
    'switch_comparison': 'lane_trial.py',
    'windows_feeding': 'windows_feeding.py',
    'java_daycare': 'java_daycare.py',
    'scenario_scout': 'scenario_scout.py',
    'watcher_lessons': 'sleep.py',
    'measure': 'measure.py',
    'bedrock_coverage': 'triage.py',
}
# Only completed reviews trigger judgment work. Each interval is a limit on repeat dispatch.
JUDGMENT = {
    'strategy_research': ('strategy_research.py', 45),
    'convergence': ('converge.py', 3600),
    'steward': ('steward.py', 300),
}
INTERVAL = 30
PHASE_INTERVALS = {'scenario_scout': 300, 'measure': 300,
                   'bedrock_coverage': 300, 'watcher_lessons': 1800,
                   'ship': 45, 'release_compare': 60, 'bedrock_ship': 60, 'switch_experiment': 12,
                   'java_experiment': 90, 'server_experiment': 15, 'noelle_experiment': 60,
                   'watcher_experiment': 15, 'trial_judgment': 15}


def boot_session():
    try:
        return subprocess.check_output(['/usr/sbin/sysctl', '-n', 'kern.bootsessionuuid'],
                                       stderr=subprocess.DEVNULL, text=True, timeout=2).strip()
    except (OSError, subprocess.SubprocessError):
        return None


def sync_pause_markers(home):
    """Reconcile the application's durable switch while preserving local holds."""
    paused = (home / APPLICATION_PAUSE).exists()
    for _, _, marker, _, _ in registry(home).values():
        if marker is None:
            continue
        path = home / marker
        if paused:
            mark_pause(path, APPLICATION_PAUSE_OWNER)
        elif marker_is(path, APPLICATION_PAUSE_OWNER):
            path.unlink(missing_ok=True)
    return paused


def set_enabled(home, enabled):
    with application_control(home):
        path = home / APPLICATION_PAUSE
        if enabled:
            path.unlink(missing_ok=True)
        else:
            mark_pause(path, APPLICATION_PAUSE_OWNER)
        sync_pause_markers(home)


class Application:
    def __init__(self, home, *, spawn=subprocess.Popen):
        self.home = home
        self.meta = home / 'meta-supervisor'
        self.spawn = spawn
        self.children = {}
        self.due = dict.fromkeys(PHASES, 0)
        previous = read_json(self.meta / 'application-status.json').get('judgment')
        self.judgment = previous if isinstance(previous, dict) else {}
        self.exits = {}
        self.started = self.timestamp(time.time())
        self.boot_session = boot_session()
        self.stopping = False

    @staticmethod
    def timestamp(now):
        return datetime.fromtimestamp(now, timezone.utc).isoformat(timespec='seconds')

    def start_phase(self, phase, script, arguments):
        options = {'cwd': self.meta, 'stdin': subprocess.DEVNULL}
        if phase in EXPERIMENT_JOBS:
            # Keep launchd's interactive controller scheduling and the pool's
            # independent native processes. Never interrupt a running job.
            label, _, _ = EXPERIMENT_JOBS[phase]
            return self.spawn(['/bin/launchctl', 'kickstart', job_target(label)], **options)
        if phase == 'trial_judgment':
            with (self.home / 'tight-loop/service.out').open('ab') as log:
                return self.spawn([sys.executable, '-I', str(script), 'phase'], **options,
                                  env={**os.environ, 'TIGHT_LOOP_HOME': str(self.home)},
                                  stdout=log, stderr=subprocess.STDOUT)
        mode = JAVA_RELEASE_MODES.get(phase)
        if mode:
            command = [sys.executable, '-uB', str(script), *arguments]
            with (self.home / 'release-autopilot' / f'{mode}.log').open('ab') as log:
                return self.spawn(command, **options, stdout=log, stderr=subprocess.STDOUT)
        bedrock_mode = BEDROCK_RELEASE_MODES.get(phase)
        if bedrock_mode:
            command = [sys.executable, '-uB', str(script), *arguments]
            with (self.home / 'release-autopilot' / f'bedrock-{bedrock_mode}.log').open('ab') as log:
                return self.spawn(command, **options, stdout=log, stderr=subprocess.STDOUT)
        if phase == 'watcher_lessons':
            options['env'] = {**os.environ, 'MUSHROOM_QA_HOME': str(self.home)}
            limit = read_json(self.meta / 'config.json').get('watcher_lessons_daily_usd')
            if type(limit) in (int, float) and limit >= 0:
                options['env']['MUSHROOM_WATCH_DAILY_USD'] = str(limit)
        return self.spawn([sys.executable, '-B', str(script), *arguments], **options)

    def judgment_work(self, now):
        for name, (script, interval) in JUDGMENT.items():
            record = self.judgment.get(name)
            last = record.get('at') if isinstance(record, dict) else None
            if type(last) in (int, float) and 0 <= now - last < interval:
                continue
            yield name, script

    def tick(self, now):
        reviewed = None
        for phase, child in list(self.children.items()):
            exit_code = child.poll()
            if exit_code is not None:
                if exit_code == 0 and phase in ('coordinator', 'trial_judgment'):
                    reviewed = phase
                self.exits[phase] = {'code': exit_code, 'at': self.timestamp(now)}
                del self.children[phase]

        with application_control(self.home):
            paused = sync_pause_markers(self.home)
            if not self.stopping and now >= self.due['coordinator']:
                expire(self.home, now)
                if not paused:
                    try:
                        execute_approved_budgets(self.home, now)
                    except (OSError, sqlite3.Error) as error:
                        print(f'Permission queue unavailable: {type(error).__name__}', file=sys.stderr)
            if not self.stopping:
                jobs = PHASES.copy()
                if reviewed:
                    jobs.update(self.judgment_work(now))
                for phase, module in jobs.items():
                    if phase in self.children or now < self.due.get(phase, 0):
                        continue
                    if phase != 'coordinator' and (paused or self.exits.get('coordinator', {}).get('code') != 0):
                        continue
                    script = self.meta / module
                    arguments = ['--qa-home', str(self.home)]
                    if phase == 'trial_judgment':
                        script = self.home / module
                        # Older installations treat unknown arguments as an infinite service.
                        if not (script.parent / 'phase-ready').is_file():
                            continue
                    if phase in EXPERIMENT_JOBS:
                        _, _, config = EXPERIMENT_JOBS[phase]
                        script = self.home / module
                        # Standing trials use the slots reserved by the ordinary pool's pause.
                        if phase == 'noelle_experiment' and not (self.home / 'dads-beast/paused').is_file():
                            continue
                        if not (self.home / config).is_file():
                            continue
                    if phase in JAVA_RELEASE_MODES:
                        script = self.home / 'release-autopilot/source/tools/mushroom-release' / module
                        arguments.extend(['--mode', JAVA_RELEASE_MODES[phase]])
                    if phase in BEDROCK_RELEASE_MODES:
                        script = self.home / 'release-autopilot/source/tools/mushroom-release' / module
                        arguments.extend(['--mode', BEDROCK_RELEASE_MODES[phase]])
                    if phase == 'watcher_lessons':
                        script = self.home / 'release-autopilot/source/tools/mushroom-watcher' / module
                        arguments = []
                    if phase == 'convergence':
                        config = read_json(self.home / 'knowledge/convergence-config.json')
                        checkout = Path(config.get('checkout') or '.')
                        if not checkout.is_absolute():
                            continue
                        script = checkout / 'tools/mushroom-bench' / module
                        arguments.extend(['--check', '--publish'])
                    if phase == 'bedrock_coverage':
                        arguments.append('--coverage-only')
                        notify = read_json(self.meta / 'steward-config.json').get('notify_thread')
                        if isinstance(notify, str) and notify:
                            arguments.extend(['--notify-thread', notify])
                    if phase not in ('coordinator', 'agent') and not script.is_file():
                        continue
                    if phase not in JUDGMENT:
                        self.due[phase] = now + PHASE_INTERVALS.get(phase, INTERVAL)
                    try:
                        self.children[phase] = self.start_phase(phase, script, arguments)
                        if phase in JUDGMENT:
                            self.judgment[phase] = {'source': reviewed, 'at': now}
                    except OSError:
                        self.exits[phase] = {'code': 127, 'at': self.timestamp(now)}
        write_json(self.meta / 'application-status.json', {
            'pid': os.getpid(),
            'started_at': self.started,
            'boot_session': self.boot_session,
            'observed_at': self.timestamp(now),
            'mission': MISSION,
            'state': 'draining' if self.stopping else 'paused' if paused else 'running',
            'workers': {phase: child.pid for phase, child in self.children.items()},
            'last_exit': self.exits,
            'judgment': self.judgment,
        })

    def request_stop(self, *_):
        self.stopping = True


def run(home):
    meta = home / 'meta-supervisor'
    meta.mkdir(parents=True, exist_ok=True)
    with (meta / 'application.lock').open('a') as lease:
        try:
            fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        application = Application(home)
        for event in (signal.SIGTERM, signal.SIGINT):
            signal.signal(event, application.request_stop)
        while not application.stopping or application.children:
            application.tick(time.time())
            time.sleep(2)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=QA_HOME)
    parser.add_argument('action', choices=('run', 'enable', 'disable', 'teammate'), default='run', nargs='?')
    args, arguments = parser.parse_known_args()
    if args.action == 'teammate':
        if not Path(__file__).with_name('teammate.py').is_file():
            parser.error('The private Bedrock teammate command runs from the QA source checkout.')
        import teammate
        teammate.main(['--qa-home', str(args.qa_home), *arguments])
        return
    if arguments:
        parser.error('Only teammate accepts additional arguments.')
    if args.action == 'run':
        run(args.qa_home)
    else:
        set_enabled(args.qa_home, args.action == 'enable')


if __name__ == '__main__':
    main()
