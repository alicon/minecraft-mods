"""The watcher takes the wheel (#311).

The scripted controller is muscle memory; the watcher is the prefrontal cortex. When the watcher decides to change
what's happening, for any reason, it asks for the wheel. The controller pauses between actions, and the watcher
drives with every tool the run's bridge offers (the same ones the controller uses, pathfinding included) until it
calls hand_back. Each call is appended to actions.jsonl with "by": "watcher".
"""
import base64
import json

import budget
import walk_handoff
import math
import threading
import time
import urllib.request
import uuid
from datetime import datetime, timezone

REQUEST = 'watcher-wheel.json'
GRANT = 'watcher-wheel-granted.json'
BRIDGE = 'bridge.json'
GRANT_WAIT = 45  # the controller yields between actions; a long walk can take a while to finish
NUDGE_TICKS = 6  # keep raw steps within the two blocks of footing checked by drop_refusal
LOCAL_WALK_BLOCKS = 16

DRIVE_PROMPT = """You are the player in a live Minecraft survival game, and you have the controls right now. The
scripted autopilot (muscle memory) is paused while you drive. Mushroom is the player's Yorkie companion. A kid
watches these games for fun.

You decided to take over because: {intent}

You have every tool the game bridge offers. Use them however you like: walk or pathfind with go_to, mine, build,
craft, fight, eat, sleep, play with Mushroom, do something silly. Your brainstem surfaces you for air automatically, but watch
the air bubbles anyway. You don't share the autopilot's fear of
water: swim across, bridge it with blocks, or craft a boat (5 planks) and paddle. Observe when you need to. Coordinates are block
positions. Think briefly, act, check the result, adapt. When you are done, or you'd rather let the autopilot carry
on, call hand_back with a short reason. A move result marked "felt" means you pushed against something you can't
see: don't repeat it, go another way or break through. Narrate with say (short first-person lines) when something's worth saying. Keep moving: chain several actions per turn
(batch is good for that) rather than one small step at a time.

Use one go_to per batch for nearby ground within {walk_blocks} blocks. It can walk straight into a drop.
Give Rules the controls for longer travel so it can choose a route across the terrain.
Use move on its own for a small nudge of at most six ticks, like a hop or a step back.
Step onto other footing before breaking the block under you. Hand back to Rules for a checked descent.
After throwing an Eye of Ender, let Rules follow the bearing before throwing another.
For a shot or throw use the shoot_at or throw skill, or pass the target to
use_item. can_reach and observe.reachability tell you where terrain blocks an attack. Change your position
when a target is blocked. If Mushroom has been told to stay, let the autopilot decide when to call him back."""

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


def tail(path, count):
    try:
        with open(path, errors='ignore') as handle:
            rows = [json.loads(line) for line in handle if line.strip()]
    except (OSError, ValueError):
        return []
    return rows[-count:]


def route_knowledge(actions):
    """What the Eye of Ender route already worked out, so the driver doesn't throw it away.

    FjKmeV: two Eyes crossed at (-1148, 884) to the west; the watcher took the wheel without being told, threw eight
    more Eyes and drove 300 blocks east until the run ran out of Eyes.
    """
    rows = [row for row in tail(actions, 20000) if row.get('action') == 'eye_route']
    fix = next((row['value'] for row in reversed(rows) if row.get('kind') == 'fix'
                and isinstance(row.get('value'), dict) and 'x' in row['value']), None)
    if fix:
        return (f"The Eyes thrown so far cross near x={fix['x']:.0f}, z={fix['z']:.0f}: the stronghold is there. "
                'Hand back to let Rules travel toward that point; only throw another Eye once you are within about 40 blocks of it.')
    bearing = next((row['value'] for row in reversed(rows) if row.get('kind') == 'bearing'
                    and isinstance(row.get('value'), dict) and row['value'].get('bearing')), None)
    if bearing:
        origin, heading = bearing['origin'], bearing['bearing']
        target = (origin['x'] + heading['x'] * 150, origin['z'] + heading['z'] * 150)
        return (f"The last Eye flew from x={origin['x']:.0f}, z={origin['z']:.0f} toward x={target[0]:.0f}, "
                f"z={target[1]:.0f} (150 blocks along its bearing). Hand back to let Rules follow it.")
    return ''


def write_json(path, value):
    temporary = path.with_name('.' + path.name + '.tmp')
    temporary.write_text(json.dumps(value))
    temporary.replace(path)


def append(path, row):
    with open(path, 'a') as out:
        out.write(json.dumps(row) + '\n')


def skill_tool(name, description, properties, required):
    return {'type': 'function', 'function': {'name': name, 'description': description,
            'parameters': {'type': 'object', 'properties': properties, 'required': required}}}


SKILL_TOOLS = [
    skill_tool('start_skill', 'Request one Rules skill without pausing the controller.',
               {'name': {'type': 'string', 'enum': [
                   'go_to', 'eat', 'shoot_at', 'strike', 'flee_to_cover', 'pillar_up', 'bridge_across',
                   'mine_block', 'mine_vein', 'place_water', 'waterfall', 'escape_water', 'can_reach', 'throw']},
                'urgency': {'type': 'number', 'minimum': 0, 'maximum': 1,
                            'description': '0 can wait, 0.6 routine progress, 1 immediate need'},
                'args': {'type': 'object', 'description': (
                    'x,y,z for go_to, mine_block, mine_vein, and the support for place_water and waterfall. '
                    'entity_id for shoot_at or strike. can_reach and throw accept entity_id or x,y,z and projectile item ID. '
                    'height for pillar_up. direction and length for bridge_across. '
                    'For flee_to_cover give x,y,z or {} to find cover. {} for eat and escape_water.')}},
               ['name', 'args']),
    skill_tool('skill_status', 'Check a skill handle from this run.', {'handle': {'type': 'string'}}, ['handle']),
    skill_tool('cancel_skill', 'Stop a skill at the next action boundary.',
               {'handle': {'type': 'string'}}, ['handle']),
]
SKILL_TOOL_NAMES = {tool['function']['name'] for tool in SKILL_TOOLS}


class SkillMailbox:
    def __init__(self, report, history=None):
        self.history = history or {}
        self.root = report / 'skill-api'
        self.pending = {}
        self.handle = None
        self.last_result = None

    @property
    def available(self):
        return (self.root / 'requests').is_dir()

    def status(self, handle):
        if not isinstance(handle, str) or len(handle) != 32 or any(c not in '0123456789abcdef' for c in handle):
            return {'error': 'Invalid skill handle'}
        try:
            return json.loads((self.root / 'statuses' / handle).read_text())
        except FileNotFoundError:
            try:
                request = json.loads((self.root / 'requests' / handle).read_text())
            except FileNotFoundError:
                return {'error': 'Unknown skill handle'}
            pending = time.time() - request['at'] / 1000 <= 30 and not (self.root / 'cancels' / handle).exists()
            state = 'queued' if pending else 'cancelled'
            return {'handle': handle, 'name': request['name'], 'state': state}

    def active_requests(self):
        states = {source: self.status(handle) for source, handle in self.pending.items()}
        return {source: row for source, row in states.items() if row.get('state') in ('queued', 'running')}

    def context(self):
        active = self.active_requests()
        current = next((row for row in active.values() if row['state'] == 'running'), None)
        current = current or next(iter(active.values()), None) or (self.status(self.handle) if self.handle else None)
        return {'current': current, 'last_reply': self.last_result}

    def active(self):
        return bool(self.active_requests())

    def call(self, name, args, observed_at=None, source="fast"):
        if name == 'start_skill':
            pending = self.active_requests()
            if (source in pending or any(row['state'] == 'running' for row in pending.values())
                    or pending and not (self.root / 'gate-v1').is_file()):
                return {'error': 'A skill is already active', **self.context()}
            if not isinstance(args.get('name'), str) or not isinstance(args.get('args'), dict):
                return {'error': 'Supply a skill name and arguments'}
            handle = uuid.uuid4().hex
            write_json(self.root / 'requests' / handle, {'at': int(time.time() * 1000),
                                                         'observedAt': observed_at, 'source': source,
                                                         'urgency': args.get('urgency'), 'history': self.history,
                                                         'name': args['name'], 'args': args['args']})
            self.pending[source] = handle
            self.handle = handle
            return {'handle': handle, 'name': args['name'], 'state': 'queued'}
        handle = args.get('handle')
        state = self.status(handle)
        if name == 'cancel_skill' and state.get('state') in ('queued', 'running'):
            write_json(self.root / 'cancels' / handle, {'at': now()})
            return {**state, 'state': 'cancelled' if state['state'] == 'queued' else 'running',
                    'cancel_requested': True}
        return state

    def apply(self, reply, observed_at=None, source="fast"):
        used = False
        for tool in reply.pop('_skill_calls', []):
            name = tool['function']['name']
            if name not in SKILL_TOOL_NAMES:
                continue
            try:
                args = json.loads(tool['function'].get('arguments') or '{}')
                if isinstance(args, dict):
                    self.last_result = self.call(name, args, observed_at, source)
            except (OSError, ValueError) as error:
                self.last_result = {'error': str(error)[:160]}
            used = True
        return used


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


def chat(model, key, messages, tools, effort='minimal', sampler=None):
    body = {'model': model, 'messages': budget.only_latest_screens(messages), 'tools': tools}
    if model.startswith('gpt-5'):
        body['reasoning_effort'] = effort  # the fast brain acts like a player; the slow brain may think a little
    return (sampler or budget).call(body, key, 120, 'drive')['choices'][0]['message']


def ask_for_wheel(report, intent):
    wheel_id = uuid.uuid4().hex
    path = report / REQUEST

    def heartbeat():
        temporary = report / f'.{REQUEST}.watcher'
        temporary.write_text(json.dumps({'id': wheel_id, 'at': now(), 'intent': intent, 'walk_contract': 1}))
        temporary.replace(path)

    heartbeat()
    deadline = time.monotonic() + GRANT_WAIT
    while time.monotonic() < deadline:
        try:
            award = json.loads((report / GRANT).read_text())
            if award.get('id') == wheel_id:
                heartbeat.award = award
                return heartbeat
        except (OSError, ValueError):
            pass
        heartbeat()
        time.sleep(0.5)
    path.unlink(missing_ok=True)
    return None


AIR_LOW = 200  # air runs 300 -> 0 in 15 s underwater; below 200 leaves 10 s to reach the surface
HIT_FAST = 3   # hit points lost within FAST_WINDOW seconds that trigger fight or flight
FAST_WINDOW = 3
STAND_AND_FIGHT = 8  # health at or above this, with the attacker in reach, fights back; below it, runs


EYE_SPACING = 24
EYE_FIX_APPROACH = 40
# Per game, across wheel sessions: each takeover used to get one free throw (SyedXt: 6 Eyes).
LAST_EYE_THROW = {}


def route_eye_state(actions):
    """Return the latest Rules eye_route origin and stronghold fix from actions.jsonl."""
    rows = [row for row in tail(actions, 20000) if row.get('action') == 'eye_route']
    fix = next((row['value'] for row in reversed(rows) if row.get('kind') == 'fix'
                and isinstance(row.get('value'), dict) and 'x' in row['value'] and 'z' in row['value']), None)
    bearing = next((row['value'] for row in reversed(rows) if row.get('kind') == 'bearing'
                    and isinstance(row.get('value'), dict) and isinstance(row['value'].get('origin'), dict)), None)
    origin = bearing['origin'] if bearing else None
    last_origin = (origin['x'], origin.get('y', 0), origin['z']) if origin and 'x' in origin and 'z' in origin else None
    return last_origin, fix


def eye_throw_refusal(name, held, here, last_throw, *, active_fix=None, reserve=None):
    """Eyes of Ender are the run's win condition: one throw, then travel well along it before the next."""
    if name not in ('use_item', 'throw') or not isinstance(held, dict) or held.get('id') != 'minecraft:ender_eye':
        return None
    count = held.get('count')
    if reserve is not None and isinstance(count, int) and count <= reserve:
        return (f'Refused: only {count} Eyes of Ender remain (reserve {reserve}). '
                'Do not spend more Eyes here; hand_back to Rules.')
    if active_fix and here is not None:
        to_fix = ((here[0] - active_fix['x']) ** 2 + (here[2] - active_fix['z']) ** 2) ** 0.5
        if to_fix > EYE_FIX_APPROACH:
            return (f"Refused: Eyes already cross at x={active_fix['x']:.0f}, z={active_fix['z']:.0f} "
                    f'({to_fix:.0f} blocks away). Hand back so Rules can approach within {EYE_FIX_APPROACH} '
                    'blocks before throwing another Eye.')
    if last_throw is None or here is None:
        return None
    moved = ((here[0] - last_throw[0]) ** 2 + (here[2] - last_throw[2]) ** 2) ** 0.5
    if moved >= EYE_SPACING:
        return None
    return (f'Refused: you threw an Eye of Ender only {moved:.0f} blocks from here. '
            f'Use hand_back so Rules can follow the bearing at least {EYE_SPACING} blocks before throwing another.')


SOFT = ('air', 'water', 'lava', 'fire', 'vine', 'grass', 'snow', 'torch', 'flower', 'fern')


def crossed_columns(x, z, dx, dz):
    # 0ES29G: check every column crossed, including gaps before the first full block.
    edges = {0, 1}
    for start, delta in ((x, dx), (z, dz)):
        low, high = sorted((start, start + delta))
        for boundary in range(math.floor(low) + 1, math.floor(high) + 1):
            edges.add((boundary - start) / delta)
    edges = sorted(edges)
    for a, b in zip(edges, edges[1:]):
        t = (a + b) / 2
        yield math.floor(x + dx * t), math.floor(z + dz * t)
    yield math.floor(x + dx), math.floor(z + dz)


def swept_columns(here, dx, dz):
    # The player is 0.6 blocks wide, even during a short nudge.
    return {column for ox in (-0.3, 0.3) for oz in (-0.3, 0.3)
            for column in crossed_columns(here[0] + ox, here[2] + oz, dx, dz)}


def drop_refusal(args, here, yaw, cells):
    """Look before you step: refuse a nudge toward lava or off a ledge of three blocks or more (4K2rAw)."""
    if not isinstance(args, dict):
        return None
    ticks = args.get('ticks', NUDGE_TICKS)
    if type(ticks) is not int or not 1 <= ticks <= NUDGE_TICKS:
        return f'Refused: move is limited to {NUDGE_TICKS} ticks. Use go_to for longer movement.'
    ahead = (1 if args.get('forward') else 0) - (1 if args.get('back') else 0)
    aside = (1 if args.get('right') else 0) - (1 if args.get('left') else 0)
    if not ahead and not aside:
        return None
    if here is None or yaw is None or cells is None:
        return 'Refused: footing is unverified. Observe and try again, or hand_back.'
    turn = math.radians(yaw)
    dx = -math.sin(turn) * ahead - math.cos(turn) * aside
    dz = math.cos(turn) * ahead - math.sin(turn) * aside
    norm = math.hypot(dx, dz)
    dx, dz = dx / norm, dz / norm
    blocks = {(c.get('x'), c.get('y'), c.get('z')): str(c.get('b', '')) for c in cells if isinstance(c, dict)}
    feet = math.floor(here[1] + 0.01)
    current = math.floor(here[0]), math.floor(here[2])
    entering = swept_columns(here, 2 * dx, 2 * dz) - swept_columns(here, 0, 0)
    if any('lava' in blocks.get((x, y, z), '') for x, z in entering for y in (feet, feet - 1)):
        return 'Refused: the edge of that step clips lava. Step another way, or hand_back.'
    for x, z in crossed_columns(here[0], here[2], 2 * dx, 2 * dz):
        if (x, z) == current:
            continue
        column = [blocks.get((x, feet - depth, z), 'minecraft:air') for depth in range(0, 7)]
        if any('lava' in b for b in column):
            return 'Refused: lava is right there in that direction. Step another way, or hand_back.'
        if not any(not any(soft in b for soft in SOFT) for b in column[1:4]):
            return 'Refused: that step drops three or more blocks. Step another way, or hand_back.'
    return None


def walk_destination_refusal(bridge, args):
    pos = args.get('pos')
    if not isinstance(pos, list) or len(pos) != 3 or not all(
        type(value) in (int, float) and math.isfinite(value) for value in pos
    ):
        return None
    seen = bridge.call('tools/call', {'name': 'observe', 'arguments': {}}).get('structuredContent')
    here = where(seen)
    if here is None or math.dist(here, pos) > LOCAL_WALK_BLOCKS:
        return (f'Refused: go_to needs a position within {LOCAL_WALK_BLOCKS} blocks. '
                'Choose nearby ground or hand_back to Rules for a longer route.')
    # 9BtM3d: a dry far bank doesn't make the crossing safe. Check before starting the walk.
    start = [math.floor(v) for v in here]
    target = [math.floor(v) for v in pos]
    center = [(a + b) // 2 for a, b in zip(start, target)]
    size = [2 * math.ceil(abs(a - b) / 2) + 3 for a, b in zip(start, target)]
    size[1] += 2  # Include an exposed pool one step below the bank.
    reply = bridge.call('tools/call', {'name': 'get_blocks', 'arguments': {
        'center': center, 'size': size, 'format': 'json',
    }})
    volume = reply.get('structuredContent') or {}
    if not isinstance(volume.get('cells'), list) or (volume.get('stats') or {}).get('unloadedChunks'):
        return 'Refused: the crossing is unverified. Choose closer ground or hand_back.'
    dx, dz = target[0] + 0.5 - here[0], target[2] + 0.5 - here[2]
    path = swept_columns(here, dx, dz)
    low, high = sorted((start[1], target[1]))
    floor = {(c['x'], c['z']): c['b'] for c in volume['cells'] if c['y'] == low - 1}
    if any(c.get('b') == 'minecraft:lava' and (c['x'], c['z']) in path
           and (low - 1 <= c['y'] <= high + 1
                or (c['y'] == low - 2 and floor.get((c['x'], c['z']), 'minecraft:air').endswith('air')))
           for c in volume['cells']):
        return 'Refused: the walk crosses lava. Choose a dry step around it or hand_back.'
    return None


def break_footing_refusal(bridge, args):
    # SiOcpX: keep the block under Avatar's feet. Rules can survey and execute a controlled drop.
    seen = bridge.call('tools/call', {'name': 'observe', 'arguments': {}}).get('structuredContent')
    here = where(seen)
    target = args.get('pos')
    if here is None:
        return 'Refused: footing is unverified. Observe and try again, or hand_back.'
    if not isinstance(target, list) or len(target) != 3 or not all(type(value) is int for value in target):
        return 'Refused: supply the block position so footing can be checked before breaking it.'
    x, y, z = here
    tx, ty, tz = target
    # The player's feet can overlap a support beside the block containing their center.
    if ty == math.floor(y - 0.01) and tx - 0.3 < x < tx + 1.3 and tz - 0.3 < z < tz + 1.3:
        return 'Refused: that block is under your footing. Step onto another block or hand_back for a checked descent.'
    return None


def where(observation):
    """The player's position in a bridge observation, or None."""
    if not isinstance(observation, dict):
        return None
    player = observation.get('player') if isinstance(observation.get('player'), dict) else {}
    for spot in (observation.get('position'), player.get('position')):
        if isinstance(spot, dict) and all(k in spot for k in 'xyz'):
            return (spot['x'], spot['y'], spot['z'])
        if isinstance(spot, (list, tuple)) and len(spot) == 3:
            return tuple(spot)
    return None


def efference(args, before, after):
    """Efference copy: compare the movement a command should have produced with what was felt.
    Returns a short description of the mismatch (a bump against something unseen), or None."""
    if not before or not after or not isinstance(args, dict) or (args.get('ticks') or 0) < 5:
        return None
    sideways = math.dist(before[::2], after[::2])
    rise = after[1] - before[1]
    pushing = any(args.get(k) for k in ('forward', 'back', 'left', 'right'))
    if pushing and sideways < 0.3:
        return 'pushed but did not move: something solid is in the way'
    if args.get('jump') and not pushing and rise < 0.2:
        return 'tried to go up but did not rise: something is above'
    if args.get('jump') and pushing and sideways < 0.3 and rise < 0.2:
        return 'swam or jumped but went nowhere: boxed in'
    return None


def amygdala(player, history, now_s):
    """Fight or flight. Returns a bridge call when health is falling fast, else None. No thinking involved."""
    health = player.get('health')
    if not isinstance(health, (int, float)):
        return None
    history.append((now_s, health))
    while history and now_s - history[0][0] > FAST_WINDOW:
        history.pop(0)
    lost = sum(max(0, a[1] - b[1]) for a, b in zip(history, history[1:]))
    threats = sorted((t for t in player.get('threats') or [] if isinstance(t, dict) and t.get('id') is not None),
                     key=lambda t: t.get('distance') or 99)
    if lost < HIT_FAST or not threats:
        return None
    nearest = threats[0]
    if health >= STAND_AND_FIGHT and (nearest.get('distance') or 99) <= 3.5:
        return 'fight', {'name': 'attack_entity', 'arguments': {'entityId': nearest['id']}}
    return 'flight', {'name': 'move', 'arguments': {'back': True, 'jump': True, 'ticks': 20}}


BREATH = 'minecraft:area_effect_cloud'


def breath_escape(player, clouds):
    """Step out of a lingering cloud (dragon's breath, splash potions): any player walks out of the purple at once.
    Returns move arguments heading straight away from the nearest cloud the player stands in, else None."""
    here = where(player)
    if not here:
        return None
    inside = []
    for cloud in clouds:
        pos, radius = cloud.get('pos'), cloud.get('radius')
        if not (isinstance(pos, list) and len(pos) == 3 and isinstance(radius, (int, float))):
            continue
        dx, dz = here[0] - pos[0], here[2] - pos[2]
        reach = math.hypot(dx, dz)
        if reach <= radius + 1 and -1 <= here[1] - pos[1] <= 3:
            inside.append((reach, dx, dz))
    if not inside:
        return None
    _, dx, dz = min(inside)
    if abs(dx) + abs(dz) < 0.1:
        dx = 1.0  # dead centre: any way out is shorter than staying
    return {'forward': True, 'sprint': True, 'ticks': 20, 'yaw': math.degrees(math.atan2(-dx, dz))}


def bridge_reflexes(bridge):
    try:
        result = bridge.call('tools/call', {'name': 'set_reflexes', 'arguments': {}}, timeout=5)
        return result.get('structuredContent') or {}
    except (OSError, RuntimeError, ValueError):
        return {}


ARCHERS = frozenset(('minecraft:skeleton', 'minecraft:stray', 'minecraft:bogged',
                     'minecraft:parched', 'minecraft:pillager'))


def controller_recovery(player):
    """Leave time-sensitive recovery to the controller while the Avatar is driving."""
    dimension = player.get('dimension')
    health = player.get('health')
    threats = player.get('threats') or []
    # Match the Eye route's cover threshold so the Avatar cannot drive through its recovery.
    if (dimension == 'minecraft:overworld' and isinstance(health, (int, float)) and health < 12
            and any(threat.get('type') in ARCHERS and isinstance(threat.get('distance'), (int, float))
                    and threat['distance'] <= 18 for threat in threats)):
        return 'wounded player near an archer'
    if dimension != 'minecraft:the_end':
        return None
    if player.get('inWater'):
        air = player.get('air')
        if not isinstance(air, (int, float)) or air >= AIR_LOW:
            return 'player in End water'
        return None
    if isinstance(health, (int, float)) and health < 16 and any(
            threat.get('type') == 'minecraft:enderman'
            and isinstance(threat.get('distance'), (int, float)) and threat['distance'] < 5
            for threat in threats):
        return 'player recovering from Endermen'
    return None


def brainstem(report, finished, actions, hand_back=None, active=lambda: True):
    """Reflexes that keep running whoever drives, like a person's: the slow brain takes seconds per move, so it
    can't be what keeps him alive. Every half second: out of air in water -> swim up; health falling fast with a
    threat near -> the amygdala fights back or runs."""
    try:
        bridge = Bridge(report)
    except Exception:
        return
    settings = bridge_reflexes(bridge)
    native_hazards = settings.get('nativeHazardReflex') is True and settings.get('escapeFluids') is True
    native_pressure = settings.get('nativeAmygdalaReflex') is True
    history, blocked = [], 0
    while not finished.wait(0.5) and active():
        try:
            reply = bridge.call('tools/call', {'name': 'observe', 'arguments': {}}, timeout=5)
            player = reply.get('structuredContent') or {}
            if player.get('dead'):
                continue  # no reflexes after death
            found = bridge.call('tools/call', {'name': 'get_entities', 'arguments': {
                'type': BREATH, 'radius': 12, 'max': 8}}, timeout=5)
            step = breath_escape(player, (found.get('structuredContent') or {}).get('entities') or [])
            if step:
                if hand_back and player.get('dimension') == 'minecraft:the_end':
                    hand_back('player in a lingering cloud')
                    return
                if finished.is_set() or not active():
                    return
                result = bridge.call('tools/call', {'name': 'move', 'arguments': step}, timeout=8)
                append(actions, {'at': now(), 'action': 'move', 'args': step, 'by': 'brainstem',
                                 'reason': 'standing in a lingering cloud: walk out of it',
                                 'ok': not result.get('isError')})
                continue
            if hand_back and (recovery := controller_recovery(player)):
                hand_back(recovery)
                return
            reflex = None if native_pressure else amygdala(player, history, time.monotonic())
            if reflex:
                kind, call = reflex
                if finished.is_set() or not active():
                    return
                result = bridge.call('tools/call', call, timeout=5)
                append(actions, {'at': now(), 'action': call['name'], 'args': call['arguments'], 'by': 'amygdala',
                                 'reason': f"{kind}: health {player.get('health')} falling fast",
                                 'ok': not result.get('isError')})
                continue
            if (not native_hazards and player.get('inWater')
                    and isinstance(player.get('air'), (int, float)) and player['air'] < AIR_LOW):
                here = where(player)
                if blocked < 2:  # the usual reflex: swim up
                    arguments = {'jump': True, 'forward': True, 'ticks': 10}
                    note = f"air {player['air']} in water"
                elif blocked < 6:  # felt a ceiling: try swimming out another way, a quarter turn at a time
                    heading = (player.get('yaw') or 0) + 90 * (blocked - 1)
                    arguments = {'jump': True, 'forward': True, 'ticks': 15, 'yaw': heading}
                    note = f"air {player['air']}, blocked above: trying another direction"
                else:  # boxed in everywhere: dig up through whatever is overhead
                    x, y, z = (math.floor(v) for v in here)
                    for height in (2, 3):
                        if finished.is_set() or not active():
                            return
                        bridge.call('tools/call', {'name': 'break_block', 'arguments': {'pos': [x, y + height, z]}}, timeout=8)
                    arguments = {'jump': True, 'ticks': 10}
                    note = f"air {player['air']}, boxed in: dug up through the ceiling"
                    blocked = 0
                if finished.is_set() or not active():
                    return
                result = bridge.call('tools/call', {'name': 'move', 'arguments': arguments}, timeout=8)
                there = where(result.get('structuredContent') or {})
                felt = efference(arguments, here, there)
                if not felt and here and there and there[1] - here[1] < 0.2:
                    felt = 'swam but did not rise: something is overhead'  # air is up, so not rising is what matters
                blocked = blocked + 1 if felt else 0
                append(actions, {'at': now(), 'action': 'move', 'args': arguments, 'by': 'brainstem',
                                 'reason': note + (f'; felt: {felt}' if felt else ''), 'felt': felt,
                                 'ok': not result.get('isError')})
            else:
                blocked = 0
        except Exception:
            continue


def drive_boundary(player, dimension=None):
    if not isinstance(player, dict) or not player.get('inWorld') or player.get('dead'):
        return 'player unavailable'
    if dimension and player.get('dimension') and player['dimension'] != dimension:
        return 'player changed dimension'
    return controller_recovery(player)


def observe_for_takeover(bridge):
    player = bridge.call('tools/call', {'name': 'observe', 'arguments': {}}, timeout=3).get('structuredContent')
    if blocked := drive_boundary(player):
        return player, blocked
    if player.get('onFire') or player.get('inLava'):
        return player, 'player burning or in lava'
    position = where(player)
    if position:
        # Standing still inside a portal is part of the native transition.
        center = [math.floor(axis) for axis in position]
        terrain = bridge.call('tools/call', {'name': 'get_blocks', 'arguments': {
            'center': center, 'size': [1, 1, 1], 'format': 'json',
        }}, timeout=3).get('structuredContent')
        if isinstance(terrain, dict) and any(cell.get('b') in (
            'minecraft:nether_portal', 'minecraft:end_portal', 'minecraft:end_gateway',
        ) for cell in terrain.get('cells') or []):
            return player, 'player in a portal'
    return player, None


def companion_stay_refusal(bridge, entity_id):
    # A right-click intended as petting can release the stay that protects Mushroom at camp.
    reply = bridge.call('tools/call', {'name': 'get_entities', 'arguments': {
        'type': 'mushroom_yorkie:mushroom_yorkie', 'radius': 8,
    }}, timeout=5)
    dogs = (reply.get('structuredContent') or {}).get('entities')
    unavailable = 'Refused: could not check whether Mushroom is on stay. Observe and try again, or hand_back.'
    if reply.get('isError') or not isinstance(dogs, list):
        return unavailable
    target = next((dog for dog in dogs if dog.get('id') == entity_id), None)
    if target is not None:
        if target.get('sitting') is True:
            return 'Refused: Mushroom is already on stay. Let Rules decide when to call him back.'
        if target.get('sitting') is not False:
            return unavailable
    return None


# X9lfdR: a watcher poured the only water bucket into the lava bank.
CAST_APPROACH_TOOLS = (walk_handoff.TOOLS - {'break_block'}) | {'get_entities'}


def casting_approach(report, actions):
    try:
        checkpoint = json.loads((report / 'restored-checkpoint.json').read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(checkpoint, dict) or checkpoint.get('benchmark_start') != 'cast-portal-frame':
        return None
    goal = 'survey the supplied lava bank'
    completed = 0
    for row in tail(actions, 20000):
        if row.get('action') == 'portal_pool_site':
            evidence = row.get('evidence')
            origin = evidence.get('origin') if isinstance(evidence, dict) else None
            if isinstance(origin, list) and len(origin) == 3 and all(type(v) is int for v in origin):
                goal = f'cast at {origin}'
                completed = 0
        elif row.get('action') == 'portal_pool_cast_block':
            completed += 1
    pending = f'cell {completed + 1} of 10' if completed < 10 else 'open the frame and recall Mushroom'
    return (f'Rules must {goal}. Pending work is {pending}. Help only with a short dry approach. '
            'Leave the bucket, lava, mold and Mushroom to Rules. Hand back before changing the bank.')


def drive(report, key, model, intent, frame, say, effort='minimal', plan=None, memory='', sampler=None):
    """Take the wheel and drive until hand_back. frame() returns a MIME type and image bytes, or None."""
    if not (report / BRIDGE).exists():
        return 'this run predates the wheel'
    bridge = Bridge(report)
    actions = report / 'actions.jsonl'

    def defer_takeover(blocked):
        append(actions, {'at': now(), 'action': 'watcher_drive_deferred', 'by': 'watcher', 'reason': blocked})
        return f'Rules kept control: {blocked}'

    before, blocked = observe_for_takeover(bridge)
    if blocked:
        return defer_takeover(blocked)
    heartbeat = ask_for_wheel(report, intent)
    if not heartbeat:
        return 'the controller did not yield'
    award = getattr(heartbeat, 'award', None)
    award = award if isinstance(award, dict) else {}
    if award.get('denied'):
        return defer_takeover(award['denied'])
    contract = award.get('contract')
    safe_to_drive = False
    try:
        player, blocked = observe_for_takeover(bridge)
        blocked = blocked or drive_boundary(player, before.get('dimension'))
        safe_to_drive = blocked is None
        if blocked:
            return defer_takeover(blocked)
    finally:
        if not safe_to_drive:
            (report / REQUEST).unlink(missing_ok=True)
    grant = report / GRANT
    finished = threading.Event()
    lease = threading.Lock()
    released_for = None

    def active():
        if not award:
            return grant.exists()
        try:
            return json.loads(grant.read_text()).get('id') == award['id']
        except (OSError, ValueError):
            return False

    def bridge_tool(name, args):
        if finished.is_set() or not active():
            raise ValueError('The controller took the wheel back')
        params = {'name': name, 'arguments': args}
        if contract:
            return bridge.call('tools/call', params, timeout=5)
        return bridge.call('tools/call', params)

    def hand_back_for_hazard(reason):
        nonlocal released_for
        with lease:
            if finished.is_set():
                return
            released_for = reason
            finished.set()
            (report / REQUEST).unlink(missing_ok=True)
            append(actions, {'at': now(), 'action': 'watcher_drive_interrupted', 'by': 'watcher', 'reason': reason})

    def keep_lease():
        while not finished.wait(5):
            with lease:
                if finished.is_set() or not active():
                    break
                try:
                    heartbeat()
                except OSError:
                    break

    keeper = threading.Thread(target=keep_lease, daemon=True)
    keeper.start()
    reflexes = threading.Thread(target=brainstem, args=(report, finished, actions, hand_back_for_hazard, active), daemon=True)
    reflexes.start()
    append(actions, {'at': now(), 'action': 'watcher_drive', 'by': 'watcher', 'intent': intent})
    reason = 'stopped'
    try:
        scoped = walk_handoff.WalkHandoff(contract, bridge_tool, where) if contract else None
        offered = bridge.call('tools/list', {}).get('tools', [])
        casting = casting_approach(report, actions)
        allowed = walk_handoff.TOOLS if scoped else None
        if casting:
            allowed = CAST_APPROACH_TOOLS if not scoped else CAST_APPROACH_TOOLS & walk_handoff.TOOLS
        tools = function_tools([tool for tool in offered if allowed is None or tool.get('name') in allowed])
        refused_batches = 0
        blocked_nudges = 0
        blocked_origin = None
        first = frame()
        system = DRIVE_PROMPT.format(intent=intent, walk_blocks=LOCAL_WALK_BLOCKS)
        if scoped:
            inventory = scoped.read('get_inventory', {})
            system = ('Walk toward a surveyed dry approach. Hand back if you cannot improve the best distance. '
                      'Only clear a verified masonry obstruction from the last walk with an available pickaxe. '
                      'Leave doors, buttons, chests, crafting and placing blocks to Rules. '
                      f'Approach {json.dumps(contract)}. Inventory {json.dumps(inventory.get("slots", []))[:2500]}')
            if casting:
                system = casting + ' Stay on this approach: ' + json.dumps(contract)
        elif casting:
            system = casting
        elif plan:
            system += '\n\nYou thought this through first. Your plan:\n' + '\n'.join(f'- {step}' for step in plan)
        if memory:
            system += '\n\nWhat you remember of the last few minutes (oldest first):\n' + memory
        known = route_knowledge(actions)
        if known:
            system += '\n\n' + known
        messages = [{'role': 'system', 'content': system},
                    {'role': 'user', 'content': [{'type': 'text', 'text': 'Here is the screen now.'}]
                     + ([image_part(first)] if first else [])}]
        while True:
            if finished.is_set() or not active():
                reason = 'the controller took the wheel back'
                break
            message = chat(model, key, messages, tools, effort, **({"sampler": sampler} if sampler else {}))
            messages.append({k: v for k, v in message.items() if k in ('role', 'content', 'tool_calls')})
            calls = message.get('tool_calls') or []
            if not calls:
                reason = 'nothing more to do'
                break
            done = False
            for call in calls:
                if finished.is_set() or not active():
                    done, reason = True, 'the controller took the wheel back'
                    break
                name = call['function']['name'].removeprefix('functions.')
                try:
                    args = json.loads(call['function'].get('arguments') or '{}')
                except ValueError:
                    args = {}
                if not isinstance(args, dict):
                    args = {}
                if allowed is not None and name not in allowed and name not in ('hand_back', 'say'):
                    done, reason = True, 'outside casting approach' if casting else 'outside surveyed approach'
                    append(actions, {'at': now(), 'action': 'watcher_refused', 'by': 'watcher', 'tool': name, 'reason': reason})
                    break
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
                    steps = args.get('steps') if name == 'batch' and isinstance(args.get('steps'), list) else None
                    throws = [name] if steps is None else [step.get('tool') for step in steps]
                    refusal = None
                    here = None
                    if name == 'move':
                        args.setdefault('ticks', NUDGE_TICKS)
                        seen = (bridge.call('tools/call', {'name': 'observe', 'arguments': {}}) or {}).get('structuredContent')
                        here = where(seen)
                        cells = None
                        if here:
                            spot = [math.floor(here[0]), math.floor(here[1]) - 3, math.floor(here[2])]
                            area = (bridge.call('tools/call', {'name': 'get_blocks', 'arguments': {
                                'center': spot, 'size': [7, 7, 7], 'format': 'json'}}) or {}).get('structuredContent') or {}
                            cells = area.get('cells')
                        yaw = seen.get('yaw') if isinstance(seen, dict) else None
                        refusal = drop_refusal(args, here, yaw, cells)
                    elif steps is not None and 'move' in throws:
                        refusal = 'Refused: call move on its own so its footing can be checked just before it runs.'
                    if steps is not None and any(tool in ('use_item', 'throw') for tool in throws):
                        refusal = refusal or 'Refused: call use_item or throw on its own so the Eye of Ender guard can check it first.'
                    elif name in ('use_item', 'throw'):
                        seen = (bridge.call('tools/call', {'name': 'observe', 'arguments': {}}) or {}).get('structuredContent')
                        held = seen.get('mainHand') if isinstance(seen, dict) else None
                        rules_origin, active_fix = route_eye_state(actions)
                        last_throw = LAST_EYE_THROW.get(str(report)) or rules_origin
                        refusal = refusal or eye_throw_refusal(
                            name, held, where(seen), last_throw, active_fix=active_fix, reserve=12,
                        )
                        if not refusal and isinstance(held, dict) and held.get('id') == 'minecraft:ender_eye':
                            LAST_EYE_THROW[str(report)] = where(seen)
                    try:
                        if steps is not None and 'interact_entity' in throws:
                            refusal = "Refused: call interact_entity on its own to check Mushroom's stay before each click."
                        if name == 'interact_entity':
                            refusal = companion_stay_refusal(bridge, args.get('entityId'))
                        if finished.is_set():
                            done, reason = True, 'the controller took the wheel back'
                            raise RuntimeError(reason)
                        if 'respawn' in throws:
                            done, reason = True, 'Rules owns respawn'
                            raise RuntimeError(reason)
                        if refusal:
                            raise RuntimeError(refusal)
                        if 'break_block' in throws:
                            if steps is not None:
                                refusal = 'Refused: call break_block on its own so footing can be checked before each cut.'
                                raise RuntimeError(refusal)
                            if refused := break_footing_refusal(bridge, args):
                                raise RuntimeError(refused)
                        if 'go_to' in throws:
                            walks = [args] if steps is None else [
                                step.get('args', {}) for step in steps if step.get('tool') == 'go_to'
                            ]
                            if len(walks) > 1:
                                raise RuntimeError('Refused: use one go_to per batch to check the path from your actual footing.')
                            if isinstance(walks[0], dict) and (refusal := walk_destination_refusal(bridge, walks[0])):
                                raise RuntimeError(refusal)
                        if scoped:
                            args = scoped.prepare(name, args)
                        reply = bridge_tool(name, args)
                        result = reply.get('structuredContent') or reply.get('content')
                        ok = not reply.get('isError')
                        if scoped:
                            scoped.observed(name, result)
                        if name == 'observe' and ok and isinstance(result, dict):
                            if boundary := drive_boundary(result, player.get('dimension')):
                                done, reason = True, boundary
                    except Exception as error:  # the model sees the failure and adapts
                        result, ok = {'error': str(error)[:300]}, False
                    # XvK866: seven refused batches left the player staring at a trunk.
                    # Give Rules the wheel after three refusals without a successful batch.
                    if steps is not None and not done:
                        if ok:
                            refused_batches = 0
                        elif refusal:
                            refused_batches += 1
                            if refused_batches >= 3:
                                done, reason = True, 'repeated batches refused'
                    landing = where(result) if name == 'move' and ok else None
                    felt = efference(args, here, landing)
                    if landing and here:
                        if (math.dist(here, landing) >= 0.3
                                or blocked_origin and math.dist(blocked_origin, landing) >= 0.6):
                            blocked_nudges, blocked_origin = 0, None
                        elif felt:
                            blocked_origin = blocked_origin or here
                            blocked_nudges += 1
                            if blocked_nudges >= 3:
                                done, reason = True, 'repeated nudges hit terrain'
                    if isinstance(result, dict) and result.get('status') == 'blocked' and result.get('blockedAt'):
                        blocker = ','.join(map(str, result['blockedAt']))
                        felt = f'target line hit terrain at {blocker}'
                    if felt and isinstance(result, dict):
                        result = {**result, 'felt': felt}
                    append(actions, {'at': now(), 'action': name, 'args': args, 'observation': result, 'ok': ok,
                                     'by': 'watcher', **({'felt': felt} if felt else {})})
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
        reason = released_for or reason
        append(actions, {'at': now(), 'action': 'watcher_hand_back', 'by': 'watcher', 'reason': reason})
    return reason
