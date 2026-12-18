"""A daily spending cap for the watcher's model calls, so the brains stay inside the owner's monthly API credit.

Every call goes through call(). It records the call's real token usage and costs it with PRICES. The day's spend is
kept per host in QA_HOME/brain/spend/<date>.json, shared by every watcher process on the machine. The cap is
the local OpenAI watcher budget (or MUSHROOM_WATCH_DAILY_USD when no setting has been saved):
  - under the cap: everything runs;
  - at the cap: only 'look' calls run (cheap fast-brain commentary). Driving, the slow brain and sleep wait;
  - at 1.25 times the cap: OpenAI API calls pause until the next local day.
"""
import fcntl
import json
import os
import sys
import urllib.request
from pathlib import Path

try:
    import watch_spend
except ModuleNotFoundError:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mushroom-multiverse'))
    import watch_spend


FAST_MODEL = 'gpt-5.4-mini'
SLOW_MODEL = 'gpt-5.4'

# USD per million tokens: (input, cached input, output). Override with MUSHROOM_WATCH_PRICES as JSON.
PRICES = {FAST_MODEL: (0.75, 0.075, 4.50), SLOW_MODEL: (2.50, 0.25, 15.00),
          'gpt-5-mini': (0.25, 0.025, 2.0), 'gpt-5-nano': (0.05, 0.005, 0.4), 'gpt-5': (1.25, 0.125, 10.0),
          'codex': (0.0, 0.0, 0.0), 'agy': (0.0, 0.0, 0.0)}
ESSENTIAL = {'look'}

_QA_TOOLS = Path(__file__).resolve().parents[1] / 'mushroom-qa'
if _QA_TOOLS.is_dir() and str(_QA_TOOLS) not in sys.path:
    sys.path.insert(0, str(_QA_TOOLS))
try:
    import agy_harness
except ImportError:
    agy_harness = None
try:
    import live_telemetry
except ImportError:
    live_telemetry = None


class OverBudget(RuntimeError):
    pass


def qa_home():
    if override := os.environ.get('MUSHROOM_QA_HOME'):
        return Path(override).expanduser()
    if sys.platform == 'linux':
        return Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share') / 'MushroomQA'
    return Path.home() / 'Library/Application Support/MushroomQA'


def cap():
    return watch_spend.limit(qa_home())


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
    return watch_spend.ledger(qa_home(), day)


def spent(day=None):
    return watch_spend.spent(qa_home(), day)


def allows(kind):
    mode = watch_spend.phase(spent(), cap())
    return mode == 'available' or (mode == 'looks-only' and kind in ESSENTIAL)


def reserve_review(pattern, claim):
    """Admit one subscription review per public failure pattern, including across restarts."""
    if len(pattern) != 64 or any(c not in '0123456789abcdef' for c in pattern):
        raise ValueError('Invalid review fingerprint')
    path = qa_home() / 'tight-loop' / 'review-patterns' / pattern
    # Only the existing worker may retry an interrupted launch. The worker folder
    # lock serializes that claim and a saved answer always bypasses admission.
    retry = path.is_file()
    if retry and path.read_text().strip() != claim:
        return 'repeat'
    if not allows('review'):
        return 'budget'
    if retry:
        record('subscription', 'review', {})
        return 'reserved'
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with path.open('x') as marker:
            marker.write(claim + '\n')
    except FileExistsError:
        return 'repeat'
    # This is a launch reservation for an existing CLI worker. It uses no API tokens.
    try:
        record('subscription', 'review', {})
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return 'reserved'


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
        day.setdefault('calls', {})
        day.setdefault('by_kind', {})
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
AGY = os.environ.get('MUSHROOM_WATCH_AGY') or (agy_harness.agy_binary() if agy_harness else str(Path.home() / '.local/bin/agy'))


def _shared_inference():
    if agy_harness is not None:
        return agy_harness.read_inference_config(qa_home())
    try:
        data = json.loads((qa_home() / 'inference.json').read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def via_agy(kind):
    if not (AGY and os.access(AGY, os.X_OK)):
        return False
    all_via = (os.environ.get('MUSHROOM_WATCH_VIA') or '').strip().lower()
    if all_via in ('agy', 'antigravity'):
        return True
    slow_via = (os.environ.get('MUSHROOM_WATCH_SLOW_VIA') or '').strip().lower()
    if kind in SLOW:
        if slow_via:
            return slow_via in ('agy', 'antigravity')
        if agy_harness is not None:
            return agy_harness.selected_harness(qa_home()) == 'agy'
        raw = str(_shared_inference().get('harness') or '').strip().lower()
        return raw in ('agy', 'antigravity')
    shared = _shared_inference()
    raw = str(shared.get('harness') or '').strip().lower()
    return raw in ('agy', 'antigravity') and shared.get('watcher_all') is True


def via_codex(kind):
    if via_agy(kind):
        return False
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


def _finish_cli_reply(text, model_name):
    text = text.strip()
    if text.startswith('```'):
        text = text.strip('`').partition('\n')[2].rsplit('```', 1)[0].strip()
    message = {'role': 'assistant', 'content': text}
    try:
        parsed = json.loads(text)
    except ValueError:
        parsed = None
    if isinstance(parsed, dict) and parsed.get('skill_calls'):
        calls = parsed.pop('skill_calls')
        message['content'] = json.dumps(parsed)
        message['tool_calls'] = [{'id': f'{model_name}-{i}', 'type': 'function', 'function': {
            'name': call['name'], 'arguments': json.dumps(call.get('arguments', {}))}} for i, call in enumerate(calls)]
    return {'model': model_name, 'choices': [{'message': message}], 'usage': {}}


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
        text = answer.read_text()
    return _finish_cli_reply(text, 'codex')


def agy_call(body, timeout, kind='deep'):
    import subprocess
    import tempfile
    with tempfile.TemporaryDirectory() as folder:
        prompt, images = codex_prompt(body, folder)
        if agy_harness is not None:
            model, effort = agy_harness.agy_model_and_effort(
                qa_home(), role=kind, model_env=f'MUSHROOM_WATCH_{kind.upper()}_AGY_MODEL',
            )
            text, _, _, error = agy_harness.run_agy(
                prompt, folder, max(timeout, 240 if kind in SLOW else 90),
                binary=AGY, model=model, effort=effort, access='read-only',
                output_format='json', images=images, add_dirs=[folder],
            )
            if error or not text:
                raise RuntimeError(f'Antigravity (agy) watcher call failed: {error or "empty response"}')
        else:
            if images:
                prompt += '\n\nAttached image files (inspect them with read_file/view_file before answering):\n' + '\n'.join(f'- {img}' for img in images)
            default_model = 'gemini-4-neon-high' if kind in SLOW else 'gemini-4-carbon-low'
            model = os.environ.get(f'MUSHROOM_WATCH_{kind.upper()}_AGY_MODEL', default_model)
            argv = [AGY, '--disable-slash-commands', '--input-format', 'text', '--output-format', 'json',
                    '--model', model, '--sandbox', '--add-dir', folder]
            completed = subprocess.run(argv, cwd=folder, input=prompt, text=True, capture_output=True,
                                       timeout=max(timeout, 240 if kind in SLOW else 90), check=True)
            envelope = json.loads(completed.stdout.strip().splitlines()[-1])
            if envelope.get('status') not in (None, 'SUCCESS'):
                raise RuntimeError(f'Antigravity (agy) watcher call failed: {envelope.get("error") or envelope.get("status")}')
            text = envelope.get('response', '')
    return _finish_cli_reply(text, 'agy')


def call(body, key, timeout, kind, *, target_id=None, subsystem=None, lane=None):
    """POST a chat completion if today's budget allows this kind of call, and record what it cost."""
    call_target = target_id or os.environ.get('MUSHROOM_WATCH_TARGET') or None
    call_subsystem = subsystem or ('sleep-consolidation' if kind == 'sleep' else 'watcher')

    def _track(harness_name, model_name, effort_name=None):
        if live_telemetry is None:
            from contextlib import nullcontext
            return nullcontext()
        return live_telemetry.active_call(
            qa_home(),
            subsystem=call_subsystem,
            role=kind,
            harness=harness_name,
            model=model_name,
            effort=effort_name,
            target_id=call_target,
            lane=lane,
            stage=kind,
            timeout_s=timeout,
        )

    if via_agy(kind):
        model_name, effort_name = (
            agy_harness.agy_model_and_effort(qa_home(), role=kind, model_env=f'MUSHROOM_WATCH_{kind.upper()}_AGY_MODEL')
            if agy_harness is not None
            else (os.environ.get(f'MUSHROOM_WATCH_{kind.upper()}_AGY_MODEL', 'gemini-4-neon-high' if kind in SLOW else 'gemini-4-carbon-low'), None)
        )
        with _track('agy', model_name, effort_name):
            reply = agy_call(body, timeout, kind)
        record('agy', kind, {})
        return dict(reply, backend_model=model_name, backend_effort=effort_name)
    if via_codex(kind):
        model_name, effort_name = CODEX_MODELS.get(kind, CODEX_MODELS['deep'])
        with _track('codex', model_name, effort_name):
            reply = codex_call(body, timeout, kind)
        record('codex', kind, {})
        return dict(reply, backend_model=model_name, backend_effort=effort_name)
    if not allows(kind):
        raise OverBudget(f'daily watcher budget reached (${spent():.2f} of ${cap():.2f}); {kind} waits for tomorrow')
    if body.get('model', '').startswith('gpt-5.4') and body.get('reasoning_effort') == 'minimal':
        body = {**body, 'reasoning_effort': 'none'}
    request = urllib.request.Request('https://api.openai.com/v1/chat/completions', data=json.dumps(body).encode(),
                                     headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
    with _track('openai', body.get('model') or FAST_MODEL, body.get('reasoning_effort')):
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
