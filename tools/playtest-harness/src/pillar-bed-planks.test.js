const test = require('node:test');
const assert = require('node:assert/strict');

// 5DVIp9: the bed's last three boards went into a pillar during the wool search, leaving the bed 1 board short 100 blocks from a tree.
test('climbing out keeps the bed\'s three planks', async () => {
  const { climbWithEarth } = await import('./expedition-home.mjs');
  const calls = [];
  const action = async name => {
    calls.push(name);
    if (name === 'get_inventory') {
      return { slots: [{ id: 'minecraft:crafting_table', count: 1 }, { id: 'minecraft:oak_planks', count: 3 },
        { id: 'minecraft:stick', count: 5 }] };
    }
    throw new Error(`unexpected ${name}`);
  };
  const player = { inWorld: true, onGround: true, health: 20, food: 20, position: { x: 57.5, y: 68, z: -104.3 } };
  assert.equal(await climbWithEarth(action, player), false);
  assert.ok(!calls.includes('place_block'));
});
