import { setTimeout } from 'node:timers/promises';
import { planksFromWood } from './expedition-crafting.mjs';

export async function craftTorchPlanks(action, logId) {
  return craftGridBatch(action, planksFromWood(logId), [slot => slot.id === logId]);
}

export async function craftTorchBatch(action) {
  const fuel = /^minecraft:(?:coal|charcoal)$/;
  const planks = /_planks$/;
  const torch = 'minecraft:torch';
  const stick = 'minecraft:stick';
  let stock = await action('get_inventory');
  if (!stock?.slots?.some(slot => fuel.test(slot.id) && (slot.count ?? 1) > 0)) return false;
  if (!stock.slots.some(slot => slot.id === stick && (slot.count ?? 1) > 0)) {
    const plankCount = stock.slots.filter(slot => planks.test(slot.id))
      .reduce((total, slot) => total + (slot.count ?? 0), 0);
    if (plankCount < 2) {
      const carriedLog = stock.slots.find(slot => planksFromWood(slot.id) && (slot.count ?? 1) > 0);
      if (!carriedLog) return false;
      if (!await craftTorchPlanks(action, carriedLog.id)) return false;
      stock = await action('get_inventory');
    }
    if (!await craftGridBatch(action, stick, [slot => planks.test(slot.id), slot => planks.test(slot.id)])) return false;
  }
  return craftGridBatch(action, torch, [slot => fuel.test(slot.id), slot => slot.id === stick]);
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
