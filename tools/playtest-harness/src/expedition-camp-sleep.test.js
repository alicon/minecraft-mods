const assert = require('node:assert/strict');
const test = require('node:test');

const bed = [30, 90, -108];
const player = {
  inWorld: true, dimension: 'minecraft:overworld', onGround: true, raining: true,
  timeOfDay: 3686, health: 20, food: 19, threats: [],
  position: { x: 29.1485, y: 90, z: -107.2883 },
};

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
    if (name === 'go_to') {
      assert.deepEqual(args.pos, oak);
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
