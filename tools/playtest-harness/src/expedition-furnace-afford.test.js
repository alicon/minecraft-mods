const assert = require('node:assert/strict');
const test = require('node:test');

// uwvbIe: 11 cobblestone, one placed as a pillar to reach the table, 3 spent on the pickaxe -> 7 left.
test('uwvbIe: skip the furnace craft until the pack holds eight cobblestone', async () => {
  const { furnaceAffordable } = await import('./expedition-home.mjs');
  const pack = cobble => ({ slots: [{ id: 'minecraft:cobblestone', count: cobble, slot: 1 }] });
  assert.equal(furnaceAffordable(pack(7)), false);
  assert.equal(furnaceAffordable(pack(8)), true);
  assert.equal(furnaceAffordable({ slots: [...pack(10).slots, { id: 'minecraft:furnace', count: 1, slot: 2 }] }), false);
});
