import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const trace = JSON.parse(await readFile(new URL('./public-decision.json', import.meta.url), 'utf8'));
const source = resolve(process.argv[2] ?? '.', 'tools/playtest-harness/src');
const { recoverWalkRoute } = await import(pathToFileURL(resolve(source, 'expedition-home.mjs')));
const { hasCompanionWalkRoute } = await import(pathToFileURL(resolve(source, 'expedition-companion-tether.mjs')));
const blocks = new Map(trace.cells.map(cell => [String([cell.x, cell.y, cell.z]), cell]));
const player = structuredClone(trace.player);
const moves = [];
const pick = trace.inventory.slots.find(item => item.id === 'minecraft:iron_pickaxe');
let aim;

// Deterministic planner replay. The native receipts separately verify input and collision.
async function action(name, args = {}) {
  switch (name) {
    case 'observe':
      return { ...player, crosshair: aim && { pos: aim, block: blocks.get(String(aim))?.b } };
    case 'get_blocks':
      return { cells: [...blocks.values()].filter(({ x, y, z }) =>
        [x, y, z].every((value, axis) =>
          Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))), stats: { unloadedChunks: 0 } };
    case 'get_inventory':
      return { slots: [pick], mainHand: pick };
    case 'look':
      aim = args.at;
      return {};
    case 'break_block':
      return { broken: blocks.delete(String(args.pos)) };
    case 'go_to': {
      const [x, y, z] = args.pos;
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      moves.push(args.pos);
      return { arrived: true };
    }
    default:
      throw new Error('Unexpected replay action ' + name);
  }
}

const rejected = new Set(trace.decision.rejected);
let connected = await hasCompanionWalkRoute(action, player, trace.dog);
assert.equal(connected, false);
for (let i = 0; !connected && i < 8; i++) {
  if (!await recoverWalkRoute(action, trace.decision.goal, [], rejected, 'elevation')) break;
  connected = await hasCompanionWalkRoute(action, player, trace.dog);
}
console.log(JSON.stringify({ trial: trace.trial, moves, connected }));
assert.ok(connected, 'Mushroom needs a walkable route to the player');
