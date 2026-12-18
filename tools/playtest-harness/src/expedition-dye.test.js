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
