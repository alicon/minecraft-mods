const assert = require('node:assert/strict');
const test = require('node:test');

function cell(x, y, z, type = 'grass_block') {
  return { x, y, z, b: `minecraft:${type}` };
}

test('the reserved recovery meal moves out of reach of automatic hotbar eating', async () => {
  const { packRecoveryMeal } = await import('./expedition-home.mjs');
  const actions = [];
  await packRecoveryMeal(async (name, args) => {
    actions.push([name, args]);
    if (name === 'get_inventory') return { slots: [
      { slot: 2, id: 'minecraft:beef', count: 1 },
      { slot: 9, id: 'minecraft:stick', count: 2 },
    ] };
    return {};
  });
  assert.deepEqual(actions, [
    ['get_inventory', undefined],
    ['stop', { closeScreen: true }],
    ['click_slot', { slot: 10, action: 'swap', hotbar: 2 }],
  ]);
});

test('rotten flesh is available to Mushroom without becoming a player ration', async () => {
  const { dogMealCount, feedAdoptedDog, spareExpeditionMeal } = await import('./expedition-home.mjs');
  const emergencyFood = { id: 'minecraft:rotten_flesh', count: 2, slot: 1 };
  const chicken = { id: 'minecraft:chicken', count: 1, slot: 2 };
  const stock = { mainHand: emergencyFood, slots: [emergencyFood] };
  const dog = { id: 22, uuid: 'original', distance: 2.2, pos: [2, 64, 0], health: 12 };
  const action = async (name, args) => {
    if (name === 'get_inventory') return stock;
    if (name === 'observe') return { onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 },
      crosshair: { id: dog.id } };
    if (name === 'get_entities') return { entities: [dog] };
    if (name === 'look') return {};
    if (name === 'select_slot') {
      stock.mainHand = stock.slots.find(stack => stack.slot === args.slot);
      return { mainHand: stock.mainHand };
    }
    if (name === 'interact_entity') {
      assert.equal(args.entityId, dog.id);
      assert.equal(stock.mainHand.id, emergencyFood.id, 'Keep the player ration for the owner');
      stock.mainHand.count--;
      return { success: true };
    }
    assert.fail(name);
  };
  assert.equal(dogMealCount(stock), 2);
  assert.equal(spareExpeditionMeal(stock), undefined);
  stock.slots.push(chicken);
  assert.equal(spareExpeditionMeal(stock), chicken.id);
  assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 64, 0], 1), true);
  assert.equal(dogMealCount(stock), 2);
  assert.equal(chicken.count, 1);
  assert.equal(spareExpeditionMeal(stock), chicken.id);
});

test('caught fish can feed Mushroom and supply a spare player ration', async () => {
  const { dogMealCount, feedAdoptedDog, spareExpeditionMeal } = await import('./expedition-home.mjs');
  const fish = { id: 'minecraft:salmon', count: 2, slot: 1 };
  const cookedFish = { id: 'minecraft:cooked_cod', count: 1, slot: 2 };
  const stock = { mainHand: fish, slots: [fish, cookedFish] };
  const dog = { id: 22, uuid: 'original', distance: 2.2, pos: [2, 64, 0], health: 6.5 };
  const action = async (name, args) => {
    if (name === 'get_inventory') return stock;
    if (name === 'observe') return { onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 },
      crosshair: { id: dog.id } };
    if (name === 'get_entities') return { entities: [dog] };
    if (name === 'look') return {};
    if (name === 'interact_entity') {
      assert.equal(args.entityId, dog.id);
      fish.count--;
      dog.health++;
      return { success: true };
    }
    assert.fail(name);
  };
  assert.equal(dogMealCount(stock), 3);
  assert.equal(spareExpeditionMeal(stock), cookedFish.id);
  stock.slots = [fish];
  assert.equal(spareExpeditionMeal(stock), fish.id);
  assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 64, 0], 1), true);
  assert.equal(dogMealCount(stock), 1);
});

test('GPbxiS: hold out the meal while Mushroom turns back from beyond eight blocks', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const meat = { id: 'minecraft:mutton', count: 6, slot: 3 };
  const dog = { id: 278, uuid: 'original', health: 12 };
  const ranges = [8.27, 5.5, 2];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { mainHand: meat, slots: [meat] };
      case 'observe': return { onGround: true, health: 20, position: { x: 0, y: 70, z: 0 },
        crosshair: ranges.length ? { type: 'miss' } : { id: dog.id } };
      case 'get_entities': {
        const distance = ranges.shift();
        return { entities: [{ ...dog, distance, pos: [0, 70, distance] }] };
      }
      case 'look': return {};
      case 'interact_entity':
        assert.equal(ranges.length, 0);
        assert.equal(args.entityId, dog.id);
        meat.count--;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 70, 0], 6, { inPlace: true }), true);
  assert.equal(meat.count, 5);
});

test('golden carrots from a Nether expedition can feed the original Mushroom', async () => {
  const { dogMealCount, feedAdoptedDog, spareExpeditionMeal } = await import('./expedition-home.mjs');
  const carrot = { id: 'minecraft:golden_carrot', count: 2, slot: 4 };
  const stock = { mainHand: carrot, slots: [carrot] };
  const dog = { id: 22, uuid: 'original', distance: 1, pos: [1.5, 64, 0.5], health: 11 };
  let offers = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return stock;
      case 'observe': return { onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 },
        crosshair: { id: dog.id } };
      case 'get_entities': return { entities: [dog] };
      case 'look': return {};
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        carrot.count--;
        offers++;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(dogMealCount(stock), 2);
  assert.equal(spareExpeditionMeal(stock), carrot.id);
  assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 64, 0], 4, { inPlace: true }), true);
  assert.equal(offers, 1);
  assert.equal(dogMealCount(stock), 1);
  assert.equal(spareExpeditionMeal(stock), undefined);
});

test('the last companion meal stays reserved from pickup through the offer (yeVwbv)', async () => {
  const { withCompanionMealReserved } = await import('./expedition-home.mjs');
  let autoEat = true;
  let mutton = 0;
  const action = async (name, settings) => {
    assert.equal(name, 'set_reflexes');
    if (settings) autoEat = settings.autoEat;
    return { autoEat };
  };

  await withCompanionMealReserved(action, async () => {
    mutton = 1;
    await Promise.resolve();
    if (autoEat) mutton--;
    assert.equal(mutton, 1);
    mutton--;
    assert.equal(autoEat, false);
  });
  assert.equal(mutton, 0);
  assert.equal(autoEat, true);

  await assert.rejects(withCompanionMealReserved(action, async () => {
    assert.equal(autoEat, false);
    throw new Error('Could not reach Mushroom');
  }), /Could not reach Mushroom/);
  assert.equal(autoEat, true);
});

test('a structure scent waits until Mushroom gets his meal (Grc9Vb)', async () => {
  const { withCompanionMealReserved } = await import('./expedition-home.mjs');
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  const dog = { uuid: 'original', pos: [206.44, 64, 642.43], health: 12, sitting: false, sleeping: false };
  const owner = { inWorld: true, onGround: true, health: 20, food: 14, timeOfDay: 40,
    position: { x: 209.562, y: 65, z: 645.498 } };
  let now = 10_000;
  const pursuits = [];
  const followScent = createScentFollower({
    now: () => now,
    readNotice: async () => ({ at: now, target: 'structure.mushroom_yorkie.trial_chambers' }),
    action: async name => {
      assert.equal(name, 'get_entities');
      return { entities: [dog] };
    },
    followMoving: async () => ({ player: owner, reason: 'test ended' }),
    report: (name, event) => {
      if (event.state === 'started') pursuits.push(event.target);
    },
  });
  const action = async name => {
    assert.equal(name, 'set_reflexes');
    return { autoEat: false };
  };

  await withCompanionMealReserved(action, async () => {
    await followScent(owner, dog.uuid);
    assert.deepEqual(pursuits, [], 'The Trial Chambers scent can wait for the meal');
  });
  now += 1_001;
  await followScent(owner, dog.uuid);
  assert.deepEqual(pursuits, ['structure.mushroom_yorkie.trial_chambers']);
});

test('AIL60F: walk down a safe two-block bank to feed Mushroom below the rim', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const rim = [-172, 68, -192], shelf = [-171, 66, -192];
  const ground = [cell(-172, 67, -192, 'grass_block'), cell(-173, 67, -192, 'grass_block'),
    cell(-171, 65, -192, 'grass_block'), cell(-170, 62, -194, 'water')];
  for (let z = -193; z >= -196; z--) ground.push(cell(-171, 64, z, 'grass_block'));
  const meal = 'minecraft:bread';
  let at = rim, portions = 1;
  const action = async (name, args) => {
    const [x, y, z] = at;
    const down = y === shelf[1];
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, threats: [],
      position: { x: x + 0.5, y, z: z + 0.5 }, crosshair: down ? { id: 7 } : { type: 'miss' } };
    if (name === 'get_entities') return { entities: [{ id: 7, uuid: 'original', health: 12,
      pos: down ? [-170.5, 65, -192.5] : [-169.75, 62.66, -194.29], distance: down ? 1.4 : 6.27 }] };
    if (name === 'get_inventory') return { mainHand: { id: meal }, slots: [{ id: meal, count: portions }] };
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, shelf);
      at = args.pos;
      return { arrived: true };
    }
    if (name === 'look') return {};
    assert.equal(name, 'interact_entity');
    assert.ok(down);
    assert.equal(args.entityId, 7);
    portions--;
    return { success: true };
  };
  assert.ok(await feedAdoptedDog(action, 'original', rim, 3));
  assert.equal(portions, 0);
});

test('a missed first meal can regroup beyond the bed radius before retrying Use', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', id: 17, health: 9, pos: [32.5, 64, 0.5] };
  let x = 12;
  let meals = 2;
  let looking = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': {
        const food = { id: 'minecraft:mutton', count: meals, slot: 0 };
        return { slots: [food], mainHand: food };
      }
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: x + 0.5, y: 64, z: 0.5 },
        crosshair: looking ? { id: dog.id } : undefined };
      case 'get_entities': return { entities: [{ ...dog, distance: 32 - x }] };
      case 'get_blocks': return { cells: Array.from({ length: 39 }, (_, i) => cell(i, 63, 0, 'stone')) };
      case 'go_to':
        assert.ok(args.pos[0] > x);
        x = args.pos[0];
        return { arrived: true, position: [x + 0.5, 64, 0.5] };
      case 'look':
        assert.equal(args.entityId, dog.id);
        looking = true;
        return {};
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        assert.ok(32 - x <= 4.4);
        meals--;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 64, 0], 1, { regroupTrail: [] }), true);
  assert.equal(meals, 1);
});

test('lqN2Jl: gather a missing first meal with the original dog after leaving the shelter', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  for (const [firstMeal, inPlace, together] of [[true, false, true], [true, true, true], [false, false, true], [true, false, false]]) {
    const dog = { id: 22, uuid: 'original', pos: [1, 68, 0], distance: 2, health: 12 };
    const other = { ...dog, id: 30, uuid: 'other' };
    const meal = { id: 'minecraft:beef', count: 1, slot: 1 };
    const dropped = { id: 25, pos: [3, 68, 0], distance: 3, item: meal };
    const calls = [];
    let carried = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: carried ? [meal] : [], mainHand: carried ? meal : undefined };
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 19, threats: [],
          dimension: 'minecraft:overworld', timeOfDay: 120, position: { x: 0, y: 68, z: 0 }, crosshair: { id: dog.id } };
        case 'get_entities': return { entities: args.type ? (together ? [other, dog] : [other]) : [dropped] };
        case 'go_to':
          assert.equal(args.entityId, dropped.id);
          carried = true;
          calls.push('gather');
          return { arrived: true };
        case 'look': assert.equal(args.entityId, dog.id); return {};
        case 'interact_entity':
          assert.equal(args.entityId, dog.id);
          assert.ok(carried);
          calls.push('feed');
          carried = false;
          return { success: true };
        default: assert.fail(name);
      }
    };
    const expected = firstMeal && !inPlace && together;
    assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 68, 0], 1, { firstMeal, inPlace }), expected);
    assert.deepEqual(calls, expected ? ['gather', 'feed'] : []);
    assert.equal(carried, false);
  }
});

test('feeding only succeeds when the original dog is reached and consumes one meal', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  for (const [hit, accepted, inPlace] of [[19, true], [22, true], [22, false], [22, true, true], [null, true, true]]) {
    let count = 2;
    const dog = { id: 22, uuid: 'original', distance: 2, pos: [2, 64, 0] };
    const decoy = { ...dog, id: 19, uuid: 'other' };
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { onGround: true, position: { x: 0, y: 64, z: 0 },
          crosshair: hit === null ? { pos: [1, 64, 0], block: 'minecraft:stone' } : { id: hit } };
        case 'get_entities': return { entities: [decoy, dog] };
        case 'get_inventory': return { mainHand: { id: 'minecraft:mutton' }, slots: [{ id: 'minecraft:mutton', count }] };
        case 'look':
          assert.equal(args.entityId, dog.id);
          return {};
        case 'interact_entity':
          assert.equal(args.entityId, dog.id);
          count--;
          return { success: accepted };
        default: throw new Error(`Unexpected action: ${name}`);
      }
    };
    assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 64, 0], 1, { inPlace }), hit === dog.id && accepted);
    assert.equal(count, hit === dog.id ? 1 : 2);
  }
});

test('an uncertain feeding response does not spend another meal after the original dog heals', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  let meals = 3;
  let health = 4;
  let uses = 0;
  const dog = { id: 22, uuid: 'original', distance: 2, pos: [2, 64, 0] };
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { onGround: true, position: { x: 0, y: 64, z: 0 }, crosshair: { id: dog.id } };
      case 'get_entities': return { entities: [{ ...dog, health }] };
      case 'get_inventory': return { mainHand: { id: 'minecraft:mutton' }, slots: [{ id: 'minecraft:mutton', count: meals }] };
      case 'look': return {};
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        uses++;
        meals--;
        health += 2;
        return null;
      default: assert.fail(name);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 64, 0], 3, { inPlace: true }), true);
  assert.equal(uses, 1);
  assert.equal(meals, 2);
});

test('a feeding verifies one meal before handing the wheel to the watcher (lUCyo8)', t => feedingHandoff(t, false));
test('a close aim miss keeps the same driver through the feeding retry (z8kHnD)', t => feedingHandoff(t, true));

async function feedingHandoff(t, missFirst) {
  const { mkdtemp, rm, writeFile } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const { watcherWheel, requestName } = await import('./expedition-wheel.mjs');
  const report = await mkdtemp(join(tmpdir(), 'feeding-wheel-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const request = join(report, requestName);
  const at = missFirst ? '2026-12-12T10:26:53.858Z' : '2026-12-11T12:08:07.608Z';
  const dog = missFirst
    ? { id: 2035, uuid: 'original', health: 12, distance: 2.33, pos: [-17.22, 72.38, 6.78] }
    : { id: 1913, uuid: 'original', health: 12, distance: 1.52, pos: [-26.5, 64.56, -3.5] };
  const position = missFirst ? { x: -19.5, y: 72, z: 6.5 } : { x: -25.5, y: 64, z: -4.5 };
  const ask = () => writeFile(request, JSON.stringify({ id: 'stale-bed-plan', at }));
  let missed = false;
  const mutton = { id: 'minecraft:mutton', count: 7, slot: 1 };
  const rows = [];
  const yieldWheel = watcherWheel(report, {
    now: () => Date.parse(at), log: row => rows.push(row), wait: async () => {
      mutton.count--; // The watcher uses the still-selected mutton on Mushroom.
      await rm(request);
    },
  });
  const action = async (name, args) => {
    await yieldWheel();
    switch (name) {
      case 'observe':
        if (missed && !rows.length) await ask();
        return { onGround: true, health: 20, position, crosshair: missed
          ? { type: 'block', pos: [-17, 71, 7], block: 'minecraft:grass_block' } : { id: dog.id } };
      case 'get_entities': return { entities: [missed ? { ...dog, distance: 0.95, pos: [-19.53, 72, 7.45] } : dog] };
      case 'get_inventory': return { mainHand: mutton, slots: [mutton] };
      case 'look': missed = missFirst && !missed; return {};
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        mutton.count--;
        if (!missFirst) await ask();
        return { success: true };
      default: assert.fail(name);
    }
  };
  const bed = missFirst ? [-19, 72, 5] : [-27, 64, -4];
  assert.equal(await feedAdoptedDog(action, dog.uuid, bed, missFirst ? 2 : 1), true);
  assert.equal(mutton.count, 6);
  assert.deepEqual(rows.map(row => row.state), ['declined']);
  await writeFile(request, JSON.stringify({ id: 'fresh-plan', at }));
  assert.equal(await yieldWheel(), true);
}

test('a missing inventory sample after a successful feeding retries the read before offering more food', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const dog = { id: 22, uuid: 'original', health: 7, distance: 2, pos: [2, 64, 0] };
  let meals = 2;
  let uses = 0;
  let readsAfterFeeding = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { onGround: true, position: { x: 0, y: 64, z: 0 }, crosshair: { id: dog.id } };
      case 'get_entities': return { entities: [dog] };
      case 'get_inventory':
        if (uses && ++readsAfterFeeding === 1) return null;
        return { mainHand: { id: 'minecraft:mutton' }, slots: [{ id: 'minecraft:mutton', count: meals }] };
      case 'look': return {};
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        uses++;
        meals--;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 64, 0], 3, { inPlace: true }), true);
  assert.equal(uses, 1);
  assert.equal(readsAfterFeeding, 2);
  assert.equal(meals, 1);
});

test('a miner waits on the landing for the original dog to come into feeding reach', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', id: 22, health: 12, distance: 5.2, pos: [75.8, 36.7, 116.8] };
  let observations = 0;
  let meals = 2;
  const action = async (name, args) => {
    if (name === 'get_inventory') {
      const food = { id: 'minecraft:mutton', count: meals };
      return { mainHand: food, slots: [food] };
    }
    if (name === 'observe') return { onGround: true, health: 20, position: { x: 75.5, y: 35, z: 121.7 },
      crosshair: { id: dog.id } };
    if (name === 'get_entities') return { entities: [observations++ ? { ...dog, distance: 2.7 } : dog] };
    if (name === 'look') return {};
    if (name === 'interact_entity') {
      assert.equal(args.entityId, dog.id);
      meals--;
      return { success: true };
    }
    assert.fail(`Tried ${name} while holding the quarry landing`);
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [75, 35, 121], 4, { inPlace: true }), true);
  assert.equal(meals, 1);
});

test('a feeding ray that misses downhill prompts a verified two-block step into reach', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const dog = { id: 22, uuid: 'original', pos: [201.49, 63, 81.64], health: 7 };
  const start = [201, 66, 79];
  const landing = [201, 64, 80];
  const meat = 'minecraft:rotten_flesh';
  for (const dry of [true, false]) {
    let descended = false;
    let meals = 1;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 17,
          position: descended ? { x: 201.5, y: 64, z: 80.5 } : { x: 201.5, y: 66, z: 79.78 },
          crosshair: descended ? { id: dog.id } : { type: 'miss' } };
        case 'get_entities': return { entities: [{ ...dog, distance: descended ? 1.49 : 3.53 }] };
        case 'get_inventory': return { mainHand: { id: meat }, slots: [{ id: meat, count: meals }] };
        case 'look': return {};
        case 'get_blocks': return { cells: [cell(201, 65, 79, 'dirt'), cell(201, 63, 80, 'gravel'),
          ...(dry ? [] : [cell(201, 64, 80, 'water')])] };
        case 'go_to':
          assert.ok(dry);
          assert.deepEqual(args.pos, landing);
          descended = true;
          return { arrived: true, position: [201.5, 64, 80.5] };
        case 'interact_entity':
          assert.ok(descended);
          assert.equal(args.entityId, dog.id);
          meals--;
          return { success: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await feedAdoptedDog(action, dog.uuid, start, 3), dry);
    assert.equal(descended, dry);
    assert.equal(meals, Number(!dry));
  }
});

test('a feeding approach that times out after moving does not backtrack from stale footing', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  let approached = false;
  let meals = 1;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, position: { x: approached ? 6 : 0, y: 64, z: 0 }, crosshair: { id: 22 } };
      case 'get_entities':
        return { entities: [{ id: 22, uuid: 'original', pos: [8, 64, 0], distance: approached ? 2 : 8 }] };
      case 'get_inventory':
        return { mainHand: { id: 'minecraft:mutton' }, slots: [{ id: 'minecraft:mutton', count: meals }] };
      case 'go_to':
        assert.equal(args.entityId, 22);
        approached = true;
        return { arrived: false, reason: 'timed out 2.3 blocks away' };
      case 'look':
        assert.equal(args.entityId, 22);
        return {};
      case 'interact_entity':
        assert.equal(args.entityId, 22);
        meals--;
        return { success: true };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await feedAdoptedDog(action, 'original', [0, 64, 0], 9), true);
  assert.equal(meals, 0);
});

test('a one-block pit rim obstruction steps down one level to feed Mushroom (#358)', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const dog = { id: 22, uuid: 'original', pos: [201.5, 65, 81.5], health: 7 };
  const start = [201, 66, 79];
  const landing = [201, 65, 80];
  const meat = 'minecraft:rotten_flesh';
  let descended = false;
  let meals = 1;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return {
        inWorld: true, onGround: true, health: 18,
        position: descended ? { x: 201.5, y: 65, z: 80.5 } : { x: 201.5, y: 66, z: 79.5 },
        crosshair: descended ? { id: dog.id } : { type: 'block', block: 'minecraft:bedrock', pos: [201, 65, 80] },
      };
      case 'get_entities': return { entities: [{ ...dog, distance: descended ? 1.0 : 2.3 }] };
      case 'get_inventory': return { mainHand: { id: meat }, slots: [{ id: meat, count: meals }] };
      case 'look': return {};
      case 'get_blocks': return { cells: [cell(201, 65, 79, 'dirt'), cell(201, 64, 80, 'stone')] };
      case 'go_to':
        assert.deepEqual(args.pos, landing);
        descended = true;
        return { arrived: true, position: [201.5, 65, 80.5] };
      case 'interact_entity':
        assert.ok(descended);
        meals--;
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, start, 3), true);
  assert.equal(descended, true);
  assert.equal(meals, 0);
});

test('repeated zero-interaction go_to rim arrivals break out to an elevation step (#358)', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const dog = { id: 22, uuid: 'original', pos: [4.5, 63, 0.5], health: 8 };
  const meat = 'minecraft:mutton';
  let pos = [0.5, 64, 0.5];
  let entityMoves = 0;
  let stepped = false;
  let meals = 1;
  const cells = [
    cell(0, 63, 0, 'stone'), cell(1, 63, 0, 'stone'), cell(2, 63, 0, 'stone'),
    cell(0, 62, 1, 'stone'), cell(1, 62, 1, 'stone'), cell(2, 62, 1, 'stone'),
    cell(3, 62, 1, 'stone'), cell(3, 62, 0, 'stone'), cell(4, 62, 0, 'stone'),
  ];
  const dist = () => Math.hypot(pos[0] - dog.pos[0], pos[1] - dog.pos[1], pos[2] - dog.pos[2]);
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return {
        inWorld: true, onGround: true, health: 20,
        position: { x: pos[0], y: pos[1], z: pos[2] },
        crosshair: pos[1] <= 63.1 ? { id: dog.id } : { type: 'miss' },
      };
      case 'get_entities': return { entities: [{ ...dog, distance: dist() }] };
      case 'get_inventory': return { mainHand: { id: meat }, slots: [{ id: meat, count: meals }] };
      case 'look': return {};
      case 'get_blocks': return { cells };
      case 'go_to':
        if (args.entityId) {
          entityMoves++;
          // Simulate jjHVQN: go_to reports arrived while ping-ponging between two rim tiles.
          pos = entityMoves % 2 === 1 ? [1.5, 64, 0.5] : [0.5, 64, 0.5];
          return { arrived: true, ticks: 10 };
        }
        stepped = true;
        pos = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
        return { arrived: true, ticks: 10 };
      case 'interact_entity':
        meals--;
        return { success: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 64, 0], 24), true);
  assert.equal(stepped, true, 'Should switch to stepOut after repeated zero-interaction go_to arrivals');
  assert.ok(entityMoves <= 4, `Expected bounded entity go_to calls before switching, saw ${entityMoves}`);
  assert.equal(meals, 0);
});

test('a nearby dog behind a ledge gets fed after walking around the obstruction', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const meat = 'minecraft:mutton';
  const dog = { id: 22, uuid: 'original', pos: [2.1, 66, 0.5], distance: 1.89, health: 12 };
  const obstacle = [1, 67, 0];
  const footing = [cell(0, 66, 0), cell(...obstacle, 'obsidian'), cell(0, 66, 1),
    cell(1, 65, 1), cell(2, 65, 1), cell(2, 65, 0)];
  let rounds = 0;
  let meals = 2;
  let moved = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20,
          position: { x: 0.5, y: 67, z: moved ? 1.5 : 0.5 },
          crosshair: moved ? { id: dog.id } : { pos: obstacle, block: 'minecraft:obsidian' } };
      case 'get_inventory':
        return { mainHand: { id: meat }, slots: [{ id: meat, count: meals }] };
      case 'get_entities':
        return { entities: [dog] };
      case 'look':
        return {};
      case 'get_blocks':
        return { cells: footing };
      case 'go_to':
        if (args.entityId === dog.id) {
          rounds++;
          return { arrived: true, ticks: 0, position: [0.5, 67, 0.5] };
        }
        assert.deepEqual(args.pos, [0, 67, 1]);
        moved = true;
        return { arrived: true, ticks: 9, position: [0.5, 67, 1.5] };
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        assert.ok(moved);
        meals--;
        return { success: true };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 67, 0], 9), true);
  assert.equal(rounds, 0);
  assert.equal(meals, 1);
});

test('a nearby Mushroom can be fed through a cleared stone shelf with safe footing', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const dog = { id: 22, uuid: 'original', pos: [-78.5, 66, -82.05], distance: 2.08, health: 12 };
  const ledge = [-80, 67, -82];
  const meat = 'minecraft:mutton';
  const pickaxe = 'minecraft:stone_pickaxe';
  for (const hazardous of [true, false]) {
    let held = meat;
    let cleared = false;
    let meals = 3;
    const action = async (name, args) => {
      switch (name) {
        case 'observe':
          return { inWorld: true, onGround: true, health: 20, position: { x: -79.46, y: 67, z: -80.5 },
            crosshair: cleared ? { id: dog.id } : { pos: ledge, block: 'minecraft:stone' } };
        case 'get_entities':
          return { entities: [dog] };
        case 'look':
          return {};
        case 'get_inventory':
          return { mainHand: { id: held }, slots: [{ id: meat, count: meals, slot: 0 },
            { id: pickaxe, count: 1, maxDamage: 131, slot: 1 }] };
        case 'get_blocks':
          assert.deepEqual(args.center, ledge);
          return { cells: hazardous ? [cell(-80, 68, -82, 'water')] : [cell(...ledge, 'stone')] };
        case 'select_slot':
          held = args.slot === 1 ? pickaxe : meat;
          return { mainHand: { id: held } };
        case 'break_block':
          assert.deepEqual(args.pos, ledge);
          assert.equal(held, pickaxe);
          cleared = true;
          return { broken: true };
        case 'interact_entity':
          assert.ok(cleared);
          assert.equal(args.entityId, dog.id);
          assert.equal(held, meat);
          meals--;
          return { success: true };
        default:
          assert.fail(`Unexpected action: ${name}`);
      }
    };
    assert.equal(await feedAdoptedDog(action, dog.uuid, [-80, 67, -81], 2), !hazardous);
    assert.equal(cleared, !hazardous);
    assert.equal(meals, hazardous ? 3 : 2);
  }
});

test('VSphO5 cuts the snow-block wall between the player and Mushroom to feed him', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const dog = { id: 2659, uuid: 'original', pos: [-11.21, 115, 366.76], distance: 4.3, health: 12 };
  const wall = [-11, 115, 368];
  const meat = 'minecraft:bread';
  const pickaxe = 'minecraft:stone_pickaxe';
  let held = meat;
  let cleared = false;
  let meals = 6;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position: { x: -10.36, y: 115, z: 370.93 },
          crosshair: cleared ? { id: dog.id } : { type: 'block', pos: wall, block: 'minecraft:snow_block' } };
      case 'get_entities': return { entities: [dog] };
      case 'look': return {};
      case 'get_inventory':
        return { mainHand: { id: held }, slots: [{ id: meat, count: meals, slot: 0 },
          { id: pickaxe, count: 1, maxDamage: 131, slot: 1 }] };
      case 'get_blocks': return { cells: [cell(...wall, 'snow_block')] };
      case 'select_slot': held = args.slot === 1 ? pickaxe : meat; return { mainHand: { id: held } };
      case 'break_block': assert.deepEqual(args.pos, wall); cleared = true; return { broken: true };
      case 'interact_entity': assert.ok(cleared); meals--; return { success: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [-11, 115, 370], 2), true);
  assert.equal(meals, 5);
});

test('uNjYe9 aims at Mushroom again without cutting the grass behind him', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const dog = { id: 1652, uuid: 'original', pos: [50.7, 65, -125.9], distance: 1.65 };
  const meat = 'minecraft:mutton';
  let meals = 7;
  let aims = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position: { x: 49.798, y: 65, z: -124.517 },
          crosshair: aims < 2 ? { type: 'block', block: 'minecraft:short_grass', pos: [52, 64, -128] } : { id: dog.id } };
      case 'get_entities':
        return { entities: [dog] };
      case 'get_inventory':
        return { mainHand: { id: meat }, slots: [{ id: meat, slot: 2, count: meals }] };
      case 'look':
        assert.equal(args.entityId, dog.id, 'Keep aiming at Mushroom instead of the background grass');
        aims++;
        return {};
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        meals--;
        return { success: true };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [48, 65, -124], 2), true);
  assert.equal(meals, 6);
});

test('grass in the feeding sightline can be cleared before using one meal on Mushroom', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const meat = 'minecraft:mutton';
  const dog = { id: 22, uuid: 'original', pos: [3.5, 64, 0.5], distance: 3 };
  const obstacle = [2, 64, 0];
  let foliageCleared = false;
  let meals = 2;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 },
          crosshair: foliageCleared ? { id: dog.id } : { block: 'minecraft:short_grass', pos: obstacle } };
      case 'get_entities':
        return { entities: [dog] };
      case 'get_inventory':
        return { mainHand: { id: meat }, slots: [{ id: meat, slot: 0, count: meals }] };
      case 'look':
        return {};
      case 'break_block':
        assert.deepEqual(args.pos, obstacle);
        foliageCleared = true;
        return { broken: true };
      case 'select_slot':
        return { mainHand: { id: meat } };
      case 'interact_entity':
        assert.ok(foliageCleared);
        assert.equal(args.entityId, dog.id);
        meals--;
        return { success: true };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 64, 0], 2), true);
  assert.equal(meals, 1);
});

test('gyjbtk: retain the shield until a new observation checks the close attacker', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const observed = [];
  const action = async name => {
    if (name === 'get_inventory') return { mainHand: { id: 'minecraft:shield' },
      slots: [{ id: 'minecraft:cooked_beef', slot: 8, count: 2 }] };
    observed.push(name);
    if (name === 'observe') return { inWorld: true, health: 14, onGround: true,
      position: { x: -5.25, y: 74, z: 2.24 }, threats: [{ id: 88, type: 'minecraft:piglin', distance: 1.8, lineOfSight: true }] };
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:cooked_beef' } };
    assert.fail(name);
  };
  assert.equal(await feedAdoptedDog(action, 'original', [-6, 74, 2], 1, { inPlace: true }), false);
  assert.deepEqual(observed, ['observe']);
});

test('a feeding attempt walks away from a zombie before offering the meal', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const threat = { id: 12, type: 'minecraft:zombie_villager', pos: [1.5, 1, 0.5], distance: 1, hostile: true };
  const dog = { id: 22, uuid: 'original', pos: [-7.5, 1, 0.5], distance: 1 };
  let retreated = false;
  let hand = 'minecraft:iron_sword';
  let meals = 1;
  const reflexChanges = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, health: 12, position: { x: retreated ? -8.5 : 0.5, y: 1, z: 0.5 },
          threats: retreated ? [] : [threat], crosshair: { id: dog.id } };
      case 'get_inventory':
        return { mainHand: { id: hand }, slots: [{ id: 'minecraft:mutton', count: meals, slot: 8 }] };
      case 'select_slot':
        assert.ok(retreated, 'leave the sword ready until clear of the attacker');
        assert.equal(args.slot, 8);
        hand = 'minecraft:mutton';
        return { mainHand: { id: hand } };
      case 'get_entities':
        return { entities: args.type ? [dog] : [threat] };
      case 'set_reflexes':
        if (args) reflexChanges.push(args.interruptOnDamage);
        return { interruptOnDamage: true };
      case 'get_blocks':
        return { cells: Array.from({ length: 10 }, (_, x) => cell(-x, 0, 0)) };
      case 'go_to':
        assert.ok(args.pos[0] < 0);
        assert.equal(args.maxTicks, 40);
        assert.deepEqual(reflexChanges, [false]);
        retreated = true;
        return { arrived: true, position: [-8.5, 1, 0.5] };
      case 'look':
        return {};
      case 'interact_entity':
        assert.ok(retreated);
        assert.equal(hand, 'minecraft:mutton');
        assert.equal(args.entityId, dog.id);
        meals--;
        return { success: true };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 1, 0], 2), true);
  assert.equal(meals, 0);
  assert.deepEqual(reflexChanges, [false, true]);
});

test('a rock blocking the feeding approach is mined with a pickaxe before offering the meal', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const meat = 'minecraft:mutton';
  const pickaxe = 'minecraft:stone_pickaxe';
  const dog = { id: 22, uuid: 'original', pos: [4.5, 64, 0.5], distance: 4 };
  const block = [1, 64, 0];
  let mainHand = meat;
  let meals = 2;
  let cleared = false;
  let breaking = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 }, crosshair: cleared
          ? { id: dog.id } : breaking ? { pos: block, block: 'minecraft:stone' } : {} };
      case 'get_inventory':
        return { mainHand: { id: mainHand }, slots: [
          { slot: 0, id: meat, count: meals }, { slot: 1, id: pickaxe, count: 1, maxDamage: 131 },
        ] };
      case 'get_entities':
        return { entities: [dog] };
      case 'go_to':
        assert.equal(args.entityId, dog.id);
        return { arrived: false, reason: 'blocked by minecraft:stone at 1,64,0' };
      case 'get_blocks':
        assert.deepEqual(args.center, block);
        return { cells: [cell(...block)], stats: { unloadedChunks: 0 } };
      case 'look':
        breaking = Boolean(args.at);
        return {};
      case 'select_slot':
        mainHand = args.slot === 1 ? pickaxe : meat;
        return { mainHand: { id: mainHand } };
      case 'break_block':
        assert.deepEqual(args.pos, block);
        assert.equal(mainHand, pickaxe);
        cleared = true;
        return { broken: true };
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        assert.equal(mainHand, meat);
        meals--;
        return { success: true };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [0, 64, 0], 9), true);
  assert.equal(meals, 1);
});

test('AJgsfv: a dog behind a wall three blocks away is approached to arm\'s length, not paced beside', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const dog = { id: 22, uuid: 'original', pos: [228.29, 70, -304.68], health: 12 };
  const meat = 'minecraft:bread';
  let pos = [226.49, 69, -302.49];
  let meals = 2;
  const closeIns = [];
  const dist = () => Math.hypot(pos[0] - dog.pos[0], pos[1] - dog.pos[1], pos[2] - dog.pos[2]);
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: pos[0], y: pos[1], z: pos[2] },
        crosshair: dist() <= 1.5 ? { id: dog.id } : { type: 'block', block: 'minecraft:oak_planks', pos: [227, 69, -303] } };
      case 'get_entities': return { entities: [{ ...dog, distance: dist() }] };
      case 'get_inventory': return { mainHand: { id: meat }, slots: [{ id: meat, count: meals }] };
      case 'look': return {};
      case 'get_blocks': return { cells: [] };
      case 'go_to':
        if (args.entityId) {
          if (args.stopDistance === 1) { closeIns.push(args); pos = [dog.pos[0] - 1, 70, dog.pos[2]]; }
          return { arrived: true, ticks: args.stopDistance === 1 ? 30 : 0 };
        }
        return { arrived: true, ticks: 5 };
      case 'interact_entity': meals--; return { success: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await feedAdoptedDog(action, dog.uuid, [226, 69, -303], 24), true);
  assert.ok(closeIns.length >= 1 && closeIns.length <= 3);
  assert.equal(meals, 1);
});

test('CkUzG2: climb out of a shaft to a dog standing four blocks above before feeding', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const meal = 'minecraft:rabbit';
  let y = 78, portions = 1, climbs = 0, regroups = 0;
  const dogAt = [-53.65, 82, 13.7];
  const action = async (name, args) => {
    if (name === 'get_entities' && args.radius === 128) regroups++;
    const here = { x: -52.5, y, z: 13.5 };
    const distance = Math.hypot(dogAt[0] - here.x, dogAt[1] - y, dogAt[2] - here.z);
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 19, threats: [], position: here,
        crosshair: y === 82 ? { id: 3 } : { type: 'block', block: 'minecraft:stone', pos: [-53, 79, 13] } };
      case 'get_entities': return { entities: [{ id: 3, uuid: 'original', health: 12, pos: dogAt, distance }] };
      case 'get_inventory': return { mainHand: { id: meal }, slots: [{ id: meal, count: portions }] };
      case 'get_blocks': return { cells: [] };
      case 'go_to': if (args.pos && args.pos[1] >= 82) { y = 82; climbs++; } return { arrived: y === 82 };
      case 'look': case 'select_slot': case 'move': case 'stop': return {};
      case 'interact_entity': assert.equal(y, 82); portions--; return { success: true };
      default: return {};
    }
  };
  // The mock has no map to climb, so the feed itself cannot land; the rule is that the player starts regrouping with
  // the dog (a climb out) instead of pacing the shaft floor for the rest of the attempts.
  await feedAdoptedDog(action, 'original', [-32, 89, 3], 14);
  assert.ok(regroups > 0, 'a dog four blocks overhead is reached by climbing out, not by pacing below him');
});

test('oz4ed2: step back when Mushroom stands at our feet and the aim misses him', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const meal = { id: 'minecraft:mutton', count: 2, slot: 3 };
  const stock = { mainHand: meal, slots: [meal] };
  const dog = { id: 458, uuid: 'original', distance: 0.92, pos: [-94.58, 72, 32.51], health: 7 };
  const calls = [];
  let steppedBack = false;
  const action = async (name, args) => {
    calls.push(name);
    if (name === 'get_inventory') return stock;
    if (name === 'observe') return { onGround: true, health: 20, yaw: -89.6, position: { x: -95.5, y: 72, z: 32.5 },
      crosshair: steppedBack ? { id: dog.id } : { type: 'block', pos: [-95, 71, 32], block: 'minecraft:grass_block' } };
    if (name === 'get_entities') return { entities: [dog] };
    if (name === 'look' || name === 'select_slot') return {};
    if (name === 'move') { assert.equal(args.back, true); steppedBack = true; return {}; }
    if (name === 'interact_entity') { meal.count--; dog.health = 12; return { success: true }; }
    throw new Error(`unexpected ${name}`);
  };
  assert.equal(await feedAdoptedDog(action, 'original', [-96, 72, 32], 6), true);
  assert.ok(calls.includes('move'));
  assert.ok(!calls.includes('go_to'));
});

test('oYZsdo: sidestep a block between owner and a dog at their feet after the step back missed', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const meal = { id: 'minecraft:mutton', count: 2, slot: 3 };
  const stock = { mainHand: meal, slots: [meal] };
  const dog = { id: 2308, uuid: 'original', distance: 1.4, pos: [-102.58, 72.56, 15.62], health: 12 };
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') return stock;
    if (name === 'observe') return { onGround: true, health: 20, yaw: 94.8, position: { x: -102.27, y: 72, z: 14.52 },
      crosshair: moves.some(m => m.forward) ? { id: dog.id } : { type: 'block', pos: [-103, 72, 15], block: 'minecraft:crafting_table' } };
    if (name === 'get_entities') return { entities: [dog] };
    if (name === 'look' || name === 'select_slot') return {};
    if (name === 'move') { moves.push(args); return {}; }
    if (name === 'go_to') return { arrived: true, ticks: 4 };
    if (name === 'get_blocks') return { cells: [], stats: {} };
    if (name === 'interact_entity') { meal.count--; return { success: true }; }
    throw new Error(`unexpected ${name}`);
  };
  assert.equal(await feedAdoptedDog(action, 'original', [-103, 72, 14], 10), true);
  assert.equal(moves[0].back, true);
  assert.equal(moves[1].forward, true, 'the second miss walks around the block');
});
