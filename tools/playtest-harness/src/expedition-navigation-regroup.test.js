const assert = require('node:assert/strict');
const test = require('node:test');

function cell(x, y, z, type = 'grass_block') {
  return { x, y, z, b: `minecraft:${type}` };
}

test('paired travel regroups with the dog on the bank even when the swimmer is already close', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 12, distance: 2.6, pos: [476.02, 62.84, 64.49],
    sitting: false, sleeping: false };
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 3000,
    dimension: 'minecraft:overworld', position: { x: 475.55, y: 65, z: 63.5 } };
  let views = 0;
  const dry = { ...dog, distance: 1.5, pos: [475.5, 64, 63.5] };
  const overhang = { ...dog, distance: 1.6, pos: [474.99, 64, 63.5] };
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') {
      views++;
      return { entities: [views <= 2 ? dog : views === 4 ? overhang : dry] };
    }
    if (name === 'get_blocks') return { cells: args.center[2] === 64
      ? [cell(476, 62, 64, 'water')] : args.center[0] === 475 ? [cell(475, 63, 63, 'dirt')] : [] };
    assert.fail(name);
  };
  assert.deepEqual(await regroupExpeditionCompanion(action, dog.uuid, dog.pos, [], { waitForBank: true }), dry);
  assert.ok(views >= 7, 'The first dry sample and adjacent overhang do not finish the regroup');
});

test('paired travel takes the two dry steps down to the swimming dog', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const landings = [[0, 66, 1], [0, 64, 2]];
  const ground = [
    cell(0, 67, 0), cell(0, 65, 1), cell(0, 63, 2), cell(1, 62, 2, 'water'),
  ];
  const swimmer = { uuid: 'original', health: 12, pos: [1.3, 62.5, 2.5], sitting: false, sleeping: false };
  const reunited = { ...swimmer, pos: [0.5, 64, 2.5], distance: 0 };
  let owner = [0, 68, 0];
  const walked = [];
  const action = async (name, args) => {
    const [x, y, z] = owner;
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, timeOfDay: 4500,
      dimension: 'minecraft:overworld', position: { x: x + 0.5, y, z: z + 0.5 }, threats: [] };
    if (name === 'get_entities') return { entities: [walked.length === 2 ? reunited : {
      ...swimmer, distance: Math.hypot(x - 0.8, y - 62.5, z - 2),
    }] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { cells: ground.filter(({ x, y, z }) => [x, y, z].every((value, axis) =>
      Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, landings[walked.length]);
      owner = args.pos;
      walked.push(owner);
      return { arrived: true, position: owner };
    }
    assert.fail(name);
  };
  assert.deepEqual(await regroupExpeditionCompanion(action, swimmer.uuid, swimmer.pos, [], { waitForBank: true }), reunited);
  assert.deepEqual(walked, landings);
});

test('regrouping routes around an inlet to dry footing near the swimming dog', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', pos: [0.5, 63.5, 20.5], health: 12 };
  const floor = [
    ...Array.from({ length: 5 }, (_, z) => cell(0, 63, z, 'grass_block')),
    ...Array.from({ length: 10 }, (_, x) => cell(x + 1, 63, 0, 'grass_block')),
    ...Array.from({ length: 19 }, (_, z) => cell(10, 63, z + 1, 'grass_block')),
    ...Array.from({ length: 6 }, (_, x) => cell(x + 4, 63, 19, 'grass_block')),
    cell(0, 63, 20, 'water'),
  ];
  let owner = [0, 64, 0];
  let attempts = 0;
  let connectedApproach;
  const action = async (name, args) => {
    const [x, y, z] = owner;
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, timeOfDay: 7000,
          dimension: 'minecraft:overworld', position: { x: x + 0.5, y, z: z + 0.5 }, threats: [] };
      case 'get_inventory': return { slots: [] };
      case 'get_entities':
        return { entities: [{ ...dog, distance: Math.hypot(x, y - 63.5, z - 20) }] };
      case 'get_blocks':
        return { cells: floor.filter(({ x, y, z }) => [x, y, z].every((value, axis) =>
          Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
      case 'go_to':
        if (args.maxTicks !== 52 && attempts++ < 8) {
          owner = [0, 64, z === 0 ? 1 : 0];
          return { arrived: true, position: owner };
        }
        assert.equal(args.maxTicks, 52, 'Take a connected dry route around the inlet');
        connectedApproach ??= args.pos;
        owner = args.pos;
        return { arrived: true, position: owner };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const together = await regroupExpeditionCompanion(action, dog.uuid, dog.pos);
  assert.ok(connectedApproach[0] > 0, 'Go around the inlet before closing the gap');
  assert.ok(together.distance <= 6);
});

test('regrouping retraces each recorded stair through a tight downhill quarry turn', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const stairs = [[-271, 33, -77], [-270, 32, -77], [-270, 31, -76], [-270, 30, -75],
    [-269, 29, -75], [-268, 28, -75], [-267, 27, -75], [-266, 26, -75]];
  const dog = { uuid: 'original', health: 12, pos: [-265.5, 26, -74.5] };
  const cells = [...stairs.map(([x, y, z]) => cell(x, y - 1, z, 'stone')),
    cell(-269, 32, -73, 'water')];
  let index = 1;
  const landings = [];
  const action = async (name, args) => {
    const [x, y, z] = stairs[index];
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay: 7300,
        position: { x: x + 0.5, y, z: z + 0.5 } };
      case 'get_entities': return { entities: [{ ...dog,
        distance: Math.hypot(dog.pos[0] - x - 0.5, dog.pos[1] - y, dog.pos[2] - z - 0.5) }] };
      case 'get_blocks': return { cells: cells.filter(({ x, y, z }) => [x, y, z].every((coordinate, axis) =>
        Math.abs(coordinate - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
      case 'go_to':
        if (String(args.pos) !== String(stairs[index + 1])) {
          return { arrived: false, position: [x + 0.5, y, z + 0.5], reason: 'timed out at the quarry bend' };
        }
        index++;
        landings.push(args.pos);
        return { arrived: true, position: stairs[index] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos, [], { quarryTrail: stairs })).uuid, dog.uuid);
  assert.deepEqual(landings, stairs.slice(2, 5));
});

test('regrouping steps back from a stair lip and climbs the recorded route toward Mushroom', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const stairs = Array.from({ length: 22 }, (_, index) => [35 + index, 66 - index, 148]);
  const dog = { uuid: 'original', health: 12, pos: [36.45, 65, 148.5] };
  const cells = [...stairs.map(([x, y, z]) => cell(x, y - 1, z, 'stone')),
    cell(56, 48, 148, 'diorite')];
  let index = stairs.length - 1;
  let player = { x: 56.01, y: 46, z: 148.45 };
  const landings = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay: 5983, position: player };
      case 'get_entities': return { entities: [{ ...dog,
        distance: Math.hypot(dog.pos[0] - player.x, dog.pos[1] - player.y, dog.pos[2] - player.z) }] };
      case 'get_blocks': return { cells: cells.filter(({ x, y, z }) => [x, y, z].every((coordinate, axis) =>
        Math.abs(coordinate - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
      case 'go_to': {
        // The live client timed out when the general planner tried to leave
        // this ledge in a long movement pulse.
        if (args.maxTicks > 35 || String(args.pos) !== String(stairs[index - 1])) {
          return { arrived: false, position: [player.x, player.y, player.z], reason: 'timed out on the stair lip' };
        }
        const [x, y, z] = stairs[--index];
        player = { x: x + 0.5, y, z: z + 0.5 };
        landings.push(args.pos);
        return { arrived: true, position: [player.x, player.y, player.z] };
      }
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const reunited = await regroupExpeditionCompanion(action, dog.uuid, dog.pos, [], { quarryTrail: stairs });
  assert.equal(reunited.uuid, dog.uuid);
  assert.deepEqual(landings, stairs.slice(index, -1).reverse());
});

test('regrouping can descend a verified quarry stair while a distant threat keeps interrupting', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const stairs = [[25, 46, 154], [24, 45, 154], [24, 44, 155], [24, 43, 156], [24, 42, 157]];
  const dog = { uuid: 'original', health: 12, pos: [24.5, 42, 157.5] };
  const cells = stairs.map(([x, y, z]) => cell(x, y - 1, z, 'diorite'));
  let current = 0;
  const action = async name => {
    const [x, y, z] = stairs[current];
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay: 7300,
        position: { x: x + 0.5, y, z: z + 0.5 }, threats: [{ type: 'minecraft:creeper', distance: 15 }] };
      case 'get_entities': return { entities: [{ ...dog,
        distance: Math.hypot(dog.pos[0] - x - 0.5, dog.pos[1] - y, dog.pos[2] - z - 0.5) }] };
      case 'get_blocks': return { cells };
      case 'go_to': assert.fail('The companion alert blocks ordinary movement');
      default: assert.fail(name);
    }
  };
  action.reachCompanionStair = async (landing, drop) => {
    assert.deepEqual(landing, stairs[current + 1]);
    assert.equal(drop, 1);
    current++;
    return true;
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos, [], { quarryTrail: stairs })).uuid, dog.uuid);
  assert.equal(current, 1);
});

test('a visible Mushroom high above the quarry exit draws the player uphill before they are eight blocks across', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const player = { position: { x: 80.54, y: 38, z: 189.5 }, health: 20, onGround: true,
    inWorld: true, timeOfDay: 10_526, threats: [] };
  const dog = { uuid: 'original', pos: [79.33, 50, 198.57], health: 12, distance: 15.09 };
  const floor = [cell(80, 37, 189, 'stone'), cell(80, 38, 188, 'stone'),
    cell(79, 36, 189, 'stone'), cell(79, 35, 190, 'stone')];
  const enteredStair = new Error('Stopped at the first observed ascent');
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_entities') return { entities: [dog] };
    if (name === 'get_blocks') return { cells: floor };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, [80, 39, 188], 'The player took the stairs descending away from Mushroom');
      throw enteredStair;
    }
    assert.fail(name);
  };
  const formerTrail = [[80, 39, 188], [79, 37, 189]];
  await assert.rejects(regroupExpeditionCompanion(action, dog.uuid, dog.pos, formerTrail),
    error => error === enteredStair);
});

test('a regroup that finally reaches the quarry stairs can finish the descent', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const stairs = [[7, 64, 212], [7, 63, 213], [6, 62, 213], [5, 61, 215], [4, 60, 215],
    [3, 59, 215], [2, 58, 215], [2, 57, 216]];
  const route = [...stairs, [5, 62, 214], [5, 62, 213]];
  const floor = route.map(([x, y, z]) => cell(x, y - 1, z, 'stone'));
  const start = stairs[0];
  const dog = { uuid: 'original', pos: [3.21, 54, 216.63], health: 12 };
  for (const canDescend of [true, false]) {
    let pos = start;
    let motions = 0;
    const action = async (name, args) => {
      const [x, y, z] = pos;
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
        timeOfDay: 11_900, position: { x: x + 0.5, y, z: z + 0.5 } };
      if (name === 'get_entities') return { entities: [{ ...dog, distance:
        Math.hypot(dog.pos[0] - x - 0.5, dog.pos[1] - y, dog.pos[2] - z - 0.5) }] };
      if (name === 'get_blocks') return { cells: floor };
      if (name === 'go_to') {
        // The client previously spent many attempts retrying the upper
        // landing. Only count progress confirmed by the next observation.
        if (++motions > 33 && canDescend) pos = args.pos;
        return { arrived: true, position: args.pos };
      }
      assert.fail(name);
    };
    if (canDescend) {
      assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
      assert.equal(pos[1], 57);
      assert.ok(motions > 36 && motions <= 44);
    } else {
      await assert.rejects(regroupExpeditionCompanion(action, dog.uuid, dog.pos), /Could not reach/);
      assert.equal(motions, 36);
    }
  }
});

test('a healthy Mushroom does not send quarry play back to the same empty food search', async () => {
  const { quarryMealRetryAllowed } = await import('./expedition-home.mjs');
  const deferred = { x: 1426, z: -2070, retryAt: 31_600 };
  const player = { position: { x: 1426, y: 68, z: -2068 }, gameTime: 32_000 };
  const dog = { health: 18 };
  const empty = { slots: [] };
  assert.equal(quarryMealRetryAllowed(player, dog, empty, deferred), false);
  const freshGround = { ...player, position: { x: 1438, y: 69, z: -2068 } };
  assert.equal(quarryMealRetryAllowed(freshGround, dog, empty, deferred), true);
  assert.equal(quarryMealRetryAllowed({ ...freshGround, gameTime: 31_000 }, dog, empty, deferred), false);
  assert.equal(quarryMealRetryAllowed(player, { health: 10 }, empty, deferred), true);
  const meal = { slots: [{ id: 'minecraft:cooked_beef', count: 1 }] };
  assert.equal(quarryMealRetryAllowed(player, dog, meal, deferred), true);
});

test('a safe regroup keeps closing on the original dog after the first walking budget', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', pos: [76.5, 64, 0.5], health: 9 };
  for (const advancing of [true, false]) {
    let x = 0;
    let motions = 0;
    const action = async (name, args) => {
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
        timeOfDay: 6000, position: { x: x + 0.5, y: 64, z: 0.5 }, threats: [] };
      if (name === 'get_entities') return { entities: [{ ...dog, distance: 76 - x }] };
      if (name === 'get_blocks') return { cells: [cell(x, 63, 0), cell(x + 1, 63, 0)] };
      if (name === 'go_to') {
        assert.deepEqual(args.pos, [x + 1, 64, 0]);
        if (advancing) x++;
        motions++;
        return { arrived: true, position: [x + 0.5, 64, 0.5] };
      }
      assert.fail(name);
    };
    if (advancing) {
      assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
      assert.equal(motions, 70);
    } else {
      await assert.rejects(regroupExpeditionCompanion(action, dog.uuid, dog.pos), /Could not reach/);
      assert.equal(motions, 36);
    }
  }
});

test('the owner leaves a dead-end dry ledge by swimming to a verified bank toward Mushroom', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 12, pos: [72.5, 63, 114.5] };
  const river = [cell(81, 62, 114), cell(80, 62, 114, 'water'), cell(79, 62, 114, 'water'),
    cell(78, 62, 114, 'water'), cell(77, 62, 114), cell(76, 62, 114)];
  let drySurveys = 0;
  let pulses = 0;
  const action = async (name, args) => {
    const x = [81.5, 80.5, 77.5][pulses];
    switch (name) {
      case 'observe': return { inWorld: true, onGround: pulses !== 1, inWater: pulses === 1, air: 300,
        dimension: 'minecraft:overworld', health: 17, timeOfDay: 20, position: { x, y: pulses === 1 ? 62.8 : 63, z: 114.5 } };
      case 'get_entities': return { entities: [{ ...dog, distance: Math.abs(dog.pos[0] - x) }] };
      case 'get_inventory': return { slots: [] };
      case 'get_blocks':
        if (args.size[0] === 23) drySurveys++;
        return { cells: river };
      case 'move':
        assert.equal(args.forward, true);
        assert.ok(Math.abs(args.yaw - 90) < 1);
        assert.equal(args.jump, pulses === 1);
        pulses++;
        return {};
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
  assert.equal(drySurveys, 2);
  assert.equal(pulses, 2);
});

test('repeated nighttime retreats use a reachable bed before resuming the reunion', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 12, pos: [15.5, 64, 0.5] };
  let x = 0.5;
  let retreats = 0;
  let slept = false;
  let time = 40_000;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20,
        timeOfDay: slept ? 50 : 21_600, gameTime: time += 10, position: { x, y: 64, z: 0.5 },
        threats: retreats < 3 ? [{ id: 20, type: 'minecraft:zombie', distance: 4 }] : [] };
      case 'get_entities': return { entities: args.type === 'mushroom_yorkie:mushroom_yorkie'
        ? [{ ...dog, distance: Math.abs(dog.pos[0] - x) }]
        : [{ id: 20, hostile: true, distance: 4, pos: [x + 4, 64, 0.5] }] };
      case 'get_inventory': return { slots: [] };
      case 'get_blocks': {
        const floor = Array.from({ length: 49 }, (_, index) => cell(index - 30, 63, 0));
        return { cells: retreats >= 3 && !slept ? [...floor, cell(Math.floor(x), 64, 1, 'red_bed')] : floor };
      }
      case 'go_to':
        assert.ok(slept || retreats < 3, 'The owner should try a bed before another approach');
        if (!slept) retreats++;
        x = args.pos[0] + 0.5;
        return { arrived: true, position: [x, 64, 0.5] };
      case 'interact_block':
        assert.deepEqual(args.pos, [Math.floor(x), 64, 1]);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
  assert.equal(retreats, 3);
  assert.ok(slept);
});

test('the wounded owner eats and heals under existing cover before approaching Mushroom', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', id: 16, health: 11, pos: [9.5, 64, 0.5] };
  const stock = [{ slot: 0, id: 'minecraft:mutton', count: 1 }];
  const floor = Array.from({ length: 11 }, (_, x) => cell(x, 63, 0));
  const cover = [cell(0, 66, 0), cell(-1, 64, 0), cell(-1, 65, 0), cell(0, 64, -1), cell(0, 65, -1)];
  let x = 0;
  let fed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: fed ? 8 : 5, food: fed ? 19 : 17, timeOfDay: 15_000,
        position: { x: x + 0.5, y: 64, z: 0.5 }, threats: [] };
      case 'get_entities': return { entities: [{ ...dog, distance: Math.abs(9 - x) }] };
      case 'get_blocks': return { cells: [...floor, ...cover] };
      case 'get_inventory': return { slots: stock, mainHand: stock[0] };
      case 'look': return {};
      case 'select_slot': return { mainHand: stock[0] };
      case 'use_item':
        assert.equal(x, 0, 'Eat under the stair roof');
        fed = true;
        stock.length = 0;
        return { completed: true, food: 19 };
      case 'go_to':
        assert.ok(fed, 'Recover health before approaching the dog');
        x = args.pos[0];
        return { arrived: true, position: [x + 0.5, 64, 0.5] };
      default: assert.fail(name);
    }
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
});

test('the player stays on safe footing when Mushroom is still climbing closer', async () => {
  const { waitForForagingCompanion } = await import('./expedition-home.mjs');
  const owner = { inWorld: true, onGround: true, health: 20, threats: [],
    position: { x: -2.5, y: 77, z: 152.7 }, dimension: 'minecraft:overworld' };
  const dog = { uuid: 'original', health: 12, distance: 13.42, pos: [-2.45, 74, 139.62] };
  const distances = [13.42, 13.36, 13.1, 12.7, 11.9, 11.5, 11.37, 9.6, 7.7, 5.8];
  let samples = 0;
  const action = async name => {
    if (name === 'observe') return owner;
    assert.equal(name, 'get_entities');
    assert.ok(samples < distances.length, 'The player already saw Mushroom return');
    const distance = distances[samples++];
    return { entities: [{ ...dog, distance, pos: [-2.5, distance > 10 ? 75 : 77, 152.7 - distance] }] };
  };
  assert.equal(await waitForForagingCompanion(action, owner, dog, 6), true);
  assert.equal(samples, distances.length);
});

test('the owner holds the lake bank while Mushroom swims across', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const owner = { inWorld: true, onGround: true, health: 20, threats: [],
    position: { x: 7.5, y: 63, z: 99.5 }, dimension: 'minecraft:overworld' };
  const dog = { uuid: 'original', health: 12, distance: 10.06, pos: [7.78, 62.68, 89.23],
    sitting: false, sleeping: false };
  let waited = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return owner;
      case 'get_entities':
        return { entities: [waited >= 13
          ? { ...dog, distance: 1, pos: [7.8, 63, 98.5] } : dog] };
      case 'get_inventory': return { slots: [] };
      case 'get_blocks':
        if (waited >= 13) {
          assert.deepEqual(args.center, [7, 63, 98], 'Verify Mushroom has reached dry ground');
          return { cells: [cell(7, 62, 98)] };
        }
        assert.deepEqual(args.center, [7, 62, 89], 'Check the known swimmer before planning a walk');
        return { cells: [cell(7, 62, 89, 'water')] };
      default: assert.fail(`The owner should stay on the dry bank, got ${name}`);
    }
  };
  action.reportStationary = activity => {
    assert.equal(activity, 'companion');
    waited++;
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
  assert.equal(waited, 13);
});

test('regrouping gives Mushroom time again from a lower and closer dry bank', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const upper = { x: 10.5, y: 64, z: 0.5 };
  const lower = { x: 9.5, y: 63, z: 0.5 };
  const dog = { uuid: 'original', health: 12, pos: [1, 62.8, 0.5], sitting: false, sleeping: false };
  const floor = [cell(10, 63, 0), cell(9, 62, 0)];
  let owner = upper;
  let waitsOnUpper = 0;
  let waitsOnLower = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, threats: [], timeOfDay: 4500,
          dimension: 'minecraft:overworld', position: owner };
      case 'get_entities': {
        const seen = waitsOnLower ? { ...dog, pos: [9.2, 63, 0.5] } : dog;
        return { entities: [{ ...seen, distance: Math.hypot(owner.x - seen.pos[0], owner.y - seen.pos[1]) }] };
      }
      case 'get_inventory': return { slots: [] };
      case 'get_blocks':
        if (args.size[0] !== 1) return { cells: floor };
        assert.deepEqual(args.center, waitsOnLower ? [9, 63, 0] : [1, 62, 0]);
        return { cells: [waitsOnLower ? floor[1] : cell(1, 62, 0, 'water')] };
      case 'look': return {};
      case 'go_to':
        assert.equal(owner, upper, 'Once on the lower bank, stay put for the swimmer');
        assert.deepEqual(args.pos, [9, 63, 0]);
        owner = lower;
        return { arrived: true, position: [lower.x, lower.y, lower.z] };
      default: assert.fail(name);
    }
  };
  action.reportStationary = activity => {
    assert.equal(activity, 'companion');
    if (owner === upper) waitsOnUpper++;
    else waitsOnLower++;
  };
  const result = await regroupExpeditionCompanion(action, dog.uuid, dog.pos);
  assert.equal(result.uuid, dog.uuid);
  assert.equal(owner, lower);
  assert.equal(waitsOnUpper, 18);
  assert.equal(waitsOnLower, 1);
});

test('a dog that enters the lake during regrouping gets time to swim to the owner', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 12, distance: 9, pos: [7.8, 63, 90.5],
    sitting: false, sleeping: false };
  let walked = false;
  let returned = false;
  const footingChecks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, threats: [], dimension: 'minecraft:overworld',
          position: { x: 7.5, y: 63, z: walked ? 98.5 : 99.5 } };
      case 'get_entities':
        if (args.radius === 24) returned = true;
        return { entities: [returned ? { ...dog, distance: 1, pos: [7.8, 63, 97.5] }
          : walked ? { ...dog, pos: [7.8, 62.7, 89.5] } : dog] };
      case 'get_inventory':
        return { slots: [] };
      case 'get_blocks':
        if (args.size[0] !== 1) return { cells: [cell(7, 62, 98), cell(7, 62, 99)] };
        footingChecks.push(args.center);
        return { cells: [walked && !returned ? cell(7, 62, 89, 'water') : cell(7, 62, args.center[2])] };
      case 'go_to':
        assert.equal(walked, false, 'The owner should stop walking once Mushroom enters the lake');
        assert.deepEqual(args.pos, [7, 63, 98]);
        walked = true;
        return { arrived: true, position: [7.5, 63, 98.5] };
      default: assert.fail(name);
    }
  };
  const together = await regroupExpeditionCompanion(action, dog.uuid, dog.pos);
  assert.equal(together.uuid, dog.uuid);
  assert.deepEqual(footingChecks, [[7, 63, 90], [7, 62, 89], [7, 63, 97]]);
});

test('regrouping extends a two-wide dry causeway when Mushroom remains stranded in open water', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 12, pos: [9.6, 62.7, 90.1], sitting: false, sleeping: false };
  const placed = new Set();
  const blocks = new Map();
  for (let x = 7; x <= 12; x++) {
    for (let z = 99; z <= 101; z++) blocks.set(`${x},62,${z}`, 'minecraft:grass_block');
    for (let z = 86; z <= 98; z++) blocks.set(`${x},62,${z}`, 'minecraft:water');
  }
  let owner = { x: 9.5, y: 63, z: 99.5 };
  let cobble = 16;
  let selected = { slot: 0, id: 'minecraft:cobblestone', count: cobble };
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, threats: [], timeOfDay: 4500,
          dimension: 'minecraft:overworld', position: owner };
      case 'get_entities': {
        const dist = Math.hypot(owner.x - dog.pos[0], owner.y - dog.pos[1], owner.z - dog.pos[2]);
        return { entities: [{ ...dog, distance: dist }] };
      }
      case 'get_inventory':
        selected = { slot: 0, id: 'minecraft:cobblestone', count: cobble };
        return { mainHand: selected, selectedSlot: 0, slots: [selected] };
      case 'select_slot':
        return { mainHand: selected };
      case 'look':
        return {};
      case 'place_block': {
        const key = args.pos.join(',');
        blocks.set(key, 'minecraft:cobblestone');
        placed.add(key);
        cobble--;
        return { placed: true, blockAtPos: 'minecraft:cobblestone' };
      }
      case 'get_blocks': {
        const [cx, cy, cz] = args.center;
        const [sx, sy, sz] = args.size;
        const cells = [];
        for (let x = cx - Math.floor(sx / 2); x <= cx + Math.floor(sx / 2); x++) {
          for (let y = cy - Math.floor(sy / 2); y <= cy + Math.floor(sy / 2); y++) {
            for (let z = cz - Math.floor(sz / 2); z <= cz + Math.floor(sz / 2); z++) {
              const b = blocks.get(`${x},${y},${z}`);
              if (b) cells.push({ x, y, z, b });
            }
          }
        }
        return { cells, stats: { unloadedChunks: 0 } };
      }
      case 'go_to': {
        const [tx, ty, tz] = args.pos;
        owner = { x: tx + 0.5, y: ty, z: tz + 0.5 };
        return { arrived: true, position: [owner.x, owner.y, owner.z] };
      }
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  action.reportStationary = () => {};
  const reunited = await regroupExpeditionCompanion(action, dog.uuid, dog.pos);
  assert.equal(reunited.uuid, dog.uuid);
  assert.ok(placed.size >= 6, `Expected two-wide causeway blocks placed into water, got ${[...placed]}`);
  assert.ok(owner.z <= 96, `Expected owner to advance across causeway to within 6 blocks, got z=${owner.z}`);
});

test('42RVRp: coasting to a stop after a walk does not abandon the wait for Mushroom', async () => {
  const { waitForForagingCompanion } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, threats: [], dimension: 'minecraft:overworld',
    position: { x: 279.51, y: 63, z: -362.57 } };
  const dog = { uuid: 'original', health: 12, distance: 13.88, pos: [276.13, 64.33, -349.56] };
  const glances = [-363.11, -363.42, -363.42];
  const dogs = [[276.71, 64.47, -349.38, 14.23], [278.21, 63, -350.6, 12.89], [279.5, 63, -357, 6.4]];
  let glance = -1;
  const action = async name => {
    if (name === 'observe') return { ...player, position: { ...player.position, z: glances[++glance] } };
    const [x, y, z, distance] = dogs[glance];
    return { entities: [{ ...dog, distance, pos: [x, y, z] }] };
  };
  assert.equal(await waitForForagingCompanion(action, player, dog), true);
});
