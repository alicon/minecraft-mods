import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { breakVisible, hold, settleOnDryStep } from './expedition-home.mjs';
import { NETHER, withCompanion } from './expedition-nether.mjs';

const WATER_BUCKET = 'minecraft:water_bucket';
const LAVA_BUCKET = 'minecraft:lava_bucket';
const EMPTY_BUCKET = 'minecraft:bucket';
const OBSIDIAN = 'minecraft:obsidian';
const PORTAL = 'minecraft:nether_portal';
const FRAME_CELLS = 10;

async function readBoundary(directory, name) {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      return await readFile(join(directory, name), 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await setTimeout(170);
  }
  throw new Error('The native casting fixture did not reach ' + name);
}

function position(line) {
  const pos = line.trim().split(',').map(Number);
  assert.ok(pos.length === 3 && pos.every(Number.isInteger), 'Invalid casting fixture position');
  return pos;
}

async function observeBlock(action, pos) {
  const view = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
  assert.ok(view?.cells && !view.stats?.unloadedChunks, 'The native mold block was not loaded');
  return view.cells[0]?.b ?? 'minecraft:air';
}

async function hasItem(action, item) {
  return (await action('get_inventory')).slots.some(stack => stack.id === item);
}

async function walkToMold(action, target) {
  const player = await action('observe');
  assert.ok(player.inWorld && !player.dead && !player.inWater && !player.onFire && player.health === 20,
    'The casting player left safe dry ground');
  const here = [player.position.x, player.position.y, player.position.z].map(Math.floor);
  if (String(here) === String(target)) return;
  const move = await action('go_to', { pos: target, stopDistance: 0.3, maxTicks: 65 });
  assert.ok(move?.arrived && await settleOnDryStep(action, target), 'Could not settle on the dry casting stance');
}

async function useBucket(action, item, pos) {
  await hold(action, item);
  await action('look', { at: pos });
  await action('use_item');
}

function support([x, y, z]) {
  return [x, y - 1, z];
}

async function waitForBlock(action, pos, block) {
  for (let poll = 0; poll < 25; poll++) {
    if (await observeBlock(action, pos) === block) return;
    await setTimeout(130);
  }
  assert.equal(await observeBlock(action, pos), block, `The casting cell at ${pos} did not become ${block}`);
}

// The caller verifies the work tiles and supplies ordinary movement between
// them. A carved or walled well can wet the target before the lava arrives.
export async function castPortalCell(action, { target, well, sources, toWell, toLava, toTarget, openGate }) {
  const initialWell = await observeBlock(action, well);
  const initialTarget = await observeBlock(action, target);
  if (initialWell === 'minecraft:air') {
    assert.equal(initialTarget, 'minecraft:air', 'The casting cell was already occupied');
    await toWell();
    await useBucket(action, WATER_BUCKET, support(well));
    assert.ok(await hasItem(action, EMPTY_BUCKET) && await observeBlock(action, well) === 'minecraft:water',
      'The bucket did not fill the water well');
  } else {
    assert.equal(initialWell, 'minecraft:water', 'The water well was already occupied');
    assert.equal(initialTarget, openGate ? 'minecraft:air' : 'minecraft:water',
      'The prepared mold could not be resumed safely');
  }
  if (!openGate) await waitForBlock(action, target, 'minecraft:water');

  if (!await hasItem(action, LAVA_BUCKET)) {
    assert.ok(await hasItem(action, EMPTY_BUCKET), 'The casting player has no empty bucket');
    await toLava();
    for (const pos of sources) {
      if (await observeBlock(action, pos) !== 'minecraft:lava') continue;
      await useBucket(action, EMPTY_BUCKET, pos);
      if (await hasItem(action, LAVA_BUCKET)) break;
    }
  }
  assert.ok(await hasItem(action, LAVA_BUCKET), 'Could not scoop a reachable lava source');

  await toTarget();
  assert.equal(await observeBlock(action, well), 'minecraft:water', 'The casting water was lost');
  if (!openGate) assert.equal(await observeBlock(action, target), 'minecraft:water', 'The target is no longer wet');
  await useBucket(action, LAVA_BUCKET, support(target));
  assert.ok(await hasItem(action, EMPTY_BUCKET), 'The lava bucket did not empty into the mold');
  if (openGate) {
    assert.equal(await observeBlock(action, target), 'minecraft:lava', 'The gated cell did not fill with lava');
    await openGate();
  }
  await waitForBlock(action, target, OBSIDIAN);

  await toWell();
  await useBucket(action, EMPTY_BUCKET, well);
  assert.ok(await hasItem(action, WATER_BUCKET), 'Could not reclaim the water for the next casting cell');
  return target;
}

async function castCell(action, origin) {
  const at = (x, y = 0, z = 0) => [origin[0] + x, origin[1] + y, origin[2] + z];
  const stance = x => walkToMold(action, at(x, 1, -1));
  return castPortalCell(action, {
    target: at(2), well: at(0), sources: [at(4)],
    toWell: () => stance(0), toLava: () => stance(4), toTarget: () => stance(2),
    openGate: async () => {
      await stance(1);
      await hold(action, 'minecraft:iron_pickaxe');
      assert.ok((await breakVisible(action, at(1)))?.broken, 'The fluid gate did not open');
    },
  });
}

export async function castFixturePortal(action, directory, status, report) {
  for (let index = 0; index < FRAME_CELLS; index++) {
    const mold = position(await readBoundary(directory, 'casting-cell-' + index));
    const cast = await castCell(action, mold);
    await report('cast_portal_cell', { index, pos: cast });
    await status('cast-confirmed-' + index);
  }

  const opening = position(await readBoundary(directory, 'casting-final-opening'));
  const dog = (await readBoundary(directory, 'casting-companion')).trim();
  assert.match(dog, /^[0-9a-f-]{36}$/i, 'Missing the original dog for the crossing');
  await hold(action, 'minecraft:flint_and_steel');
  await action('interact_block', { pos: [opening[0], opening[1] - 1, opening[2]], face: 'up' });
  for (let poll = 0; poll < 20 && await observeBlock(action, opening) !== PORTAL; poll++) {
    await setTimeout(150);
  }
  assert.equal(await observeBlock(action, opening), PORTAL, 'The cast frame did not light');
  await status('cast-frame-lit');
  assert.equal(await readBoundary(directory, 'cast-approved-crossing'), 'true');

  await action('set_reflexes', { autoDefend: false, chargeRanged: false });
  await action('go_to', { pos: opening, stopDistance: 0.3, maxTicks: 45 });
  const entered = await withCompanion(action, NETHER, dog);
  assert.ok(await hasItem(action, WATER_BUCKET), 'The bucket did not arrive in the Nether');
  await report('cast_portal_crossed', { dog, dimension: entered.dimension, tick: entered.gameTime });
}
