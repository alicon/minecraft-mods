import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fireAtTarget } from './expedition-target-reach.mjs';

export async function runNativeReachProbe(action, report) {
  const { x, y, z, entityId } = JSON.parse(await readFile(join(report, 'reach-probe.json'), 'utf8'));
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
    ['place_block', { pos: [x, y + 1, z + 2] }],
  ]) {
    const answer = await action(name, args);
    // Placement requires a building block in hand.
    if (name === 'place_block') {
      await action('select_slot', { slot: 2 });
      assert.equal((await action(name, args)).status, 'blocked');
    } else {
      assert.equal(answer?.status, 'blocked', name);
    }
  }
  await action('select_slot', { slot: 0 });
  const open = await fireAtTarget(action, point, item);
  assert.equal(open?.completed, true, JSON.stringify(open));
  for (let attempt = 0; attempt < 15 && await arrowCount() === before; attempt++) await setTimeout(100);
  assert.equal(await arrowCount(), before - 1);

  const profiles = {};
  for (const tool of ['bow', 'crossbow', 'trident', 'snowball', 'egg', 'ender_pearl', 'splash_potion', 'wind_charge']) {
    const result = await action('can_reach', { ...point, z: z + 4.5, item: `minecraft:${tool}` });
    assert.equal(result?.ok, true, `${tool}: ${JSON.stringify(result)}`);
    assert.ok(Number.isFinite(result.aim.pitch));
    profiles[tool] = result.flightTicks;
  }
  const distant = await action('can_reach', { ...point, z: z + 500, item });
  assert.equal(distant.status, 'out_of_range');
  await writeFile(join(report, 'native-reachability.json'), JSON.stringify({
    blocked, open, profiles, arrows: { before, after: await arrowCount() },
  }, null, 2));
}
