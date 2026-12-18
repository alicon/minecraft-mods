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

test('cdJLIG: take a full bed color within reach before finding sheep', async () => {
  const { bedDyePatch, stepOut } = await import('./expedition-home.mjs');
  const player = { position: { x: -219.704, y: 63, z: 591.535 } };
  const stock = { slots: [] };
  const cells = [[-219, 591], [-220, 593], [-222, 592], [-217, 594]].map(([x, z], i) =>
    ({ x, y: 63, z, b: i === 3 ? 'minecraft:dandelion' : 'minecraft:poppy' }));
  const tried = new Set();
  const broken = [];
  await stepOut(async (action, args) => {
    if (action === 'break_block') broken.push(args.pos);
    return {};
  }, { ...player, onGround: true }, [], undefined, 'grass', new Set(), undefined, undefined, 90,
  { volume: { cells }, bedDye: { stock, tried: new Set() } });
  assert.deepEqual(broken, [[-219, 63, 591]]);
  const pick = () => bedDyePatch(player, cells, stock, tried);
  assert.deepEqual(pick()?.pos, [-219, 63, 591]);
  tried.add('-219,63,591');
  assert.equal(pick(), undefined);
  stock.slots.push({ id: 'minecraft:poppy', count: 1 });
  assert.deepEqual(pick()?.pos, [-220, 63, 593]);
  stock.slots[0].count = 3;
  assert.equal(pick(), undefined);
});
