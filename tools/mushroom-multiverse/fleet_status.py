"""At-a-glance fleet health for the status strip at the top of every Multiverse page.

Each check answers "is this part of the fleet doing its job right now?" with one of:
  ok    working and producing results
  warn  needs a look soon (idle longer than expected, mostly blocked, nearly out of budget)
  bad   broken or stopped by a watchdog (looping and paused, heartbeat dead, disk full)
  off   deliberately paused by the owner, nothing to do
The strip's overall verdict is the worst state among the checks (off counts as fine).
Everything is read from files the services already write; nothing here starts or changes anything.
"""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import time

import watch_spend

STEWARD_OWNER = 'mushroom-qa-steward'
APP_OWNER = 'mushroom-qa-application'
# platform: (evidence folder, result file, pause file, expected gap between runs in seconds)
NATIVE = {
    'Switch': ('switch-evidence', 'lane-result.json', 'switch-supervisor/paused', 3 * 3600),
    'Mac Bedrock': ('mac-bedrock/evidence', 'mac-bedrock-result.json', 'mac-bedrock/paused', 6 * 3600),
    'Windows Bedrock': ('background-bedrock/evidence', 'result.json', 'background-bedrock/paused', 3600),
}
STEWARD_LANE = {'Switch': 'Switch · Bedrock', 'Mac Bedrock': 'Mac · Bedrock', 'Windows Bedrock': 'Windows · Bedrock server'}
RANK = {'ok': 0, 'off': 0, 'warn': 1, 'bad': 2}


def read_json(path):
    try:
        value = json.loads(Path(path).read_text())
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def stamp(value):
    try:
        return datetime.fromisoformat(str(value).replace('Z', '+00:00')).timestamp()
    except ValueError:
        return None


def ago(seconds):
    if seconds is None:
        return 'never'
    if seconds < 90:
        return 'just now'
    if seconds < 5400:
        return f'{round(seconds / 60)} min ago'
    if seconds < 2 * 86400:
        return f'{round(seconds / 3600)} h ago'
    return f'{round(seconds / 86400)} d ago'


def check(key, label, state, detail, link=None):
    return {'key': key, 'label': label, 'state': state, 'detail': detail, **({'link': link} if link else {})}


def newest_results(folder, name, count):
    paths = []
    for entry in os.scandir(folder) if folder.is_dir() else ():
        candidate = Path(entry.path) / name
        try:
            paths.append((candidate.stat().st_mtime, candidate))
        except OSError:
            continue
    return [read_json(path) | {'_mtime': mtime} for mtime, path in sorted(paths, reverse=True)[:count]]


def pause_owner(path):
    try:
        text = path.read_text()
    except OSError:
        return None
    if text.startswith(STEWARD_OWNER):
        return 'steward'
    if text.startswith(APP_OWNER):
        return 'application'
    return 'owner'


def native_lane(home, name, steward, now):
    folder, result_name, pause_name, expected_gap = NATIVE[name]
    owner = pause_owner(home / pause_name)
    entry = (steward.get('lanes') or {}).get(STEWARD_LANE[name], {})
    issue = entry.get('issue')
    link = f'https://github.com/alicon/minecraft-mods/issues/{issue}' if issue else None
    if owner == 'steward':
        verdict = entry.get('verdict') or {}
        return check(name, name, 'bad', f"looping, paused by the steward ({verdict.get('runs', '?')} runs, nothing new)"
                     + (f' · #{issue}' if issue else ''), link)
    if owner in ('owner', 'application'):
        return check(name, name, 'off', 'paused by you' if owner == 'owner' else 'paused with the whole QA app')
    if folder.startswith('background-bedrock/'):
        runner = read_json(home / 'background-bedrock/status.json')
        observed = stamp(runner.get('observed_at'))
        if runner.get('status') == 'coverage_complete' and observed is not None and now - observed < expected_gap:
            return check(name, name, 'ok', runner.get('reason', 'Regular gameplay coverage complete.'))
    recent = [r for r in newest_results(home / folder, result_name, 12) if r.get('status') not in ('running', 'held')]
    if not recent:
        return check(name, name, 'warn', 'no results yet')
    last_age = now - recent[0]['_mtime']
    passed = sum(1 for r in recent if r.get('status') in ('passed', 'pass'))
    blocked = sum(1 for r in recent if r.get('status') == 'blocked')
    summary = f"last run {ago(last_age)} · {passed}/{len(recent)} recent passed"
    if last_age > 2 * expected_gap:
        return check(name, name, 'warn', f'idle: {summary}')
    if blocked >= 0.75 * len(recent):
        reason = str(recent[0].get('reason') or '')[:80]
        return check(name, name, 'warn', f'mostly blocked ({blocked}/{len(recent)}): {reason}')
    return check(name, name, 'ok', summary)


def java_pool(home, now):
    """The Java benchmark and gate trials, which keep running while campaign dispatch is paused."""
    state = home / 'dads-beast/pool-state.json'
    try:
        age = now - state.stat().st_mtime
    except OSError:
        return check('java', 'Java bench', 'bad', 'no pool state')
    if age > 600:
        return check('java', 'Java bench', 'bad', f'pool silent since {ago(age)}')
    pool = read_json(state)
    linux = pool.get('linux') or {}
    if linux.get('disk_admission') is False:
        return check('java', 'Java bench', 'bad', 'Linux disk full: trials stopped')
    active = sum(int((pool.get(host) or {}).get('active_count') or 0) for host in ('mac', 'windows', 'linux'))
    latest = max((p.stat().st_mtime for p in (home / 'bench/results').glob('*/*.json')
                  if not p.name.startswith('bedrock-')), default=None)
    last = now - latest if latest is not None else None
    campaign = ' · campaign paused by you' if pause_owner(home / 'dads-beast/paused') else ''
    detail = f'{active} trials running · last result {ago(last)}{campaign}'
    return check('java', 'Java bench', 'ok' if active or (last is not None and last < 3 * 3600) else 'warn', detail)


def gate(home, now):
    gates = sorted((home / 'bench/gates').glob('*.json'), key=lambda p: p.stat().st_mtime, reverse=True)
    if not gates:
        return check('gate', 'Gate', 'off', 'no gate has run')
    record = read_json(gates[0])
    candidate = str(record.get('candidate', gates[0].stem))[:8]
    hosts = record.get('hosts') or {}
    verdicts = {host: (value.get('verdict'), value.get('reason')) for host, value in hosts.items() if isinstance(value, dict)}
    running = [host for host, (_, reason) in verdicts.items() if 'in progress' in str(reason or '').lower()]
    if running:
        return check('gate', 'Gate', 'ok', f"{candidate} comparing on {', '.join(sorted(running))}")
    final = {verdict for verdict, _ in verdicts.values()}
    if final == {'PROMOTE'} or final == {'ACCEPT'}:
        return check('gate', 'Gate', 'ok', f'{candidate} promoted')
    age = now - gates[0].stat().st_mtime
    return check('gate', 'Gate', 'ok', f"{candidate}: {', '.join(sorted(str(v) for v in final))} ({ago(age)})")


def heartbeat(key, label, path, field, now, limit):
    seen = stamp(read_json(path).get(field))
    if seen is None:
        return check(key, label, 'bad', 'no heartbeat')
    age = now - seen
    return check(key, label, 'ok' if age <= limit else 'bad', f'checked {ago(age)}' if age <= limit else f'silent since {ago(age)}')


def watcher_spend(home, now):
    budget = watch_spend.snapshot(home)
    spent, cap = budget['spent_usd'], budget['daily_usd']
    mode = budget['phase']
    state = 'bad' if mode == 'paused' else 'warn' if spent >= 0.8 * cap else 'ok'
    note = {
        'paused': ' · OpenAI API calls paused for today',
        'looks-only': ' · OpenAI API steering paused for today',
        'available': '',
    }[mode]
    calls = watch_spend.read_object(watch_spend.ledger(home)).get('calls')
    reviews = calls.get('review') if isinstance(calls, dict) else None
    label = 'OpenAI API watcher'
    if type(reviews) is int and reviews > 0:
        label += f' · {reviews} review starts today'
    return check('spend', label, state, f'${spent:.2f} of ${cap:.2f} today (Mac){note}')


def disk(home):
    try:
        usage = os.statvfs(home)
    except OSError:
        return check('disk', 'Mac disk', 'warn', 'unreadable')
    used = 1 - usage.f_bavail / usage.f_blocks
    state = 'ok' if used < 0.75 else 'warn' if used < 0.85 else 'bad'
    return check('disk', 'Mac disk', state, f'{used:.0%} used')


def fleet_status(home, now=None):
    now = now or time.time()
    steward = read_json(home / 'meta-supervisor/steward.json')
    checks = [
        java_pool(home, now),
        gate(home, now),
        *(native_lane(home, name, steward, now) for name in NATIVE),
        heartbeat('steward', 'Steward', home / 'meta-supervisor/steward.json', 'observed_at', now, 900),
        heartbeat('app', 'QA app', home / 'meta-supervisor/application-status.json', 'observed_at', now, 300),
        watcher_spend(home, now),
        disk(home),
    ]
    worst = max(checks, key=lambda item: RANK[item['state']])['state'] if checks else 'ok'
    overall = {'ok': 'All good', 'off': 'All good', 'warn': 'Needs a look', 'bad': 'Something is wrong'}[worst]
    return {'at': datetime.fromtimestamp(now, timezone.utc).isoformat(timespec='seconds'),
            'overall': {'state': 'ok' if worst == 'off' else worst, 'label': overall}, 'checks': checks}


if __name__ == '__main__':
    print(json.dumps(fleet_status(Path.home() / 'Library/Application Support/MushroomQA'), indent=1))
