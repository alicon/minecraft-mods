const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

const player = {
  inWorld: true, onGround: true, dimension: 'minecraft:overworld', gameTime: 1000,
  position: { x: 7, y: 72, z: 10 }, food: 6, health: 18, timeOfDay: 5000,
};
const before = { slots: [] };

test('a real Rules boundary stays playable while advice is pending and records a visible food gain', async t => {
  const { createFleetCampaign } = await import('./expedition-fleet-campaign.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-fleet-task-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  let carried = before;
  let fed = player;
  let executions = 0;
  const { reviewAtBoundary: boundary } = await createFleetCampaign(report, async () => {}, {
    ask: () => pending,
    forage: async () => {
      executions++;
      carried = { slots: [{ id: 'minecraft:bread', count: 1 }] };
      return true;
    },
    eat: async () => {
      carried = before;
      fed = { ...player, food: 11 };
      return true;
    },
  });
  const action = async name => name === 'get_inventory' ? carried : fed;
  await boundary(action, player, { phase: 'stone', dog: 'original' });
  assert.equal(executions, 0);
  release({ goal: 'gather-food', reason: 'The player needs food.', provider: 'test' });
  await pending;
  await boundary(action, player, { phase: 'iron', dog: 'original' });
  const events = (await readFile(join(report, 'expedition-review-decisions.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.map(event => event.event), ['requested', 'selected', 'accepted', 'attempted', 'outcome']);
  assert.equal(events[4].id, events[3].id);
  assert.equal(events[4].result, 'made-progress');
  assert.equal(events[4].evidence.foodNow, 11);
  assert.equal(executions, 1);
});

test('the Rules boundary declines advice if a threat appears while the adviser is thinking', async t => {
  const { createFleetCampaign } = await import('./expedition-fleet-campaign.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-fleet-threat-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const { reviewAtBoundary: boundary } = await createFleetCampaign(report, async () => {}, {
    ask: async () => ({ goal: 'gather-food', reason: 'The player needs food.', provider: 'test' }),
    forage: async () => assert.fail('Rules must keep input while a threat is close'),
  });
  await boundary(async () => before, player, { phase: 'camp' });
  await boundary(async () => before, {
    ...player, threats: [{ type: 'minecraft:skeleton', distance: 4 }],
  }, { phase: 'adoption' });
  const events = (await readFile(join(report, 'expedition-review-decisions.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.at(-1).result, 'unsuitable-at-boundary');
  assert.equal(events.some(event => event.event === 'accepted'), false);
});

test('camp restocking banks one spare pickaxe and meal even when Mushroom catches a mineshaft scent', async () => {
  const { verifyAndStockCamp } = await import('./expedition-home.mjs');
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  const camp = { bed: [48, 80, -96] };
  const table = [50, 80, -98];
  const chest = [50, 80, -94];
  const slots = [
    { slot: 25, section: 'player', invSlot: 8, id: 'minecraft:iron_pickaxe', count: 1 },
    { slot: 26, section: 'player', invSlot: 9, id: 'minecraft:stone_pickaxe', count: 1 },
    { slot: 27, section: 'player', id: 'minecraft:cooked_beef', count: 3 },
  ];
  let menuOpen = false;
  let carried;
  let crosshair;
  let now = 10_000;
  const actions = [];
  const safePlayer = { ...player, health: 20, food: 20, timeOfDay: 2240,
    position: { x: 49.456, y: 80, z: -95.5 } };
  const followScent = createScentFollower({
    now: () => now,
    readNotice: async () => ({ at: now, target: 'structure.mushroom_yorkie.mineshaft' }),
    action: async name => {
      assert.equal(name, 'get_entities');
      return { entities: [{ uuid: 'original', health: 12, sitting: false, sleeping: false,
        distance: 4.66, pos: [47.13, 80, -99.53] }] };
    },
    advance: async () => assert.fail('The mineshaft scent interrupted the camp chest interaction'),
    report: () => {},
  });
  const action = async (name, args) => {
    actions.push(name);
    switch (name) {
      case 'get_blocks': return { cells: [
        { x: 47, y: 80, z: -96, b: 'minecraft:red_bed' },
        { x: 48, y: 80, z: -96, b: 'minecraft:red_bed' },
        { x: 48, y: 79, z: -96, b: 'minecraft:stone' },
        { x: 50, y: 80, z: -98, b: 'minecraft:crafting_table' },
        { x: 50, y: 80, z: -94, b: 'minecraft:chest' },
      ] };
      case 'look':
        assert.ok([String(table), String(chest)].includes(String(args.at)));
        crosshair = { block: String(args.at) === String(chest) ? 'minecraft:chest' : 'minecraft:crafting_table',
          pos: args.at };
        return true;
      case 'observe': {
        const observed = { ...safePlayer, crosshair };
        if (crosshair?.block !== 'minecraft:chest' || menuOpen) return observed;
        now += 1_000;
        return followScent(observed, 'original');
      }
      case 'interact_block':
        assert.deepEqual(args.pos, chest);
        menuOpen = true;
        return { screenOpened: 'ContainerScreen' };
      case 'get_inventory':
        return { slots: [{ slot: 8, id: 'minecraft:iron_pickaxe', count: 1, maxDamage: 250 },
          { slot: 9, id: 'minecraft:stone_pickaxe', count: 1, maxDamage: 131 }] };
      case 'get_container':
        assert.equal(menuOpen, true);
        return { slots: slots.map(stack => ({ ...stack })), emptyContainerSlots: [2], carried };
      case 'click_slot': {
        const slot = slots.find(stack => stack.slot === args.slot);
        if (args.action === 'shift') {
          assert.equal(slot.id, 'minecraft:stone_pickaxe');
          slot.section = 'container';
          slot.slot = 1;
        } else if (args.action === 'right') {
          assert.equal(carried.id, 'minecraft:cooked_beef');
          slots.push({ slot: args.slot, section: 'container', id: carried.id, count: 1 });
          carried.count--;
        } else if (carried) {
          slots.push({ ...carried, slot: args.slot, section: 'player' });
          carried = undefined;
        } else {
          carried = { id: slot.id, count: slot.count };
          slots.splice(slots.indexOf(slot), 1);
        }
        return { carried };
      }
      case 'stop':
        assert.equal(carried, undefined);
        menuOpen = false;
        return {};
      default: assert.fail(name);
    }
  };
  await verifyAndStockCamp(action, camp);
  assert.equal(slots.find(slot => slot.slot === 27).count, 2);
  assert.equal(slots.find(slot => slot.slot === 25).section, 'player');
  assert.deepEqual(slots.filter(slot => slot.section === 'container').map(slot => [slot.id, slot.count]), [
    ['minecraft:stone_pickaxe', 1], ['minecraft:cooked_beef', 1],
  ]);
  const clicks = actions.filter(name => name === 'click_slot').length;
  await verifyAndStockCamp(action, camp);
  assert.equal(actions.filter(name => name === 'click_slot').length, clicks);
});

test('a rescue job verifies the original Mushroom and refuses a different nearby dog', async t => {
  const { createFleetCampaign } = await import('./expedition-fleet-campaign.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-fleet-reunion-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const safe = { ...player, food: 18 };
  const original = { uuid: 'original', distance: 9, health: 8, pos: [16, 72, 10] };
  const replacement = { uuid: 'replacement', distance: 1, health: 15, pos: [8, 72, 10] };
  let entities = [replacement, original];
  let searched = 0;
  let tick = 1000;
  const { reviewAtBoundary: boundary } = await createFleetCampaign(report, async () => {}, {
    ask: async () => ({ goal: 'reunite-mushroom', reason: 'Mushroom fell behind.', provider: 'test' }),
    regroup: async (_action, dog, position) => {
      assert.equal(dog, original.uuid);
      assert.deepEqual(position, original.pos);
      searched++;
      entities = searched === 1 ? [replacement] : [replacement, { ...original, distance: 3 }];
    },
  });
  const action = async name => {
    if (name === 'get_inventory') return before;
    if (name === 'get_entities') return { entities };
    if (name === 'observe') return { ...safe, gameTime: tick + 10 };
    assert.fail(name);
  };
  const checkpoint = { phase: 'iron', dog: original.uuid };
  for (tick of [1000, 1020]) await boundary(action, { ...safe, gameTime: tick }, checkpoint);
  assert.equal(searched, 1);
  entities = [replacement, original];
  for (tick of [3020, 3040]) await boundary(action, { ...safe, gameTime: tick }, checkpoint);
  const events = (await readFile(join(report, 'expedition-review-decisions.jsonl'), 'utf8'))
    .trim().split('\n').map(JSON.parse);
  assert.equal(events.filter(event => event.event === 'accepted').length, 2);
  const outcomes = events.filter(event => event.event === 'outcome');
  assert.deepEqual(outcomes.map(event => event.result), ['no-progress', 'made-progress']);
  assert.equal(outcomes[1].evidence.companion.id, original.uuid);
  assert.equal(outcomes[1].evidence.companion.distance, 3);
});

test('a sealed shelter can accept lighting advice without blocking the night watch', async t => {
  const { createFleetCampaign } = await import('./expedition-fleet-campaign.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-fleet-shelter-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  let lights = 0;
  const { reviewShelter } = await createFleetCampaign(report, async () => {}, {
    ask: () => pending,
    light: async () => {
      lights++;
      return [8, 72, 10];
    },
  });
  const sheltered = { ...player, timeOfDay: 15300, food: 17 };
  const action = async name => {
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:torch', count: 4 }] };
    if (name === 'observe') return sheltered;
    assert.fail(name);
  };
  await reviewShelter(action, sheltered, async () => {});
  assert.equal(lights, 0);
  release({ goal: 'light-shelter', reason: 'There is a torch in a closed shelter.', provider: 'test' });
  await pending;
  await reviewShelter(action, { ...sheltered, gameTime: 1040 }, async () => {});
  await reviewShelter(action, { ...sheltered, gameTime: 2300 }, async () => {});
  assert.equal(lights, 1);
  const events = (await readFile(join(report, 'expedition-review-decisions.jsonl'), 'utf8'))
    .trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.map(event => event.event), ['requested', 'selected', 'accepted', 'attempted', 'outcome']);
  assert.equal(events[4].result, 'made-progress');
  assert.deepEqual(events[4].evidence.torch, [8, 72, 10]);
});

test('missed forage after respawn changes the return plan using fresh safety evidence', async () => {
  const { provisionDroppedLoadout } = await import('./expedition-home.mjs');
  const destination = [-97, 66, -233];
  const searches = [];
  const forage = async (_action, options) => {
    searches.push(options);
    return searches.length === 2;
  };
  const bright = { ...player, food: 16, health: 19, timeOfDay: 2063 };
  const action = async name => {
    assert.equal(name, 'observe');
    return bright;
  };
  assert.equal(await provisionDroppedLoadout(action, destination, forage), 'daylight-return');
  assert.deepEqual(searches, [{ toward: destination, minimum: 2 }]);

  searches.length = 0;
  const danger = async name => {
    assert.equal(name, 'observe');
    return { ...bright, threats: [{ distance: 5, type: 'minecraft:zombie' }] };
  };
  assert.equal(await provisionDroppedLoadout(danger, destination, forage), 'packed');
  assert.deepEqual(searches, [{ toward: destination, minimum: 2 }, { minimum: 2 }]);
});

test('native camp inspection only credits an accessible workbench beside a supported bed', async () => {
  const { inspectUsableCamp } = await import('./expedition-home.mjs');
  const camp = { bed: [7, 72, 10] };
  const station = [8, 72, 10];
  const atCamp = { ...player, position: { x: 7.5, y: 72, z: 11.5 } };
  const cells = [
    { x: 7, y: 72, z: 10, b: 'minecraft:red_bed' },
    { x: 7, y: 72, z: 9, b: 'minecraft:red_bed' },
    { x: 7, y: 71, z: 10, b: 'minecraft:stone' },
    { x: 8, y: 72, z: 10, b: 'minecraft:crafting_table' },
  ];
  let reachable = false;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'look') {
      assert.deepEqual(args.at, station);
      return true;
    }
    if (name === 'observe') return { ...atCamp,
      crosshair: reachable ? { pos: station, block: 'minecraft:crafting_table' } : { block: 'minecraft:stone' } };
    assert.fail(name);
  };
  assert.equal((await inspectUsableCamp(action, atCamp, camp)).camp, undefined);
  reachable = true;
  const proof = await inspectUsableCamp(action, atCamp, camp);
  assert.deepEqual(proof.camp, { usable: true, facility: 'workbench', position: station });
});

test('the wool scout can defer movement to a safe supplies job and then refresh the wool count', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  let refreshed = false;
  const action = async name => {
    if (name === 'get_inventory') return { slots: refreshed ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
    if (name === 'observe') return player;
    assert.fail(name);
  };
  const result = await gatherWool(action, null, null, null, null, [], { tendSupplies: async observed => {
    assert.equal(observed.food, 6);
    refreshed = true;
    return true;
  } });
  assert.equal(result, 'white');
});

test('the injured and hungry daylight player can recover food at the current job boundary', async t => {
  const { createFleetCampaign } = await import('./expedition-fleet-campaign.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-daylight-food-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  let current = { ...player, food: 15, health: 11 };
  let carried = before;
  const offered = [];
  const { reviewAtBoundary } = await createFleetCampaign(report, async () => {}, {
    ask: async (_report, _id, _observation, goals) => {
      offered.push(Object.keys(goals));
      return { goal: 'gather-food', reason: 'Eat before walking farther.', provider: 'test' };
    },
    forage: async (_action, options) => {
      assert.equal(options.daylightRecovery, true);
      carried = { slots: [{ id: 'minecraft:bread', count: 1 }] };
    },
    eat: async () => {
      carried = before;
      current = { ...current, food: 20 };
    },
  });
  const action = async name => name === 'get_inventory' ? carried : current;
  const checkpoint = { phase: 'stone' };
  await reviewAtBoundary(action, current, checkpoint);
  await reviewAtBoundary(action, current, checkpoint);
  assert.deepEqual(offered, [['gather-food', 'continue']]);
  const events = (await readFile(join(report, 'expedition-review-decisions.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.at(-1).result, 'made-progress');
  assert.equal(events.at(-1).evidence.foodNow, 20);
});
