const test = require('node:test');
const assert = require('node:assert/strict');

test('the wool scout can finish a bed from common wildflowers in Java 1.21.11', async () => {
  const { findDyeSource, matchWoolWithDye } = await import('./expedition-home.mjs');
  for (const [flower, color] of [
    ['cornflower', 'blue'], ['blue_orchid', 'light_blue'], ['orange_tulip', 'orange'],
    ['pink_tulip', 'pink'], ['pink_petals', 'pink'], ['allium', 'magenta'],
  ]) {
    const name = 'minecraft:' + flower;
    const wool = 'minecraft:' + color + '_wool';
    const dye = 'minecraft:' + color + '_dye';
    const player = { position: { x: 0.5, y: 70, z: 0.5 } };
    const stock = { slots: [{ id: wool, count: 2 }, { id: 'minecraft:white_wool', count: 1 }] };
    const scan = async (_, { blocks }) => ({ matches: blocks.includes(name) ?
      [{ name, positions: [[2, 70, 0]] }] : [] });
    const target = await findDyeSource(scan, player, stock, new Set());
    assert.equal(target?.color, color, flower);
    assert.equal(target.dyeYield, 1);
    stock.slots.push({ id: name, count: 1 });
    const crafted = [];
    const craft = async (item, n) => {
      crafted.push([item, n]);
      if (item === dye) stock.slots[2] = { id: dye, count: 1 };
      else stock.slots = [{ id: wool, count: 3 }];
    };
    assert.equal(await matchWoolWithDye(async () => stock, craft, stock), color);
    assert.deepEqual(crafted, [[dye, 1], [wool, 1]]);
  }
});

test('cdJLIG: take enough nearby poppies for a mixed bed before leaving the flower patch', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const position = { x: -219.7, y: 63, z: 591.5 };
  const flowers = [[-219, 591], [-222, 592], [-220, 593], [-221, 594]];
  const ground = Array.from({ length: 13 }, (_, i) => ({
    x: -220, y: 62, z: 590 + i, b: 'minecraft:grass_block',
  }));
  for (const quantity of [4, 2]) {
    const plants = flowers.slice(0, quantity).map(([x, z]) => ({ x, y: 63, z, b: 'minecraft:poppy' }));
    const walked = new Error('continued scouting');
    let picked = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { position, inWorld: true, onGround: true, health: 20, food: 16,
          dimension: 'minecraft:overworld', timeOfDay: 10_308, gameTime: 10_308, threats: [] };
        case 'get_inventory': return { slots: picked ? [{ id: 'minecraft:poppy', count: picked }] : [] };
        case 'get_entities': return { entities: [] };
        case 'scan_blocks': return { matches: [] };
        case 'get_blocks': return { cells: [...ground, ...plants] };
        case 'break_block': {
          const index = plants.findIndex(({ x, y, z }) => String([x, y, z]) === String(args.pos));
          assert.ok(index >= 0);
          plants.splice(index, 1);
          picked++;
          return { broken: true };
        }
        case 'look': return {};
        case 'go_to': throw walked;
        default: assert.fail(name);
      }
    };
    await assert.rejects(gatherWool(action, async () => false, undefined, () => assert.fail('no wool yet')),
      error => error === walked);
    assert.equal(picked, quantity === 4 ? 3 : 0);
  }
});
