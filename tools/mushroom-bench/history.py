"""Read terminal expedition evidence from the Mac archive and Windows snapshot."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone
import re

from results import (
    BOT_ERROR, LAUNCH_PASS, MUSHROOM_INVARIANT, NATIVE_DEADLINES, NATIVE_ERROR,
    TRANSPORT, deep_dive_failure, forest_fire_failure, normalize_category, read_log,
)


REPORT_NAME = re.compile(r'expedition-survival\.(?:win-\d{8}-\d{6}-[a-f0-9]+|[A-Za-z0-9]+)')
TERMINAL_FAILURES = {'failed', 'launch_failed', 'error'}
STAGE = re.compile(r'\bStage ([\w-]+), policy ')
TICK_RATE = re.compile(r'\bTick rate \| (\d+)\s*$')
REVISION = re.compile(r'^Revision ([0-9a-f]{7,40})\b', re.M)
STOP = 'Result | Run stopped. '
NATIVE_EXIT = 'Verification | The native game test exited with code'
ARCHIVED_SAVE = 'Archive | Preserved the closed Survival save'
RUNTIME_ERROR = re.compile(
    r'^(?:AggregateError|EvalError|RangeError|ReferenceError|SyntaxError|TypeError|URIError)'
    r'(?: \[\w+\])?:\s*\S',
)


@dataclass(frozen=True)
class Run:
    id: str
    revision: str | None
    segment: str | None
    fixture: str | None
    source: str
    outcome: str
    category: str | None
    report: str
    tick_rate: int | None
    finished_at: str | None
    example: str | None = None


def metadata(text):
    return dict(line.split('=', 1) for line in text.splitlines() if '=' in line)


def timestamp(value):
    # datetime.fromisoformat requires an explicit UTC offset on Python 3.10.
    match = re.match(r'^\[([^]]+)\]', value or '')
    text = match[1] if match else value
    if not text:
        return None
    # The Windows launcher emits seven fractional digits. SQLite stores UTC.
    text = re.sub(r'\.(\d+)(?=Z|[+-]\d\d:\d\d$)',
                  lambda fraction: '.' + fraction[1][:6].ljust(6, '0'), text)
    try:
        date = datetime.fromisoformat(text.replace('Z', '+00:00'))
    except ValueError:
        return None
    return date.astimezone(timezone.utc).isoformat() if date.tzinfo else None


def last_matching(lines, marker):
    return next((line for line in reversed(lines) if marker in line), '')


def failure(playtest, controller='', game='', invariant='', *, launched, fallback=''):
    if invariant.strip():
        return 'fail-mushroom', invariant.strip().splitlines()[-1]
    errors = [line.strip() for line in controller.splitlines()
              if BOT_ERROR.match(line.strip()) or RUNTIME_ERROR.match(line.strip())]
    native = [line.strip() for line in game.splitlines() if NATIVE_ERROR.search(line)]
    dog_error = next((line for line in reversed(native) if MUSHROOM_INVARIANT.search(line)), '')
    if dog_error:
        return 'fail-mushroom', dog_error
    stopped = last_matching(playtest, STOP).partition(STOP)[2]
    controller_error = errors[-1] if errors else stopped
    if controller_error:
        outcome = 'fail-harness' if TRANSPORT.search(controller_error) or not launched else 'fail-bot'
        return outcome, controller_error
    reason = native[-1] if native else fallback
    if not reason:
        return 'fail-unclassified', None
    if any(deadline in reason for deadline in NATIVE_DEADLINES):
        return 'timeout', reason
    if TRANSPORT.search(reason) or not launched:
        return 'fail-harness', reason
    return 'fail-unclassified', reason


def mac_report(report):
    status = read_log(report, 'status').strip()
    if any((report / marker).is_file() for marker in ('retired-for-build', 'retired-for-capacity')):
        return None
    playtest = read_log(report, 'playtest.log').splitlines()
    game = read_log(report, 'game.log')
    terminal = next((line for line in reversed(playtest) if LAUNCH_PASS in line or NATIVE_EXIT in line), '')
    if LAUNCH_PASS in terminal:
        outcome, example = 'pass', None
    elif terminal or re.search(r'^BUILD FAILED\b', game, re.M):
        outcome, example = deep_dive_failure(report) or forest_fire_failure(report) or failure(
            playtest, read_log(report, 'controller.log'), game,
            read_log(report, 'mushroom-invariant-violation'),
            launched=bool(status or any(STAGE.search(line) for line in playtest)),
        )
    else:
        return None

    launch = metadata(read_log(report, 'campaign-launch'))
    original = read_log(report, 'source-root').strip()
    revision = REVISION.search(read_log(report, 'source-build.txt'))
    stage = next((match[1] for line in playtest if (match := STAGE.search(line))), None)
    tick = next((int(match[1]) for line in playtest if (match := TICK_RATE.search(line))), None)
    return Run(
        f'mac:{report.name}', revision[1] if revision else None, launch.get('stage') or stage, None,
        'pool' if 'mushroom-pool-' in original or (report / 'side-trip-origin').is_file() else 'manual',
        outcome, normalize_category(example) if example else None, str(report),
        tick, timestamp(terminal), example,
    )


def windows_report(snapshot, item):
    run = item.get('run') or ''
    if not run.startswith('expedition-survival.win-') or not REPORT_NAME.fullmatch(run):
        return None
    if item.get('worker_running') or item.get('bridge_listening'):
        return None
    status = item.get('status')
    lines = [line for line in (item.get('latest') or []) if isinstance(line, str)]
    verified = last_matching(lines, LAUNCH_PASS)
    if status == 'finished' and verified:
        outcome, example, terminal = 'pass', None, verified
    elif status in TERMINAL_FAILURES:
        outcome, example = failure(
            lines, launched=status != 'launch_failed' and bool(item.get('controller')),
            fallback=item.get('terminal_reason') or '',
        )
        terminal = (last_matching(lines, NATIVE_EXIT) or last_matching(lines, ARCHIVED_SAVE)
                    or last_matching(lines, STOP))
    else:
        return None
    stage = STAGE.search(item.get('controller') or '')
    launch = (item.get('quest_source') or {}).get('launch') or {}
    tick = next((int(match[1]) for line in lines if (match := TICK_RATE.search(line))), None)
    return Run(
        f'windows:{run}', item.get('revision') or None, launch.get('stage') or (stage[1] if stage else None),
        None, 'pool', outcome, normalize_category(example) if example else None,
        f'{snapshot}#{run}', tick, timestamp(item.get('finished_utc')) or timestamp(terminal), example,
    )


def historical_reports(path):
    path = path.resolve(strict=True)
    if path.is_file():
        snapshot = json.loads(path.read_text(encoding='utf-8-sig'))
        for item in snapshot['runs']:
            yield 'windows', windows_report(path, item)
        return
    reports = [path] if REPORT_NAME.fullmatch(path.name) else sorted(path.iterdir())
    for report in reports:
        # Checkpoint directories share the archive but don't represent launches.
        if report.is_dir() and REPORT_NAME.fullmatch(report.name):
            yield 'mac', mac_report(report)
