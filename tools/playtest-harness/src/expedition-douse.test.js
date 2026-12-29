const assert = require('node:assert/strict');
const test = require('node:test');

// gxc5AO: lit at (-1052.5, 124, 853.5) with 18.08 HP and a water bucket in the hotbar.
const burning = { onFire: true, onGround: true, inWater: false, dead: false, health: 18.08,
  dimension: 'minecraft:overworld', position: { x: -1052.5, y: 124, z: 853.5 }, yaw: 16.07, pitch: 4 };

function world({ bucket = 'minecraft:water_bucket' } = {}) {
  const slots = [{ slot: 0, id: 'minecraft:iron_shovel', count: 1 }, { slot: 3, id: bucket, count: 1 }];
  const calls = [];
  let selectedSlot = 0;
  let onFire = true;
  const inventory = () => ({ selectedSlot, mainHand: { ...slots.find(s => s.slot === selectedSlot) },
    slots: slots.map(s => ({ ...s })) });
  const action = async (name, args = {}) => {
    calls.push([name, args]);
    if (name === 'get_inventory') return inventory();
    if (name === 'select_slot') { selectedSlot = args.slot; return inventory(); }
    if (name === 'observe') return { ...burning, onFire };
    if (name === 'use_item') {
      const held = slots.find(s => s.slot === selectedSlot);
      if (held.id === 'minecraft:water_bucket') { held.id = 'minecraft:bucket'; onFire = false; }
      else if (held.id === 'minecraft:bucket') held.id = 'minecraft:water_bucket';
      return { success: true };
    }
    return {};
  };
  return { action, calls, inventory };
}

test('a burning player pours water at their feet, scoops it back and takes the old tool', async () => {
  const { douseSelf } = await import('./expedition-forest-fire.mjs');
  const { action, calls, inventory } = world();
  assert.equal(await douseSelf(action, burning), true);
  assert.equal(calls.filter(([name]) => name === 'use_item').length, 2);
  assert.ok(calls.some(([name, args]) => name === 'look' && args.pitch === 90));
  assert.equal(inventory().slots[1].id, 'minecraft:water_bucket');
  assert.equal(inventory().mainHand.id, 'minecraft:iron_shovel');
});

test('no pour in the Nether, in mid-air or without water', async () => {
  const { douseSelf } = await import('./expedition-forest-fire.mjs');
  for (const [player, options] of [[{ ...burning, dimension: 'minecraft:the_nether' }],
    [{ ...burning, onGround: false }], [{ ...burning, onFire: false }], [burning, { bucket: 'minecraft:bucket' }]]) {
    const { action, calls } = world(options);
    assert.equal(await douseSelf(action, player), false);
    assert.ok(!calls.some(([name]) => name === 'use_item'));
  }
});
