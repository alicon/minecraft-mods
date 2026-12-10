import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fireAtTarget } from './expedition-target-reach.mjs';

export async function runNativeReachProbe(action, report) {
  const { x, y, z, entityId, coveredBlazeId, visibleBlazeId } = JSON.parse(await readFile(join(report, 'reach-probe.json'), 'utf8'));
  let coveredBlaze;
  let visibleBlaze;
  for (let attempt = 0; attempt < 10; attempt++) {
    const threats = (await action('observe'))?.threats ?? [];
    coveredBlaze = threats.find(threat => threat.id === coveredBlazeId);
    visibleBlaze = threats.find(threat => threat.id === visibleBlazeId);
    if (coveredBlaze && visibleBlaze) break;
    await setTimeout(100);
  }
  assert.equal(coveredBlaze?.lineOfSight, false, 'The covered blaze must report a blocked sight line');
  assert.equal(visibleBlaze?.lineOfSight, true, 'The visible blaze must report a clear sight line');
  const item = 'minecraft:bow';
  const point = { x: x + 0.5, y: y + 1.45, z: z + 7.5 };
  const barrel = { pos: [x, y + 1, z + 3] };
  const blockedAt = [x, y + 1, z + 1];
  const arrowCount = async () => (await action('get_inventory')).slots
    .filter(stack => stack.id === 'minecraft:arrow').reduce((sum, stack) => sum + stack.count, 0);
  const before = await arrowCount();
  const blocked = await action('can_reach', { ...point, item, suggest: true });
  assert.equal(blocked.status, 'blocked');
  assert.deepEqual(blocked.blockedAt, blockedAt);
  assert.equal((await action('observe')).reachability.status, 'blocked');
  assert.equal((await action('use_item', { ...point, ticks: 24 })).status, 'blocked');
  assert.equal(await arrowCount(), before);

  for (const [name, args] of [
    ['attack_entity', { entityId }], ['break_block', barrel], ['interact_block', barrel],
    ['place_block', { pos: [x, y + 1, z + 4] }],
  ]) {
    if (name === 'place_block') await action('select_slot', { slot: 2 });
    const answer = await action(name, args);
    assert.equal(answer?.status, 'blocked', name);
  }
  await action('select_slot', { slot: 3 });
  const mat = { pos: [x + 1, y, z - 1], face: 'up' };
  const matReach = await action('can_reach', { ...mat, operation: 'block' });
  assert.equal(matReach?.ok, true, JSON.stringify(matReach));
  const matInteraction = await action('interact_block', mat);
  assert.equal(matInteraction?.success, true, JSON.stringify(matInteraction));

  await action('select_slot', { slot: 0 });
  const open = await fireAtTarget(action, point, item);
  assert.equal(open?.completed, true, JSON.stringify(open));
  for (let attempt = 0; attempt < 15 && await arrowCount() === before; attempt++) await setTimeout(100);
  assert.equal(await arrowCount(), before - 1);

  const profiles = {};
  const stance = (await action('observe')).position;
  const clearDirection = { x: stance.x, y: stance.y + 1.5, z: stance.z - 2.5 };
  for (const tool of ['bow', 'crossbow', 'trident', 'snowball', 'egg', 'ender_pearl', 'splash_potion', 'wind_charge']) {
    const result = await action('can_reach', { ...clearDirection, item: `minecraft:${tool}` });
    assert.equal(result?.ok, true, `${tool}: ${JSON.stringify(result)}`);
    assert.ok(Number.isFinite(result.aim.pitch));
    profiles[tool] = result.flightTicks;
  }
  // Put a block in the path after the game has started to draw, then check that no arrow left.
  const closingShot = action('use_item', { ...clearDirection, ticks: 32 });
  let drawing = false;
  try {
    for (let poll = 0; poll < 8; poll++) {
      if ((await action('observe'))?.agent?.useTicksLeft > 15) {
        drawing = true;
        break;
      }
      await setTimeout(40);
    }
    assert.ok(drawing, 'No native bow draw started');
    await writeFile(join(report, 'reach-probe-close'), '');
    const cancelled = await closingShot;
    assert.equal(cancelled?.status, 'blocked', JSON.stringify(cancelled));
    assert.equal(await arrowCount(), before - 1);
  } finally {
    await closingShot;
  }
  const distant = await action('can_reach', { ...point, z: z + 500, item });
  assert.equal(distant.status, 'out_of_range');
  await writeFile(join(report, 'native-reachability.json'), JSON.stringify({
    blocked, open, matReach, matInteraction, profiles, coveredBlaze, visibleBlaze, arrows: { before, after: await arrowCount() },
  }, null, 2));
}
