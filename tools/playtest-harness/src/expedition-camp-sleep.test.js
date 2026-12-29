const assert = require('node:assert/strict');
const test = require('node:test');

const bed = [30, 90, -108];
const player = {
  inWorld: true, dimension: 'minecraft:overworld', onGround: true, raining: true,
  timeOfDay: 3686, health: 20, food: 19, threats: [],
  position: { x: 29.1485, y: 90, z: -107.2883 },
};

test('JfF9C8: distinguish a closed world from losing the safe position at the bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const wait = observation => adoptAtNight(async name => {
    assert.equal(name, 'observe');
    return observation;
  }, { bed }, undefined, { sleepStarted: true });
  await assert.rejects(wait({ inWorld: false }), /The world closed while waiting beside the bed/);
  for (const unsafe of [{ ...player, health: 4 }, { inWorld: false, dead: true }]) {
    await assert.rejects(wait(unsafe), /Lost a safe position beside the bed/);
  }
});

test('4FPWlV, nh6HbW: use the usual escape before waiting at an exposed field bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  for (const [type, distance, timeOfDay] of [
    ['minecraft:creeper', 7.4, 7207], ['minecraft:enderman', 6.3, 11811], ['minecraft:zombie', 4, 11811],
  ]) {
    const threat = { id: 926, type, distance, lineOfSight: true };
    const action = async (name, args) => {
      if (name === 'observe') return { ...player, raining: false, gameTime: timeOfDay, timeOfDay,
        position: { x: -4.52, y: 118, z: -38.78 }, threats: [threat] };
      if (name === 'get_entities') return { entities: !args.type || args.type === threat.type
        ? [{ ...threat, hostile: true, pos: [-4.52, 118, -38.78 - distance] }] : [] };
      if (name === 'set_reflexes') return {};
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'get_blocks') throw new Error('surveying escape');
      assert.fail(name);
    };
    action.idlePulse = () => assert.fail(`waited in sight of the ${type}`);
    await assert.rejects(adoptAtNight(action, { bed: [-1, 124, -28] }, undefined, { sleepStarted: true }),
      /surveying escape/);
  }
});

test('THJaIu: adoption waits for the storm sleeper to wake before doing camp work', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  let sleeping = true;
  const action = async name => {
    if (name === 'observe' && sleeping) {
      sleeping = false;
      return { ...player, screen: 'InBedChatScreen' };
    }
    if (name === 'observe') return { ...player, raining: false, timeOfDay: 0 };
    if (name === 'get_entities') return { entities: [{ name: 'Mushroom', uuid: 'original' }] };
    if (name === 'get_inventory') return { slots: [{ id: 'mushroom_yorkie:field_guide', count: 1 }] };
    assert.fail(`Unexpected camp work after sleep began: ${name}`);
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { sleepStarted: true }), 'original');
});

test('THJaIu: try the bed after landing and defer work only if Minecraft accepts sleep', async () => {
  const { tryRainyCampBed } = await import('./expedition-home.mjs');
  for (const accepted of [true, false]) {
    let landed = false;
    let uses = 0;
    const action = async (name, args) => {
      if (name === 'observe' && !landed) {
        landed = true;
        return { ...player, timeOfDay: 3683, onGround: false };
      }
      if (name === 'observe') return player;
      if (name === 'get_inventory') return { slots: [{ id: 'minecraft:mutton', count: 7 }] };
      assert.equal(name, 'interact_block');
      assert.deepEqual(args.pos, bed);
      uses++;
      return accepted ? { screenOpened: 'InBedChatScreen' } : { success: true };
    };
    assert.equal(await tryRainyCampBed(action, bed), accepted);
    assert.equal(uses, 1);
  }
  for (const state of [{ raining: false }, { threats: [{ distance: 7 }] }, { position: { x: 29.5, y: 93, z: -97.59 } }]) {
    assert.equal(await tryRainyCampBed(async name => {
      assert.equal(name, 'observe');
      return { ...player, ...state };
    }, bed), false);
  }
});

test('eykIeY: gather timber after bouncing onto the bed with no planks', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const ticks = [5306, 5308, 5311, 5314, 5317, 5318, 5321, 5324, 5326];
  const slots = [
    { id: 'minecraft:mutton', count: 4, slot: 2 },
    { id: 'minecraft:stick', count: 3, slot: 7 },
    { id: 'minecraft:furnace', count: 1, slot: 4 },
    { id: 'minecraft:stone_pickaxe', count: 1, slot: 8 },
  ];
  const oak = [-11, 73, -79];
  const approached = new Error('Approached the oak');
  const action = async (name, args) => {
    if (name === 'observe') {
      const timeOfDay = ticks.shift() ?? 5326;
      return { ...player, raining: false, timeOfDay, onGround: timeOfDay === 5326,
        position: { x: -15.994, y: 71.5625, z: -77.921 } };
    }
    assert.equal(ticks.length, 0, 'Finish landing before starting camp work');
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:oak_log', positions: [oak] }] };
    if (name === 'get_blocks') return { cells: [
      ...[-16, -15, -14].map(x => ({ x, y: 70, z: -78, b: 'minecraft:grass_block' })),
      { x: oak[0], y: oak[1], z: oak[2], b: 'minecraft:oak_log' },
    ] };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, [-14, 71, -78]);
      throw approached;
    }
    assert.fail(`Skipped the timber trip for ${name}`);
  };
  await assert.rejects(adoptAtNight(action, { bed: [-17, 71, -79] }), error => error === approached);
});

test('keep the first-meal errand when the player has no food for Mushroom', async () => {
  const { tryRainyCampBed } = await import('./expedition-home.mjs');
  assert.equal(await tryRainyCampBed(async name => {
    if (name === 'observe') return player;
    assert.equal(name, 'get_inventory');
    return { slots: [] };
  }, bed), false);
});

test('5U7NoP: use a long clear morning to cook spare mutton before meeting Mushroom', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const stop = new Error('Reached the first camp decision');
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 7, count: 1, maxDamage: 59 };
  const table = [28, 90, -108];
  for (const [reason, changes, meat, expected, sticks = 5, planks = 2, tool = pick, logs = 0] of [
    ['DmaFZQ: one spare portion', {}, 2, 'get_blocks', 5, 0, pick, 10],
    ['clear morning', {}, 6, 'get_blocks'],
    ['GqAzXB: use early afternoon for the spare portion', { timeOfDay: 6195, food: 19 }, 2, 'get_blocks', 1],
    ['keep the return window', { timeOfDay: 9000 }, 2, 'look', 1],
    ['F63KDn: two planks make both the handle and fuel', {}, 5, 'get_blocks', 1],
    ['no sticks yet', {}, 5, 'get_blocks', 0],
    ['a carried log supplies the planks', {}, 5, 'get_blocks', 0, 0, pick, 1],
    ['a carried log supplies the fuel', {}, 5, 'get_blocks', 2, 0, pick, 1],
    ['short one plank', {}, 5, 'look', 1, 1],
    ['only enough sticks for the handle', {}, 5, 'look', 2, 0],
    ['worn pick', {}, 5, 'look', 1, 2, { ...pick, damage: 48 }],
    ['only his portion', {}, 1, 'look'],
    ['late afternoon', { timeOfDay: 9345 }, 6, 'look'],
    ['rain', { raining: true }, 6, 'look'],
    ['danger', { threats: [{ distance: 5 }] }, 6, 'look'],
  ]) {
    const slots = [tool, { id: 'minecraft:mutton', count: meat },
      { id: 'minecraft:stick', count: sticks }, { id: 'minecraft:oak_planks', count: planks },
      { id: 'minecraft:oak_log', count: logs }].filter(item => item.count);
    const action = async name => {
      if (name === 'observe') return { ...player, raining: false, ...changes };
      if (name === 'get_inventory') return { slots, mainHand: tool };
      if (name === 'get_entities') return { entities: [] };
      assert.equal(name, expected, reason);
      throw stop;
    };
    await assert.rejects(adoptAtNight(action, { bed, table }, assert.fail,
      { prepareStoneKit: false }), error => error === stop);
  }
});

test('f9WaGq: fetch one nearby log for a full batch and come back to the bed before cooking', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const done = new Error('ready to cook');
  const log = [35, 90, -108];
  const walks = [];
  const slots = ['stone_pickaxe', 'furnace', 'stick', 'dark_oak_planks', 'oak_planks', 'mutton']
    .map((item, slot) => ({ slot, id: 'minecraft:' + item, count: item === 'mutton' ? 6 : 1 }));
  let position = player.position;
  let scans = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player, position, raining: false, crosshair: { pos: log, block: 'minecraft:oak_log' } };
      case 'get_inventory': return { slots };
      case 'scan_blocks':
        assert.equal(++scans, 1);
        return { matches: [{ name: 'minecraft:oak_log', positions: [[68, 90, -108], log] }] };
      case 'go_to':
        walks.push(args.pos);
        position = { x: args.pos[0] - 1, y: 90, z: -107.5 };
        return { arrived: true };
      case 'look': assert.deepEqual(args.at, log); return {};
      case 'break_block':
        assert.deepEqual(args.pos, log);
        slots.push({ id: 'minecraft:oak_log', count: 1, slot: 6 });
        return { broken: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  const craft = async (item, amount) => {
    assert.deepEqual([item, amount], ['minecraft:oak_planks', 4]);
    assert.deepEqual(walks, [log, bed]);
    throw done;
  };
  await assert.rejects(adoptAtNight(action, { bed }, craft, { prepareStoneKit: false }), error => error === done);
});

test('a full batch of fuel or Mushroom’s last portion keeps the cook at camp', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const ready = new Error('stayed at camp');
  for (const [meat, planks, next] of [[5, 2, 'select_slot'], [2, 1, 'select_slot'], [1, 0, 'look']]) {
    const slots = [{ id: 'minecraft:stone_pickaxe', count: 1, slot: 0 },
      { id: 'minecraft:furnace', count: 1, slot: 1 }, { id: 'minecraft:mutton', count: meat, slot: 2 },
      { id: 'minecraft:oak_planks', count: planks, slot: 3 }];
    const action = async name => {
      if (name === 'observe') return { ...player, raining: false };
      if (name === 'get_inventory') return { slots };
      if (name === 'get_entities') return { entities: [] };
      assert.equal(name, next);
      throw ready;
    };
    await assert.rejects(adoptAtNight(action, { bed }, assert.fail, { prepareStoneKit: false }), error => error === ready);
  }
});

test('qFgEbl: cook the spare portion inside the village house before waiting hungry', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [-160, 73, 113], door: [-159, 73, 116] };
  const slots = [{ id: 'minecraft:furnace', count: 1, slot: 34 },
    { id: 'minecraft:stone_pickaxe', count: 1, slot: 35 }, { id: 'minecraft:mutton', count: 2, slot: 4 },
    { id: 'minecraft:oak_planks', count: 3, slot: 8 }];
  const ready = new Error('fetch furnace');
  const action = async name => {
    if (name === 'observe') return { ...player, raining: false, timeOfDay: 5930, gameTime: 5930,
      food: 17, position: { x: -158.68, y: 73, z: 114.17 } };
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'look') return {};
    if (name === 'get_container') throw ready;
    assert.fail(name);
  };
  action.reportStationary = () => assert.fail('waiting hungry with a spare portion');
  await assert.rejects(adoptAtNight(action, camp, assert.fail), error => error === ready);
});

test('Z7L3qH: a healed player goes back for the stone kit instead of waiting at the field bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-37, 70, 239];
  const healths = [9, 14];
  const slots = [{ id: 'minecraft:stick', count: 3, slot: 0 }, { id: 'minecraft:mutton', count: 4, slot: 2 },
    { id: 'minecraft:spruce_planks', count: 2, slot: 4 }, { id: 'minecraft:cobblestone', count: 1, slot: 9 },
    { id: 'minecraft:wooden_pickaxe', count: 1, damage: 5, maxDamage: 59, slot: 7 },
    { id: 'minecraft:crafting_table', count: 1, slot: 8 }];
  const quarrying = new Error('surveyed for stone');
  let health;
  const action = async (name, args) => {
    if (name === 'observe') {
      health = healths.shift() ?? 14;
      return { ...player, raining: false, timeOfDay: 2300, gameTime: 2300, health,
        position: { x: -36.63, y: 70, z: 242.49 } };
    }
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots, mainHand: slots[4] };
    if (name === 'get_blocks' && String(args.size) === '11,9,11') {
      assert.equal(health, 14, 'Quarry only once recovered');
      throw quarrying;
    }
    if (['select_slot', 'look', 'stop'].includes(name)) return {};
    assert.fail(`Unexpected ${name} ${JSON.stringify(args)}`);
  };
  action.idlePulse = async () => ({ job: 'survey' });
  await assert.rejects(adoptAtNight(action, { bed, table: [-36, 70, 241] }, assert.fail, { sleepStarted: true }),
    error => error === quarrying);
});

test('EDdKLH: walk down the terrace to the bed by one surveyed route instead of pacing above it', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  // Highest solid block per column from the trial's surveys, x -292..-278 by z 742..757.
  const tops = `
    75 77 78 80 81 83 84 85 85 85 85 86 86 85 85
    74 76 77 78 79 81 83 84 85 85 85 85 85 85 85
    72 75 76 77 78 79 81 83 84 84 84 85 85 85 85
    71 73 75 77 77 78 80 81 83 83 83 84 84 84 84
    70 72 74 75 77 77 78 80 81 82 82 83 83 83 83
    70 71 72 74 75 76 77 78 79 79 80 81 81 81 81
    69 70 71 72 73 75 76 77 78 78 79 79 79 79 79
    68 69 70 71 71 74 75 77 77 78 78 78 79 79 79
    68 69 70 70 71 72 74 75 76 77 77 78 78 78 78
    67 68 69 70 70 71 72 74 75 76 76 76 77 77 77
    66 67 68 69 69 70 71 71 69 74 74 75 76 76 76
    66 67 68 69 69 70 71 71 72 73 74 74 75 75 76
    66 67 68 69 69 70 70 71 71 72 73 74 74 75 75
    67 67 68 68 69 69 70 70 71 71 72 73 73 74 75
    67 67 68 68 69 69 70 70 70 71 71 72 73 74 74
    66 67 67 68 68 69 69 70 70 70 71 71 71 72 73`
    .trim().split('\n').map(row => row.trim().split(' ').map(Number));
  const bed = [-289, 71, 750];
  const terrain = tops.flatMap((row, dz) => row.flatMap((top, dx) =>
    Array.from({ length: top - 63 }, (_, up) => ({ x: -292 + dx, y: 64 + up, z: 742 + dz, b: 'minecraft:stone' }))));
  terrain.push({ x: -289, y: 71, z: 750, b: 'minecraft:yellow_bed' }, { x: -289, y: 71, z: 751, b: 'minecraft:yellow_bed' });
  const arrived = new Error('within reach of the bed');
  let pos = [-289, 76, 746];
  let walks = 0;
  const here = () => ({ ...player, raining: false, timeOfDay: 11_500, gameTime: 11_500, food: 18,
    position: { x: pos[0] + 0.5, y: pos[1], z: pos[2] + 0.5 } });
  const action = async (name, args) => {
    if (name === 'observe') {
      if (Math.hypot(pos[0] - bed[0], pos[1] - bed[1], pos[2] - bed[2]) <= 3) throw arrived;
      return here();
    }
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') {
      const origin = args.center.map((value, axis) => value - (args.size[axis] >> 1));
      const cells = terrain.filter(({ x, y, z }) => [x, y, z]
        .every((value, axis) => value >= origin[axis] && value < origin[axis] + args.size[axis]));
      return { origin, size: args.size, cells, stats: { unloadedChunks: 0 } };
    }
    if (name === 'go_to') {
      assert.ok(++walks <= 30, `Still pacing at ${pos} after ${walks} walks`);
      pos = args.pos;
      return { arrived: true, position: [pos[0] + 0.5, pos[1], pos[2] + 0.5], player: here() };
    }
    return {};
  };
  await assert.rejects(adoptAtNight(action, { bed }, undefined, { sleepStarted: true }), error => error === arrived);
});

test('60MSsz: a field camp with no dog food uses the daylight to look for some instead of standing at the bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-150, 70, 85];
  const slots = [{ id: 'minecraft:stick', count: 5, slot: 7 }, { id: 'minecraft:oak_planks', count: 3, slot: 8 }];
  const searching = new Error('searched for a meal');
  const action = async (name, args) => {
    if (name === 'observe') {
      return { ...player, raining: false, timeOfDay: 2300, gameTime: 2300, position: { x: -149.5, y: 70, z: 84.5 } };
    }
    if (name === 'get_entities') {
      if (args.max === 96) throw searching;
      return { entities: [] };
    }
    if (name === 'get_inventory') return { slots, mainHand: slots[0] };
    if (['select_slot', 'look', 'stop'].includes(name)) return {};
    assert.fail(`Unexpected ${name} ${JSON.stringify(args)}`);
  };
  action.idlePulse = async () => assert.fail('stood idle instead of looking for food');
  await assert.rejects(adoptAtNight(action, { bed }, assert.fail, { sleepStarted: true }), error => error === searching);
});

test('w56YeK: a sheltered camp with a door also looks for dog food in daylight instead of standing at the window', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-336, 65, 62];
  const slots = [{ id: 'minecraft:stick', count: 5, slot: 7 }, { id: 'minecraft:spruce_planks', count: 3, slot: 8 }];
  const searching = new Error('searched for a meal');
  const action = async (name, args) => {
    if (name === 'observe') {
      return { ...player, raining: false, timeOfDay: 7235, gameTime: 7235, food: 9, position: { x: -334.5, y: 65, z: 61.5 } };
    }
    if (name === 'get_entities') {
      if (args.max === 96) throw searching;
      return { entities: [] };
    }
    if (name === 'get_inventory') return { slots, mainHand: slots[0] };
    if (['select_slot', 'look', 'stop'].includes(name)) return {};
    assert.fail(`Unexpected ${name} ${JSON.stringify(args)}`);
  };
  action.idlePulse = async () => assert.fail('stood idle instead of looking for food');
  const camp = { bed, door: [-335, 65, 64], entrance: [-335, 65, 65] };
  await assert.rejects(adoptAtNight(action, camp, assert.fail, { sleepStarted: true }), error => error === searching);
});

test('VXEsRf: a sheltered bed 3.2 blocks past the door tile is walked to before sleeping', async () => {
  const { walkIntoBedReach } = await import('./expedition-home.mjs');
  const shelteredBed = [129, 67, -158];
  let at = { x: 130.7, y: 66, z: -154.3 };
  const calls = [];
  const action = async (name, args) => {
    calls.push(name);
    if (name === 'go_to') { at = { x: 129.5, y: 67, z: -156 }; return { arrived: true }; }
    return { inWorld: true, position: at };
  };
  assert.equal(await walkIntoBedReach(action, shelteredBed), true);
  assert.deepEqual(calls, ['go_to', 'observe']);
  const stuck = async name => ({ inWorld: true, position: { x: 130.7, y: 66, z: -154.3 }, arrived: false, name });
  assert.equal(await walkIntoBedReach(stuck, shelteredBed), false);
});

test('EdeMKX: step back through the shelter entrance before walking to the bed', async () => {
  const { walkIntoBedReach } = await import('./expedition-home.mjs');
  const camp = { door: [-376, 64, 152], entrance: [-376, 64, 151] };
  const outside = { position: { x: -375.565, y: 64, z: 151.124 } };
  const steps = [];
  const action = async (name, args) => {
    if (name === 'go_to') {
      steps.push(args.pos);
      return { arrived: true };
    }
    if (name === 'interact_block') return { success: true };
    assert.equal(name, 'observe');
    return { inWorld: true, position: { x: -375.5, y: 64, z: 153.5 }, crosshair: { pos: camp.door } };
  };
  assert.ok(await walkIntoBedReach(action, [-377, 64, 155], camp, outside));
  assert.deepEqual(steps, [[-376, 64, 153]]);
});

test('u6Xa5P: walk back to the field bed past a distant daylight spider', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [-28, 68, 68] };
  const owner = { ...player, raining: false, gameTime: 6968, timeOfDay: 6968, food: 20,
    position: { x: -33.443, y: 68, z: 70.613 },
    threats: [{ type: 'minecraft:spider', distance: 11.3, lineOfSight: false }] };
  const cells = Array.from({ length: 100 }, (_, i) =>
    ({ x: -35 + i % 10, y: 67, z: 65 + Math.floor(i / 10), b: 'minecraft:grass_block' }));
  const walking = new Error('walking');
  const action = async (name, args) => {
    if (name === 'observe') return owner;
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'look') return {};
    if (name === 'go_to') {
      assert.ok(Math.hypot(args.pos[0] + 28, args.pos[2] - 68) < 6);
      throw walking;
    }
    assert.fail(name);
  };
  action.idlePulse = () => assert.fail('waited outside camp');
  await assert.rejects(adoptAtNight(action, camp, undefined, { sleepStarted: true }), error => error === walking);
});

test('DJmjsE: wade off a small island after circling on the way back to bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const cells = Array.from({ length: 13 }, (_, i) =>
    ({ x: i - 8, y: 99, z: -34, b: 'minecraft:grass_block' }));
  cells.push({ x: 1, y: 100, z: -34, b: 'minecraft:water' });
  const lap = [2, 3, 4, 3, 2, 3, 4, 3];
  let walks = 0;
  const crossing = new Error('crossing');
  const action = async (name, args) => {
    if (name === 'observe') return { ...player, raining: false, air: 300, timeOfDay: 4042,
      position: { x: lap[walks] + 0.5, y: 100, z: -33.5 } };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'look') return {};
    if (name === 'go_to') {
      assert.ok(++walks < lap.length, 'started another lap');
      return { arrived: true, position: [lap[walks] + 0.5, 100, -33.5] };
    }
    if (name === 'move') {
      assert.equal(args.yaw, 90);
      assert.ok(args.forward);
      throw crossing;
    }
    assert.fail(name);
  };
  await assert.rejects(adoptAtNight(action, { bed: [-3, 105, -21] }, undefined, { sleepStarted: true }),
    error => error === crossing);
});

test('STomoU: cook spare mutton with leaf litter before waiting at full hunger', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const slots = ['mutton', 'leaf_litter', 'dirt', 'furnace', 'cooked_mutton', 'wooden_sword',
    'wooden_pickaxe', 'stick', 'stone_pickaxe'].map((id, slot) => ({
    id: 'minecraft:' + id, slot, count: [4, 2, 13, 1, 2, 1, 1, 3, 1][slot],
  }));
  const ready = new Error('fetch furnace');
  const action = async (name, args) => {
    if (name === 'observe') return { ...player, raining: false, timeOfDay: 5427, gameTime: 5427,
      food: 20, position: { x: 88.3, y: 89, z: -17.39 } };
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'look') return {};
    if (name === 'select_slot') {
      assert.equal(args.slot, 3);
      throw ready;
    }
    assert.fail(name);
  };
  action.reportStationary = () => assert.fail('waiting with fuel and spare mutton');
  await assert.rejects(adoptAtNight(action, { bed: [89, 90, -18] }, assert.fail,
    { prepareStoneKit: false }), error => error === ready);
});

test('bWLI8F: step down from the stump toward bed before waiting again', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const cells = [
    ...[-86, -85, -84, -83, -82].map(x => ({ x, y: 63, z: -4, b: 'minecraft:dirt' })),
    ...[[-86, 64], [-86, 65], [-85, 64], [-86, 68], [-85, 68]]
      .map(([x, y]) => ({ x, y, z: -4, b: 'minecraft:dark_oak_log' })),
    ...[-84, -83].map(x => ({ x, y: 64, z: -4, b: 'minecraft:leaf_litter' })),
    { x: -82, y: 64, z: -4, b: 'minecraft:white_bed' },
  ];
  const step = new Error('stepped down');
  const action = async (name, args) => {
    if (name === 'observe') return { ...player, raining: false, timeOfDay: 5358, gameTime: 5358,
      position: { x: -85.55859, y: 66, z: -3.7 } };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots: [{ slot: 1, id: 'minecraft:stone_pickaxe', count: 1 }] };
    if (name === 'select_slot' || name === 'look') return {};
    if (name === 'go_to') {
      assert.deepEqual(args.pos, [-85, 65, -4]);
      throw step;
    }
    assert.fail(name);
  };
  action.idlePulse = () => assert.fail('waited on the stump');
  await assert.rejects(adoptAtNight(action, { bed: [-82, 64, -4] }, undefined, { sleepStarted: true }),
    error => error === step);
});

test('VHAbxO: cook immediately with a retired pick', () => checkSpareCooking('wooden_pickaxe', 4051));
test('VHAbxO: reconsider spare cooking after gathering fuel before bed', () => checkSpareCooking('wooden_axe', 4820));

async function checkSpareCooking(woodenTool, expectedTick) {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const slots = ['dirt', 'mutton', 'furnace', 'crafting_table', 'cooked_mutton', 'wooden_sword',
    woodenTool, 'stick', 'stone_pickaxe'].map((id, slot) => ({
    id: 'minecraft:' + id, slot, count: [15, 4, 1, 1, 1, 1, 1, 1, 1][slot],
  }));
  let tick = 4051;
  const ready = new Error('fetch furnace');
  const action = async (name, args) => {
    if (name === 'observe') return { ...player, raining: false, food: 20, timeOfDay: tick, gameTime: tick,
      position: { x: -78.38, y: 88, z: 2.05 } };
    if (name === 'get_inventory') return { slots };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'look') return {};
    if (name === 'select_slot') {
      assert.equal(tick, expectedTick);
      assert.equal(args.slot, 2);
      throw ready;
    }
    assert.fail(name);
  };
  action.idlePulse = () => {
    assert.equal(tick, 4051, 'waited again with fuel and spare mutton');
    tick = 4820;
    slots[7].count = 5;
    slots.push({ id: 'minecraft:birch_planks', slot: 35, count: 2 });
    return { job: 'gather-wood', broken: true, logs: 2 };
  };
  await assert.rejects(adoptAtNight(action, { bed: [-80, 88, -1] }, assert.fail,
    { prepareStoneKit: false }), error => error === ready);
}

test('xRuen0: scout fresh ground after returning hungry if there is daylight for the round trip', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const ground = Array.from({ length: 23 * 23 }, (_, i) => ({
    x: i % 23 - 11, y: 84, z: Math.floor(i / 23) - 11, b: 'minecraft:grass_block',
  }));
  for (const backAt of [4100, 11000]) {
    // ZZpzuB: the first trip went west. The next compass sector also preferred west.
    const done = new Error('done');
    const walks = [];
    const action = async (name, args) => {
      const now = walks.length >= 28 ? backAt : 1550;
      const x = walks.length < 28 ? -8 * walks.length : 0;
      switch (name) {
        case 'observe': return { ...player, raining: false, timeOfDay: now, gameTime: now,
          position: { x: x + 0.5, y: 85, z: 0.5 } };
        case 'get_entities': return { entities: [] };
        case 'get_inventory': return { slots: [] };
        case 'get_blocks': return { cells: ground.map(cell => ({ ...cell, x: x + cell.x })) };
        case 'go_to':
          walks.push(args.pos);
          if (walks.length === 29) throw done;
          return { arrived: true, position: [x - 7.5, 85, 0.5] };
        case 'look': case 'stop': return {};
        default: assert.fail(name);
      }
    };
    action.idlePulse = async () => { throw done; };
    await assert.rejects(adoptAtNight(action, { bed: [0, 85, 0] }, undefined,
      { sleepStarted: true }), error => error === done);
    assert.equal(walks.length, backAt === 4100 ? 29 : 28);
    if (walks.length > 28) assert.ok(walks.at(-1)[0] >= 0, 'retraced the empty western pasture');
  }
});

test('8Io8ln: a sheltered player holding 51 cobblestone and a table makes the stone kit before bedtime', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [-445, 72, 195], door: [-443, 72, 194], entrance: [-442, 72, 194] };
  const slots = [{ id: 'minecraft:cobblestone', count: 51, slot: 0 }, { id: 'minecraft:acacia_log', count: 20, slot: 1 },
    { id: 'minecraft:mutton', count: 4, slot: 2 }, { id: 'minecraft:crafting_table', count: 1, slot: 3 },
    { id: 'minecraft:stick', count: 4, slot: 4 }, { id: 'minecraft:wooden_pickaxe', count: 1, damage: 37, maxDamage: 59, slot: 5 }];
  const leaving = new Error('left the shelter for the stone kit');
  const action = async name => {
    if (name === 'observe') return { ...player, raining: false, timeOfDay: 7178, gameTime: 7178, food: 20,
      position: { x: -444.5, y: 72, z: 194.5 } };
    if (name === 'get_inventory') return { slots, mainHand: slots[5] };
    if (name === 'get_entities') return { entities: [] };
    if (['look', 'select_slot', 'stop'].includes(name)) return {};
    throw leaving;
  };
  action.idlePulse = async () => ({ job: 'survey' });
  action.reportStationary = () => assert.fail('waited at the window with the stone kit unmade');
  await assert.rejects(adoptAtNight(action, camp, assert.fail, { sleepStarted: true }), error => error === leaving);
});

test('vZT7ZM: an adopting player behind a door goes back out in daylight instead of watching the window', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [58, 64, 46], door: [60, 64, 46], entrance: [61, 64, 46] };
  const slots = [['string', 8], ['sand', 5], ['bread', 2], ['wooden_sword', 1], ['wooden_pickaxe', 1], ['stick', 5],
    ['dark_oak_planks', 3]].map(([item, count], slot) => ({ id: 'minecraft:' + item, count, slot }));
  const leaving = new Error('left the house for another trip');
  const action = async name => {
    if (name === 'observe') return { ...player, raining: false, timeOfDay: 7066, gameTime: 6591, food: 20,
      position: { x: 59.5, y: 64, z: 46.5 } };
    if (name === 'get_inventory') return { slots, mainHand: slots[2] };
    if (name === 'get_entities') return { entities: [] };
    if (['look', 'select_slot', 'stop'].includes(name)) return {};
    throw leaving;
  };
  action.idlePulse = async () => ({ job: 'survey' });
  action.reportStationary = () => assert.fail('waited at the window with half the day left');
  await assert.rejects(adoptAtNight(action, camp, assert.fail, { sleepStarted: true, prepareStoneKit: false }),
    error => error === leaving);
});

test('Gsi3MP: a zombie in sight four blocks from the bed is the one to fight before bedtime', async () => {
  const { closeBedtimeZombie } = await import('./expedition-home.mjs');
  const zombie = { id: 2949, type: 'minecraft:zombie', distance: 3.9, health: 11.16, lineOfSight: true };
  const skeleton = { id: 1396, type: 'minecraft:skeleton', distance: 8.4, health: 20, lineOfSight: false };
  assert.equal(closeBedtimeZombie({ threats: [skeleton, zombie] }), zombie);
  assert.equal(closeBedtimeZombie({ threats: [skeleton] }), undefined);
  // SV957i: the real threat that blocked sleep for two minutes.
  const spider = { id: 760, type: 'minecraft:spider', distance: 8.8, health: 16, lineOfSight: false };
  assert.equal(closeBedtimeZombie({ threats: [spider] }), spider);
  assert.equal(closeBedtimeZombie({ threats: [{ ...spider, distance: 11 }] }), undefined);
  assert.equal(closeBedtimeZombie({ threats: [{ ...zombie, distance: 12 }] }), undefined);
});

test('MiEouD: waits for the sword to recharge before swinging at a zombie', async () => {
  const { awaitSwingCharge } = await import('./expedition-home.mjs');
  const strengths = [0.3, 0.6, 0.9];
  let observes = 0;
  const action = async () => ({ attackStrength: strengths[observes++] });
  assert.equal(await awaitSwingCharge(action, { pollMs: 1 }), true);
  assert.equal(observes, 3);
  assert.equal(await awaitSwingCharge(async () => ({ attackStrength: 0.1 }), { pollMs: 1, polls: 3 }), false);
});
