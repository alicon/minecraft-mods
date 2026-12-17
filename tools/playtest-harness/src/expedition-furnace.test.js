const assert = require('node:assert/strict');
const test = require('node:test');

test('the player can earn charcoal from a log and one plank through the native furnace menu', async () => {
  const { makeExpeditionCharcoal } = await import('./expedition-furnace.mjs');
  const clicks = [];
  let reads = 0;
  let result;
  await makeExpeditionCharcoal(async (name, args) => {
    if (name === 'click_slot') clicks.push(args);
    if (name === 'transfer_items') {
      result = args;
      return { moved: 1 };
    }
    if (name === 'get_container') return {
      type: 'minecraft:furnace',
      containerId: 3,
      slots: reads++ === 0 ? [
        { id: 'minecraft:oak_log', section: 'player', slot: 9, count: 1 },
        { id: 'minecraft:oak_planks', section: 'player', slot: 10, count: 8 },
      ] : [{ id: 'minecraft:charcoal', section: 'result', count: 1 }],
    };
  });
  assert.deepEqual(clicks.filter(click => click.action === 'right').map(click => click.slot), [0, 1]);
  assert.deepEqual(result, { to: 'player', item: 'minecraft:charcoal', count: 1 });
});

test('the iron stage credits ingots taken from the native output slot', async () => {
  const { smeltExpeditionIron } = await import('./expedition-furnace.mjs');
  const raw = 'minecraft:raw_iron';
  const coal = 'minecraft:coal';
  const ingot = 'minecraft:iron_ingot';
  const calls = [];
  let reads = 0;
  let taken = false;
  const waits = [];
  const action = async (name, args) => {
    calls.push([name, args]);
    switch (name) {
      case 'get_container':
        return {
          containerId: 7, type: 'minecraft:furnace',
          slots: reads++ < 2 ? [] : [{ section: 'result', id: ingot, count: 7 }],
        };
      case 'get_inventory':
        return { slots: [{ id: ingot, count: taken ? 9 : 2 }] };
      case 'transfer_items':
        if (args.to === 'player') taken = true;
        return { moved: args.count };
      default:
        throw new Error(`Unexpected test action ${name}`);
    }
  };
  action.reportStationary = activity => waits.push(activity);
  await smeltExpeditionIron(action, 7);
  assert.deepEqual(waits, ['smelting']);
  assert.deepEqual(calls.filter(([name]) => name === 'transfer_items'), [
    ['transfer_items', { to: 'container', item: raw, count: 7 }],
    ['transfer_items', { to: 'container', item: coal, count: 1 }],
    ['transfer_items', { to: 'player', item: ingot, count: 7 }],
  ]);
});

test('a stale output or failed transfer cannot count as earned iron', async () => {
  const { smeltExpeditionIron } = await import('./expedition-furnace.mjs');
  let reads = 0;
  await assert.rejects(smeltExpeditionIron(async (name, args) => {
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:iron_ingot', count: 2 }] };
    if (name === 'transfer_items') return { moved: args.to === 'player' ? 0 : args.count };
    return {
      containerId: 7, type: 'minecraft:furnace',
      slots: reads++ === 0 ? [] : [{ section: 'result', id: 'minecraft:iron_ingot', count: 7 }],
    };
  }, 7), /did not take the smelted ingots/);
});

test('three raw iron can smelt directly on two carried planks', async () => {
  const { smeltExpeditionIron } = await import('./expedition-furnace.mjs');
  const plank = { id: 'minecraft:oak_planks', section: 'player', slot: 10, count: 2 };
  const ingot = { id: 'minecraft:iron_ingot', section: 'result', count: 3 };
  const clicks = [];
  let reads = 0;
  let taken = false;
  await smeltExpeditionIron(async (name, args) => {
    switch (name) {
      case 'get_container':
        return { containerId: 7, type: 'minecraft:furnace', slots: reads++ ? [ingot, plank] : [plank] };
      case 'get_inventory': return { slots: taken ? [ingot] : [] };
      case 'transfer_items':
        if (args.to === 'player') taken = true;
        else assert.equal(args.item, 'minecraft:raw_iron');
        return { moved: args.count };
      case 'click_slot': clicks.push(args); return {};
      default: assert.fail(`Unexpected action: ${name}`);
    }
  }, 3, plank.id);
  assert.deepEqual(clicks, [
    { slot: 10, action: 'left' },
    { slot: 1, action: 'right' },
    { slot: 1, action: 'right' },
    { slot: 10, action: 'left' },
  ]);
});

test('a daylight batch uses its native deadline outside the menu and collects from the same furnace', async () => {
  const { smeltExpeditionIron } = await import('./expedition-furnace.mjs');
  const coal = 'minecraft:coal';
  const input = 'minecraft:raw_iron';
  const output = 'minecraft:iron_ingot';
  const position = [1, 64, 0];
  const work = [];
  const actions = [];
  let tick = 0;
  let reopened = false;
  let taken = false;
  const action = async (name, args) => {
    actions.push([name, args, tick]);
    if (name === 'get_container') return { type: 'minecraft:furnace',
      containerId: reopened ? 42 : 3, slots: reopened ? [{ section: 'result', id: output, count: 1 }] : [] };
    if (name === 'observe') {
      tick += 90;
      return { inWorld: true, gameTime: tick, dimension: 'minecraft:overworld', onGround: true, health: 20,
        food: 20, timeOfDay: 300, threats: [], position: { x: 0.5, y: 64, z: 0.5 } };
    }
    if (name === 'get_inventory') return { slots: taken ? [{ id: output, count: 1 }] : [] };
    if (name === 'get_blocks') return { cells: args.size[0] === 1 ? [{ b: 'minecraft:furnace' }] : [] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'transfer_items') {
      if (args.to === 'player') taken = true;
      return { moved: args.count };
    }
    if (name === 'interact_block') {
      assert.deepEqual(args.pos, position);
      reopened = true;
    }
    return {};
  };
  action.reportIdleWork = (activity, event) => work.push([activity, event.job]);
  await smeltExpeditionIron(action, 1, coal, position);
  assert.deepEqual(work, [['smelting', 'survey']]);
  assert.ok(actions.some(([name, args]) => name === 'stop' && args.closeScreen));
  const interaction = actions.find(([name]) => name === 'interact_block');
  assert.ok(interaction[2] >= actions.find(([name]) => name === 'stop')[2] + 188);
  assert.ok(actions.some(([name, args]) => name === 'transfer_items' && args.item === input));
  assert.ok(taken);
});

for (const [scenario, meat, sticks] of [
  ['XZoSL4: two of three sticks cook one of six mutton', 6, 3],
  ['DmaFZQ: cook only the spare portion with two of five sticks', 2, 5],
]) test(scenario, async () => {
  const { cookExpeditionMutton } = await import('./expedition-furnace.mjs');
  const inputs = [];
  const collected = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_container': return { type: 'minecraft:furnace', containerId: 1, slots: inputs.length
        ? [{ id: 'minecraft:cooked_mutton', section: 'result', count: 1 }]
        : [{ id: 'minecraft:mutton', section: 'player', slot: 3, count: meat },
          { id: 'minecraft:stick', section: 'player', slot: 7, count: sticks }] };
      case 'click_slot':
        if (args.action === 'right') inputs.push(args.slot);
        return {};
      case 'transfer_items': collected.push(args.item); return { moved: 1 };
      default: assert.fail(name);
    }
  };
  action.reportStationary = () => assert.fail('The one-portion batch was already ready');
  await cookExpeditionMutton(action);
  assert.deepEqual(inputs, [0, 1, 1]);
  assert.ok(collected.includes('minecraft:cooked_mutton'));
});

test('Z3h2gu: cook three portions on two planks when daylight and Mushroom’s share allow', async () => {
  const { cookExpeditionMutton } = await import('./expedition-furnace.mjs');
  for (const [raw, daylightMeals, expected] of [[6, 22, 3], [6, 2, 2], [3, 22, 2]]) {
    const loaded = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_container': return { type: 'minecraft:furnace', containerId: 4, slots: loaded.length
          ? [{ id: 'minecraft:cooked_mutton', section: 'result', count: expected }]
          : [{ id: 'minecraft:mutton', section: 'player', slot: 31, count: raw },
            { id: 'minecraft:oak_planks', section: 'player', slot: 28, count: 4 }] };
        case 'click_slot':
          if (args.action === 'right') loaded.push(args.slot);
          return {};
        case 'transfer_items': return {};
        default: assert.fail(name);
      }
    };
    action.reportStationary = () => assert.fail('The batch should be complete');
    await cookExpeditionMutton(action, undefined, daylightMeals);
    assert.deepEqual(loaded, [...Array(expected).fill(0), 1, 1]);
  }
});

test('camp cooking stays close enough to reopen the furnace under low branches', async () => {
  const { cookExpeditionMutton } = await import('./expedition-furnace.mjs');
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const furnace = [-72, 66, 17];
  const cells = [-71, -70, -69, -68].map(x => ({ x, y: 65, z: 18, b: 'minecraft:grass_block' }));
  const drop = { id: 42, pos: [-69.5, 66, 18.5], item: { id: 'minecraft:cobblestone', count: 1 } };
  const walks = [];
  let x = -70.11939187218863;
  let gameTime = 4_888;
  let opened = false;
  let collected = false;
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_container': return { type: 'minecraft:furnace', containerId: opened ? 2 : 1, slots: opened
        ? [{ id: 'minecraft:cooked_mutton', section: 'result', count: 2 }]
        : [{ id: 'minecraft:mutton', section: 'player', slot: 5, count: 4 },
          { id: 'minecraft:oak_planks', section: 'player', slot: 29, count: 4 }] };
      case 'observe':
        gameTime += 25;
        return { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20, food: 20,
          threats: [], position: { x, y: 66, z: 18.540980519751443 }, timeOfDay: gameTime, gameTime };
      case 'get_blocks': return { cells: args.size[0] === 1 ? [{ b: 'minecraft:furnace' }] : cells };
      case 'get_entities': return { entities: pickedUp ? [] : [drop] };
      case 'get_inventory': return { slots: pickedUp ? [drop.item] : [] };
      case 'go_to':
        walks.push(args.pos);
        if (args.maxTicks === 25) return { arrived: false, reason: 'timed out 2.78 blocks away' };
        x = args.pos[0] + 0.5;
        pickedUp = true;
        return { arrived: true };
      case 'interact_block':
        assert.deepEqual(args.pos, furnace);
        assert.ok(Math.hypot(x + 71.5, 1.12, 1.040980519751443) <= 4);
        opened = true;
        return { screenOpened: 'FurnaceScreen' };
      case 'transfer_items':
        collected ||= args.item === 'minecraft:cooked_mutton';
        return { moved: 2 };
      case 'stop':
      case 'click_slot':
      case 'look': return {};
      default: assert.fail(name);
    }
  };
  action.idlePulse = (_, player, options) => doIdleWork(action, player, options);
  await cookExpeditionMutton(action, furnace);
  assert.ok(pickedUp);
  assert.ok(collected, 'The player gets the cooked batch without a return walk through the branches');
  assert.deepEqual(walks, [[-70, 66, 18]]);
});

test('the idle work menu respects the dog, the clock, and the main task deadline', async () => {
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const work = [];
  const action = async name => {
    work.push(name);
    return { entities: [] };
  };
  action.idleCompanion = () => 'original-dog';
  const pose = { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20, food: 18,
    position: { x: 0.5, y: 64, z: 0.5 }, timeOfDay: 300, gameTime: 150, threats: [] };
  const context = { anchor: [0.5, 64, 0.5], due: 200, tried: new Set() };
  assert.equal(await doIdleWork(action, pose, context), undefined);
  assert.deepEqual(work, ['get_entities']);
  work.length = 0;
  assert.equal(await doIdleWork(action, { ...pose, timeOfDay: 13_000 }, context), undefined);
  assert.equal(await doIdleWork(action, { ...pose, gameTime: 195 }, context), undefined);
  assert.deepEqual(work, []);
});

test('camp cooking gives up the furnace menu when a zombie approaches', async () => {
  const { cookExpeditionMutton } = await import('./expedition-furnace.mjs');
  let loaded = false;
  let polls = 0;
  await cookExpeditionMutton(async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 19,
          threats: loaded ? [{ type: 'minecraft:zombie', distance: 2.7 }] : [] };
      case 'get_container':
        polls++;
        return { type: 'minecraft:furnace', containerId: 1, slots: loaded
          ? [{ id: 'minecraft:cooked_mutton', section: 'result', count: 2 }]
          : [{ id: 'minecraft:mutton', section: 'player', slot: 5, count: 4 },
            { id: 'minecraft:oak_planks', section: 'player', slot: 29, count: 4 }] };
      case 'click_slot':
        loaded ||= args.slot === 1;
        return {};
      default: assert.fail('The unsafe batch should return control before ' + name);
    }
  }, [44, 68, 77]);
  assert.ok(loaded);
  assert.equal(polls, 1, 'Stop waiting before polling the furnace again');
});

test('XMaody: a stale walk cannot pull the player away while two meals cook', async () => {
  const { cookExpeditionMutton } = await import('./expedition-furnace.mjs');
  const { controllerWheelReason } = await import('./expedition-wheel.mjs');
  const furnace = [320, 74, 29];
  let waiting = false, reopened = false, collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        if (waiting) assert.ok(controllerWheelReason(), 'retain control while the furnace runs');
        return { inWorld: true, onGround: true, health: 20, food: 17, threats: [],
          dimension: 'minecraft:overworld', position: { x: 319.3, y: 74, z: 29.767 },
          gameTime: waiting ? 8987 : 8587, timeOfDay: waiting ? 8987 : 8587 };
      case 'get_container': return { type: 'minecraft:furnace', containerId: reopened ? 2 : 1,
        slots: reopened ? [{ section: 'result', id: 'minecraft:cooked_mutton', count: 2 }]
          : [{ section: 'player', slot: 33, id: 'minecraft:mutton', count: 3 },
            { section: 'player', slot: 29, id: 'minecraft:jungle_planks', count: 4 }] };
      case 'click_slot': return;
      case 'stop': waiting = true; return;
      case 'get_blocks': return { cells: [{ b: 'minecraft:furnace' }] };
      case 'interact_block':
        assert.deepEqual(args.pos, furnace);
        waiting = false;
        reopened = true;
        return;
      case 'transfer_items': collected ||= args.item === 'minecraft:cooked_mutton'; return;
      default: assert.fail(name);
    }
  };
  await cookExpeditionMutton(action, furnace);
  assert.ok(collected);
  assert.equal(controllerWheelReason(), undefined);
});

test('f9WaGq: four leaf litter cook two portions without spending the three sticks', async () => {
  const { campCookingFuel } = await import('./expedition-furnace.mjs');
  const litter = { id: 'minecraft:leaf_litter', count: 4 };
  const meat = { id: 'minecraft:mutton', count: 6 };
  const slots = [meat, { id: 'minecraft:stick', count: 3 }, litter];
  assert.deepEqual(campCookingFuel(slots, meat.count - 1),
    { stack: litter, items: 4, meals: 2, capacity: 2 });
});

test('PZQ5js: pick up a stick within furnace reach while three meals cook', async () => {
  const { cookExpeditionMutton } = await import('./expedition-furnace.mjs');
  const { doIdleWork } = await import('./expedition-idle-work.mjs');
  const furnace = [-224, 68, 213];
  const cells = [{ x: -224, y: 68, z: 213, b: 'minecraft:furnace' }];
  for (let x = -225; x <= -222; x++) for (let z = 213; z <= 216; z++) {
    cells.push({ x, y: 67, z, b: 'minecraft:grass_block' });
  }
  const stick = { id: 1, pos: [-224.93, 68, 215.71], item: { id: 'minecraft:stick', count: 1 } };
  let finished = false, target;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, food: 20, gameTime: finished ? 8414 : 7814, timeOfDay: 7814, threats: [],
        position: target ? { x: target[0] + 0.5, y: 68, z: target[2] + 0.5 } : { x: -221.497, y: 68, z: 213.665 } };
      case 'get_container': return { type: 'minecraft:furnace', containerId: 5, slots: finished
        ? [{ section: 'result', id: 'minecraft:cooked_mutton', count: 3 }]
        : [{ section: 'player', slot: 5, id: 'minecraft:mutton', count: 4 },
          { section: 'player', slot: 29, id: 'minecraft:oak_planks', count: 2 }] };
      case 'get_blocks': return { cells };
      case 'get_entities': return { entities: args.radius >= 4 ? [stick] : [] };
      case 'get_inventory': return { slots: target?.[0] === -225 ? [stick.item] : [] };
      case 'go_to': target = args.pos; return { arrived: true };
      default: return {};
    }
  };
  action.idlePulse = async (activity, pose, options) => {
    const job = await doIdleWork(action, pose, { activity, ...options });
    assert.equal(job?.gathered, 1);
    finished = true;
    return true;
  };
  await cookExpeditionMutton(action, furnace);
  assert.deepEqual(target, [-225, 68, 215]);
});

test('AJZ4K5: cook one spare portion with a replaced wooden tool at camp', async () => {
  const { campCookingFuel } = await import('./expedition-furnace.mjs');
  const slots = ['cobblestone', 'mutton', 'furnace', 'oak_log', 'cooked_mutton', 'wooden_sword',
    'wooden_pickaxe', 'stone_sword', 'stone_pickaxe'].map((id, slot) => ({
    id: 'minecraft:' + id, slot, count: [64, 3, 1, 1, 1, 1, 1, 1, 1][slot],
  }));
  const spare = slots[1].count - 1;
  assert.deepEqual(campCookingFuel(slots, spare), { stack: slots[5], items: 1, meals: 1, capacity: 1 });
  assert.equal(campCookingFuel(slots.slice(0, 7), spare), undefined);
  assert.equal(campCookingFuel(slots, 0), undefined);
  assert.equal(campCookingFuel([...slots, { id: 'minecraft:stick', count: 2 }], spare).stack.id, 'minecraft:stick');
});
