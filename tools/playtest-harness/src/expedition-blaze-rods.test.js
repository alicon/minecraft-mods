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

test('a blaze behind a fortress wall does not cost an arrow', async () => {
  const { shootBlaze } = await import('./expedition-blaze-rods.mjs');
  const player = { position: { x: 219.5, y: 76, z: -160.5 } };
  const blaze = { uuid: 'blaze', pos: [219.5, 74, -167.5], health: 20 };
  const blocker = { x: 219, y: 76, z: -163, b: 'minecraft:netherrack' };
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') {
      assert.ok(Math.abs(blocker.z - args.center[2]) <= Math.floor(args.size[2] / 2));
      return { cells: [blocker], stats: { unloadedChunks: 0 } };
    }
    assert.fail('An occluded shot must not draw the bow: ' + name);
  };
  assert.equal(await shootBlaze(action, player, blaze), false);
});

test('a clear, loaded path lets the player shoot a blaze', async () => {
  const { shootBlaze } = await import('./expedition-blaze-rods.mjs');
  const player = { position: { x: 219.5, y: 76, z: -160.5 } };
  const blaze = { uuid: 'blaze', pos: [219.5, 74, -167.5], health: 20 };
  const bow = { id: 'minecraft:bow', count: 1, slot: 0 };
  let draws = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: args.type ? [{ ...blaze, health: 15 }] : [] };
      case 'get_blocks': return { cells: [], stats: { unloadedChunks: 0 } };
      case 'get_inventory': return { slots: [bow], mainHand: bow };
      case 'select_slot': return { mainHand: bow };
      case 'look': return args;
      case 'use_item': draws++; return { completed: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await shootBlaze(action, player, blaze), true);
  assert.equal(draws, 1);
});

for (const protectedByPiglin of [false, true]) {
  test(protectedByPiglin ? 'a blaze shot does not lead into a neutral piglin' : 'a blaze shot tracks its target while the bow is drawn', async () => {
    const { shootBlaze } = await import('./expedition-blaze-rods.mjs');
    const player = { position: { x: 219.5, y: 76, z: -160.5 }, health: 20, onGround: true };
    const blaze = { type: 'minecraft:blaze', uuid: 'blaze', pos: [219.5, 74, -167.5], health: 20 };
    const moved = { ...blaze, pos: [220.5, 74, -167.5] };
    const piglin = { type: 'minecraft:zombified_piglin', pos: [224, 74, -167.5] };
    const bow = { id: 'minecraft:bow', count: 1, slot: 0 };
    const looks = [];
    let draw;
    let samples = 0;
    let settled = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities':
          if (args.type) return { entities: [{ ...moved, health: 14 }] };
          return { entities: samples >= 2 ? [moved, ...(protectedByPiglin ? [piglin] : [])] : [blaze] };
        case 'get_blocks': return { cells: [], stats: { unloadedChunks: 0 } };
        case 'get_inventory': return { slots: [bow], mainHand: bow };
        case 'select_slot': return { mainHand: bow };
        case 'look': looks.push({ yaw: args.yaw, drawing: Boolean(draw) && !settled }); return args;
        case 'use_item':
          draw = new Promise(resolve => setTimeout(resolve, 550));
          return draw.then(() => { settled = true; return { completed: true }; });
        case 'observe':
          samples++;
          return { ...player, inWorld: true, gameTime: 100 + samples * 4, agent: { useTicksLeft: [12, 8][samples - 1] ?? 0 } };
        default: assert.fail(name);
      }
    };
    assert.equal(await shootBlaze(action, player, blaze), true);
    assert.equal(looks[0].drawing, false);
    if (protectedByPiglin) assert.equal(looks.length, 1);
    else assert.ok(looks.some(look => look.drawing && look.yaw > -162 && look.yaw < 0), 'No leading aim was applied during the draw');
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
