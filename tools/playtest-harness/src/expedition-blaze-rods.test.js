const assert = require('node:assert/strict');
const test = require('node:test');

test('a generated fortress bridge can be spotted from below', async () => {
  const { observedFortress } = await import('./expedition-blaze-rods.mjs');
  const elevated = [8, 76, 2];
  const found = await observedFortress(async (name, args) => {
    assert.equal(name, 'scan_blocks');
    assert.ok(args.radius >= 32);
    return { matches: [{ positions: [elevated, [40, 63, 0]] }] };
  }, [0, 61, 0]);
  assert.deepEqual(found, elevated);
});

const camp = [0, 64, 0];
const original = 'original-mushroom';
const meal = 'minecraft:cooked_beef';
const cells = Array.from({ length: 13 }, (_, index) => ({
  x: index - 4, y: 63, z: 0, b: 'minecraft:nether_bricks',
}));

for (const status of ['blocked', 'ok', 'closed-during-draw']) {
  test(`the blaze shot uses the native target guard: ${status}`, async () => {
    const { shootBlaze } = await import('./expedition-blaze-rods.mjs');
    const blaze = { id: 12, uuid: 'blaze', health: 20 };
    const bow = { id: 'minecraft:bow', count: 1, slot: 0 };
    const draws = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [bow], mainHand: bow };
        case 'select_slot': return { mainHand: bow };
        case 'can_reach':
          assert.equal(args.entityId, blaze.id);
          return status === 'blocked' ? { status, blockedAt: [3, 69, 4] } : { status: 'ok', ok: true };
        case 'use_item':
          draws.push(args);
          return status === 'ok' ? { completed: true } : { status: 'blocked', blockedAt: [3, 69, 4] };
        case 'get_entities': return { entities: [{ ...blaze, health: 15 }] };
        default: assert.fail(name);
      }
    };
    assert.equal(await shootBlaze(action, blaze), status === 'ok');
    assert.equal(draws.length, status === 'blocked' ? 0 : 1);
    if (draws.length) assert.equal(draws[0].entityId, blaze.id);
  });
}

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
        return { inWorld: true, dimension: 'minecraft:the_nether', onGround: true, health: 20, food: 20, threats: [],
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

test('the Nether shelter cannot be reached by walking toward its coordinates after an Overworld respawn', async () => {
  const { careForFortressCompanion } = await import('./expedition-blaze-rods.mjs');
  const action = async name => {
    if (name === 'get_entities') return { entities: [] };
    if (name === 'observe') return { inWorld: true, dimension: 'minecraft:overworld', health: 20,
      onGround: true, position: { x: 148, y: 63, z: 132 } };
    assert.fail(`Unexpected Overworld travel action: ${name}`);
  };
  await assert.rejects(careForFortressCompanion(action, original, camp), /requires the Nether/);
});
