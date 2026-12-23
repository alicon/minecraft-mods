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

test('1MSjww: a fortress scout follows Mushroom toward a fortress but ignores a bastion', async () => {
  const { earnBlazeRods } = await import('./expedition-blaze-rods.mjs');
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  const player = { inWorld: true, onGround: true, dimension: 'minecraft:the_nether',
    position: { x: 10.12, y: 50, z: -0.5 }, health: 20 };
  for (const kind of ['bastion_remnant', 'fortress']) {
    const scouting = new Error('kept scouting');
    const followed = new Error('followed the scent');
    const follow = createScentFollower({
      readNotice: async () => ({ at: Date.now(), target: 'structure.mushroom_yorkie.' + kind }),
      action: async () => ({ entities: [{ uuid: original, health: 12, sitting: false, sleeping: false,
        pos: [6.58, 50, -2.67] }] }),
      report: () => { throw followed; },
    });
    const action = async name => {
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'set_reflexes') return {};
      if (name === 'scan_blocks') return { matches: [] };
      assert.equal(name, 'observe');
      await follow(player, original);
      throw scouting;
    };
    await assert.rejects(earnBlazeRods(action, original, { landing: [6, 50, -1] }, 1),
      error => error === (kind === 'fortress' ? followed : scouting));
  }
});

for (const [name, missedFirstAim, distantPiglin, nearbyBlaze] of [
  ['the Nether camp uses the brief moment Mushroom is within interaction reach', false, false],
  ['the Nether camp steps closer on verified dry footing if the stay click cannot reach', true, false],
  ['a distant zombified piglin does not block a Nether camp stay', false, true],
  ['the Nether camp steps out of hostile range before asking Mushroom to stay', true, false, true],
]) test(name, async () => {
  const { parkCompanion } = await import('./expedition-blaze-rods.mjs');
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  const mat = { id: 'mushroom_yorkie:camp_mat', count: 1, slot: 2 };
  const dog = { id: 63, uuid: original, health: 12, sleeping: false,
    distance: distantPiglin ? 3.04 : missedFirstAim ? 4.1 : 3.51,
    pos: distantPiglin ? [-2.56, 68, 20.54] : missedFirstAim ? [-2.11, 68, 21.58] : [-1.25, 68, 20.73] };
  const followFortressScent = createScentFollower({
    action: async () => ({ entities: [{ ...dog, sitting: false }] }),
    readNotice: async () => ({ at: Date.now(), target: 'structure.mushroom_yorkie.fortress' }),
    report: () => assert.fail('The player left the camp to follow the fortress scent before parking Mushroom'),
  });
  let marked = false;
  let placed;
  let sampled = false;
  let aiming = false;
  let sitting = false;
  let z = 17.46;
  const action = async (name, args) => {
    if (name === 'observe') {
      const threats = distantPiglin ? [{ id: 147, type: 'minecraft:zombified_piglin', distance: 6.3, health: 20 }]
        : nearbyBlaze && marked ? [{ id: 233, type: 'minecraft:blaze', distance: z - 9.9, health: 20 }] : [];
      const player = { inWorld: true, onGround: true, dimension: 'minecraft:the_nether', health: 20,
        position: { x: -2.49, y: 68, z }, crosshair: aiming && (!missedFirstAim || z > 18) ? { id: dog.id } : {},
        threats };
      return marked ? followFortressScent(player, original) : player;
    }
    if (name === 'get_inventory') return { selectedSlot: 2, slots: placed ? [] : [mat] };
    if (name === 'select_slot') return { mainHand: mat };
    if (name === 'get_blocks') return { cells: (placed ? [[-3, 17], [-3, 18]] : [[-2, 16]])
      .map(([x, z]) => ({ x, y: 67, z, b: 'minecraft:nether_bricks' })) };
    if (name === 'place_block') {
      placed = args.pos;
      return { placed: true, blockAtPos: mat.id };
    }
    if (name === 'interact_block') {
      marked = true;
      return { success: true };
    }
    if (name === 'get_entities') {
      if (nearbyBlaze && !args.type) return { entities: [{ id: 233, pos: [-2.5, 68, 9.9] }] };
      const missed = args.radius === 12 && sampled && !sitting;
      if (args.radius === 12) sampled = true;
      const distance = !marked ? 2 : z > 18 ? 2.51 : missed ? 4.81 : dog.distance;
      return { entities: [{ ...dog, sitting, distance }] };
    }
    if (name === 'look') {
      aiming = true;
      return {};
    }
    if (name === 'interact_entity') {
      assert.ok(marked);
      assert.equal(args.entityId, dog.id);
      sitting = true;
      return { success: true };
    }
    if (name === 'go_to') {
      assert.ok(missedFirstAim && (nearbyBlaze || aiming));
      assert.deepEqual(args.pos, [-3, 68, 18]);
      z = 18.5;
      return { arrived: true };
    }
    assert.fail(name);
  };
  assert.deepEqual(await parkCompanion(action, original, [-2, 68, 12], [-3, 68, 17]),
    { mat: [-2, 68, 16], dog: { ...dog, sitting: true, distance: missedFirstAim ? 2.51 : dog.distance } });
});

test('fortress scouting reports a deliberate wait for the original companion', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const continued = new Error('rechecking the approach');
  const waits = [];
  let observations = 0;
  const action = async name => {
    if (name === 'scan_blocks') return { matches: [] };
    if (name === 'get_entities') {
      return { entities: [{ uuid: original, health: 12, distance: 10.79, pos: [13.5, 72, 25.74] }] };
    }
    assert.equal(name, 'observe');
    if (observations++) throw continued;
    return { inWorld: true, onGround: true, health: 20, position: { x: 13.5, y: 72, z: 36.54 }, gameTime: 618 };
  };
  action.reportStationary = (activity, gameTime) => waits.push([activity, gameTime]);
  await assert.rejects(scoutNetherFortress(action, original, { landing: [10, 72, 6] }), error => error === continued);
  assert.deepEqual(waits, [['companion', 618]]);
});

test('fc9c3X: face the nearest visible danger with a shield while Mushroom regroups', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const archer = { id: 140, type: 'minecraft:skeleton', distance: 12.6, lineOfSight: true };
  const piglin = { id: 184, type: 'minecraft:piglin', distance: 4.3, lineOfSight: true };
  for (const [near, expected] of [[piglin, 184], [{ ...piglin, lineOfSight: false }, 140]]) {
    const resumed = new Error('rechecking Mushroom');
    const guards = [];
    let observed = false;
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'observe') {
        if (observed) throw resumed;
        observed = true;
        return { inWorld: true, onGround: true, health: 16, position: { x: 21.3, y: 46, z: -5.4 },
          gameTime: 465, threats: [archer, near] };
      }
      if (name === 'get_entities') return { entities: [
        { uuid: original, health: 6.4, distance: 9.3, pos: [13.4, 49, -1.4] },
      ] };
      if (name === 'get_inventory') return { selectedSlot: 3,
        slots: [{ id: 'minecraft:shield', slot: 2, count: 1, damage: 0, maxDamage: 336 }] };
      if (name === 'select_slot') guards.push(args.slot);
      else if (name === 'look') guards.push(args.entityId);
      else if (name === 'use_item') guards.push(args.ticks);
      else assert.fail(name);
      return true;
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: [21, 46, -6] }), error => error === resumed);
    assert.deepEqual(guards, [2, expected, 12]);
  }
});

for (const followsScent of [false, true]) test(followsScent
  ? 'the original dog is recalled from a scent before the Nether camp is marked'
  : 'a stay click that slides toward the portal is corrected at the marked camp', async () => {
  const { parkCompanion } = await import('./expedition-blaze-rods.mjs');
  const mat = { id: 'mushroom_yorkie:camp_mat', count: 1, slot: 2 };
  const guide = { id: 'mushroom_yorkie:field_guide', count: 1, slot: 3 };
  const meat = { id: 'minecraft:cooked_beef', count: 24, slot: 4 };
  const opening = [5, 80, -5];
  const shelter = [2, 80, 1];
  const matPos = [3, 80, 0];
  const dog = { id: 24, uuid: original, health: 12, sleeping: false, sitting: false,
    pos: followsScent ? [-3.59, 82, -6.72] : [2.49, 80, -0.45] };
  let owner = [2.49, 80, 1.50];
  let slot = 2;
  let aim = false;
  let placed = false;
  let clicks = 0;
  let recalls = 0;
  const currentHand = () => slot === guide.slot ? guide : slot === meat.slot ? meat : slot === mat.slot && !placed ? mat : undefined;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, dimension: 'minecraft:the_nether', health: 20,
          position: { x: owner[0], y: owner[1], z: owner[2] }, crosshair: aim ? { id: dog.id } : {} };
      case 'get_inventory':
        return { selectedSlot: slot, mainHand: currentHand(),
          slots: [guide, ...placed ? [] : [mat], ...followsScent ? [meat] : []] };
      case 'select_slot':
        slot = args.slot;
        if (slot === meat.slot) {
          recalls++;
          dog.pos = [2.49, 80, -0.45];
        }
        return { mainHand: currentHand() };
      case 'get_blocks':
        return { cells: [[3, 0], [2, 1], [2, 0], [2, -1], [2, -2], [2, -3]]
          .map(([x, z]) => ({ x, y: 79, z, b: 'minecraft:cobblestone' })) };
      case 'place_block':
        placed = true;
        return { placed, blockAtPos: mat.id };
      case 'interact_block':
        assert.deepEqual(args.pos, matPos);
        return { success: true };
      case 'get_entities':
        return { entities: [{ ...dog, distance: Math.hypot(...dog.pos.map((axis, i) => axis - owner[i])) }] };
      case 'look':
        aim = true;
        return {};
      case 'go_to':
        owner = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
        return { arrived: true };
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        clicks++;
        if (slot === guide.slot) dog.pos = [3.5, 80, 0.5];
        else {
          dog.sitting = !dog.sitting;
          if (clicks === 1) dog.pos = [2.28, 80, -2.94];
        }
        return { success: true };
      default:
        assert.fail(name);
    }
  };
  const parked = await parkCompanion(action, original, opening, shelter);
  assert.equal(parked.dog.uuid, original);
  assert.equal(parked.dog.sitting, true);
  assert.deepEqual(parked.dog.pos, [3.5, 80, 0.5]);
  assert.equal(recalls, followsScent ? 2 : 0);
});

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

test('a blaze shot uses the observed body when the bridge cannot calculate reach', async () => {
  const { shootBlaze } = await import('./expedition-blaze-rods.mjs');
  const blaze = { id: 164, uuid: 'blaze', health: 20, pos: [23.5, 73.02, 23.5] };
  const bow = { id: 'minecraft:bow', count: 1, slot: 0 };
  const inputs = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [bow], mainHand: bow };
      case 'select_slot': return { mainHand: bow };
      case 'can_reach': return { error: 'unknown tool: can_reach' };
      case 'observe': return { position: { x: 20.488, y: 73, z: 16.5 } };
      case 'look':
        assert.ok(args.yaw < -20 && args.yaw > -30 && Number.isFinite(args.pitch));
        inputs.push('aim');
        return {};
      case 'use_item':
        assert.deepEqual(args, { ticks: 24 });
        inputs.push('draw');
        return { completed: true };
      case 'get_entities': return { entities: [{ ...blaze, health: 7 }] };
      default: assert.fail(name);
    }
  };
  assert.equal(await shootBlaze(action, blaze), true);
  assert.deepEqual(inputs, ['aim', 'draw']);
});

test('the legacy blaze shot does not fire through the nearby wall after aiming', async () => {
  const { shootBlaze } = await import('./expedition-blaze-rods.mjs');
  const blaze = { id: 230, uuid: 'blaze', health: 13, pos: [1.18, 65, 32.66] };
  const bow = { id: 'minecraft:bow', count: 1, slot: 5 };
  let aimed = false;
  const action = async name => {
    if (name === 'get_inventory') return { slots: [bow], mainHand: bow };
    if (name === 'select_slot') return { mainHand: bow };
    if (name === 'can_reach') return { error: 'unknown tool: can_reach' };
    if (name === 'observe') return { position: { x: -0.51, y: 68, z: 27.57 },
      crosshair: aimed ? { type: 'block', pos: [-1, 69, 28], block: 'minecraft:nether_bricks' } : { type: 'miss' } };
    if (name === 'look') {
      aimed = true;
      return {};
    }
    assert.fail(`Unexpected player action ${name}`);
  };
  assert.equal(await shootBlaze(action, blaze), false);
  assert.equal(aimed, true);
});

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

test('the player leaves an exposed Nether camp before stopping to eat', async () => {
  const { restAtShelter } = await import('./expedition-blaze-rods.mjs');
  const landing = [1, 64, 0];
  const shooter = { type: 'minecraft:blaze', health: 12, pos: [5.5, 64, 0.5] };
  const terrain = [];
  for (let x = 0; x <= 5; x++) {
    for (let z = 0; z <= 4; z++) terrain.push({ x, y: 63, z, b: 'minecraft:nether_bricks' });
  }
  for (const z of [1, 2]) {
    for (const y of [64, 65]) terrain.push({ x: 3, y, z, b: 'minecraft:nether_bricks' });
  }
  let pose = { x: 1.5, y: 64, z: 0.5 };
  let health = 10;
  let food = 15;
  let bites = 0;
  const stack = { slot: 0, id: meal, count: 1 };
  await restAtShelter(async (name, args) => {
    switch (name) {
      case 'observe': return { position: pose, inWorld: true, dimension: 'minecraft:the_nether',
        onGround: true, health, food };
      case 'set_reflexes': return {};
      case 'get_entities': return { entities: [shooter] };
      case 'get_blocks': return { cells: terrain };
      case 'go_to':
        pose = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: Object.values(pose) };
      case 'get_inventory': return { slots: [stack], mainHand: stack, selectedSlot: 0 };
      case 'select_slot': return { mainHand: stack };
      case 'look': return { pitch: args.pitch };
      case 'use_item': {
        const wallCrossing = 0.5 + (pose.z - 0.5) * 2 / (5.5 - pose.x);
        assert.ok(pose.x < 3 && wallCrossing > 1.1 && wallCrossing < 2.9,
          'a solid wall must block the shot when the player eats');
        bites++;
        health = 17;
        food = 20;
        return { completed: true, food };
      }
      default: assert.fail(`Unexpected action: ${name}`);
    }
  }, landing);
  assert.equal(bites, 1);
});

test('a player cornered by a blaze builds cover before eating', async () => {
  const { restAtShelter } = await import('./expedition-blaze-rods.mjs');
  const pose = { x: -9.7, y: 72, z: 13.51 };
  const shooter = { type: 'minecraft:blaze', health: 12, pos: [-5.66, 72, 7.42] };
  const terrain = [];
  for (let x = -11; x <= -3; x++) {
    for (let z = 6; z <= 14; z++) {
      terrain.push({ x, y: 71, z, b: 'minecraft:nether_bricks' });
      if (x === -11 || z === 14) {
        for (const y of [72, 73]) terrain.push({ x, y, z, b: 'minecraft:nether_bricks' });
      }
    }
  }
  const food = { slot: 0, id: meal, count: 1 };
  const cobble = { slot: 1, id: 'minecraft:cobblestone', count: 2 };
  let selected = food;
  let recovered = false;
  const placed = [];
  await restAtShelter(async (name, args) => {
    switch (name) {
      case 'observe': return { position: pose, inWorld: true, dimension: 'minecraft:the_nether',
        onGround: true, health: recovered ? 17 : 10, food: recovered ? 20 : 15 };
      case 'set_reflexes': return {};
      case 'get_entities': return { entities: [shooter] };
      case 'get_blocks': return { cells: terrain };
      case 'get_inventory': return { slots: [food, cobble], mainHand: selected, selectedSlot: selected.slot };
      case 'select_slot':
        selected = args.slot === food.slot ? food : cobble;
        return { mainHand: selected };
      case 'place_block': {
        assert.equal(selected, cobble);
        const [x, y, z] = args.pos;
        placed.push(args.pos);
        terrain.push({ x, y, z, b: cobble.id });
        return { blockAtPos: cobble.id };
      }
      case 'look': return { pitch: args.pitch };
      case 'use_item':
        assert.equal(selected, food);
        assert.deepEqual(placed, [[-10, 72, 12], [-10, 73, 12]]);
        recovered = true;
        return { completed: true, food: 20 };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  }, [-10, 72, 13]);
  assert.equal(recovered, true);
});

test('a recovered player opens a dry exit through its own temporary cover', async () => {
  const { restAtShelter } = await import('./expedition-blaze-rods.mjs');
  const terrain = new Map();
  const add = (x, y, z, b) => terrain.set(String([x, y, z]), { x, y, z, b });
  for (let x = 19; x <= 25; x++) {
    for (let z = 18; z <= 27; z++) {
      add(x, 72, z, 'minecraft:nether_bricks');
      if (x === 19 || z === 27) {
        add(x, 73, z, 'minecraft:nether_bricks');
        add(x, 74, z, 'minecraft:nether_bricks');
      }
    }
  }
  const food = { slot: 0, id: meal, count: 1 };
  const cobble = { slot: 1, id: 'minecraft:cobblestone', count: 4 };
  const pick = { slot: 2, id: 'minecraft:stone_pickaxe', count: 1, maxDamage: 131, damage: 0 };
  const slots = [food, cobble, pick];
  const placed = [];
  const broken = [];
  let selected = food;
  let recovered = false;
  let crosshair;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { position: { x: 20.4987, y: 73, z: placed.length < 2 ? 26.3273 : 26.5674 }, inWorld: true,
        dimension: 'minecraft:the_nether', onGround: true, health: recovered ? 20 : 10,
        food: recovered ? 20 : 15, crosshair };
      case 'set_reflexes': return {};
      case 'get_entities': return { entities: recovered ? [] : [{ health: 8, pos: [23.89, 73, 19.8] }] };
      case 'get_blocks': return { cells: [...terrain.values()] };
      case 'go_to': return { arrived: false, reason: 'blocked' };
      case 'get_inventory': return { slots, selectedSlot: selected.slot, mainHand: selected };
      case 'select_slot':
        selected = slots[args.slot];
        return { mainHand: selected };
      case 'place_block':
        assert.equal(selected, cobble);
        placed.push(args.pos);
        add(...args.pos, cobble.id);
        return { blockAtPos: cobble.id };
      case 'look':
        crosshair = args.at && { pos: args.at, block: terrain.get(String(args.at))?.b };
        return {};
      case 'use_item':
        assert.equal(selected, food);
        assert.equal(placed.length, 4);
        recovered = true;
        return { completed: true, food: 20 };
      case 'break_block':
        assert.equal(recovered, true);
        assert.equal(selected, pick);
        assert.ok(placed.some(pos => String(pos) === String(args.pos)));
        broken.push(args.pos);
        terrain.delete(String(args.pos));
        return { broken: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await restAtShelter(action, [21, 73, 16]);
  assert.deepEqual(broken, [[20, 74, 25], [20, 73, 25]]);
});

test('diagonal cover stops the exposed recovery loop at the fortress ledge', async () => {
  const { restAtShelter } = await import('./expedition-blaze-rods.mjs');
  const continued = new Error('cover recorded before the next recovery observation');
  const shooter = { type: 'minecraft:blaze', health: 12, pos: [2.73, 81.2, 8.08] };
  const cobble = { slot: 1, id: 'minecraft:cobblestone', count: 2 };
  const footing = [[9, 79, 11], [8, 79, 10]].map(([x, y, z]) => ({ x, y, z, b: 'minecraft:cobblestone' }));
  const placed = [];
  let surveyed = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return {};
      case 'observe':
        if (placed.length === 2) throw continued;
        return { inWorld: true, dimension: 'minecraft:the_nether', onGround: true, onFire: true, health: 5.43,
          food: 20, position: { x: 9.558, y: 80, z: 11.508 } };
      case 'get_entities': return { entities: [shooter] };
      case 'get_blocks':
        assert.equal(++surveyed, 1, 'the player repeated the same exposed survey');
        return { cells: footing };
      case 'get_inventory': return { slots: [cobble], mainHand: cobble, selectedSlot: cobble.slot };
      case 'select_slot':
        assert.equal(args.slot, cobble.slot);
        return { mainHand: cobble };
      case 'place_block':
        placed.push(args.pos);
        return { blockAtPos: cobble.id };
      default: assert.fail(name);
    }
  };
  await assert.rejects(restAtShelter(action, [2, 80, 1]), error => error === continued);
  assert.deepEqual(placed, [[8, 80, 10], [8, 81, 10]]);
});

test('restAtShelter disables chargeRanged during retreat and retries instead of rejecting an interrupted cover step (#842)', async () => {
  const { restAtShelter } = await import('./expedition-blaze-rods.mjs');
  const reflexCalls = [];
  const cells = [];
  for (let x = -2; x <= 4; x++) {
    for (let z = -2; z <= 4; z++) {
      cells.push({ x, y: 67, z, b: 'minecraft:nether_bricks' });
    }
  }
  // Pillar at (2, 68..69, 0) blocks blaze fireball line from (5, 68, 0) when standing at (0, 68, 0).
  cells.push({ x: 2, y: 68, z: 0, b: 'minecraft:nether_bricks' });
  cells.push({ x: 2, y: 69, z: 0, b: 'minecraft:nether_bricks' });
  let pos = { x: 1.5, y: 68, z: 2.5 };
  let goToAttempts = 0;
  let healed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes':
        reflexCalls.push(args ?? null);
        return { interruptOnDamage: true, chargeRanged: true };
      case 'observe':
        return {
          inWorld: true, dead: false, onGround: true, onFire: false,
          dimension: 'minecraft:the_nether', health: healed ? 18 : 13, food: 20, position: pos,
        };
      case 'get_entities':
        return { entities: [{ health: 20, pos: [5, 68, 0] }] };
      case 'get_blocks':
        return { cells, stats: { unloadedChunks: 0 } };
      case 'go_to':
        goToAttempts++;
        if (goToAttempts === 1) return { arrived: false, reason: 'interrupted: committed to minecraft:piglin' };
        pos = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        healed = true;
        return { arrived: true };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  await restAtShelter(action, [0, 68, 0]);
  assert.equal(goToAttempts, 2, 'Interrupted cover step must be retried rather than rejected');
  assert.deepEqual(reflexCalls, [
    null,
    { interruptOnDamage: false, chargeRanged: false },
    { interruptOnDamage: true, chargeRanged: true },
  ]);
});

test('JUibPu: put the meal away and ready a sword before scouting past a hoglin', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const walking = new Error('surveying the next step');
  for (const [selectedSlot, sword] of [[8, true], [3, true], [8, false]]) {
    const changes = [];
    const slots = [{ slot: 8, id: 'minecraft:cooked_beef', count: 22 }];
    if (sword) slots.push({ slot: 3, id: 'minecraft:iron_sword', count: 1 });
    const action = async (name, args) => {
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
        position: { x: 31.5, y: 87, z: -7.5 }, gameTime: 1670 };
      if (name === 'get_entities') return { entities: [
        { uuid: original, health: 12, distance: 2, pos: [33.5, 87, -7.5] },
      ] };
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'get_inventory') return { slots, selectedSlot };
      if (name === 'select_slot') return changes.push(args.slot);
      if (name === 'get_blocks') throw walking;
      assert.fail(name);
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: [28, 84, 24] }), error => error === walking);
    assert.deepEqual(changes, sword && selectedSlot !== 3 ? [3] : []);
  }
});

test('M65Bvy: block a second fireball during recovery with the shield still in hand', async () => {
  const { restAtShelter } = await import('./expedition-blaze-rods.mjs');
  const fireball = { id: 301, type: 'minecraft:fireball', distance: 12.42, pos: [15.51, 53.75, -7.28] };
  let facing;
  let blocked = false;
  await restAtShelter(async (name, args) => {
    if (name === 'set_reflexes') return {};
    if (name === 'observe') return { inWorld: true, dimension: 'minecraft:the_nether', onGround: true,
      position: { x: 6.6, y: 50, z: 0.5 }, health: 18.7, onFire: !blocked, food: 20 };
    if (name === 'get_entities') {
      assert.equal(args.type, fireball.type, 'guard the incoming fireball before scanning for blazes');
      return { entities: [fireball] };
    }
    if (name === 'get_inventory') return { selectedSlot: 2, slots: [
      { id: 'minecraft:shield', maxDamage: 336, count: 1, slot: 2 },
    ] };
    if (name === 'look') { facing = args.entityId; return {}; }
    assert.equal(name, 'use_item');
    assert.equal(facing, fireball.id);
    assert.ok(args.ticks >= 20);
    blocked = true;
    return { completed: true };
  }, [6, 50, 0]);
  assert.ok(blocked);
});

test('ddtsGb, 26z5Qm: watch for incoming fire across the whole ghast approach', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  for (const [nearby, distance] of [[true, 23.64], [false, 23.64], [false, 51.4], [true, 54]]) {
    const fireball = { id: 289, type: 'minecraft:fireball', distance, pos: [6.5 + distance, 50, -0.5] };
    const guarded = new Error('shield raised');
    let slot = 3;
    let facing;
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
        position: { x: 6.5, y: 50, z: -0.5 }, gameTime: 193 };
      if (name === 'get_entities') {
        if (args.type === fireball.type && args.radius >= fireball.distance) return { entities: [fireball] };
        if (args.type === 'minecraft:ghast') assert.fail('no time for a bow draw');
        return { entities: [{ uuid: original, distance: nearby ? 2 : 11, health: 11, pos: [6.5, 50, -2.5] }] };
      }
      if (name === 'get_inventory') return { selectedSlot: slot, slots: ['bow', 'arrow', 'shield'].map((item, i) =>
        ({ id: 'minecraft:' + item, slot: i, count: 1, maxDamage: 336 })) };
      if (name === 'select_slot') slot = args.slot;
      else if (name === 'look') {
        facing = args.entityId;
        return { yaw: -128, pitch: 1 };
      } else if (name === 'use_item') {
        assert.equal(slot, 2);
        assert.equal(facing, fireball.id);
        // TgM5ZA: a 51-block shot was still six blocks away after the guard expired at 30 ticks.
        if (distance >= 51) assert.ok(args.ticks >= 37);
        assert.ok(args.ticks >= 20 && args.ticks <= 40);
        throw guarded;
      } else assert.fail(name);
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: [6, 50, -1] }), e => e === guarded);
  }
});

test('f6EL1D: step back off a shielded blast, recover and check on the original dog again', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const resumed = new Error('checking the escort');
  const cells = [];
  for (let x = 5; x <= 11; x++) for (let z = -2; z <= 1; z++) {
    cells.push({ x, y: 49, z, b: 'minecraft:netherrack' });
  }
  cells.push({ x: 9, y: 50, z: 0, b: 'minecraft:fire' });
  let position = { x: 9.55, y: 50, z: 0.29 };
  let recovered = false;
  let interruptOnDamage = true;
  const action = async (name, args) => {
    if (name === 'scan_blocks') return { matches: [] };
    if (name === 'observe') return { inWorld: true, dimension: 'minecraft:the_nether', onGround: true,
      position, health: 19.83, food: 20, onFire: !recovered, gameTime: 310 };
    if (name === 'set_reflexes') {
      interruptOnDamage = args?.interruptOnDamage ?? interruptOnDamage;
      return { interruptOnDamage };
    }
    if (name === 'get_entities') {
      if (args.type === 'mushroom_yorkie:mushroom_yorkie') {
        assert.ok(recovered && interruptOnDamage);
        throw resumed;
      }
      return { entities: [] };
    }
    if (name === 'get_blocks') return { cells };
    if (name === 'look') {
      // The flame isn't under the crosshair. Fall back to the original retreat.
      assert.deepEqual(args.at, [9, 50, 0]);
      return {};
    }
    if (name === 'go_to') {
      assert.equal(interruptOnDamage, false);
      assert.ok(args.pos[0] < 9 && args.pos[1] === 50, 'retreat toward the last safe footing');
      position = { x: args.pos[0] + 0.5, y: 50, z: args.pos[2] + 0.5 };
      recovered = true;
      return { arrived: true, position: Object.values(position) };
    }
    assert.fail(name);
  };
  await assert.rejects(scoutNetherFortress(action, original, { landing: [6, 50, -1] }), error => error === resumed);
});

test('Hqz7OZ: finish the fight before stopping to eat in sight of two archers', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const slots = ['bow', 'arrow', 'cooked_beef'].map((id, slot) => ({ id: 'minecraft:' + id, slot, count: 1 }));
  for (const lineOfSight of [true, false]) {
    const threats = [6.7, 11.4].map((distance, id) => ({ id, distance, lineOfSight, type: 'minecraft:skeleton' }));
    const choosing = new Error('picked an item');
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'observe') return { inWorld: true, onGround: true, position: { x: 64.8, y: 35.875, z: -4.4 },
        health: 12, food: 16, threats, gameTime: 1388 };
      if (name === 'get_entities') return { entities: [
        { uuid: original, health: 12, distance: 2, pos: [65, 36, -6] },
      ] };
      if (name === 'get_inventory') return { slots, selectedSlot: 1 };
      if (name === 'look') return {};
      if (name === 'select_slot') {
        assert.equal(slots[args.slot].id, lineOfSight ? 'minecraft:bow' : 'minecraft:cooked_beef');
        throw choosing;
      }
      assert.fail(name);
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: camp }), e => e === choosing);
  }
});

test('YGukOG: stay in cover until it is safe to eat after an archer loses sight', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const { withRecentRangedFire } = await import('./expedition-home.mjs');
  const archer = { id: 185, distance: 8.2, type: 'minecraft:skeleton' };
  const slots = ['iron_sword', 'cooked_beef'].map((item, slot) => ({ id: 'minecraft:' + item, slot, count: 1 }));
  const eating = new Error('took out the meal');
  let previous = { gameTime: 704, threats: [{ ...archer, lineOfSight: true }] };
  const action = async (name, args) => {
    if (name === 'scan_blocks' && previous.gameTime === 704) return { matches: [] };
    if (name === 'observe') {
      previous = withRecentRangedFire({ inWorld: true, onGround: true, position: { x: 12.4, y: 47, z: -0.4 },
        health: 11.3, food: 17, gameTime: previous.gameTime === 704 ? 739 : 742,
        threats: [{ ...archer, lineOfSight: false }] }, previous);
      return previous;
    }
    if (name === 'get_entities') return { entities: [{ uuid: original, health: 9.9, distance: 2, pos: [12, 47, -2] }] };
    if (name === 'get_inventory') return { slots, selectedSlot: 0 };
    if (name === 'look') return {};
    if (name === 'select_slot') {
      assert.equal(previous.gameTime, 742);
      assert.equal(args.slot, 1);
      throw eating;
    }
    assert.fail(name);
  };
  await assert.rejects(scoutNetherFortress(action, original, { landing: camp }), error => error === eating);
});

test('4yHA6o and cKWacY: the scout blocks the next archer before drawing and rechecks its range', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const slots = ['iron_sword', 'bow', 'arrow', 'shield']
    .map((item, slot) => ({ id: 'minecraft:' + item, slot, count: 1, maxDamage: 336 }));
  const runner = { id: 131, type: 'minecraft:enderman', distance: 9, health: 38, lineOfSight: true };
  for (const [health, closes, flank] of [[12.3, true], [12.3, false], [15.3, false], [20, true],
    [10.2, false, runner], [10.2, false, { ...runner, lineOfSight: false }]]) {
    let selectedSlot = 0;
    const used = [];
    const walked = new Error('resumed scouting');
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'observe') return { inWorld: true, onGround: true, health, food: 17, gameTime: 693,
        position: { x: 22.8, y: 45, z: -4.3 }, threats: [{ id: 135, type: 'minecraft:skeleton',
          distance: closes && used.length ? 2 : 5.8, health: 20, lineOfSight: true }, ...(flank && used.length ? [flank] : [])] };
      if (name === 'get_entities') return { entities: [{ uuid: original, health: 10, distance: 2, pos: [23, 45, -3] }] };
      if (name === 'get_inventory') return { slots, selectedSlot };
      if (name === 'select_slot') return { mainHand: slots[selectedSlot = args.slot] };
      if (name === 'look') return { entityId: args.entityId };
      if (name === 'can_reach') return { ok: true, status: 'ok' };
      if (name === 'use_item') {
        used.push(slots[selectedSlot].id);
        assert.ok(used.length <= 2);
        return { completed: true, health };
      }
      if (name === 'get_blocks') throw walked;
      assert.fail(name);
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: camp }), error => error === walked);
    assert.deepEqual(used, closes || flank?.lineOfSight ? ['minecraft:shield'] : ['minecraft:shield', 'minecraft:bow']);
  }
});

test('kiBv8C: before drawing at the rim, step sideways where an arrow cannot knock us off', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const archer = { id: 158, type: 'minecraft:skeleton', health: 5, lineOfSight: true, distance: 9.6 };
  const slots = ['iron_sword', 'bow', 'arrow', 'shield']
    .map((item, slot) => ({ id: 'minecraft:' + item, slot, count: 1, maxDamage: 336 }));
  const floor = (x, z, y = 40, b = 'crimson_nylium') => ({ x, y, z, b: 'minecraft:' + b });
  const ledge = [floor(2, -21), floor(2, -22), floor(1, -22), floor(2, -23)];
  for (const [cells, step] of [[ledge, true], [[...ledge, floor(1, -21)], false],
    [[...ledge, floor(2, -22, 41, 'lava')], false], [[...ledge, floor(2, -22, 42, 'netherrack')], false],
    [[...ledge, floor(1, -22, 41, 'lava')], false], [ledge.filter(c => c.x !== 1), false]]) {
    let selectedSlot = 0;
    const stopped = new Error('next move');
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'observe') return { inWorld: true, onGround: true, health: 13.8, food: 20, gameTime: 1100,
        position: { x: 2.45, y: 41, z: -20.67 }, threats: [archer] };
      if (name === 'get_entities' && args.type === 'minecraft:fireball') return { entities: [] };
      if (name === 'get_entities' && args.type === archer.type) return { entities: [{ ...archer, pos: [10.95, 44, -18.57] }] };
      if (name === 'get_entities') return { entities: [{ uuid: original, health: 12, distance: 2, pos: [3, 41, -21] }] };
      if (name === 'get_blocks') return { cells };
      if (name === 'get_inventory') return { slots, selectedSlot };
      if (name === 'select_slot') return { mainHand: slots[selectedSlot = args.slot] };
      if (name === 'look') return { entityId: args.entityId };
      if (name === 'use_item' && selectedSlot === 3) return { completed: true };
      if (name === 'go_to') {
        assert.equal(step, true);
        assert.deepEqual(args.pos, [2, 41, -22]);
      } else {
        assert.equal(name, 'can_reach');
        assert.equal(step, false, 'drawing with no room behind us');
      }
      throw stopped;
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: camp }), e => e === stopped);
  }
});

test('VQ94dt: shoot back from solid ground before walking into the archer on the slope', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const archer = { id: 261, type: 'minecraft:skeleton', distance: 7.1, health: 19, lineOfSight: true };
  const distant = { id: archer.id, type: 'minecraft:ghast', distance: 20.2, health: 10 };
  for (const [threats, clear, expected, shield, blocks = 0, beyond, healthAfterShot = 20, moved = false, afterDraw] of [
    // 7BPtry: fireballs reached the landing from beyond the nearby threat list.
    [[], true, 1, undefined, 0, distant],
    // C8zwQW: after our shot, the reply came from 58 blocks away before the next step.
    [[], true, 1, 3, 1, { ...distant, distance: 58 }],
    [[], false, 0, 3, 0, distant],
    [[{ ...archer, type: 'minecraft:blaze' }], true, 1, 40, 1],
    [[{ type: 'minecraft:hoglin', distance: 4 }], true, 1, 3, 0, distant],
    [[], false, 0, undefined, 0, distant],
    [[{ type: 'minecraft:hoglin', distance: 2 }], true, 0, undefined, 0, distant],
    [[archer], true, 1],
    // HYmEDA: a miss on the slope should not rule out a shot from the next ledge.
    [[archer], true, 2, undefined, 0, undefined, 20, true],
    // vbcdyL: the shield was in the hotbar as both skeletons fired back.
    [[archer], true, 1, 3, 1],
    [[archer], true, 1, 40, 1],
    // TYrlMl: the next arrow arrived thirty-one ticks after the first draw took damage.
    [[{ ...archer, distance: 14 }], true, 1, 3, 1, undefined, 16],
    [[{ ...archer, distance: 4 }], true, 1, 3],
    // fVl8ho: decide whether there is room to guard when the arrow leaves the bow.
    [[{ ...archer, distance: 5.4 }], true, 1, 3, 1, undefined, 20, false, 8.5],
    [[archer], true, 1, 3, 0, undefined, 20, false, 4],
    [[archer], false, 0, 3],
    [[{ ...archer, type: 'minecraft:ghast' }], true, 2],
    [[archer], false, 0],
    [[archer, { type: 'minecraft:piglin', distance: 2 }], true, 0],
    [[{ ...archer, lineOfSight: false }], true, 0],
    [[{ ...archer, distance: 2.7 }], true, 0],
  ]) {
    const slots = ['iron_sword', 'bow', 'arrow'].map((id, slot) => ({ id: 'minecraft:' + id, count: 1, slot }));
    if (shield !== undefined) slots.push({ id: 'minecraft:shield', slot: shield, count: 1, maxDamage: 336 });
    let guards = 0;
    let openingBlock = false;
    let selectedSlot = 0;
    let shots = 0;
    const walking = new Error('resumed scouting');
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
        threats: afterDraw && shots ? [{ ...threats[0], distance: afterDraw }] : threats,
        position: { x: moved && shots === 1 ? 67.7 : 65.7, y: 34.875, z: -6.8 }, gameTime: 820 };
      if (name === 'get_entities' && args.type === 'minecraft:ghast') {
        return { entities: beyond && beyond.distance <= args.radius ? [beyond] : [] };
      }
      if (name === 'get_entities') return { entities: [
        { uuid: original, health: 9.2, distance: 1.8, pos: [65.56, 34.88, -5.03] },
      ] };
      if (name === 'get_inventory') return { slots, selectedSlot };
      if (name === 'select_slot') {
        selectedSlot = args.slot;
        return { mainHand: slots[selectedSlot] };
      }
      if (name === 'look') {
        assert.equal(args.entityId, archer.id);
        return { entityId: archer.id };
      }
      if (name === 'can_reach') {
        assert.equal(args.suggest, false);
        assert.equal(args.entityId, archer.id);
        return { ok: clear, status: clear ? 'ok' : 'blocked' };
      }
      if (name === 'use_item' && args.entityId === undefined) {
        assert.equal(selectedSlot, shield === 40 ? 0 : shield);
        if (!shots) {
          assert.equal(openingBlock, false, 'take a shot after the first guard');
          assert.equal(args.ticks, 30);
          openingBlock = true;
          return { completed: true };
        }
        assert.equal(shots, 1);
        assert.ok(healthAfterShot < 20 ? args.ticks >= 31 && args.ticks <= 40 : args.ticks > 5 && args.ticks <= 20);
        guards++;
        return { completed: true };
      }
      if (name === 'use_item') {
        assert.equal(args.entityId, archer.id);
        assert.equal(selectedSlot, 1);
        shots++;
        assert.ok(shots <= expected, 'do not empty the quiver when a shot misses');
        if (shots === 1 && expected === 2 && !moved) threats[0] = { ...threats[0], health: 5 };
        return { completed: true, health: healthAfterShot };
      }
      if (name === 'get_blocks') throw walking;
      assert.fail(name);
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: camp }), error => error === walking);
    assert.equal(shots, expected);
    assert.equal(openingBlock, shield !== undefined && threats[0]?.type === 'minecraft:skeleton');
    assert.equal(guards, blocks);
    assert.equal(selectedSlot, 0);
  }
});

test('euMmJh: take the open lane instead of walking into a charging mob on the fortress approach', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const dog = { uuid: original, health: 12, distance: 2, pos: [14, 47, -9] };
  const hoglin = { id: 202, type: 'minecraft:hoglin', hostile: true, distance: 3.3,
    lineOfSight: true, pos: [18.5, 47, -8] };
  const ground = Array.from({ length: 16 }, (_, i) => ({ x: 8 + i, y: 46, z: -9, b: 'minecraft:netherrack' }));
  const walked = new Error('first step');
  const action = async (name, args) => {
    if (name === 'scan_blocks') return { matches: [{ positions: [[40, 47, -9]] }] };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20, threats: [hoglin],
      position: { x: 15.49, y: 47, z: -8.88 }, gameTime: 500 };
    if (name === 'get_entities') return { entities: args.type ? [dog] : [hoglin, dog] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'look') return {};
    if (name === 'go_to') {
      assert.ok(args.pos[0] < 15, 'Walk toward Mushroom and away from the hoglin');
      assert.equal(args.maxTicks, 18);
      throw walked;
    }
    assert.fail(name);
  };
  await assert.rejects(scoutNetherFortress(action, original, { landing: [15, 47, -9] }), e => e === walked);
});

test('c7gDPx: check on Mushroom sooner without turning back toward the approaching mob', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const dog = { uuid: original, health: 12, distance: 1.47, pos: [31.4, 40, -12.48] };
  const piglin = { id: 182, type: 'minecraft:piglin', distance: 7.5, lineOfSight: true };
  const cells = Array.from({ length: 9 }, (_, i) => ({ x: 32 + i, y: 39, z: -12, b: 'minecraft:netherrack' }));
  for (const [threats, ticks] of [[[piglin], 18], [[], 90], [[{ ...piglin, lineOfSight: false }], 90],
    // RCFJ0M: an archer can still knock the scout off the next ledge from thirteen blocks away.
    // rbgRQN: one full walk could put the player inside the piglin's reach.
    [[{ ...piglin, distance: 12.7 }], 18],
    [[{ ...piglin, distance: 14 }], 90],
    [[{ ...piglin, type: 'minecraft:skeleton', distance: 13 }], 18],
    [[{ ...piglin, type: 'minecraft:skeleton', distance: 13, lineOfSight: false }], 90]]) {
    const walked = new Error('first step');
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20, threats,
        position: { x: 32.51, y: 40, z: -11.56 }, gameTime: 500 };
      if (name === 'get_entities') return { entities: [dog] };
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'get_blocks') return { cells };
      if (name === 'go_to') {
        assert.deepEqual(args.pos, [40, 40, -12]);
        assert.equal(args.maxTicks, ticks);
        throw walked;
      }
      assert.fail(name);
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: [32, 40, -12] }), e => e === walked);
  }
});

test('0ryKum: take a short first walk after waiting for Mushroom, then resume a full stride', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const dog = { uuid: original, health: 9.7, distance: 8, pos: [68.5, 41, 6.5] };
  const cells = Array.from({ length: 15 }, (_, i) => ({ x: 76 + i, y: 40, z: 6, b: 'minecraft:netherrack' }));
  const walks = [];
  let x = 76.5;
  const done = new Error('walked together');
  const action = async (name, args) => {
    if (name === 'scan_blocks') return { matches: [] };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
      position: { x, y: 41, z: 6.5 }, gameTime: 500 };
    if (name === 'get_entities') return { entities: args.type === 'minecraft:fireball' ? [] : [dog] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'go_to') {
      walks.push(args.maxTicks);
      if (walks.length === 2) throw done;
      x += 4;
      dog.pos = [x - 1, 41, 6.5];
      return { arrived: false, position: [x, 41, 6.5], reason: 'timed out' };
    }
    assert.fail(name);
  };
  action.reportStationary = () => Object.assign(dog, { distance: 1.5, pos: [75, 41, 6.5] });
  await assert.rejects(scoutNetherFortress(action, original, { landing: [76, 41, 6] }), e => e === done);
  assert.deepEqual(walks, [18, 90]);
});

test('WryeRo: offer the wounded dog in reach a meal before retreating from distant fire', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  for (const [distance, clear, expected] of [[8.8, true, 1], [8.8, false, 0], [2, true, 0]]) {
    const dog = { uuid: original, id: 112, distance: 2.07, health: 3.6, pos: [32.99, 40, -12.34] };
    const archer = { id: 124, type: 'minecraft:skeleton', hostile: true, distance, pos: [34.9 - distance, 40, -11.5], lineOfSight: true };
    let aimed = false;
    let fed = 0;
    const done = new Error('back to scouting');
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'observe') {
        if (fed) throw done;
        return { gameTime: 1089, inWorld: true, dimension: 'minecraft:the_nether', onGround: true,
          health: 18.2, food: 20, threats: [archer], position: { x: 34.9, y: 39.875, z: -11.5 },
          crosshair: aimed && clear ? { id: dog.id } : { type: 'block' } };
      }
      if (name === 'get_entities') return { entities: args.type ? [dog] : [dog, archer] };
      if (name === 'get_inventory') return { slots: [{ slot: 8, id: meal, count: 2 - fed }], mainHand: { id: meal } };
      if (name === 'look') {
        assert.equal(args.entityId, dog.id);
        assert.equal(aimed, false, 'do not stand under fire retrying a blocked meal');
        aimed = true;
        return {};
      }
      if (name === 'interact_entity') {
        assert.equal(args.entityId, dog.id);
        fed++;
        return { success: true };
      }
      if (name === 'get_blocks' || name === 'set_reflexes') throw done;
      assert.fail(name);
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: camp }), error => error === done);
    assert.equal(fed, expected);
  }
});

for (const [trial, food] of [['CDEkGJ', 17], ['ccj8Dw', 19]]) {
  test(`${trial}: screen a lone archer at ${food} food before healing and keep the dog’s space clear`, () =>
    healBehindCover(food));
}

async function healBehindCover(food) {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const archer = { id: 170, type: 'minecraft:skeleton', health: 14, distance: 10.4, lineOfSight: true };
  const slots = ['iron_sword', 'shield', 'bow', 'arrow', 'cobblestone', 'cooked_beef']
    .map((item, slot) => ({ id: 'minecraft:' + item, slot, count: item === 'cobblestone' ? 62 : 1 }));
  slots[1].maxDamage = 336;
  const cells = [[66, 21], [66, 22], [65, 23]].map(([x, z]) => ({ x, z, y: 42, b: 'minecraft:soul_soil' }));
  const used = [];
  const eating = new Error('eating behind the wall');
  let selectedSlot = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'scan_blocks': return { matches: [] };
      case 'observe': return { inWorld: true, onGround: true, health: 13.6, food, gameTime: 2211,
        position: { x: 66.94, y: 43, z: 21.13 }, threats: [{ ...archer, lineOfSight: used.length < 3 }] };
      case 'get_entities': return { entities: args.type === archer.type
        ? [{ ...archer, pos: [61.55, 43, 29.98] }]
        : [{ uuid: original, health: 9.2, distance: 1.6, pos: [66.38, 43, 22.62] }] };
      case 'get_blocks': return { cells, stats: { unloadedChunks: 0 } };
      case 'get_inventory': return { slots, selectedSlot, mainHand: slots[selectedSlot] };
      case 'look': return {};
      case 'select_slot': selectedSlot = args.slot; return { mainHand: slots[selectedSlot] };
      case 'place_block':
        used.push(args.pos);
        return { blockAtPos: slots[selectedSlot].id };
      case 'use_item':
        used.push(slots[selectedSlot].id);
        if (slots[selectedSlot].id === meal) throw eating;
        return { completed: true };
      default: assert.fail(name);
    }
  };
  action.reportStationary = reason => {
    assert.equal(reason, 'healing');
    assert.equal(food, 19);
    assert.deepEqual(used, ['minecraft:shield', [65, 43, 23], [65, 44, 23]]);
    food = 17;
  };
  await assert.rejects(scoutNetherFortress(action, original, { landing: camp }), e => e === eating);
  assert.deepEqual(used, ['minecraft:shield', [65, 43, 23], [65, 44, 23], meal]);
}

test('Xm0qCt: make room for a screen on the current block and check again before placing', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const archer = { id: 169, type: 'minecraft:skeleton', health: 20, distance: 12.3, pos: [17.06, 48, -8.32] };
  const slots = ['iron_sword', 'shield', 'bow', 'arrow', 'cobblestone', 'cooked_beef']
    .map((item, slot) => ({ id: 'minecraft:' + item, slot, count: item === 'cobblestone' ? 64 : 1 }));
  slots[1].maxDamage = 336;
  const cobble = 'minecraft:cobblestone';
  const floor = [7, 8, 9, 10].flatMap(x => [-2, -1, 0, 1].map(z => ({ x, y: 49, z, b: cobble })));
  const finish = new Error('reached next decision');
  for (const support of [true, false]) {
    let selectedSlot = 0;
    let centered = false;
    let surveyed = false;
    const placed = [];
    const action = async (name, args) => {
      switch (name) {
        case 'scan_blocks': return { matches: [] };
        case 'observe': return { inWorld: true, onGround: true, health: 10.7, food: 17, gameTime: 1070,
          position: centered ? { x: 9.5, y: 50, z: 1.5 } : { x: 9.93, y: 50, z: 1.23 },
          threats: [{ ...archer, lineOfSight: placed.length < 2 }] };
        case 'get_entities': return { entities: args.type === archer.type ? [archer]
          : [{ uuid: original, health: 12, distance: 4.3, pos: [11.04, 47, -1.65] }] };
        case 'get_blocks':
          if (centered) surveyed = true;
          return { cells: floor.filter(c => support || c.x !== 9 || c.z !== 1) };
        case 'get_inventory': return { slots, selectedSlot, mainHand: slots[selectedSlot] };
        case 'look': return {};
        case 'go_to':
          assert.ok(support && !centered);
          assert.deepEqual(args.pos, [9, 50, 1]);
          centered = true;
          return { arrived: true };
        case 'select_slot':
          selectedSlot = args.slot;
          if (slots[selectedSlot].id === 'minecraft:bow') {
            assert.ok(!support);
            throw finish;
          }
          return { mainHand: slots[selectedSlot] };
        case 'place_block':
          assert.ok(surveyed);
          placed.push(args.pos);
          return { blockAtPos: cobble };
        case 'use_item':
          if (slots[selectedSlot].id === meal) throw finish;
          return { completed: true };
        default: assert.fail(name);
      }
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: camp }), e => e === finish);
    assert.deepEqual(placed, support ? [[10, 50, 0], [10, 51, 0]] : []);
  }
});

test('8eXQ6T: screen the approaching flank while archers cover the walk', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const flank = { id: 237, type: 'minecraft:piglin', health: 16, distance: 6.5, lineOfSight: true };
  const archer = { id: 129, type: 'minecraft:skeleton', health: 20, distance: 7.5, lineOfSight: true };
  const threats = [flank, { ...flank, id: 238, distance: 7 }, archer, { ...archer, id: 149, distance: 8.7 }];
  const slots = ['iron_sword', 'shield', 'bow', 'arrow', 'cobblestone'].map((item, slot) =>
    ({ id: 'minecraft:' + item, slot, count: item === 'cobblestone' ? 64 : 1 }));
  const cells = [-6, -7, -8].map(z => ({ x: 20, y: 46, z, b: 'minecraft:soul_soil' }));
  const placed = [];
  let selectedSlot = 0;
  const covered = new Error('raised a wall');
  const action = async (name, args) => {
    switch (name) {
      case 'scan_blocks': return { matches: [] };
      case 'observe':
        if (placed.length === 2) throw covered;
        return { inWorld: true, onGround: true, health: 16.2, food: 20, gameTime: 563,
          position: { x: 20.368, y: 47, z: -5.342 }, threats };
      case 'get_entities': return { entities: args.type === flank.type
        ? [{ ...flank, pos: [21.82, 46, -11.55] }]
        : [{ uuid: original, health: 12, distance: 1.1, pos: [20.37, 47, -6.47] }] };
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots, selectedSlot, mainHand: slots[selectedSlot] };
      case 'select_slot': selectedSlot = args.slot; return { mainHand: slots[selectedSlot] };
      case 'place_block':
        placed.push(args.pos);
        return { blockAtPos: slots[selectedSlot].id };
      default: assert.fail(name);
    }
  };
  await assert.rejects(scoutNetherFortress(action, original, { landing: camp }), error => error === covered);
  assert.deepEqual(placed, [[20, 47, -8], [20, 48, -8]]);
});

test('aEi3Zt, mVUCUE: screen the second archer before drawing a bow in crossfire', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const archer = { id: 186, type: 'minecraft:skeleton', health: 20, lineOfSight: true, distance: 7 };
  const slots = ['iron_sword', 'shield', 'bow', 'arrow', 'cobblestone']
    .map((name, slot) => ({ id: 'minecraft:' + name, slot, count: name === 'cobblestone' ? 64 : 1 }));
  slots[1].maxDamage = 336;
  const floor = (x, z) => ({ x, y: 43, z, b: 'minecraft:soul_soil' });
  const originalPose = { x: 48.66, y: 44, z: -13.85 };
  const originalFlank = [39.34, 39.88, -4.99];
  const flat = (x, z) => Array.from({ length: 49 }, (_, i) => floor(x + i % 7 - 3, z + Math.floor(i / 7) - 3));
  for (const [position, flank, cells, expected] of [
    [originalPose, originalFlank, [floor(47, -13)], [47, -13]],
    [originalPose, originalFlank, [], null],
    // mVUCUE: both nearby corners leave part of the owner exposed to the second skeleton.
    [{ x: 13.762, y: 44, z: -15.228 }, [22.92, 44, -13.16], flat(13, -16), [15, -15]],
    [{ x: 12.034, y: 44, z: -15.576 }, [19.8, 44, -17.1], flat(12, -16), [15, -17]],
    [{ x: 12.034, y: 44, z: -15.576 }, [21.5, 44, -23.5], [floor(15, -19)], null],
  ]) {
    const second = { ...archer, id: 164, distance: 10, pos: flank };
    const used = [];
    let selectedSlot = 0;
    const fired = new Error('bow released');
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'observe') return { inWorld: true, onGround: true, health: 13.5, food: 20, gameTime: 1215,
        position,
        threats: used.length === 3 ? [archer] : [archer, { ...second, pos: undefined }] };
      if (name === 'get_entities' && args.type === 'minecraft:fireball') return { entities: [] };
      if (name === 'get_entities' && args.type === archer.type) return { entities: [archer, second] };
      if (name === 'get_entities') return { entities: [{ uuid: original, health: 12, distance: 2, pos: [48, 44, -15] }] };
      if (name === 'get_inventory') return { slots, selectedSlot };
      if (name === 'select_slot') return { mainHand: slots[selectedSlot = args.slot] };
      if (name === 'get_blocks') return { cells };
      if (name === 'place_block') {
        assert.equal(slots[selectedSlot].id, 'minecraft:cobblestone');
        used.push(args.pos);
        return { blockAtPos: 'minecraft:cobblestone' };
      }
      if (name === 'look') return { entityId: args.entityId };
      if (name === 'can_reach') return { ok: true, status: 'ok' };
      if (name === 'use_item') {
        used.push(slots[selectedSlot].id);
        if (args.entityId === archer.id) throw fired;
        return { completed: true, health: 13.5 };
      }
      assert.fail(name);
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: camp }), error => error === fired);
    assert.deepEqual(used, ['minecraft:shield', ...(expected ? [44, 45].map(y => [expected[0], y, expected[1]]) : []), 'minecraft:bow']);
  }
});

test('LlKZU3 and pEmM2X: screen or sidestep a long shot, then face the ghast with the shield', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const ghast = { type: 'minecraft:ghast', id: 170, health: 10, distance: 60.7, pos: [66.2, 47.84, 10.21] };
  const kit = ['iron_sword', 'bow', 'arrow', 'shield', 'cobblestone']
    .map((item, slot) => ({ id: 'minecraft:' + item, slot, count: item === 'cobblestone' ? 64 : 1, maxDamage: 336 }));
  for (const [flightTicks, floor, build, y = 50, ledge] of [
    [25.89, 'minecraft:cobblestone', true], [25.89, undefined, false], [8, 'minecraft:cobblestone', false],
    // Hqz7OZ: on soul sand the player stands an eighth of a block below the empty tile.
    [20.84, 'minecraft:soul_sand', true, 49.875],
    ...['clear', 'no stone', 'fire', 'head', 'drop'].map(edge => [20.79, 'minecraft:cobblestone', false, 50, edge]),
  ]) {
    const slots = ledge === 'no stone' ? kit.slice(0, -1) : kit;
    const steps = [];
    let selectedSlot = 0;
    const placed = [];
    let facing;
    const guarded = new Error('shield up');
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20, gameTime: 175,
        position: { x: 6.5, y, z: -0.5 }, threats: [] };
      if (name === 'get_entities') return { entities: args.type === ghast.type ? [ghast] :
        [{ uuid: original, health: 12, distance: 2, pos: [6.58, 50.1, -2.67] }] };
      if (name === 'get_inventory') return { slots, selectedSlot };
      if (name === 'select_slot') return { mainHand: slots[selectedSlot = args.slot] };
      if (name === 'can_reach') return { ok: true, status: 'ok' };
      if (name === 'use_item' && selectedSlot === 1) {
        facing = args.entityId;
        return { completed: true, health: 20, reachability: { flightTicks } };
      }
      if (name === 'get_blocks') {
        assert.ok(flightTicks > 20);
        if (!ledge) return { cells: floor ? [6, 7].map(x => ({ x, y: 49, z: -1, b: floor })) : [] };
        assert.ok(args.size[2] >= 7);
        const cells = [-1, -2, -3, -4, 0, 1].map(z => ({ x: 6, y: 49, z, b: floor }));
        if (ledge === 'fire') cells.push({ x: 6, y: 50, z: -2, b: 'minecraft:fire' });
        if (ledge === 'head') cells.push({ x: 6, y: 51, z: -3, b: 'minecraft:basalt' });
        if (ledge === 'drop') cells.splice(3, 1);
        return { cells };
      }
      if (name === 'go_to') {
        steps.push(args.pos);
        assert.ok(args.maxTicks <= 12);
        facing = undefined;
        return { arrived: false, reason: 'interrupted: took damage' };
      }
      if (name === 'place_block') {
        if (!placed.length) assert.equal(facing, ghast.id);
        facing = undefined;
        placed.push(args.pos);
        return { blockAtPos: slots[selectedSlot].id };
      }
      if (name === 'look') return { entityId: facing = args.entityId };
      if (name === 'use_item' && selectedSlot === 3) {
        assert.equal(facing, ghast.id);
        throw guarded;
      }
      assert.fail(name);
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: [6, 50, -1] }), e => e === guarded);
    assert.deepEqual(steps, ['clear', 'no stone'].includes(ledge) ? [[6, 50, -3]] : [], ledge);
    assert.deepEqual(placed, build ? [[7, 50, -1], [7, 51, -1]] : []);
  }
});

test('LbR5ei: when the ledge stops our shot, finish a wall on it before crossing the rim', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const archer = { id: 114, type: 'minecraft:skeleton', health: 20, distance: 9.4, lineOfSight: true };
  const slots = ['iron_sword', 'shield', 'bow', 'arrow', 'cobblestone'].map((name, slot) =>
    ({ id: 'minecraft:' + name, slot, count: name === 'cobblestone' ? 64 : 1 }));
  slots[1].maxDamage = 336;
  const terrain = [[7, 43, -5], [7, 42, -4], [6, 42, -5], [8, 44, -6]];
  const cells = terrain.map(([x, y, z]) => ({ x, y, z, b: 'minecraft:soul_soil' }));
  let selectedSlot = 0;
  const events = [];
  const covered = new Error('sheltered from the arrow');
  const action = async (name, args) => {
    if (name === 'scan_blocks') return { matches: [] };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
      position: { x: 7.58, y: 44, z: -4.5 }, threats: [archer] };
    if (name === 'get_entities') return { entities: args.type === archer.type
      ? [{ ...archer, pos: [13.7, 45, -11.53] }] : [{ uuid: original, health: 12, distance: 0.78, pos: [6.8, 44, -4.48] }] };
    if (name === 'get_inventory') return { slots, selectedSlot, mainHand: slots[selectedSlot] };
    if (name === 'select_slot') return { mainHand: slots[selectedSlot = args.slot] };
    if (name === 'look') return {};
    if (name === 'get_blocks') return { cells };
    if (name === 'use_item') { events.push(slots[selectedSlot].id); return { completed: true }; }
    if (name === 'can_reach') {
      events.push('blocked');
      return { ok: false, status: 'blocked', blockedAt: [13, 45, -11] };
    }
    if (name === 'place_block') {
      assert.equal(slots[selectedSlot].id, 'minecraft:cobblestone');
      events.push(args.pos);
      throw covered;
    }
    assert.fail(name);
  };
  await assert.rejects(scoutNetherFortress(action, original, { landing: camp }), error => error === covered);
  assert.deepEqual(events, ['minecraft:shield', 'blocked', [8, 45, -6]]);
});

test('erk4Pu: guard and engage the open archer when the nearer shot hits the ledge or misses', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const threats = [[152, 6.6, 3], [151, 7.6, 20]].map(([id, distance, health]) =>
    ({ id, distance, health, type: 'minecraft:skeleton', lineOfSight: true }));
  const slots = ['iron_sword', 'shield', 'bow', 'arrow'].map((name, slot) =>
    ({ id: 'minecraft:' + name, slot, count: 1 }));
  slots[1].maxDamage = 336;
  for (const blocked of [true, false]) {
    const events = [];
    let selectedSlot = 0;
    const moving = new Error('both lines exhausted');
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'observe') return { inWorld: true, onGround: true, health: 13.33, food: 20, gameTime: 703,
        position: { x: 19.004, y: 47.875, z: -1.48 }, threats };
      if (name === 'get_entities' && args.type === 'minecraft:fireball') return { entities: [] };
      if (name === 'get_entities') return { entities: [{ uuid: original, health: 12, distance: 2, pos: [18, 48, -2] }] };
      if (name === 'get_inventory') return { slots, selectedSlot };
      if (name === 'select_slot') return { mainHand: slots[selectedSlot = args.slot] };
      if (name === 'look') {
        events.push(['guard', args.entityId]);
        return { entityId: args.entityId };
      }
      if (name === 'can_reach') {
        assert.equal(args.suggest, false);
        events.push(['check', args.entityId]);
        return blocked && args.entityId === 152
          ? { ok: false, status: 'blocked', blockedAt: [20, 46, -2] } : { ok: true, status: 'ok' };
      }
      if (name === 'use_item') {
        assert.equal(selectedSlot, args.entityId ? 2 : 1);
        if (args.entityId) events.push(['shot', args.entityId]);
        return { completed: true, health: 13.33 };
      }
      if (name === 'get_blocks') throw moving;
      assert.fail(name);
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: camp }), error => error === moving);
    assert.deepEqual(events, [['guard', 152], ['check', 152], ...(blocked ? [] : [['shot', 152]]),
      ['guard', 151], ['check', 151], ['shot', 151]]);
  }
});

test('Dni1cK: turn away from a searched shelf when the fortress scout stops gaining ground', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const moves = [];
  const done = new Error('tried another bearing');
  // After retracing the shelf, east and west are equally open at the junction.
  const shelf = Array.from({ length: 17 }, (_, i) => ({ x: i - 8, y: 40, z: 0, b: 'minecraft:soul_soil' }));
  const action = async (name, args) => {
    if (name === 'scan_blocks') return { matches: [] };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
      position: { x: 0.5, y: 41, z: 0.5 }, gameTime: 500 + moves.length * 90 };
    if (name === 'get_entities') return { entities: args.type === 'minecraft:fireball' ? [] :
      [{ uuid: original, health: 12, distance: 1, pos: [0.5, 41, 1.5] }] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells: shelf };
    if (name === 'go_to') {
      moves.push(args.pos);
      if (moves.length === 15) throw done;
      return { arrived: true };
    }
    assert.fail(name);
  };
  await assert.rejects(scoutNetherFortress(action, original, { landing: [0, 41, 0] }), e => e === done);
  assert.ok(moves[0][0] * moves.at(-1)[0] < 0, JSON.stringify(moves));
});

test('2KRofA: block an incoming fireball between steps back to the shelter', async () => {
  const { restAtShelter } = await import('./expedition-blaze-rods.mjs');
  const shield = { slot: 2, count: 1, id: 'minecraft:shield', damage: 7, maxDamage: 336 };
  let position = { x: 6.5, y: 50, z: -1.5 };
  const cells = [3, 4, 5, 6].map(x => ({ x, y: 49, z: -2, b: 'minecraft:netherrack' }));
  const order = [];
  await restAtShelter(async (name, args) => {
    if (name === 'set_reflexes') return {};
    if (name === 'observe') return { inWorld: true, dimension: 'minecraft:the_nether', onGround: true, position,
      onFire: position.x > 4.5, health: 18, food: 20 };
    if (name === 'get_entities') return { entities: args.type === 'minecraft:fireball' && order.length === 1
      ? [{ type: 'minecraft:fireball', id: 307, distance: 22.3 }] : [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { selectedSlot: 2, slots: [shield] };
    if (name === 'look') {
      if (args.entityId) order.push(['face', args.entityId]);
      return {};
    }
    if (name === 'use_item') {
      order.push(['guard', args.ticks]);
      return { completed: true };
    }
    assert.equal(name, 'go_to');
    assert.ok(order.length < 5);
    position = { ...position, x: position.x - 1 };
    order.push(['step', position.x]);
    return { arrived: true, position: Object.values(position) };
  }, [4, 50, -2]);
  assert.deepEqual(order, [['step', 5.5], ['face', 307], ['guard', 20], ['step', 4.5]]);
});

test('L2a1vv: take the last step off burning ground before waiting to heal', async () => {
  const { restAtShelter } = await import('./expedition-blaze-rods.mjs');
  const landing = [4, 50, -1];
  const cells = [];
  for (let x = 1; x <= 9; x++) for (let z = -5; z <= 3; z++) {
    cells.push({ x, y: 49, z, b: 'minecraft:netherrack' });
  }
  cells.push({ x: 5, y: 50, z: 0, b: 'minecraft:fire' });
  let position = { x: 5.16, y: 50, z: -0.15 };
  let walked = false;
  let reads = 0;
  await restAtShelter(async (name, args) => {
    if (name === 'set_reflexes') return {};
    if (name === 'observe') {
      assert.ok(++reads < 6, 'Still touching the fire when the next shot arrives');
      return { inWorld: true, dimension: 'minecraft:the_nether', onGround: true,
        position, onFire: !walked, health: 18, food: 20 };
    }
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'look') return {};
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, landing);
    position = { x: 4.5, y: 50, z: -0.5 };
    walked = true;
    return { arrived: true, position: Object.values(position) };
  }, landing);
  assert.ok(walked);
});

test('tOYABM: stop walking back to the old coordinates once Mushroom catches up', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const dog = { uuid: original, health: 12, distance: 14.64, pos: [6.1, 41, -12.13] };
  const cells = Array.from({ length: 18 }, (_, i) => ({ x: 6, y: 40, z: -28 + i, b: 'minecraft:netherrack' }));
  const walks = [];
  const resumed = new Error('scouting together');
  const action = async (name, args) => {
    if (name === 'scan_blocks') return { matches: [] };
    if (name === 'observe') return { inWorld: true, onGround: true, dimension: 'minecraft:the_nether',
      position: { x: 6.5, y: 41, z: -26.5 }, health: 20, food: 20 };
    if (name === 'get_entities') return { entities: args.type === 'minecraft:fireball' ? []
      : [{ ...dog, uuid: 'another', distance: 1 }, dog] };
    if (name === 'get_blocks') return { cells };
    if (name === 'go_to') {
      walks.push(args.maxTicks);
      assert.equal(walks.length, 1, 'kept walking away from the original dog');
      Object.assign(dog, { pos: [6.5, 41, -23.53], distance: 2.97 });
      return { arrived: false, position: [6.5, 41, -26.5], reason: 'timed out' };
    }
    if (name === 'get_inventory') throw resumed;
    assert.fail(name);
  };
  await assert.rejects(scoutNetherFortress(action, original, { landing: [6, 41, -27] }), e => e === resumed);
  assert.deepEqual(walks, [18]);
});

test('hvCQra: guard the nearby archer first while a distant fireball is still in flight', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  for (const distance of [53.84, 12]) {
    const guarded = new Error('covered the impact');
    const guards = [];
    let facing;
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [] };
      if (name === 'observe') return {
        inWorld: true, onGround: true, health: 15.3, food: 20, position: { x: 51.6, y: 43, z: -11.5 },
        threats: [
          { id: 10, type: 'minecraft:skeleton', distance: 4, lineOfSight: false },
          { id: 209, type: 'minecraft:skeleton', distance: 7.2, lineOfSight: true },
          { id: 272, type: 'minecraft:skeleton', distance: 9, lineOfSight: true },
        ],
      };
      if (name === 'get_entities' && args.type === 'minecraft:fireball') {
        return { entities: [{ id: 397, type: args.type, distance }] };
      }
      if (name === 'get_inventory') return { selectedSlot: 2,
        slots: [{ id: 'minecraft:shield', slot: 2, count: 1, maxDamage: 336 }] };
      if (name === 'look') { facing = args.entityId; return { pitch: 0 }; }
      if (name === 'use_item') {
        guards.push([facing, args.ticks]);
        if (facing === 397) throw guarded;
        return { completed: true };
      }
      assert.fail(name);
    };
    await assert.rejects(scoutNetherFortress(action, original, { landing: [51, 43, -12] }), e => e === guarded);
    assert.deepEqual(guards, distance > 50 ? [[209, 20], [397, 20]] : [[397, 20]]);
  }
});

test('h8ix71: leave a repeated low shelf by the dry slope and keep climbing', async () => {
  const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
  const moves = [];
  const done = new Error('climbing out');
  const height = x => 32 + Math.max(0, Math.ceil((65 - x) / 3));
  const shelf = Array.from({ length: 16 }, (_, i) => ({
    x: 50 + i, y: height(50 + i) - 1, z: 0, b: 'minecraft:soul_soil',
  }));
  for (const x of [64, 59]) {
    for (let z = 1; z <= 8; z++) shelf.push({ x, y: height(x) - 1, z, b: 'minecraft:soul_soil' });
  }
  shelf.push({ x: 66, y: 31, z: 0, b: 'minecraft:lava' });
  const walk = [53, 65, 64, 65, 64, 65, 64, 65, 64, 59];
  const action = async (name, args) => {
    const x = walk[moves.length];
    if (name === 'scan_blocks') return { matches: [] };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
      position: { x: x + 0.5, y: height(x), z: 0.5 }, gameTime: 500 + moves.length * 90 };
    if (name === 'get_entities') return { entities: args.type === 'minecraft:fireball' ? [] :
      [{ uuid: original, health: 12, distance: 1, pos: [x + 0.5, height(x), 1.5] }] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells: shelf };
    if (name === 'go_to') {
      moves.push(args.pos);
      if (moves.length === walk.length) throw done;
      return { arrived: true };
    }
    assert.fail(name);
  };
  await assert.rejects(scoutNetherFortress(action, original, { landing: [53, height(53), 0] }), e => e === done);
  assert.ok(moves.at(-2)[0] < 64 && moves.at(-1)[0] < 59, JSON.stringify(moves));
});

for (const scenario of ['open ground', 'raised reach', 'lava floor', 'unloaded survey', 'short stock', 'missing roof', 'blocked placement']) {
  test(`fortress refuge on the approach: ${scenario}`, async () => {
    const { scoutNetherFortress } = await import('./expedition-blaze-rods.mjs');
    const { nearestCover } = await import('./expedition-navigation.mjs');
    const landing = [-12, 64, 0];
    const fortress = [12, 64, 0];
    const cobble = 'minecraft:cobblestone';
    const ground = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) =>
      ({ x, y: 63, z, b: scenario === 'lava floor' && !x && !z ? 'minecraft:lava' : 'minecraft:netherrack' }));
    const walked = new Error('continued scouting');
    const placed = [];
    let raised = false;
    const action = async (name, args) => {
      if (name === 'scan_blocks') return { matches: [{ positions: [fortress] }] };
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
        position: raised ? { x: 0.5, y: 65, z: -0.5 } : { x: 0.5, y: 64, z: 0.5 }, gameTime: 100 };
      if (name === 'get_entities') return { entities: args.type === 'minecraft:fireball' ? [] :
        [{ uuid: original, health: 12, distance: 1, pos: [-0.5, 64, 0.5] }] };
      if (name === 'get_inventory') return { slots: [{ slot: 1, id: cobble, count: scenario === 'short stock' ? 5 : 6 }] };
      if (name === 'get_blocks') return { cells: ground.slice(), stats: { unloadedChunks: scenario === 'unloaded survey' ? 1 : 0 } };
      if (name === 'select_slot') return { mainHand: { id: cobble } };
      if (name === 'place_block') {
        const [x, y, z] = args.pos;
        assert.ok(x !== -1 || z !== 0, 'keep Mushroom clear');
        assert.ok(ground.some(c => Math.abs(x - c.x) + Math.abs(y - c.y) + Math.abs(z - c.z) === 1));
        if (scenario === 'raised reach' && x === 1 && y === 66) {
          assert.ok(placed.some(([a, b, c]) => !a && b === 64 && c === -1));
          assert.ok(!placed.some(([a, b, c]) => !a && b === 65 && c === -1));
          raised = true; // The bridge stepped onto the unfinished wall to see the top face.
        } else assert.ok(!raised);
        placed.push(args.pos);
        if (scenario === 'blocked placement') return {};
        if (scenario !== 'missing roof' || x || z) ground.push({ x, y, z, b: cobble });
        return { blockAtPos: cobble };
      }
      if (name === 'go_to' && raised) {
        assert.deepEqual(args.pos, camp);
        raised = false;
        return { arrived: true };
      }
      if (name === 'go_to') throw walked;
      assert.fail(name);
    };
    const scout = scoutNetherFortress(action, original, { landing, opening: landing });
    if (scenario === 'open ground' || scenario === 'raised reach') {
      assert.deepEqual(await scout, { shelter: camp, trail: [landing], fortress });
      assert.deepEqual(nearestCover(ground, camp), camp);
      assert.ok(placed.some(([x, y, z]) => x === 1 && y === 65 && !z));
    } else {
      await assert.rejects(scout, error => error === walked);
      assert.equal(placed.length, scenario === 'missing roof' ? 6 : scenario === 'blocked placement' ? 1 : 0);
    }
  });
}
