const assert = require('node:assert/strict');
const test = require('node:test');

test('hSdGIf admits exactly the declared explorer supplies at a fresh start', async () => {
  const { assertFreshInventory } = await import('./expedition-creative-kit.mjs');
  const items = [
    ['iron_shovel', 1], ['iron_sword', 1], ['shield', 1], ['water_bucket', 1],
    ['cobblestone', 16], ['stick', 12], ['oak_boat', 1], ['coal', 8], ['iron_pickaxe', 1],
    ['iron_axe', 1], ['torch', 64], ['cooked_beef', 64], ['red_bed', 1],
  ].map(([name, count]) => ({ id: `minecraft:${name}`, count }));
  const kit = { kit_id: 'explorer', items };
  const slots = items.map((item, slot) => ({ ...item, slot }));
  assertFreshInventory(slots, kit);
  assertFreshInventory([], null);
  assert.throws(() => assertFreshInventory(slots, null), /empty expedition inventory/);
  assert.throws(() => assertFreshInventory(slots.slice(1), kit), /explorer starter kit/);
  assert.throws(() => assertFreshInventory([...slots, slots[4]], kit), /explorer starter kit/);
});

test('starter supplies can occupy different stacks and equipment slots after delivery', async () => {
  const { assertFreshInventory } = await import('./expedition-creative-kit.mjs');
  const torch = { id: 'minecraft:torch', count: 32 };
  const helmet = 'minecraft:iron_helmet';
  assertFreshInventory([{ id: helmet, count: 1, slot: 39 }, { ...torch, count: 64, slot: 5 }],
    { items: [torch, torch], armor: [helmet] });
});
