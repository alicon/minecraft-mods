const assert = require('node:assert/strict');
const test = require('node:test');

async function firstHaul({ blocks, afterFirst = {}, wear = 0, hasBucket = false }) {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131, damage: wear };
  const iron = { id: 'minecraft:raw_iron', count: 0 };
  const slots = [pick, iron, { id: 'minecraft:coal', count: 1 }];
  if (hasBucket) slots.push({ id: 'minecraft:bucket', count: 1 });
  let crosshair;
  const home = new Error('Returned to camp');
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 5000,
        gameTime: 5000 + 20 * iron.count, position: { x: 0.5, y: 64, z: 0.5 }, crosshair,
        ...(iron.count ? afterFirst : {}) };
      case 'get_inventory': return { mainHand: pick, slots };
      case 'get_blocks': return { cells: blocks.map(([x, y, z,b = 'iron_ore']) => ({ x, y, z,b: 'minecraft:' + b })) };
      case 'get_entities': return { entities: [] };
      case 'look':
        crosshair = { pos: args.at, block: 'minecraft:iron_ore' };
        return {};
      case 'break_block': {
        const i = blocks.findIndex(block => String(block.slice(0, 3)) === String(args.pos));
        assert.ok(i >= 0);
        blocks.splice(i, 1);
        iron.count++;
        pick.damage++;
        return { broken: true };
      }
      default: assert.fail('Unexpected action before the first haul: ' + name);
    }
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('Crafted before bringing the ore home'),
    { bed: [12, 64, 0] }, { bringFirstIronHome: async () => { throw home; } }), error => error === home);
  return iron.count;
}

test('bring the reachable vein home in one trip and stop at the outstanding kit cost', async () => {
  const vein = [[1, 65, 0], [2, 65, 0], [2, 65, 1], [2, 65, 2], [2, 64, 2]];
  assert.equal(await firstHaul({ blocks: vein, hasBucket: true }), 4);
  assert.deepEqual(vein, [[2, 64, 2]]);
});

test('stop the haul at water, depleted tools or an unsafe player', async () => {
  const vein = () => [[1, 65, 0], [2, 65, 0]];
  assert.equal(await firstHaul({ blocks: [...vein(), [3, 65, 0, 'water']] }), 1);
  assert.equal(await firstHaul({ blocks: vein(), wear: 122 }), 1);
  assert.equal(await firstHaul({ blocks: vein(), afterFirst: { food: 10 } }), 1);
});

test('bring a partial haul back when the last reachable ore is gone', async () => {
  assert.equal(await firstHaul({ blocks: [[1, 65, 0], [2, 65, 0], [9, 65, 0]] }), 2);
});
