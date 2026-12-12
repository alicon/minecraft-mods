import assert from 'node:assert/strict';
import { breakVisible, hold, placeBridgeFloor, settleOnDryStep, stepOut } from './expedition-home.mjs';
import { hasDrySupport } from './expedition-navigation.mjs';

const END = 'minecraft:the_end';
const END_STONE = 'minecraft:end_stone';
const BRIDGE_BLOCKS = ['minecraft:cobblestone', 'minecraft:end_stone'];
const AIR = /^minecraft:(?:air|cave_air|void_air)$/;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const feet = ({ position }) => [position.x, position.y, position.z].map(Math.floor);
const offset = ([x, y, z], dx, dy, dz) => [x + dx, y + dy, z + dz];
const above = (pos, dy) => offset(pos, 0, dy, 0);

export function planEndStairs(area, start, camp) {
  if (!area || area.stats?.unloadedChunks) return null;
  const blocks = new Map(area.cells.filter(({ b }) => !AIR.test(b))
    .map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const inside = pos => pos.every((axis, i) => axis >= area.origin[i] && axis < area.origin[i] + area.size[i]);
  const at = (pos, cleared) => inside(pos) ? cleared.has(String(pos)) ? undefined : blocks.get(String(pos)) : null;
  const roofLimit = area.origin[1] + area.size[1] - 1;
  const exposed = (pos, cleared) => {
    if (at(above(pos, -1), cleared) !== END_STONE || pos[1] + 6 > roofLimit) return false;
    for (let y = pos[1]; y <= roofLimit; y++) {
      if (at([pos[0], y, pos[2]], cleared) !== undefined) return false;
    }
    return true;
  };
  const sheltered = pos => [camp.shelter, camp.mat].some(([x, y, z]) =>
    Math.abs(pos[0] - x) + Math.abs(pos[2] - z) <= 1 && pos[1] <= y + 2);
  const queue = [{ pos: start, path: [], cleared: new Set() }];
  const seen = new Set([String(start)]);
  for (const { pos, path, cleared } of queue) {
    if (exposed(pos, cleared) && SIDES.filter(([dx, dz]) => [-1, 0, 1]
      .some(dy => exposed(offset(pos, dx, dy, dz), cleared))).length >= 2) return path;
    if (path.length >= 32) continue;
    for (const [dx, dz] of SIDES) {
      for (const rise of [1, 0]) {
        const next = offset(pos, dx, rise, dz);
        const key = String(next);
        if (seen.has(key) || !hasDrySupport(at(above(next, -1), cleared))) continue;
        // On a level cut the head-height block can hide the lower face from
        // the player's eye line. Open it before aiming at the feet.
        const spaces = rise ? [above(pos, 2), next, above(next, 1)] : [above(next, 1), next];
        const clear = spaces.filter(p => at(p, cleared) !== undefined);
        if (clear.some(p => at(p, cleared) !== END_STONE || sheltered(p))) continue;
        const opened = new Set([...cleared, ...clear.map(String)]);
        queue.push({ pos: next, path: [...path, { next, clear }], cleared: opened });
        seen.add(key);
      }
    }
  }
  return null;
}

export function planEndBridge(area, start, camp) {
  if (!area?.cells || area.stats?.unloadedChunks) return null;
  const blocks = new Map(area.cells.filter(({ b }) => !AIR.test(b))
    .map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const inside = pos => pos.every((axis, i) => axis >= area.origin[i] && axis < area.origin[i] + area.size[i]);
  const at = pos => inside(pos) ? blocks.get(String(pos)) : null;
  const openDeck = pos => inside(pos) && at(pos) === undefined && at(above(pos, 1)) === undefined;
  const sheltered = pos => [camp.shelter, camp.mat].some(([x, y, z]) =>
    Math.abs(pos[0] - x) + Math.abs(pos[2] - z) <= 1 && pos[1] <= y + 2);
  const platform = new Map([[String(start), []]]);
  const queue = [start];
  for (const pos of queue) {
    const route = platform.get(String(pos));
    if (route.length >= 6) continue;
    for (const [dx, dz] of SIDES) {
      const next = offset(pos, dx, 0, dz);
      const id = String(next);
      if (platform.has(id) || sheltered(next) || !openDeck(next) || !hasDrySupport(at(above(next, -1)))) continue;
      platform.set(id, [...route, next]);
      queue.push(next);
    }
  }
  const candidates = [];
  for (const [edgeId, approach] of platform.entries()) {
    const edge = edgeId.split(',').map(Number);
    for (const [dx, dz] of SIDES) {
      const shoulders = [[-dz, dx], [dz, -dx]];
      for (const [sx, sz] of shoulders) {
        const steps = [];
        let cursor = edge;
        let landed = null;
        for (let span = 1; span <= 16; span++) {
          const next = offset(cursor, dx, 0, dz);
          if (!openDeck(next) || sheltered(next)) break;
          const belowNext = above(next, -1);
          if (at(belowNext) === END_STONE) {
            landed = next;
            break;
          }
          if (at(belowNext) !== undefined) break;
          const shoulder = offset(next, sx, 0, sz);
          const belowShoulder = above(shoulder, -1);
          if (!inside(belowShoulder) || sheltered(shoulder) || !openDeck(shoulder)) break;
          const place = [belowNext];
          if (at(belowShoulder) === undefined) place.push(belowShoulder);
          steps.push({ next, place });
          cursor = next;
        }
        if (landed && steps.length) candidates.push({ approach, steps, landing: landed });
      }
    }
  }
  candidates.sort((a, b) => a.steps.length - b.steps.length || a.approach.length - b.approach.length);
  return candidates[0] ?? null;
}

async function walkStair(action, tile) {
  const moved = await action('go_to', { pos: tile, stopDistance: 0.3, maxTicks: 40 });
  // The walker can stop at a drop after entering the supported destination
  // tile, before it gets within centering distance. Verify the actual landing.
  const position = moved?.position;
  const stoppedOnTile = Array.isArray(position) && position.length === 3
    && position.every((axis, index) => Math.floor(axis) === tile[index]);
  assert.ok((moved?.arrived || stoppedOnTile) && await settleOnDryStep(action, tile, undefined, !moved?.arrived),
    `The player did not reach the supported End stair at ${tile}: ${moved?.reason ?? moved?.error ?? 'landing unverified'}`);
}

export async function placeBridgeStep(action, { next, place }, material) {
  for (const pos of place) {
    const placed = await placeBridgeFloor(action, pos);
    assert.equal(placed?.blockAtPos, material, `Could not place End bridge block at ${pos}`);
  }
  await walkStair(action, next);
}

export async function reachEndIslandSurface(action, camp, report, trail = [], recordStep = async () => {}) {
  const player = await action('observe');
  assert.ok(player?.dimension === END && player.onGround && player.health >= 12, 'End route needs a living, grounded player');
  let start = feet(player);
  let area = await action('get_blocks', { center: above(start, 14), size: [19, 39, 19], format: 'json' });
  let stairs = planEndStairs(area, start, camp);
  if (!trail.length || String(trail.at(-1)) !== String(start)) {
    const last = trail.at(-1);
    assert.ok(!last || last.reduce((sum, axis, i) => sum + Math.abs(axis - start[i]), 0) <= 2,
      'The player moved away from the recorded End staircase');
    trail.push(start);
    await recordStep();
  }
  if (!stairs) {
    const wide = await action('get_blocks', { center: above(start, 8), size: [37, 27, 37], format: 'json' });
    const bridge = planEndBridge(wide, start, camp);
    assert.ok(bridge, 'Could not find a stair or bridge to exposed End stone on the observed island');
    const stock = await action('get_inventory');
    const material = BRIDGE_BLOCKS.find(id => stock.slots.some(stack => stack.id === id && stack.count >= bridge.steps.length * 2));
    assert.ok(material, 'Insufficient blocks to build a safe 2-wide companion bridge to the End island');
    for (const tile of bridge.approach) {
      await walkStair(action, tile);
      trail.push(tile);
      await recordStep();
    }
    await hold(action, material);
    for (const step of bridge.steps) {
      await placeBridgeStep(action, step, material);
      trail.push(step.next);
      await recordStep();
    }
    await walkStair(action, bridge.landing);
    trail.push(bridge.landing);
    await recordStep();
    start = bridge.landing;
    area = await action('get_blocks', { center: above(start, 14), size: [19, 39, 19], format: 'json' });
    stairs = planEndStairs(area, start, camp) ?? [];
  }
  for (const { next, clear } of stairs) {
    for (const pos of clear) {
      const broken = await breakVisible(action, pos);
      assert.ok(broken?.broken && broken.block === END_STONE, `Could not excavate End stone at ${pos}`);
    }
    await walkStair(action, next);
    trail.push(next);
    await recordStep();
  }
  await report('surface', { trail });
  return trail;
}

export async function approachEndTrail(action, start) {
  const visited = [];
  const rejected = new Set();
  for (let attempt = 0; attempt < 48; attempt++) {
    const player = await action('observe');
    if (String(feet(player)) === String(start) && player.onGround) return;
    visited.push(feet(player));
    const near = Math.hypot(player.position.x - start[0] - 0.5, player.position.z - start[2] - 0.5) <= 2;
    if (near && (await action('go_to', { pos: start, stopDistance: 0.3, maxTicks: 35 }))?.arrived
        && await settleOnDryStep(action, start)) return;
    await stepOut(action, player, visited.slice(-24), start, 'surface', rejected, undefined, undefined, 40);
  }
  throw new Error('Could not return to the observed surface entrance of the End camp');
}

export async function walkBackToEndCamp(action, trail) {
  const player = await action('observe');
  assert.equal(String(feet(player)), String(trail.at(-1)), 'The player must reach the surface trail before descending');
  for (const tile of trail.slice(0, -1).reverse()) await walkStair(action, tile);
}

export async function climbEndTrailWithCompanion(action, trail, waitForCompanion) {
  await approachEndTrail(action, trail[0]);
  for (const [index, tile] of trail.entries()) {
    if (index > 0) await walkStair(action, tile);
    if (index % 3 === 0 || index === trail.length - 1) await waitForCompanion(tile);
  }
}
