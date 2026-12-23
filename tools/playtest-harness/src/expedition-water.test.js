const assert = require('node:assert/strict');
const test = require('node:test');
const water = import('./expedition-water.mjs');

function channel(firstDry, bank = 'grass_block') {
  const cells = [];
  for (let x = -3; x <= 26; x++) {
    for (let z = -2; z <= 2; z++) {
      const kind = x <= 0 ? 'sand' : x < firstDry ? 'water' : bank;
      cells.push({ x, y: 62, z, b: `minecraft:${kind}` });
    }
  }
  return cells;
}

test('water scouting distinguishes a river crossing, mycelium bank and open ocean', async () => {
  const { surveyVoyages } = await water;
  const take = (cells, origin = [0.5, 63, 0.5]) =>
    surveyVoyages(cells, origin, [28, 63, 0.5]).find(route => Math.abs(route.yaw + 90) < 1);
  assert.deepEqual(take(channel(8))?.bank, [8, 63, 0]);
  assert.deepEqual(take(channel(19, 'mycelium'))?.bank, [19, 63, 0]);
  assert.deepEqual(take(channel(Infinity)), { yaw: -90, launch: [1, 62, 0], distance: 24 });
  assert.deepEqual(take(channel(19), [2.5, 62.5, 0.5])?.bank, [19, 63, 0]);
});

test('water scouting drops a corridor with a column that blocks the surface', async () => {
  const { surveyVoyages } = await water;
  const cells = channel(8);
  cells.push({ x: 4, y: 63, z: 0, b: 'minecraft:stone' });
  const routes = surveyVoyages(cells, [0.5, 63, 0.5], [28, 63, 0.5]);
  assert.ok(!routes.some(route => route.yaw === -90));
});

test('N4TkAD uses five matching planks in an empty workbench when the boat recipe is locked', async () => {
  const { boatGrid } = await water;
  const used = [];
  const planks = 'minecraft:oak_planks', boat = 'minecraft:oak_boat';
  const source = { slot: 37, section: 'player', id: planks, count: 5 };
  assert.ok(await boatGrid(async (name, args) => {
    if (name === 'get_container') return { slots: used.length < 5 ? [source] : [{slot:0,id:boat}] };
    if (name === 'get_inventory') return {slots:[{id:boat}]};
    if (args.action === 'right') used.push(args.slot);
    return {carried:{id:planks}};
  }, {boat, planks}));
  assert.deepEqual(used, [1,3,4,5,6]);
});

test('a low ceiling over water is not a breathing route', async () => {
  const { surveyVoyages } = await water;
  const cells = channel(8);
  cells.push({ x: 4, y: 64, z: 0, b: 'minecraft:stone' });
  assert.ok(!surveyVoyages(cells, [0.5, 63, 0.5], [28, 63, 0.5]).some(route => route.yaw === -90));
});

test('never punch a boat still carrying Mushroom, even when it is close', async () => {
  const { recoverBoat } = await water;
  const boat = { id: 2, uuid: 'hull', distance: 1, pos: [3, 63, 0] };
  const action = async name => {
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') return { entities: [boat] };
    assert.fail(name);
  };
  for (const state of [{}, { boat: 'hull', passengers: ['original'] }, { boat: 'other', passengers: [] }]) {
    assert.equal(await recoverBoat(action, boat, 'minecraft:oak_boat', async () => state), false);
  }
});

test('a stripped log and one matching plank are enough wood to plan a boat at a table', async () => {
  const { traverseWater } = await water;
  const crafts = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: channel(16) };
    if (name === 'get_inventory') return { slots: [
      { id: 'minecraft:crafting_table', count: 1 }, { id: 'minecraft:oak_planks', count: 1 },
      { id: 'minecraft:stripped_oak_log', count: 1 },
    ] };
    assert.equal(name, 'craft');
    crafts.push(args);
    return { success: false }; // Stop before placing the table.
  };
  const player = { position: { x: 0.5, y: 63, z: 0.5 }, inWorld: true, health: 20, onGround: true, air: 300 };
  await traverseWater(action, player, [28, 63, 0.5], undefined, [], { close() {} }, () => {});
  assert.deepEqual(crafts, [{ item: 'minecraft:oak_planks', count: 4 }]);
});

test('a carried bamboo raft is selected for Mushroom rather than crafting a boat', async () => {
  const { traverseWater } = await water;
  const player = { position: { x: 0.5, y: 63, z: 0.5 }, inWorld: true, health: 20, onGround: true, air: 300 };
  const raft = 'minecraft:bamboo_raft';
  const stock = [
    { id: 'minecraft:oak_chest_boat', count: 1, slot: 0 },
    { id: 'minecraft:bamboo_chest_raft', count: 1, slot: 1 },
    { id: raft, count: 1, slot: 2 },
    { id: 'minecraft:crafting_table', count: 1, slot: 3 },
    { id: 'minecraft:oak_planks', count: 1, slot: 4 },
    { id: 'minecraft:stripped_oak_log', count: 1, slot: 5 },
  ];
  let dogQueries = 0;
  const calls = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: channel(16) };
    if (name === 'get_inventory') return { slots: stock };
    if (name === 'get_entities' && args.type === 'mushroom_yorkie:mushroom_yorkie') {
      // Verify the normal prelaunch selection, then stop at the missing-dog guard.
      return { entities: dogQueries++ ? [] : [{ uuid: 'original', health: 12, distance: 2 }] };
    }
    if (name === 'observe') return player;
    calls.push([name, args]);
    if (name === 'get_entities') return { entities: [] };
    if (name === 'select_slot') return { mainHand: stock[args.slot] };
    return { success: false };
  };
  let closed = false;
  assert.equal(await traverseWater(action, player, [28, 63, 0.5], 'original', [], {
    close() { closed = true; },
  }, () => {}), false);
  assert.deepEqual(calls, [
    ['get_entities', { type: raft, radius: 8 }],
    ['select_slot', { slot: 2 }],
  ]);
  assert.equal(closed, true);
});

test('single-seat chest watercraft cannot commit to a long crossing with Mushroom', async () => {
  const { traverseWater } = await water;
  const player = { position: { x: 0.5, y: 63, z: 0.5 }, inWorld: true, health: 20, onGround: true, air: 300 };
  const slots = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak']
    .map(wood => ({ id: `minecraft:${wood}_chest_boat`, count: 1 }));
  slots.push({ id: 'minecraft:bamboo_chest_raft', count: 1 });
  const action = async name => {
    if (name === 'get_blocks') return { cells: channel(16) };
    if (name === 'get_inventory') return { slots };
    assert.fail(name);
  };
  assert.equal(await traverseWater(action, player, [28, 63, 0.5], 'original', [], {}, () => {
    assert.fail('A one-seat vessel should not start a two-passenger launch');
  }), false);
});
