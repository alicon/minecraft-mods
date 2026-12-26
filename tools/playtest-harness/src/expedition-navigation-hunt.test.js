const assert = require('node:assert/strict');
const test = require('node:test');

function cell(x, y, z, type = 'grass_block') {
  return { x, y, z, b: `minecraft:${type}` };
}

test('a wool hunt takes supported footing toward a sheep three blocks below', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 15, type: 'minecraft:sheep', pos: [-72.23, 75, -24.38] };
  const floor = [
    cell(-71, 77, -20), cell(-71, 76, -21), cell(-71, 75, -22),
    cell(-71, 75, -23), cell(-71, 75, -24), cell(-71, 75, -25),
    cell(-72, 74, -25), cell(-72, 71, -24),
  ];
  let position = { x: -70.44, y: 78, z: -19.5 };
  let approached = false;
  let struck = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: struck ? [] : [sheep] };
      case 'observe': return { inWorld: true, health: 20, onGround: true, position,
        crosshair: approached ? { id: sheep.id } : { type: 'block' } };
      case 'look': return {};
      case 'get_blocks': return { cells: floor };
      case 'go_to':
        if (args.entityId) {
          assert.ok(approached, 'The direct chase would send the player over the cliff');
          return { arrived: true };
        }
        assert.deepEqual(args.pos, [-71, 76, -25]);
        approached = true;
        position = { x: -70.5, y: 76, z: -24.5 };
        return { arrived: true, position: Object.values(position) };
      case 'attack_entity':
        assert.ok(approached);
        struck = true;
        return {};
      default: assert.fail(name);
    }
  };
  assert.equal(await hunt(action, sheep, item => item === 'minecraft:mutton'), true);
  assert.ok(struck);
});

test('NjZ66w: take a safe two-block descent on the first approach to a chicken', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const chicken = { id: 6, type: 'minecraft:chicken', pos: [7.23, 96, 33.84], distance: 4.85 };
  const firstStep = async (...exit) => {
    const cells = [cell(11, 98, 31), cell(11, 97, 32), cell(11, 95, 33),
      cell(10, 95, 33), cell(9, 95, 33), cell(7, 95, 33), ...exit];
    let step;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [] };
        case 'get_entities': return { entities: [chicken] };
        case 'observe': return { inWorld: true, health: 20, onGround: true,
          position: { x: 11.51, y: 98, z: 32.73 }, crosshair: { type: 'miss' } };
        case 'look': return {};
        case 'get_blocks': return { cells };
        case 'go_to':
          assert.equal(args.maxTicks, 22);
          step = args.pos;
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    await hunt(action, chicken, () => false, () => !step);
    return step;
  };
  assert.deepEqual(await firstStep(cell(8, 95, 33)), [11, 96, 33]);
  assert.deepEqual(await firstStep(), [11, 99, 31], 'stay above a dead end');
});

test('K37w5S: follow the sheep down a two-block terrace only with a dry way out', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 825, type: 'minecraft:sheep', pos: [282.68, 65, 173.54], distance: 5.59 };
  const lower = { ...sheep, pos: [281.05, 63, 171.12], distance: 4.62 };
  const approach = async (...exits) => {
    const cells = [
      cell(282, 68, 177), cell(282, 67, 176), cell(282, 66, 175), cell(282, 65, 174),
      cell(283, 65, 174), cell(283, 64, 173), cell(281, 63, 174), cell(281, 63, 173),
      cell(281, 62, 172), ...exits,
    ];
    const walks = [];
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [] };
        case 'get_entities': return { entities: [walks.length ? lower : sheep] };
        case 'observe': return { inWorld: true, health: 20, onGround: true,
          position: walks.length ? { x: 282.50, y: 66, z: 174.30 } : { x: 282.55, y: 69, z: 177.45 } };
        case 'look': return {};
        case 'get_blocks': return { cells };
        case 'go_to':
          assert.equal(args.maxTicks, 22);
          walks.push(args.pos);
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    await hunt(action, sheep, () => false, () => walks.length < 2);
    return walks;
  };
  assert.deepEqual(await approach(cell(282, 63, 173), cell(281, 62, 171)), [[282, 66, 174], [281, 64, 174]]);
  assert.deepEqual(await approach(), [[282, 66, 174]], 'stay on the rim above a dead end');
});

test('q4um43: follow the rim to a sheep one block lower across a ravine', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 17, type: 'minecraft:sheep', pos: [116.9, 60, 146.16], distance: 4.92 };
  const position = { x: 113.714, y: 61, z: 142.546 };
  const cells = [
    cell(112, 60, 141), cell(113, 59, 141), cell(114, 57, 141), cell(112, 61, 142),
    cell(113, 60, 142), cell(114, 58, 142), cell(113, 61, 143), cell(114, 60, 143),
    cell(114, 61, 144), cell(115, 57, 144), cell(115, 61, 145), cell(116, 59, 146),
  ];
  let step;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [sheep] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position };
      case 'look': return {};
      case 'get_blocks': return { cells };
      case 'go_to':
        assert.equal(args.entityId, undefined, 'direct chase fell to Y37');
        step = args.pos;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  await hunt(action, sheep, () => false, () => !step);
  assert.deepEqual(step, [113, 60, 141]);
});

test('RKUrMg: take the dry step down when the rim hides an animal already within reach', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const rabbit = { id: 41, type: 'minecraft:rabbit', pos: [13.9, 65, -528.1], distance: 1.27 };
  const cells = [cell(14, 65, -529, 'sand'), cell(14, 65, -528, 'sand'), cell(13, 64, -529, 'sand')];
  let position = { x: 14.49, y: 66, z: -528.62 };
  let caught = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: caught ? [] : [rabbit] };
      case 'look': return {};
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 6, position,
        crosshair: position.y === 65 ? { id: rabbit.id } : { type: 'block', pos: [14, 65, -529], block: 'minecraft:sand' } };
      case 'get_blocks': return { cells };
      case 'go_to':
        if (args.entityId === rabbit.id) return { arrived: true };
        assert.deepEqual(args.pos, [13, 65, -529]);
        position = { x: 13.5, y: 65, z: -528.5 };
        return { arrived: true, position: [13.5, 65, -528.5] };
      case 'attack_entity':
        assert.equal(position.y, 65);
        assert.equal(args.entityId, rabbit.id);
        caught = true;
        return {};
      default: assert.fail(name);
    }
  };
  assert.ok(await hunt(action, rabbit, () => false));
  assert.ok(caught);
});

test('a timed-out hunt detours toward the latest sighting of the rabbit (dIrywr)', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const rabbit = { id: 161, type: 'minecraft:rabbit', pos: [56.44, 75, 95.77] };
  const movedRabbit = { ...rabbit, pos: [57.64, 77.26, 89.72] };
  const floor = [
    cell(56, 75, 93), cell(56, 75, 94), cell(56, 74, 95), cell(56, 74, 96),
    cell(56, 76, 92), cell(56, 76, 91), cell(57, 75, 91),
    cell(57, 76, 90), cell(57, 76, 89),
  ];
  let position = { x: 55.4816, y: 75, z: 99.896 };
  let chased = false;
  let detoured = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [chased ? movedRabbit : rabbit] };
      case 'observe': return { inWorld: true, health: 20, onGround: !chased, position,
        crosshair: { type: 'miss' } };
      case 'look': return {};
      case 'get_blocks': return { cells: floor };
      case 'go_to':
        if (args.entityId === rabbit.id) {
          chased = true;
          position = { x: 56.7448, y: 77.2492, z: 93.3 };
          return { arrived: false, reason: 'timed out 2.92 blocks away' };
        }
        assert.ok(args.pos[2] < 93, `Detour went back toward the old sighting at ${args.pos}`);
        detoured = true;
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: Object.values(position) };
      default: assert.fail(name);
    }
  };
  await hunt(action, rabbit, id => id === 'minecraft:rabbit', () => !detoured);
  assert.ok(detoured);
});

test('a livestock hunt stays on surveyed footing when a chicken rises above a drop (WvzFnK)', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const chicken = { id: 4, type: 'minecraft:chicken', pos: [36.94, 64.14, 26.6] };
  const floor = [
    cell(33, 65, 29), cell(34, 65, 29), cell(34, 65, 28),
    cell(34, 65, 27, 'dirt'), cell(34, 66, 27),
    cell(34, 65, 26, 'dirt'), cell(34, 66, 26),
    cell(35, 63, 26), cell(36, 63, 26),
    cell(36, 64, 25), cell(37, 64, 25), cell(34, 61, 25, 'stone'),
  ];
  let position = { x: 33.5618, y: 66, z: 29.4933 };
  const walks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [chicken] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 6, position,
        crosshair: { type: 'miss' } };
      case 'look': return {};
      case 'get_blocks': return { cells: floor };
      case 'go_to':
        assert.equal(args.entityId, undefined, 'A higher sighting does not make the cave safe to chase across');
        walks.push(args.pos);
        position = { x: 34.5003, y: 66, z: 29.4914 };
        chicken.pos = [36.26, 65, 25.41];
        return { arrived: true, position: Object.values(position) };
      default: assert.fail(name);
    }
  };
  assert.equal(await hunt(action, chicken, item => item === 'minecraft:chicken'), false);
  assert.deepEqual(walks, [[34, 66, 29]]);
});

test('kEsenm: a missed sheep chase does not return to the ledge it fell from', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 318, type: 'minecraft:sheep', pos: [-134.1, 69, 53.51] };
  const resighted = { ...sheep, pos: [-132.2, 67, 53.28] };
  const start = { x: -139.354, y: 67, z: 53.488 };
  const landing = { x: -133.475, y: 65, z: 53.3 };
  const cells = [
    cell(-140, 66, 53), cell(-139, 65, 53), cell(-138, 64, 53),
    cell(-137, 63, 53), cell(-136, 63, 53), cell(-135, 63, 53),
    cell(-134, 64, 53), cell(-133, 64, 53), cell(-133, 65, 53, 'oak_leaves'),
    cell(-133, 66, 53, 'oak_leaves'), cell(-132, 65, 53),
    cell(-132, 66, 53, 'oak_leaves'), cell(-131, 66, 53),
  ];
  let position = start;
  let surveyedLanding = false;
  const walks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [position === start ? sheep : resighted] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position,
        crosshair: position === start ? { type: 'miss' }
          : { type: 'block', block: 'minecraft:oak_leaves', pos: [-133, 66, 53] } };
      case 'look': return {};
      case 'get_blocks':
        assert.deepEqual(args.center, [-134, 65, 53]);
        surveyedLanding = true;
        return { cells };
      case 'go_to':
        walks.push(args);
        if (!args.entityId) return { arrived: true, position: args.pos };
        position = landing;
        return { arrived: true, position: [-133.75, 65.12, 53.3], player: { onGround: false } };
      default: assert.fail(name);
    }
  };
  assert.equal(await hunt(action, sheep, item => item === 'minecraft:white_wool', () => walks.length < 2), false);
  assert.deepEqual(walks, [{ entityId: sheep.id, stopDistance: 1.65, maxTicks: 40 }]);
  assert.ok(surveyedLanding);
});

test('Hxcq4A: a blocked hunt follows the detour around low branches to the animal', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const chicken = { id: 454, type: 'minecraft:chicken', pos: [78.78, 110, 113.5] };
  const cells = [cell(81, 108, 110), cell(81, 111, 110, 'spruce_leaves'),
    cell(80, 109, 110), cell(80, 111, 110, 'spruce_leaves'),
    cell(80, 109, 111), cell(80, 111, 111, 'spruce_leaves')];
  for (let x = 78; x <= 81; x++) cells.push(cell(x, 108, 109));
  for (let z = 110; z <= 112; z++) cells.push(cell(78, 109, z));
  let position = { x: 82.5, y: 109, z: 109.5 };
  let direct = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [chicken] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 13, position,
        crosshair: { type: 'miss' } };
      case 'look': return {};
      case 'get_blocks': return { cells };
      case 'go_to':
        if (args.entityId === chicken.id) {
          assert.equal(++direct, 1, 'Do not run straight back into the same ledge');
          position = { x: 81.3, y: 109, z: 110.7 };
          return { arrived: false, reason: 'blocked by minecraft:grass_block at 80,109,111 (feet)' };
        }
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: Object.values(position) };
      default: assert.fail(name);
    }
  };
  await hunt(action, chicken, () => false, () => position.z < 112);
  assert.deepEqual(position, { x: 78.5, y: 110, z: 112.5 });
});

test('X2rVd5: a blocked livestock chase near lava stays on surveyed footing', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const chicken = { id: 7252, type: 'minecraft:chicken', pos: [5.5, 65, 0.5] };
  const floor = [cell(3, 61, 0, 'lava')];
  for (let x = 0; x <= 5; x++) {
    floor.push(cell(x, 63, 1));
    if (x !== 3) floor.push(cell(x, 63, 0));
  }
  let position = { x: 0.5, y: 64, z: 0.5 };
  let directChases = 0;
  const surveyedSteps = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [chicken] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 6, position,
        crosshair: { type: 'miss' } };
      case 'look': return {};
      case 'get_blocks': return { cells: floor };
      case 'go_to':
        if (args.entityId === chicken.id) {
          assert.equal(++directChases, 1, 'The first blocked chase must be the last direct chase beside lava');
          return { arrived: false, reason: 'blocked by minecraft:dirt at 1,64,0 (feet)' };
        }
        surveyedSteps.push(args.pos);
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: Object.values(position) };
      default: assert.fail(name);
    }
  };
  await hunt(action, chicken, () => false, () => surveyedSteps.length < 2);
  assert.equal(directChases, 1);
  assert.ok(surveyedSteps.length, 'The scout routes along the supported bank');
  assert.ok(surveyedSteps.every(([x, , z]) => x !== 3 || z !== 0));
});

test('a blocked wool hunt takes a surveyed rise toward a sheep one block higher', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 3486, type: 'minecraft:sheep', pos: [61.28, 74, -126.51] };
  // Trial 7MnKUE at 14:01:05 UTC. The gully runs south to a supported rise.
  const floor = [
    cell(65, 72, -128), cell(65, 72, -127), cell(65, 72, -126), cell(65, 72, -125),
    cell(65, 72, -124), cell(65, 73, -123), cell(64, 73, -127, 'minecraft:dirt'),
    cell(64, 74, -127, 'minecraft:grass_block'),
  ];
  let walked = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [sheep] };
      case 'observe': return {
        inWorld: true, health: 20, food: 6, onGround: true,
        position: { x: 65.3, y: 73, z: -126.068 },
        crosshair: { type: 'block', block: 'minecraft:grass_block', pos: [64, 74, -127] },
      };
      case 'look': return {};
      case 'get_blocks': return { cells: floor };
      case 'go_to':
        if (args.entityId === sheep.id) {
          return { arrived: false, reason: 'blocked by minecraft:dirt at 64,73,-127 (feet)' };
        }
        assert.deepEqual(args.pos, [65, 74, -123], 'Go up the bank instead of returning to the gully waypoint');
        walked = true;
        return { arrived: true, position: [65.5, 74, -122.5] };
      default: assert.fail(name);
    }
  };
  await hunt(action, sheep, item => item === 'minecraft:white_wool', () => !walked);
  assert.ok(walked);
});

test('OXzo9w: a wool hunt clears head-level leaves on the approach to higher ground', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 185, type: 'minecraft:sheep', pos: [-53.5, 69, 124.14], distance: 5.57 };
  const leaves = { type: 'block', block: 'minecraft:oak_leaves', pos: [-58, 68, 123] };
  let cleared = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [sheep] };
      case 'observe': return {
        inWorld: true, onGround: true, health: 20, threats: [],
        position: { x: -58.30000001192093, y: 67, z: 123.70354668022561 },
        crosshair: leaves,
      };
      case 'look': return {};
      case 'go_to':
        assert.equal(args.entityId, sheep.id);
        return { arrived: false, reason: 'blocked by minecraft:oak_leaves at -58,68,123 (head); break it or go around' };
      case 'break_block':
        assert.deepEqual(args.pos, leaves.pos);
        cleared = true;
        return { broken: true };
      case 'get_blocks': assert.fail('The hunt detoured before clearing the verified head-level blocker');
      default: assert.fail(name);
    }
  };
  await hunt(action, sheep, item => item === 'minecraft:white_wool', () => !cleared);
  assert.ok(cleared);
});

test('KpYE3m: clear leaves hiding nearby prey from a safe landing, then aim again', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 965, type: 'minecraft:sheep', pos: [189.51, 93, 143.05], distance: 2.71, health: 4 };
  for (const danger of [false, true]) {
    let cleared = false;
    const sight = { type: 'block', block: 'minecraft:oak_leaves', pos: [190, 93, 143] };
    const stop = new Error('next decision');
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [] };
        case 'get_entities': return { entities: [sheep] };
        case 'observe': return {
          inWorld: true, onGround: true, health: 20, position: { x: 190.5, y: 91, z: 144.34 },
          threats: danger ? [{ type: 'minecraft:zombie', distance: 4 }] : [],
          crosshair: cleared ? { type: 'entity', id: sheep.id } : sight,
        };
        case 'look': return {};
        case 'go_to': return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped' };
        case 'break_block':
          assert.equal(danger, false);
          assert.deepEqual(args.pos, sight.pos);
          cleared = true;
          return { broken: true };
        case 'attack_entity':
          assert.equal(args.entityId, sheep.id);
          assert.ok(cleared);
          throw stop;
        case 'get_blocks':
          assert.ok(danger, 'Clear the leaf in the sightline before looking for a detour');
          throw stop;
        default: assert.fail(name);
      }
    };
    await assert.rejects(hunt(action, sheep, () => true), error => error === stop);
    assert.equal(cleared, !danger);
  }
});

test('a wool hunt leaves a flock across a drop when surveyed footing cannot reach it', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 7, type: 'minecraft:sheep', pos: [-37.12, 73, -66.28] };
  const position = { x: -39.6486598629942, y: 72, z: -61.4913184342596 };
  const floor = [
    ...Array.from({ length: 6 }, (_, step) => cell(-40 - step, 71, -62)),
    cell(-38, 72, -68), cell(-37, 72, -68), cell(-38, 72, -67),
    cell(-37, 72, -67), cell(-36, 72, -67),
  ];
  const walks = [];
  let surveyed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [sheep] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position, crosshair: { type: 'miss' } };
      case 'look': return {};
      case 'get_blocks':
        assert.deepEqual(args.center, [-40, 72, -62]);
        surveyed = true;
        return { cells: floor };
      case 'go_to':
        walks.push(args);
        return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped' };
      default: assert.fail(name);
    }
  };
  assert.equal(await hunt(action, sheep, item => item === 'minecraft:white_wool'), false);
  assert.ok(surveyed);
  assert.deepEqual(walks, [{ entityId: sheep.id, stopDistance: 1.65, maxTicks: 40 }]);
});

test('a hunt routes around an obstruction before giving up a wounded cow', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const cow = { id: 10, type: 'minecraft:cow', pos: [3, 64, 0] };
  const floor = Array.from({ length: 5 }, (_, x) => ({ x, y: 63, z: 0, b: 'minecraft:grass_block' }));
  floor.push({ x: 1, y: 64, z: 0, b: 'minecraft:oak_log' });
  for (let x = 0; x < 5; x++) floor.push({ x, y: 63, z: 1, b: 'minecraft:grass_block' });
  let detoured = false;
  let struck = false;
  let pickedUp = false;
  let position = { x: 0.5, y: 64, z: 0.5 };
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: /item$/.test(args.type)
        ? (pickedUp ? [] : [{ id: 11, pos: [3.5, 64, 1.5], item: { id: 'minecraft:beef' } }])
        : struck ? [] : [cow] };
      case 'go_to':
        if (args.pos) {
          assert.equal(args.pos[2], 1);
          detoured = true;
          position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
          if (struck) pickedUp = args.pos[0] === 3;
        }
        return { arrived: detoured, position: args.pos };
      case 'look': return {};
      case 'observe': return { inWorld: true, onGround: true, health: 15, position,
        crosshair: detoured ? { id: cow.id } : { type: 'block' } };
      case 'get_blocks': return { cells: floor };
      case 'attack_entity':
        assert.ok(detoured);
        struck = true;
        return {};
      default: throw new Error(`Unexpected action: ${name}`);
    }
  };
  assert.ok(await hunt(action, cow, item => item === 'minecraft:beef'));
  assert.ok(detoured && struck && pickedUp);
});

test('a sheep hunt collects drops by the supported approach around a cliff', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 546, type: 'minecraft:sheep', pos: [-114, 75, 185] };
  const wool = { id: 1149, pos: [-115.07, 77, 187.94], item: { id: 'minecraft:white_wool' } };
  const mutton = { id: 1148, pos: [-115.45, 77, 188.18], item: { id: 'minecraft:mutton' } };
  const route = [[-113, 75, 185], [-113, 75, 186], [-113, 76, 187], [-114, 77, 187],
    [-115, 77, 187], [-116, 77, 187]];
  const floor = route.map(([x, y, z]) => cell(x, y - 1, z));
  const moves = [];
  let location = route[0];
  let struck = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities':
        if (args.type === 'item') return { entities: location[0] === -116 ? [mutton] : [wool, mutton] };
        return { entities: struck ? [] : [sheep] };
      case 'observe':
        return { inWorld: true, health: 20, onGround: true, crosshair: { id: sheep.id },
          position: { x: location[0] + 0.5, y: location[1], z: location[2] + 0.5 } };
      case 'look': return {};
      case 'attack_entity': struck = true; return {};
      case 'get_blocks': return { cells: floor, stats: { unloadedChunks: 0 } };
      case 'go_to':
        if (args.entityId === sheep.id) return { arrived: true };
        assert.ok(args.pos, 'The drops are across a cliff and need a surveyed route');
        assert.ok(route.some(pos => String(pos) === String(args.pos)));
        moves.push(args.pos);
        location = args.pos;
        return { arrived: true, position: [location[0] + 0.5, location[1], location[2] + 0.5] };
      default: assert.fail(name);
    }
  };
  assert.ok(await hunt(action, sheep, id => ['minecraft:white_wool', 'minecraft:mutton'].includes(id)));
  assert.ok(struck && moves.length > 1);
  assert.deepEqual(location, route.at(-1));
});

for (const { trial, sheep, wool, landing, floor, start, settled } of [
  {
    trial: 'NPk9sr on the higher corner',
    sheep: { id: 32, type: 'minecraft:sheep', pos: [210.2, 70, -23.8] },
    wool: { id: 7455, pos: [211.72, 74, -25.17], item: { id: 'minecraft:black_wool', count: 1 } },
    landing: [211, 72, -25],
    floor: [cell(210, 69, -24), cell(211, 70, -24), cell(211, 71, -25), cell(212, 72, -25), cell(211, 73, -26)],
    start: { x: 210.14, y: 70, z: -23.57 },
  },
  {
    trial: 'NPk9sr diagonal pickup below a corner',
    sheep: { id: 32, type: 'minecraft:sheep', pos: [213.2, 72, -24.8] },
    wool: { id: 7455, pos: [211.72, 74, -25.17], item: { id: 'minecraft:black_wool', count: 1 } },
    landing: [212, 73, -25],
    floor: [cell(213, 71, -25), cell(212, 72, -25), cell(211, 73, -26), cell(211, 75, -26, 'oak_leaves')],
    start: { x: 213.5, y: 72, z: -24.5 },
  },
  {
    trial: 'NPk9sr beyond vertical reach',
    sheep: { id: 32, type: 'minecraft:sheep', pos: [210.2, 70, -23.8] },
    wool: { id: 7455, pos: [211.72, 75.5, -25.17], item: { id: 'minecraft:black_wool', count: 1 } },
    floor: [cell(210, 69, -24), cell(211, 70, -24), cell(211, 71, -25), cell(212, 72, -25), cell(211, 74, -26)],
    start: { x: 210.14, y: 70, z: -23.57 },
  },
  {
    trial: 'CbrZOk',
    sheep: { id: 4036, type: 'minecraft:sheep', pos: [85.5, 63.1, 140.45] },
    wool: { id: 5184, pos: [85.71, 63, 139.63], item: { id: 'minecraft:brown_wool', count: 1 } },
    landing: [85, 63, 140],
    floor: [cell(85, 62, 141), cell(85, 62, 140), cell(85, 62, 139), cell(85, 64, 139, 'oak_leaves')],
    start: { x: 85.5, y: 63, z: 141.6 },
  },
  {
    trial: 'blocked drop with the nearest dry step out of reach',
    sheep: { id: 4036, type: 'minecraft:sheep', pos: [85.5, 63.1, 140.45] },
    wool: { id: 5184, pos: [85.71, 63, 139.1], item: { id: 'minecraft:brown_wool', count: 1 } },
    floor: [cell(85, 62, 141), cell(85, 62, 140), cell(85, 62, 139), cell(85, 64, 139, 'oak_log')],
    start: { x: 85.5, y: 63, z: 141.6 },
  },
  {
    trial: 'VdtAsT',
    sheep: { id: 5303, type: 'minecraft:sheep', pos: [43.24, 69, -103.68] },
    wool: { id: 5630, pos: [40.55, 69, -106.03], item: { id: 'minecraft:black_wool', count: 1 } },
    landing: [40, 68, -107],
    floor: [...[-104, -105, -106].map(z => cell(40, 68, z)), cell(40, 67, -107)],
    start: { x: 40.75766726521371, y: 69, z: -103.52335995779876 },
  },
  {
    trial: 'uuM0l7',
    sheep: { id: 193, type: 'minecraft:sheep', pos: [94.99, 77, -34.04] },
    wool: { id: 991, pos: [96.23, 75.14, -35.22], item: { id: 'minecraft:brown_wool', count: 1 } },
    landing: [96, 73, -36],
    settled: [96.23, 73, -35.22],
    floor: [cell(96, 74, -34), cell(96, 73, -35), cell(96, 72, -36),
      cell(96, 74, -35, 'short_grass'), cell(96, 73, -36, 'short_grass')],
    start: { x: 96.3, y: 75, z: -33.31 },
  },
]) test(`${trial}: a hunt only steps onto surveyed footing in reach of wool`, async () => {
  const { hunt } = await import('./expedition-home.mjs');
  let position = start;
  let struck = false;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: collected ? [wool.item] : [] };
      case 'get_entities':
        if (args.type === 'item') return { entities: collected ? [] : [settled && args.radius === 12 ? { ...wool, pos: settled } : wool] };
        return { entities: struck ? [] : [sheep] };
      case 'observe': return { inWorld: true, health: 20, onGround: true, crosshair: { id: sheep.id }, position };
      case 'look': return {};
      case 'attack_entity': struck = true; return {};
      case 'get_blocks': return { cells: floor, stats: { unloadedChunks: 0 } };
      case 'go_to': {
        if (args.entityId === sheep.id) return { arrived: true };
        assert.ok(landing, 'Stay put when no safe step can reach the drop');
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        collected ||= args.pos.every((coordinate, axis) => coordinate === landing[axis]);
        return { arrived: true, position: [position.x, position.y, position.z] };
      }
      default: assert.fail(name);
    }
  };
  assert.ok(await hunt(action, sheep, id => id === wool.item.id));
  assert.deepEqual((await action('get_inventory')).slots, landing ? [wool.item] : []);
});

test('3AuWV7: reach a wool drop by clearing only the low leaves over a dry path', async () => {
  const { collectItemOnFoot } = await import('./expedition-home.mjs');
  const scenarios = [null, 'water', 'gravel', 'gap', 'miss', 'paired'].map(hazard => ({
    hazard, pos: [-676.49, 69, -488.87], cover: [cell(-678, 67, -489, 'short_grass')],
    steps: [[-679, 67, -487], [-679, 67, -488], [-679, 67, -489], [-678, 67, -489]],
  }));
  // The adjacent tile is out of pickup range. Trim the leaf to reach the drop itself.
  scenarios.push({ pos: [85.71, 63, 139.1], steps: [[85, 63, 141], [85, 63, 140], [85, 63, 139]] });
  for (const { pos, steps, hazard, cover = [] } of scenarios) {
    const wool = { id: 6322, pos, item: { id: 'minecraft:brown_wool', count: 1 } };
    const leaves = steps.slice(2).map(([x, y, z]) => [x, y + 1, z]);
    let cells = steps.map(([x, y, z]) => cell(x, y - 1, z, 'grass_block'));
    if (hazard === 'gap') cells.pop();
    if (hazard === 'water') cells.push(cell(-680, 68, -489, 'water'));
    if (hazard === 'gravel') cells.push(cell(-679, 69, -489, 'gravel'));
    cells.push(...cover, ...leaves.map(pos => cell(...pos, 'oak_leaves')));
    const cuts = [];
    let here = steps[0], aim;
    const action = async (name, args) => {
      const [x, y, z] = here;
      switch (name) {
        case 'observe': return { inWorld: true, health: 20, onGround: true,
          position: { x: x + 0.5, y, z: z + 0.5 }, crosshair: aim
            ? { type: 'block', pos: aim, block: hazard === 'miss' ? 'minecraft:chest' : 'minecraft:oak_leaves' }
            : { type: 'miss' } };
        case 'look': aim = args.at; return {};
        case 'get_blocks': return { cells, stats: { unloadedChunks: 0 } };
        case 'get_entities': return { entities: String(here) === String(steps.at(-1)) ? [] : [wool] };
        case 'break_block':
          assert.ok(!hazard);
          cuts.push(args.pos);
          cells = cells.filter(c => String([c.x, c.y, c.z]) !== String(args.pos));
          return { broken: true };
        case 'go_to':
          assert.ok(!cells.some(c => c.b.endsWith('_leaves') && c.x === args.pos[0] && c.z === args.pos[2]));
          here = args.pos;
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    await collectItemOnFoot(action, wool, undefined, 65, { solo: hazard !== 'paired' });
    assert.deepEqual(cuts, !hazard ? leaves : [], hazard);
    if (!hazard) assert.deepEqual(here, steps.at(-1));
  }
});

for (const hazard of [null, 'gap', 'water', 'gravel', 'threat', 'miss', 'paired', 'edge']) {
  test(`Wt6S2F: walk over the ridge to dropped wool (${hazard ?? 'dry grass steps'})`, async () => {
    const { hunt } = await import('./expedition-home.mjs');
    const sheep = { id: 5, type: 'minecraft:sheep', pos: [-83.8, 75, 222.6] };
    const wool = { id: 1905, pos: [-81.14, 75, 224.98], item: { id: 'minecraft:black_wool', count: 1 } };
    const route = [[-85, 75, 222], [-84, 75, 222], [-83, 76, 222], [-82, 77, 222], [-82, 76, 223], [-82, 75, 224]];
    const ridge = route.slice(2, 5);
    let floor = route.map(([x, y, z]) => cell(x, y - 1, z, 'dirt'));
    floor.push(...ridge.map(p => cell(...p)));
    if (hazard === 'gap') floor.splice(3, 1);
    if (hazard === 'water') floor.push(cell(-83, 76, 221, 'water'));
    if (hazard === 'gravel') floor.push(cell(-83, 77, 222, 'gravel'));
    const cuts = [];
    let here = hazard === 'edge' ? route[3] : route[0], struck = false, aim;
    if (hazard === 'edge') sheep.pos = [-81.5, 77, 223.5];
    const action = async (name, args) => {
      const [x, y, z] = here;
      switch (name) {
        case 'get_inventory': return { slots: [] };
        case 'get_entities':
          if (args.type === 'item') return { entities: String(here) === String(route.at(-1)) ? [] : [wool] };
          return { entities: struck ? [] : [sheep] };
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 3000,
          threats: struck && hazard === 'threat' ? [{ distance: 5 }] : [],
          position: { x: x + 0.5, y, z: z + (hazard === 'edge' ? 0.85 : 0.5) }, crosshair: aim
            ? { type: 'block', pos: aim, block: hazard === 'miss' ? 'minecraft:chest' : 'minecraft:grass_block' }
            : { id: sheep.id } };
        case 'look': aim = args.at; return {};
        case 'attack_entity': struck = true; return {};
        case 'get_blocks': return { cells: floor, stats: { unloadedChunks: 0 }, origin: [-93, 69, 214], size: [17, 13, 17] };
        case 'break_block':
          assert.equal(hazard, null);
          cuts.push(args.pos);
          floor = floor.filter(b => String([b.x, b.y, b.z]) !== String(args.pos));
          return { broken: true };
        case 'go_to':
          if (args.entityId === sheep.id) return { arrived: true };
          assert.ok(!hazard || hazard === 'miss');
          assert.ok(Math.abs(y - args.pos[1]) <= 1);
          assert.ok(!floor.some(b => String([b.x, b.y, b.z]) === String(args.pos)));
          here = args.pos;
          return { arrived: true, position: here };
        default: assert.fail(name);
      }
    };
    assert.ok(await hunt(action, sheep, id => id === wool.item.id, async () => true, undefined, { paired: hazard === 'paired' }));
    assert.deepEqual(cuts, hazard ? [] : ridge);
    if (!hazard) assert.deepEqual(here, route.at(-1));
  });
}

test('a hunt rechecks safety after approaching and can cancel the swing', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const blaze = { id: 11, type: 'minecraft:blaze' };
  let checks = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [blaze] };
      case 'go_to':
      case 'look':
        assert.equal(args.entityId, blaze.id);
        return { arrived: true };
      case 'observe': return { crosshair: { id: blaze.id } };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await hunt(action, blaze, item => item === 'minecraft:blaze_rod', async () => ++checks === 1), false);
  assert.equal(checks, 2);
});

test('4tleO7: clear snow at our feet before detouring past nearby prey', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const rabbit = { id: 1703, type: 'minecraft:rabbit', pos: [-132.8, 76.46, -110.8], distance: 0.95 };
  const snow = { type: 'block', block: 'minecraft:snow', pos: [-134, 77, -111] };
  let cleared = false;
  let struck = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: struck ? [] : [rabbit] };
      case 'go_to': return { arrived: true, ticks: 0 };
      case 'look': return {};
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 6,
        position: { x: -133.49, y: 77, z: -110.42 },
        crosshair: cleared ? { type: 'entity', id: rabbit.id } : snow };
      case 'break_block':
        assert.deepEqual(args.pos, snow.pos);
        cleared = true;
        return { broken: true };
      case 'attack_entity':
        assert.ok(cleared);
        assert.equal(args.entityId, rabbit.id);
        struck = true;
        return {};
      case 'get_blocks': assert.fail('detoured with snow still blocking aim');
      default: assert.fail(name);
    }
  };
  assert.equal(await hunt(action, rabbit, id => id === 'minecraft:rabbit'), true);
  assert.ok(struck);
});

for (const [trial, type, distance] of [['xES9fS', 'cow', 2.3], ['bdXdSj', 'chicken', 3.02]]) test(`${trial}: aim at prey already in reach before walking it off the crosshair`, async () => {
  const { hunt } = await import('./expedition-home.mjs');
  for (const clear of [true, false]) {
    const prey = { id: 3559, type: 'minecraft:' + type, pos: [0.5 + distance, 64, 0.5], distance };
    const moves = [];
    let struck = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [] };
        case 'get_entities': return { entities: struck ? [] : [prey] };
        case 'go_to':
          assert.equal(args.entityId, prey.id);
          moves.push('walk');
          return { arrived: true };
        case 'look':
          assert.equal(args.entityId, prey.id);
          moves.push('look');
          return {};
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 8,
          position: { x: 0.5, y: 64, z: 0.5 },
          crosshair: moves.at(-1) === 'look' && (clear || moves.includes('walk'))
            ? { type: 'entity', id: prey.id } : { type: 'entity', id: 3560 } };
        case 'attack_entity':
          assert.equal(args.entityId, prey.id);
          moves.push('strike');
          struck = true;
          return {};
        default: throw new Error('Unexpected action ' + name);
      }
    };
    assert.ok(await hunt(action, prey, () => false));
    assert.deepEqual(moves, clear ? ['look', 'strike'] : ['look', 'walk', 'look', 'strike']);
  }
});

test('uyfrFL: clear the plant hiding a nearby rabbit before running past it', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const rabbit = { id: 2696, type: 'minecraft:rabbit', pos: [-367.27, 72.57, -50.9], distance: 2.43 };
  const pos = [-368, 72, -51];
  for (const cover of ['tall_dry_grass', 'dead_bush', 'sand']) {
    let cuts = 0, walks = 0, struck = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [] };
        case 'get_entities': return { entities: struck ? [] : [rabbit] };
        case 'observe': return { inWorld: true, health: 20, onGround: true, food: 6,
          position: { x: -368.35, y: 71, z: -49.53 },
          crosshair: walks || cuts ? { type: 'entity', id: rabbit.id }
            : { type: 'block', pos, block: 'minecraft:' + cover } };
        case 'look':
          assert.equal(args.entityId, rabbit.id);
          return {};
        case 'break_block':
          assert.deepEqual(args.pos, pos);
          cuts++;
          return { broken: true };
        case 'go_to':
          walks++;
          return { arrived: true };
        case 'attack_entity':
          assert.equal(args.entityId, rabbit.id);
          struck = true;
          return {};
        default: assert.fail(name);
      }
    };
    assert.ok(await hunt(action, rabbit, () => false));
    assert.equal(walks, cover === 'sand' ? 1 : 0, cover);
    assert.equal(cuts, cover === 'sand' ? 0 : 1, cover);
    assert.equal(struck, true);
  }
});

test('QsKBee: track a nearby animal through a missed aim before chasing it', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const rabbit = { id: 5228, type: 'minecraft:rabbit', pos: [-104.7, 66.42, -126.45], distance: 2.42 };
  for (const reacquired of [true, false]) {
    let looks = 0, walked = false, struck = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [] };
        case 'get_entities': return { entities: struck ? [] : [rabbit] };
        case 'observe': return { inWorld: true, health: 20, onGround: true, food: 6,
          position: { x: -104.45, y: 65, z: -124.51 },
          crosshair: (looks === 2 && reacquired) || walked ? { type: 'entity', id: rabbit.id } : { type: 'miss' } };
        case 'look':
          assert.equal(args.entityId, rabbit.id);
          looks++;
          return {};
        case 'go_to':
          assert.equal(looks, 2, 'Track the hop once before moving the player');
          walked = true;
          return { arrived: true };
        case 'attack_entity':
          assert.equal(args.entityId, rabbit.id);
          struck = true;
          return {};
        default: assert.fail(name);
      }
    };
    assert.ok(await hunt(action, rabbit, () => false));
    assert.equal(walked, !reacquired);
    assert.equal(looks, reacquired ? 2 : 3);
  }
});

test('2ADM1w: track the next hop from the new footing after closing on a rabbit', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const rabbit = { id: 1722, type: 'minecraft:rabbit', pos: [-251.26, 74.54, 0.35], distance: 3.36 };
  for (const reacquired of [true, false]) {
    let looked = 0, advanced = false, struck = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [] };
        case 'get_entities': return { entities: struck ? [] : [advanced
          ? { ...rabbit, pos: [-255.95, 76.42, -2.64], distance: 2.48 } : rabbit] };
        case 'look':
          assert.equal(args.entityId, rabbit.id);
          looked++;
          return {};
        case 'go_to':
          assert.equal(args.entityId, rabbit.id);
          assert.equal(looked, 1);
          advanced = true;
          return { arrived: true, ticks: 37, position: [-253.89, 75, -1.73] };
        case 'observe': return { inWorld: true, health: 20, onGround: true, food: 14,
          position: advanced ? { x: -254.06, y: 75, z: -1.86 } : { x: -250.25, y: 74, z: 3.5 },
          crosshair: !advanced ? { type: 'block', block: 'minecraft:sand', pos: [-252, 74, -1] }
            : reacquired && looked === 3 ? { type: 'entity', id: rabbit.id } : { type: 'miss' } };
        case 'attack_entity':
          assert.equal(args.entityId, rabbit.id);
          struck = true;
          return {};
        case 'get_blocks': return { cells: [] };
        default: assert.fail(name);
      }
    };
    const earned = await hunt(action, rabbit, id => id === 'minecraft:rabbit');
    assert.equal(looked, 3);
    assert.equal(struck, reacquired);
    assert.equal(earned, reacquired);
  }
});

test('o8oEDS: after arrival a hunt aims again once before detouring past moving prey', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const rabbit = { id: 4527, type: 'minecraft:rabbit', pos: [327.7, 66.34, 149.8], distance: 1.62 };
  const snow = { type: 'block', block: 'minecraft:snow', pos: [327, 67, 150] };
  for (const reacquired of [true, false]) {
    let looks = 0;
    let struck = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [] };
        case 'get_entities': return { entities: struck ? [] : [rabbit] };
        case 'go_to': return { arrived: true, ticks: 0, position: [327.5, 66, 148.45] };
        case 'look':
          assert.equal(args.entityId, rabbit.id);
          looks++;
          return {};
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 6,
          position: { x: 327.5, y: 66, z: 148.49 },
          crosshair: reacquired && looks === 2 ? { type: 'entity', id: rabbit.id } : snow };
        case 'get_blocks': return { cells: [] };
        case 'attack_entity':
          assert.equal(args.entityId, rabbit.id);
          struck = true;
          return {};
        default: assert.fail(name);
      }
    };
    const earned = await hunt(action, rabbit, id => id === 'minecraft:rabbit');
    assert.equal(looks, 2);
    assert.equal(struck, reacquired);
    assert.equal(earned, reacquired);
  }
});

test('Ty7XzM: let the sword recover after switching tools and check the target again before swinging', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 860, type: 'minecraft:sheep', distance: 1.6, pos: [203.79, 93, 144.22], health: 8 };
  const sword = { id: 'minecraft:wooden_sword', count: 1, slot: 2 };
  for (const moved of [false, true]) {
    let aim = 0;
    let hit;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [sword] };
        case 'select_slot': return { mainHand: sword };
        case 'get_entities': return { entities: hit ? [] : [sheep] };
        case 'look': aim++; return { aimed: true };
        case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 204.7, y: 93, z: 143 },
          attackStrength: [0.1, 0.52, 0.76, 1][aim] ?? 1, crosshair: { id: moved && aim > 1 ? 861 : sheep.id } };
        case 'attack_entity': hit = [aim, args.entityId]; return { targetAlive: false };
        default: assert.fail(name);
      }
    };
    await hunt(action, sheep, () => false);
    assert.deepEqual(hit, moved ? undefined : [3, sheep.id]);
  }
});

test('QK4niz: leave livestock alone when a neutral animal crowds it on arrival', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 75, type: 'minecraft:sheep', pos: [-53.33, 69, 59.48], health: 3 };
  for (const [type, offset, leave] of [['wolf', 0, true], ['wolf', 3, true], ['bee', 1, true], ['wolf', 4, false], ['pig', 0, false]]) {
    let struck = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [] };
        case 'get_entities':
          if (struck) return { entities: [] };
          if (args.type) return { entities: [sheep] };
          return { entities: [sheep, { id: 76, type: 'minecraft:' + type, health: 8,
            pos: [-52.66 + offset, 69.01, 59.47] }] };
        case 'observe': return { inWorld: true, onGround: true, health: 20,
          position: { x: -52.95, y: 69, z: 58.97 }, crosshair: { id: sheep.id } };
        case 'go_to': return { arrived: true };
        case 'look': return { aimed: true };
        case 'attack_entity': struck = true; return { targetAlive: false };
        default: assert.fail(name);
      }
    };
    await hunt(action, sheep, () => false);
    assert.equal(struck, !leave, type);
  }
});

test('a hunt uses the native crosshair after an approach times out within reach', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 21, type: 'minecraft:sheep', pos: [2.3, 64, 0.5] };
  let struck = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: struck ? [] : [sheep] };
      case 'go_to': return { arrived: false, reason: 'timed out 1.77 blocks away' };
      case 'look': return {};
      case 'observe': return { inWorld: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 },
        crosshair: { id: sheep.id } };
      case 'attack_entity':
        assert.equal(args.entityId, sheep.id);
        struck = true;
        return {};
      default: assert.fail(name);
    }
  };
  assert.ok(await hunt(action, sheep, item => item === 'minecraft:mutton'));
  assert.ok(struck);
});

for (const [block, height, blocked] of [['short_grass', 64, false], ['oak_leaves', 65, true]]) {
  test(`a hunt clears verified ${block} before resuming a wounded pig chase`, async () => {
    const { hunt } = await import('./expedition-home.mjs');
    const pig = { id: 42, type: 'minecraft:pig', pos: [2.5, 64, 0.5] };
    const obstruction = [1, height, 0];
    let clipped = false;
    let struck = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [] };
        case 'get_entities': return { entities: struck ? [] : [pig] };
        case 'go_to': return blocked && !clipped
          ? { arrived: false, reason: `blocked by minecraft:${block} at ${obstruction} (head); break it or go around` }
          : { arrived: true };
        case 'look': return {};
        case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 },
          crosshair: clipped ? { id: pig.id } : { type: 'block', block: `minecraft:${block}`, pos: obstruction } };
        case 'get_blocks': return { cells: [] };
        case 'break_block':
          assert.deepEqual(args.pos, obstruction);
          clipped = true;
          return { broken: true };
        case 'attack_entity':
          assert.equal(args.entityId, pig.id);
          assert.ok(clipped);
          struck = true;
          return {};
        default: assert.fail(name);
      }
    };
    assert.ok(await hunt(action, pig, item => item === 'minecraft:porkchop'));
    assert.ok(clipped && struck);
  });
}

test('an uphill approach takes the stairs toward an animal above a shelf', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const cells = [];
  for (let x = 0; x <= 6; x++) cells.push({ x, y: 63, z: 0, b: 'minecraft:stone' });
  for (let z = 1; z <= 3; z++) cells.push({ x: 0, y: 63 + z, z, b: 'minecraft:grass_block' });
  assert.deepEqual(dryWaypoint(cells, [0, 64, 0], [], [7, 67, 0], 'elevation'), [0, 67, 3]);
});

test('iron scouting favors a dry cave with exposed walls', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const cells = [];
  for (let x = 0; x <= 7; x++) cells.push({ x, y: 63, z: 0, b: 'minecraft:grass_block' });
  for (let z = 1; z <= 4; z++) {
    cells.push({ x: 0, y: 63, z, b: 'minecraft:stone' });
    cells.push({ x: 1, y: 64, z, b: 'minecraft:stone' });
    cells.push({ x: 0, y: 66, z, b: 'minecraft:stone' });
  }
  assert.deepEqual(dryWaypoint(cells, [0, 64, 0], [[0, 64, 0]], undefined, 'cave'), [0, 64, 4]);
});

test('iron scouting walks toward a visible vein and disregards a sealed one', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 64, 0];
  const floor = [];
  for (let x = -8; x <= 8; x++) {
    for (let z = -8; z <= 8; z++) floor.push({ x, y: 63, z, b: 'minecraft:grass_block' });
  }
  const vein = { x: 0, y: 65, z: 6, b: 'minecraft:iron_ore' };
  const approach = cells => {
    const first = dryWaypoint(cells, start, [start], undefined, 'iron');
    return dryWaypoint(cells, first, [start, first], undefined, 'iron');
  };
  const range = ([x, , z]) => Math.hypot(x - vein.x, z - vein.z);
  assert.ok(range(approach([...floor, vein])) <= 4);
  assert.ok(range(approach(floor)) > 4);

  const shell = [];
  for (let x = -1; x <= 1; x++) {
    for (let y = 64; y <= 66; y++) {
      for (let z = 5; z <= 7; z++) {
        if (x !== 0 || y !== 65 || z !== 6) shell.push({ x, y, z, b: 'minecraft:stone' });
      }
    }
  }
  assert.deepEqual(
    dryWaypoint([...floor, ...shell, vein], start, [], undefined, 'iron'),
    dryWaypoint([...floor, ...shell, { ...vein, b: 'minecraft:stone' }], start, [], undefined, 'iron'),
  );
});

test('a recovery forage keeps the chicken collected through ordinary play', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const chicken = { id: 11, type: 'minecraft:chicken', distance: 2, pos: [2, 64, 0] };
  const drop = { id: 12, item: { id: chicken.type }, pos: chicken.pos };
  let hunted = false;
  let collected = false;
  let x = 0.5;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position: { x, y: 64, z: 0.5 },
          crosshair: { id: chicken.id } };
      case 'get_inventory': return { slots: collected ? [{ id: chicken.type, count: 1 }] : [] };
      case 'get_entities':
        return { entities: args.type === 'item' ? (collected ? [] : [drop]) : hunted ? [] : [chicken] };
      case 'get_blocks': return { cells: Array.from({ length: 3 }, (_, index) => cell(index, 63, 0)) };
      case 'go_to':
        if (args.entityId === chicken.id) return { arrived: true };
        assert.ok(args.pos);
        x = args.pos[0] + 0.5;
        collected = x === 2.5;
        return { arrived: true, position: [x, 64, 0.5] };
      case 'look': return {};
      case 'attack_entity':
        assert.equal(args.entityId, chicken.id);
        hunted = true;
        return {};
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await forageExpeditionMeal(action, { toward: [40, 64, 0] }), true);
  assert.ok(hunted && collected);
});

test('KgzVA8: a closing approach to a meal outlasts the 48-step base budget', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const chicken = { id: 11, type: 'minecraft:chicken', pos: [420, 64, 0] };
  const drop = { id: 12, item: { id: chicken.type }, pos: chicken.pos };
  let hunted = false;
  let collected = false;
  let x = 0.5;
  let steps = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position: { x, y: 64, z: 0.5 },
          crosshair: { id: chicken.id } };
      case 'get_inventory': return { slots: collected ? [{ id: chicken.type, count: 1 }] : [] };
      case 'get_entities': {
        const distance = Math.abs(chicken.pos[0] - x);
        return { entities: args.type === 'item' ? (collected ? [] : [{ ...drop, distance }])
          : hunted ? [] : [{ ...chicken, distance }] };
      }
      case 'get_blocks':
        return { cells: Array.from({ length: 12 }, (_, index) => cell(Math.floor(x) - 3 + index, 63, 0)) };
      case 'go_to':
        if (args.entityId === chicken.id) return { arrived: true };
        steps++;
        x = args.pos[0] + 0.5;
        collected = x === 420.5;
        return { arrived: true, position: [x, 64, 0.5] };
      case 'look': return {};
      case 'attack_entity':
        hunted = true;
        return {};
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await forageExpeditionMeal(action, { toward: [500, 64, 0] }), true);
  assert.ok(steps > 48, `walked ${steps} steps`);
});

test('WnhtIa: a hungry original Mushroom waiting gets the directed search budget in an empty field', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const search = async options => {
    let x = 0.5;
    let steps = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe':
          return { inWorld: true, onGround: true, health: 20, food: 5, position: { x, y: 69, z: 0.5 } };
        case 'get_inventory': return { slots: [] };
        case 'get_entities': return { entities: [] };
        case 'get_blocks':
          return { cells: Array.from({ length: 12 }, (_, index) => cell(Math.floor(x) - 3 + index, 68, 0)) };
        case 'go_to':
          steps++;
          x = args.pos[0] + 0.5;
          return { arrived: true, position: [x, 69, 0.5] };
        case 'look': return {};
        default: assert.fail(`Unexpected action: ${name}`);
      }
    };
    assert.equal(await forageExpeditionMeal(action, options), false);
    return steps;
  };
  const undirected = await search({});
  const waiting = await search({ dogWaiting: true });
  assert.ok(waiting > undirected, `${waiting} steps with the dog waiting vs ${undirected}`);
});

test('JTheb6: follow a shallow salmon across the ice before scouting the empty bank', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, dimension: 'minecraft:overworld', timeOfDay: 527,
    health: 20, food: 15, position: { x: 101.5, y: 63, z: 174.56 } };
  const deep = { id: 3127, type: 'minecraft:salmon', distance: 16.87, pos: [89.78, 60.06, 162.5] };
  const shallow = { id: 3115, type: 'minecraft:salmon', distance: 19.7, pos: [87.47, 61.49, 160.53] };
  const cells = [
    ...Array.from({ length: 12 }, (_, i) => cell(101, 62, 174 - i, i < 3 ? 'grass_block' : 'ice')),
    ...Array.from({ length: 10 }, (_, i) => cell(102 + i, 62, 174, i >= 2 && i < 7 ? 'ice' : 'grass_block')),
  ];
  const walk = async (entities, from = [101, 63, 180]) => {
    let step;
    const action = async (name, args) => {
      if (name === 'observe') return player;
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'get_entities') return { entities };
      if (name === 'get_blocks') return { cells };
      if (name === 'go_to') {
        step = args.pos;
        return { arrived: true, position: step };
      }
      assert.fail(name);
    };
    assert.equal(await forageExpeditionMeal(action, { maxAttempts: 1, visited: [from] }), false);
    return step;
  };
  assert.deepEqual(await walk([deep]), await walk([]));
  const [x, y, z] = await walk([deep, shallow]);
  assert.ok(x === 101 && y === 63 && z < 172, `Expected a dry step north onto the ice, got ${[x, y, z]}`);
  const closer = [101, 63, 173];
  assert.deepEqual(await walk([shallow], closer), await walk([], closer), 'resume scouting when the bank turns away');
});

test('DKPB4d: take a cod or salmon from the bank without digging under either player or Mushroom', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const sword = { id: 'minecraft:wooden_sword', count: 1, slot: 3 };
  for (const situation of ['open', 'ice', 'owner', 'dog', 'moved', 'stone']) {
    const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 410,
      position: { x: 277.5, y: 63, z: -449.44 } };
    const fish = { id: 711, type: situation === 'open' ? 'minecraft:cod' : 'minecraft:salmon',
      pos: [278.13, 61, -451.06], health: 3, distance: 2.36 };
    const dog = { id: 702, type: 'mushroom_yorkie:mushroom_yorkie', uuid: 'original', health: 12,
      pos: [277.5, 63, situation === 'dog' ? -450.5 : -446.25], distance: 3.73 };
    const cap = [277, 62, situation === 'owner' ? -450 : -451];
    const cuts = [];
    let caught = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: caught ? [sword, { id: fish.type, count: 1 }] : [sword] };
        case 'select_slot': return { mainHand: sword };
        case 'get_entities': return { entities: args.type ? [dog] : [dog, fish] };
        case 'look': return {};
        case 'observe': return { ...player, crosshair: situation === 'open' || cuts.length
          ? { type: 'entity', id: situation === 'moved' ? dog.id : fish.id }
          : { type: 'block', pos: cap, block: situation === 'stone' ? 'minecraft:stone' : 'minecraft:ice' } };
        case 'break_block': cuts.push(args.pos); return { broken: true };
        case 'attack_entity':
          assert.equal(args.entityId, fish.id);
          caught = true;
          return { targetAlive: false };
        case 'get_blocks': return { cells: [] };
        default: assert.fail(name);
      }
    };
    const success = await forageExpeditionMeal(action, { companionUuid: dog.uuid, maxAttempts: 1 });
    assert.equal(success, ['open', 'ice'].includes(situation), situation);
    assert.deepEqual(cuts, ['ice', 'moved'].includes(situation) ? [cap] : [], situation);
  }
});

test('foraging keeps the meal picked up on the final search attempt', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const drop = { id: 12, item: { id: 'minecraft:beef' }, distance: 2, pos: [2, 64, 0] };
  let round = 0;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        round++;
        return { slots: collected ? [{ id: drop.item.id, count: 1 }] : [] };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position: { x: 0, y: 64, z: 0 } };
      case 'get_entities': return { entities: round === 28 ? [drop] : [] };
      case 'get_blocks': return { cells: [] };
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        collected = true;
        return { arrived: false };
      default: assert.fail(name);
    }
  };
  const stocked = await forageExpeditionMeal(action);
  assert.ok(collected);
  assert.equal(stocked, true);
});

test('xES9fS: a rabbit-only forage passes a baby and earns a meal for the original Mushroom', async () => {
  const { dogMealCount, forageExpeditionMeal } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 10, distance: 2, pos: [0, 64, 2] };
  const rabbit = { id: 11, type: 'minecraft:rabbit', distance: 2, pos: [2.5, 64, 0.5] };
  const baby = { ...rabbit, baby: true, id: 3559, distance: 1, pos: [1.5, 64, 0.5] };
  const drop = { id: 12, item: { id: 'minecraft:rabbit' }, pos: rabbit.pos };
  let hunted = false;
  let collected = false;
  let x = 0.5;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 18, food: 7, timeOfDay: 2_000,
        position: { x, y: 64, z: 0.5 }, crosshair: { id: rabbit.id } };
      case 'get_inventory': return { slots: collected ? [{ id: drop.item.id, count: 1 }] : [] };
      case 'get_entities':
        if (args.type === 'mushroom_yorkie:mushroom_yorkie') return { entities: [dog] };
        if (args.type === 'item') return { entities: collected ? [] : [drop] };
        return { entities: hunted ? [baby] : [baby, rabbit] };
      case 'get_blocks': return { cells: Array.from({ length: 3 }, (_, index) => cell(index, 63, 0)) };
      case 'go_to':
        assert.notEqual(args.entityId, baby.id);
        if (args.entityId === rabbit.id) return { arrived: true };
        assert.ok(args.pos);
        x = args.pos[0] + 0.5;
        collected = x === 2.5 && hunted;
        return { arrived: true, position: [x, 64, 0.5] };
      case 'look': return {};
      case 'attack_entity':
        assert.equal(args.entityId, rabbit.id);
        hunted = true;
        return {};
      default: assert.fail(name);
    }
  };
  assert.ok(await forageExpeditionMeal(action, { nearbyCompanion: dog.uuid }));
  assert.ok(hunted && collected);
  assert.equal(dogMealCount({ slots: [{ id: 'minecraft:cooked_rabbit', count: 1 }] }), 1);
});

test('a taiga forager gathers ripe berries without uprooting the bush', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const bush = [2, 64, 0];
  const berries = 'minecraft:sweet_berries';
  const drop = { id: 21, item: { id: berries }, distance: 2, pos: [2.5, 64, 0.5] };
  let aimed;
  let harvested = false;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 17, timeOfDay: 3_000,
          position: { x: 0.5, y: 64, z: 0.5 }, crosshair: aimed && { pos: aimed, block: 'minecraft:sweet_berry_bush' } };
      case 'get_inventory': return { slots: collected ? [{ id: berries, count: 2 }] : [] };
      case 'get_entities': return { entities: harvested && !collected ? [drop] : [] };
      case 'get_blocks':
        return { cells: [cell(0, 63, 0), cell(1, 63, 0), cell(2, 63, 0), cell(...bush, 'sweet_berry_bush')] };
      case 'look': aimed = args.at; return {};
      case 'interact_block':
        assert.deepEqual(args.pos, bush);
        assert.deepEqual(aimed, bush);
        harvested = true;
        return { success: true };
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        collected = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await forageExpeditionMeal(action, { minimum: 2 }));
  assert.ok(harvested && collected);
});

test('a paired village forager harvests and picks up native melon slices', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const melon = [2, 64, 0];
  const slices = 'minecraft:melon_slice';
  const dog = { uuid: 'original', health: 12, distance: 1, pos: [1.5, 64, 0.5] };
  const drop = { id: 21, item: { id: slices }, distance: 2, pos: [2.5, 64, 0.5] };
  const floor = [cell(0, 63, 0), cell(1, 63, 0), cell(2, 63, 0)];
  let aimed;
  let harvested = false;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 17, timeOfDay: 3000,
          position: { x: 0.5, y: 64, z: 0.5 }, crosshair: aimed && { pos: aimed, block: 'minecraft:melon' } };
      case 'get_inventory': return { slots: collected ? [{ id: slices, count: 3 }] : [] };
      case 'get_entities': return { entities: harvested && !collected && !args.type ? [dog, drop] : [dog] };
      case 'get_blocks': return { cells: harvested ? floor : [...floor, cell(...melon, 'melon')] };
      case 'look': aimed = args.at; return {};
      case 'break_block':
        assert.deepEqual(args.pos, melon);
        assert.deepEqual(aimed, melon);
        harvested = true;
        return { broken: true };
      case 'go_to':
        if (args.entityId !== drop.id) return { arrived: false };
        collected = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await forageExpeditionMeal(action, { minimum: 2, companionUuid: dog.uuid }));
  assert.ok(harvested && collected);
});

test('quarry provisions get another daylight search when the original Mushroom is safely nearby', async () => {
  const { stockQuarryProvisions } = await import('./expedition-home.mjs');
  const drop = { id: 12, item: { id: 'minecraft:beef' }, distance: 2, pos: [12, 64, 0] };
  const ground = Array.from({ length: 19 }, (_, x) => cell(x, 63, 0));
  for (const safe of [true, false]) {
    let x = 0.5;
    let scans = 0;
    let collected = false;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld',
          health: 16, food: 11, timeOfDay: 1_113, position: { x, y: 64, z: 0.5 } };
        case 'get_inventory': return { slots: collected ? [{ id: drop.item.id, count: 2 }] : [] };
        case 'get_entities':
          if (args.type) {
            return { entities: [{ uuid: 'original', health: 12, distance: 1, pos: [x, 64, 1.5], recentlyHurt: !safe }] };
          }
          if (args.radius === 32 && ++scans > 48) return { entities: [drop] };
          return { entities: [] };
        case 'get_blocks': return { cells: ground };
        case 'go_to': {
          if (args.entityId === drop.id) {
            collected = true;
            return { arrived: true };
          }
          x = Math.max(x, Math.min(10.5, args.pos[0] + 0.5));
          return { arrived: true, position: [x, 64, 0.5] };
        }
        default: assert.fail(`Unexpected action: ${name}`);
      }
    };
    assert.equal(await stockQuarryProvisions(action, {
      toward: [26, 64, 0], companionUuid: 'original', regroup: async () => false, minimum: 2,
    }), safe);
    assert.equal(collected, safe);
    assert.equal(scans, safe ? 49 : 48);
  }
});

test('quarry provisions can be packed from a chest with bread and no meat or fruit', async () => {
  const { stockQuarryProvisions } = await import('./expedition-home.mjs');
  const chest = [-23, 65, 58];
  const bread = { id: 'minecraft:bread', count: 3 };
  const nugget = { id: 'minecraft:gold_nugget', count: 1 };
  let packed = false;
  let aimed;
  let closed = false;
  const options = { shelter: { bed: [-20, 65, 57], door: [-22, 65, 55] }, minimum: 2 };
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position: { x: -21.5, y: 65, z: 57.5 },
          crosshair: aimed && { pos: aimed, block: 'minecraft:chest' } };
      case 'get_blocks': return { cells: [cell(...chest, 'chest')] };
      case 'look': aimed = args.at; return {};
      case 'interact_block':
        assert.deepEqual(args.pos, chest);
        assert.deepEqual(aimed, chest);
        return { screenOpened: 'ContainerScreen' };
      case 'get_container': return { slots: [bread, nugget].map(stack => ({ ...stack, section: 'container' })) };
      case 'transfer_items':
        assert.deepEqual(args, { to: 'player', item: bread.id });
        packed = true;
        return { moved: 3 };
      case 'get_inventory': return { slots: packed ? [bread] : [] };
      case 'stop': closed = args.closeScreen; return {};
      default: assert.fail(`Use the observed shelter chest before walking for provisions: ${name}`);
    }
  };
  assert.ok(await stockQuarryProvisions(action, options));
  assert.ok(packed && closed);
});

test('quarry provisioning re-enters the saved house from outside before opening its chest', async () => {
  const { stockQuarryProvisions } = await import('./expedition-home.mjs');
  const camp = { entrance: [0, 64, 0], door: [1, 64, 0], bed: [3, 64, 0] };
  const interior = [2, 64, 0];
  const chest = [4, 64, 1];
  const apple = { id: 'minecraft:apple', count: 2, section: 'container' };
  const house = [cell(0, 63, 0, 'dirt_path'),
    ...[1, 2, 3, 4].map(x => cell(x, 63, 0, 'oak_planks')),
    cell(1, 64, 0, 'oak_door'), cell(1, 65, 0, 'oak_door'),
    cell(2, 69, 0, 'oak_planks'), cell(3, 69, 0, 'oak_planks'),
    cell(3, 64, 0, 'red_bed'), cell(4, 64, 0, 'red_bed'), cell(...chest, 'chest')];
  let at = camp.entrance;
  let open = false;
  let packed = false;
  let aimed;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': {
        const [x, y, z] = at;
        return { inWorld: true, onGround: true, health: 20,
          position: { x: x + 0.5, y: y - (at === camp.entrance ? 0.0625 : 0), z: z + 0.5 },
          crosshair: aimed === camp.door ? { pos: aimed, block: 'minecraft:oak_door' }
            : at === interior ? { pos: aimed, block: 'minecraft:chest' } : { type: 'miss' } };
      }
      case 'get_blocks':
        return { cells: house.filter(({ y }) => Math.abs(y - args.center[1]) <= Math.floor(args.size[1] / 2)) };
      case 'go_to':
        assert.ok([interior, camp.entrance].some(tile => String(tile) === String(args.pos)));
        if (!open) return { arrived: false, reason: 'closed doorway' };
        at = String(args.pos) === String(interior) ? interior : camp.entrance;
        return { arrived: true };
      case 'look':
        aimed = String(args.at) === String(camp.door) ? camp.door : args.at;
        return {};
      case 'interact_block':
        if (aimed === camp.door) {
          open = !open;
          return { success: true };
        }
        assert.equal(at, interior);
        assert.deepEqual(args.pos, chest);
        return { screenOpened: 'ContainerScreen' };
      case 'get_container': return { slots: [apple] };
      case 'transfer_items': packed = true; return { moved: 2 };
      case 'get_inventory': return { slots: packed ? [apple] : [] };
      case 'stop': return {};
      default: assert.fail(name);
    }
  };
  assert.ok(await stockQuarryProvisions(action, { shelter: camp, minimum: 2 }));
  assert.equal(at, camp.entrance);
});

test('foraging from a ridge follows dry steps toward livestock in the valley', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const sheep = { id: 11, type: 'minecraft:sheep', distance: 14, pos: [7, 112, 0] };
  const drop = { id: 12, item: { id: 'minecraft:mutton' }, distance: 2, pos: [5, 118, 0] };
  const ground = [cell(0, 123, 0), ...Array.from({ length: 10 }, (_, x) => cell(-x - 1, 123, 0)),
    ...Array.from({ length: 6 }, (_, x) => cell(x + 1, 122 - x, 0))];
  let moved = false;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: moved ? { x: 4.5, y: 120, z: 0.5 } : { x: 0.5, y: 124, z: 0.5 } };
      case 'get_inventory': return { slots: collected ? [{ id: drop.item.id, count: 1 }] : [] };
      case 'get_entities': return { entities: moved ? [drop] : [sheep] };
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        if (args.entityId === drop.id) collected = true;
        else {
          assert.ok(args.pos[0] > 0 && args.pos[1] < 124, 'Take the dry staircase toward observed sheep');
          moved = true;
        }
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await forageExpeditionMeal(action), true);
  assert.ok(moved && collected);
});

test('iqFMSF: climb onto solid produce to pick up a meal in the snow', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [429, 69, 43];
  const target = [428, 70, 45];
  for (const support of ['pumpkin', 'melon', 'hay_block', 'pumpkin_stem', 'powder_snow']) {
    const cells = [cell(429, 68, 43), cell(429, 69, 43, 'snow'),
      cell(429, 68, 44), cell(429, 69, 44, 'snow'), cell(429, 68, 45), cell(429, 69, 45, 'snow'),
      cell(428, 68, 45, 'dirt'), cell(428, 69, 45, support), cell(428, 70, 45, 'snow')];
    const route = [];
    const first = dryWaypoint(cells, start, [], [428.8, 70, 45.05], 'surface', new Set(),
      undefined, [target, [428, 69, 45]], { plannedRoute: path => route.push(...path) });
    if (support === 'pumpkin_stem' || support === 'powder_snow') {
      assert.equal(first, null, support);
    } else {
      assert.ok(first, support);
      assert.deepEqual(route.at(-1), target);
    }
  }
});

test('iqFMSF: keep closing on breakfast with Mushroom while each short walk gains ground', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 12, distance: 1 };
  for (const mode of ['closing', 'stalled', 'capped']) {
    let x = 0, collected = false;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay: 900,
          position: { x: x + 0.5, y: 64, z: 0.5 } };
        case 'get_inventory': return { slots: collected ? [{ id: 'minecraft:rabbit', count: 1 }] : [] };
        case 'get_entities': {
          if (args.type) return { entities: [{ ...dog, pos: [x - 0.5, 64, 0.5] }] };
          const distance = mode === 'stalled' ? 30 : 42 - x;
          const food = x >= 34 && mode !== 'stalled'
            ? { id: 72, item: { id: 'minecraft:rabbit' }, distance: 2, pos: [x + 2.5, 64, 0.5] }
            : { id: 71, type: 'minecraft:rabbit', distance, pos: [x + distance + 0.5, 64, 0.5] };
          return { entities: distance <= args.radius ? [food] : [] };
        }
        case 'get_blocks': return { cells: [cell(x, 63, 0), cell(x + 1, 63, 0)] };
        case 'go_to':
          if (args.entityId === 72) collected = true;
          else {
            assert.equal(args.pos[0], x + 1);
            x++;
          }
          return { arrived: true, position: [x + 0.5, 64, 0.5] };
        default: assert.fail(name);
      }
    };
    const found = await forageExpeditionMeal(action, {
      companionUuid: dog.uuid, maxAttempts: mode === 'capped' ? 30 : Infinity,
    });
    assert.equal(found, mode === 'closing', mode);
    assert.equal(x, mode === 'closing' ? 34 : mode === 'stalled' ? 48 : 30, mode); // YgEXHA: a dog in tow gets the 48-step budget
  }
});

test('MEZG73: use a safe loose meal from the wider daylight scan before wandering off', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  for (const mode of ['daylight', 'guarded', 'night', 'outside screened area']) {
    const distance = mode === 'outside screened area' ? 60 : 37;
    const drop = { id: 2662, type: 'minecraft:item', item: { id: 'minecraft:rabbit' }, distance, pos: [distance, 69, 0] };
    const threat = { id: 9, type: 'minecraft:zombie', hostile: true, distance: 36, pos: [36, 69, 1] };
    const walk = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 6, timeOfDay: mode === 'night' ? 15000 : 550,
          position: { x: 0.5, y: 64, z: 0.5 }, threats: [] };
        case 'get_inventory': return { slots: [] };
        case 'get_entities':
          if (args.type) return { entities: [{ uuid: 'original', pos: [0, 64, 1], health: 12, distance: 1 }] };
          return { entities: args.radius < distance ? [] : mode === 'guarded' ? [drop, threat] : [drop] };
        case 'get_blocks': return { cells: Array.from({ length: 27 }, (_, i) => cell(i - 13, 63, 0)) };
        case 'go_to':
          assert.equal(args.entityId, undefined, 'approach by dry waypoints before a local pickup');
          walk.push(args.pos[0]);
          return { arrived: true, position: args.pos };
        default: assert.fail(name);
      }
    };
    await forageExpeditionMeal(action, { toward: [-40, 64, 0], companionUuid: 'original', maxAttempts: 1 });
    assert.equal(walk.length, 1);
    assert.equal(walk[0] > 0, mode === 'daylight', mode);
  }
});

test('EHQxSY: follow the ridge toward distant sheep before dropping into a hollow', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const footing = [cell(0, 78, 0), cell(-1, 77, 0), cell(-1, 76, -1), cell(-1, 75, -2),
    cell(1, 79, 0), cell(1, 80, -1), ...Array.from({ length: 9 }, (_, i) => cell(1, 81, -2 - i))];
  for (const far of [true, false]) {
    const sheep = { id: 79, type: 'minecraft:sheep', pos: [0, 73, far ? -36 : -7], distance: far ? 37 : 10 };
    const walk = [];
    await forageExpeditionMeal(async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 17, timeOfDay: 1200,
          position: { x: 0.5, y: 79, z: 0.5 }, threats: [] };
        case 'get_inventory': return { slots: [] };
        case 'get_entities': return { entities: args.radius >= sheep.distance ? [sheep] : [] };
        case 'get_blocks': return { cells: footing };
        case 'go_to': walk.push(args.pos); return { arrived: true, position: args.pos };
        default: assert.fail(name);
      }
    }, { maxAttempts: 1 });
    assert.equal(walk.length, 1);
    assert.equal(walk[0][0], far ? 1 : -1, far ? 'Cross along the ridge' : 'Follow the flock downhill');
  }
});

test('a brief long-range sheep sighting takes priority over an empty route toward camp', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const sheep = { id: 21, type: 'minecraft:sheep', distance: 55, pos: [55, 112, 0] };
  const drop = { id: 22, item: { id: 'minecraft:mutton' }, distance: 1, pos: [13, 112, 0] };
  let stride = 0;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: { x: 0.5 + stride * 6, y: 112, z: 0.5 } };
      case 'get_inventory': return { slots: collected ? [{ id: drop.item.id, count: 1 }] : [] };
      case 'get_entities': return { entities: stride >= 2 ? [drop] : stride === 0 && args.radius === 64 ? [sheep] : [] };
      case 'get_blocks': return { cells: [
        ...Array.from({ length: 29 }, (_, index) => cell(stride * 6 + index - 14, 111, 0)),
        ...Array.from({ length: 7 }, (_, index) => cell(stride * 6, 110 - index, index + 1)),
      ] };
      case 'go_to':
        if (args.entityId === drop.id) collected = true;
        else {
          assert.ok(args.pos[0] > stride * 6, 'Keep moving toward the last observed sheep');
          stride++;
        }
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await forageExpeditionMeal(action, { toward: [-40, 112, 0] }), true);
  assert.equal(stride, 2);
});

test('foraging retries a wounded sheep after it leaves the blocked hillside', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const sheep = { id: 31, type: 'minecraft:sheep', distance: 2, pos: [2.5, 64, 0.5] };
  // The first scouting step ends at x=8.5. Keep the sheep outside attack reach for the second approach.
  const drop = { id: 32, item: { id: 'minecraft:mutton' }, distance: 2, pos: [13.5, 64, 0.5] };
  let sightings = 0;
  let attempts = 0;
  let moved = false;
  let struck = false;
  let collected = false;
  let x = 0.5;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: { x, y: 64, z: 0.5 },
        crosshair: moved && Math.abs(drop.pos[0] - x) <= 3 ? { id: sheep.id } : { type: 'block' } };
      case 'get_inventory': return { slots: collected ? [{ id: drop.item.id, count: 1 }] : [] };
      case 'get_entities':
        if (!args.type && args.radius === 32) sightings++;
        return { entities: args.type === 'item' ? (collected ? [] : [drop])
          : struck ? [] : [moved ? { ...sheep, pos: drop.pos, distance: Math.abs(drop.pos[0] - x) } : sheep] };
      case 'get_blocks': return { cells: sightings < 2 ? []
        : Array.from({ length: moved ? 14 : 9 }, (_, index) => cell(index, 63, 0)) };
      case 'go_to':
        if (args.entityId === sheep.id) {
          attempts++;
          assert.ok(attempts === 1 || moved, 'Do not retry unchanged blocked footing');
          if (moved) x = drop.pos[0] - 2;
          return { arrived: moved };
        }
        assert.ok(args.pos);
        moved = true;
        x = args.pos[0] + 0.5;
        if (struck) collected = x === drop.pos[0];
        return { arrived: true, position: [x, 64, 0.5] };
      case 'look': return {};
      case 'attack_entity':
        assert.equal(args.entityId, sheep.id);
        struck = true;
        return {};
      default: assert.fail(name);
    }
  };
  assert.ok(await forageExpeditionMeal(action));
  assert.equal(attempts, 2);
  assert.ok(collected);
});

test('regrouping holds raw meat on safe footing before walking after the original Mushroom', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    timeOfDay: 10_893, position: { x: 6.5, y: 76, z: 162.42 }, threats: [] };
  const dog = { uuid: 'original', health: 12, distance: 8.84, pos: [6.24, 77, 153.64] };
  const other = { uuid: 'other', health: 12, distance: 1, pos: [6.5, 76, 161.42] };
  let selected;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { slots: [{ id: 'minecraft:apple', count: 1, slot: 1 },
        { id: 'minecraft:beef', count: 1, slot: 4 }] };
      case 'select_slot':
        assert.equal(args.slot, 4);
        selected = args.slot;
        return { mainHand: { id: 'minecraft:beef' } };
      case 'get_entities':
        return { entities: [other, selected ? { ...dog, distance: 1.22, pos: [6.11, 76, 161.27] } : dog] };
      default: assert.fail(`Unexpected action before recalling the original Mushroom: ${name}`);
    }
  };
  const reunited = await regroupExpeditionCompanion(action, dog.uuid, dog.pos);
  assert.equal(reunited.uuid, dog.uuid);
  assert.equal(reunited.distance, 1.22);
});

test('regrouping gives Mushroom time to start descending when the owner has no safe step', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    timeOfDay: 7_880, position: { x: 93.57, y: 82, z: -0.5 }, threats: [] };
  const dog = { uuid: 'original', health: 12, distance: 11.1, pos: [94.2, 86.9, -10.4] };
  let waitSamples = 0;
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_blocks') return { cells: [cell(93, 81, -1, 'stone')] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities' && args.type) {
      if (args.radius === 24) waitSamples++;
      const position = waitSamples >= 2 ? { distance: 4.5, pos: [94.2, 84, -4.5] } : {};
      return { entities: [{ ...dog, ...position }] };
    }
    if (name === 'get_entities') return { entities: [] };
    assert.fail(`Unexpected action during the safe wait: ${name}`);
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
  assert.ok(waitSamples >= 2);
});

test('regrouping on a known trail takes short steps before a distant creeper can close', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', pos: [10.5, 64, 0.5], health: 12 };
  let x = 0.5;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y: 64, z: 0.5 },
        threats: [{ id: 12, type: 'minecraft:creeper', distance: 12 }] };
      case 'get_entities':
        assert.equal(args.radius, 128, 'a distant creeper should not restart the same retreat loop');
        return { entities: [{ ...dog, distance: Math.abs(dog.pos[0] - x) }] };
      case 'get_blocks': return { cells: Array.from({ length: 12 }, (_, index) => cell(index, 63, 0, 'grass_block')) };
      case 'go_to':
        assert.equal(args.maxTicks, 12);
        x = Math.min(args.pos[0] + 0.5, x + 2);
        return { arrived: false, position: [x, 64, 0.5] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const together = await regroupExpeditionCompanion(action, dog.uuid, dog.pos, [[10, 64, 0], [0, 64, 0]]);
  assert.equal(together.distance, 6);
});

test('regrouping surveys a connected route around a lower ledge after nearby steps loop', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', pos: [0.5, 68, 8.5], health: 12 };
  const floor = [
    ...Array.from({ length: 4 }, (_, z) => cell(0, 69, z)),
    ...Array.from({ length: 5 }, (_, x) => cell(x + 1, 69, 0)),
    ...Array.from({ length: 8 }, (_, i) => cell(5, 69 - Math.min(2, i), i + 1)),
    ...Array.from({ length: 5 }, (_, x) => cell(x, 67, 8)),
  ];
  let owner = [0, 70, 0];
  let retries = 0;
  const connectedSteps = [];
  const action = async (name, args) => {
    const [x, y, z] = owner;
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, timeOfDay: 7000,
          dimension: 'minecraft:overworld', position: { x: x + 0.5, y, z: z + 0.5 }, threats: [] };
      case 'get_inventory':
        return { slots: [] };
      case 'get_entities':
        return { entities: [{ ...dog, distance: Math.hypot(x, y - 68, z - 8) }] };
      case 'get_blocks':
        return { cells: floor.filter(({ x, y, z }) => [x, y, z].every((value, axis) =>
          Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
      case 'go_to':
        if (retries++ < 8) {
          owner = [0, 70, z === 0 ? 1 : 0];
          return { arrived: true, position: owner };
        }
        assert.equal(args.maxTicks, 52, 'Survey the connected route before moving toward another dead end');
        owner = args.pos;
        connectedSteps.push(owner);
        return { arrived: true, position: owner };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const together = await regroupExpeditionCompanion(action, dog.uuid, dog.pos);
  assert.ok(together.distance <= 6);
  assert.ok(connectedSteps[0][0] > 0, 'The way down starts by walking away from Mushroom');
});

test('sKDx8I: a meal search gives polar bears space even when the threat list is empty', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const bear = { id: 4150, type: 'minecraft:polar_bear', pos: [14.35, 63, 115.94], distance: 3.07 };
  let retreated = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 12, position: { x: 16.4, y: 63, z: 113.8 }, threats: [] };
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: retreated ? [] : [bear] };
      case 'get_blocks': return { cells: Array.from({ length: 12 }, (_, i) => cell(10 + i, 62, 113)) };
      case 'set_reflexes': return {};
      case 'go_to':
        retreated = true;
        assert.ok(Math.hypot(args.pos[0] - bear.pos[0], args.pos[2] - bear.pos[2]) > bear.distance,
          `walked toward the bears: ${args.pos}`);
        return { arrived: true, position: args.pos };
      default: return {};
    }
  };
  await forageExpeditionMeal(action, { dogWaiting: true, maxAttempts: 2 });
  assert.ok(retreated, 'never moved away from the bears');
});

test('67eXcM: steps that close on a wounded sheep do not use up the hunt', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  // The trial's ranges before each swing chance. It quit at the fourth, 3.6 blocks out.
  const ranges = [4.8, 4.3, 2.8, 3.6, 2.5];
  const floor = [];
  for (let x = 88; x <= 104; x++) for (let z = -102; z <= -88; z++) floor.push(cell(x, x <= 95 ? 92 : 91, z));
  let position = { x: 93.6, y: 93, z: -95.5 };
  let step = 0;
  let struck = false;
  const sheep = () => ({ id: 65, type: 'minecraft:sheep', pos: [97.1 + step, 92, -95.1], health: 4, distance: ranges[step] });
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: struck || args.type === 'item' ? [] : [sheep()] };
      case 'observe': return { inWorld: true, health: 20, onGround: true, position,
        crosshair: step === ranges.length - 1 ? { id: 65 } : { type: 'miss' } };
      case 'look': return {};
      case 'get_blocks': return { cells: floor };
      case 'go_to': {
        step = Math.min(step + 1, ranges.length - 1);
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: Object.values(position) };
      }
      case 'attack_entity': struck = true; return {};
      default: assert.fail(name);
    }
  };
  assert.equal(await hunt(action, sheep(), () => false), true);
  assert.ok(struck);
});
