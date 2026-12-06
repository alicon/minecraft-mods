import { setTimeout } from 'node:timers/promises';

export async function packTorchReserve(action, limit = 64) {
  const stock = await action('get_inventory');
  const count = (kind, inventory) => inventory?.slots?.reduce((total, stack) =>
    total + (kind.test(stack.id) ? stack.count : 0), 0) ?? 0;
  const torches = /^minecraft:torch$/;
  const before = count(torches, stock);
  const coal = count(/^minecraft:(?:coal|charcoal)$/, stock);
  const sticks = count(/^minecraft:stick$/, stock) + 4 * Math.floor(count(/_planks$/, stock) / 2);
  const planned = Math.min(coal, sticks, Math.floor(Math.max(0, limit - before) / 4));
  for (let batch = 0; batch < planned; batch++) {
    if (!await craftTorchBatch(action)) break;
  }
  return planned ? count(torches, await action('get_inventory')) : before;
}

export async function craftTorchBatch(action) {
  const planks = /_planks$/;
  const torch = 'minecraft:torch';
  const stick = 'minecraft:stick';
  const stock = await action('get_inventory');
  if (!stock?.slots.some(slot => slot.id === stick)) {
    if (!await craftGridBatch(action, stick, [slot => planks.test(slot.id), slot => planks.test(slot.id)])) return false;
  }
  return craftGridBatch(action, torch, [slot => /^(minecraft:coal|minecraft:charcoal)$/.test(slot.id),
    slot => slot.id === stick]);
}

async function craftGridBatch(action, item, ingredients) {
  if ((await action('craft', { item, count: 4 }))?.success) return true;
  // The recipe book can be locked even though a Survival player can click
  // the ordinary 2×2 grid. Leave any pre-existing inventory work alone.
  const menu = await action('get_container');
  if (menu?.type !== 'inventory' || menu.carried || !menu.slots?.every(slot =>
    slot.section !== 'grid' && slot.section !== 'result')) return false;
  const place = async (source, target) => {
    const picked = await action('click_slot', { slot: source.slot, action: 'left' });
    if (picked?.carried?.id !== source.id) return false;
    try {
      return Boolean(await action('click_slot', { slot: target, action: 'right' }));
    } finally {
      const current = await action('get_container');
      if (current?.carried?.id === source.id) await action('click_slot', { slot: source.slot, action: 'left' });
    }
  };
  const count = stock => stock?.slots.filter(slot => slot.id === item).reduce((total, slot) => total + slot.count, 0);
  const before = count(await action('get_inventory'));
  try {
    for (const [index, ingredient] of ingredients.entries()) {
      const current = await action('get_container');
      const source = current?.slots.find(slot => slot.section === 'player' && ingredient(slot));
      if (!source || !await place(source, 1 + index * 2)) return false;
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await action('get_container');
      const output = current?.slots.find(slot => slot.section === 'result' && slot.id === item);
      if (output) {
        await action('click_slot', { slot: output.slot, action: 'shift' });
        return count(await action('get_inventory')) > before;
      }
      await setTimeout(75);
    }
    return false;
  } finally {
    const current = await action('get_container');
    if (current?.type === 'inventory' && !current.carried) {
      for (const slot of current.slots.filter(entry => entry.section === 'grid')) {
        await action('click_slot', { slot: slot.slot, action: 'shift' });
      }
    }
  }
}
