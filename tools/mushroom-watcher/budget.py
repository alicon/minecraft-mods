"""A daily spending cap for the watcher's model calls, so the brains stay inside the owner's monthly API credit.

Every call goes through call(). It records the call's real token usage and costs it with PRICES. The day's spend is
kept per host in QA_HOME/brain/spend/<date>.json, shared by every watcher process on the machine. The cap is
MUSHROOM_WATCH_DAILY_USD per host (default 3, so two hosts stay under about $180 a month):
  - under the cap: everything runs;
  - at the cap: only 'look' calls run (cheap fast-brain commentary). Driving, the slow brain and sleep wait;
  - at 1.25 times the cap: nothing runs until tomorrow (local time).
"""
import datetime
import fcntl
import json
import os
import sys
import urllib.request
from pathlib import Path

# USD per million tokens: (input, cached input, output). Override with MUSHROOM_WATCH_PRICES as JSON.
PRICES = {'gpt-5-mini': (0.25, 0.025, 2.0), 'gpt-5-nano': (0.05, 0.005, 0.4), 'gpt-5': (1.25, 0.125, 10.0)}
ESSENTIAL = {'look'}


class OverBudget(RuntimeError):
    pass


def qa_home():
    if override := os.environ.get('MUSHROOM_QA_HOME'):
        return Path(override).expanduser()
    if sys.platform == 'linux':
        return Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share') / 'MushroomQA'
    return Path.home() / 'Library/Application Support/MushroomQA'


def cap():
    try:
        return float(os.environ.get('MUSHROOM_WATCH_DAILY_USD', '3'))
    except ValueError:
        return 3.0


def prices(model):
    table = {**PRICES, **json.loads(os.environ.get('MUSHROOM_WATCH_PRICES', '{}'))}
    for name in sorted(table, key=len, reverse=True):  # gpt-5-mini before gpt-5
        if model.startswith(name):
            return table[name]
    return table['gpt-5']


def cost(model, usage):
    price_in, price_cached, price_out = prices(model)
    prompt = usage.get('prompt_tokens') or 0
    cached = (usage.get('prompt_tokens_details') or {}).get('cached_tokens') or 0
    output = usage.get('completion_tokens') or 0
    return ((prompt - cached) * price_in + cached * price_cached + output * price_out) / 1e6


def ledger(day=None):
    return qa_home() / 'brain' / 'spend' / f'{day or datetime.date.today().isoformat()}.json'


def spent(day=None):
    try:
        return json.loads(ledger(day).read_text()).get('usd', 0.0)
    except (OSError, ValueError):
        return 0.0


def allows(kind):
    used, limit = spent(), cap()
    if used >= limit * 1.25:
        return False
    return used < limit or kind in ESSENTIAL


def record(model, kind, usage):
    path = ledger()
    path.parent.mkdir(parents=True, exist_ok=True)
    amount = cost(model, usage or {})
    with open(path.with_suffix('.lock'), 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            day = json.loads(path.read_text())
        except (OSError, ValueError):
            day = {'usd': 0.0, 'calls': {}, 'by_kind': {}}
        day['usd'] = round(day['usd'] + amount, 6)
        day['calls'][kind] = day['calls'].get(kind, 0) + 1
        day['by_kind'][kind] = round(day['by_kind'].get(kind, 0.0) + amount, 6)
        temporary = path.with_name('.' + path.name + '.tmp')
        temporary.write_text(json.dumps(day, indent=1))
        temporary.replace(path)
    return amount


def call(body, key, timeout, kind):
    """POST a chat completion if today's budget allows this kind of call, and record what it cost."""
    if not allows(kind):
        raise OverBudget(f'daily watcher budget reached (${spent():.2f} of ${cap():.2f}); {kind} waits for tomorrow')
    request = urllib.request.Request('https://api.openai.com/v1/chat/completions', data=json.dumps(body).encode(),
                                     headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        reply = json.load(response)
    record(body.get('model', ''), kind, reply.get('usage'))
    return reply


def only_latest_screens(messages):
    """Drop screenshots from all but the newest user message: the model needs the screen now, not every old one."""
    last = max((i for i, m in enumerate(messages) if m.get('role') == 'user' and isinstance(m.get('content'), list)),
               default=None)
    out = []
    for i, message in enumerate(messages):
        if i != last and message.get('role') == 'user' and isinstance(message.get('content'), list):
            parts = [p for p in message['content'] if p.get('type') != 'image_url']
            if len(parts) != len(message['content']):
                parts = parts + [{'type': 'text', 'text': '(an older screenshot was here)'}]
            message = {**message, 'content': parts}
        out.append(message)
    return out
