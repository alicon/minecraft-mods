const assert = require('node:assert/strict');
const test = require('node:test');

const stack = (item, count = 1, damage, maxDamage) => ({ id: `minecraft:${item}`, count, damage, maxDamage });

test('the End kit accounts for crafting batches, damaged weapons and room for a furnace', async () => {
  const { endKitNeeds } = await import('./expedition-end-kit.mjs');
  const needs = endKitNeeds({ slots: [
    stack('bow', 1, 325, 384), stack('iron_sword', 1, 225, 250), stack('arrow', 9),
    stack('water_bucket'), stack('bucket'), stack('feather', 1), stack('string', 2),
    stack('flint', 1), stack('stick', 2), stack('cobblestone', 32), stack('cooked_beef', 2), stack('mutton', 5),
  ] }, 96, 4);
  assert.deepEqual(needs, {
    bow: true, sword: true, batches: 22, food: 2, rawFood: 5, flint: 21,
    feathers: 21, string: 1, sticks: 24, water: 1, blocks: 10,
  });
});

test('multiple carried ammo and ration stacks satisfy the End kit without recrafting', async () => {
  const { endKitNeeds } = await import('./expedition-end-kit.mjs');
  const needs = endKitNeeds({ slots: [
    stack('bow', 1, 2, 384), stack('stone_sword', 1, 1, 131),
    stack('arrow', 64), stack('arrow', 32), stack('water_bucket'), stack('water_bucket'),
    stack('cooked_chicken', 10), stack('bread', 6), stack('cobblestone', 32),
  ] });
  assert.deepEqual(needs, {
    bow: false, sword: false, batches: 0, food: 0, rawFood: 0, flint: 0,
    feathers: 0, string: 0, sticks: 0, water: 0, blocks: 0,
  });
});

test('the fortress kit crafts a bow and keeps the original dog and one-bucket portal gear', async () => {
  const { prepareFortressCombatKit } = await import('./expedition-end-kit.mjs');
  const slots = [stack('water_bucket'), stack('stone_sword', 1, 26, 131), stack('arrow', 30),
    stack('stick', 3), stack('string', 3), stack('cooked_beef', 6), stack('cobblestone', 32),
    stack('crafting_table')].map((item, slot) => ({ ...item, slot }));
  let selectedSlot = 0;
  let table;
  let screenOpen = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { selectedSlot, slots: slots.filter(item => item.count) };
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20,
        position: { x: 0.5, y: 64, z: 0.5 }, timeOfDay: 6000 };
      case 'get_entities': return { entities: [{ uuid: 'original', health: 12 }] };
      case 'get_blocks':
        if (table && String(args.center) === String(table)) {
          return { cells: [{ x: table[0], y: table[1], z: table[2], b: 'minecraft:crafting_table' }] };
        }
        return { cells: [{ x: -2, y: 63, z: 0, b: 'minecraft:stone' }] };
      case 'select_slot': selectedSlot = args.slot; return { mainHand: slots[selectedSlot] };
      case 'place_block':
        assert.equal(slots[selectedSlot].id, 'minecraft:crafting_table');
        table = args.pos;
        slots[selectedSlot].count--;
        return { placed: true, blockAtPos: 'minecraft:crafting_table' };
      case 'interact_block':
        assert.deepEqual(args.pos, table);
        screenOpen = true;
        return { screenOpened: 'CraftingScreen' };
      case 'stop': assert.equal(args.closeScreen, true); screenOpen = false; return {};
      default: assert.fail(`Unexpected action ${name}`);
    }
  };
  const craft = async (id, amount) => {
    assert.equal(id, 'minecraft:bow');
    assert.equal(amount, 1);
    assert.ok(screenOpen);
    slots[3].count -= 3;
    slots[4].count -= 3;
    slots.push({ ...stack('bow', 1, 0, 384), slot: slots.length });
  };
  await prepareFortressCombatKit(action, craft, 'original');
  assert.ok(slots.some(item => item.id === 'minecraft:bow' && item.count === 1));
  assert.equal(slots.filter(item => item.id === 'minecraft:water_bucket').length, 1);
});

test('the expedition fills its second bucket even when water and stacked empties are already carried', async () => {
  const { prepareEndCombatKit } = await import('./expedition-end-kit.mjs');
  const slots = [
    stack('stone_sword', 1, 1, 131), stack('bow', 1, 2, 384), stack('arrow', 4),
    stack('cooked_beef', 2), stack('cobblestone', 32), stack('water_bucket'), stack('bucket', 2),
  ].map((item, slot) => ({ ...item, slot }));
  let selectedSlot = 0;
  const source = [2, 63, 0];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { selectedSlot, slots: slots.map(item => ({ ...item })) };
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20,
        position: { x: 0.5, y: 64, z: 0.5 }, timeOfDay: 6000 };
      case 'scan_blocks': return { waterSourcesOnly: true, matches: [{ name: 'minecraft:water', positions: [source] }] };
      case 'select_slot':
        selectedSlot = args.slot;
        return { mainHand: slots.find(item => item.slot === selectedSlot) };
      case 'look':
        assert.deepEqual(args.at, source);
        return {};
      case 'use_item': {
        const empty = slots.find(item => item.slot === selectedSlot);
        assert.equal(empty.id, 'minecraft:bucket');
        empty.count--;
        slots.push({ ...stack('water_bucket'), slot: 10 });
        return { success: true, mainHand: empty };
      }
      case 'get_entities':
        return { entities: [{ uuid: 'original', health: 12 }] };
      default: assert.fail(`Unexpected action ${name}`);
    }
  };
  await prepareEndCombatKit(action, () => assert.fail('All other gear is stocked'), 'original',
    async () => {}, { arrows: 4, rations: 2 });
  assert.equal(slots.filter(stack => stack.id === 'minecraft:water_bucket').length, 2);
});

test('End preparation crafts a missing bucket from iron and fills it', async () => {
  const { prepareEndCombatKit } = await import('./expedition-end-kit.mjs');
  const slots = [stack('water_bucket'), stack('iron_ingot', 3), stack('oak_planks', 4),
    stack('stone_sword', 1, 1, 131), stack('bow', 1, 2, 384), stack('arrow', 4),
    stack('cooked_beef', 2), stack('cobblestone', 32)].map((item, slot) => ({ ...item, slot }));
  let selectedSlot = 0;
  let screenOpen = false;
  let table;
  const source = [2, 63, 0];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { selectedSlot, slots: slots.filter(item => item.count > 0).map(item => ({ ...item })) };
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20,
        position: { x: 0.5, y: 64, z: 0.5 }, timeOfDay: 6000 };
      case 'get_blocks':
        if (table && String(args.center) === String(table)) {
          return { cells: [{ x: table[0], y: table[1], z: table[2], b: 'minecraft:crafting_table' }] };
        }
        return { cells: [{ x: -2, y: 63, z: 0, b: 'minecraft:stone' }] };
      case 'select_slot':
        selectedSlot = args.slot;
        return { mainHand: slots[selectedSlot] };
      case 'place_block':
        assert.equal(slots[selectedSlot].id, 'minecraft:crafting_table');
        table = args.pos;
        slots[selectedSlot].count--;
        return { placed: true, blockAtPos: 'minecraft:crafting_table' };
      case 'interact_block':
        assert.deepEqual(args.pos, table);
        screenOpen = true;
        return { screenOpened: 'CraftingScreen' };
      case 'stop':
        assert.equal(args.closeScreen, true);
        screenOpen = false;
        return {};
      case 'scan_blocks':
        return { waterSourcesOnly: true, matches: [{ name: 'minecraft:water', positions: [source] }] };
      case 'look':
        assert.deepEqual(args.at, source);
        return {};
      case 'use_item':
        assert.equal(slots[selectedSlot].id, 'minecraft:bucket');
        slots[selectedSlot].id = 'minecraft:water_bucket';
        return { success: true, mainHand: slots[selectedSlot] };
      case 'get_entities': return { entities: [{ uuid: 'original', health: 12 }] };
      default: assert.fail(`Unexpected action ${name}`);
    }
  };
  const crafted = [];
  const craft = async (id, amount) => {
    assert.equal(amount, 1);
    if (id === 'minecraft:crafting_table') slots[2].count -= 4;
    else {
      assert.equal(id, 'minecraft:bucket');
      assert.equal(screenOpen, true);
      slots[1].count -= 3;
    }
    const slot = slots.findIndex(item => item.count === 0);
    assert.ok(slot >= 0);
    slots[slot] = { id, count: 1, slot };
    crafted.push(id);
  };
  await prepareEndCombatKit(action, craft, 'original', async () => {}, { arrows: 4, rations: 2 });
  assert.deepEqual(crafted, ['minecraft:crafting_table', 'minecraft:bucket']);
  assert.equal(slots.filter(item => item.id === 'minecraft:water_bucket' && item.count > 0).length, 2);
});

test('overworld departure can fill one reachable source without turning it into a new scouting trip', async () => {
  const { fillExpeditionBuckets } = await import('./expedition-end-kit.mjs');
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  for (const source of [[2, 63, 0], [5, 63, 0]]) {
    const inventory = { selectedSlot: 1, slots: [stack('bucket', 1, 2)] };
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return followScent({ inWorld: true, onGround: true, dimension: 'minecraft:overworld',
          health: 20, position: { x: 0.5, y: 64, z: 0.5 }, timeOfDay: 6000 }, 'scout');
        case 'scan_blocks':
          assert.equal(args.radius, 6);
          assert.equal(args.waterSourcesOnly, true);
          return { waterSourcesOnly: true, matches: [{ name: 'minecraft:water', positions: [source] }] };
        case 'get_inventory': return { ...inventory, slots: [...inventory.slots] };
        case 'select_slot':
          inventory.selectedSlot = args.slot;
          return { mainHand: inventory.slots.find(item => item.slot === args.slot) };
        case 'look':
          assert.deepEqual(args.at, source);
          return {};
        case 'use_item':
          inventory.slots[0] = stack('water_bucket', 1, 2);
          return { success: true };
        default: assert.fail(`Unexpected scouting action ${name}`);
      }
    };
    const followScent = createScentFollower({ action, now: () => 1,
      readNotice: () => ({ at: 1, target: 'structure.mushroom_yorkie.mineshaft' }) });
    assert.equal(await fillExpeditionBuckets(action, 1, { nearbyOnly: true }), source[0] === 2);
    assert.equal(inventory.slots[0].id, source[0] === 2 ? 'minecraft:water_bucket' : 'minecraft:bucket');
  }
});

test('fillExpeditionBuckets descends from an elevated camp plateau to river water more than 6 blocks below', async () => {
  const { fillExpeditionBuckets } = await import('./expedition-end-kit.mjs');
  const river = [10, 62, 0];
  let pos = { x: 0.5, y: 78, z: 0.5 };
  const inventory = { selectedSlot: 0, slots: [{ id: 'minecraft:bucket', count: 1, slot: 0 }] };
  const descended = new Error('Stepped down toward river below plateau');
  const ramp = [
    ...Array.from({ length: 14 }, (_, z) => Array.from({ length: 11 }, (_, i) => ({ x: i - 8, y: 77, z: -z - 1, b: 'minecraft:grass_block' }))).flat(),
    ...Array.from({ length: 18 }, (_, x) => ({ x, y: 77 - x, z: 0, b: 'minecraft:grass_block' })),
  ];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20, position: pos, timeOfDay: 4000 };
      case 'scan_blocks':
        return { waterSourcesOnly: true, matches: args.radius >= 14 ? [{ name: 'minecraft:water', positions: [river] }] : [] };
      case 'get_blocks': return { cells: ramp };
      case 'go_to':
        assert.ok(args.pos[0] > 0 && args.pos[1] < 78, `Expected directed descent toward river, got ${args.pos}`);
        throw descended;
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await assert.rejects(fillExpeditionBuckets(action, 1), error => error === descended);
});
