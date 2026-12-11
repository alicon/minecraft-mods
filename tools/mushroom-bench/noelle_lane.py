#!/usr/bin/env python3
"""Keep the Noelle (creative scenario) lane running on the live release pins (#875).

launchd runs this supervisor. It starts standing.py on a plan built from the live Mac pin
(releases/production-mac-java.json). Mac and Linux both run creative scenarios. A standing roster
can't change in place, so a pin move drains the old run (stop-standing) and starts a new state dir.
The scenario scout (meta-supervisor config information_value_standing) is pointed at the current plan.
"""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time

QA = Path(os.environ.get('MUSHROOM_QA_HOME', Path.home() / 'Library/Application Support/MushroomQA'))
LANE = QA / 'noelle-lane'
HERE = Path(__file__).resolve().parent
_QA_TOOLS = HERE.parent / 'mushroom-qa'
if _QA_TOOLS.is_dir() and str(_QA_TOOLS) not in sys.path:
    sys.path.insert(0, str(_QA_TOOLS))
try:
    import live_telemetry
except ImportError:
    live_telemetry = None
SEGMENTS = ['S0-adopt', 'S1-stone', 'S6-end-entry']
CHECK_S = 60
CREATIVE_SHARE = 75
# The ship loop promotes every merge, often minutes apart. Switching pins drains the lane, so stay on a pin at least
# this long; otherwise the lane restarts before any trial finishes.
MIN_PIN_S = 2 * 3600


def live_pin(qa=QA):
    return json.loads((qa / 'releases/production-mac-java.json').read_text())['revision']


def plan_for(revision, hosts=('mac', 'linux'), seed=20261209):
    """Heartbeat rosters plus creative scenarios on every host, all on one revision."""
    group = {'label': 'noelle-heartbeat', 'revision': revision, 'tick_rate': 20,
             'segments': SEGMENTS, 'heartbeat_only': True}
    return {'mac': [group] if 'mac' in hosts else [], 'linux': [group] if 'linux' in hosts else [],
            'windows': [], 'information_value': True, 'new_inputs_only': True,
            'reduce_regression_guards': True, 'mac_creative': {'revision': revision, 'seed': seed},
            'creative_hosts': list(hosts)}


def state_dir(revision, lane=LANE):
    return lane / f'state-{revision[:12]}'


def prepare(revision, lane=LANE, qa=QA, checkout=None):
    """Write the plan for this revision (once) and point the scenario scout at it."""
    folder = state_dir(revision, lane)
    folder.mkdir(parents=True, exist_ok=True)
    plan = folder / 'plan.json'
    if not plan.exists():
        plan.write_text(json.dumps(plan_for(revision), indent=2) + '\n')
    config_path = qa / 'meta-supervisor/config.json'
    if config_path.exists():
        config = json.loads(config_path.read_text())
        wanted = {'plan': str(plan), 'checkout': str(checkout or HERE.parents[1])}
        if config.get('information_value_standing') != wanted:
            config['information_value_standing'] = wanted
            temp = config_path.with_suffix('.tmp')
            temp.write_text(json.dumps(config, indent=2) + '\n')
            temp.replace(config_path)
    sync_catalog(revision, qa, checkout or HERE.parents[1])
    return folder


def sync_catalog(revision, qa=QA, checkout=HERE.parents[1]):
    """The scout picks creative cases from meta-supervisor/scenarios.json. Copy it from the exact revision under
    test, so new cases (like the noelle-* ones) start when their stage ships and never run ahead of it."""
    shown = subprocess.run(['git', '-C', str(checkout), 'show', f'{revision}:tools/mushroom-multiverse/scenarios.json'],
                           capture_output=True, text=True)
    if shown.returncode:
        return False
    json.loads(shown.stdout)
    target = qa / 'meta-supervisor/scenarios.json'
    if not target.parent.is_dir() or (target.exists() and target.read_text() == shown.stdout):
        return False
    temp = target.with_suffix('.tmp')
    temp.write_text(shown.stdout)
    temp.replace(target)
    return True


def start(folder):
    log = (folder / 'standing.log').open('a')
    return subprocess.Popen([sys.executable, '-uB', str(HERE / 'standing.py'), '--plan', str(folder / 'plan.json'),
                             '--state-dir', str(folder), '--creative-share', str(CREATIVE_SHARE),
                             '--trial-mix-file', str(QA / 'strategy.json')],
                            cwd=str(HERE), stdout=log, stderr=subprocess.STDOUT)


def update_checkout(checkout=HERE.parents[1]):
    """Move the lane's own checkout to origin/main; re-exec if the code changed."""
    if os.environ.get('NOELLE_LANE_UPDATED') or not (checkout / '.git').exists():
        return
    def git(*args):
        return subprocess.run(['git', '-C', str(checkout), *args], capture_output=True, text=True, timeout=300)
    before = git('rev-parse', 'HEAD').stdout.strip()
    if git('fetch', '-q', 'origin', 'main').returncode or git('checkout', '-q', '--detach', 'origin/main').returncode:
        return
    if git('rev-parse', 'HEAD').stdout.strip() != before:
        os.execve(sys.executable, [sys.executable, '-uB', str(Path(__file__).resolve()), *sys.argv[1:]],
                  {**os.environ, 'NOELLE_LANE_UPDATED': '1'})


def publish_status(lane, *, active_revision, live_pin_revision, folder, child=None, draining=False, started=None):
    """Atomically write $QA_HOME/noelle-lane/status.json for live observability."""
    try:
        now_ts = time.time()
        to_utc = (live_telemetry.utc_now if live_telemetry is not None
                  else lambda ts=None: time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(now_ts if ts is None else ts)))
        payload = {
            'pid': os.getpid(),
            'standing_pid': getattr(child, 'pid', None) if (child is not None and child.poll() is None) else None,
            'active_revision': active_revision,
            'live_pin_revision': live_pin_revision,
            'draining': bool(draining or (Path(folder) / 'stop-standing').exists()),
            'state_dir': str(folder),
            'started_at': to_utc(started) if started is not None else None,
            'observed_at': to_utc(now_ts),
        }
        target = Path(lane) / 'status.json'
        if live_telemetry is not None:
            return live_telemetry.write_json_atomic(target, payload)
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_name('.status.json.tmp')
        tmp.write_text(json.dumps(payload, indent=2) + '\n', encoding='utf-8')
        os.replace(tmp, target)
        return True
    except Exception:
        return False


def should_switch(revision, current, started, now, min_pin_s=MIN_PIN_S):
    return current != revision and now - started >= min_pin_s


def run():
    update_checkout()
    started = time.time()
    revision = live_pin()
    folder = prepare(revision)
    child = start(folder)
    publish_status(LANE, active_revision=revision, live_pin_revision=revision, folder=folder,
                   child=child, draining=False, started=started)
    print(f'{time.strftime("%FT%T")} Noelle lane on {revision[:12]} ({folder.name})', flush=True)
    while True:
        time.sleep(CHECK_S)
        if child.poll() is not None:
            publish_status(LANE, active_revision=revision, live_pin_revision=revision, folder=folder,
                           child=child, draining=False, started=started)
            print(f'{time.strftime("%FT%T")} standing exited {child.returncode}', flush=True)
            return child.returncode or 1  # launchd restarts us on the then-live pin
        try:
            current = live_pin()
        except (OSError, ValueError, KeyError):
            publish_status(LANE, active_revision=revision, live_pin_revision=None, folder=folder,
                           child=child, draining=False, started=started)
            continue
        if should_switch(revision, current, started, time.time()):
            print(f'{time.strftime("%FT%T")} pin moved {revision[:12]} -> {current[:12]}; draining', flush=True)
            (folder / 'stop-standing').write_text(f'Noelle lane follows the live pin {current}\n')
            publish_status(LANE, active_revision=revision, live_pin_revision=current, folder=folder,
                           child=child, draining=True, started=started)
            if live_telemetry is not None:
                live_telemetry.record_handoff(
                    QA,
                    entity_type='release_pin',
                    entity_id=current[:12],
                    from_node='release-pipeline',
                    to_node='noelle-lane',
                    status='draining',
                    revision=current,
                    summary=f'Draining {revision[:12]} to switch to {current[:12]}',
                )
            child.wait()
            return 1  # launchd relaunches; the next run starts on the new pin
        publish_status(LANE, active_revision=revision, live_pin_revision=current, folder=folder,
                       child=child, draining=False, started=started)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--print-plan', metavar='REVISION')
    args = parser.parse_args()
    if args.print_plan:
        print(json.dumps(plan_for(args.print_plan), indent=2))
        return 0
    return run()


if __name__ == '__main__':
    sys.exit(main())
