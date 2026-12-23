const test = require('node:test');
const assert = require('node:assert/strict');

// xntPl7: the sheep list at 20:08:54. The colors are illustrative: the old bridge did not report them.
const flock = [
  { id: 2645, distance: 23.04, color: 'gray' },
  { id: 2647, distance: 24.91, color: 'white' },
  { id: 2805, distance: 60.34, color: 'white' },
];
const holding = (...stacks) => ({ slots: stacks.map(([id, count]) => ({ id: `minecraft:${id}`, count })) });

test('hunts the color already carried before a nearer sheep of another color', async () => {
  const { pickWoolSheep } = await import('./expedition-home.mjs');
  assert.equal(pickWoolSheep(holding(['white_wool', 2]), flock).id, 2647);
});

test('D4hnVa: take the last wool locally when the flowers in reach can match the bed', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 3552, dimension: 'minecraft:overworld',
    position: { x: 172.5, y: 120, z: -32.63 } };
  const sheep = [
    { id: 105, type: 'minecraft:sheep', color: 'light_gray', pos: [167.35, 120, -31.51], distance: 5.24 },
    { id: 468, type: 'minecraft:sheep', color: 'white', pos: [187, 69, 41], distance: 90.64 },
  ];
  const flowers = [[171, 120, -34], [172, 121, -32], [170, 120, -32]]
    .map(([x, y, z]) => ({ x, y, z, b: 'minecraft:dandelion' }));
  const scout = (cells, ...supplies) => gatherWool(async (name, args) => {
    switch (name) {
      case 'get_inventory': return holding(['white_wool', 2], ...supplies);
      case 'observe': return player;
      case 'scan_blocks': return { matches: [] };
      case 'get_entities': return { entities: args.type === 'sheep' ? sheep : [sheep[0]] };
      case 'get_blocks':
        assert.ok(cells, 'Skip the flower survey when carried dye suffices');
        return { cells };
      case 'go_to': throw new Error(`Hunting ${args.entityId}`);
      default: assert.fail(name);
    }
  }, async () => false, undefined, async () => assert.fail('Still missing wool'), message => { throw new Error(message); });
  await assert.rejects(scout(flowers), /Hunting 105/);
  await assert.rejects(scout(flowers.slice(0, 2)), /Saw a sheep about 91 blocks away/);
  await assert.rejects(scout(null, ['light_gray_dye', 2]), /Hunting 105/);
});

test('follows the larger wool stack', async () => {
  const { pickWoolSheep } = await import('./expedition-home.mjs');
  assert.equal(pickWoolSheep(holding(['white_wool', 1], ['gray_wool', 2]), flock).id, 2645);
});

test('takes the nearest sheep with no wool, no match or an older bridge', async () => {
  const { pickWoolSheep } = await import('./expedition-home.mjs');
  assert.equal(pickWoolSheep(holding(), flock).id, 2645);
  assert.equal(pickWoolSheep(holding(['black_wool', 2]), flock).id, 2645);
  assert.equal(pickWoolSheep(holding(['white_wool', 2]), flock.map(({ color, ...sheep }) => sheep)).id, 2645);
});

test('passes over a sheared sheep, which has no wool to give', async () => {
  const { pickWoolSheep } = await import('./expedition-home.mjs');
  assert.equal(pickWoolSheep(holding(), [{ ...flock[0], sheared: true }, flock[1]]).id, 2647);
});

test('a matching lamb cannot contribute to a bed', async () => {
  const { pickWoolSheep } = await import('./expedition-home.mjs');
  const lamb = { ...flock[1], baby: true };
  const wool = holding(['white_wool', 2]);
  assert.equal(pickWoolSheep(wool, [lamb]), undefined);
  assert.equal(pickWoolSheep(wool, [lamb, flock[0], flock[2]]), flock[2]);
});

test('one living sheep supplies a bed across two clips after regrowth', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const sheep = { id: 7, sheared: false, type: 'minecraft:sheep', color: 'white', distance: 2, pos: [2, 70, 0] };
  const player = { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 3000,
    dimension: 'minecraft:overworld', position: { x: 0, y: 70, z: 0 }, crosshair: sheep };
  const stock = holding(['iron_ingot', 2], ['white_wool', 0]);
  let clips = 0;
  let fed = false;
  const pig = { ...sheep, id: 8, type: 'minecraft:pig' };
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return structuredClone(stock);
      case 'scan_blocks': return { matches: [] };
      case 'get_entities':
        if (args.type === 'item') return { entities: [] };
        if (args.type === 'sheep' && fed) sheep.sheared = false;
        return { entities: args.type === 'sheep' || fed ? [sheep] : [sheep, pig] };
      case 'select_slot': return { mainHand: stock.slots[args.slot] };
      case 'look':
        player.crosshair = args.entityId === pig.id ? pig : sheep;
        return true;
      case 'attack_entity':
        assert.equal(sheep.sheared, true);
        assert.equal(args.entityId, pig.id);
        fed = true;
        stock.slots.push({ id: 'minecraft:porkchop', count: 1, slot: 2 });
        return true;
      case 'interact_entity':
        assert.equal(args.entityId, sheep.id);
        assert.equal(sheep.sheared, false);
        sheep.sheared = true;
        stock.slots[1].count += ++clips;
        return { success: true };
      default: assert.fail(name);
    }
  };
  const craft = async (id, count) => {
    assert.deepEqual([id, count], ['minecraft:shears', 1]);
    stock.slots[0] = { id, count, slot: 0 };
  };
  assert.equal(await gatherWool(action, async () => false, undefined, craft, undefined, [],
    { prepareStoneKit: true }), 'white');
  assert.equal(clips, 2);
  assert.ok(fed);
});

test('a short flock justifies nearby iron only with a suitable pick and daylight', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const face = [209, 65, 247];
  for (const [tier, timeOfDay, size, expected] of [
    ['stone', 4000, 1, 1], ['wooden', 4000, 1, 0], ['stone', 11000, 1, 0], ['stone', 4000, 3, 0],
  ]) {
    const pick = { id: `minecraft:${tier}_pickaxe`, count: 1, maxDamage: 59 };
    const animals = Array.from({ length: size }, (_, id) => ({
      id, type: 'minecraft:sheep', pos: [215, 64, 247], distance: 4.5, color: 'white',
    }));
    const done = new Error('resumed scouting');
    let cuts = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { mainHand: pick, slots: [pick, { id: 'minecraft:raw_iron', count: cuts }] };
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay,
          dimension: 'minecraft:overworld', position: { x: 210.69, y: 64, z: 247.46 },
          crosshair: { type: 'block', pos: face, block: 'minecraft:iron_ore' } };
        case 'scan_blocks': return { matches: [] };
        case 'get_entities': return { entities: args.type === 'item' ? [] : animals };
        case 'get_blocks': return { cells: cuts ? [] : [{ x: 209, y: 65, z: 247, b: 'minecraft:iron_ore' }] };
        case 'look': return {};
        case 'break_block': assert.deepEqual(args.pos, face); cuts++; return { broken: true };
        case 'select_slot': return {};
        case 'go_to': throw done;
        default: assert.fail(name);
      }
    };
    await assert.rejects(gatherWool(action, async () => false, undefined, async () => assert.fail('no ingots'),
      undefined, [], { prepareStoneKit: true }), error => error === done);
    assert.equal(cuts, expected);
  }
});

test('smelt only the missing ingot and pack the stone kit before making shears', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const furnace = 'minecraft:furnace';
  const pick = 'minecraft:stone_pickaxe';
  const stock = holding(['furnace', 1], ['stone_pickaxe', 1], ['iron_ingot', 1], ['raw_iron', 2], ['coal', 1]);
  stock.slots.forEach((stack, slot) => { stack.slot = slot; });
  stock.slots[1].maxDamage = 131;
  const pos = [0, 70, 0];
  const ready = new Error('ready to shear');
  let placed = false;
  let firing = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 3000,
        dimension: 'minecraft:overworld', position: { x: -1.5, y: 70, z: 0.5 }, crosshair: { pos, block: furnace } };
      case 'get_inventory': return structuredClone(stock);
      case 'scan_blocks': return { matches: [] };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells: [{ x: 0, y: 69, z: 0, b: 'minecraft:stone' }] };
      case 'select_slot': return { mainHand: stock.slots[args.slot] };
      case 'place_block':
        assert.deepEqual(args.pos, pos);
        placed = true;
        stock.slots[0].count--;
        return { placed: true, blockAtPos: furnace };
      case 'interact_block': return { screenOpened: 'FurnaceScreen' };
      case 'get_container': return { type: furnace, containerId: 1,
        slots: firing ? [{ section: 'result', id: 'minecraft:iron_ingot', count: 1 }] : [] };
      case 'transfer_items':
        assert.equal(args.count, 1);
        stock.slots.find(stack => stack.id === args.item).count += args.to === 'player' ? 1 : -1;
        if (args.item === 'minecraft:coal') firing = true;
        return { moved: 1 };
      case 'stop':
      case 'look':
      case 'go_to': return {};
      case 'break_block':
        assert.ok(placed);
        placed = false;
        stock.slots[0].count++;
        return { broken: true };
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, async item => {
    assert.equal(item, 'minecraft:shears');
    assert.equal(stock.slots[1].id, pick);
    assert.deepEqual(stock.slots.map(stack => stack.count), [1, 1, 2, 1, 0]);
    throw ready;
  }, undefined, [], { prepareStoneKit: true }), error => error === ready);
});

test('an interaction without collected wool is not a successful clip', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 1, type: 'minecraft:sheep', distance: 2, pos: [2, 70, 0] };
  const shears = { id: 'minecraft:shears', count: 1, slot: 0 };
  let attempts = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [shears] };
      case 'select_slot': return { mainHand: shears };
      case 'get_entities': return { entities: args.type === 'item' ? [] : [sheep] };
      case 'observe': return { inWorld: true, onGround: true, position: { x: 0, y: 70, z: 0 }, crosshair: sheep };
      case 'look': return true;
      case 'interact_entity': attempts++; return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await hunt(action, sheep, () => true, undefined, undefined, { shear: true }), false);
  assert.equal(attempts, 1);
});
