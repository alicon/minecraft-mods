const assert = require('node:assert/strict');
const test = require('node:test');

test('jcV6UD: turn mined cobblestone into a pick on the trail and save three planks for the bed', async () => {
  const { upgradeScoutingPickaxe } = await import('./expedition-workbench.mjs');
  const table = 'minecraft:crafting_table';
  const stick = 'minecraft:stick';
  const pick = 'minecraft:stone_pickaxe';
  const slots = [
    { slot: 0, id: table, count: 1 }, { slot: 1, id: stick, count: 1 },
    { slot: 2, id: 'minecraft:oak_planks', count: 5 }, { slot: 3, id: 'minecraft:cobblestone', count: 3 },
    { slot: 4, id: 'minecraft:wooden_pickaxe', count: 1, damage: 56, maxDamage: 59 },
  ];
  const player = { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20,
    position: { x: -1.5, y: 118, z: 40.5 }, timeOfDay: 9192, threats: [] };
  const pos = [0, 118, 40];
  let placed = false;
  const crafted = [];
  const inventory = () => ({ mainHand: placed ? undefined : slots[0], selectedSlot: 0,
    slots: placed ? slots.slice(1) : slots });
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
      case 'select_slot': return inventory();
      case 'observe': return { ...player, crosshair: { pos, block: table } };
      case 'get_blocks': return { cells: placed ? [{ x: 0, y: 118, z: 40, b: table }]
        : [{ x: 0, y: 117, z: 40, b: 'minecraft:stone' }] };
      case 'place_block':
        assert.deepEqual(args.pos, pos);
        placed = true;
        return { placed: true, blockAtPos: table };
      case 'interact_block': return { screenOpened: 'CraftingScreen' };
      case 'stop':
      case 'look': return {};
      case 'break_block':
        assert.deepEqual(args.pos, pos);
        placed = false;
        return { broken: true };
      default: assert.fail(name);
    }
  };
  const craft = async (item, count) => {
    crafted.push([item, count]);
    if (item === stick) {
      slots[2].count -= 2;
      slots[1].count += 4;
    } else {
      assert.ok(placed);
      slots.push({ slot: 5, id: pick, count: 1, maxDamage: 131 });
    }
  };
  const upgrade = (state = player) => upgradeScoutingPickaxe(action, craft, state, inventory());
  slots[2].count = 4;
  assert.equal(await upgrade(), false);
  slots[2].count = 5;
  assert.equal(await upgrade({ ...player, timeOfDay: 13300 }), false);
  assert.equal(await upgrade({ ...player, threats: [{ distance: 5, lineOfSight: true }] }), false);
  assert.equal(await upgrade(), true);
  assert.equal(placed, false);
  assert.equal(slots[2].count, 3);
  assert.equal(await upgrade(), false);
  assert.deepEqual(crafted, [[stick, 4], [pick, 1]]);
});

test('SeQQkz keeps the active workbench break after the bridge reply expires', async () => {
  const { recoverWorkbench } = await import('./expedition-workbench.mjs');
  const pos = [66, 65, 128];
  const table = 'minecraft:crafting_table';
  let swings = 0;
  let observations = 0;
  let surveyed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: surveyed ? [{ id: table }] : [] };
      case 'observe':
        return {
          inWorld: true, onGround: true, health: 20, position: { x: 67, y: 66, z: 129 },
          crosshair: { pos, block: table },
          agent: { breaking: swings && ++observations < 3 ? String(pos) : null },
        };
      case 'look': return {};
      case 'break_block':
        assert.deepEqual(args, { pos, maxTicks: 115 });
        assert.equal(++swings, 1, 'Keep swinging at the same block until it finishes');
        return null;
      case 'get_blocks':
        assert.equal(observations, 3);
        assert.deepEqual(args, { center: pos, size: [1, 1, 1], format: 'json' });
        surveyed = true;
        return { cells: [], stats: { unloadedChunks: 0 } };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverWorkbench(action, pos), true);
  assert.equal(swings, 1);
});

test('packing a workbench stops when a zombie interrupts the first break', async () => {
  const { recoverWorkbench } = await import('./expedition-workbench.mjs');
  const pos = [-169, 69, 302];
  const tasks = [];
  const action = async name => {
    if (name === 'observe') return {
      inWorld: true, health: 15, onGround: true, position: { x: -166.98, y: 69, z: 303.19 },
      crosshair: { pos, block: 'minecraft:crafting_table' }, threats: [],
    };
    if (name === 'get_inventory') return { slots: [] };
    tasks.push(name);
    if (name === 'break_block') return { broken: false, reason: 'interrupted: defending against minecraft:zombie' };
    if (name === 'get_blocks') return { stats: { unloadedChunks: 0 }, cells: [{ b: 'minecraft:crafting_table' }] };
    return {};
  };
  assert.equal(await recoverWorkbench(action, pos), false);
  assert.deepEqual(tasks, ['look', 'break_block']);
});

test('a table hidden below the current ledge can be replaced from safe footing', async () => {
  const { recoverOrReplaceWorkbench } = await import('./expedition-workbench.mjs');
  const pos = [-30, 75, -17];
  const action = async name => {
    if (name === 'observe') return {
      inWorld: true, health: 20, onGround: true, position: { x: -27.8, y: 76, z: -17.5 },
      crosshair: { pos: [-29, 75, -18], block: 'minecraft:dirt' }, threats: [],
    };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { stats: { unloadedChunks: 0 }, cells: [{ b: 'minecraft:crafting_table' }] };
    assert.equal(name, 'look');
    return {};
  };
  let replacements = 0;
  assert.equal(await recoverOrReplaceWorkbench(action, pos, () => { replacements++; }), true);
  assert.equal(replacements, 1);
});

test('a workbench under attack is left behind without gathering replacement planks', async () => {
  const { recoverOrReplaceWorkbench } = await import('./expedition-workbench.mjs');
  const pos = [-46, 70, -8];
  const action = async name => {
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:acacia_planks', count: 3 }] };
    assert.equal(name, 'observe');
    return {
      inWorld: true, onGround: true, health: 20,
      threats: [{ type: 'minecraft:zombie', distance: 2.7, lineOfSight: true }],
    };
  };
  assert.equal(await recoverOrReplaceWorkbench(action, pos, () => assert.fail('Started replacing the workbench under attack')),
    false);
});

test('recover a dropped workbench behind the leaves that block its pickup', async () => {
  const { recoverWorkbench } = await import('./expedition-workbench.mjs');
  const pos = [36, 70, -28];
  const leaves = [36, 71, -28];
  const table = { id: 863, pos: [37.41, 70, -28.17], distance: 1.87,
    item: { id: 'minecraft:crafting_table', count: 1 } };
  const broken = [];
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, health: 20, onGround: true, position: { x: 35.7, y: 70, z: -27.42 },
          crosshair: { pos, block: table.item.id }, threats: [] };
      case 'get_inventory': return { slots: pickedUp ? [table.item] : [] };
      case 'get_blocks': return { cells: [{ x: 36, y: 71, z: -28, b: 'minecraft:spruce_leaves' }] };
      case 'get_entities': return { entities: [table] };
      case 'look': return {};
      case 'break_block':
        broken.push(args.pos);
        return { broken: true };
      case 'go_to':
        if (args.entityId === table.id && broken.length === 2) {
          pickedUp = true;
          return { arrived: true, position: table.pos };
        }
        return { arrived: false, position: [35.7, 70, args.entityId ? -27.72 : -27.42],
          reason: 'blocked by minecraft:spruce_leaves at 36,71,-28 (head); break it or go around' };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverWorkbench(action, pos), true);
  assert.deepEqual(broken, [pos, leaves]);
});

test('P4crJa carries the reachable table into a food search when sticks leave only three planks', async () => {
  const { packCampTableForForage } = await import('./expedition-workbench.mjs');
  const pos = [-180, 89, -252];
  const table = 'minecraft:crafting_table';
  const camp = { table: pos, bed: [-179, 90, -250] };
  const slots = [{ id: 'minecraft:oak_planks', count: 5 }, { id: 'minecraft:stick', count: 1 }];
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
      position: { x: -178.5, y: 89.5, z: -252.42 }, crosshair: { pos, block: table } };
    if (name === 'get_blocks') {
      assert.deepEqual(args.center, pos);
      return { cells: [{ b: table }] };
    }
    if (name === 'look') return {};
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, pos);
    slots.push({ id: table, count: 1 });
    return { broken: true };
  };
  assert.equal(await packCampTableForForage(action, camp), true);
  assert.deepEqual(camp, { bed: [-179, 90, -250] });
  assert.equal(slots.at(-1).id, table);
});

test('a stocked, distant or unsafe player leaves camp intact and never swings at a stale table site', async () => {
  const { packCampTableForForage } = await import('./expedition-workbench.mjs');
  const pos = [0, 64, 0];
  for (const { slots = [], player = {}, block = 'minecraft:crafting_table' } of [
    { slots: [{ id: 'minecraft:oak_planks', count: 6 }] },
    { slots: [{ id: 'minecraft:stone_pickaxe' }, { id: 'minecraft:furnace' }] },
    { slots: [{ id: 'minecraft:crafting_table', count: 1 }] },
    { player: { position: { x: 12, y: 64, z: 0 } } },
    { player: { threats: [{ distance: 5 }] } },
    { block: 'minecraft:oak_planks' },
  ]) {
    const camp = { table: pos };
    const action = async name => {
      if (name === 'get_inventory') return { slots };
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
        position: { x: 0, y: 64, z: 1 }, ...player };
      if (name === 'get_blocks') return { cells: [{ b: block }] };
      assert.fail(name);
    };
    assert.equal(await packCampTableForForage(action, camp), false);
    assert.equal(camp.table, pos);
  }
});

test('xxyQ5B: step down through a leaf to the dropped bench only with a checked landing', async () => {
  const { recoverWorkbench } = await import('./expedition-workbench.mjs');
  const pos = [-6, 64, 90];
  const drop = { id: 728, pos: [-5.12, 64, 90.88], item: { id: 'minecraft:crafting_table', count: 1 } };
  for (const dry of [true, false]) {
    const cuts = [];
    let down = false;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, health: 20, onGround: true, threats: [],
          position: { x: -4.5, y: down ? 64 : 65, z: 90.5 }, crosshair: { pos, block: drop.item.id } };
        case 'get_inventory': return { slots: down ? [drop.item] : [] };
        case 'get_entities': return { entities: [drop] };
        case 'get_blocks': return { stats: { unloadedChunks: 0 }, cells: [
          { x: -5, y: 64, z: 90, b: 'minecraft:oak_leaves' },
          { x: -5, y: 63, z: 90, b: dry ? 'minecraft:grass_block' : 'minecraft:water' },
        ] };
        case 'look': return {};
        case 'break_block':
          cuts.push(args.pos);
          if (args.pos[0] === -5) down = true;
          return { broken: true };
        case 'go_to': return { arrived: false, position: [-4.5, 65, 90.5], reason: 'stuck 0.43 blocks away' };
        default: assert.fail(name);
      }
    };
    assert.equal(await recoverWorkbench(action, pos), dry);
    assert.deepEqual(cuts, dry ? [pos, [-5, 64, 90]] : [pos]);
  }
});

test('DQItq6: collect the bench two blocks below without cutting past its level', async () => {
  const { clearPickupLeaves } = await import('./expedition-home.mjs');
  const drop = { id: 391, pos: [-0.49, 77, 4.91] };
  const stopped = { position: [-0.66, 79, 4.36], reason: 'drop of more than 3 blocks ahead, stopped' };
  for (const floor of [76, 75]) {
    const cuts = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, threats: [],
          position: { x: -0.66, y: cuts.length ? floor + 1 : 79, z: 4.36 } };
        case 'get_blocks': return { cells: [78, floor].map(y => ({ x: -1, y, z: 4, b: 'minecraft:spruce_leaves' })) };
        case 'break_block':
          cuts.push(args.pos);
          return { broken: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await clearPickupLeaves(action, stopped, new Set(), drop), floor === 76);
    assert.deepEqual(cuts, floor === 76 ? [[-1, 78, 4]] : []);
  }
});
