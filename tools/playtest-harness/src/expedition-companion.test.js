const assert = require('node:assert/strict');
const test = require('node:test');

const dog = { id: 6014, uuid: 'original', type: 'mushroom_yorkie:mushroom_yorkie',
  name: 'Mushroom', pos: [3, 64, 0], health: 5, distance: 3, recentlyHurt: true };
const spider = { id: 6300, type: 'minecraft:spider', pos: [3.5, 64, 0],
  distance: 3.5, hostile: true, health: 2 };
const player = { inWorld: true, health: 20, position: { x: 0, y: 64, z: 0 }, attackStrength: 1 };

test('RGj4lt: check on Mushroom between consecutive cuts before a second bite', async () => {
  const { createCompanionWorkCheck, defendCompanion } = await import('./expedition-companion.mjs');
  const owner = { ...player, gameTime: 2748, position: { x: -1586.5, y: 83, z: 281.4 } };
  const mushroom = { ...dog, health: 12, distance: 3.6, recentlyHurt: false, pos: [-1586.6, 83, 277.8] };
  const zombie = { ...spider, id: 830, type: 'minecraft:zombie', health: 19, distance: 11.5,
    pos: [-1586.4, 83, 269.9] };
  const interrupt = new Error('stop digging');
  const action = async name => {
    if (name === 'get_entities') return { entities: [mushroom, zombie] };
    if (name === 'stop') throw interrupt;
    assert.fail(name);
  };
  let observations = 0;
  const beforeWork = createCompanionWorkCheck(async () => {
    observations++;
    return { ...owner, gameTime: owner.gameTime + 21 };
  }, current => {
    if (mushroom.health < 12) assert.ok(current.gameTime > owner.gameTime);
    return defendCompanion(action, current, dog.uuid);
  });
  assert.equal(await beforeWork('break_block', owner), false);
  assert.equal(await beforeWork('get_blocks', owner), false);
  assert.equal(observations, 0);
  mushroom.health = 9.9;
  zombie.pos = [-1586.5, 83, 275];
  zombie.distance = 6.4;
  await assert.rejects(beforeWork('break_block', owner), interrupt);
  assert.equal(observations, 1);
  assert.equal(await beforeWork('get_inventory', owner), false);
  assert.equal(observations, 1);
});

test('an injured Mushroom beside a zombified piglin does not trigger an attack', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const piglin = { ...spider, type: 'minecraft:zombified_piglin', health: 20 };
  const action = async name => {
    assert.equal(name, 'get_entities');
    return { entities: [dog, piglin] };
  };
  assert.equal(await defendCompanion(action, player, dog.uuid), false);
});

test('ZmiysZ: do not draw an untouched Enderman into the fight beside Mushroom', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const companion = { ...dog, pos: [19.81, 47.21, -6.53], distance: 1.54, health: 9.9, recentlyHurt: true };
  const enderman = { id: 172, type: 'minecraft:enderman', pos: [21.7, 47, -7.34], distance: 0.67,
    health: 40, recentlyHurt: false, hostile: true };
  const piglin = { id: 158, type: 'minecraft:piglin', pos: [16.64, 48, -7.87], distance: 4.9,
    health: 16, recentlyHurt: false, hostile: true };
  const approach = new Error('approached the piglin');
  await assert.rejects(defendCompanion(async (name, args) => {
    if (name === 'get_entities') return { entities: [enderman, companion, piglin] };
    if (name === 'stop') return {};
    assert.equal(name, 'go_to');
    assert.equal(args.entityId, piglin.id);
    throw approach;
  }, player, companion.uuid), error => error === approach);
});

test('the first hit on Mushroom in the stronghold jungle interrupts travel', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const owner = { ...player, position: { x: 1951.52, y: 82, z: 327.5 } };
  const pursuer = { ...spider, id: 576, pos: [1955.18, 81, 333.8], distance: 7.35, health: 13 };
  const companion = { ...dog, pos: [1957.08, 81.71, 333.56], distance: 8.23, recentlyHurt: false };
  for (const health of [12, 10.6]) {
    const actions = [];
    const action = async (name, args) => {
      if (name === 'get_entities') return { entities: [{ ...companion, health }, pursuer] };
      actions.push([name, args]);
      if (name === 'go_to') return { arrived: false };
      assert.equal(name, 'stop');
    };
    const hurt = health === 10.6;
    assert.equal(await defendCompanion(action, owner, companion.uuid), hurt);
    assert.deepEqual(actions, hurt ? [
      ['stop', { closeScreen: false }],
      ['go_to', { entityId: pursuer.id, stopDistance: 2.3, maxTicks: 24 }],
    ] : []);
  }
});

test('an injured original dog interrupts normal work and the player hits only the creature under the crosshair', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  for (const crosshair of [spider.id, dog.id]) {
    const hits = [];
    const look = [];
    const sameName = { ...dog, id: 2686, uuid: 'different', health: 20 };
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [sameName, dog, spider] };
        case 'stop': return {};
        case 'get_inventory': return { slots: [{ slot: 2, id: 'minecraft:stone_sword' }] };
        case 'select_slot': return {};
        case 'look': look.push(args.entityId); return {};
        case 'observe': return { ...player, crosshair: { type: 'entity', id: crosshair } };
        case 'attack_entity': hits.push(args.entityId); return {};
        default: assert.fail(name);
      }
    };
    assert.equal(await defendCompanion(action, player, dog.uuid), true);
    assert.deepEqual(look, [spider.id]);
    assert.deepEqual(hits, crosshair === spider.id ? [spider.id] : []);
  }
});

test('a critically wounded Mushroom gets an early swing at the pursuer under the crosshair', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const zombie = { ...spider, type: 'minecraft:zombie', distance: 2.14, pos: [-87.24, 69.21, -78.65] };
  const owner = { ...player, position: { x: -85.64, y: 69, z: -77.49 } };
  for (const scenario of [
    { health: 3, charge: .76, target: zombie.id, expected: [zombie.id] },
    { health: 3, charge: .2, target: zombie.id, expected: [] },
    { health: 6, charge: .76, target: zombie.id, expected: [] },
    { health: 3, charge: .76, target: dog.id, expected: [] },
  ]) {
    const original = { ...dog, health: scenario.health, distance: 4.39, pos: [-81.15, 69, -77.94] };
    const strikes = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [original, zombie] };
        case 'get_inventory': return { slots: [{ slot: 0, id: 'minecraft:wooden_sword' }], selectedSlot: 0 };
        case 'stop':
        case 'look': return {};
        case 'observe': return { ...owner, attackStrength: scenario.charge, crosshair: { type: 'entity', id: scenario.target } };
        case 'attack_entity': strikes.push(args.entityId); return {};
        default: assert.fail(name);
      }
    };
    assert.equal(await defendCompanion(action, owner, original.uuid), true);
    assert.deepEqual(strikes, scenario.expected, JSON.stringify(scenario));
  }
});

test('the player strikes the close hostile that physically blocks the attack on Mushroom’s archer', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const hurtDog = { ...dog, pos: [4.2, 64, 0], distance: 4.2, health: 7 };
  const attacker = { ...spider, type: 'minecraft:skeleton', pos: [4, 64, 0], distance: 4 };
  const blocker = { ...attacker, id: 6301, pos: [1.4, 64, 0], distance: 1.4, health: 4 };
  const strikes = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [hurtDog, attacker, blocker] };
      case 'get_inventory': return { slots: [] };
      case 'stop': return {};
      case 'look': assert.equal(args.entityId, attacker.id); return {};
      case 'observe': return { ...player, crosshair: { type: 'entity', id: blocker.id } };
      case 'attack_entity': strikes.push(args.entityId); return {};
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, player, hurtDog.uuid), true);
  assert.deepEqual(strikes, [blocker.id]);
});

for (const [backup, expected] of [['wooden_pickaxe', 6], ['stone_axe', 7]]) {
  test(`GFHB1M: defend Mushroom with the available ${backup} after the sword breaks`, async () => {
    const { defendCompanion } = await import('./expedition-companion.mjs');
    const zombie = { ...spider, type: 'minecraft:zombie', distance: 2.9 };
    const slots = [{ slot: 6, id: 'minecraft:wooden_pickaxe' }, { slot: 21, id: 'minecraft:iron_pickaxe' }];
    if (expected === 7) slots.push({ slot: 7, id: 'minecraft:stone_axe' });
    let selectedSlot = 2;
    const strikes = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [dog, zombie] };
        case 'get_inventory': return { slots, selectedSlot };
        case 'select_slot': selectedSlot = args.slot; return {};
        case 'stop': case 'look': return {};
        case 'observe': return { ...player, crosshair: { type: 'entity', id: zombie.id } };
        case 'attack_entity': strikes.push([args.entityId, selectedSlot]); return {};
        default: assert.fail(name);
      }
    };
    assert.equal(await defendCompanion(action, player, dog.uuid), true);
    assert.deepEqual(strikes, [[zombie.id, expected]]);
  });
}

test('6sUhtC: keep the hand empty for Mushroom when a nearby Enderman is neutral', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const companion = { ...dog, id: 80, pos: [-35.5, 60, -8.07], health: 12, distance: 1.23, recentlyHurt: false };
  const enderman = { id: 83, type: 'minecraft:enderman', pos: [-39.26, 60, -7.75], distance: 2.66,
    health: 40, recentlyHurt: false, hostile: true };
  const skeleton = { ...spider, type: 'minecraft:skeleton', pos: [-43, 60, -8], distance: 6.4 };
  const visible = { id: 83, type: enderman.type, distance: 2.7, lineOfSight: true };
  for (const [mobs, warnings, events, backup] of [
    [[enderman], [visible], [], false],
    [[{ ...enderman, pos: [-43, 60, -8], distance: 6.4, recentlyHurt: true }], [{ ...visible, distance: 6.4 }], [], true],
    [[enderman], [visible], ['took 5.0 damage from minecraft:enderman #83, health 15.0/20'], true],
    [[enderman, skeleton], [visible, { ...skeleton, lineOfSight: true }], [], true],
  ]) {
    const owner = { ...player, selectedSlot: 0, position: { x: -36.61, y: 60, z: -7.52 },
      crosshair: { type: 'entity', id: 80 }, threats: warnings, events };
    const picked = [];
    const action = async (name, args) => {
      if (name === 'get_entities') return { entities: [companion, ...mobs] };
      if (name === 'get_inventory') return { slots: [{ slot: 5, id: 'minecraft:diamond_pickaxe' }], selectedSlot: 0 };
      if (name === 'select_slot') return picked.push(args.slot);
      assert.fail(name);
    };
    assert.equal(await defendCompanion(action, owner, dog.uuid), false);
    assert.deepEqual(picked, backup ? [5] : []);
  }
});

test('SYxk3F: draw a backup without interrupting native creeper evasion', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const creeper = { ...spider, type: 'minecraft:creeper', distance: 3.5, lineOfSight: true };
  const owner = { ...player, agent: { moveTicksLeft: 5 }, threats: [creeper], selectedSlot: 0 };
  const picked = [];
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [dog, creeper] };
    if (name === 'get_inventory') return { slots: [{ slot: 6, id: 'minecraft:wooden_pickaxe' }], selectedSlot: 0 };
    if (name === 'select_slot') return picked.push(args.slot);
    assert.fail(name);
  };
  assert.equal(await defendCompanion(action, owner, dog.uuid), true);
  assert.deepEqual(picked, [6]);
});

test('SYxk3F: guard an empty hand after combat resets the slot while a skeleton is still close', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const skeleton = { ...spider, type: 'minecraft:skeleton', distance: 6, pos: [-6, 64, 0] };
  const owner = { ...player, selectedSlot: 0, threats: [{ ...skeleton, lineOfSight: true }] };
  const picked = [];
  let current = { slots: [{ slot: 6, id: 'minecraft:wooden_pickaxe' }], selectedSlot: 0 };
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [{ ...dog, recentlyHurt: false, health: 12 }, skeleton] };
    if (name === 'get_inventory') return current;
    if (name === 'select_slot') return picked.push(args.slot);
    assert.fail(name);
  };
  assert.equal(await defendCompanion(action, owner, dog.uuid), false);
  assert.deepEqual(picked, [6]);
  current = { ...current, selectedSlot: 3, mainHand: { id: 'minecraft:bread' } };
  await defendCompanion(action, owner, dog.uuid);
  assert.deepEqual(picked, [6], 'leave a newly selected item alone');
});

test('an earned sword in the backpack is equipped before striking the original dog’s attacker', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const zombie = { ...spider, type: 'minecraft:zombie', distance: 2.9 };
  const sword = { slot: 12, id: 'minecraft:wooden_sword', damage: 12, maxDamage: 59 };
  const pick = { slot: 5, id: 'minecraft:stone_pickaxe' };
  let slots = [pick, sword];
  const strikes = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [dog, zombie] };
      case 'get_inventory': return { slots, selectedSlot: 5 };
      case 'get_container': return { slots: [{ section: 'player', invSlot: 12, slot: 16 }] };
      case 'click_slot':
        assert.deepEqual(args, { slot: 16, action: 'swap', hotbar: 5 });
        slots = [{ ...sword, slot: 5 }, { ...pick, slot: 12 }];
        return {};
      case 'select_slot': return { mainHand: slots.find(stack => stack.slot === args.slot) };
      case 'stop': return {};
      case 'look': return {};
      case 'observe': return { ...player, crosshair: { type: 'entity', id: zombie.id } };
      case 'attack_entity':
        assert.equal(slots.find(stack => stack.slot === 5)?.id, sword.id);
        strikes.push(args.entityId);
        return {};
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, player, dog.uuid), true);
  assert.deepEqual(strikes, [zombie.id]);
});

test('companion defense clears the grass in the strike sightline before resuming the same attack', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const zombie = { ...spider, type: 'minecraft:zombie', pos: [3, 65, 0], distance: 3 };
  const grass = [2, 65, 0];
  const strikes = [];
  let cleared = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [dog, zombie] };
      case 'get_inventory': return { slots: [], selectedSlot: 0 };
      case 'look': assert.equal(args.entityId, zombie.id); return {};
      case 'stop': return {};
      case 'observe': return { ...player, crosshair: cleared ? { type: 'entity', id: zombie.id }
        : { type: 'block', block: 'minecraft:short_grass', pos: grass } };
      case 'break_block':
        assert.deepEqual(args.pos, grass);
        cleared = true;
        return { broken: true };
      case 'attack_entity': strikes.push(args.entityId); return {};
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, player, dog.uuid), true);
  assert.deepEqual(strikes, [zombie.id]);
});

test('an attacker in melee range behind stone makes the defender move before aiming again', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const attacker = { ...spider, type: 'minecraft:silverfish', pos: [3.5, 64, 0.5], distance: 3.1 };
  const owner = { ...player, onGround: true, position: { x: 0.5, y: 64, z: 0.5 } };
  const sidePassage = [{ x: 0, y: 63, z: 0, b: 'minecraft:stone' },
    ...Array.from({ length: 4 }, (_, x) => ({ x, y: 63, z: 1, b: 'minecraft:stone' }))];
  const wall = [64, 65].map(y => ({ x: 1, y, z: 0, b: 'minecraft:stone' }));
  const moves = [];
  const strikes = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [dog, attacker] };
      case 'get_inventory': return { slots: [] };
      case 'look': return {};
      case 'stop': return {};
      case 'observe': return { ...owner, crosshair: moves.length ? { type: 'entity', id: attacker.id }
        : { type: 'block', block: 'minecraft:stone', pos: [1, 65, 0] } };
      case 'get_blocks': return { cells: [...sidePassage, ...wall] };
      case 'go_to': moves.push(args.pos); return { arrived: true };
      case 'attack_entity': strikes.push(args.entityId); return {};
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, owner, dog.uuid), true);
  assert.deepEqual(moves, [[0, 64, 1]]);
  assert.deepEqual(strikes, []);
  assert.equal(await defendCompanion(action, owner, dog.uuid), true);
  assert.deepEqual(strikes, [attacker.id]);
});

test('reaching a spider attacking the dog converts the same interrupt into a sword strike', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const distantDog = { ...dog, pos: [6, 64, -1], distance: 6.1 };
  const distantSpider = { ...spider, pos: [7, 64, 0], distance: 7 };
  const strikes = [];
  let approached = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [distantDog, { ...distantSpider, distance: approached ? 2.3 : 7 }] };
      case 'stop': return {};
      case 'go_to':
        assert.equal(args.entityId, spider.id);
        approached = true;
        return { arrived: true, position: [4.7, 64, 0] };
      case 'get_inventory': return { slots: [{ slot: 0, id: 'minecraft:stone_sword' }], selectedSlot: 0 };
      case 'look': return {};
      case 'observe': return { ...player, crosshair: { type: 'entity', id: spider.id } };
      case 'attack_entity': strikes.push(args.entityId); return {};
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, player, dog.uuid), true);
  assert.deepEqual(strikes, [spider.id]);
});

test('a clear swing takes priority over a terrain detour during companion defense', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const owner = { ...player, position: { x: 22.47, y: 73, z: -6.55 } };
  const injuredDog = { ...dog, id: 44, pos: [28.44, 75.85, -2.99], distance: 7.51, health: 6 };
  const piglin = { ...spider, id: 70, type: 'minecraft:piglin', pos: [26.77, 75.17, -2.42],
    distance: 6.34, health: 7.66 };
  const arrival = { ...owner, onGround: true, position: { x: 24.7, y: 73, z: -4.3 },
    crosshair: { type: 'entity', id: piglin.id } };
  const calls = [];
  let approached = false;
  const action = async (name, args) => {
    switch (name) {
      // Use the next recorded entity sample to exercise the same target moving away from Mushroom.
      case 'get_entities': return approached ? { entities: [
        { ...injuredDog, pos: [32.23, 73, -8.24], recentlyHurt: false },
        { ...piglin, pos: [28.7, 74, -5.59], distance: 2.65 },
      ] } : { entities: [injuredDog, piglin] };
      case 'stop': return {};
      case 'go_to':
        assert.deepEqual(args, { entityId: piglin.id, stopDistance: 2.3, maxTicks: 24 });
        approached = true;
        return { arrived: true, position: [24.68, 73, -4.36] };
      case 'observe': return arrival;
      case 'get_inventory': return { selectedSlot: 0, slots: [{ id: 'minecraft:iron_sword', slot: 3 }] };
      case 'select_slot':
      case 'attack_entity': calls.push([name, args]); return {};
      case 'look': assert.equal(args.entityId, piglin.id); return {};
      default: assert.fail(`Unexpected action before the clear swing: ${name}`);
    }
  };
  assert.equal(await defendCompanion(action, owner, injuredDog.uuid), true);
  assert.deepEqual(calls, [['select_slot', { slot: 3 }], ['attack_entity', { entityId: piglin.id }]]);
});

test('a spider following a lightly wounded Mushroom interrupts work before the next hit', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  // The first surface spider hit left Mushroom at 10 HP. The recorded pair
  // looked like this before the controller let the gap grow beyond 24 blocks.
  const original = { ...dog, pos: [14.64, 79, -64.18], distance: 10.48, health: 10, recentlyHurt: false };
  const pursuingSpider = { ...spider, id: 7826, pos: [16.94, 80, -59.38], distance: 11.12, health: 14 };
  const owner = { ...player, position: { x: 24, y: 80, z: -69 } };
  for (const [companion, threat, expected] of [
    [original, pursuingSpider, true],
    [{ ...original, health: 12 }, pursuingSpider, false],
    [original, { ...pursuingSpider, pos: [16.94, 82, -59.38] }, false],
  ]) {
    const interrupts = [];
    const action = async (name, args) => {
      if (name === 'get_entities') return { entities: [companion, threat] };
      interrupts.push([name, args]);
      return {};
    };
    assert.equal(await defendCompanion(action, owner, original.uuid), expected);
    assert.deepEqual(interrupts.map(([name]) => name), expected ? ['stop', 'go_to'] : []);
    if (expected) assert.equal(interrupts[1][1].entityId, pursuingSpider.id);
  }
});

test('defense interrupts the Eye route when a hostile is still pursuing wounded Mushroom', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const owner = { ...player, position: { x: -283.5, y: 65, z: -143.6 } };
  const original = { ...dog, pos: [-292.08, 63, -153.6], distance: 13.33, health: 9.699999, recentlyHurt: false };
  const drowned = { ...spider, id: 5478, type: 'minecraft:drowned', pos: [-287.62, 63, -157.38],
    distance: 14.52, health: 10.335999 };
  for (const [companion, pursuer, interrupts] of [
    [original, drowned, true],
    [{ ...original, health: 12 }, drowned, false],
    [original, { ...drowned, pos: [-287.62, 60, -157.38] }, false],
  ]) {
    const calls = [];
    const action = async (name, args) => {
      if (name === 'get_entities') return { entities: [companion, pursuer] };
      calls.push([name, args]);
      return {};
    };
    assert.equal(await defendCompanion(action, owner, companion.uuid), interrupts);
    assert.deepEqual(calls, interrupts ? [
      ['stop', { closeScreen: false }],
      ['go_to', { entityId: drowned.id, stopDistance: 2.3, maxTicks: 24 }],
    ] : []);
  }
});

test('defense closes distance while a zombie is still far from the player but beside the injured dog', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const injuredDog = { ...dog, pos: [12, 64, 0], distance: 12, health: 7 };
  const zombie = { ...spider, type: 'minecraft:zombie', pos: [14, 64, 0], distance: 14 };
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_entities') {
      return { entities: [injuredDog, { ...zombie, distance: moves.length ? 8 : zombie.distance }] };
    }
    if (name === 'stop') return {};
    if (name === 'go_to') {
      moves.push(args);
      return { arrived: false, position: [6, 64, 0] };
    }
    assert.fail(name);
  };
  assert.equal(await defendCompanion(action, player, injuredDog.uuid), true);
  assert.deepEqual(moves, [{ entityId: zombie.id, stopDistance: 2.3, maxTicks: 24 }]);
});

test('a wounded owner keeps the retreat from an archer when the distant dog is outside melee range', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const owner = { ...player, health: 8, position: { x: 72.81, y: 85, z: -20.5 } };
  const original = { ...dog, pos: [91.39, 87, -22.76], distance: 18.94, health: 6, recentlyHurt: false };
  const zombie = { ...spider, id: 1700, type: 'minecraft:zombie',
    pos: [86.59, 87.28, -19.27], distance: 14.14, health: 5.87 };
  const archer = { ...spider, id: 1681, type: 'minecraft:skeleton', pos: [78.7, 82, -17.21], distance: 7.48 };
  const immediateBite = { ...zombie, pos: [89.5, 87, -22], distance: 16.8 };
  for (const [companion, pursuer, shooter, shouldIntervene] of [
    [original, zombie, archer, false],
    [original, immediateBite, archer, true],
    [{ ...original, recentlyHurt: true }, zombie, archer, true],
    [original, zombie, { ...archer, hostile: false }, true],
  ]) {
    const calls = [];
    const action = async (name, args) => {
      if (name === 'get_entities') return { entities: [companion, pursuer, shooter] };
      calls.push([name, args]);
      return {};
    };
    assert.equal(await defendCompanion(action, owner, companion.uuid), shouldIntervene);
    assert.deepEqual(calls.map(([name]) => name), shouldIntervene ? ['stop', 'go_to'] : []);
    if (shouldIntervene) assert.equal(calls[1][1].entityId, pursuer.id);
  }
});

test('a zombie closing on a nine-health Mushroom interrupts the return to camp', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const owner = { ...player, position: { x: -81.5, y: 70, z: -91.5 } };
  const injuredDog = { ...dog, health: 9, pos: [-91.5, 71, -93.5], distance: 10.02, recentlyHurt: false };
  const zombie = { ...spider, type: 'minecraft:zombie', pos: [-90.5, 71, -89.7], distance: 9.67 };
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [injuredDog, zombie] };
    if (name === 'stop') return {};
    if (name === 'go_to') {
      moves.push(args);
      return { arrived: false, position: [-85.5, 71, -91.5] };
    }
    assert.fail(name);
  };
  assert.equal(await defendCompanion(action, owner, injuredDog.uuid), true);
  assert.deepEqual(moves, [{ entityId: zombie.id, stopDistance: 2.3, maxTicks: 24 }]);
});

test('defense intercepts the zombie pursuing a three-health Mushroom before the next hit', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const original = { ...dog, health: 3, recentlyHurt: false, pos: [-70.56, 80, 179.13], distance: 4.37 };
  const zombie = { ...spider, id: 1538, type: 'minecraft:zombie', pos: [-74.3, 80, 174.68], distance: 8.3 };
  const owner = { ...player, position: { x: -66.5, y: 80, z: 177.41 } };
  let approached = false;
  const hits = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [original, { ...zombie, distance: approached ? 2.3 : 8.3 }] };
      case 'stop': return {};
      case 'go_to': assert.equal(args.entityId, zombie.id); approached = true;
        return { arrived: true, position: [-72, 80, 174.68] };
      case 'get_inventory': return { slots: [] };
      case 'look': return {};
      case 'observe': return { ...owner, crosshair: { type: 'entity', id: zombie.id } };
      case 'attack_entity': hits.push(args.entityId); return {};
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, owner, original.uuid), true);
  assert.ok(approached);
  assert.deepEqual(hits, [zombie.id]);
  assert.equal(await defendCompanion(async name => {
    assert.equal(name, 'get_entities');
    return { entities: [{ ...original, health: 12 }, { ...zombie, pos: [-78.3, 80, 172.68] }] };
  }, owner, original.uuid), false);
});

test('weD1cQ: stay behind cover while a healthy Mushroom is hitting a hidden archer', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const healthy = { ...dog, health: 12, recentlyHurt: false, pos: [32.38, 39.88, -10.61], distance: 4.48 };
  const archer = { ...spider, id: 139, type: 'minecraft:skeleton', pos: [34.13, 40.62, -10.64],
    distance: 6.22, recentlyHurt: true, health: 13 };
  for (const [companion, lineOfSight, intervene] of [
    [healthy, false, false], [healthy, true, true],
    [{ ...healthy, recentlyHurt: true }, false, true], [{ ...healthy, health: 9 }, false, true],
  ]) {
    const owner = { ...player, position: { x: 28.1, y: 40, z: -11.8 }, health: 12, threats: [{ ...archer, lineOfSight }] };
    const moves = [];
    const action = async (name, args) => {
      if (name === 'get_entities') return { entities: [companion, archer] };
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'stop') return {};
      if (name === 'go_to') { moves.push(args.entityId); return { arrived: false }; }
      assert.fail(name);
    };
    assert.equal(await defendCompanion(action, owner, dog.uuid), intervene);
    assert.deepEqual(moves, intervene ? [139] : []);
  }
});

test('d6H4x1: step into a fight beside Mushroom before he takes the first hit', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const healthy = { ...dog, health: 12, recentlyHurt: false, pos: [24.08, 44, -15.38], distance: 5.1 };
  const mob = { id: 231, type: 'minecraft:piglin', distance: 5.05, pos: [26.21, 44.83, -15.73],
    health: 15.18, recentlyHurt: true, hostile: true };
  for (const [threat, intervene] of [
    [mob, true],
    [{ ...mob, recentlyHurt: false }, false],
    [{ ...mob, type: 'minecraft:zombified_piglin' }, false],
    [{ ...mob, type: 'minecraft:enderman' }, true],
    [{ ...mob, pos: [30, 44, -15.73] }, false],
  ]) {
    const moves = [];
    const action = async (name, args) => {
      if (name === 'get_entities') return { entities: [healthy, threat] };
      if (name === 'stop') return {};
      if (name === 'go_to') {
        moves.push(args.entityId);
        return { arrived: false, position: [26, 44, -11] };
      }
      assert.fail(name);
    };
    assert.equal(await defendCompanion(action, { ...player, position: { x: 26, y: 44, z: -11 } }, dog.uuid), intervene);
    assert.deepEqual(moves, intervene ? [mob.id] : []);
  }
});

test('a zombie within striking distance of healthy Mushroom interrupts the quarry return', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const healthyDog = { ...dog, health: 12, recentlyHurt: false, pos: [1.14, 71.97, 86.22], distance: 8.17 };
  const owner = { ...player, position: { x: 2, y: 76, z: 79 } };
  const nearbyZombie = { ...spider, type: 'minecraft:zombie', health: 20,
    pos: [2.52, 71.84, 88.60], distance: 8.34 };
  const cases = [
    { threat: nearbyZombie, interrupts: true },
    { threat: { ...nearbyZombie, pos: [1.14, 67.97, 86.22] }, interrupts: false },
    { threat: { ...nearbyZombie, type: 'minecraft:spider' }, interrupts: false },
  ];
  for (const { threat, interrupts } of cases) {
    const moves = [];
    const action = async (name, args) => {
      if (name === 'get_entities') return { entities: [healthyDog, threat] };
      if (name === 'stop') return {};
      if (name === 'go_to') {
        moves.push(args);
        return { arrived: false, position: [2, 76, 79] };
      }
      assert.fail(name);
    };
    assert.equal(await defendCompanion(action, owner, healthyDog.uuid), interrupts);
    assert.deepEqual(moves, interrupts ? [{ entityId: nearbyZombie.id, stopDistance: 2.3, maxTicks: 24 }] : []);
  }
});

test('QrzjsQ: take the surveyed uphill step toward the pursuer when the first aim misses', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const position = { x: -1587.65, y: 77, z: 264.32 };
  const owner = { ...player, onGround: true, position };
  const original = { ...dog, uuid: 'original-yorkie', health: 9.9, recentlyHurt: false,
    pos: [-1588.06, 81, 268.36], distance: 5.7 };
  const zombie = { ...spider, id: 169, type: 'minecraft:zombie', health: 20,
    pos: [-1588.53, 80.08, 265.79], distance: 3.53 };
  const landing = [-1588, 78, 265];
  // The first surveyed rise on the archived hillside and the lower ground beside the player.
  const cells = [[-1588, 76, 264], [-1588, 77, 265], [-1587, 75, 264], [-1587, 76, 265], [-1587, 77, 266]]
    .map(([x, y, z]) => ({ x, y, z, b: 'minecraft:grass_block' }));
  const movement = [];
  const hits = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [original, zombie] };
      case 'get_inventory': return { slots: [{ id: 'minecraft:iron_sword', slot: 0 }], selectedSlot: 0 };
      case 'stop':
      case 'look': return {};
      case 'observe': return movement.length
        ? { ...owner, position: { x: -1587.5, y: 78, z: 265.5 }, crosshair: { type: 'entity', id: zombie.id } }
        : { ...owner, crosshair: { type: 'miss' } };
      case 'get_blocks': return { cells, stats: { unloadedChunks: 0 } };
      case 'go_to':
        assert.deepEqual(args.pos, landing, 'Climb toward the live pursuer before attempting a blind walk');
        movement.push(args.pos);
        return { arrived: true, position: [-1587.5, 78, 265.5] };
      case 'attack_entity': hits.push(args.entityId); return { targetAlive: false };
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, owner, original.uuid), true);
  assert.deepEqual(movement, [landing]);
  assert.deepEqual(hits, [zombie.id]);
});

test('BQDNlS: clear the hanging vines and check the Piglin again before swinging', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const sword = { id: 'minecraft:iron_sword', slot: 3 };
  const shield = { id: 'minecraft:shield', slot: 2, count: 1, damage: 0, maxDamage: 336 };
  const piglin = { ...spider, id: 126, type: 'minecraft:piglin', pos: [-5.33, 74.63, -20.83],
    distance: 3.15, health: 15, recentlyHurt: true };
  const second = { ...piglin, id: 149, pos: [-5.16, 74, -21.17], distance: 3.46, health: 16, recentlyHurt: false };
  const hurt = { ...dog, pos: [-5.58, 73.92, -20.18], health: 6.4, distance: 2.45 };
  const owner = { ...player, position: { x: -7.4233, y: 74, z: -18.4956 }, mainHand: sword,
    onGround: true, threats: [{ ...piglin, distance: 3.1, lineOfSight: true },
      { ...second, distance: 3.3, lineOfSight: true }] };
  const vines = { type: 'block', block: 'minecraft:weeping_vines', pos: [-7, 75, -20] };
  for (const result of ['cleared', 'uncut', 'dog crossed', 'airborne']) {
    const events = [];
    let cut = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [hurt, piglin, second] };
        case 'get_inventory': return { slots: [sword, shield], selectedSlot: 3 };
        case 'stop': return {};
        case 'look': return {};
        case 'observe': return { ...owner, onGround: result !== 'airborne', crosshair: cut
          ? { type: 'entity', id: result === 'dog crossed' ? dog.id : piglin.id } : vines };
        case 'break_block':
          assert.deepEqual(args, { pos: vines.pos, maxTicks: 8 });
          events.push('cut');
          cut = result !== 'uncut';
          return { broken: cut };
        case 'select_slot': assert.equal(args.slot, 2); return {};
        case 'use_item': events.push('shield'); return {};
        case 'attack_entity': events.push(args.entityId); return { targetAlive: false };
        default: assert.fail(name);
      }
    };
    assert.equal(await defendCompanion(action, owner, hurt.uuid), true);
    if (result === 'cleared') assert.deepEqual(events, ['cut', piglin.id]);
    if (result === 'uncut') assert.deepEqual(events, ['cut', 'shield']);
    if (result === 'dog crossed') assert.deepEqual(events, ['cut']);
    if (result === 'airborne') assert.deepEqual(events, ['shield']);
  }
});

test('u3Yk7u: aim below overhead leaves at the same pursuer on verified footing', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const owner = { ...player, onGround: true, position: { x: -1587.48, y: 78, z: 265.53 } };
  const original = { ...dog, health: 9.9, recentlyHurt: false, pos: [-1588.36, 80, 267.79], distance: 3.2 };
  const zombie = { ...spider, id: 160, type: 'minecraft:zombie', health: 20,
    pos: [-1588.15, 80, 267.39], distance: 2.85 };
  const otherHostile = { ...spider, id: 161, pos: [-1588, 79, 266.75], distance: 1.68 };
  const leaves = { type: 'block', block: 'minecraft:birch_leaves', pos: [-1588, 80, 266] };
  const targetPoint = [-1588.02, 80.11, 267.39];
  for (const outcome of ['clear', 'blocked', 'target moved']) {
    const hits = [];
    let lookedBelow = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [original, zombie, otherHostile] };
        case 'get_inventory': return { slots: [{ id: 'minecraft:iron_sword', slot: 0 }], selectedSlot: 0 };
        case 'stop': return {};
        case 'look':
          if (args.yaw !== undefined) {
            assert.equal(args.fastAim, true);
            assert.ok(args.yaw > 16 && args.yaw < 17);
            assert.ok(args.pitch < -14 && args.pitch > -15);
            lookedBelow = true;
          }
          return {};
        case 'can_reach':
          assert.deepEqual(args, { entityId: zombie.id, operation: 'melee', suggest: false });
          return outcome === 'blocked' ? { ok: false, status: 'blocked' } : { ok: true, targetPoint };
        case 'observe': {
          let crosshair = leaves;
          if (lookedBelow) crosshair = { type: 'entity', id: outcome === 'clear' ? zombie.id : otherHostile.id };
          return { ...owner, crosshair };
        }
        case 'get_blocks': return { cells: [] };
        case 'attack_entity': hits.push(args.entityId); return { targetAlive: false };
        default: assert.fail(name);
      }
    };
    assert.equal(await defendCompanion(action, owner, original.uuid), true);
    assert.equal(lookedBelow, outcome !== 'blocked');
    assert.deepEqual(hits, outcome === 'clear' ? [zombie.id] : []);
  }
});

test('a blocked defense approach follows dry footing around the wall toward Mushroom', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const hurtDog = { ...dog, pos: [4.5, 64, 0.5], distance: 4, recentlyHurt: true };
  const archer = { ...spider, type: 'minecraft:skeleton', pos: [6.5, 64, 0.5], distance: 6 };
  const open = [{ x: 0, y: 63, z: 0, b: 'minecraft:stone' },
    ...Array.from({ length: 7 }, (_, x) => ({ x, y: 63, z: 1, b: 'minecraft:stone' }))];
  const wall = [{ x: 1, y: 64, z: 0, b: 'minecraft:stone' }, { x: 1, y: 65, z: 0, b: 'minecraft:stone' }];
  const moves = [];
  const onGround = { ...player, onGround: true, position: { x: 0.5, y: 64, z: 0.5 } };
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [hurtDog, archer] };
      case 'stop': return {};
      case 'observe': return onGround;
      case 'get_blocks': return { cells: [...open, ...wall] };
      case 'go_to':
        moves.push(args);
        return args.entityId ? { arrived: false, reason: 'blocked by minecraft:stone at 1,64,0 (feet)' } : { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, onGround, hurtDog.uuid), true);
  assert.equal(moves[0].entityId, archer.id);
  assert.deepEqual(moves[1]?.pos, [0, 64, 1]);
});

test('a timed-out defense walk waits to land and takes a dry route toward the original dog', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const hurtDog = { ...dog, pos: [4.5, 64, 0.5], distance: 4, recentlyHurt: true };
  const zombie = { ...spider, type: 'minecraft:zombie', pos: [6.5, 64, 0.5], distance: 6 };
  const floor = [{ x: 0, y: 63, z: 0, b: 'minecraft:stone' },
    ...Array.from({ length: 7 }, (_, x) => ({ x, y: 63, z: 1, b: 'minecraft:stone' }))];
  const moves = [];
  let observations = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [hurtDog, zombie] };
      case 'stop': return {};
      case 'observe': {
        const onGround = ++observations > 1;
        return { ...player, onGround, position: { x: 0.5, y: onGround ? 64 : 64.75, z: 0.5 } };
      }
      case 'get_blocks': return { cells: floor };
      case 'go_to':
        moves.push(args);
        return args.entityId ? { arrived: false, reason: 'timed out 5.9 blocks away', position: [0.5, 64.75, 0.5] }
          : { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, player, hurtDog.uuid), true);
  assert.equal(moves[0].entityId, zombie.id);
  assert.deepEqual(moves[1]?.pos, [0, 64, 1]);
});

test('horizontal arrival above a skeleton finds the stairs before trying to protect Mushroom', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const hurtDog = { ...dog, pos: [0.5, 58, 0.5], distance: 5, health: 7 };
  const archer = { ...spider, type: 'minecraft:skeleton', pos: [0.5, 58, 1.5], distance: 5.1 };
  const onGround = { ...player, onGround: true, position: { x: 0.5, y: 63, z: 0.5 } };
  const floor = [[0, 62, 0], [1, 61, 0], [2, 60, 0], [2, 59, 1], [2, 58, 2], [1, 57, 2]]
    .map(([x, y, z]) => ({ x, y, z, b: 'minecraft:stone' }));
  const moves = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [hurtDog, archer] };
      case 'stop': return {};
      case 'observe': return onGround;
      case 'get_blocks': return { cells: floor };
      case 'go_to':
        moves.push(args);
        return args.entityId ? { arrived: true, position: [0.5, 63, 0.5] } : { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, onGround, hurtDog.uuid), true);
  assert.equal(moves[0].entityId, archer.id);
  assert.deepEqual(moves[1]?.pos, [2, 61, 0]);
});

test('when a creeper is close to the original dog, retreat without swinging', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const closeDog = { ...dog, pos: [1, 64, 0], distance: 1, recentlyHurt: false, health: 20 };
  const creeper = { ...spider, type: 'minecraft:creeper', pos: [2, 64, 0] };
  const moves = [];
  const ground = Array.from({ length: 13 }, (_, i) => ({ x: i - 6, y: 63, z: 0, b: 'minecraft:dirt' }));
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [closeDog, creeper] };
      case 'stop': return {};
      case 'get_blocks': return { cells: ground };
      case 'go_to': moves.push(args.pos); return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, player, dog.uuid), true);
  assert.equal(moves.length, 1);
  assert.ok(moves[0][0] < 0);
});

test('companion defense distinguishes a sealed quarry from a route around its rock wall', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const miner = { ...player, onGround: true, position: { x: 0.5, y: 64, z: 0.5 } };
  const original = { ...dog, health: 12, recentlyHurt: false, pos: [0.5, 65, 0.5], distance: 1 };
  const creeper = { ...spider, type: 'minecraft:creeper', pos: [6.5, 63, 0.5], distance: 6.1 };
  for (const scenario of ['sealed', 'opening', 'unloaded']) {
    const calls = [];
    const action = async (name, args) => {
      calls.push(name);
      if (name === 'get_entities') return { entities: [original, creeper] };
      if (name === 'stop') return {};
      if (name !== 'get_blocks') assert.fail(name);
      if (args.size[0] === 15) return { cells: [] };
      const origin = args.center.map((value, index) => value - Math.floor(args.size[index] / 2));
      const cells = [];
      for (let x = 2; x <= 4; x++) {
        for (let y = origin[1]; y < origin[1] + args.size[1]; y++) {
          for (let z = origin[2]; z < origin[2] + args.size[2]; z++) {
            if (scenario === 'opening' && z >= 3 && z <= 4 && y >= 63 && y <= 65) continue;
            cells.push({ x, y, z, b: 'minecraft:stone' });
          }
        }
      }
      return { origin, size: args.size, cells, stats: { unloadedChunks: scenario === 'unloaded' ? 1 : 0 } };
    };
    assert.equal(await defendCompanion(action, miner, original.uuid), false, scenario);
    assert.equal(calls.filter(name => name === 'get_blocks').length, scenario === 'sealed' ? 1 : 2, scenario);
    assert.equal(calls.includes('stop'), false, scenario);
  }
});

test('a creeper between the player and injured Mushroom overrides a melee rescue', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const injuredDog = { ...dog, pos: [11, 64, 0], distance: 11 };
  const nearbyCreeper = { ...spider, id: 3240, type: 'minecraft:creeper', pos: [4, 64, 0], distance: 4 };
  const attacker = { ...spider, pos: [12, 64, 0], distance: 12 };
  const ground = Array.from({ length: 13 }, (_, i) => ({ x: i - 6, y: 63, z: 0, b: 'minecraft:dirt' }));
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [injuredDog, nearbyCreeper, attacker] };
    if (name === 'stop') return {};
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'go_to') {
      assert.ok(args.pos[0] < 0);
        assert.equal(args.stopDistance, 0.3);
        moves.push(args.pos);
      return { arrived: true };
    }
    assert.fail(name);
  };
  assert.equal(await defendCompanion(action, player, injuredDog.uuid), true);
  assert.equal(moves.length, 1);
});

test('harmless nearby mobs and injury to another dog leave the current task alone', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const unhurt = { ...dog, recentlyHurt: false, health: 20 };
  const anotherDog = { ...dog, uuid: 'different' };
  const action = async name => {
    assert.equal(name, 'get_entities');
    return { entities: [unhurt, anotherDog, spider] };
  };
  assert.equal(await defendCompanion(action, player, unhurt.uuid), false);
});

test('returning with an injured Mushroom gathers nearby food before resuming the trip', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const droppedMeal = { id: 7011, item: { id: 'minecraft:mutton', count: 1 }, distance: 2, pos: [2, 64, 0] };
  const owner = { ...player, dimension: 'minecraft:overworld', onGround: true, timeOfDay: 4_000, gameTime: 24_000 };
  const companion = { ...dog, recentlyHurt: false };
  const care = [];
  let hasMeal = false;
  let aimingAtDog = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...owner, crosshair: aimingAtDog ? { type: 'entity', id: dog.id } : { type: 'miss' } };
      case 'get_entities': return { entities: args.type || hasMeal ? [companion] : [companion, droppedMeal] };
      case 'get_blocks': {
        assert.deepEqual(args.size, [1, 3, 1]);
        const [x, y, z] = args.center;
        return { cells: [{ x, y: y - 1, z, b: 'minecraft:dirt' }] };
      }
      case 'get_inventory': return hasMeal
        ? { slots: [{ ...droppedMeal.item, slot: 0 }], mainHand: droppedMeal.item }
        : { slots: [] };
      case 'go_to':
        assert.equal(args.entityId, droppedMeal.id);
        care.push('collect');
        hasMeal = true;
        return { arrived: true };
      case 'look':
        assert.equal(args.entityId, dog.id);
        aimingAtDog = true;
        return {};
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        care.push('feed');
        hasMeal = false;
        companion.health = 10;
        return { success: true };
      default: assert.fail(name);
    }
  };
  const result = await returnToCampWithCompanion(action, dog.uuid, [0, 64, 0], [], { report: () => {} });
  assert.deepEqual(care, ['collect', 'feed']);
  assert.equal(result.dog.health, 10);
});

test('after a recorded death, a replacement must be living, distinct, and owned by the player', async () => {
  const { findOwnedReplacement } = await import('./expedition-home.mjs');
  const fallen = { ...dog, health: 0, tameable: { ownedByPlayer: true } };
  const living = { ...fallen, uuid: 'replacement', health: 20 };
  const stranger = { ...living, uuid: 'stranger', tameable: { ownedByPlayer: false } };
  let entities = [fallen, stranger];
  const action = async name => {
    assert.equal(name, 'get_entities');
    return { entities };
  };
  assert.equal(await findOwnedReplacement(action, fallen.uuid), undefined);
  entities = [{ ...fallen, health: 20 }];
  assert.equal(await findOwnedReplacement(action, fallen.uuid), undefined);
  entities = [stranger, living];
  assert.equal(await findOwnedReplacement(action, fallen.uuid), living);
  entities.push({ ...living, uuid: 'second-owned' });
  assert.equal(await findOwnedReplacement(action, fallen.uuid), undefined);
  const visibleOnly = { ...living, tameable: undefined };
  entities = [stranger, visibleOnly];
  assert.equal(await findOwnedReplacement(action, fallen.uuid), undefined);
  assert.equal(await findOwnedReplacement(action, fallen.uuid, () => stranger.uuid), undefined);
  assert.equal(await findOwnedReplacement(action, fallen.uuid, uuid => {
    assert.equal(uuid, fallen.uuid);
    return visibleOnly.uuid;
  }), visibleOnly);
});

test('recovery uses a nearby bed in the same world before trying to return to camp', async () => {
  const { replaceFallenMushroom } = await import('./expedition-companion-recovery.mjs');
  const bed = [1, 64, 0];
  const replacement = { ...dog, uuid: 'replacement', health: 20 };
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'stop': return {};
      case 'observe': return { ...player, dimension: 'minecraft:overworld', onGround: true, timeOfDay: slept ? 0 : 14_000 };
      case 'get_entities': return { entities: slept ? [replacement] : [] };
      case 'get_blocks': return { cells: [{ x: bed[0], y: bed[1], z: bed[2], b: 'minecraft:white_bed' }] };
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  const recovered = await replaceFallenMushroom(action, () => assert.fail('Crafting is unnecessary'),
    { dog: dog.uuid, camp: { bed: [70, 64, 0] } }, '',
    { confirmReplacement: () => slept ? replacement.uuid : '' });
  assert.equal(slept, true);
  assert.equal(recovered, replacement);
});

test('replacement recovery follows the camp route from a lower hillside off the quarry stairs', async () => {
  const { replaceFallenMushroom } = await import('./expedition-companion-recovery.mjs');
  const bed = [-20, 60, 57];
  const quarry = [[5, 63, 80]];
  const quarryLanding = [5, 62, 79];
  const replacement = { ...dog, uuid: 'replacement', health: 12, tameable: { ownedByPlayer: true } };
  let here = [6, 60, 82];
  let slept = false;
  let moves = 0;
  const observation = ([x, y, z]) => ({
    ...player, position: { x: x + 0.5, y, z: z + 0.5 }, inWorld: true,
    dimension: 'minecraft:overworld', onGround: true, food: 20, timeOfDay: slept ? 0 : moves ? 14_000 : 10_320,
  });
  const trace = [bed, [-9, 60, 65], [4, 60, 76], here]
    .map(pos => JSON.stringify({ action: 'observe', observation: observation(pos) })).join('\n') + '\n';
  const action = async (name, args) => {
    switch (name) {
      case 'stop': case 'look': return {};
      case 'observe': return observation(here);
      case 'get_entities': return { entities: slept ? [replacement] : [] };
      case 'get_blocks': {
        const [x, , z] = args.center;
        const [width, , depth] = args.size;
        return { cells: Array.from({ length: width * depth }, (_, index) => ({
          x: x - Math.floor(width / 2) + index % width, y: 59,
          z: z - Math.floor(depth / 2) + Math.floor(index / width), b: 'minecraft:grass_block',
        })) };
      }
      case 'go_to':
        assert.notDeepEqual(args.pos, quarry[0], 'The ledge is outside the recorded quarry stairs');
        here = args.pos;
        moves++;
        return { arrived: true };
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      case 'get_inventory': return { slots: [{ id: 'mushroom_yorkie:field_guide', count: 1 }] };
      default: assert.fail(name);
    }
  };
  const recovered = await replaceFallenMushroom(action, () => assert.fail('Crafting is unnecessary'),
    { dog: dog.uuid, camp: { bed }, quarry, quarryLanding }, trace);
  assert.equal(recovered, replacement);
  assert.ok(moves > 0 && slept);
});

test('a close creeper with no dry exit never cancels the ongoing escape recorded in VWVYJb', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const creeper = { ...spider, type: 'minecraft:creeper', pos: [1.99, 64, 0], distance: 1.99 };
  const closeDog = { ...dog, pos: [2, 64, 0] };
  const tracked = [];
  const action = async name => {
    if (name === 'get_entities') return { entities: [closeDog, creeper] };
    if (name === 'get_blocks') return { cells: [] };
    tracked.push(name);
    return {};
  };
  for (const moveTicksLeft of [21, 18, 15, 11]) {
    assert.equal(await defendCompanion(action, { ...player, agent: { moveTicksLeft } }, dog.uuid), true);
  }
  assert.deepEqual(tracked, []);
});

test('the dry riverbank turn in wV8kYa is usable before the creeper closes in', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const owner = { ...player, onGround: true, position: { x: 50.55924151690007, y: 63, z: 189.50003394849256 } };
  const cells = [
    ...[[49, 188], [50, 188], [51, 188], [52, 188], [49, 189], [50, 189]]
      .map(([x, z]) => ({ x, y: 62, z, b: 'minecraft:grass_block' })),
    ...[[51, 189], [52, 189], [49, 190], [50, 190], [51, 190], [52, 190]]
      .map(([x, z]) => ({ x, y: 62, z, b: 'minecraft:water' })),
    { x: 49, y: 63, z: 188, b: 'minecraft:short_grass' },
  ];
  for (const { creeperPos, creeperGap, dogPos, dogGap, expectedMoves } of [
    { creeperPos: [44.59, 64, 186.59], creeperGap: 6.72, dogPos: [49.71, 63, 189.31], dogGap: 0.87,
      expectedMoves: [[50, 63, 188]] },
    { creeperPos: [45.95, 64, 187.95], creeperGap: 4.96, dogPos: [49.95, 63, 189.47], dogGap: 0.61,
      expectedMoves: [] },
  ]) {
    const creeper = { ...spider, id: 133, type: 'minecraft:creeper', pos: creeperPos, distance: creeperGap };
    const original = { ...dog, pos: dogPos, distance: dogGap, health: 12, recentlyHurt: false };
    const moves = [];
    const action = async (name, args) => {
      if (name === 'get_entities') return { entities: [original, creeper] };
      if (name === 'get_blocks') return { cells, origin: args.center.map((axis, i) => axis - Math.floor(args.size[i] / 2)),
        size: args.size, stats: { unloadedChunks: 0 } };
      assert.equal(name, 'go_to');
      moves.push(args.pos);
      return { arrived: true };
    };
    assert.equal(await defendCompanion(action, owner, original.uuid), Boolean(expectedMoves.length));
    assert.deepEqual(moves, expectedMoves);
  }
});

test('three missing normal retreat steps escalate to a surveyed emergency sprint', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const creeper = { ...spider, type: 'minecraft:creeper', pos: [5, 64, 0.5], distance: 4.5 };
  const owner = { ...player, onGround: true, position: { x: 0.5, y: 64, z: 0.5 } };
  const steps = [{ x: 0, y: 63, z: 0, b: 'minecraft:dirt' }, { x: -1, y: 61, z: 0, b: 'minecraft:stone' }];
  const attempts = [];
  const events = [];
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [dog, creeper] };
    if (name === 'get_blocks') return { cells: steps };
    assert.equal(name, 'move');
    attempts.push(args);
    return { completed: true, player: { position: [-0.5, 62, 0.5] } };
  };
  const report = (name, row) => events.push([name, row.failures]);
  assert.equal(await defendCompanion(action, owner, dog.uuid, report), false);
  assert.equal(await defendCompanion(action, owner, dog.uuid, report), false);
  assert.equal(await defendCompanion(action, owner, dog.uuid, report), true);
  assert.deepEqual(events, [['companion_retreat', 1], ['companion_retreat', 2]]);
  assert.deepEqual(attempts, [{ yaw: 90, forward: true, sprint: true, ticks: 6 }]);
});

test('VX6oD4: knock back a close creeper only if the native escape has not started', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const creeper = { ...spider, type: 'minecraft:creeper', pos: [2, 64, 0], distance: 2 };
  const calls = [];
  let moveTicksLeft = 22;
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [dog, creeper] };
    if (name === 'get_blocks') return { cells: [] };
    if (name === 'get_inventory') return { selectedSlot: 0, slots: [{ slot: 0, id: 'minecraft:iron_sword' }] };
    if (name === 'observe') return { ...player, agent: { moveTicksLeft } };
    calls.push([name, args.entityId]);
    return { attackStrength: 1 };
  };
  assert.equal(await defendCompanion(action, { ...player, onGround: true }, dog.uuid), true);
  assert.deepEqual(calls, []);
  moveTicksLeft = 0;
  assert.equal(await defendCompanion(action, { ...player, onGround: true }, dog.uuid), true);
  assert.deepEqual(calls, [['look', creeper.id], ['attack_entity', creeper.id]]);
});

test('holding a block never pushes the pickaxe off the hotbar', async () => {
  const { hold } = await import('./expedition-home.mjs');
  const slots = [{ slot: 0, id: 'minecraft:ender_eye' }, { slot: 1, id: 'minecraft:iron_pickaxe' },
    { slot: 10, id: 'minecraft:cobblestone', count: 2 }];
  const swaps = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') return { selectedSlot: 1, slots };
    if (name === 'get_container') return { slots: [{ section: 'player', invSlot: 10, slot: 10 }] };
    if (name === 'click_slot') { swaps.push(args.hotbar); return {}; }
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:cobblestone' } };
    throw new Error(name);
  };
  assert.equal(await hold(action, 'minecraft:cobblestone'), true);
  assert.deepEqual(swaps, [2]);
});

test('zzrWbH: draw the axe over the wooden pick and keep the stone pick ready for the quarry', async () => {
  const { selectBreakingTool } = await import('./expedition-home.mjs');
  const slots = ['torch', 'furnace', 'black_wool', 'dirt', 'cooked_mutton', 'wooden_sword',
    'wooden_pickaxe', 'stick', 'stone_pickaxe'].map((item, slot) => ({ slot, id: `minecraft:${item}` }));
  Object.assign(slots[6], { damage: 11, maxDamage: 59 });
  Object.assign(slots[8], { damage: 4, maxDamage: 131 });
  slots.push({ slot: 33, id: 'minecraft:wooden_axe', damage: 0, maxDamage: 59 });
  const at = slot => slots.find(entry => entry.slot === slot);
  let selectedSlot = 8;
  const swaps = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots, selectedSlot, mainHand: at(selectedSlot) };
    if (name === 'get_container') return { slots: [{ section: 'player', invSlot: 33, slot: 33 }] };
    if (name === 'click_slot') {
      swaps.push(args);
      const packed = at(args.slot);
      at(args.hotbar).slot = args.slot;
      packed.slot = args.hotbar;
      return {};
    }
    if (name === 'select_slot') {
      selectedSlot = args.slot;
      return { mainHand: at(selectedSlot) };
    }
    assert.fail(name);
  };
  assert.equal(await selectBreakingTool(action, 'minecraft:oak_log'), true);
  assert.equal(await selectBreakingTool(action, 'minecraft:stone'), true);
  assert.deepEqual(swaps, [{ slot: 33, action: 'swap', hotbar: 6 }]);
  assert.equal(selectedSlot, 8);
});

test('drawing the shovel leaves a weapon ready for a zombie behind the gravel (G5VuR0)', async () => {
  const { hold } = await import('./expedition-home.mjs');
  const slots = ['torch', 'iron_sword', 'shield', 'water_bucket', 'cobblestone', 'stick', 'oak_boat', 'coal', 'iron_pickaxe']
    .map((item, slot) => ({ slot, id: `minecraft:${item}`, count: 1 }));
  const shovel = { slot: 13, id: 'minecraft:iron_shovel', count: 1 };
  const action = async (name, args) => {
    if (name === 'get_inventory') return { selectedSlot: 1, slots: [...slots, shovel] };
    if (name === 'get_container') return { slots: [{ section: 'player', invSlot: 13, slot: 13 }] };
    if (name === 'click_slot') {
      assert.equal(args.action, 'swap');
      assert.equal(args.slot, 13);
      slots[args.hotbar] = { ...shovel, slot: args.hotbar };
      return {};
    }
    if (name === 'select_slot') return { mainHand: slots[args.slot] };
    throw new Error(name);
  };
  assert.equal(await hold(action, shovel.id), true);
  assert.equal(slots[1].id, 'minecraft:iron_sword');
  assert.equal(slots[2].id, 'minecraft:shield');
  assert.equal(slots[8].id, 'minecraft:iron_pickaxe');
});

test('defendCompanion steps into melee reach and strikes when crosshair misses a zombie at 3.8 blocks (#501)', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  let zombieDist = 3.8;
  const zombie = () => ({
    id: 77, type: 'minecraft:zombie', hostile: true, health: 20,
    pos: [zombieDist, 64, 0], distance: zombieDist,
  });
  const nearbyDog = { ...dog, pos: [zombieDist + 1.5, 64, 0], distance: zombieDist + 1.5 };
  const approached = [];
  const attacks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [nearbyDog, zombie()] };
      case 'stop': return { stopped: true };
      case 'get_inventory': return { selectedSlot: 0, slots: [{ slot: 0, id: 'minecraft:iron_sword', count: 1 }] };
      case 'look': return { looked: true };
      case 'observe':
        return {
          inWorld: true, onGround: true, health: 20, attackStrength: 1,
          position: { x: 0, y: 64, z: 0 },
          crosshair: zombieDist <= 3 ? { type: 'entity', id: 77 } : { type: 'miss' },
        };
      case 'go_to':
        approached.push(args);
        if (args.entityId === 77) zombieDist = 2.3;
        return { arrived: true, position: [1.5, 64, 0] };
      case 'attack_entity':
        attacks.push(args.entityId);
        return { attacked: true };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await defendCompanion(action, { ...player, onGround: true }, dog.uuid), true);
  assert.ok(approached.length >= 1, 'Expected defendCompanion to close the gap instead of freezing');
  assert.deepEqual(attacks, [77]);
});

test('FCBgFZ: after switching from food to a sword, finish the swing while the attacker stays in sight', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const piglin = { ...spider, type: 'minecraft:piglin', id: 232, distance: 1.7, pos: [1.7, 64, 0] };
  for (const secondTarget of [piglin.id, dog.id]) {
    const strikes = [];
    let checks = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [dog, piglin] };
        case 'get_inventory': return { slots: [{ slot: 3, id: 'minecraft:iron_sword' }], selectedSlot: 8 };
        case 'select_slot': assert.equal(args.slot, 3); return {};
        case 'stop':
        case 'look': return {};
        case 'observe':
          return { ...player, attackStrength: [.28, .52, .76, 1][checks],
            crosshair: { type: 'entity', id: checks++ ? secondTarget : piglin.id } };
        case 'attack_entity': strikes.push([args.entityId, checks]); return {};
        default: assert.fail(name);
      }
    };
    assert.ok(await defendCompanion(action, player, dog.uuid));
    assert.deepEqual(strikes, secondTarget === dog.id ? [] : [[piglin.id, 4]]);
    assert.equal(checks, secondTarget === dog.id ? 2 : 4);
  }
});

test('XitRvv: keep defending an injured dog while charged hits land and the same attacker stays in reach', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const archer = { ...spider, type: 'minecraft:skeleton', id: 210, pos: [0.7, 64, 0], distance: 0.7, health: 19 };
  for (const stop of ['defeated', 'blocked', 'dog', 'owner hurt']) {
    const hits = [];
    let recharging = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [dog, archer] };
        case 'get_inventory': return { slots: [{ slot: 3, id: 'minecraft:iron_sword' }], selectedSlot: 3 };
        case 'stop':
        case 'look': return {};
        case 'observe': {
          const hp = stop === 'blocked' ? 19 : 19 - 7 * hits.length;
          const attackStrength = recharging ? 0.12 : 1;
          recharging = false;
          return { ...player, attackStrength, threats: [{ ...archer, health: hp }],
            health: hits.length && stop === 'owner hurt' ? 5 : 19,
            crosshair: { type: 'entity', id: hits.length && stop === 'dog' ? dog.id : archer.id } };
        }
        case 'attack_entity':
          assert.equal(args.entityId, archer.id);
          assert.ok(!recharging && hits.length < 3);
          hits.push(args.entityId);
          recharging = true;
          return { targetAlive: hits.length < 3 };
        default: assert.fail(name);
      }
    };
    assert.equal(await defendCompanion(action, player, dog.uuid), true);
    assert.equal(hits.length, stop === 'defeated' ? 3 : 1, stop);
  }
});

for (const [trial, type, pos] of [
  ['BPNjmW', 'minecraft:skeleton', [4.8, 64, 0]],
  ['Zz7NwE', 'minecraft:piglin', [6.2, 67, -1.9]],
]) test(`${trial}: take a clear bow shot at a distant ${type} threatening Mushroom`, async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const attacker = { ...spider, id: 176, type, distance: Math.hypot(pos[0], pos[1] - 64, pos[2]), pos };
  const owner = { ...player, health: 16, threats: [{ ...attacker, lineOfSight: true }] };
  const mushroom = { ...dog, pos: [1.49, 65, 0.58], health: 9.2, recentlyHurt: false };
  const bow = { id: 'minecraft:bow', slot: 5, count: 1 };
  for (const condition of ['clear', 'blocked', 'empty']) {
    const work = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [mushroom, attacker] };
        case 'stop': return {};
        case 'get_inventory': return { slots: condition === 'empty' ? [bow]
          : [bow, { id: 'minecraft:arrow', count: 62, slot: 6 }] };
        case 'select_slot': return { mainHand: bow };
        case 'can_reach':
          assert.equal(args.entityId, attacker.id);
          assert.equal(args.operation, 'projectile');
          return condition === 'clear' ? { ok: true, status: 'ok', aim: { yaw: -90, pitch: 0 } }
            : { ok: false, status: 'blocked' };
        case 'look': return {};
        case 'use_item':
        case 'go_to':
          work.push([name, args.entityId]);
          return { completed: true, arrived: false };
        default: assert.fail(name);
      }
    };
    assert.equal(await defendCompanion(action, owner, dog.uuid), true);
    assert.deepEqual(work, [[condition === 'clear' ? 'use_item' : 'go_to', attacker.id]]);
  }
});

test('3X5rWm: use the drawn sword when one short rush will get us between Mushroom and a melee attacker', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const sword = { slot: 3, id: 'minecraft:iron_sword', count: 1 };
  const mushroom = { ...dog, pos: [16.57, 48.88, -3.13], distance: 2.89, health: 10.6, recentlyHurt: false };
  const piglin = { ...spider, id: 162, type: 'minecraft:piglin', pos: [15.49, 49.02, -5.04],
    distance: 4.57, health: 16, recentlyHurt: true };
  const owner = { ...player, health: 16.2, position: { x: 15.43, y: 48.875, z: -0.47 },
    mainHand: sword, threats: [{ ...piglin, lineOfSight: true }] };
  const steps = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [mushroom, steps.length ? { ...piglin, distance: 2.3 } : piglin] };
      case 'stop': return {};
      case 'get_inventory': return { selectedSlot: 3, slots: [sword, { id: 'minecraft:bow', slot: 5 },
        { id: 'minecraft:arrow', slot: 6, count: 63 }] };
      case 'go_to': steps.push([name, args.entityId]); return { arrived: true, position: [15.45, 49, -2.74] };
      case 'look': return {};
      case 'observe': return { ...owner, crosshair: { type: 'entity', id: piglin.id } };
      case 'attack_entity': steps.push([name, args.entityId]); return { targetAlive: false };
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, owner, dog.uuid), true);
  assert.deepEqual(steps, [['go_to', piglin.id], ['attack_entity', piglin.id]]);
});

test('OWuBGX: draw the sword before approaching a pursuer after a blocked bow shot', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const mushroom = { ...dog, pos: [18.72, 48, -6.55], distance: 4.92, health: 3.6, recentlyHurt: true };
  const piglin = { ...spider, id: 134, type: 'minecraft:piglin', pos: [19.24, 48.19, -7.6], distance: 5.86, health: 15 };
  const sword = { slot: 3, id: 'minecraft:iron_sword', count: 1 };
  const bow = { slot: 5, id: 'minecraft:bow', count: 1 };
  const inventory = [sword, bow, { slot: 6, id: 'minecraft:arrow', count: 14 }];
  const owner = { ...player, health: 20, onGround: true, mainHand: sword,
    position: { x: 19.46, y: 46.875, z: -1.88 }, threats: [{ ...piglin, lineOfSight: true }] };
  let selected = sword;
  let approached = false;
  let swung = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [mushroom, approached ? { ...piglin, distance: 2.3 } : piglin] };
      case 'stop': return {};
      case 'get_inventory': return { selectedSlot: selected.slot, slots: inventory };
      case 'select_slot': selected = inventory.find(item => item.slot === args.slot); return { mainHand: selected };
      case 'can_reach': return { ok: false, status: 'blocked', blockedAt: [19, 48, -5] };
      case 'go_to':
        assert.equal(args.entityId, piglin.id);
        assert.equal(selected.id, sword.id, 'The melee approach must begin holding the sword');
        approached = true;
        return { arrived: true, position: [19.2, 48, -5.3] };
      case 'look': return {};
      case 'observe': return { ...owner, crosshair: { type: 'entity', id: piglin.id } };
      case 'attack_entity': swung = args.entityId === piglin.id; return { targetAlive: false };
      default: assert.fail(name);
    }
  };
  assert.equal(await defendCompanion(action, owner, dog.uuid), true);
  assert.equal(swung, true);
});

test('JabcEy: wait for footing after knockback before chasing an attacker past sword reach', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const owner = { ...player, health: 7.2, position: { x: 11, y: 45.5, z: -23.7 }, onGround: false, inWater: false };
  const mushroom = { ...dog, health: 9.2, recentlyHurt: false, pos: [9.43, 42.65, -26.37], distance: 4.4 };
  const attacker = { ...spider, type: 'minecraft:hoglin', pos: [9.27, 43.16, -25.34], distance: 3.56, health: 16.7 };
  const interrupt = new Error('intercepting');
  const action = async name => {
    if (name === 'get_entities') return { entities: [mushroom, attacker] };
    if (name === 'stop') throw interrupt;
    assert.fail(name);
  };
  assert.equal(await defendCompanion(action, owner, dog.uuid), false);
  for (const change of [{ onGround: true }, { inWater: true }]) {
    await assert.rejects(defendCompanion(action, { ...owner, ...change }, dog.uuid), interrupt);
  }
  attacker.distance = 2.5;
  await assert.rejects(defendCompanion(action, owner, dog.uuid), interrupt);
});

test('SAVt7z: face the visible threat within reach of both of us before it lands a hit', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const healthy = { ...dog, pos: [10.57, 50, -4.44], distance: 0.96, health: 12, recentlyHurt: false };
  const piglin = { id: 201, type: 'minecraft:piglin', pos: [11.81, 47.02, -5.3],
    distance: 3.72, health: 16, hostile: true, recentlyHurt: false };
  for (const [mob, companion, visible, intervene] of [
    [piglin, healthy, true, true],
    [{ ...piglin, type: 'minecraft:wither_skeleton' }, healthy, true, true],
    [piglin, healthy, false, false],
    [piglin, { ...healthy, pos: [6, 50, -4.44], distance: 4.6 }, true, false],
    [{ ...piglin, type: 'minecraft:zombified_piglin' }, healthy, true, false],
    [{ ...piglin, type: 'minecraft:enderman' }, healthy, true, false],
  ]) {
    const owner = { ...player, position: { x: 10.5, y: 50, z: -3.5 },
      threats: [{ id: mob.id, type: mob.type, distance: mob.distance, lineOfSight: visible }] };
    const hits = [];
    const action = async (name, args) => {
      if (name === 'get_entities') return { entities: [companion, mob] };
      if (name === 'stop' || name === 'look') return {};
      if (name === 'get_inventory') return { selectedSlot: 3, slots: [{ id: 'minecraft:iron_sword', slot: 3 }] };
      if (name === 'observe') return { ...owner, crosshair: { id: mob.id } };
      if (name === 'attack_entity') return hits.push(args.entityId);
      assert.fail(name);
    };
    assert.equal(await defendCompanion(action, owner, dog.uuid), intervene);
    assert.deepEqual(hits, intervene ? [201] : []);
  }
});

test('ZqUUme: guard against a second rush before chasing a knocked-back attacker', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const companion = { ...dog, health: 9.2, recentlyHurt: false, distance: 4, pos: [19.52, 47, -11.6] };
  const hoglin = { ...spider, id: 192, type: 'minecraft:hoglin', distance: 3.44, health: 19, pos: [18.99, 47.14, -11.47] };
  const piglin = { ...spider, id: 190, type: 'minecraft:piglin', distance: 4.28, health: 16, pos: [17.14, 45, -13.51] };
  const sword = { id: 'minecraft:iron_sword', slot: 3 };
  const shield = { id: 'minecraft:shield', slot: 2, maxDamage: 336, damage: 0 };
  for (const visible of [true, false]) {
    const owner = { ...player, onGround: true, health: 14.17, position: { x: 15.73, y: 48, z: -10.8 },
      mainHand: sword, crosshair: { type: 'miss' }, threats: [
        { ...hoglin, distance: 3.7, lineOfSight: true }, { ...piglin, distance: 3.8, lineOfSight: visible },
      ] };
    let selectedSlot = sword.slot;
    const decisions = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [companion, hoglin, piglin] };
        case 'get_inventory': return { selectedSlot, slots: [sword, shield] };
        case 'select_slot': selectedSlot = args.slot; return {};
        case 'observe': return owner;
        case 'stop': case 'look': return {};
        case 'use_item':
          assert.equal(selectedSlot, shield.slot);
          decisions.push(['guard', args.ticks]);
          return { completed: true };
        case 'go_to':
          decisions.push(['approach', args.entityId]);
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await defendCompanion(action, owner, companion.uuid), true);
    assert.deepEqual(decisions, [visible ? ['guard', 12] : ['approach', hoglin.id]]);
  }
});

test('Nn6oq4: block a visible attacker in reach when the blade points at the floor', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const companion = { ...dog, pos: [24.89, 44, -10.42], distance: 3.15, health: 3.6, recentlyHurt: false };
  const piglin = { ...spider, id: 219, type: 'minecraft:piglin', pos: [23.51, 44, -13.83], health: 7.74, distance: 2.18 };
  const sword = { id: 'minecraft:iron_sword', slot: 3 };
  const shield = { id: 'minecraft:shield', slot: 2, maxDamage: 336, damage: 0 };
  for (const clear of [false, true]) {
    const owner = { ...player, health: 8.2, onGround: true, position: { x: 22, y: 45, z: -12.3 }, mainHand: sword,
      threats: [{ id: piglin.id, distance: 2.6, lineOfSight: true }],
      crosshair: clear ? { type: 'entity', id: piglin.id }
        : { type: 'block', block: 'minecraft:soul_soil', pos: [23, 43, -14] } };
    let selectedSlot = sword.slot;
    const decisions = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [companion, piglin] };
        case 'get_inventory': return { selectedSlot, slots: [sword, shield] };
        case 'select_slot': selectedSlot = args.slot; return {};
        case 'observe': return owner;
        case 'stop': return {};
        case 'look': assert.equal(args.entityId, piglin.id); return {};
        case 'use_item': decisions.push([name, selectedSlot, args.ticks]); return { completed: true };
        case 'attack_entity': decisions.push([name, selectedSlot, args.entityId]); return { targetAlive: false };
        default: assert.fail(name);
      }
    };
    assert.equal(await defendCompanion(action, owner, companion.uuid), true);
    assert.deepEqual(decisions, [clear ? ['attack_entity', sword.slot, piglin.id] : ['use_item', shield.slot, 12]]);
  }
});

test('v2RZRa: block the reply to an obstructed shot instead of leaving cover for an unhurt dog', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const attacker = { ...spider, id: 145, type: 'minecraft:skeleton', distance: 5.71,
    pos: [34.26, 40.76, -8.43], health: 10, recentlyHurt: true };
  const bow = { slot: 5, id: 'minecraft:bow', count: 1 };
  const shield = { slot: 2, id: 'minecraft:shield', count: 1, damage: 0, maxDamage: 336 };
  const owner = { ...player, onGround: true, health: 14, mainHand: bow, position: { x: 29.5, y: 40, z: -11.5 },
    threats: [{ ...attacker, lineOfSight: true }] };
  for (const injured of [false, true]) {
    const companion = { ...dog, pos: [32.55, 39.88, -10.24], distance: 3.3,
      health: injured ? 8 : 12, recentlyHurt: injured };
    let selectedSlot = bow.slot;
    const decisions = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [companion, attacker] };
        case 'get_inventory': return { selectedSlot, slots: [bow, shield, { slot: 6, id: 'minecraft:arrow', count: 12 }] };
        case 'select_slot': selectedSlot = args.slot; return { mainHand: selectedSlot === bow.slot ? bow : shield };
        case 'look': case 'stop': return {};
        case 'can_reach': return { ok: true, status: 'ok', aim: { yaw: -55, pitch: 3 } };
        case 'use_item':
          if (selectedSlot === bow.slot) return { status: 'blocked', blockedAt: [31, 40, -10] };
          assert.equal(selectedSlot, shield.slot);
          decisions.push('guard');
          return { completed: true };
        case 'go_to': decisions.push('approach'); return { arrived: false };
        default: assert.fail(name);
      }
    };
    assert.equal(await defendCompanion(action, owner, companion.uuid), true);
    assert.deepEqual(decisions, [injured ? 'approach' : 'guard']);
  }
});

test('ebUKsN: after taking a hit during a rescue shot, block the reply before drawing again', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const attacker = { ...spider, id: 155, type: 'minecraft:piglin', distance: 7.26, pos: [7.7, 41, -17] };
  const owner = { ...player, health: 19.53, position: { x: 5.9, y: 42, z: -10 },
    threats: [{ ...attacker, lineOfSight: true }] };
  const bow = { slot: 5, id: 'minecraft:bow', count: 1 };
  const shield = { slot: 2, id: 'minecraft:shield', count: 1, damage: 7, maxDamage: 336 };
  for (const [health, gap, guard] of [[16, 5.7, true], [19.53, 5.7, false], [16, 2, false]]) {
    const companion = { ...dog, health: 9.65, recentlyHurt: false, pos: [7.7, 41, -17 + gap] };
    const uses = [];
    let selectedSlot = bow.slot;
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [companion, attacker] };
        case 'get_inventory': return { selectedSlot, slots: [bow, shield, { slot: 6, id: 'minecraft:arrow', count: 12 }] };
        case 'select_slot': selectedSlot = args.slot; return { mainHand: selectedSlot === bow.slot ? bow : shield };
        case 'stop': return {};
        case 'can_reach': return { ok: true, status: 'ok', aim: { yaw: -165, pitch: 11 } };
        case 'look':
          if (selectedSlot === shield.slot) assert.equal(args.entityId, attacker.id);
          return {};
        case 'use_item':
          uses.push([selectedSlot, args.ticks]);
          return { completed: true, health };
        default: assert.fail(name);
      }
    };
    assert.equal(await defendCompanion(action, owner, companion.uuid), true);
    assert.deepEqual(uses, guard ? [[5, 24], [2, 40]] : [[5, 24]]);
  }
});

test('s5QWpz: meet a visible rush before drawing a bow at a more distant threat to Mushroom', async () => {
  const { defendCompanion } = await import('./expedition-companion.mjs');
  const companion = { ...dog, pos: [14.44, 46, -11.21], distance: 6.8, health: 6.4, recentlyHurt: false };
  const attacker = { ...spider, id: 127, type: 'minecraft:piglin', distance: 4.7, pos: [16.05, 48, -8.29] };
  const rush = { ...attacker, id: 128, distance: 4.1, pos: [19.51, 47.86, -12.37] };
  const bow = { slot: 5, id: 'minecraft:bow', count: 1 };
  const sword = { slot: 3, id: 'minecraft:iron_sword', count: 1 };
  for (const visible of [true, false]) {
    const owner = { ...player, mainHand: sword, health: 16.6, position: { x: 20.6, y: 47, z: -8.5 },
      threats: [{ ...attacker, lineOfSight: true }, { ...rush, lineOfSight: visible }] };
    let selectedSlot = sword.slot;
    const hits = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [companion, attacker, rush] };
        case 'get_inventory': return { selectedSlot, slots: [bow, sword, { slot: 6, id: 'minecraft:arrow', count: 12 }] };
        case 'select_slot': selectedSlot = args.slot; return { mainHand: selectedSlot === bow.slot ? bow : sword };
        case 'stop': return {};
        case 'can_reach': return { ok: true, status: 'ok', aim: { yaw: 90, pitch: 0 } };
        case 'look':
          if (visible) assert.equal(args.entityId, rush.id);
          return {};
        case 'observe': return { ...owner, crosshair: { id: rush.id } };
        case 'attack_entity': hits.push([selectedSlot, args.entityId]); return { targetAlive: false };
        case 'use_item': hits.push([selectedSlot, args.entityId]); return { completed: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await defendCompanion(action, owner, companion.uuid), true);
    assert.deepEqual(hits, [visible ? [sword.slot, rush.id] : [bow.slot, attacker.id]]);
  }
});
