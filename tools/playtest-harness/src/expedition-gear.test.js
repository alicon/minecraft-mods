const assert = require('node:assert/strict');
const test = require('node:test');

const mat = 'mushroom_yorkie:camp_mat';
const stock = (...items) => ({ slots: items.map(([id, count]) => ({ id, count })) });

test('a close zombified piglin or a ranged threat still blocks a camp interaction', async () => {
  const { safeInteractionFooting } = await import('./expedition-gear.mjs');
  const player = { inWorld: true, onGround: true, health: 20 };
  assert.equal(safeInteractionFooting({
    ...player, threats: [{ type: 'minecraft:zombified_piglin', distance: 4 }],
  }), false);
  assert.equal(safeInteractionFooting({
    ...player, threats: [{ type: 'minecraft:blaze', distance: 6.3 }],
  }), false);
});

test('a stationary stay command uses cover from the piglins in the fortress replay', async () => {
  const { useEmptyHandOnCompanion } = await import('./expedition-gear.mjs');
  const position = { x: -2.512, y: 68, z: 17.5 };
  const dog = { id: 61, uuid: 'original', distance: 3.3, health: 12, pos: [-1.67, 68, 20.7] };
  for (const [lineOfSight, distance, exposeWhileAiming, allowed] of [
    [false, 6, false, true],
    [true, 6, false, false],
    [undefined, 6, false, false],
    [false, 3.8, false, false],
    [false, 6, true, false],
  ]) {
    let aimed = false;
    let clicks = 0;
    const action = async (name, args) => {
      if (name === 'observe') return {
        inWorld: true, onGround: true, health: 20, position,
        crosshair: aimed ? { id: dog.id } : {},
        threats: [
          { id: 118, type: 'minecraft:piglin', distance, lineOfSight: aimed && exposeWhileAiming ? true : lineOfSight },
          { id: 119, type: 'minecraft:piglin', distance: 6.6, lineOfSight: false },
        ],
      };
      if (name === 'get_inventory') return { slots: [], selectedSlot: 0 };
      if (name === 'select_slot') return { mainHand: null };
      if (name === 'get_entities') return { entities: [dog] };
      if (name === 'look') {
        assert.equal(args.entityId, dog.id);
        aimed = true;
        return {};
      }
      if (name === 'interact_entity') {
        assert.equal(args.entityId, dog.id);
        clicks++;
        return { success: true };
      }
      assert.fail(name);
    };
    assert.equal(await useEmptyHandOnCompanion(action, dog.uuid, { inPlace: true }), allowed);
    assert.equal(clicks, Number(allowed));
  }
});

test('Qpcpy2: recall a seated Mushroom at hand before the pillager closes in', async () => {
  const { useEmptyHandOnCompanion } = await import('./expedition-gear.mjs');
  for (const closeOnAim of [false, true]) {
    const dog = { id: 337, uuid: 'original', distance: 1.42, health: 12, sitting: true, sleeping: false };
    let aimed = false;
    let clicks = 0;
    const action = async (name, args) => {
      if (name === 'observe') return {
        inWorld: true, onGround: true, health: 20, crosshair: aimed ? { id: dog.id } : { type: 'miss' },
        threats: [{ type: 'minecraft:pillager', lineOfSight: true, distance: aimed && closeOnAim ? 7.6 : 10.5 }],
      };
      if (name === 'get_inventory') return { slots: [{ slot: 3, id: 'minecraft:mutton', count: 6 }], selectedSlot: 0 };
      if (name === 'get_entities') return { entities: [{ ...dog }] };
      if (name === 'look') {
        assert.equal(args.entityId, dog.id);
        assert.ok(args.fastAim);
        aimed = true;
        return {};
      }
      if (name === 'interact_entity') {
        assert.equal(args.entityId, dog.id);
        clicks++;
        dog.sitting = false;
        return { success: true };
      }
      assert.fail('No approach or treat needed when Mushroom is at hand: ' + name);
    };
    assert.equal(await useEmptyHandOnCompanion(action, dog.uuid, { confirmSitChange: true }), !closeOnAim);
    assert.equal(clicks, Number(!closeOnAim));
  }
});

test('a confirmed follow cue uses cover when the original dog is already within reach', async () => {
  const { useEmptyHandOnCompanion } = await import('./expedition-gear.mjs');
  for (const [distance, exposedOnAim, expected] of [[1.39, false, true], [4.5, false, false], [1.39, true, false]]) {
    const dog = { id: 143, uuid: 'original', distance, health: 12, sitting: true, sleeping: false };
    let aimed = false;
    let clicks = 0;
    const action = async (name, args) => {
      if (name === 'observe') return {
        inWorld: true, onGround: true, health: 20,
        position: { x: -767.493, y: 73, z: 224.5 },
        crosshair: aimed ? { id: dog.id } : { type: 'miss' },
        threats: [{ id: 252, type: 'minecraft:pillager', distance: 7.3, lineOfSight: aimed && exposedOnAim }],
      };
      if (name === 'get_inventory') return { slots: [{ slot: 3, id: 'minecraft:mutton', count: 6 }], selectedSlot: 0 };
      if (name === 'get_entities') return { entities: [{ ...dog }] };
      if (name === 'look') {
        assert.equal(args.entityId, dog.id);
        aimed = true;
        return {};
      }
      if (name === 'interact_entity') {
        assert.equal(args.entityId, dog.id);
        clicks++;
        dog.sitting = false;
        return { success: true };
      }
      assert.fail(name);
    };
    assert.equal(await useEmptyHandOnCompanion(action, dog.uuid, { confirmSitChange: true }), expected);
    assert.equal(clicks, Number(expected));
  }
});

test('a carried mat is placed on a supported indoor tile within reach', async () => {
  const { prepareShelteredCampMat } = await import('./expedition-gear.mjs');
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 } };
  const cells = [0, 1, 2, 3].map(x => ({ x, y: 63, z: 0, b: 'minecraft:cobblestone' }));
  for (const x of [0, 1]) cells.push({ x, y: 66, z: 0, b: 'minecraft:oak_planks' });
  for (const y of [64, 65]) cells.push({ x: 2, y, z: 0, b: 'minecraft:oak_door' });
  const placed = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { slots: [{ id: mat, count: 1, slot: 0 },
        { id: 'mushroom_yorkie:field_guide', count: 1, slot: 1 }] };
      case 'select_slot': return { mainHand: { id: mat } };
      case 'place_block': placed.push(args.pos); return { blockAtPos: mat };
      default: assert.fail(name);
    }
  };
  const shelter = { door: [2, 64, 0], entrance: [3, 64, 0] };
  assert.deepEqual(await prepareShelteredCampMat(action, () => assert.fail('Mat already carried'), player, cells, shelter),
    [1, 64, 0]);
  assert.deepEqual(placed, [[1, 64, 0]]);
});

test('the player packs one bed from earned wool before leaving camp, then keeps it on repeat', async () => {
  const { packFieldBed } = await import('./expedition-gear.mjs');
  const table = [1, 64, 0];
  const bed = [0, 64, 1];
  const supplies = stock(['minecraft:white_wool', 3], ['minecraft:oak_planks', 3]);
  const made = [];
  let safe = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return supplies;
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20,
        food: 18, timeOfDay: 1_000, position: { x: 0.5, y: 64, z: 0.5 }, crosshair: { pos: table },
        threats: safe ? [] : [{ type: 'minecraft:zombie', distance: 6 }] };
      case 'get_entities':
        assert.ok(safe);
        assert.equal(args.type, 'mushroom_yorkie:mushroom_yorkie');
        return { entities: [{ uuid: 'original', health: 12, distance: 8.38 }] };
      case 'get_blocks': return { cells: [{ x: table[0], y: table[1], z: table[2], b: 'minecraft:crafting_table' }] };
      case 'look': return {};
      case 'interact_block':
        assert.deepEqual(args.pos, table);
        return { screenOpened: 'CraftingScreen' };
      case 'stop': return {};
      default: assert.fail(name);
    }
  };
  const craft = async (item, count) => {
    assert.equal(item, 'minecraft:white_bed');
    assert.equal(count, 1);
    made.push(item);
    supplies.slots = [{ id: item, count }];
  };
  assert.equal(await packFieldBed(action, craft, { bed }, 'original'), undefined);
  safe = true;
  // 7AO9el: Mushroom is too far away for a wool hunt, but the kit is complete.
  supplies.slots[0].count = 2;
  assert.equal(await packFieldBed(action, craft, { bed }, 'original'), undefined);
  supplies.slots[0].count = 3;
  assert.equal(await packFieldBed(action, craft, { bed }, 'original'), 'minecraft:white_bed');
  assert.equal(await packFieldBed(action, craft, { bed }, 'original'), undefined);
  assert.deepEqual(made, ['minecraft:white_bed']);
});

test('ruin nuggets become usable iron at a safe nearby workbench', async () => {
  const { craftLootedIron } = await import('./expedition-gear.mjs');
  const table = [1, 64, 0];
  const supplies = stock(['minecraft:iron_nugget', 9], ['minecraft:iron_nugget', 12], ['minecraft:iron_ingot', 1]);
  const player = { inWorld: true, onGround: true, health: 20, food: 16,
    position: { x: 0.5, y: 64, z: 0.5 }, crosshair: { pos: table }, threats: [{ distance: 5 }] };
  let open = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return supplies;
      case 'observe': return player;
      case 'get_blocks': return { cells: [{ x: 1, y: 64, z: 0, b: 'minecraft:crafting_table' }] };
      case 'look': return {};
      case 'interact_block':
        assert.deepEqual(args.pos, table);
        open = true;
        return { screenOpened: 'CraftingScreen' };
      case 'stop':
        assert.equal(args.closeScreen, true);
        open = false;
        return {};
      default: assert.fail(name);
    }
  };
  const craft = async (item, amount) => {
    assert.ok(open);
    assert.equal(item, 'minecraft:iron_ingot');
    assert.equal(amount, 2);
    supplies.slots = stock(['minecraft:iron_nugget', 3], ['minecraft:iron_ingot', 3]).slots;
  };
  assert.equal(await craftLootedIron(action, craft), 0);
  player.threats = [];
  assert.equal(await craftLootedIron(action, craft), 2);
  assert.equal(open, false);
  assert.equal(await craftLootedIron(action, craft), 0);
});

test('companion gear counts wool across colors and uses ink as a source of black dye', async () => {
  const { COMPANION_WEARABLES: [harness, vest], gearNeeds } = await import('./expedition-gear.mjs');
  const materials = stock(['minecraft:leather', 3], ['minecraft:string', 5],
    ['minecraft:white_wool', 1], ['minecraft:black_wool', 2], ['minecraft:red_wool', 1], ['minecraft:ink_sac', 1]);
  assert.deepEqual(gearNeeds(materials), {
    missing: [harness, vest, mat], leather: 0, string: 0, wool: 0, dye: true, ink: false,
  });
});

test('reattaching with an equipped harness and a packed vest only needs supplies for the mat', async () => {
  const { COMPANION_WEARABLES: [harness, vest], gearNeeds } = await import('./expedition-gear.mjs');
  const inventory = stock([vest, 1], ['minecraft:string', 2], ['minecraft:white_wool', 1], ['minecraft:white_carpet', 5]);
  assert.deepEqual(gearNeeds(inventory, [harness]), {
    missing: [mat], leather: 0, string: 0, wool: 1, dye: false, ink: false,
  });
});

test('gear scavenging rejoins the original Mushroom before walking farther from the shelter', async () => {
  const { prepareCompanionGear } = await import('./expedition-gear.mjs');
  const dogType = 'mushroom_yorkie:mushroom_yorkie';
  const original = { uuid: 'original', id: 48, type: dogType, health: 12, pos: [11.07, 76, 163.21] };
  const nearAnotherDog = { ...original, uuid: 'neighbor', id: 49, distance: 1 };
  const scouting = new Error('The gear search can continue beside the original dog');
  let reunited = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return stock(['minecraft:white_wool', 1], ['minecraft:leather', 1]);
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, timeOfDay: 10_900, position: { x: 35.49, y: 74, z: 174.62 } };
      case 'get_entities':
        if (args.type === dogType) {
          if (args.radius === 128) reunited = true;
          return { entities: reunited ? [nearAnotherDog, { ...original, distance: 4, pos: [33, 74, 174] }]
            : [nearAnotherDog] };
        }
        if (args.radius === 32) {
          assert.ok(reunited, 'Continued gathering gear after losing the original dog');
          throw scouting;
        }
        return { entities: [] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await assert.rejects(prepareCompanionGear(action, () => assert.fail('Crafted before gathering supplies'), original.uuid),
    error => error === scouting);
});

test('gear scavenging releases a saved stay order before leaving with the original dog', async () => {
  const { prepareCompanionGear } = await import('./expedition-gear.mjs');
  const dog = { type: 'mushroom_yorkie:mushroom_yorkie', uuid: 'original', id: 48,
    health: 12, pos: [11.07, 76, 163.21], distance: 2, sleeping: false };
  const scouting = new Error('Reached the gear search with Mushroom standing');
  let crosshair;
  let sitting = true;
  let uses = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return stock(['minecraft:white_wool', 1]);
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, timeOfDay: 2_400, position: { x: 11.5, y: 76, z: 165 }, crosshair };
      case 'get_entities':
        if (args.type === dog.type) return { entities: [
          { ...dog, id: 49, uuid: 'neighbor', distance: 1, sitting: true }, { ...dog, sitting },
        ] };
        assert.equal(sitting, false, 'Scouted for gear while the original dog was still sitting');
        throw scouting;
      case 'select_slot': return {};
      case 'look': crosshair = { id: args.entityId }; return {};
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        uses++;
        sitting = !sitting;
        return { success: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await assert.rejects(prepareCompanionGear(action, () => assert.fail('Crafted before gathering supplies'), dog.uuid),
    error => error === scouting);
  assert.equal(uses, 1);
});

test('an injured Mushroom gets the nearby meal before the gear search resumes', async () => {
  const { prepareCompanionGear } = await import('./expedition-gear.mjs');
  const dog = { type: 'mushroom_yorkie:mushroom_yorkie', uuid: 'original', id: 61,
    health: 6, pos: [308.79, 64, -156.59], distance: 3.73, sitting: false, sleeping: false };
  const meal = 'minecraft:rotten_flesh';
  const drop = { id: 1294, type: 'minecraft:item', pos: [304.13, 64, -161.07],
    distance: 2.82, item: { id: meal, count: 2 } };
  const player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
    health: 20, food: 16, gameTime: 47524, timeOfDay: 21984, threats: [],
    position: { x: 306.56, y: 64, z: -159.48 } };
  const resumed = new Error('Resumed the gear search after feeding Mushroom');
  let portions = 0;
  let pickedUp = false;
  let autoEat = true;
  let mainHand;
  let crosshair;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { mainHand, slots: [
        { id: 'minecraft:white_wool', count: 1, slot: 2 },
        ...(portions ? [{ id: meal, count: portions, slot: 1 }] : []),
      ] };
      case 'observe': return { ...player, crosshair };
      case 'set_reflexes':
        autoEat = args?.autoEat ?? autoEat;
        return { autoEat };
      case 'get_entities':
        if (args.type === dog.type) return { entities: [dog] };
        if (args.radius !== 32) return { entities: [] };
        if (!pickedUp) return { entities: [drop, dog] };
        assert.equal(dog.health, 10);
        assert.equal(autoEat, true);
        throw resumed;
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        assert.equal(autoEat, false);
        pickedUp = true;
        portions = drop.item.count;
        player.position = { x: drop.pos[0], y: drop.pos[1], z: drop.pos[2] };
        dog.distance = 6.46;
        return { arrived: true, position: drop.pos };
      case 'select_slot':
        assert.equal(args.slot, 1);
        assert.equal(autoEat, false);
        mainHand = { id: meal };
        dog.pos = [305.15, 64, -159.8];
        dog.distance = 1.63; // He comes closer when the player holds the meal.
        return { mainHand };
      case 'look': crosshair = { id: args.entityId }; return {};
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        assert.equal(crosshair.id, dog.id);
        assert.equal(mainHand.id, meal);
        portions--;
        dog.health += 2;
        return { success: true };
      case 'get_blocks': assert.fail('Walked for gear while Mushroom was injured and a meal was within reach');
      default: assert.fail(name);
    }
  };
  await assert.rejects(prepareCompanionGear(action, () => assert.fail('Incomplete gear kit'), dog.uuid),
    error => error === resumed);
  assert.equal(portions, 0);
});

test('newly collected leather renews a nearly exhausted gear search', async () => {
  const { prepareCompanionGear } = await import('./expedition-gear.mjs');
  const dog = { uuid: 'original', type: 'mushroom_yorkie:mushroom_yorkie', health: 12, pos: [1.5, 70, 0.5], distance: 1 };
  const resupplied = new Error('Scouted further after stocking two leather');
  let inventoryChecks = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        if (++inventoryChecks > 160) throw resupplied;
        return inventoryChecks >= 159 ? stock(['minecraft:leather', 2]) : stock();
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 70, z: 0.5 } };
      case 'get_entities': return { entities: args.type === dog.type ? [dog] : [] };
      case 'get_blocks': return { cells: [] };
      default: assert.fail(name);
    }
  };
  await assert.rejects(prepareCompanionGear(action, () => assert.fail('Incomplete gear kit'), dog.uuid),
    error => error === resupplied);
});

test('a wounded gear scout eats a spare ration before looking for spiders again', async () => {
  const { prepareCompanionGear } = await import('./expedition-gear.mjs');
  const player = { inWorld: true, onGround: true, health: 12, food: 10, position: { x: 0.5, y: 70, z: 0.5 } };
  const recovered = new Error('Resumed gear search after native food use');
  let rations = 3;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return stock(['minecraft:beef', rations]);
      case 'observe': return { ...player };
      case 'look': assert.equal(args.pitch, -75); return {};
      case 'select_slot': return { mainHand: { id: 'minecraft:beef' } };
      case 'use_item':
        assert.equal(args.ticks, 36);
        player.food += 3;
        rations--;
        return { completed: true, food: player.food };
      case 'get_entities':
        assert.equal(rations, 1, 'Use spare food and keep one ration for Mushroom');
        throw recovered;
      default: assert.fail(name);
    }
  };
  await assert.rejects(prepareCompanionGear(action, () => assert.fail('Incomplete gear kit'), 'original'),
    error => error === recovered);
});

test('8SxwxR: follow the original dog a step past cue range before releasing Stay', async () => {
  const { recallNearbySeatedCompanion } = await import('./expedition-gear.mjs');
  const dog = { id: 303, uuid: 'original', health: 12, pos: [-147.9, 70, -239.5],
    distance: 4.4, sitting: true, sleeping: false };
  const moves = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities':
        return { entities: [{ ...dog, id: 42, uuid: 'other', distance: 1 },
          ...(dog.distance <= args.radius ? [{ ...dog }] : [])] };
      case 'observe': return { inWorld: true, health: 20, onGround: true,
        position: { x: dog.pos[0] + dog.distance, y: 70, z: -239.5 }, crosshair: { id: dog.id } };
      case 'go_to':
        assert.equal(args.entityId, dog.id);
        moves.push(name);
        dog.distance = args.stopDistance;
        return { arrived: true };
      case 'get_inventory': return stock();
      case 'select_slot': return { selectedSlot: args.slot };
      case 'look': return {};
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        moves.push(name);
        dog.sitting = false;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recallNearbySeatedCompanion(action, dog.uuid), false);
  assert.deepEqual(moves, []);
  assert.equal(await recallNearbySeatedCompanion(action, dog.uuid, { approach: true }), true);
  assert.deepEqual(moves, ['go_to', 'interact_entity']);
});

test('a loaded seated dog can be recalled in place before the player walks out of the shelter', async () => {
  const { recallNearbySeatedCompanion } = await import('./expedition-gear.mjs');
  const original = { uuid: 'original', id: 41, health: 12, distance: 1.14,
    pos: [10.76, 76, 163.86], sleeping: false };
  let sitting = true;
  let crosshair = { pos: [11, 75, 164] };
  let targetVisible = false;
  const interacted = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities':
        assert.ok(Number.isInteger(args.radius), 'The native bridge only accepts integer search radii');
        return { entities: [{ ...original, sitting }] };
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
        position: { x: 11.70, y: 76, z: 164.49 }, crosshair };
      case 'look':
        assert.equal(args.entityId, original.id);
        if (targetVisible) crosshair = { id: original.id };
        return {};
      case 'get_inventory': return stock();
      case 'select_slot': return {};
      case 'interact_entity':
        assert.equal(args.entityId, original.id);
        interacted.push(args.entityId);
        sitting = !sitting;
        return { success: true };
      default: assert.fail(`Walking or using an unknown action from the loaded shelter: ${name}`);
    }
  };
  assert.equal(await recallNearbySeatedCompanion(action, original.uuid), false);
  targetVisible = true;
  assert.equal(await recallNearbySeatedCompanion(action, original.uuid), true);
  assert.equal(await recallNearbySeatedCompanion(action, original.uuid), false);
  assert.deepEqual(interacted, [original.id]);
});

test('fortress recall can take one covered step to aim at the seated dog', async () => {
  const { recallNearbySeatedCompanion } = await import('./expedition-gear.mjs');
  const original = { uuid: 'original', id: 41, health: 12, pos: [17.21, 76, 41.49], sleeping: false };
  const cell = (x, y, z) => ({ x, y, z, b: 'minecraft:netherrack' });
  for (const { roofY, covered } of [{ roofY: 78, covered: true }, { roofY: 79, covered: true }, { roofY: 79, covered: false }]) {
    let x = 17.82;
    let sitting = true;
    const steps = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [{ ...original, sitting, distance: x - original.pos[0] }] };
        case 'observe': return { inWorld: true, onGround: true, health: 20,
          position: { x, y: 76, z: 41.62 }, crosshair: x > 18 ? { id: original.id }
            : { block: 'minecraft:netherrack', pos: [17, 75, 41] } };
        case 'get_blocks':
          return { cells: [cell(17, 75, 41), cell(18, 75, 41), cell(17, roofY, 41),
            ...(covered ? [cell(18, roofY, 41)] : [])] };
        case 'look': return {};
        case 'get_inventory': return stock();
        case 'select_slot': return {};
        case 'go_to':
          steps.push(args.pos);
          x = args.pos[0] + 0.5;
          return { arrived: true, position: [x, 76, 41.62] };
        case 'interact_entity':
          assert.equal(args.entityId, original.id);
          sitting = false;
          return { success: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await recallNearbySeatedCompanion(action, original.uuid, { coveredStep: true }), covered);
    assert.deepEqual(steps, covered ? [[18, 76, 41]] : []);
  }
});

test('the player fits a carried harness before the quarry while vest and mat ingredients are missing', async () => {
  const { COMPANION_WEARABLES: [harness], equipCarriedCompanionGear } = await import('./expedition-gear.mjs');
  const original = { id: 42, uuid: 'original', distance: 2, health: 12 };
  const nearbyDog = { ...original, id: 7, uuid: 'neighbor', distance: 1 };
  const stack = { id: harness, slot: 0, count: 1 };
  const equipped = [];
  let hasHarness = true;
  let crosshair;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: hasHarness ? [stack] : [] };
      case 'select_slot': return { mainHand: stack };
      case 'get_entities': return { entities: [nearbyDog, original] };
      case 'look': crosshair = args.entityId; return {};
      case 'observe': return { crosshair: { id: crosshair } };
      case 'interact_entity':
        assert.equal(args.entityId, original.id);
        assert.ok(hasHarness);
        hasHarness = false;
        return { success: true };
      default: assert.fail(`Unexpected action while fitting the carried harness: ${name}`);
    }
  };
  await equipCarriedCompanionGear(action, async () => assert.fail('Missing recipes must not block early fitting'),
    original.uuid, equipped, async item => equipped.push(item));
  assert.deepEqual(equipped, [harness]);
});

test('the owner changes footing when a grass block hides a dog already within reach', async () => {
  const { useEmptyHandOnCompanion } = await import('./expedition-gear.mjs');
  const original = { id: 42, uuid: 'original', health: 12, pos: [39.5, 65.56, 174.5] };
  const blocker = { x: 38, y: 65, z: 175, b: 'minecraft:grass_block' };
  const floor = [[37, 176], [37, 175], [38, 175]].map(([x, z]) => ({ x, y: 64, z, b: 'minecraft:grass_block' }));
  const steps = [];
  const used = [];
  let pos = [37, 65, 176];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return stock();
      case 'select_slot': return {};
      case 'get_entities':
        return { entities: [{ ...original,
          distance: Math.hypot(pos[0] + 0.5 - original.pos[0], pos[1] - original.pos[1], pos[2] + 0.5 - original.pos[2]) }] };
      case 'look':
        assert.equal(args.entityId, original.id);
        return {};
      case 'observe':
        return { inWorld: true, onGround: true, health: 20,
          position: { x: pos[0] + 0.5, y: pos[1], z: pos[2] + 0.5 },
          crosshair: steps.length ? { id: original.id } : { block: blocker.b, pos: [blocker.x, blocker.y, blocker.z] } };
      case 'get_blocks': return { cells: [...floor, blocker] };
      case 'go_to':
        pos = args.pos;
        steps.push(pos);
        return { arrived: true, position: [pos[0] + 0.5, pos[1], pos[2] + 0.5] };
      case 'interact_entity':
        used.push(args.entityId);
        return { success: true };
      default: assert.fail(`Unexpected action while approaching the obscured dog: ${name}`);
    }
  };
  const usedFromCover = await useEmptyHandOnCompanion(action, original.uuid, { inPlace: true });
  assert.deepEqual(steps, [], 'A blocked sightline at a Nether ledge must leave the owner on the existing footing');
  assert.deepEqual(used, []);
  assert.equal(usedFromCover, false);
  await useEmptyHandOnCompanion(action, original.uuid);
  assert.deepEqual(steps, [[37, 65, 175]]);
  assert.deepEqual(used, [original.id]);
});

test('an in-place stay command retargets Mushroom as he moves past the owner', async () => {
  const { useEmptyHandOnCompanion } = await import('./expedition-gear.mjs');
  const owner = { inWorld: true, onGround: true, health: 20, position: { x: -2.5, y: 68, z: 17.59 } };
  const dog = { id: 63, uuid: 'original', health: 12 };
  let aims = 0;
  let seenAtCrosshair = false;
  const used = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [{ slot: 0, id: 'minecraft:iron_pickaxe', count: 1 }], selectedSlot: 2 };
    if (name === 'get_entities') {
      const distance = aims === 0 ? 2.97 : aims === 1 ? 3.4 : 4.74;
      return { entities: [{ ...dog, distance }] };
    }
    if (name === 'look') {
      assert.equal(args.entityId, dog.id);
      assert.equal(args.fastAim, true);
      aims++;
      return {};
    }
    if (name === 'observe') {
      const aimed = aims === 2 && !seenAtCrosshair;
      seenAtCrosshair ||= aimed;
      return { ...owner, crosshair: aimed ? { id: dog.id } : { block: 'minecraft:nether_bricks' } };
    }
    if (name === 'interact_entity') {
      used.push(args.entityId);
      return { success: true };
    }
    assert.fail(name);
  };
  assert.equal(await useEmptyHandOnCompanion(action, dog.uuid, { inPlace: true }), true);
  assert.equal(aims, 2);
  assert.deepEqual(used, [dog.id]);
});

test('a confirmed pat requires the same dog to change pose after the click', async () => {
  const { useEmptyHandOnCompanion } = await import('./expedition-gear.mjs');
  const dog = { id: 63, uuid: 'original', health: 12, distance: 2, sitting: false, sleeping: false };
  const otherDog = { ...dog, id: 64, uuid: 'other' };
  const owner = { inWorld: true, onGround: true, health: 20, crosshair: { id: dog.id } };
  let responds = false;
  let clicks = 0;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [], selectedSlot: 2 };
    if (name === 'get_entities') return { entities: [otherDog, dog].map(entity => ({ ...entity })) };
    if (name === 'look') return {};
    if (name === 'observe') return owner;
    if (name === 'interact_entity') {
      assert.equal(args.entityId, dog.id);
      clicks++;
      otherDog.sitting = !otherDog.sitting;
      if (responds) dog.sitting = !dog.sitting;
      return { success: true };
    }
    assert.fail(name);
  };
  const options = { inPlace: true, confirmSitChange: true };
  assert.equal(await useEmptyHandOnCompanion(action, dog.uuid, options), false);
  responds = true;
  assert.equal(await useEmptyHandOnCompanion(action, dog.uuid, options), true);
  assert.equal(clicks, 2);
});

test('a confirmed pat uses the current aim before a walking Mushroom leaves the crosshair', async () => {
  const { useEmptyHandOnCompanion } = await import('./expedition-gear.mjs');
  const owner = { inWorld: true, onGround: true, health: 20,
    position: { x: 239.5553, y: 77, z: 432.4979 } };
  const dog = { id: 281, uuid: 'original', health: 12, distance: 1.86,
    pos: [240.78, 77, 431.09], sitting: false, sleeping: false };
  let aimedAt;
  let clicks = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { selectedSlot: 0, slots: [{ slot: 3, id: 'minecraft:mutton', count: 6 }] };
      case 'get_entities':
        if (aimedAt && !dog.sitting) {
          dog.pos = [240.41, 77, 431.07];
          dog.distance = 1.66;
        }
        return { entities: [{ ...dog }] };
      case 'look':
        assert.deepEqual(args, { entityId: dog.id, fastAim: true });
        aimedAt = dog.pos;
        return {};
      case 'observe':
        return { ...owner, crosshair: aimedAt === dog.pos ? { type: 'entity', id: dog.id }
          : { type: 'block', pos: [240, 76, 430], block: 'minecraft:grass_block' } };
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        assert.equal(aimedAt, dog.pos);
        clicks++;
        dog.sitting = true;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await useEmptyHandOnCompanion(action, dog.uuid, { inPlace: true, confirmSitChange: true }), true);
  assert.equal(clicks, 1);
});

test('a confirmed cue catches up to a dog that moves beyond reach during the click (A5wdhw)', async () => {
  const { useEmptyHandOnCompanion } = await import('./expedition-gear.mjs');
  const { retryTargetedAction } = await import('./expedition-target-reach.mjs');
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: 1.0727328043410536, y: 92, z: -0.31139740462578314 } };
  const dog = { id: 236, uuid: 'original', health: 12, distance: 2.05,
    pos: [-0.97, 92, -0.53], sitting: false, sleeping: false };
  const moves = [];
  let aimedAt;
  let clicks = 0;
  const native = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { selectedSlot: 0, slots: [] };
      case 'get_entities': return { entities: [{ ...dog }] };
      case 'look': aimedAt = dog.pos; return {};
      case 'observe': return { ...player, crosshair: aimedAt === dog.pos ? { id: dog.id } : { type: 'miss' } };
      case 'can_reach': return { status: 'out_of_range', reposition: [-1, 92, -1] };
      case 'go_to':
        moves.push(args);
        if (args.entityId === dog.id) dog.distance = 2.2;
        return { arrived: true };
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        assert.equal(aimedAt, dog.pos);
        if (++clicks === 1) {
          dog.pos = [-5.42, 92, 0.33];
          dog.distance = 4.86;
          return { success: false, status: 'out_of_range', targetPoint: [-2.28, 92.23, -0.48] };
        }
        assert.equal(dog.distance, 2.2);
        dog.sitting = true;
        return { success: true };
      default: assert.fail(name);
    }
  };
  const action = async (name, args, { retryOutOfRange = true } = {}) => {
    const result = await native(name, args);
    return !retryOutOfRange && result?.status === 'out_of_range'
      ? result : retryTargetedAction(native, name, args, result);
  };
  assert.equal(await useEmptyHandOnCompanion(action, dog.uuid, { confirmSitChange: true }), true);
  assert.deepEqual(moves, [{ entityId: dog.id, stopDistance: 2.2, maxTicks: 40 }]);
  assert.equal(clicks, 2);
});

test('camp recall chooses the departure from where the original dog actually sits', async t => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const layouts = [
    { name: '17PSa0: step back into reach without circling around the seated dog', size: [6, 3], originX: -3,
      dogX: -0.19, seatedX: -0.19, walk: [[2, 64, 0]] },
    { name: 'dvBkAn: pass up a farther tile where the cue falls short', size: [5, 2],
      dogX: 2.01, seatedX: 2.01, walk: [[0, 64, 1], [4, 64, 1], [4, 64, 0]] },
    { name: 'dog moves before sitting', size: [6, 1], ownerX: 3, dogX: 2.9, seatedX: 4.11, walk: [[1, 64, 0]] },
    { name: 'camp reload waits for the original dog to catch up', size: [6, 1], ownerX: 3, dogX: 2.9, seatedX: 4.11,
      walk: [[1, 64, 0]], waitForDog: true },
    { name: 'walks to a stationary dog near camp before practicing recall', size: [14, 3], dogX: 9.8, seatedX: 9.8,
      bed: [3, 64, 0], approach: [[7, 64, 0]], walk: [[8, 64, 0], [8, 64, 1], [11, 64, 1], [11, 64, 2]] },
    { name: 'recall stance requires a turn', size: [3, 3], dogX: 0.5, seatedX: 0.5,
      walk: [[2, 64, 0], [2, 64, 2]] },
    { name: 'waits for the native recall walk to finish landing', size: [3, 3], dogX: 0.5, seatedX: 0.5,
      walk: [[2, 64, 0], [2, 64, 2]], airborneSamples: 2 },
    { name: 'grass occludes the first recall stance', size: [5, 3], originX: -2, dogX: 0.5, seatedX: 0.5,
      blockedStance: [-2, 64, 2], clearStance: [2, 64, 2] },
    { name: 'visible stone ranks the clear recall stance first', size: [5, 3], originX: -2, dogX: 0.5, seatedX: 0.5,
      blockedStance: [-2, 64, 2], clearStance: [2, 64, 2], visibleObstruction: true },
  ];
  for (const layout of layouts) await t.test(layout.name, async () => {
    const [width, depth] = layout.size;
    const floor = Array.from({ length: width * depth }, (_, i) =>
      ({ x: Math.floor(i / depth) + (layout.originX ?? 0), y: 63, z: i % depth, b: 'minecraft:grass_block' }));
    if (layout.visibleObstruction) floor.push({ x: -1, y: 64, z: 1, b: 'minecraft:stone' });
    const dog = { id: 17, uuid: 'original', health: 12, pos: [layout.dogX, 64, 0.5] };
    let x = layout.ownerX ?? 0;
    let z = 0;
    let sitting = false;
    let sawDog = false;
    let airborne = 0;
    const events = [];
    const approaches = [];
    const steps = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': {
          const onGround = airborne === 0;
          if (airborne) airborne--;
          return { inWorld: true, onGround, health: 20, position: { x: x + 0.5, y: onGround ? 64 : 64.1, z: z + 0.5 },
            crosshair: sitting && String(layout.blockedStance) === String([x, 64, z])
              ? { type: 'block', block: 'minecraft:short_grass' } : { id: dog.id } };
        }
        case 'get_entities':
          if (layout.waitForDog && !sawDog) {
            sawDog = true;
            return { entities: [{ ...dog, pos: [9.5, 64, 0.5], distance: 9 }] };
          }
          return { entities: [{ ...dog, distance: Math.hypot(x + 0.5 - dog.pos[0], z) }] };
        case 'get_blocks': return { cells: floor };
        case 'get_inventory': return stock();
        case 'select_slot':
        case 'look': return {};
        case 'interact_entity':
          assert.equal(args.entityId, dog.id);
          sitting = !sitting;
          if (sitting) dog.pos[0] = layout.seatedX;
          events.push(sitting ? 'stay input' : 'recall input');
          return { success: true };
        case 'go_to':
          [x, , z] = args.pos;
          if (sitting) {
            airborne = layout.airborneSamples ?? 0;
            steps.push(args.pos);
            events.push('walk');
          } else {
            assert.ok(layout.approach);
            approaches.push(args.pos);
            events.push('approach');
          }
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await practiceCampRecall(action, dog.uuid, layout.bed ?? [0, 64, 0], async state => events.push(state)), true);
    assert.deepEqual(approaches, layout.approach ?? []);
    if (layout.blockedStance) {
      assert.equal(steps.some(step => String(step) === String(layout.blockedStance)), !layout.visibleObstruction);
      assert.deepEqual(steps.at(-1), layout.clearStance);
      assert.deepEqual(events.slice(-3), ['waiting-at-distance', 'recall input', 'followed']);
      return;
    }
    assert.deepEqual(steps, layout.walk);
    assert.deepEqual(events, [...(layout.approach ?? []).map(() => 'approach'), 'ready', 'stay input', 'seated', ...layout.walk.map(() => 'walk'),
      'waiting-at-distance', 'recall input', 'followed']);
  });
});

test('kjK7qH: call up to Mushroom from a clear lower shelf within reach of his seat', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 2733, uuid: 'original', health: 12, pos: [241, 93, -39.5] };
  const cells = [[240, 92, -40], [241, 92, -40], [242, 92, -40], [243, 93, -40], [244, 93, -40], [244, 93, -39]]
    .map(([x, y, z]) => ({ x, y, z, b: 'minecraft:grass_block' }));
  cells.push({ x: 240, y: 94, z: -39, b: 'minecraft:oak_log' });
  let position = [242.13, 93, -39.5];
  let seated = false;
  const proof = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: { x: position[0], y: position[1], z: position[2] }, crosshair: { id: dog.id } };
      case 'get_entities': return { entities: [{ ...dog, distance: Math.hypot(...position.map((v, i) => v - dog.pos[i])) }] };
      case 'get_blocks': return { cells };
      case 'get_inventory': return stock();
      case 'look':
      case 'select_slot': return {};
      case 'go_to':
        position = args.pos.map((v, i) => v + (i === 1 ? 0 : 0.5));
        return { arrived: true };
      case 'interact_entity':
        if (seated) assert.deepEqual(position, [244.5, 94, -38.5]);
        seated = !seated;
        dog.pos = [241.61, 95, -38.15];
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await practiceCampRecall(action, dog.uuid, [245, 94, -40], async state => proof.push(state)));
  assert.deepEqual(proof, ['ready', 'seated', 'waiting-at-distance', 'followed']);
  assert.equal(seated, false);
});

test('camp recall walks around the seated dog before calling him back', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 17, uuid: 'original', health: 12, pos: [1.65, 64, 0.5] };
  const floor = Array.from({ length: 10 }, (_, i) => ({
    x: Math.floor(i / 2), y: 63, z: i % 2, b: 'minecraft:grass_block',
  }));
  let x = 0;
  let z = 0;
  let sitting = false;
  const steps = [];
  const proofs = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: { x: x + 0.5, y: 64, z: z + 0.5 }, crosshair: { id: dog.id } };
      case 'get_entities': return { entities: [{ ...dog, distance: Math.hypot(x + 0.5 - dog.pos[0], z) }] };
      case 'get_blocks': return { cells: floor };
      case 'get_inventory': return stock();
      case 'look':
      case 'select_slot': return {};
      case 'go_to': {
        const [nextX, , nextZ] = args.pos;
        const passesDog = z === 0 && nextZ === 0 && Math.min(x, nextX) <= 1 && Math.max(x, nextX) >= 1;
        assert.ok(!(sitting && passesDog), 'The walking segment crosses the seated dog');
        [x, z] = [nextX, nextZ];
        steps.push(args.pos);
        return { arrived: true };
      }
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        sitting = !sitting;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await practiceCampRecall(action, dog.uuid, [0, 64, 0], async state => proofs.push(state)), true);
  assert.ok(steps.some(([, , stepZ]) => stepZ === 1));
  assert.deepEqual(proofs, ['ready', 'seated', 'waiting-at-distance', 'followed']);
  assert.equal(sitting, false);
});

test('camp recall uses the confirmed sightline before a second aim catches tall grass', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 3495, uuid: 'original', health: 12, pos: [-105.94, 89, -266.67] };
  const departure = [-108.557, 88, -267.51];
  const floor = Array.from({ length: 30 }, (_, index) => {
    const x = -109 + index % 6;
    const z = -269 + Math.floor(index / 6);
    return { x, y: x <= -108 ? 87 : 88, z, b: 'minecraft:grass_block' };
  }).sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
  floor.push({ x: -107, y: 89, z: -268, b: 'minecraft:tall_grass' },
    { x: -107, y: 90, z: -268, b: 'minecraft:tall_grass' });
  let owner = [-104.607, 89, -266.516];
  let sitting = false;
  let departureAims = 0;
  const uses = [];
  const proofs = [];
  const action = async (name, args) => {
    const [x, y, z] = owner;
    const distance = Math.hypot(x - dog.pos[0], y - dog.pos[1], z - dog.pos[2]);
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y, z },
        crosshair: !sitting || distance < 2 || (owner === departure && departureAims === 1)
          ? { id: dog.id } : { type: 'block', block: 'minecraft:tall_grass' } };
      case 'get_entities': return { entities: [{ ...dog, sitting, distance }] };
      case 'get_blocks': return { cells: floor };
      case 'get_inventory': return stock();
      case 'select_slot': return {};
      case 'look':
        if (owner === departure && args.entityId === dog.id) departureAims++;
        return {};
      case 'go_to': {
        const [targetX, targetY, targetZ] = args.pos;
        owner = String(args.pos) === '-109,88,-268' ? departure : [targetX + 0.5, targetY, targetZ + 0.5];
        return { arrived: true };
      }
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        sitting = !sitting;
        uses.push(owner);
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await practiceCampRecall(action, dog.uuid, [-103, 90, -268], async step => proofs.push(step)), true);
  assert.deepEqual(proofs, ['ready', 'seated', 'waiting-at-distance', 'followed']);
  assert.deepEqual(uses, [[-104.607, 89, -266.516], departure]);
  assert.equal(departureAims, 1);
});

for (const [block, height] of [['dirt_path', 70.9375], ['mud', 70.875]]) {
  test(`DOri1U: call Mushroom as soon as the owner reaches the stance on ${block}`, async () => {
    const { practiceCampRecall } = await import('./expedition-gear.mjs');
    const dog = { id: 2197, uuid: 'original', health: 12, pos: [-402.02, 71, 62.76] };
    const cells = [60, 61, 62].map(z => ({ x: -401, y: 70, z, b: `minecraft:${block}` }));
    for (const x of [-403, -402]) {
      for (const z of [62, 63]) cells.push({ x, y: 70, z, b: 'minecraft:grass_block' });
    }
    const walks = [];
    const proofs = [];
    let owner = [-400.49, height, 62.5];
    let sitting = false;
    const action = async (name, args) => {
      const [x, y, z] = owner;
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y, z },
          crosshair: { type: 'entity', id: dog.id } };
        case 'get_entities': return { entities: [{ ...dog, sitting, distance: Math.hypot(x - dog.pos[0], z - dog.pos[2]) }] };
        case 'get_blocks': return { cells };
        case 'get_inventory': return { selectedSlot: 0, slots: [] };
        case 'look': return {};
        case 'go_to':
          walks.push(args.pos);
          owner = [args.pos[0] + 0.5, height, args.pos[2] + 0.5];
          return { arrived: true };
        case 'interact_entity':
          sitting = !sitting;
          return { success: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await practiceCampRecall(action, dog.uuid, [-401, 71, 62], async step => proofs.push(step)), true);
    assert.deepEqual(proofs, ['ready', 'seated', 'waiting-at-distance', 'followed']);
    assert.deepEqual(walks, [[-401, 71, 60]]);
    assert.equal(sitting, false);
  });
}

test('camp recall empties the hand after the watcher selects a stick', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 2114, uuid: 'original', health: 12, pos: [5.8, 71, -5.83] };
  const recallFrom = [6.594, 71, -8.499];
  const floor = Array.from({ length: 12 }, (_, index) => ({
    x: 4 + index % 3, y: 70, z: -9 + Math.floor(index / 3), b: 'minecraft:grass_block',
  }));
  const stick = { slot: 7, id: 'minecraft:stick', count: 1 };
  let owner = [4.783, 71, -5.35];
  let selectedSlot = 1;
  let sitting = false;
  const uses = [];
  const action = async (name, args) => {
    const [x, y, z] = owner;
    const mainHand = selectedSlot === stick.slot ? stick : undefined;
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y, z },
        mainHand, crosshair: { type: 'entity', id: dog.id } };
      case 'get_entities': return { entities: [{ ...dog, sitting, distance: Math.hypot(x - dog.pos[0], z - dog.pos[2]) }] };
      case 'get_blocks': return { cells: floor };
      case 'get_inventory': return { selectedSlot, slots: [stick], mainHand };
      case 'select_slot': selectedSlot = args.slot; return {};
      case 'look': return {};
      case 'go_to': owner = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5]; return { arrived: true };
      case 'interact_entity':
        if (mainHand) return { success: false, result: 'Pass' };
        sitting = !sitting;
        uses.push(owner);
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await practiceCampRecall(action, dog.uuid, [2, 72, -6], async state => {
    if (state !== 'waiting-at-distance') return;
    owner = recallFrom;
    selectedSlot = stick.slot;
  }), true);
  assert.deepEqual(uses, [[4.783, 71, -5.35], recallFrom]);
  assert.equal(sitting, false);
});

test('IDRUl8 calls Mushroom from a distant stance instead of stepping in past a block edge', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 6199, uuid: 'original', health: 12, pos: [-72.22, 99, 41.73] };
  const cells = [-73, -72, -71, -70].flatMap(x => [40, 41, 42, 43, 44].map(z =>
    ({ x, y: 98, z, b: 'minecraft:grass_block' })));
  let position = { x: -73.06, y: 99, z: 40.33 };
  let sitting = false;
  let recalls = 0;
  const calledFrom = [];
  const gap = () => Math.hypot(position.x - dog.pos[0], position.z - dog.pos[2]);
  const action = async (name, args, options) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position, crosshair: { id: dog.id } };
      case 'get_entities': return { entities: [{ ...dog, sitting, distance: gap() }] };
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [], selectedSlot: 0 };
      case 'look': return {};
      case 'go_to':
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      case 'move': {
        const yaw = args.yaw * Math.PI / 180;
        const step = args.ticks * 0.1;
        position = { x: position.x - Math.sin(yaw) * step, y: 99, z: position.z + Math.cos(yaw) * step };
        return { completed: true };
      }
      case 'interact_entity':
        // The first recall line hits terrain; unless told to stay put, the reach retry walks up to him.
        if (sitting && recalls++ === 0) {
          if (options?.stayPut) return { success: false, status: 'blocked' };
          position = { x: -72.54, y: 99, z: 42.65 };
        }
        if (sitting) calledFrom.push(gap());
        sitting = !sitting;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await practiceCampRecall(action, dog.uuid, [-72, 99, 42], async () => {}), true);
  assert.equal(calledFrom.length, 1);
  assert.ok(calledFrom[0] >= 2.27, `called from ${calledFrom[0]}`);
});

test('OzcXch clears tall grass and aims again before asking Mushroom to stay', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 2495, uuid: 'original', health: 12, pos: [72.8, 90, 9.33] };
  const grass = { type: 'block', block: 'minecraft:tall_grass', pos: [74, 91, 9] };
  const cells = [72, 73, 74].flatMap(x => [9, 10].map(z => ({ x, y: 89, z, b: 'minecraft:grass_block' })));
  cells.push({ x: 73, y: 90, z: 11, b: 'minecraft:grass_block' });
  let position = { x: 74.468, y: 90, z: 9.499 };
  let crosshair = grass;
  let cleared = false;
  const events = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position, crosshair };
      case 'get_entities': return { entities: [{ ...dog, distance: Math.hypot(position.x - 72.8, position.z - 9.33) }] };
      case 'get_blocks': return { cells };
      case 'look':
        assert.equal(args.entityId, dog.id);
        if (cleared) crosshair = { id: dog.id };
        return {};
      case 'break_block':
        assert.deepEqual(args.pos, grass.pos);
        cleared = true;
        events.push('cleared');
        return { broken: true };
      case 'get_inventory': return { slots: [], selectedSlot: 0 };
      case 'interact_entity':
        assert.equal(crosshair.id, dog.id);
        events.push('use');
        return { success: true };
      case 'go_to':
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await practiceCampRecall(action, dog.uuid, [71, 90, 10], async step => events.push(step)), true);
  assert.deepEqual(events, ['cleared', 'ready', 'use', 'seated', 'waiting-at-distance', 'use', 'followed']);
});

test('camp recall clears grass from the first reachable sightline in P8XqN5', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 2531, uuid: 'original', health: 12, pos: [-82.49, 75, -22.22] };
  const start = [-82.5, 75, -21.5];
  const stance = [-84.478, 75, -20.459];
  const grass = { type: 'block', block: 'minecraft:short_grass', pos: [-83, 75, -22] };
  const cells = [[-83, -23], [-83, -22], [-84, -22], [-85, -22], [-85, -21]].map(([x, z]) => (
    { x, y: 74, z, b: 'minecraft:grass_block' }
  ));
  cells.push({ x: -83, y: 75, z: -22, b: grass.block });
  let owner = start;
  let sitting = false;
  let obstructed = true;
  let crosshair = { id: dog.id };
  const events = [];
  const action = async (name, args) => {
    const [x, y, z] = owner;
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y, z }, crosshair };
      case 'get_entities': return { entities: [{ ...dog, sitting,
        distance: Math.hypot(x - dog.pos[0], y - dog.pos[1], z - dog.pos[2]) }] };
      case 'get_blocks': return { cells };
      case 'get_inventory': return stock();
      case 'look':
        crosshair = owner === stance && obstructed ? grass : { id: dog.id };
        return {};
      case 'select_slot': return {};
      case 'go_to':
        owner = String(args.pos) === '-85,75,-21' ? stance
          : [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
        return { arrived: true };
      case 'break_block':
        assert.deepEqual(args.pos, grass.pos);
        assert.equal(owner, stance);
        obstructed = false;
        events.push('cleared grass');
        return { broken: true };
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        sitting = !sitting;
        if (!sitting) events.push(['recalled from', owner]);
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await practiceCampRecall(action, dog.uuid, [-82, 75, -23], async step => events.push(step)), true);
  assert.deepEqual(events, ['ready', 'seated', 'cleared grass', 'waiting-at-distance', ['recalled from', stance], 'followed']);
});

test('a camp recall interrupted by a hostile releases the dog from the reachable stance', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 17, uuid: 'original', health: 12, pos: [0.7, 64, 0.5] };
  const floor = Array.from({ length: 5 }, (_, x) => ({ x, y: 63, z: 0, b: 'minecraft:grass_block' }));
  let x = 0.5;
  let sitting = false;
  const uses = [];
  const proofs = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: { x, y: 64, z: 0.5 }, crosshair: { id: dog.id },
        threats: x > 1 ? [{ distance: 11.9 }] : [] };
      case 'get_entities': return { entities: [{ ...dog, distance: Math.abs(x - dog.pos[0]) }] };
      case 'get_blocks': return { cells: floor };
      case 'get_inventory': return stock();
      case 'look':
      case 'select_slot': return {};
      case 'go_to':
        assert.equal(x, 0.5);
        x = 1.53;
        return { arrived: false, position: [x, 64, 0.5] };
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        sitting = !sitting;
        uses.push({ x, sitting });
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await practiceCampRecall(action, dog.uuid, [0, 64, 0], async state => proofs.push(state)), false);
  assert.deepEqual(uses, [{ x: 0.5, sitting: true }, { x: 1.53, sitting: false }]);
  assert.deepEqual(proofs, ['ready', 'seated']);
});

for (const [example, start, back] of [['B8PVT0', 1.5, 1], ['JERxas', 0.5, 2]]) {
  test(`${example}: walk back beside Mushroom after interrupted practice from x=${start}`, async () => {
    const { practiceCampRecall } = await import('./expedition-gear.mjs');
    const dog = { id: 17, uuid: 'original', health: 12, pos: [0.5, 64, 0.5] };
    const floor = Array.from({ length: 5 }, (_, x) => ({ x, y: 63, z: 0, b: 'minecraft:grass_block' }));
    let x = start;
    let sitting = false;
    const events = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y: 64, z: 0.5 },
          crosshair: x < 3 ? { id: dog.id } : { type: 'miss' },
          threats: x > 3 ? [{ type: 'minecraft:spider', distance: 11.1, lineOfSight: false }] : [] };
        case 'get_entities': return { entities: [{ ...dog, sitting, distance: x - dog.pos[0] }] };
        case 'get_blocks': return { cells: floor };
        case 'get_inventory': return stock();
        case 'look':
        case 'select_slot': return {};
        case 'go_to':
          assert.equal(sitting, true);
          events.push(args.pos);
          x = args.pos[0] === 3 ? 3.75 : args.pos[0] + 0.5;
          return { arrived: true, position: [x, 64, 0.5] };
        case 'interact_entity':
          assert.equal(args.entityId, dog.id);
          assert.equal(x, sitting ? back + 0.5 : start);
          sitting = !sitting;
          events.push(sitting ? 'stay' : 'release');
          return { success: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await practiceCampRecall(action, dog.uuid, [1, 64, 0], async state => events.push(state)), false);
    assert.deepEqual(events, ['ready', 'stay', 'seated', [3, 64, 0], [back, 64, 0], 'release']);
    assert.equal(sitting, false);
  });
}

test('zLmzzy, WbUI4S: release Mushroom on the first safe step back into reach', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 17, uuid: 'original', health: 12, pos: [0.5, 64, 0.5] };
  const floor = Array.from({ length: 5 }, (_, x) => ({ x, y: 63, z: 0, b: 'minecraft:grass_block' }));
  let x = 1.5;
  let sitting = false;
  let walks = 0;
  const events = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y: 64, z: 0.5 },
        crosshair: x < 3 ? { id: dog.id } : { type: 'miss' }, threats: walks < 2 ? []
          : [{ type: 'minecraft:zombie', distance: walks === 2 ? 9.4 : 7.6, lineOfSight: true }] };
      case 'get_entities': return { entities: [{ ...dog, sitting, distance: Math.abs(x - dog.pos[0]) }] };
      case 'get_blocks': return { cells: floor };
      case 'get_inventory': return stock();
      case 'look':
      case 'select_slot': return {};
      case 'go_to':
        // The walk back keeps landing a few tenths off the stance, in reach of Mushroom.
        walks++;
        x = walks <= 1 ? 3.75 : 2.5;
        return { arrived: true, position: [x, 64, 0.5] };
      case 'interact_entity':
        sitting = !sitting;
        events.push(sitting ? 'stay' : 'release');
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await practiceCampRecall(action, dog.uuid, [1, 64, 0], async state => events.push(state)), false);
  assert.equal(walks, 2);
  assert.equal(events.at(-1), 'release');
  assert.equal(sitting, false);
});

test('ssRtW1: a walk back that ends 3.69 from Mushroom closes the last blocks before releasing him', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 17, uuid: 'original', health: 12, pos: [0.5, 64, 0.5] };
  const floor = Array.from({ length: 6 }, (_, x) => ({ x, y: 63, z: 0, b: 'minecraft:grass_block' }));
  let x = 1.5;
  let sitting = false;
  const events = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y: 64, z: 0.5 },
        crosshair: x < 3 ? { id: dog.id } : { type: 'miss' }, threats: [] };
      case 'get_entities': return { entities: [{ ...dog, sitting, distance: Math.abs(x - dog.pos[0]) }] };
      case 'get_blocks': return { cells: floor };
      case 'get_inventory': return stock();
      case 'look':
      case 'select_slot': return {};
      case 'go_to':
        // The stance walk keeps ending 3.69 away; only the plain walk toward him gets in reach.
        x = args.stopDistance === 2.6 ? 2.5 : 4.19;
        return { arrived: true, position: [x, 64, 0.5] };
      case 'interact_entity':
        sitting = !sitting;
        events.push(sitting ? 'stay' : 'release');
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await practiceCampRecall(action, dog.uuid, [1, 64, 0], async state => events.push(state)), false);
  assert.equal(events.at(-1), 'release');
  assert.equal(sitting, false);
});

test('3QjNn2: Mushroom 2.99 away behind a ledge face is released after climbing to him', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 17, uuid: 'original', health: 12, pos: [0.5, 64, 0.5] };
  const floor = Array.from({ length: 6 }, (_, x) => ({ x, y: 63, z: 0, b: 'minecraft:grass_block' }));
  let x = 1.5;
  let sitting = false;
  const events = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y: 64, z: 0.5 },
        crosshair: x < 2.6 ? { id: dog.id } : { type: 'miss' }, threats: [] };
      case 'get_entities': return { entities: [{ ...dog, sitting, distance: Math.abs(x - dog.pos[0]) }] };
      case 'get_blocks': return { cells: floor };
      case 'get_inventory': return stock();
      case 'look':
      case 'select_slot': return {};
      case 'go_to':
        // The ledge hides him at 2.99 (crosshair miss); only the short-stop walk gets a clear view.
        x = args.stopDistance === 1.4 ? 2.5 : 2.99;
        return { arrived: true, position: [x, 64, 0.5] };
      case 'interact_entity':
        sitting = !sitting;
        events.push(sitting ? 'stay' : 'release');
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await practiceCampRecall(action, dog.uuid, [1, 64, 0], async state => events.push(state)), false);
  assert.equal(events.at(-1), 'release');
  assert.equal(sitting, false);
});

test('the quarry player wakes only the living original Mushroom with empty-hand Use', async () => {
  const { wakeQuarryCompanion } = await import('./expedition-gear.mjs');
  const owner = { inWorld: true, onGround: true, health: 20, threats: [] };
  const original = { id: 42, uuid: 'original', health: 12, distance: 2, sleeping: true };
  const checked = [];
  for (const scenario of ['awake', 'unobserved', 'danger', 'obstructed', 'already-poked', 'sleeping']) {
    const uses = [];
    const dog = { ...original, sleeping: scenario === 'awake' ? false : scenario === 'unobserved' ? undefined : true };
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities': return { entities: [{ ...original, id: 7, uuid: 'other' }, { ...dog }] };
        case 'observe': return { ...owner, position: { x: 0.5, y: 64, z: 0.5 },
          threats: scenario === 'danger' ? [{ distance: 6 }] : [],
          crosshair: { id: scenario === 'obstructed' ? 7 : 42 } };
        case 'get_blocks': return { stats: { unloadedChunks: true } };
        case 'look': assert.equal(args.entityId, dog.id); return {};
        case 'get_inventory': return stock();
        case 'select_slot': assert.equal(args.slot, 0); return {};
        case 'interact_entity':
          assert.equal(args.entityId, dog.id);
          assert.equal(dog.sleeping, true);
          uses.push(args.entityId);
          if (uses.length === (scenario === 'already-poked' ? 1 : 2)) dog.sleeping = false;
          return { success: true };
        default: assert.fail(`Unexpected ${name} in ${scenario}`);
      }
    };
    const outcome = await wakeQuarryCompanion(action, original.uuid);
    checked.push([scenario, Boolean(outcome), uses.length]);
  }
  assert.deepEqual(checked, [
    ['awake', false, 0], ['unobserved', false, 0], ['danger', false, 0], ['obstructed', false, 0],
    ['already-poked', true, 1], ['sleeping', true, 2],
  ]);
});

test('the player leaves Mushroom in follow mode when his paws overlap a drop and no better recall spot is reachable', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 17, uuid: 'original', health: 12, pos: [1.1, 64, 0.5], distance: 0.6 };
  const foothold = [{ x: 0, y: 63, z: 0, b: 'minecraft:grass_block' }];
  const uses = [];
  const proofs = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: { x: 0.5, y: 64, z: 0.5 }, crosshair: { id: dog.id } };
      case 'get_entities': return { entities: [dog] };
      case 'get_blocks': return { cells: foothold };
      case 'get_inventory': return stock();
      case 'look':
      case 'select_slot': return {};
      case 'interact_entity': uses.push(args.entityId); return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await practiceCampRecall(action, dog.uuid, [0, 64, 0], async state => proofs.push(state)), false);
  assert.deepEqual(uses, []);
  assert.deepEqual(proofs, []);
});

test('D5499F: give Stay while the original dog is still in sight at the ravine edge', async () => {
  const { askCompanionToStay } = await import('./expedition-gear.mjs');
  for (const hurt of [false, true]) {
    const dog = { id: 243, uuid: 'original', health: 12, sleeping: false, sitting: false };
    let reads = 0;
    let aimed = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_entities':
          // Each update carries him closer to the drop. From below the lip he is out of sight.
          return { entities: [{ ...dog, distance: [1, 1.72, 2.72, 3.58][Math.min(reads++, 3)],
            recentlyHurt: hurt && reads > 1 }] };
        case 'get_inventory': return { selectedSlot: 0, slots: [] };
        case 'look':
          assert.equal(args.entityId, dog.id);
          aimed = true;
          return { pitch: 26 };
        case 'observe': return { inWorld: true, onGround: true, health: 20, threats: [],
          crosshair: aimed && reads < 3 ? { type: 'entity', id: dog.id } : { type: 'miss' } };
        case 'interact_entity':
          assert.equal(args.entityId, dog.id);
          assert.equal(hurt, false);
          dog.sitting = true;
          return { success: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await askCompanionToStay(action, dog.uuid), !hurt);
    assert.equal(dog.sitting, !hurt);
  }
});

test('zJ6X6a: use the current sighting and empty the selected slot before the dog runs over the edge', async () => {
  const { askCompanionToStay } = await import('./expedition-gear.mjs');
  const original = { id: 236, uuid: 'original', health: 12, sleeping: false, sitting: false, distance: 1.01 };
  const slots = Array.from({ length: 9 }, (_, slot) => ({ id: 'minecraft:stone', count: 1, slot }));
  const calls = [];
  const action = async (name, args) => {
    calls.push(name);
    switch (name) {
      case 'get_entities': return { entities: [original] };
      case 'get_inventory': return { selectedSlot: 0, mainHand: slots.find(s => s.slot === 0), slots };
      case 'click_slot':
        assert.equal(args.hotbar, 0);
        slots[0].slot = args.slot;
        return {};
      case 'select_slot': return {};
      case 'look': return { pitch: 28 };
      case 'observe': return { inWorld: true, onGround: true, health: 20, threats: [],
        crosshair: calls.length <= 6 ? { type: 'entity', id: original.id } : { type: 'miss' } };
      case 'interact_entity':
        assert.equal(args.entityId, original.id);
        original.sitting = true;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await askCompanionToStay(action, original.uuid, { seen: original }));
  assert.deepEqual(calls.slice(0, 7), ['get_inventory', 'click_slot', 'get_inventory', 'get_entities',
    'look', 'observe', 'interact_entity']);
});

test('67uzPr: step around a sheep that blocks the empty-hand follow cue', async () => {
  const { useEmptyHandOnCompanion } = await import('./expedition-gear.mjs');
  const dog = { id: 430, uuid: 'original', health: 12, sitting: true, sleeping: false,
    pos: [-34.45, 84, -0.46], distance: 2.05 };
  let position = { x: -32.6376, y: 84, z: 0.50004 };
  let blocked = false;
  let clicks = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { selectedSlot: 0, slots: [] };
      case 'get_entities': return { entities: [{ ...dog }] };
      case 'look': blocked = args.fastAim && position.x > -33; return {};
      case 'observe': return { inWorld: true, health: 20, onGround: true, position,
        crosshair: { type: 'entity', id: blocked ? 431 : 430 } };
      case 'get_blocks': return { cells: [-33, -34].map(x => ({ x, y: 83, z: 0, b: 'minecraft:grass_block' })) };
      case 'go_to':
        assert.deepEqual(args.pos, [-34, 84, 0]);
        position = { x: -33.5, y: 84, z: 0.5 };
        return { arrived: true };
      case 'interact_entity':
        assert.equal(blocked, false);
        assert.equal(args.entityId, 430);
        clicks++;
        dog.sitting = false;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await useEmptyHandOnCompanion(action, dog.uuid, { confirmSitChange: true }), true);
  assert.equal(clicks, 1);
});

test('qO90hu: recheck the empty hand if the approach equipped a sword before the stay cue', async () => {
  const { useEmptyHandOnCompanion } = await import('./expedition-gear.mjs');
  const dog = { id: 31, uuid: 'original', distance: 1.09, health: 12, sitting: false };
  const sword = { id: 'minecraft:diamond_sword', slot: 6, count: 1 };
  for (const changed of ['none', 'target', 'hand', 'cover', 'confirmed']) {
    let equipped = false;
    let looked = false;
    let clicks = 0;
    const action = async (name, args) => {
      if (name === 'get_inventory') return { mainHand: equipped ? sword : null,
        selectedSlot: equipped ? 6 : 0, slots: [sword] };
      if (name === 'get_entities') return { entities: [dog] };
      if (name === 'look') {
        looked = equipped = true;
        return {};
      }
      if (name === 'select_slot') {
        assert.ok(looked);
        assert.equal(args.slot, 0);
        equipped = false;
        return {};
      }
      if (name === 'observe') {
        const switched = looked && !equipped;
        if (switched && changed === 'hand') equipped = true;
        return { inWorld: true, onGround: true, health: 20, mainHand: equipped ? sword : null,
          crosshair: { id: switched && changed === 'target' ? 32 : dog.id } };
      }
      if (name === 'interact_entity') {
        assert.equal(equipped, false);
        assert.equal(args.entityId, dog.id);
        clicks++;
        return { success: true };
      }
      assert.fail(name);
    };
    const options = { inPlace: ['cover', 'confirmed'].includes(changed), confirmSitChange: changed === 'confirmed' };
    assert.equal(await useEmptyHandOnCompanion(action, dog.uuid, options), changed === 'none');
    assert.equal(looked, true);
    assert.equal(clicks, Number(changed === 'none'));
  }
});

test('x2UzGY: release Mushroom from a stance 3.04 blocks away, inside his hitbox reach', async () => {
  const { practiceCampRecall } = await import('./expedition-gear.mjs');
  const dog = { id: 17, uuid: 'original', health: 12, pos: [0.5, 64, 0.5] };
  const floor = Array.from({ length: 5 }, (_, x) => ({ x, y: 63, z: 0, b: 'minecraft:grass_block' }));
  let x = 1.5;
  let sitting = false;
  const events = [];
  const action = async (name) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y: 64, z: 0.5 },
        crosshair: { id: dog.id },
        threats: x > 3 ? [{ type: "minecraft:zombie", distance: 9.4, lineOfSight: true }] : [] };
      case 'get_entities': return { entities: [{ ...dog, sitting, distance: Math.abs(x - dog.pos[0]) }] };
      case 'get_blocks': return { cells: floor };
      case 'get_inventory': return stock();
      case 'look':
      case 'select_slot': return {};
      case 'go_to': x = 3.54; return { arrived: true, position: [x, 64, 0.5] };
      case 'interact_entity': sitting = !sitting; events.push(sitting ? 'stay' : 'release'); return { success: true };
      default: assert.fail(name);
    }
  };
  await practiceCampRecall(action, dog.uuid, [1, 64, 0], async state => events.push(state));
  assert.equal(events.at(-1), 'release');
  assert.equal(sitting, false);
});
