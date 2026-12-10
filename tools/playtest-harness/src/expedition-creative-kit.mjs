import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

function itemTotals(stacks) {
  const totals = new Map();
  for (const { id, count } of stacks) totals.set(id, (totals.get(id) ?? 0) + count);
  return totals;
}

export function assertFreshInventory(slots, kit) {
  // hSdGIf: a fresh player starts with exactly the supplies declared by the fixture.
  if (!kit) {
    assert.equal(slots.length, 0, 'Expected an empty expedition inventory');
    return;
  }
  const expected = [...kit.items];
  for (const id of kit.armor ?? []) expected.push({ id, count: 1 });
  if (kit.head_equipment) expected.push(kit.head_equipment);
  assert.deepEqual(itemTotals(slots), itemTotals(expected),
    `Fresh expedition inventory is not in the expected state for the ${kit.kit_id} starter kit`);
}

export async function collectCreativeKit(action, report) {
  const raw = await readFile(join(report, 'creative-kit.json'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!raw) return null;
  const kit = JSON.parse(raw);
  assert.equal(kit.origin, 'assisted');
  if (kit.delivery !== 'chest') return kit;

  const { chest } = kit;
  assert.ok(Array.isArray(chest) && chest.length === 3 && chest.every(Number.isSafeInteger), 'Invalid starter chest location');
  const opened = await action('interact_block', { pos: chest });
  assert.equal(opened?.screenOpened, 'ContainerScreen', 'Could not open the randomized starter chest');
  try {
    const slots = (await action('get_container'))?.slots ?? [];
    const loot = slots.filter(slot => slot.section === 'container' && slot.count > 0);
    assert.ok(loot.length > 0, 'The randomized starter chest was empty');
    for (const slot of loot) {
      await action('click_slot', { slot: slot.slot, action: 'shift' });
    }
    const remaining = (await action('get_container'))?.slots;
    assert.ok(remaining && !remaining.some(slot => slot.section === 'container' && slot.count > 0),
      'The randomized starter gear did not move into inventory');
  } finally {
    await action('stop', { closeScreen: true });
  }
  return kit;
}
