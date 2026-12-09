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
PRICES = {'gpt-5-mini': (0.25, 0.025, 2.0), 'gpt-5-nano': (0.05, 0.005, 0.4), 'gpt-5': (1.25, 0.125, 10.0),
          'codex': (0.0, 0.0, 0.0)}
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


# Calls that can take their time go through Codex on the owner's ChatGPT plan, so the OpenAI API credit pays only
# for the fast brain's quick looks and steering (owner, 2026-12-08). MUSHROOM_WATCH_SLOW_VIA=openai restores the API.
SLOW = {'deep', 'sleep'}
# The stuck-and-settled planner needs an answer in seconds, so it gets the coach's proven fast pairing (about 5 s with
# screenshots); between-game lessons can take their time with the stronger model.
CODEX_MODELS = {'deep': (os.environ.get('MUSHROOM_WATCH_DEEP_CODEX_MODEL', 'gpt-6.1-terra'), 'low'),
                'sleep': (os.environ.get('MUSHROOM_WATCH_SLEEP_CODEX_MODEL', 'gpt-6.2-sol'), 'medium')}
CODEX = os.environ.get('MUSHROOM_WATCH_CODEX',
                       '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex')


def via_codex(kind):
    return kind in SLOW and os.environ.get('MUSHROOM_WATCH_SLOW_VIA', 'codex') == 'codex' and os.access(CODEX, os.X_OK)


def codex_prompt(body, folder):
    """The chat body as one Codex prompt plus image files; tool offers become a JSON field to fill in."""
    import base64
    lines, images = [], []
    for message in body.get('messages', []):
        content = message.get('content')
        for part in content if isinstance(content, list) else [{'type': 'text', 'text': content or ''}]:
            if part.get('type') == 'text':
                lines.append(part['text'])
            elif part.get('type') == 'image_url':
                url = part['image_url']['url']
                head, _, data = url.partition(',')
                path = Path(folder) / f'frame-{len(images)}.{"jpg" if "jpeg" in head else "png"}'
                path.write_bytes(base64.b64decode(data))
                images.append(str(path))
                lines.append(f'(image {len(images)} attached)')
    if body.get('tools'):
        offers = [{'name': tool['function']['name'], 'description': tool['function'].get('description', ''),
                   'parameters': tool['function'].get('parameters', {})} for tool in body['tools']]
        lines.append('You may also call at most one of these skills by adding "skill_calls": [{"name": ..., '
                     '"arguments": {...}}] to your JSON: ' + json.dumps(offers))
    if body.get('response_format', {}).get('type') == 'json_object' or body.get('tools'):
        lines.append('Reply with only the JSON object, no prose and no code fences.')
    return '\n\n'.join(lines), images


def codex_call(body, timeout, kind='deep'):
    import subprocess
    import tempfile
    with tempfile.TemporaryDirectory() as folder:
        prompt, images = codex_prompt(body, folder)
        answer = Path(folder) / 'answer.txt'
        argv = [CODEX, 'exec', '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only',
                '-C', folder, '-o', str(answer)]
        model, effort = CODEX_MODELS.get(kind, CODEX_MODELS['deep'])
        argv += ['-m', model, '-c', f'model_reasoning_effort={effort!r}']
        for image in images:
            argv += ['-i', image]
        subprocess.run([*argv, '-'], input=prompt, text=True, capture_output=True, timeout=max(timeout, 240), check=True)
        text = answer.read_text().strip()
    if text.startswith('```'):
        text = text.strip('`').partition('\n')[2].rsplit('```', 1)[0]
    message = {'role': 'assistant', 'content': text}
    try:
        parsed = json.loads(text)
    except ValueError:
        parsed = None
    if isinstance(parsed, dict) and parsed.get('skill_calls'):
        calls = parsed.pop('skill_calls')
        message['content'] = json.dumps(parsed)
        message['tool_calls'] = [{'id': f'codex-{i}', 'type': 'function', 'function': {
            'name': call['name'], 'arguments': json.dumps(call.get('arguments', {}))}} for i, call in enumerate(calls)]
    return {'model': 'codex', 'choices': [{'message': message}], 'usage': {}}


def call(body, key, timeout, kind):
    """POST a chat completion if today's budget allows this kind of call, and record what it cost."""
    if via_codex(kind):
        reply = codex_call(body, timeout, kind)
        record('codex', kind, {})
        return reply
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
