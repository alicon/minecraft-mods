"""Hippocampus: short-term spatial and visual memory, so the brains know how he got where he is.

Each brain only sees the screen now. A person also remembers sinking into the pool under the overhang a few
seconds ago. This keeps, for the last few minutes:
  - a trail of where he was and what changed (dimension, water, air, health, food), sampled every few seconds
    and whenever something changes;
  - what he felt: moves that bumped into something unseen (the efference copy's "felt" rows);
  - a filmstrip of older frames, so the slow brain can look back, not just at now;
  - a 3D block map built from every block scan the autopilot already makes (get_blocks), shown as three small
    top-down slices around him (feet, head, overhead). It shows a ceiling over the water or a wall he keeps
    bumping, even when the screen is murky.
No model calls: just bookkeeping on the action log and the frames the watcher already grabs.
"""
import gzip
import json
import math
from collections import deque

from cortisol import position, stamp

SPAN = 180        # seconds of trail kept
FILM_SPAN = 90    # seconds of frames kept
MAP_SPAN = 300    # seconds a remembered block stays trusted
MAP_REACH = 40    # blocks from the player a remembered block is kept
RADIUS = 4        # the slices shown are (2 * RADIUS + 1) blocks square
SYMBOL = {'water': '~', 'lava': 'L', 'air': '.', 'cave_air': '.', 'void_air': '.'}
EVERY = 5         # seconds between routine samples


class Hippocampus:
    def __init__(self, report=None):
        self.surveys = report / 'surveys.jsonl.gz' if report is not None else None
        self.trail = deque()    # (time, place, state dict)
        self.felt = deque()     # (time, what was felt)
        self.film = deque()     # (time, frame)
        self.seen_felt = 0.0
        self.blocks = {}        # (x, y, z) -> (time seen, block id without "minecraft:")
        self.seen_blocks = 0.0
        self.here = None

    def remember(self, rows, picture, now):
        observed = next((r for r in reversed(rows) if r.get('action') == 'observe'), None)
        if observed:
            obs = observed.get('observation') or {}
            place = position(observed)
            state = {'dimension': str(obs.get('dimension', '')).removeprefix('minecraft:'),
                     'water': bool(obs.get('inWater')), 'air': obs.get('air'), 'health': obs.get('health'),
                     'food': obs.get('food')}
            last = self.trail[-1] if self.trail else None
            changed = last is None or self._changed(last[2], state)
            if place and (changed or now - last[0] >= EVERY):
                self.trail.append((now, place, state))
            if place:
                self.here = place
        for row in rows:
            at = stamp(row)
            if row.get('action') == 'get_blocks' and at > self.seen_blocks:
                self._map(row, at)
                self.seen_blocks = at
            if row.get('felt') and at > self.seen_felt:
                self.felt.append((at, row['felt']))
                self.seen_felt = at
        if picture and (not self.film or now - self.film[-1][0] >= EVERY):
            self.film.append((now, picture))
        for memory, span in ((self.trail, SPAN), (self.felt, SPAN), (self.film, FILM_SPAN)):
            while memory and now - memory[0][0] > span:
                memory.popleft()

    def _map(self, row, at):
        obs = row.get('observation') if isinstance(row.get('observation'), dict) else {}
        survey = obs.get('survey')
        if survey and self.surveys is not None:
            try:
                with self.surveys.open('rb') as stream:
                    stream.seek(survey['offset'])
                    record = json.loads(gzip.decompress(stream.read(survey['length'])))
                if record['sha256'] != survey['sha256']:
                    return
                obs = record['observation']
            except (OSError, EOFError, ValueError, KeyError):
                return
        origin, size, cells = obs.get('origin'), obs.get('size'), obs.get('cells')
        if not (isinstance(origin, list) and isinstance(size, list) and isinstance(cells, list)):
            return
        ox, oy, oz = origin
        for x in range(ox, ox + size[0]):  # cells lists only non-air blocks; the rest of the box is air
            for y in range(oy, oy + size[1]):
                for z in range(oz, oz + size[2]):
                    self.blocks[(x, y, z)] = (at, 'air')
        for cell in cells:
            if isinstance(cell, dict) and all(k in cell for k in 'xyz'):
                self.blocks[(cell['x'], cell['y'], cell['z'])] = (at, str(cell.get('b', '?')).removeprefix('minecraft:'))
        if self.here:
            far = [spot for spot, (seen, _) in self.blocks.items()
                   if at - seen > MAP_SPAN or math.dist(spot, self.here) > MAP_REACH]
            for spot in far:
                del self.blocks[spot]

    def picture(self, now):
        """Three top-down slices around him from the remembered blocks: feet, head and overhead."""
        if not self.here or not self.blocks:
            return ''
        px, py, pz = (math.floor(v) for v in self.here)
        out = ['Map from memory, top-down, north up (rows: -z to +z; columns: -x to +x). @ you, # solid, '
               '~ water, L lava, . air, ? not seen lately.']
        for label, dy in (('overhead', 2), ('head', 1), ('feet', 0)):
            out.append(f'{label} (y={py + dy}):')
            for z in range(pz - RADIUS, pz + RADIUS + 1):
                line = ''
                for x in range(px - RADIUS, px + RADIUS + 1):
                    seen = self.blocks.get((x, py + dy, z))
                    block = seen[1] if seen and now - seen[0] <= MAP_SPAN else None
                    mark = '?' if block is None else SYMBOL.get(block, '#')
                    line += '@' if (x, z) == (px, pz) and dy < 2 and mark in '.~' else mark
                out.append('  ' + line)
        return '\n'.join(out)

    @staticmethod
    def _changed(before, after):
        if before['dimension'] != after['dimension'] or before['water'] != after['water']:
            return True
        for key, step in (('health', 2), ('air', 60), ('food', 2)):
            a, b = before.get(key), after.get(key)
            if isinstance(a, (int, float)) and isinstance(b, (int, float)) and abs(a - b) >= step:
                return True
        return False

    def recall(self, now, lines=24):
        """The last few minutes as short text lines, oldest first."""
        events = []
        previous = None
        for at, place, state in self.trail:
            moved = previous is None or math.dist(previous[1], place) >= 4
            if previous is None or moved or self._changed(previous[2], state) or at - previous[0] >= 30:
                where = '(%d, %d, %d)' % tuple(round(v) for v in place)
                bits = [state['dimension'] or '?', 'in water' if state['water'] else 'dry']
                if isinstance(state['air'], (int, float)) and state['air'] < 300:
                    bits.append(f"air {state['air']}")
                bits += [f"health {state['health']}", f"food {state['food']}"]
                events.append((at, f'at {where}, ' + ', '.join(str(b) for b in bits)))
                previous = (at, place, state)
        events += [(at, f'felt: {what}') for at, what in self.felt]
        events.sort()
        recalled = '\n'.join(f'{at - now:+.0f}s {text}' for at, text in events[-lines:])
        layout = self.picture(now)
        return recalled + ('\n\n' + layout if layout else '')

    def filmstrip(self, now, ago=(60, 30, 15)):
        """Older frames, about `ago` seconds back, oldest first (the newest frames come from the watcher itself)."""
        picked = []
        for seconds in ago:
            best = min(self.film, key=lambda item: abs(now - item[0] - seconds), default=None)
            if best and abs(now - best[0] - seconds) <= 10 and best not in picked:
                picked.append(best)
        return [(round(now - at), frame) for at, frame in picked]
