'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

// diKHu7: the stone phase arrived with 3 spruce planks, 5 sticks and no table, then failed on "Missing crafting_table".
test('a carried workbench is left alone', async () => {
  const { ensureCarriedWorkbench } = await import('./expedition-home.mjs');
  await ensureCarriedWorkbench(async () => ({ slots: [{ id: 'minecraft:crafting_table', count: 1, slot: 2 }] }),
    async () => assert.fail('should not craft'));
});

test('four planks and no table crafts the workbench', async () => {
  const { ensureCarriedWorkbench } = await import('./expedition-home.mjs');
  const crafted = [];
  await ensureCarriedWorkbench(async () => ({ slots: [{ id: 'minecraft:spruce_planks', count: 4, slot: 6 }] }),
    async (item, n) => { crafted.push([item, n]); });
  assert.deepEqual(crafted, [['minecraft:crafting_table', 1]]);
});
