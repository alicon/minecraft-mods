const assert = require('node:assert/strict');
const test = require('node:test');

test('a quiet night stop crafts torches and verifies one on dry ground beside the player', async () => {
  const { lightOverworldShelter } = await import('./expedition-home.mjs');
  const torch = 'minecraft:torch';
  const spot = [2, 64, 0];
  const player = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    position: { x: 0.5, y: 64, z: 0.5 } };
  const slots = [{ id: 'minecraft:coal', count: 1 }, { id: 'minecraft:stick', count: 7 }];
  let placed = false;
  let crafted = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { slots };
      case 'get_blocks': return { cells: [{ x: 2, y: 63, z: 0, b: 'minecraft:stone' },
        ...(placed ? [{ x: 2, y: 64, z: 0, b: torch }] : [])] };
      case 'craft':
        assert.deepEqual(args, { item: torch, count: 4 });
        crafted++;
        slots.push({ id: torch, count: 4, slot: 3 });
        return { success: true };
      case 'select_slot': return { mainHand: { id: torch } };
      case 'place_block':
        assert.deepEqual(args.pos, spot);
        placed = true;
        return { placed: true, blockAtPos: torch };
      default: assert.fail(name);
    }
  };
  player.threats = [{ type: 'minecraft:skeleton', distance: 14 }];
  assert.equal(await lightOverworldShelter(action), undefined);
  assert.equal(crafted, 0);
  player.threats = [];
  assert.deepEqual(await lightOverworldShelter(action), spot);
  assert.equal(await lightOverworldShelter(action), undefined);
  assert.equal(crafted, 1);
});

test('3hE218: use one spare torch at an unlit field bed and still sleep at dusk', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-40, 68, 31];
  const spot = [-41, 68, 31];
  for (const [count, lit, expected] of [[32, false, 1], [32, true, 0], [1, false, 0]]) {
    const torch = { id: 'minecraft:torch', count, slot: 2 };
    const slots = [torch, { id: 'minecraft:mutton', count: 3 }];
    const cells = [{ x: -40, y: 68, z: 31, b: 'minecraft:white_bed' },
      { x: -39, y: 68, z: 31, b: 'minecraft:white_bed' },
      { x: -41, y: 67, z: 31, b: 'minecraft:grass_block' }];
    if (lit) cells.push({ x: -40, y: 68, z: 30, b: torch.id });
    const clicks = [];
    let time = 3975;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, threats: [],
          dimension: 'minecraft:overworld', gameTime: time, timeOfDay: time,
          position: { x: -40.343, y: 68, z: 32.913 } };
        case 'get_entities': return { entities: time === 0 ? [{ name: 'Mushroom', uuid: 'pup' }] : [] };
        case 'get_inventory': return { slots };
        case 'get_blocks': return { cells };
        case 'look': return {};
        case 'select_slot': return { mainHand: torch };
        case 'can_reach': return { ok: true };
        case 'place_block':
          clicks.push(args.pos);
          cells.push({ x: -41, y: 68, z: 31, b: torch.id });
          return { placed: true, blockAtPos: torch.id };
        case 'interact_block':
          assert.deepEqual(args.pos, bed);
          assert.equal(time, 12572);
          time = 0;
          slots.push({ id: 'mushroom_yorkie:field_guide', count: 1 });
          return { screenOpened: 'InBedChatScreen' };
        default: assert.fail(name);
      }
    };
    action.idlePulse = async () => {
      assert.deepEqual(clicks, expected ? [spot] : []);
      time = 12572;
      return { job: 'survey' };
    };
    assert.equal(await adoptAtNight(action, { bed }, undefined, { prepareStoneKit: false }), 'pup');
  }
});

test('f0AnHA and AjZ2cf: light the field bed when a complete charcoal batch fits before dusk', async t => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const cases = [
    { trial: 'f0AnHA', start: 4673, planks: 2, sticks: 3, lit: true },
    { trial: 'f0AnHA', start: 11101, planks: 2, sticks: 3, lit: false },
    { trial: 'uhm8s8', start: 7379, sticks: 5, logs: 2, oak: 15, sheltered: true },
    { trial: 'NwWBXz', start: 9091, sticks: 3, logs: 4, lit: true },
    { trial: 'AjZ2cf', start: 8417, sticks: 3, lit: true },
    { trial: 'AjZ2cf with no spare log', start: 8417, sticks: 2, logs: 1, lit: false },
    { trial: 'U1wwKF', start: 8252, sticks: 0, logs: 5, oak: 3, lit: true },
  ];
  for (const { trial, start, planks, sticks, logs, oak, lit, sheltered } of cases) await t.test(`${trial} at tick ${start}`, async () => {
    const ravine = trial.startsWith('AjZ2cf');
    const bed = ravine ? [-496, 80, 431] : [5, 87, 50];
    const placement = ravine ? [-496, 80, 432] : [6, 87, 51];
    const torchSpot = ravine ? placement : [5, 87, 49];
    const position = ravine ? { x: -494.522, y: 81, z: 433.566 } : { x: 5.35, y: 87, z: 51.5 };
    let time = start;
    const pick = { id: 'minecraft:stone_pickaxe', count: 1, damage: 1, maxDamage: 131, slot: 8 };
    const furnace = { id: 'minecraft:furnace', count: 1, slot: 0 };
    // Start after meal prep so this furnace fixture only needs to simulate charcoal.
    const slots = [furnace, pick, { id: 'minecraft:mutton', count: 1, slot: 1 },
      { id: ravine ? 'minecraft:oak_log' : 'minecraft:acacia_log', count: ravine ? 10 : 5, slot: 2 },
      { id: 'minecraft:stick', count: sticks, slot: 7 }];
    slots.push({ id: 'minecraft:cooked_mutton', count: 1, slot: 5 });
    if (planks) slots.push({ id: 'minecraft:acacia_planks', count: planks, slot: 3 });
    if (logs) slots[3] = { id: 'minecraft:birch_log', count: logs, slot: 10 };
    else if (ravine) slots.push({ id: 'minecraft:birch_log', count: 4, slot: 12 });
    if (oak) slots.push({ id: 'minecraft:oak_log', count: oak, slot: 11 });
    if (sheltered) slots.push({ id: 'minecraft:crafting_table', count: 1, slot: 12 });
    const restock = trial === 'NwWBXz';
    if (restock) slots.push({ id: 'minecraft:crafting_table', count: 1, slot: 12 });
    const [bedX, bedY, bedZ] = bed;
    const cells = [bedX, bedX + 1].map(x => ({ x, y: bedY, z: bedZ,
      b: ravine ? 'minecraft:red_bed' : 'minecraft:brown_bed' }));
    for (const [x, y, z] of new Set([placement, torchSpot])) cells.push({ x, y: y - 1, z, b: 'minecraft:grass_block' });
    if (sheltered) cells.push({ x: bedX, y: bedY + 1, z: bedZ, b: 'minecraft:wall_torch' });
    const placed = [];
    const burned = [];
    let hand = pick;
    let cursor;
    let crosshair;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, threats: [], crosshair,
          dimension: 'minecraft:overworld', gameTime: time, timeOfDay: time, position };
        case 'get_entities': return { entities: time ? [] : [{ name: 'Mushroom', uuid: 'pup' }] };
        case 'get_inventory': return { slots, mainHand: hand };
        case 'get_blocks': return { cells };
        case 'select_slot':
          hand = slots.find(stack => stack.slot === args.slot);
          return { mainHand: hand };
        case 'can_reach': return { ok: true };
        case 'place_block': {
          const [x, y, z] = args.pos;
          placed.push([hand.id, args.pos]);
          cells.push({ x, y, z, b: hand.id });
          hand.count--;
          return { placed: true, blockAtPos: hand.id };
        }
        case 'interact_block':
          if (String(args.pos) !== String(bed)) return { screenOpened: 'FurnaceScreen' };
          time = 0;
          slots.push({ id: 'mushroom_yorkie:field_guide', count: 1 });
          return { screenOpened: 'InBedChatScreen' };
        case 'get_container': return { type: 'minecraft:furnace', containerId: 4, slots: time === start
          ? slots.map(stack => ({ ...stack, section: 'player' })) : [{ section: 'result', id: 'minecraft:charcoal' }] };
        case 'click_slot':
          if (args.action === 'left') cursor = cursor ? undefined : slots.find(stack => stack.slot === args.slot);
          else {
            assert(cursor?.count > 0);
            if (args.slot === 1) burned.push(cursor.id);
            cursor.count--;
          }
          return {};
        case 'stop': time = start + 200; return {};
        case 'transfer_items': slots.push({ id: args.item, count: 1 }); return { moved: 1 };
        case 'look': crosshair = { pos: args.at, block: furnace.id }; return {};
        case 'break_block': cells.pop(); return { broken: true };
        case 'go_to': furnace.count++; return { arrived: true };
        case 'craft': {
          if (args.item === 'minecraft:birch_planks') {
            slots.find(stack => stack.id === 'minecraft:birch_log').count--;
            slots.push({ id: args.item, count: 4, slot: 3 });
            return { success: true };
          }
          if (args.item === 'minecraft:stick') {
            const wood = slots.find(stack => stack.id === 'minecraft:birch_planks');
            assert(wood.count >= 2);
            wood.count -= 2;
            slots.find(stack => stack.id === args.item).count += 4;
            return { success: true };
          }
          assert.deepEqual(args, { item: 'minecraft:torch', count: 4 });
          const stick = slots.find(stack => stack.id === 'minecraft:stick');
          assert(stick.count >= 1);
          stick.count--;
          slots.push({ id: args.item, count: args.count, slot: 4 });
          return { success: true };
        }
        default: assert.fail(name);
      }
    };
    action.idlePulse = async () => {
      if (sheltered) {
        assert.equal(slots.find(stack => stack.id === 'minecraft:torch')?.count, 4);
        assert.equal(furnace.count, 1);
        assert.deepEqual(placed, [[furnace.id, placement]]);
        throw new Error('ready for dusk');
      }
      assert.deepEqual(placed, lit ? [[furnace.id, placement], ['minecraft:torch', torchSpot]] : []);
      assert.deepEqual(burned, !lit ? [] : oak ? ['minecraft:birch_planks'] : planks ? ['minecraft:acacia_planks'] : ['minecraft:stick', 'minecraft:stick']);
      assert.equal(furnace.count, 1);
      time = ravine ? 12604 : 12597;
      return { job: 'survey' };
    };
    if (sheltered) {
      await assert.rejects(adoptAtNight(action, { bed, door: [5, 87, 52] }, undefined,
        { sleepStarted: true }), /ready for dusk/);
      return;
    }
    const craft = restock ? (item, count) => action('craft', { item, count }) : undefined;
    assert.equal(await adoptAtNight(action, { bed }, craft, { prepareStoneKit: false }), 'pup');
    if (restock) assert.equal(slots.find(stack => stack.id === 'minecraft:stick').count, 4);
  });
});

test('M7fs63: light the reachable side of the bed when roses block the nearer side', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const torch = { id: 'minecraft:torch', count: 4, slot: 0 };
  const slots = [torch, { id: 'minecraft:mutton', count: 1 }];
  const cells = [
    ...[91, 92].map(x => ({ x, y: 64, z: 143, b: 'minecraft:white_bed' })),
    ...[142, 144].map(z => ({ x: 91, y: 63, z, b: 'minecraft:grass_block' })),
    ...[64, 65].map(y => ({ x: 90, y, z: 142, b: 'minecraft:rose_bush' })),
  ];
  let time = 6322;
  const clicks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, threats: [],
        dimension: 'minecraft:overworld', gameTime: time, timeOfDay: time,
        position: { x: 90.462, y: 64, z: 143.468 } };
      case 'get_entities': return { entities: time ? [] : [{ name: 'Mushroom', uuid: 'pup' }] };
      case 'get_inventory': return { slots };
      case 'get_blocks': return { cells };
      case 'select_slot': return { mainHand: torch };
      case 'can_reach': return args.pos[2] === 142
        ? { ok: false, status: 'blocked', blockedAt: [90, 65, 142] } : { ok: true };
      case 'place_block':
        clicks.push(args.pos);
        cells.push({ x: 91, y: 64, z: args.pos[2], b: torch.id });
        return { placed: true, blockAtPos: torch.id };
      case 'look': return {};
      case 'interact_block':
        time = 0;
        slots.push({ id: 'mushroom_yorkie:field_guide', count: 1 });
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.idlePulse = async () => {
    assert.deepEqual(clicks, [[91, 64, 144]]);
    time = 12572;
    return { job: 'survey' };
  };
  assert.equal(await adoptAtNight(action, { bed: [91, 64, 143] }, undefined, { prepareStoneKit: false }), 'pup');
});

test('lDaJAd: try another side when the torch click activates the bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const torch = { id: 'minecraft:torch', count: 4, slot: 0 };
  const cells = [
    ...[48, 49].map(x => ({ x, y: 101, z: 85, b: 'minecraft:white_bed' })),
    ...[[47, 85], [48, 84], [48, 86]].map(([x, z]) => ({ x, y: 100, z, b: 'minecraft:grass_block' })),
  ];
  const clicks = [];
  let position = { x: 46.501, y: 102, z: 85.347 };
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, threats: [],
        dimension: 'minecraft:overworld', gameTime: 8207, timeOfDay: 8207,
        position };
      case 'get_entities': return { entities: [] };
      case 'get_inventory': return { slots: [torch, { id: 'minecraft:mutton', count: 1 }] };
      case 'get_blocks':
        // The player moved while making charcoal after starting the camp survey.
        position = { x: 45.359, y: 102, z: 84.386 };
        return { cells };
      case 'select_slot': return { mainHand: torch };
      case 'can_reach': return { ok: true };
      case 'place_block':
        clicks.push(args.pos);
        if (clicks.length === 1) return { placed: false, blockAtPos: 'minecraft:air', clicked: [48, 101, 85] };
        cells.push({ x: 48, y: 101, z: 84, b: torch.id });
        return { placed: true, blockAtPos: torch.id };
      case 'look': return {};
      default: assert.fail(name);
    }
  };
  const wait = new Error('bedtime wait');
  action.idlePulse = async () => { throw wait; };
  await assert.rejects(adoptAtNight(action, { bed: [48, 101, 85] }, undefined, { prepareStoneKit: false }), wait);
  assert.deepEqual(clicks, [[47, 101, 85], [48, 101, 84]]);
});

test('VD7Bht: light the bed from the adjacent grass when the far sides are blocked', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const torch = { id: 'minecraft:torch', count: 4, slot: 0 };
  const cells = [
    ...[104, 105].map(z => ({ x: -21, y: 71, z, b: 'minecraft:red_bed' })),
    ...[[-20, 104], [-21, 103], [-22, 104]].map(([x, z]) => ({ x, y: 70, z, b: 'minecraft:grass_block' })),
    { x: -20, y: 71, z: 103, b: 'minecraft:crafting_table' },
  ];
  const clicks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 19, threats: [],
        dimension: 'minecraft:overworld', gameTime: 7729, timeOfDay: 7729,
        position: { x: -18.547264, y: 71, z: 104.500075 } };
      case 'get_entities': return { entities: [] };
      case 'get_inventory': return { slots: [torch, { id: 'minecraft:mutton', count: 1 }] };
      case 'get_blocks': return { cells };
      case 'can_reach': return args.pos[0] === -20 ? { ok: true } : { ok: false, status: 'blocked' };
      case 'select_slot': return { mainHand: torch };
      case 'place_block':
        clicks.push(args.pos);
        cells.push({ x: -20, y: 71, z: 104, b: torch.id });
        return { placed: true, blockAtPos: torch.id };
      case 'look': return {};
      default: assert.fail(name);
    }
  };
  const wait = new Error('bedtime wait');
  action.idlePulse = async () => { throw wait; };
  await assert.rejects(adoptAtNight(action, { bed: [-21, 71, 104] }, undefined, { prepareStoneKit: false }), wait);
  assert.deepEqual(clicks, [[-20, 71, 104]]);
});

test('B3gdHm: try the grass beside the other bed half after clicking the bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const torch = { id: 'minecraft:torch', count: 4, slot: 2 };
  const cells = [3, 4].flatMap(x => [
    { x, y: 86, z: -62, b: 'minecraft:white_bed' },
    { x, y: 85, z: -63, b: 'minecraft:grass_block' },
  ]);
  const clicks = [];
  let position = { x: 5.49833, y: 87, z: -63.33738 };
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, threats: [],
        dimension: 'minecraft:overworld', gameTime: 6206, timeOfDay: 6206,
        position };
      case 'get_entities': return { entities: [] };
      case 'get_inventory': return { slots: [torch, { id: 'minecraft:mutton', count: 3 }] };
      case 'get_blocks':
        position = { x: 5.50019, y: 87, z: -64.62888 };
        return { cells };
      case 'can_reach': return { ok: true };
      case 'select_slot': return { mainHand: torch };
      case 'place_block':
        clicks.push(args.pos);
        if (args.pos[0] === 4) return { placed: false, blockAtPos: 'minecraft:air', clicked: [4, 86, -62] };
        cells.push({ x: 3, y: 86, z: -63, b: torch.id });
        return { placed: true, blockAtPos: torch.id };
      case 'look': return {};
      default: assert.fail(name);
    }
  };
  const wait = new Error('bedtime wait');
  action.idlePulse = async () => { throw wait; };
  await assert.rejects(adoptAtNight(action, { bed: [4, 86, -62] }, undefined, { prepareStoneKit: false }), wait);
  assert.deepEqual(clicks, [[4, 86, -63], [3, 86, -63]]);
});

test('EMp7fp: reconsider lighting the field bed after gathering wood', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const slots = [{ id: 'minecraft:furnace', count: 1 }, { id: 'minecraft:stick', count: 1 },
    { id: 'minecraft:mutton', count: 3 }, { id: 'minecraft:stone_pickaxe', count: 1, damage: 6, maxDamage: 131 }];
  let time = 3928;
  const surveys = [];
  const done = new Error('next chore');
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20, threats: [],
      dimension: 'minecraft:overworld', gameTime: time, timeOfDay: time,
      position: { x: -369.53, y: 68, z: -79.67 } };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots };
    if (name === 'get_blocks') {
      surveys.push([time, args.size]);
      return { stats: { unloadedChunks: 1 } };
    }
    assert.fail(name);
  };
  action.idlePulse = async () => {
    if (time === 4867) throw done;
    slots.push({ id: 'minecraft:oak_log', count: 4 });
    time = 4867;
    return { job: 'gather-wood', broken: true, logs: 4 };
  };
  await assert.rejects(adoptAtNight(action, { bed: [-369, 68, -79] }, undefined, { sleepStarted: true }),
    error => error === done);
  assert.deepEqual(surveys, [[4867, [9, 5, 9]]]);
});

test('dGYZTg: light the next strip of grass when the bed consumes the adjacent click', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const torch = { id: 'minecraft:torch', count: 4, slot: 1 };
  const cells = [-3, -2].map(x => ({ x, y: 64, z: -53, b: 'minecraft:white_bed' }));
  cells.push({ x: -3, y: 63, z: -52, b: 'minecraft:dirt' },
    { x: -2, y: 63, z: -51, b: 'minecraft:grass_block' });
  const clicks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, threats: [],
        dimension: 'minecraft:overworld', gameTime: 5100, timeOfDay: 5100,
        position: { x: -0.50194, y: 64, z: -51.54917 } };
      case 'get_entities': return { entities: [] };
      case 'get_inventory': return { slots: [torch, { id: 'minecraft:mutton', count: 2 }] };
      case 'get_blocks': return { cells };
      case 'can_reach': return { ok: true };
      case 'select_slot': return { mainHand: torch };
      case 'place_block':
        clicks.push(args.pos);
        if (args.pos[0] === -3) return { placed: false, blockAtPos: 'minecraft:air', clicked: [-3, 64, -53] };
        cells.push({ x: -2, y: 64, z: -51, b: torch.id });
        return { placed: true, blockAtPos: torch.id };
      case 'look': return {};
      default: assert.fail(name);
    }
  };
  const wait = new Error('bedtime wait');
  action.idlePulse = async () => { throw wait; };
  await assert.rejects(adoptAtNight(action, { bed: [-3, 64, -53] }, undefined, { prepareStoneKit: false }), wait);
  assert.deepEqual(clicks, [[-3, 64, -52], [-2, 64, -51]]);
});
