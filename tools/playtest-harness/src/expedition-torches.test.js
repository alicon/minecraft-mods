const test = require('node:test');
const assert = require('node:assert/strict');

test('craftTorchBatch never crafts sticks when there is no coal or charcoal (#584, #644)', async () => {
  const { craftTorchBatch } = await import('./expedition-torches.mjs');
  const crafts = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') {
      return { slots: [{ slot: 0, id: 'minecraft:oak_planks', count: 8 }, { slot: 1, id: 'minecraft:torch', count: 4 }] };
    }
    if (name === 'craft') {
      crafts.push(args);
      return { success: true };
    }
    assert.fail(`Unexpected action: ${name}`);
  };
  assert.equal(await craftTorchBatch(action), false);
  assert.deepEqual(crafts, []);
});

test('craftTorchBatch converts carried logs to planks and sticks when crafting torches from coal (#584)', async () => {
  const { craftTorchBatch } = await import('./expedition-torches.mjs');
  const slots = [
    { slot: 0, id: 'minecraft:coal', count: 4 },
    { slot: 1, id: 'minecraft:oak_log', count: 2 },
  ];
  const crafts = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: slots.map(s => ({ ...s })) };
    if (name === 'craft') {
      crafts.push(args.item);
      if (args.item === 'minecraft:oak_planks') {
        slots[1].count -= 1;
        slots.push({ slot: 2, id: 'minecraft:oak_planks', count: 4 });
        return { success: true };
      }
      if (args.item === 'minecraft:stick') {
        const planks = slots.find(s => s.id === 'minecraft:oak_planks');
        planks.count -= 2;
        slots.push({ slot: 3, id: 'minecraft:stick', count: 4 });
        return { success: true };
      }
      if (args.item === 'minecraft:torch') {
        slots[0].count -= 1;
        const sticks = slots.find(s => s.id === 'minecraft:stick');
        sticks.count -= 1;
        slots.push({ slot: 4, id: 'minecraft:torch', count: 4 });
        return { success: true };
      }
    }
    assert.fail(`Unexpected action: ${name}`);
  };
  assert.equal(await craftTorchBatch(action), true);
  assert.deepEqual(crafts, ['minecraft:oak_planks', 'minecraft:stick', 'minecraft:torch']);
});

test('hasShelterLightingSupplies recognizes coal plus logs without pre-crafted planks (#584)', async () => {
  const { hasShelterLightingSupplies } = await import('./expedition-home.mjs');
  assert.equal(hasShelterLightingSupplies({
    slots: [
      { slot: 0, id: 'minecraft:coal', count: 2 },
      { slot: 1, id: 'minecraft:spruce_log', count: 1 },
    ],
  }), true);
  assert.equal(hasShelterLightingSupplies({
    slots: [{ slot: 0, id: 'minecraft:oak_planks', count: 8 }],
  }), false);
});

test('lightPassage skips crafting batches when torches are below reserve but no coal or charcoal is carried (#644)', async () => {
  const { lightPassage } = await import('./expedition-home.mjs');
  const crafts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
          position: { x: 0.5, y: 20, z: 0.5 }, threats: [] };
      case 'get_blocks':
        return { cells: [{ x: 1, y: 20, z: 0, b: 'minecraft:torch' }], stats: { unloadedChunks: 0 } };
      case 'get_inventory':
        return { slots: [{ slot: 0, id: 'minecraft:torch', count: 4 }, { slot: 1, id: 'minecraft:oak_planks', count: 16 }] };
      case 'craft':
        crafts.push(args);
        return { success: true };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  await lightPassage(action, { anyDimension: true, reserve: 16, smelt: false });
  assert.deepEqual(crafts, []);
});

test('a cave air cell above masonry is open for placement, a wall torch or liquid is not', async () => {
  const { nearbyBuildingSpots } = await import('./expedition-navigation.mjs');
  const cells = ['cave_air', 'wall_torch', 'water', 'lava', 'torch'].flatMap((id, i) => [
    { x: 2, y: 39, z: i - 2, b: 'minecraft:stone_bricks' },
    { x: 2, y: 40, z: i - 2, b: 'minecraft:' + id },
  ]);
  assert.deepEqual(nearbyBuildingSpots(cells, { x: 0.5, y: 40, z: 0.5 }, false), [[2, 40, -2]]);
});

test('8T21t8: put down a carried torch behind cover without stopping to craft', async () => {
  const { lightPassage, safeToLightShelter } = await import('./expedition-home.mjs');
  const hidden = { type: 'minecraft:skeleton', distance: 10.2, lineOfSight: false };
  const player = { inWorld: true, onGround: true, position: { x: -15.5, y: -44, z: -47.5 },
    dimension: 'minecraft:overworld', health: 20, threats: [hidden] };
  const spot = [-14, -44, -48];
  assert.equal(safeToLightShelter(player), false, 'Wait for quiet before longer work');
  for (const [next, expected] of [
    [hidden, spot], [{ ...hidden, lineOfSight: true }, undefined],
    [{ ...hidden, distance: 7 }, undefined], [{ distance: 10.2 }, undefined],
  ]) {
    let observations = 0;
    const action = async name => {
      if (name === 'observe') return observations++ ? { ...player, threats: [next] } : player;
      if (name === 'get_blocks') return { cells: observations > 1 ? [{ b: 'minecraft:torch' }] : [] };
      if (name === 'get_inventory') return { slots: [{ id: 'minecraft:torch', count: 1 },
        { id: 'minecraft:coal', count: 8 }, { id: 'minecraft:stick', count: 4 }] };
      assert.fail(name);
    };
    const lit = await lightPassage(action, { reserve: 8, placeTorch: () => {
      assert.ok(expected);
      return spot;
    } });
    assert.deepEqual(lit, expected);
  }
});

test('a verified wall torch lights the route without spending another torch (UqTTWU)', async () => {
  const { lightPassage } = await import('./expedition-home.mjs');
  const stack = { slot: 0, id: 'minecraft:torch', count: 8 };
  const cells = [2, 3].map(x => ({ x, y: 30, z: 0, b: 'minecraft:stone' }));
  const placements = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
          position: { x: 0.5, y: 31, z: 0.5 }, threats: [] };
      case 'get_blocks':
        return { cells, stats: { unloadedChunks: 0 } };
      case 'get_inventory':
      case 'select_slot':
        return { selectedSlot: 0, mainHand: stack, slots: [stack] };
      case 'place_block': {
        placements.push(args.pos);
        const [x, y, z] = args.pos;
        cells.push({ x, y, z, b: 'minecraft:wall_torch' });
        return { placed: true, blockAtPos: 'minecraft:wall_torch' };
      }
      default: assert.fail(name);
    }
  };
  const lit = await lightPassage(action);
  assert.deepEqual(placements, [[2, 31, 0]]);
  assert.deepEqual(lit, placements[0]);
});

test('U9LzKq: a torch two blocks across and two back is four steps from the junction', async () => {
  const { lightPassage } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20,
    position: { x: -5.5, y: -48, z: -47.5 }, threats: [] };
  const spot = [-7, -48, -48];
  for (const [x, expected] of [[-7, undefined], [-8, spot]]) {
    const action = async (name, args) => {
      if (name === 'observe') return player;
      if (name === 'get_inventory') return { slots: [{ id: 'minecraft:torch', count: 29 }] };
      if (name === 'get_blocks') return { cells: [args.center === spot
        ? { x: -7, y: -48, z: -48, b: 'minecraft:torch' } : { x, y: -48, z: -50, b: 'minecraft:torch' }] };
      assert.fail(name);
    };
    assert.deepEqual(await lightPassage(action, { reserve: 8, placeTorch: () => spot }), expected);
  }
});

test('z3eaox: stop lighting when the skeleton sees us before or during the torch swap', async () => {
  const { lightPassage } = await import('./expedition-home.mjs');
  for (const exposedAt of [3, 4]) {
    let reads = 0;
    const action = async name => {
      if (name === 'observe') {
        const distance = [14.4, 14, 13.9, 13][reads++];
        return { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 17,
          position: { x: 64.54, y: 93, z: 267.5 },
          threats: [{ type: 'minecraft:skeleton', distance, lineOfSight: reads >= exposedAt }] };
      }
      if (name === 'get_inventory') {
        assert.ok(reads < exposedAt, 'Do not equip a torch under fire');
        return { selectedSlot: 0, slots: [{ slot: 0, id: 'minecraft:torch', count: 1 }] };
      }
      if (name === 'select_slot') return { mainHand: { id: 'minecraft:torch' } };
      if (name === 'get_blocks') return { cells: [{ x: 65, y: 92, z: 267, b: 'minecraft:stone' }] };
      assert.fail(name);
    };
    assert.equal(await lightPassage(action, { anyDimension: true, reserve: 16, smelt: false }), undefined);
    assert.equal(reads, exposedAt);
  }
});

test('KWYPwW: light the stair after a dry landing but skip a wet one', async () => {
  const { lightPassage } = await import('./expedition-home.mjs');
  const torch = { slot: 0, id: 'minecraft:torch', count: 3 };
  const falling = { inWorld: true, dimension: 'minecraft:overworld', health: 20, onGround: false,
    position: { x: 13.4343, y: 59.9216, z: -71.5 }, threats: [] };
  for (const inWater of [false, true]) {
    const landed = { ...falling, onGround: true, inWater, position: { x: 13.639, y: 59, z: -71.5 } };
    const cells = [{ x: 12, y: 59, z: -72, b: 'minecraft:granite' }];
    let observations = 0;
    const action = async (name, args) => {
      if (name === 'observe') return observations++ ? landed : falling;
      assert.ok(observations >= 2 && !inWater, 'Wait for dry footing before starting torch work');
      if (name === 'get_blocks') return { cells };
      if (name === 'get_inventory') return { slots: [torch] };
      if (name === 'select_slot') return { mainHand: torch };
      assert.equal(name, 'place_block');
      assert.deepEqual(args.pos, [12, 60, -72]);
      cells.push({ x: 12, y: 60, z: -72, b: torch.id });
      return { placed: true, blockAtPos: torch.id };
    };
    const lit = await lightPassage(action, { anyDimension: true, reserve: 16, smelt: false });
    assert.deepEqual(lit, inWater ? undefined : [12, 60, -72]);
  }
});

test('WtGZcT: light a narrow staircase from the adjacent tread', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const stack = { slot: 0, id: 'minecraft:torch', count: 8 };
  const position = { x: -166.49997960664012, y: 81, z: -165.5507268770272 };
  const cells = [
    { x: -167, y: 80, z: -166, b: 'minecraft:stone' },
    { x: -167, y: 79, z: -165, b: 'minecraft:stone' },
  ];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { position, onGround: true };
      case 'get_inventory':
      case 'select_slot': return { selectedSlot: 0, mainHand: stack, slots: [stack] };
      case 'get_blocks': return { cells };
      case 'place_block':
        assert.deepEqual(args.pos, [-167, 80, -165]);
        return { placed: true, blockAtPos: stack.id };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await placeBeside(action, stack.id, { required: false }), [-167, 80, -165]);
});

test('oaqcUm: mark the dark stair with the held torch only while the creeper stays screened', async () => {
  const { lightPassage } = await import('./expedition-home.mjs');
  const { rightWallTorch } = await import('./expedition-cave-route.mjs');
  const torch = { id: 'minecraft:torch', count: 39, slot: 0 };
  const creeper = { type: 'minecraft:creeper', distance: 5.5, lineOfSight: false };
  const player = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    position: { x: 118.77, y: -20, z: 40.5 }, selectedSlot: 0, mainHand: torch, threats: [creeper] };
  const wall = { x: 118, y: -19, z: 41, b: 'minecraft:deepslate' };
  const marker = { x: 118, y: -19, z: 40, b: 'minecraft:wall_torch' };
  for (const [change, expected] of [[{}, true], [{ lineOfSight: true }, false], [{ lineOfSight: undefined }, false],
    [{ hissing: true }, false], [{ distance: 4.4 }, false], [{ type: 'minecraft:warden' }, false]]) {
    let checks = 0;
    const clicks = [];
    const action = async (name, args) => {
      if (name === 'observe') return checks++ ? { ...player, threats: [{ ...creeper, ...change }] } : player;
      if (name === 'get_inventory') return { slots: [torch] };
      if (name === 'get_blocks') {
        assert.deepEqual(args.center, clicks.length ? [118, -19, 40] : [118, -20, 40]);
        return { cells: clicks.length ? [marker] : [wall] };
      }
      if (name === 'interact_block') {
        clicks.push(args);
        return { success: true };
      }
      assert.fail(name);
    };
    const lit = await lightPassage(action, { reserve: 12, smelt: false,
      wallTorch: (cells, here) => rightWallTorch(cells, here, [1, 0]) });
    assert.deepEqual(clicks, expected ? [{ pos: [118, -19, 41], face: 'north' }] : []);
    assert.deepEqual(lit, expected ? [118, -19, 40] : undefined);
  }
});

test('SAdMCH: one hotbar click behind cover, recheck sight before placing', async () => {
  const { lightCoveredStep } = await import('./expedition-home.mjs');
  const zombie = { type: 'minecraft:zombie', distance: 5, lineOfSight: false };
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 5.42, y: 103, z: -21.43 },
    threats: [zombie, { type: 'minecraft:skeleton', distance: 10, lineOfSight: false }] };
  const torch = 'minecraft:torch';
  for (const [change, slot, expected] of [[{}, 0, true], [{ lineOfSight: true }, 0, false],
    [{ distance: 4 }, 0, false], [{ type: 'minecraft:creeper' }, 0, false], [{}, 9, false]]) {
    let clicks = 0;
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells: [{ x: 5, y: 103, z: -21, b: 'minecraft:stone' }] };
      if (name === 'select_slot') return { mainHand: { id: torch } };
      if (name === 'observe') return { ...player, mainHand: { id: torch }, threats: [{ ...zombie, ...change }] };
      assert.equal(name, 'place_block');
      assert.deepEqual(args.pos, [5, 104, -21]);
      clicks++;
      return { placed: true, blockAtPos: torch };
    };
    const spot = await lightCoveredStep(action, player, { slots: [{ id: torch, count: 2, slot }] });
    assert.equal(Boolean(spot), expected);
    assert.equal(clicks, Number(expected));
  }
});

test('stripped dark oak gives ordinary dark oak planks for torch sticks', async () => {
  const { craftTorchPlanks } = await import('./expedition-torches.mjs');
  assert.ok(await craftTorchPlanks(async (name, args) => {
    assert.equal(name, 'craft');
    assert.deepEqual(args, { item: 'minecraft:dark_oak_planks', count: 4 });
    return { success: true };
  }, 'minecraft:stripped_dark_oak_log'));
});
