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
