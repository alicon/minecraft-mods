const assert = require('node:assert/strict');
const test = require('node:test');

const bed = [30, 90, -108];
const player = {
  inWorld: true, dimension: 'minecraft:overworld', onGround: true, raining: true,
  timeOfDay: 3686, health: 20, food: 19, threats: [],
  position: { x: 29.1485, y: 90, z: -107.2883 },
};

test('THJaIu: adoption waits for the storm sleeper to wake before doing camp work', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  let sleeping = true;
  const action = async name => {
    if (name === 'observe' && sleeping) {
      sleeping = false;
      return { ...player, screen: 'InBedChatScreen' };
    }
    if (name === 'observe') return { ...player, raining: false, timeOfDay: 0 };
    if (name === 'get_entities') return { entities: [{ name: 'Mushroom', uuid: 'original' }] };
    if (name === 'get_inventory') return { slots: [{ id: 'mushroom_yorkie:field_guide', count: 1 }] };
    assert.fail(`Unexpected camp work after sleep began: ${name}`);
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { sleepStarted: true }), 'original');
});

test('THJaIu: try the bed after landing and defer work only if Minecraft accepts sleep', async () => {
  const { tryRainyCampBed } = await import('./expedition-home.mjs');
  for (const accepted of [true, false]) {
    let landed = false;
    let uses = 0;
    const action = async (name, args) => {
      if (name === 'observe' && !landed) {
        landed = true;
        return { ...player, timeOfDay: 3683, onGround: false };
      }
      if (name === 'observe') return player;
      if (name === 'get_inventory') return { slots: [{ id: 'minecraft:mutton', count: 7 }] };
      assert.equal(name, 'interact_block');
      assert.deepEqual(args.pos, bed);
      uses++;
      return accepted ? { screenOpened: 'InBedChatScreen' } : { success: true };
    };
    assert.equal(await tryRainyCampBed(action, bed), accepted);
    assert.equal(uses, 1);
  }
  for (const state of [{ raining: false }, { threats: [{ distance: 7 }] }, { position: { x: 29.5, y: 93, z: -97.59 } }]) {
    assert.equal(await tryRainyCampBed(async name => {
      assert.equal(name, 'observe');
      return { ...player, ...state };
    }, bed), false);
  }
});

test('keep the first-meal errand when the player has no food for Mushroom', async () => {
  const { tryRainyCampBed } = await import('./expedition-home.mjs');
  assert.equal(await tryRainyCampBed(async name => {
    if (name === 'observe') return player;
    assert.equal(name, 'get_inventory');
    return { slots: [] };
  }, bed), false);
});
