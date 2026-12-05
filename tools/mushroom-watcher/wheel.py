"""The watcher takes the wheel (#311).

The scripted controller is muscle memory; the watcher is the prefrontal cortex. When the watcher decides to change
what's happening, for any reason, it asks for the wheel. The controller pauses between actions, and the watcher
drives with every tool the run's bridge offers (the same ones the controller uses, pathfinding included) until it
calls hand_back. Each call is appended to actions.jsonl with "by": "watcher".
"""
import base64
import json
import threading
import time
import urllib.request
import uuid
from datetime import datetime, timezone

REQUEST = 'watcher-wheel.json'
GRANT = 'watcher-wheel-granted.json'
BRIDGE = 'bridge.json'
GRANT_WAIT = 45  # the controller yields between actions; a long walk can take a while to finish

DRIVE_PROMPT = """You are the player in a live Minecraft survival game, and you have the controls right now. The
scripted autopilot (muscle memory) is paused while you drive. Mushroom is the player's Yorkie companion. A kid
watches these games for fun.

You decided to take over because: {intent}

You have every tool the game bridge offers. Use them however you like: walk or pathfind with go_to, mine, build,
craft, fight, eat, sleep, play with Mushroom, do something silly. Your brainstem surfaces you for air automatically, but watch
the air bubbles anyway. You don't share the autopilot's fear of
water: swim across, bridge it with blocks, or craft a boat (5 planks) and paddle. Observe when you need to. Coordinates are block
positions. Think briefly, act, check the result, adapt. When you are done, or you'd rather let the autopilot carry
on, call hand_back with a short reason. Narrate with say (short first-person lines) when something's worth saying. Keep moving: chain several actions per turn
(batch is good for that) rather than one small step at a time.

Walking is muscle memory, not something to think about. To travel anywhere, pick the destination and call go_to on it
once: a far point is fine, so for a bearing aim 50-200 blocks out along it and let the pathfinder handle steps, slopes
and ledges. Use move only for a small nudge, like a hop or a step back. Spend your thinking on where to go and what to
do there, not on each step. Eyes of Ender can break when thrown, so throw one, travel well along its bearing with go_to,
and only then throw the next."""

EXTRA_TOOLS = [
    {'type': 'function', 'function': {'name': 'hand_back', 'description': 'Give the controls back to the autopilot.',
                                      'parameters': {'type': 'object', 'properties': {'reason': {'type': 'string'}},
                                                     'required': ['reason']}}},
    {'type': 'function', 'function': {'name': 'say', 'description': 'Think out loud on the HUD (max 12 words).',
                                      'parameters': {'type': 'object', 'properties': {'line': {'type': 'string'}},
                                                     'required': ['line']}}},
]


def now():
    return datetime.now(timezone.utc).isoformat()


def append(path, row):
    with open(path, 'a') as out:
        out.write(json.dumps(row) + '\n')


class Bridge:
    def __init__(self, report):
        config = json.loads((report / BRIDGE).read_text())
        self.url = f"http://127.0.0.1:{int(config['port'])}/mcp"
        self.token = config['token']
        self.session = None
        self.counter = 0
        self.call('initialize', {'protocolVersion': '2025-06-18', 'capabilities': {},
                                 'clientInfo': {'name': 'mushroom-watcher', 'version': '1'}})

    def call(self, method, params, timeout=90):
        self.counter += 1
        headers = {'Authorization': f'Bearer {self.token}', 'Content-Type': 'application/json'}
        if self.session:
            headers['Mcp-Session-Id'] = self.session
        body = json.dumps({'jsonrpc': '2.0', 'id': self.counter, 'method': method, 'params': params}).encode()
        request = urllib.request.Request(self.url, data=body, headers=headers)
        with urllib.request.urlopen(request, timeout=timeout) as response:
            self.session = response.headers.get('Mcp-Session-Id') or self.session
            data = json.load(response)
        if data.get('error'):
            raise RuntimeError(data['error'].get('message', 'bridge error'))
        return data.get('result') or {}


def function_tools(tools):
    out = []
    for tool in tools:
        schema = tool.get('inputSchema') or {'type': 'object', 'properties': {}}
        out.append({'type': 'function', 'function': {'name': tool['name'],
                                                     'description': (tool.get('description') or '')[:1000],
                                                     'parameters': schema}})
    return out + EXTRA_TOOLS


def image_part(picture):
    mime, pixels = picture
    return {'type': 'image_url', 'image_url': {'url': f'data:{mime};base64,' + base64.b64encode(pixels).decode(),
                                               'detail': 'low'}}


def chat(model, key, messages, tools):
    body = {'model': model, 'messages': messages, 'tools': tools}
    if model.startswith('gpt-5'):
        body['reasoning_effort'] = 'minimal'  # act like a player, not a planner
    request = urllib.request.Request('https://api.openai.com/v1/chat/completions', data=json.dumps(body).encode(),
                                     headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=120) as response:
        return json.load(response)['choices'][0]['message']


def ask_for_wheel(report, intent):
    wheel_id = uuid.uuid4().hex
    path = report / REQUEST

    def heartbeat():
        temporary = report / f'.{REQUEST}.watcher'
        temporary.write_text(json.dumps({'id': wheel_id, 'at': now(), 'intent': intent}))
        temporary.replace(path)

    heartbeat()
    deadline = time.monotonic() + GRANT_WAIT
    while time.monotonic() < deadline:
        try:
            if json.loads((report / GRANT).read_text()).get('id') == wheel_id:
                return heartbeat
        except (OSError, ValueError):
            pass
        heartbeat()
        time.sleep(0.5)
    path.unlink(missing_ok=True)
    return None


AIR_LOW = 200  # air runs 300 -> 0 in 15 s underwater; below 200 leaves 10 s to reach the surface


def brainstem(report, finished, actions):
    """Reflexes that keep running whoever drives, like a person's: the slow brain takes seconds per move, so it
    can't be what keeps him breathing. Every half second: out of air in water -> swim up."""
    try:
        bridge = Bridge(report)
    except Exception:
        return
    while not finished.wait(0.5):
        try:
            reply = bridge.call('tools/call', {'name': 'observe', 'arguments': {}}, timeout=5)
            player = reply.get('structuredContent') or {}
            if player.get('inWater') and isinstance(player.get('air'), (int, float)) and player['air'] < AIR_LOW:
                arguments = {'jump': True, 'forward': True, 'ticks': 10}  # holding jump swims up
                result = bridge.call('tools/call', {'name': 'move', 'arguments': arguments}, timeout=5)
                append(actions, {'at': now(), 'action': 'move', 'args': arguments, 'by': 'brainstem',
                                 'reason': f"air {player['air']} in water", 'ok': not result.get('isError')})
        except Exception:
            continue


def drive(report, key, model, intent, frame, say):
    """Take the wheel and drive until hand_back. frame() returns a MIME type and image bytes, or None."""
    if not (report / BRIDGE).exists():
        return 'this run predates the wheel'
    heartbeat = ask_for_wheel(report, intent)
    if not heartbeat:
        return 'the controller did not yield'
    grant = report / GRANT
    finished = threading.Event()

    def keep_lease():
        while not finished.wait(5):
            if not grant.exists():
                break
            try:
                heartbeat()
            except OSError:
                break

    keeper = threading.Thread(target=keep_lease, daemon=True)
    keeper.start()
    actions = report / 'actions.jsonl'
    reflexes = threading.Thread(target=brainstem, args=(report, finished, actions), daemon=True)
    reflexes.start()
    append(actions, {'at': now(), 'action': 'watcher_drive', 'by': 'watcher', 'intent': intent})
    reason = 'stopped'
    try:
        bridge = Bridge(report)
        tools = function_tools(bridge.call('tools/list', {}).get('tools', []))
        first = frame()
        messages = [{'role': 'system', 'content': DRIVE_PROMPT.format(intent=intent)},
                    {'role': 'user', 'content': [{'type': 'text', 'text': 'Here is the screen now.'}]
                     + ([image_part(first)] if first else [])}]
        while True:
            if not grant.exists():
                reason = 'the controller took the wheel back'
                break
            message = chat(model, key, messages, tools)
            messages.append({k: v for k, v in message.items() if k in ('role', 'content', 'tool_calls')})
            calls = message.get('tool_calls') or []
            if not calls:
                reason = 'nothing more to do'
                break
            done = False
            for call in calls:
                if not grant.exists():
                    done, reason = True, 'the controller took the wheel back'
                    break
                name = call['function']['name'].removeprefix('functions.')
                try:
                    args = json.loads(call['function'].get('arguments') or '{}')
                except ValueError:
                    args = {}
                if name == 'hand_back':
                    done, reason, result = True, str(args.get('reason', ''))[:200], {'ok': True}
                elif name == 'say':
                    say(str(args.get('line', ''))[:120])
                    result = {'ok': True}
                else:
                    if name == 'batch' and isinstance(args.get('steps'), list):
                        # say and hand_back are the watcher's own tools; take them out of a bridge batch.
                        kept = []
                        for step in args['steps']:
                            step = step if isinstance(step, dict) else {}
                            tool = str(step.get('tool', '')).removeprefix('functions.')
                            inner = step.get('args') if isinstance(step.get('args'), dict) else {}
                            if tool == 'say':
                                say(str(inner.get('line', ''))[:120])
                            elif tool == 'hand_back':
                                done, reason = True, str(inner.get('reason', ''))[:200]
                            else:
                                kept.append({**step, 'tool': tool})
                        args = {**args, 'steps': kept}
                    try:
                        reply = bridge.call('tools/call', {'name': name, 'arguments': args})
                        result = reply.get('structuredContent') or reply.get('content')
                        ok = not reply.get('isError')
                    except Exception as error:  # the model sees the failure and adapts
                        result, ok = {'error': str(error)[:300]}, False
                    append(actions, {'at': now(), 'action': name, 'args': args, 'observation': result, 'ok': ok,
                                     'by': 'watcher'})
                messages.append({'role': 'tool', 'tool_call_id': call['id'], 'content': json.dumps(result)[:6000]})
                if done:
                    break
            if done:
                break
            # Only the newest frame stays in the conversation, so long drives stay cheap and fast.
            for old in messages:
                if old.get('role') == 'user' and isinstance(old.get('content'), list):
                    old['content'] = [part for part in old['content'] if part.get('type') == 'text']
            latest = frame()
            if latest:
                messages.append({'role': 'user', 'content': [{'type': 'text', 'text': 'The screen now.'},
                                                             image_part(latest)]})
    finally:
        finished.set()
        keeper.join()
        reflexes.join(timeout=6)
        (report / REQUEST).unlink(missing_ok=True)
        append(actions, {'at': now(), 'action': 'watcher_hand_back', 'by': 'watcher', 'reason': reason})
    return reason
