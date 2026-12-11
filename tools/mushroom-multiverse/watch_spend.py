"""The local OpenAI watcher budget shared by its callers and both settings surfaces."""
from datetime import date
import json
import math
import os
from pathlib import Path
import plistlib
import sys
import tempfile


DEFAULT_LIMIT = 3.0
LOOK_ALLOWANCE = 1.25


def read_object(path):
    try:
        value = json.loads(path.read_text())
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def checked_usd(amount):
    if isinstance(amount, bool):
        raise ValueError('Enter a nonnegative amount in USD.')
    try:
        amount = float(amount)
    except (TypeError, ValueError, OverflowError):
        raise ValueError('Enter a nonnegative amount in USD.') from None
    if not math.isfinite(amount) or amount < 0:
        raise ValueError('Enter a nonnegative amount in USD.')
    return amount


def settings_path(home):
    return home / 'brain/openai-budget.json'


def legacy_watcher_limit():
    if sys.platform == 'darwin':
        agent = Path.home() / 'Library/LaunchAgents/com.alicon.mushroom-watch-all.plist'
        try:
            with agent.open('rb') as source:
                job = plistlib.load(source)
            return job.get('EnvironmentVariables', {}).get('MUSHROOM_WATCH_DAILY_USD')
        except (OSError, ValueError, TypeError, AttributeError):
            pass
    return None


def limit(home):
    configured = read_object(settings_path(home)).get('daily_usd')
    try:
        return checked_usd(configured)
    except ValueError:
        pass
    try:
        return checked_usd(os.environ.get('MUSHROOM_WATCH_DAILY_USD'))
    except ValueError:
        pass
    try:
        return checked_usd(legacy_watcher_limit())
    except ValueError:
        return DEFAULT_LIMIT


def set_limit(home, amount):
    amount = checked_usd(amount)
    path = settings_path(home)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as stage:
        temporary = Path(stage.name)
        try:
            json.dump({'daily_usd': amount}, stage)
            stage.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def ledger(home, day=None):
    return home / 'brain/spend' / f'{day or date.today().isoformat()}.json'


def spent(home, day=None):
    value = read_object(ledger(home, day)).get('usd', 0)
    try:
        return checked_usd(value)
    except ValueError:
        return 0.0


def phase(used, daily_limit):
    if used >= daily_limit * LOOK_ALLOWANCE:
        return 'paused'
    if used >= daily_limit:
        return 'looks-only'
    return 'available'


def snapshot(home):
    daily_limit = limit(home)
    used = spent(home)
    mode = phase(used, daily_limit)
    return {'daily_usd': daily_limit, 'spent_usd': used, 'phase': mode,
            'look_ceiling_usd': daily_limit * LOOK_ALLOWANCE}
