const assert = require('node:assert/strict');
const test = require('node:test');

const camp = [0, 64, 0];
const original = 'original-mushroom';
const meal = 'minecraft:cooked_beef';
const cells = Array.from({ length: 13 }, (_, index) => ({
  x: index - 4, y: 63, z: 0, b: 'minecraft:nether_bricks',
}));

function fortressCamp({ health, portions = 1, startingX = 5.5 }) {
  let x = startingX;
  let focused;
  const events = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities':
        return { entities: [
          { id: 6, uuid: 'other-dog', health: 1, distance: 1, pos: [4.5, 64, 0.5] },
          { id: 7, uuid: original, health, distance: Math.abs(x - 0.5), pos: [0.5, 64, 0.5] },
        ] };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 20, threats: [],
          position: { x, y: 64, z: 0.5 }, crosshair: focused && { id: focused } };
      case 'get_blocks': return { cells };
      case 'go_to':
        x = args.pos[0] + 0.5;
        events.push('walk');
        return { arrived: true, position: [x, 64, 0.5] };
      case 'get_inventory':
        return portions ? { slots: [{ slot: 0, id: meal, count: portions }], mainHand: { id: meal } }
          : { slots: [] };
      case 'look': focused = args.entityId; return { yaw: 90 };
      case 'interact_entity':
        assert.equal(args.entityId, 7);
        assert.ok(x <= 1.5, 'The player returned to the camp before feeding Mushroom');
        portions--;
        health = 12;
        events.push('feed');
        return { success: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  return { action, events };
}

test('a blaze hunt returns to feed the original Mushroom after his first starvation tick', async () => {
  const { careForFortressCompanion } = await import('./expedition-blaze-rods.mjs');
  const { action, events } = fortressCamp({ health: 11 });
  assert.equal(await careForFortressCompanion(action, original, camp), true);
  assert.ok(events.includes('walk'));
  assert.deepEqual(events.slice(-1), ['feed']);
});

test('a healthy original Mushroom can stay in camp while the blaze hunt continues', async () => {
  const { careForFortressCompanion } = await import('./expedition-blaze-rods.mjs');
  const { action, events } = fortressCamp({ health: 12, portions: 0 });
  assert.equal(await careForFortressCompanion(action, original, camp), false);
  assert.deepEqual(events, []);
});

test('a blaze hunt regroups with the hungry Mushroom before reporting a missing meal', async () => {
  const { careForFortressCompanion } = await import('./expedition-blaze-rods.mjs');
  const { action, events } = fortressCamp({ health: 11, portions: 0 });
  await assert.rejects(careForFortressCompanion(action, original, camp), /no meal to feed Mushroom/i);
  assert.ok(events.includes('walk'));
  assert.ok(!events.includes('feed'));
});
