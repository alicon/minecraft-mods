import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { aimAtBlock, breakVisible, hold } from './expedition-home.mjs';

const FIRE = 'minecraft:fire';

async function blockAt(action, pos) {
  const volume = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
  return volume?.cells?.[0]?.b;
}

async function useOnFloor(action, item, target, { approach = false } = {}) {
  const support = [target[0], target[1] - 1, target[2]];
  await hold(action, item);
  // A bucket uses the live hit face. Aiming at the floor can hit the near wall.
  if (item.endsWith('_bucket')) {
    const aimedAtFloor = async () => {
      // q8n1Rx: aim through the open space above the floor to clear a near lip.
      for (const at of [support, target]) {
        const hit = await aimAtBlock(action, { at });
        if (String(hit?.pos) === String(support) && hit.face === 'up') return true;
      }
      return false;
    };
    if (!await aimedAtFloor()) {
      assert.ok(approach, `Could not aim the ${item} bucket at the floor below ${target}`);
      // The player may leave the lookout once the observation is over.
      await action('go_to', { pos: target, stopDistance: 2.5, maxTicks: 100 });
      const player = await action('observe');
      if (!player?.onGround || player.dead || player.inWater || player.onFire || !await aimedAtFloor()) return;
    }
    await action('use_item');
    return;
  }
  await action('interact_block', { pos: support, face: 'up' });
}

// gxc5AO: flowing lava lit the scout at the first log. It kept looking for trees for 15 seconds, from 20 HP down to 6.6,
// with a water bucket in its hotbar. A burning player pours water at their feet and scoops it back up.
export async function douseSelf(action, player) {
  // Water boils away in the Nether, and it only lands at the feet of a standing player.
  if (!player?.onFire || player.dead || player.inWater || !player.onGround || player.screen
      || player.dimension === 'minecraft:the_nether') return false;
  const inventory = await action('get_inventory');
  if (!inventory?.slots?.some(stack => stack.id === 'minecraft:water_bucket')) return false;
  await hold(action, 'minecraft:water_bucket');
  await action('look', { pitch: 90, fastAim: true });
  await action('use_item');
  let now = await action('observe');
  for (let attempt = 0; now?.onFire && !now.dead && attempt < 10; attempt++) {
    await setTimeout(100);
    now = await action('observe');
  }
  if (await hold(action, 'minecraft:bucket', { allowConsumed: true }) !== false) {
    await action('look', { pitch: 90, fastAim: true });
    await action('use_item');
  }
  const held = inventory.mainHand?.id;
  if (held && held !== 'minecraft:water_bucket') await hold(action, held, { allowConsumed: true });
  await action('look', { yaw: player.yaw, pitch: player.pitch });
  return true;
}

export async function runForestFire(action, report, narrate, writeMarker) {
  const config = JSON.parse(await readFile(join(report, 'forest-fire-fixture.json'), 'utf8'));
  const { ignitions, pattern, assembly, rescue, obstruction, dogId } = config;
  const statusPath = join(report, 'forest-fire-live.json');
  const readLive = async () => {
    const raw = await readFile(statusPath, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    return raw ? JSON.parse(raw) : null;
  };
  let lastGoal;
  async function show(state) {
    if (!state) return;
    const title = state.burning ? 'forest burning' : 'at the fire lookout';
    const line = `PYRO · ${title} · ${state.dog_state} · HP ${Math.round(state.health * 10) / 10}/${state.max_health}`;
    if (line === lastGoal) return;
    lastGoal = line;
    await narrate('Objective', line);
  }

  await narrate('Objective', `PYRO · ready the ${pattern} fire sites and watch Mushroom`);
  for (const ignition of ignitions) {
    const { target, item } = ignition;
    const expected = item === 'minecraft:lava_bucket' ? 'minecraft:lava' : FIRE;
    if (await blockAt(action, target) !== expected) await useOnFloor(action, item, target);
    for (let attempt = 0; attempt < 9 && await blockAt(action, target) !== expected; attempt++) {
      await setTimeout(150);
    }
    assert.equal(await blockAt(action, target), expected, `The ${pattern} ignition did not become ${expected}`);
  }
  // The player holds position during the autonomous measurement. The native
  // witness records owner motion and releases the rescue phase.
  await action('stop');
  const watchDog = async () => {
    if (Number.isInteger(dogId)) await action('look', { entityId: dogId });
  };
  let state;
  for (let attempt = 0; attempt < 360; attempt++) {
    state = await readLive();
    await show(state);
    if (state?.health > 0) await watchDog();
    if (state && (state.phase === 'rescue' || state.phase === 'regroup')) break;
    await setTimeout(300);
  }
  assert.ok(state?.phase === 'rescue' || state?.phase === 'regroup', 'The forest-fire observation did not advance');
  if (state.phase === 'rescue' && state.health > 0) {
    await narrate('Decision', 'Try the rescue water from dry ground.');
    await writeMarker('forest-fire-rescue');
    await useOnFloor(action, 'minecraft:water_bucket', rescue, { approach: true });
    await setTimeout(300);
    if (await blockAt(action, rescue) === 'minecraft:water') await writeMarker('forest-fire-rescue-water');
    if (obstruction && /_(?:log|leaves)$/.test(await blockAt(action, obstruction) ?? '')
        && (await breakVisible(action, obstruction))?.broken) await writeMarker('forest-fire-rescue-cleared');
  }
  if (state.health > 0) {
    await narrate('Decision', 'Wait on the open west path for Mushroom to regroup.');
    // zMdFzj: the fire reflex can interrupt the walk as we step down from the lookout.
    const walkToSafety = () => action('go_to', { pos: assembly, stopDistance: 0.6, maxTicks: 100 });
    let walk = await walkToSafety();
    for (let retry = 0; !walk?.arrived && walk?.reason?.startsWith('interrupted:') && retry < 3; retry++) {
      await setTimeout(500);
      walk = await walkToSafety();
    }
    assert.ok(walk?.arrived, `Could not reach the forest-fire regroup point: ${walk?.reason ?? 'walk failed'}`);
    await watchDog();
  }
  await writeMarker('forest-fire-regroup');
  for (let attempt = 0; attempt < 100; attempt++) {
    state = await readLive();
    await show(state);
    if (state?.phase === 'finished') return;
    await setTimeout(300);
  }
  throw new Error('The forest-fire regroup observation did not finish');
}
