const assert = require('node:assert/strict');
const test = require('node:test');

test('a cobweb at body height is cut with the sword before stepping', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const calls = [];
  const cells = [];
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) for (let y = 9; y <= 12; y++) {
    cells.push({ x, y, z, b: y === 9 ? 'minecraft:stone_bricks' : x === 1 && z === 0 && y === 10 ? 'minecraft:cobweb' : 'minecraft:air' });
  }
  const action = async (name, args) => {
    calls.push([name, args]);
    if (name === 'get_inventory') return { selectedSlot: 0, slots: [{ slot: 3, id: 'minecraft:iron_sword', count: 1 }] };
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:iron_sword' } };
    if (name === 'break_block') return { broken: true };
    return {};
  };
  const player = { onGround: true, inWater: false, position: { x: 0.5, y: 10, z: 0.5 } };
  assert.equal(await stepOut(action, player, [], [5, 10, 0], 'stronghold', new Set(), undefined, undefined, 90,
    { volume: { cells } }), true);
  const cut = calls.find(([name]) => name === 'break_block');
  assert.deepEqual(cut[1].pos, [1, 10, 0]);
  assert.equal(cut[1].maxTicks, 40);
});
