"""Validate bridge calls during a measured navigation handoff."""
import math
import re

TOOLS = frozenset(('observe', 'get_blocks', 'scan_blocks', 'get_inventory',
                   'can_reach', 'look', 'go_to', 'break_block'))
OBSTRUCTION = re.compile(r'blocked by (minecraft:\w+) at (-?\d+),(-?\d+),(-?\d+) \((?:feet|head)\)')
HAZARDS = frozenset(('minecraft:lava', 'minecraft:water', 'minecraft:fire', 'minecraft:soul_fire',
                     'minecraft:powder_snow', 'minecraft:magma_block', 'minecraft:sand',
                     'minecraft:red_sand', 'minecraft:gravel'))


class WalkHandoff:
    def __init__(self, contract, call, where):
        self.goals = [self.center(pos) for pos in contract['goals']]
        self.call = call
        self.where = where
        self.obstruction = None

    @staticmethod
    def center(pos):
        return pos[0] + 0.5, pos[1], pos[2] + 0.5

    def distance(self, pos):
        return min(math.dist(pos, goal) for goal in self.goals)

    def read(self, name, args):
        reply = self.call(name, args)
        data = reply.get('structuredContent')
        return data if not reply.get('isError') and isinstance(data, dict) else {}

    def prepare(self, name, args):
        if name not in TOOLS:
            raise ValueError('This takeover is walking to the approach. Leave other actions to Rules.')
        if name not in ('go_to', 'break_block'):
            return args
        pos = args.get('pos')
        if not isinstance(pos, list) or len(pos) != 3 or any(type(axis) is not int for axis in pos):
            raise ValueError('Choose a surveyed block position on the approach.')
        player = self.where(self.read('observe', {}))
        if player is None:
            raise ValueError('The bridge could not verify your current position.')
        if name == 'go_to':
            self.obstruction = None
            target = self.center(pos)
            if self.distance(target) > self.distance(player) + 3 or math.dist(target, player) > 8:
                raise ValueError('Choose a nearby step toward the approach, with room for a short detour.')
            return {'pos': pos, 'maxTicks': 40, 'stopDistance': 0.3}
        if self.obstruction is None or tuple(pos) != self.obstruction[1] or math.dist(self.center(pos), player) > 4.5:
            raise ValueError('Only clear the obstacle your last walk actually hit.')
        block = self.obstruction[0]
        if block not in {'minecraft:stone', 'minecraft:stone_bricks', 'minecraft:cracked_stone_bricks',
                         'minecraft:mossy_stone_bricks', 'minecraft:cobblestone', 'minecraft:deepslate'}:
            raise ValueError('Leave doors, bars, and other non-masonry obstacles to Rules.')
        area = self.read('get_blocks', {'center': pos, 'size': [3, 5, 3], 'format': 'json'})
        cells = area.get('cells', [])
        if (area.get('stats', {}).get('unloadedChunks') or any(c.get('b') in HAZARDS for c in cells)
                or not any(c.get('b') == block and [c.get(a) for a in 'xyz'] == pos for c in cells)):
            raise ValueError('The target changed or the survey shows unsafe footing. Replan from current blocks.')
        inventory = self.read('get_inventory', {})
        def is_pick(item):
            return item.get('id', '').endswith('_pickaxe') and item.get('count', 0) > 0

        if not is_pick(inventory.get('mainHand') or {}):
            slot = next((item['slot'] for item in inventory.get('slots', [])
                         if type(item.get('slot')) is int and 0 <= item['slot'] <= 8 and is_pick(item)), None)
            if slot is None:
                raise ValueError('There is no usable pickaxe in the hotbar. Replan or hand back.')
            self.call('select_slot', {'slot': slot})
            if not is_pick(self.read('get_inventory', {}).get('mainHand') or {}):
                raise ValueError('The pickaxe could not be selected. Hand back.')
        self.obstruction = None
        return {'pos': pos, 'maxTicks': 30}

    def observed(self, name, result):
        if name == 'go_to' and isinstance(result, dict):
            match = OBSTRUCTION.search(result.get('reason') or '')
            if match:
                self.obstruction = (match[1], tuple(map(int, match.groups()[1:])))
