const assert = require('node:assert/strict');
const test = require('node:test');

function cell(x, y, z, type = 'grass_block') {
  return { x, y, z, b: `minecraft:${type}` };
}

test('zr0JUz: a free detour remembers the shore it just crossed', async () => {
  const { scoutingDetourVisits, stepOut } = await import('./expedition-home.mjs');
  const east = [85, 63, -166], west = [75, 63, -166];
  const walked = [[85, 63, -162], east, west];
  const visited = [[65, 66, -170], [70, 63, -169], [78, 63, -159], [78, 64, -164], [83, 64, -168], [83, 63, -164]];
  assert.deepEqual(scoutingDetourVisits({ walked, anchor: visited[0] }, visited), walked);
  const cells = [cell(83, 62, -166, 'stone'), cell(84, 62, -166, 'stone'), cell(85, 62, -166, 'dirt')];
  for (let x = 75; x <= 80; x++) cells.push(cell(x, 63, -167, 'stone'));
  for (let x = 76; x <= 82; x++) cells.push(cell(x, 63, -166, 'stone'));
  const player = { inWorld: true, onGround: true, health: 11.81, food: 6, position: { x: 75.5, y: 63, z: -165.5 } };
  let goal;
  await stepOut(async (name, args) => {
    if (name === 'observe') return player;
    assert.equal(name, 'go_to');
    goal = args.pos;
    return { arrived: true, position: goal };
  }, player, scoutingDetourVisits({ walked }, visited), undefined, 'grass', new Set(), undefined, undefined,
    90, { volume: { cells } });
  assert.deepEqual(goal, [75, 64, -167]);
});

test('e20hIA: reaching for a branch still protects the edge of the stance and respects arm length', async () => {
  const { canReachStarterWood } = await import('./expedition-home.mjs');
  const edge = { x: 128.2, y: 96, z: -63.5 };
  assert.equal(canReachStarterWood(edge, [127, 95, -64]), false);
  assert.equal(canReachStarterWood(edge, [126, 94, -64]), true);
  assert.equal(canReachStarterWood(edge, [122, 96, -60]), false);
});

test('U8zUT9: step into a neighboring trunk with a checked descent instead of circling the canopy', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [62, 71, -2];
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 2150,
    position: { x: 62.5, y: 71, z: -1.5 } };
  const trunk = Array.from({ length: 11 }, (_, i) => cell(63, 63 + i, -2, 'oak_log'));
  const run = async (ground, current = player) => {
    const cuts = [], walks = [];
    let cells = [cell(61, 70, -2, 'oak_leaves'), cell(62, 70, -2, 'oak_log'), ...trunk, ...ground];
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells };
      if (name === 'observe') return current;
      if (name === 'break_block') {
        cuts.push(args.pos);
        cells = cells.filter(c => String([c.x, c.y, c.z]) !== String(args.pos));
        return { broken: true };
      }
      assert.equal(name, 'go_to');
      walks.push(args.pos);
      return { arrived: true, position: args.pos };
    };
    await stepOut(action, current, [start, start, start], undefined, 'grass', new Set(),
      undefined, undefined, 90, { leaveCanopy: async () => false, rejectedClimbs: new Set() });
    return { cuts, walks };
  };
  const ground = cell(63, 62, -2, 'dirt');
  assert.deepEqual(await run([ground]), { cuts: [[63, 72, -2], [63, 71, -2]], walks: [[63, 71, -2]] });
  assert.deepEqual((await run([])).cuts, [], 'No visible floor');
  assert.deepEqual((await run([ground, cell(64, 66, -2, 'lava')])).cuts, [], 'Fluid beside the descent');
  assert.deepEqual((await run([ground], { ...player, threats: [{ distance: 6 }] })).cuts, [], 'Nearby danger');
});

test('OXWvEg: clear leaves beside a stranded scout only for a short dry descent with a way out', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [123, 90, -65];
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 2150,
    position: { x: 123.5, y: 90, z: -64.5 } };
  const run = async (floor, path, obstacle = 'mangrove_leaves') => {
    const cuts = [], walks = [];
    let current = player;
    let cells = [cell(123, 89, -65, 'mangrove_leaves'), cell(124, 89, -65, 'mangrove_leaves'),
      cell(123, 90, -64, obstacle), ...floor, ...path];
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells };
      if (name === 'observe') return current;
      if (name === 'break_block') {
        cuts.push(args.pos);
        cells = cells.filter(c => String([c.x, c.y, c.z]) !== String(args.pos));
        return { broken: true };
      }
      assert.equal(name, 'go_to');
      walks.push(args.pos);
      const [x, y, z] = args.pos;
      current = { ...player, position: { x: x + 0.5, y: y + 0.0625, z: z + 0.5 } };
      return { arrived: true, position: Object.values(current.position) };
    };
    await stepOut(action, player, [start, start, start], undefined, 'grass', new Set(),
      undefined, undefined, 90, { leaveCanopy: async () => false, rejectedClimbs: new Set() });
    return { cuts, walks };
  };
  const roots = [cell(123, 86, -64, 'mangrove_roots'), cell(123, 87, -64, 'moss_carpet')];
  const path = Array.from({ length: 6 }, (_, i) => cell(123 - i, 83, -63, 'mud'));
  assert.deepEqual(await run(roots, path), { cuts: [[123, 90, -64]], walks: [[123, 87, -64]] });
  assert.deepEqual((await run(roots, [])).cuts, [], 'no way onward');
  assert.deepEqual((await run([cell(123, 85, -64)], path)).cuts, [], 'too far below');
  assert.deepEqual((await run([...roots, cell(124, 90, -64, 'water')], path)).cuts, [], 'fluid beside the cut');
  assert.deepEqual((await run(roots, path, 'stone')).cuts, [], 'solid wall');
});

test('erjJAl: look for a short descent with an onward path before giving up on a dry ledge', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 20, air: 300, timeOfDay: 1082,
    position: { x: 123.38, y: 87.0625, z: -63.49 } };
  const walked = new Error('first walk');
  const run = async path => {
    const steps = [];
    const cells = [cell(123, 86, -64, 'mangrove_roots'), cell(123, 87, -64, 'moss_carpet'), ...path];
    const action = async (name, args) => {
      if (name === 'observe') return player;
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'get_entities') return { entities: [] };
      if (name === 'get_blocks') return { cells };
      if (name === 'go_to') { steps.push(args.pos); throw walked; }
      assert.fail(name);
    };
    await assert.rejects(gatherWool(action, async () => false),
      error => error === walked || error.message.includes('Could not find a dry way out'));
    return steps;
  };
  const path = Array.from({ length: 6 }, (_, i) => cell(123 - i, 83, -63, 'mud'));
  assert.deepEqual(await run(path), [[123, 84, -63]]);
  assert.deepEqual(await run(path.slice(0, 1)), [], 'isolated landing');
  assert.deepEqual(await run(path.map(c => ({ ...c, y: c.y - 1 }))), [], 'too far down');
});

test('0ef55E: start equal routes with a full stride toward distant timber', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 79, 0];
  const cells = [];
  for (let x = -11; x <= 11; x++) {
    for (let z = -11; z <= 11; z++) cells.push(cell(x, 78, z));
  }
  // Only the first straight run is walked before the scout surveys again.
  for (const [dx, dz] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
    const goal = [94 * dx + 30 * dz, 97, 94 * dz + 30 * dx];
    const walk = terrain => dryWaypoint(terrain, start, [start], goal, 'elevation');
    assert.deepEqual(walk(cells), [10 * dx, 79, 10 * dz], String(goal));
    const ledge = cells.filter(c => c.x !== dx || c.z !== dz);
    assert.deepEqual(walk(ledge), [dz, 79, dx], 'turn before a gap');
  }
});

test('dsaQnz: keep a finished retreat when the drop warning is for the next block', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const attacker = { id: 184, type: 'minecraft:pillager', pos: [71.5, 73, -49.1],
    distance: 9.5, hostile: true, lineOfSight: true };
  const player = { inWorld: true, onGround: true, position: { x: 71.49, y: 73, z: -58.56 },
    health: 10, timeOfDay: 1545, threats: [attacker] };
  const bank = { ...player, position: { x: 71.49, y: 72, z: -60.39 } };
  const rejected = new Set();
  let escaped;
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [attacker] };
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells: [cell(71, 72, -59), cell(71, 72, -60), cell(71, 71, -61)] };
    if (name === 'observe') return bank;
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, [71, 72, -61]);
    return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped',
      position: [71.49, 72, -60.17], player: { onGround: true } };
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], rejected, undefined, undefined, undefined,
    { onEscape: hazards => { escaped = hazards; } }), true, 'Replan from the bank');
  assert.deepEqual(escaped, [attacker.pos]);
  assert.equal(rejected.size, 0);
});

test('a stopped walk that slides off the requested block is still rejected', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 10, position: { x: 0.5, y: 72, z: 0.5 } };
  const samples = [{ ...player, position: { x: 1.8, y: 72, z: 0.5 } }, { ...player, position: { x: 2.1, y: 71, z: 0.5 } }];
  const rejected = new Set();
  const action = async name => {
    if (name === 'get_blocks') return { cells: [cell(0, 71, 0), cell(1, 71, 0)] };
    if (name === 'observe') return samples.shift();
    assert.equal(name, 'go_to');
    return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped',
      position: [1.65, 72, 0.5], player: { onGround: true } };
  };
  assert.equal(await stepOut(action, player, [], [1, 72, 0], undefined, rejected), false);
  assert.equal(samples.length, 0);
  assert.equal(rejected.size, 1);
});

test('TwHOl4: replan a retreat from the lower bank after a hit carries us past the landing', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const attacker = { id: 38, type: 'minecraft:pillager', pos: [-12.96, 86, -5.13],
    distance: 5.2, hostile: true, lineOfSight: true };
  const player = { inWorld: true, onGround: true, position: { x: -16.31, y: 84, z: -8.5 },
    health: 17.33, timeOfDay: 507, threats: [attacker] };
  const lower = { ...player, position: { x: -16.7, y: 81, z: -10.3 }, health: 11 };
  let escaped;
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [attacker] };
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells: [cell(-17, 83, -9), cell(-17, 82, -10), cell(-17, 80, -11)] };
    if (name === 'observe') return lower;
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, [-17, 83, -10]);
    return { arrived: true, position: [-16.31, 84.28, -9.28] };
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set(), undefined, undefined, undefined,
    { onEscape: hazards => { escaped = hazards; } }), true, 'Recheck footing before resuming the scout');
  assert.deepEqual(escaped, [attacker.pos]);
});

test('gzfD9I: run the full checked stretch while pursued across open ground', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const enemies = [[-25.52, 84, -29.52], [-25.53, 84, -28.88]].map((pos, i) => ({
    id: [24, 144][i], type: 'minecraft:pillager', hostile: true, pos, distance: [11.9, 12.6][i], lineOfSight: true,
  }));
  const player = { position: { x: -27.5, y: 82, z: -40.60 }, health: 12, timeOfDay: 962, onGround: true,
    inWorld: true, threats: enemies };
  // Join the two consecutive terrain surveys at z=-49. The same slope continues beyond it.
  const floor = [81, 80, 80, 80, 80, 79, 79, 79, 79, 78, 78, 77].map((y, i) => cell(-28, y, -41 - i));
  async function run(ground) {
    let walk;
    const action = async (name, args) => {
      if (name === 'observe') return player;
      if (name === 'get_entities') return { entities: enemies };
      if (name === 'set_reflexes') return {};
      if (name === 'get_blocks') {
        return { cells: ground.filter(c => Math.abs(c.z - args.center[2]) < args.size[2] / 2) };
      }
      assert.equal(name, 'go_to');
      walk = args.pos;
      return { arrived: true, position: walk };
    };
    assert.ok(await retreatFromNearbyMob(action, player, [], new Set()));
    return walk;
  }
  assert.deepEqual(await run(floor.slice(0, 6)), [-28, 80, -46]);
  assert.deepEqual(await run(floor), [-28, 79, -51]);
});

test('i7YnGx: use the open lane between pursuers instead of turning back toward the group', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const flank = [[8.19, 79, 35.98], [26.75, 77, 30.51], [1.5, 81, 32.5], [29.82, 77, 29.17]];
  const threats = flank.map((pos, id) => ({ pos, id, type: 'minecraft:pillager', hostile: true,
    distance: [7.9, 11.5, 14.3, 14.7][id], lineOfSight: id === 1 || id === 3 }));
  const player = { inWorld: true, onGround: true, health: 17, position: { x: 15.5, y: 78, z: 32.5 },
    timeOfDay: 1241, threats };
  const bank = [77, 77, 76, 76, 76, 75, 74, 74].map((y, i) => cell(15, y, 32 + i));
  const path = Array.from({ length: 6 }, (_, i) => cell(16 + i, 76, 32));
  // The parallel track also ends in the clear but starts by running straight at the other group.
  path.push(...[76, 76, 76, 76, 76, 75, 74].map((y, i) => cell(18, y, 33 + i)));
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: threats };
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells: [...bank, ...path] };
    assert.equal(name, 'go_to');
    walks.push(args.pos);
    return { arrived: true, position: args.pos };
  };
  const retreat = () => retreatFromNearbyMob(action, player, [[23, 78, 32]], new Set());
  assert.equal(await retreat(), true);
  assert.deepEqual(walks[0], [15, 75, 39]);
  bank.length = 3;
  assert.equal(await retreat(), true);
  assert.ok(walks[1][0] > 15 && walks[1][2] === 32, 'Keep the only escape if the lane is cut short');
});

test('VhKwmu: turn uphill after backing out of a dead end under fire', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const attacker = { id: 93, type: 'minecraft:pillager', hostile: true, lineOfSight: true,
    distance: 5.8, pos: [18.5, 67, -86.16] };
  const player = { inWorld: true, position: { x: 17.5, y: 69, z: -91.55 }, health: 20, onGround: true,
    timeOfDay: 1445, threats: [attacker] };
  const alley = [-92, -93, -94, -95, -96].map(z => cell(17, 68, z));
  const cells = [...alley, cell(16, 68, -92), cell(15, 69, -92), cell(14, 69, -92), cell(13, 70, -92)];
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [attacker] };
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells };
    assert.equal(name, 'go_to');
    walks.push(args.pos);
    return { arrived: true, position: args.pos };
  };
  const retreat = () => retreatFromNearbyMob(action, player, [[17, 69, -93], [17, 69, -96]], new Set());
  assert.equal(await retreat(), true);
  assert.ok(walks[0][0] < 17 && walks[0][2] === -92, 'Take the west climb instead of running north again');
  cells.length = alley.length;
  assert.equal(await retreat(), true);
  assert.deepEqual(walks[1], [17, 69, -96], 'Keep the only safe retreat if there is no turn');
});

test('sOJj3Q: sidestep a trunk to get farther from a lone pursuer on a narrow bank', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const attacker = { id: 12, type: 'minecraft:pillager', hostile: true,
    distance: 7.6, lineOfSight: true, pos: [-359.71, 63, -382.5] };
  const player = { inWorld: true, position: { x: -352.37, y: 63, z: -384.58 }, health: 13, onGround: true,
    timeOfDay: 800, threats: [attacker] };
  // The trunk and water block the direct retreat. A step south opens the bank to the east.
  const cells = [cell(-353, 62, -385), cell(-352, 62, -385), cell(-352, 63, -385, 'spruce_log'),
    cell(-352, 64, -385, 'spruce_log'), cell(-353, 62, -386, 'water'), cell(-353, 62, -384)];
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [attacker] };
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells };
    assert.equal(name, 'go_to');
    walks.push(args.pos);
    player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
    return { arrived: true, position: args.pos };
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), false, 'No gain beyond the first step');
  cells.push(cell(-352, 62, -384), cell(-351, 62, -384));
  const visited = [];
  for (let i = 0; i < 2; i++) assert.equal(await retreatFromNearbyMob(action, player, visited, new Set()), true);
  assert.deepEqual(walks, [[-353, 63, -384], [-351, 63, -384]]);
});

test('zZt6OW: take a clear gap through the group before resuming the harvest', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const entities = [[-364.42, 63, -366.84], [-372.17, 63, -365.18], [-369.06, 63, -360.03],
    [-367.85, 63, -357.85], [-364.19, 63, -370.85], [-375.01, 63, -365.5], [-371.93, 62.48, -372.95]]
    .map((pos, id) => ({ id, pos, type: 'minecraft:pillager', hostile: true, distance: [3.9, 4.7, 4.7, 6.6, 7.5, 7.7, 9.6][id] }));
  const player = { position: { x: -367.53, y: 63, z: -364.49 }, health: 13.33, onGround: true,
    timeOfDay: 394, threats: entities.slice(0, 6).map(({ id, type, distance }) => ({ id, type, distance, lineOfSight: true })) };
  // Every first step loses clearance. One short step south leaves room to turn east.
  const cells = [cell(-368, 62, -365), ...[-368, -367, -366].map(x => cell(x, 62, -364)),
    ...[-366, -365, -364, -363, -362, -361, -360].map(x => cell(x, 62, -363))];
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities };
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells: args.size[0] >= 17 ? cells : [] };
    if (name === 'get_inventory') return { items: [] };
    assert.equal(name, 'go_to');
    walks.push(args.pos);
    return { arrived: true, position: args.pos };
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.deepEqual(walks, [[-368, 63, -364]]);
  // The escape must open up beyond that first step.
  cells.splice(2);
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), false);
  assert.equal(walks.length, 1);
});

test('UZLpFJ: a surrounded scout can leave through the gap between pillagers', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  // The two walks from the outpost at [4,87,13]. All first steps lose some clearance.
  const cells = [
    ...[86, 86, 86, 86, 86, 86, 85, 85, 84, 84, 84, 83, 83, 83, 82, 82].map((y, i) => cell(i - 1, y, 13)),
    cell(14, 82, 12), cell(14, 83, 11),
  ];
  const entities = [[8.49, 86, 8.49], [6.26, 85, 19.75], [4.5, 87, 6.35],
    [-2.55, 87, 14.5], [14.5, 84.28, 18.68]].map((pos, id) =>
    ({ id, pos, type: 'minecraft:pillager', hostile: true, lineOfSight: true }));
  const player = { position: { x: 4.98, y: 87, z: 13.89 }, health: 16.17, onGround: true, inWorld: true,
    dimension: 'minecraft:overworld', timeOfDay: 500, threats: entities };
  let step;
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_entities') return { entities };
    assert.equal(name, 'go_to');
    step = args.pos;
    return { arrived: true, position: step };
  };
  assert.ok(await stepOut(action, player, [[4, 87, 13]], [-1, 86, 10], 'surface', new Set(),
    undefined, undefined, 90, { avoidNearbyMobs: true, checkDropExit: true, volume: { cells } }));
  assert.deepEqual(step, [14, 83, 13], 'take the open slope east before turning north into more space');
});

test('O0VC9i: a wool scout crosses the clear meadow instead of stopping at its first turn', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const trail = [[-23, 94, -105], [-33, 94, -105], [-34, 94, -105]];
  const meadow = Array.from({ length: 7 }, (_, i) => [cell(-34, 93, -105 - i), cell(-35, 93, -105 - i)]).flat();
  const player = {
    inWorld: true, onGround: true, health: 20, timeOfDay: 3000, dimension: 'minecraft:overworld',
    position: { x: -33.59, y: 94, z: -104.5 }, threats: [],
  };
  const scout = async cells => {
    let step;
    const action = async (name, args) => {
      if (name === 'observe') return player;
      if (name === 'look') return {};
      assert.equal(name, 'go_to');
      step = args.pos;
      return { arrived: true, position: step };
    };
    await stepOut(action, player, trail, undefined, 'grass', new Set(), undefined, undefined, 90, {
      volume: { cells, stats: { unloadedChunks: 0 } }, preferPasture: true, avoidOverheadCover: true,
    });
    return step;
  };
  assert.deepEqual(await scout(meadow), [-35, 94, -111]);
  assert.deepEqual(await scout([...meadow, cell(-34, 95, -106, 'oak_log')]), [-35, 94, -105],
    'Turn first if walking directly across would clip the tree');
});

test('a timber scout crosses clear level sand in one walk (hIKsI8)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [-324, 63, -21];
  const trail = [[-316, 63, -4], [-323, 63, -1], [-324, 63, -1], [-324, 63, -11], start];
  const floor = [];
  for (let x = -335; x <= -312; x++) {
    for (let z = -23; z <= -10; z++) floor.push(cell(x, 62, z, 'sand'));
  }
  const player = {
    inWorld: true, onGround: true, health: 20, timeOfDay: 1204, dimension: 'minecraft:overworld',
    position: { x: -323.499873, y: 63, z: -20.214433 }, threats: [],
  };
  const walk = async cells => {
    let waypoint;
    const action = async (name, args) => {
      if (name === 'look') return {};
      if (name === 'observe') return player;
      assert.equal(name, 'go_to');
      waypoint = args.pos;
      return { arrived: true, position: args.pos };
    };
    assert.ok(await stepOut(action, player, trail, undefined, 'timber', undefined, undefined, undefined, 90, {
      volume: { cells, stats: { unloadedChunks: 0 } },
      avoidOverheadCover: true, preferPasture: true, explorationSector: 1,
    }));
    return waypoint;
  };
  const acrossSand = [-333, 63, -20];
  assert.deepEqual(await walk(floor), acrossSand);
  assert.notDeepEqual(await walk([...floor, cell(-328, 65, -21, 'sandstone')]), acrossSand);
});

test('a treeless starter scout walks to and collects exposed planks on dry footing (9Hp4Mk)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [-258, 68, 160];
  const stance = [-263, 68, 150];
  const plank = [-264, 68, 150];
  const id = 'minecraft:dark_oak_planks';
  const floor = [
    cell(-258, 67, 160, 'red_sand'), cell(-259, 67, 160, 'red_sand'),
    ...[160, 159, 158, 157].map(z => cell(-260, 66, z, 'orange_terracotta')),
    ...[157, 156, 155, 154, 153, 152, 151, 150, 149].map(z => cell(-261, 66, z, 'orange_terracotta')),
    cell(-262, 66, 149, 'orange_terracotta'), cell(-263, 67, 149, 'red_terracotta'),
    cell(-263, 67, 150, 'red_terracotta'), cell(-264, 67, 150, 'red_terracotta'),
  ];
  const moves = [];
  let at = start;
  let aiming = false;
  let broken = false;
  const player = () => ({
    inWorld: true, onGround: true, health: 20, threats: [],
    position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 },
    crosshair: aiming && String(at) === String(stance)
      ? { type: 'block', pos: plank, block: id } : { type: 'miss' },
  });
  const action = async (name, args) => {
    if (name === 'get_blocks') {
      return { cells: [...floor, cell(...plank, 'dark_oak_planks')], stats: { unloadedChunks: 0 } };
    }
    if (name === 'observe') return player();
    if (name === 'look') { aiming = true; return; }
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'break_block') {
      assert.deepEqual(args.pos, plank);
      assert.deepEqual(at, stance);
      broken = true;
      return { broken: true };
    }
    if (name === 'get_entities') {
      assert.ok(broken);
      return { entities: [{ id: 'plank-drop', item: { id }, pos: [-263.5, 68, 150.5] }] };
    }
    assert.equal(name, 'go_to');
    moves.push(args.entityId ?? args.pos);
    if (args.pos) at = args.pos;
    return { arrived: true, position: [at[0] + 0.5, at[1], at[2] + 0.5] };
  };
  const scout = () => stepOut(action, player(), [start], undefined, 'timber', undefined, undefined, undefined, 90,
    { salvagePlanks: true, avoidOverheadCover: true });
  assert.ok(await scout());
  assert.deepEqual(moves, [[-260, 67, 160]]);
  for (let walk = 0; String(at) !== String(stance) && walk < 6; walk++) assert.ok(await scout());
  assert.deepEqual(at, stance);
  assert.ok(await scout());
  assert.equal(moves.at(-1), 'plank-drop');
});

test('a starter scout takes a reachable plank before stepping down beside it (aPgH8j)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const plank = [-59, 75, -71];
  const id = 'minecraft:dark_oak_planks';
  const player = {
    inWorld: true, onGround: true, health: 20,
    position: { x: -55.49836173684933, y: 75, z: -70.41995597803272 },
    threats: [{ type: 'minecraft:zombie', distance: 12.2, lineOfSight: false }],
  };
  const volume = { cells: [
    cell(-56, 74, -71, 'brown_terracotta'),
    cell(-57, 74, -71, 'brown_terracotta'),
    cell(-58, 73, -71, 'brown_terracotta'),
    cell(-59, 73, -71, 'brown_terracotta'),
    cell(...plank, 'dark_oak_planks'),
  ], stats: { unloadedChunks: 0 } };
  const actions = [];
  let crosshair = { type: 'miss' };
  let broken = false;
  const action = async (name, args) => {
    if (name === 'observe') return { ...player, crosshair };
    if (name === 'look' && args.at) crosshair = { type: 'block', pos: args.at, block: id };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'break_block') {
      actions.push(args.pos);
      broken = true;
      return { broken: true };
    }
    if (name === 'get_entities') {
      return { entities: broken ? [{ id: 'plank-drop', item: { id }, pos: [-58.5, 74, -70.5] }] : [] };
    }
    if (name === 'go_to') {
      actions.push(args.entityId ?? args.pos);
      return { arrived: true, position: [-57.5, 74, -70.5] };
    }
  };
  assert.ok(await stepOut(action, player, [], undefined, 'surface',
    undefined, undefined, undefined, 90, { volume, salvagePlanks: true }));
  assert.deepEqual(actions, [plank, 'plank-drop']);
});

test('rO2mL4: take the longer bank over a steeper dead end when both lead downhill', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [33, 98, 74];
  const cliff = Array.from({ length: 6 }, (_, i) => cell(33, 96 - i, 75 + i, 'stone'));
  const bank = Array.from({ length: 10 }, (_, i) => cell(32 - i, i < 4 ? 97 : 96, 74, 'terracotta'));
  const cells = [cell(33, 97, 74, 'stone'), ...cliff, ...bank];
  const scout = terrain => dryWaypoint(terrain, start, [start], undefined, 'downhill',
    new Set(), undefined, undefined, { preferPasture: true, avoidOverheadCover: true });
  assert.deepEqual(scout(cells), [23, 97, 74]);
  assert.deepEqual(scout(cells.slice(0, 7)), [33, 92, 80], 'Keep the only supported descent');
});

test('a downhill timber scout takes the open bank out of a ravine (vkKJV5)', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const floor = [-290, -289, -288, -287, -286];
  const cells = [];
  for (let z = 103; z <= 114; z++) {
    for (const x of floor) cells.push(cell(x, 124, z, 'dirt'));
    for (let rise = 1; rise <= 6; rise++) {
      cells.push(cell(-286 + rise, 124 + rise, z, 'dirt'));
    }
  }
  const start = [-286, 125, 106];
  const visited = [[-288, 125, 96], [-288, 125, 106], start];
  assert.deepEqual(dryWaypoint(cells, start, visited, undefined, 'downhill'), [-282, 129, 106]);
});

test('a downhill timber scout does not favor returning to the ravine floor (vkKJV5)', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [-292, 129, 101];
  const visited = [[-288, 125, 96], [-288, 125, 106], [-286, 125, 106], [-290, 125, 104], start];
  const cells = [];
  for (let z = 101; z <= 110; z++) {
    cells.push(cell(-290, 124, z, 'dirt'), cell(-289, 124, z, 'dirt'), cell(-291, 126, z, 'dirt'));
    cells.push(cell(-292, z < 103 ? 128 : 126, z, 'dirt'));
  }
  for (let rise = 1; rise <= 4; rise++) cells.push(cell(-292 - rise, 126 + rise, 109, 'dirt'));
  const next = dryWaypoint(cells, start, visited, undefined, 'downhill', new Set(), undefined, undefined,
    { allowTwoBlockDrop: true });
  assert.deepEqual(next, [-292, 127, 109]);
});

test('a timber scout walks out on supported red sand (JqtKrY)', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const cells = [cell(0, 64, 0, 'dead_bush')];
  for (let z = 0; z <= 6; z++) {
    cells.push(cell(0, 62, z, 'terracotta'), cell(0, 63, z, 'red_sand'));
    for (let y = 63; y <= 67; y++) {
      cells.push(cell(-1, y, z, 'terracotta'), cell(1, y, z, 'terracotta'));
    }
  }

  const waypoint = dryWaypoint(cells, [0, 64, 0], [], undefined, 'surface',
    undefined, undefined, undefined, { avoidOverheadCover: true });
  assert.deepEqual(waypoint, [0, 64, 6]);
});

test('a wool scout can step down from a mossy cobblestone boulder (82GIBh)', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [-107, 116, 88];
  const landing = [-106, 115, 88];
  const cells = [
    cell(-107, 115, 88, 'mossy_cobblestone'),
    cell(-106, 114, 88, 'mossy_cobblestone'),
    cell(-105, 113, 88, 'grass_block'),
  ];

  assert.deepEqual(dryWaypoint(cells, start, [start], landing, 'surface',
    undefined, undefined, [landing]), landing);
});

test('a desert scout leaves clearance at the cactus beside its turn', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [90, 73, -30];
  const target = [80, 73, -30];
  const terrain = [cell(89, 73, -31, 'cactus')];
  for (let x = 78; x <= 92; x++) {
    for (let z = -34; z <= -27; z++) terrain.push(cell(x, 72, z, 'sand'));
  }
  let route;
  const waypoint = dryWaypoint(terrain, start, [], target, 'surface', new Set(), undefined, [target],
    { plannedRoute: path => { route = path; } });
  assert.ok(waypoint);
  assert.deepEqual(route.at(-1), target);
  assert.ok(route.every(([x, , z]) => Math.abs(x - 89) + Math.abs(z + 31) > 1));
});

test('a wool scout leaves clearance beside surveyed fire (ybCGpa)', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [192, 62, 10];
  const sheep = [225.78, 71, 28.66];
  const flames = [[195, 62, 11], [194, 62, 12], [195, 62, 12], [193, 62, 13], [194, 62, 13]];
  const cells = flames.map(([x, y, z]) => cell(x, y, z, 'fire'));
  for (let x = 190; x <= 195; x++) {
    for (let z = 10; z <= 17; z++) cells.push(cell(x, 61, z));
  }
  for (const smoothFrom of [undefined, [192.606, 10.5]]) {
    let route;
    const waypoint = dryWaypoint(cells, start, [start], sheep, 'surface', new Set(), undefined, undefined, {
      smoothFrom,
      plannedRoute: path => { route = path; },
    });

    assert.deepEqual(waypoint, smoothFrom ? [191, 62, 12] : [192, 62, 12]);
    assert.ok(route.some(([x, , z]) => x < start[0] && z >= 13));
    assert.ok(route.every(([x, , z]) => flames.every(([fx, , fz]) => Math.abs(x - fx) + Math.abs(z - fz) > 1)));
  }
});

test('a wool scout keeps the hillside lava flow clear of its descent (Z9Fg4t)', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 91, -15];
  const target = [6, 91, -15];
  const terrain = [cell(2, 91, -16, 'lava'), cell(3, 92, -16, 'lava')];
  for (let x = 0; x <= 6; x++) {
    for (let z = -15; z <= -12; z++) terrain.push(cell(x, 90, z));
  }

  let route;
  const next = dryWaypoint(terrain, start, [], target, 'surface', new Set(), undefined, [target],
    { plannedRoute: path => { route = path; } });

  assert.ok(next);
  assert.deepEqual(route.at(-1), target);
  assert.ok(route.every(([x, , z]) => z !== -15 || (x !== 2 && x !== 3)),
    'Leave a dry column beside the flow at both feet and head height');
});

test('a walk past lava stops at the first height change for a fresh survey (EmdTmu)', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [7, 89, -11];
  const target = [7, 89, -16];
  const terrain = [cell(6, 90, -15, 'lava'), cell(7, 88, -11)];
  terrain.push(cell(7, 88, -12), cell(7, 87, -13), cell(7, 87, -14),
    cell(7, 87, -15), cell(7, 88, -16));

  let route;
  const next = dryWaypoint(terrain, start, [], target, 'surface', new Set(), undefined, [target],
    { plannedRoute: path => { route = path; } });

  assert.deepEqual(route?.at(-1), target);
  assert.deepEqual(next, [7, 89, -12]);
});

test('buGo61: repeating a walk back and forth stalls the approach before eight observations', async () => {
  const { scoutApproachStalled } = await import('./expedition-home.mjs');
  const tree = [-20, 103, -33];
  const west = [-20, 63, -4];
  const east = [-19, 63, -4];
  const player = { x: -19.5, y: 63, z: -3.5 };
  const stalled = trail => scoutApproachStalled(trail, tree, player);
  assert.equal(stalled([east, west, east]), false, 'one reversal can open a detour');
  assert.equal(stalled([east, west, east, west]), true, 'same step for a second time');
  assert.equal(stalled([east, west, east, [-20, 64, -4]]), false, 'a step up reaches new ground');
  assert.equal(stalled([west, west, west, west]), false, 'waiting in place is not a walk');
});

test('a timber scout keeps a visible trunk while its short bank steps get closer', async () => {
  const { scoutApproachStalled } = await import('./expedition-home.mjs');
  const trunk = [79, 64, -83];
  const bank = [[38, 63, -80], [38, 63, -81], [39, 63, -81], [39, 63, -82],
    [40, 63, -83], [41, 63, -83], [41, 63, -84], [41, 63, -85]];
  const end = { x: 41.502, y: 63, z: -84.426 };
  assert.equal(scoutApproachStalled(bank, trunk, end), false);
  assert.equal(scoutApproachStalled(Array(8).fill(bank.at(-1)), trunk, end), true);
  assert.equal(scoutApproachStalled(bank.slice(1), trunk, end), false);
});

test('a timber scout counts climbing toward an uphill trunk as progress (i564jx)', async () => {
  const { scoutApproachStalled } = await import('./expedition-home.mjs');
  const trunk = [-42, 111, -2];
  const shelf = [[0, 102, 0], [1, 102, 0], [1, 100, 2], [-2, 97, 2],
    [1, 100, 2], [1, 101, 1], [0, 101, 1], [0, 103, -1]];
  const end = { x: 0.499581927342575, y: 103, z: -0.35412834008352106 };
  assert.equal(scoutApproachStalled(shelf, trunk, end), false);
  assert.equal(scoutApproachStalled(Array(8).fill(shelf.at(-1)), trunk, end), true);
  assert.equal(scoutApproachStalled(shelf, [-42, 102, -2], end), true);
});

test('a firing route approaches its target without stepping back into a known breath cloud', async () => {
  const { dryWaypoint, hazardClearance } = await import('./expedition-navigation.mjs');
  const start = [0, 60, 0];
  const target = [8, 60, 0];
  const cloud = { pos: [4.5, 60, 0.5], radius: 1.5 };
  const floor = [];
  for (let x = 0; x <= 8; x++) {
    for (let z = -4; z <= 4; z++) floor.push(cell(x, 59, z, 'end_stone'));
  }
  let route;
  assert.ok(dryWaypoint(floor, start, [], target, 'surface', new Set(), [cloud], [target], {
    hazardsUseBlockCenters: true,
    stayOutsideHazards: true,
    plannedRoute: path => { route = path; },
  }));
  assert.deepEqual(route.at(-1), target);
  assert.ok(route.some(([, , z]) => Math.abs(z) >= 3));
  assert.ok(route.every(([x, y, z]) => hazardClearance(cloud, [x + 0.5, y, z + 0.5]) >= 0));
});

test('a quarry route recognizes the placed cobbled deepslate stair above a cavern', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [448, -37, -287];
  const landing = [448, -38, -286];
  const floor = [cell(448, -38, -287, 'deepslate'), cell(448, -39, -286, 'cobbled_deepslate')];
  const route = cells => dryWaypoint(cells, start, [], landing, 'downhill', new Set(), undefined, [landing]);
  assert.deepEqual(route(floor), landing);
  assert.equal(route([...floor, cell(...landing, 'water')]), null);
});

test('AqsqCM can walk on solid trial chamber masonry where a stronghold breaks into the room', async () => {
  const { dryWaypoint, hasDrySupport } = await import('./expedition-navigation.mjs');
  const here = [1110, -29, -1043];
  const next = [1111, -29, -1043];
  const path = (floor, ...extra) => dryWaypoint([
    cell(1110, -30, -1043, 'waxed_copper_block'), cell(1111, -30, -1043, floor), ...extra,
  ], here, [], next, 'surface', new Set(), undefined, [next]);
  for (const floor of ['waxed_oxidized_copper', 'waxed_oxidized_cut_copper', 'cut_copper',
    'waxed_copper_block', 'weathered_copper', 'waxed_exposed_chiseled_copper', 'tuff_bricks',
    'chiseled_tuff_bricks', 'chiseled_tuff', 'polished_tuff']) {
    assert.deepEqual(path(floor), next, floor);
  }
  for (const floor of ['waxed_copper_grate', 'waxed_oxidized_cut_copper_slab', 'tuff_wall',
    'copper_trapdoor', 'copper_bulb', 'trial_spawner', 'vault']) {
    assert.equal(hasDrySupport('minecraft:' + floor), false, floor);
  }
  assert.equal(path('waxed_oxidized_copper', cell(...next, 'water')), null);
  assert.equal(path('tuff_bricks', cell(...next, 'lava')), null);
});

test('ClT6Wh can walk across a solid dripstone shelf but keeps clear of spikes', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 89, 0];
  const next = [0, 90, -1];
  const route = (floor, ...extra) => dryWaypoint([
    cell(0, 88, 0, 'dripstone_block'), cell(0, 89, -1, floor), ...extra,
  ], start, [], next, 'surface', new Set(), undefined, [next]);
  assert.deepEqual(route('dripstone_block'), next);
  assert.equal(route('pointed_dripstone'), null);
  assert.equal(route('dripstone_block', cell(...next, 'pointed_dripstone')), null);
  assert.equal(route('dripstone_block', cell(...next, 'water')), null);
});

test('a dry bastion route recognizes full blackstone floor blocks', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [5, 56, -5];
  const landing = [6, 55, -5];
  const route = block => dryWaypoint([cell(5, 55, -5, 'netherrack'), cell(6, 54, -5, block)],
    start, [], landing, 'downhill', new Set(), undefined, [landing]);
  for (const block of ['polished_blackstone_bricks', 'cracked_polished_blackstone_bricks',
    'polished_blackstone', 'chiseled_polished_blackstone', 'gilded_blackstone']) {
    assert.deepEqual(route(block), landing, block);
  }
  assert.equal(route('polished_blackstone_brick_wall'), null);
  assert.equal(route('lava'), null);
});

test('a portal scout with Mushroom prefers the inland fork before descending toward water', async () => {
  const { configureExploration, dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 66, 0];
  const floor = Array.from({ length: 12 }, (_, index) => cell(index - 4, 65, 0));
  const water = Array.from({ length: 6 }, (_, index) => cell(index + 3, 62, 1, 'water'));
  const find = cells => dryWaypoint(cells, start, [start], undefined, 'surface', new Set(), undefined, undefined, {
    stayNear: { pos: [0.5, 66, 0.5], distance: 10 }, preferInland: true,
  });
  configureExploration(null);
  assert.deepEqual(find(floor), [7, 66, 0], 'An observed dry route can still use the longer fork');
  assert.deepEqual(find([...floor, ...water]), [-4, 66, 0], 'Avoid the shoulder above the observed shoreline');
});

test('deep aquifer samples do not turn a dry portal route inland', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 64, 0];
  const floor = Array.from({ length: 12 }, (_, index) => cell(index - 5, 63, 0));
  const ahead = Array.from({ length: 6 }, (_, index) => [1 + index, 63, 1]);
  const route = waterHorizon => dryWaypoint(floor, start, [start], undefined, 'surface',
    new Set(), undefined, undefined, { preferInland: true, waterHorizon });
  assert.deepEqual(route(), [6, 64, 0]);
  assert.deepEqual(route(ahead), [-5, 64, 0]);
  assert.deepEqual(route(ahead.map(([x, , z]) => [x, 34, z])), [6, 64, 0]);
});

test('an outward portal survey holds its sector across repeated path calculations', async () => {
  const { configureExploration, dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 64, 0];
  const floor = [];
  for (let offset = -10; offset <= 10; offset++) {
    floor.push(cell(offset, 63, 0), cell(0, 63, offset));
  }
  const route = explorationSector => dryWaypoint(floor, start, [start], undefined, 'surface',
    new Set(), undefined, undefined, { explorationSector });
  try {
    configureExploration({ seed: '2797461263257254930' });
    const initial = route(0);
    for (let call = 0; call < 75; call++) assert.deepEqual(route(0), initial);
    assert.notDeepEqual(route(1), initial, 'The next sector should steer toward fresh ground after a stall');
  } finally {
    configureExploration(null);
  }
});

test('a trapped scout can use a solid snow step and clear the next snowy ledge (3oDHVR)', async () => {
  const { scoutingStairExit } = await import('./expedition-navigation.mjs');
  const start = [-4, 129, 10];
  const slope = [
    cell(-4, 128, 10, 'snow_block'), cell(-4, 129, 10, 'snow'),
    cell(-5, 129, 10, 'snow_block'), cell(-5, 130, 10, 'snow'),
    cell(-5, 130, 9, 'dirt'), cell(-5, 131, 9, 'snow_block'), cell(-5, 132, 9, 'snow'),
    ...Array.from({ length: 7 }, (_, i) => cell(-6 - i, 131, 9, 'snow_block')),
  ];
  const exit = cells => scoutingStairExit(cells, start, new Set(), undefined,
    { onlyIfTrapped: true, allowHandRock: true });
  assert.deepEqual(exit(slope)?.map(step => step.landing), [[-5, 130, 10], [-5, 131, 9]]);
  for (const index of [2, 5]) {
    const powder = slope.map((block, i) => i === index ? { ...block, b: 'minecraft:powder_snow' } : block);
    assert.equal(exit(powder), undefined);
  }
});

test('a blocked portal scout picks the stair that connects the ledge to open ground', async () => {
  const { scoutingStairExit } = await import('./expedition-navigation.mjs');
  const start = [0, 64, 0];
  const ground = [
    cell(0, 63, 0),
    ...[64, 65, 66].map(y => cell(1, y, 0, 'dirt')),
    ...[65, 66, 67].map(y => cell(2, y, 0, 'stone')),
    ...Array.from({ length: 7 }, (_, i) => cell(i + 3, 66, 0)),
    ...[64, 65].map(y => cell(-1, y, 0, 'stone')),
  ];
  const next = scoutingStairExit(ground, start, new Set(), start);
  assert.deepEqual(next?.map(step => step.landing), [[1, 65, 0], [2, 66, 0]]);
  assert.equal(scoutingStairExit(ground, start, new Set(['1,65,0']), start), undefined);
  assert.equal(scoutingStairExit([...ground, cell(1, 67, 0, 'lava')], start, new Set(), start), undefined);
});

test('n36L2I: use carried dirt to reach a supported shelf before retracing the bank', () =>
  checkBankClimb([[-67, 71, -24]], [cell(-68, 70, -24), cell(-67, 70, -24)]));

test('J8zW0P: build up from below when the only uphill step just led back here', () =>
  checkBankClimb([[-69, 72, -24], [-68, 73, -24]], [cell(-68, 72, -24)]));

test('mEXjGQ: finish a climb with sand only on a supported bank', () =>
  checkBankClimb([[-67, 71, -24]], [cell(-68, 70, -24), cell(-67, 70, -24), cell(-69, 70, -24, 'stone')],
    ['dirt', 'red_sand', 'red_sand', 'sand']));

async function checkBankClimb(trail, bank, blocks = Array(4).fill('dirt')) {
  const { stepOut } = await import('./expedition-home.mjs');
  const { scoutingPillarExit } = await import('./expedition-navigation.mjs');
  const start = [-69, 72, -24];
  let position = start;
  const cells = [cell(-69, 71, -24, 'red_sand'), ...bank,
    ...[72, 73, 74, 75].map(y => cell(-69, y, -25, 'orange_terracotta')),
    cell(-69, 76, -25, 'red_sand'), cell(-69, 76, -26), cell(-69, 76, -27)];
  const volume = { origin: [-76, 70, -31], size: [15, 17, 15], cells };
  const route = extra => scoutingPillarExit({ ...volume, cells: [...cells, ...extra] }, start, 4);
  assert.equal(route([cell(-70, 74, -24, 'gravel')]), undefined, 'no support below loose gravel');
  assert.equal(route([cell(-69, 76, -24, 'sand')]), undefined, 'no falling block overhead');
  assert.equal(route([cell(-70, 73, -24, 'water')]), undefined);
  const loose = scoutingPillarExit(volume, start, 0, 4);
  if (bank.some(block => block.x === -69)) assert.equal(loose?.top, 76);
  else assert.equal(loose, undefined, 'the survey does not show what supports the sand');
  let aimed, held;
  const placed = [];
  const observe = () => ({ inWorld: true, onGround: true, health: 20, threats: [],
    position: { x: position[0] + 0.5, y: position[1], z: position[2] + 0.5 },
    crosshair: aimed && { type: 'block', pos: aimed, block: 'minecraft:orange_terracotta' } });
  const action = async (name, args) => {
    const rest = blocks.slice(placed.length);
    const slots = [...new Set(rest)].map((block, slot) =>
      ({ id: 'minecraft:' + block, count: rest.filter(b => b === block).length, slot }));
    switch (name) {
      case 'observe': return observe();
      case 'get_blocks': return volume;
      case 'look': aimed = args.at; return {};
      case 'get_inventory': return { slots };
      case 'select_slot': held = slots[args.slot]; return { mainHand: held };
      case 'place_block':
        assert.deepEqual(args.pos, position);
        assert.equal(held.id, 'minecraft:' + blocks[placed.length]);
        cells.push(cell(...position, blocks[placed.length]));
        placed.push(position);
        position = [-69, position[1] + 1, -24];
        return { placed: true };
      case 'go_to': position = args.pos; return { arrived: true, position };
      default: assert.fail(name);
    }
  };
  await stepOut(action, observe(), [...trail, start], [-52, 104, -38], 'elevation', new Set(),
    undefined, undefined, 90, { volume, rejectedClimbs: new Set() });
  assert.deepEqual(position, [-69, 77, -25]);
  assert.equal(placed.length, 4);
}

test('tosm09: climb with carried dirt before cutting rock by hand only with a safe way off', async () => {
  const { scoutingPillarExit } = await import('./expedition-navigation.mjs');
  // A seven-block stone face, one soft overhang and a shelf leading farther uphill.
  const base = cell(18, 87, 9, 'stone');
  const lip = cell(18, 91, 9);
  const cliff = Array.from({ length: 8 }, (_, step) => cell(18, 88 + step, 8, 'stone'));
  const path = [cell(18, 95, 7), cell(18, 96, 6), cell(18, 96, 5)];
  const plan = (cells, dirt = 7, options = {}) => scoutingPillarExit({
    origin: [11, 86, 2], size: [15, 17, 15], cells: [base, ...cliff, ...cells], ...options,
  }, [18, 88, 9], dirt);
  assert.deepEqual(plan([lip, ...path]), { top: 95, landing: [18, 96, 8], clear: lip });
  assert.equal(plan(path).top, 95);
  assert.equal(plan([lip, ...path], 6), undefined, 'not enough dirt');
  assert.equal(plan([lip]), undefined, 'isolated ledge');
  assert.equal(plan([cell(18, 91, 9, 'stone'), ...path]), undefined, 'hard ceiling');
  assert.equal(plan([lip, cell(18, 92, 9, 'gravel'), ...path]), undefined, 'falling block');
  assert.equal(plan([lip, cell(19, 91, 9, 'water'), ...path]), undefined, 'water behind the cut');
  assert.equal(plan([lip, cell(18, 97, 8, 'stone'), ...path]), undefined, 'blocked headroom');
  assert.equal(plan(path, 7, { stats: { unloadedChunks: 1 } }), undefined);
  assert.equal(plan(path, 7, { size: [15, 10, 15] }), undefined, 'cannot see the top');
});

test('YAGtOp: six carried blocks reach a shelf one soft step below the hillside path', async () => {
  const { scoutingPillarExit } = await import('./expedition-navigation.mjs');
  const lip = cell(16, 88, 4);
  const shelf = [cell(16, 79, 2), cell(16, 86, 3), cell(16, 87, 4)];
  const hill = [5, 6, 7, 8].map(z => cell(16, 88, z));
  const plan = (extra, dirt = 6) => scoutingPillarExit({
    origin: [9, 78, -5], size: [15, 17, 15], cells: [...shelf, ...extra],
  }, [16, 80, 2], dirt);
  assert.deepEqual(plan([lip, ...hill]),
    { top: 86, landing: [16, 87, 3], clear: undefined, step: [16, 88, 4], cut: lip });
  assert.equal(plan([lip, ...hill], 5), undefined);
  assert.equal(plan([lip]), undefined, 'the next step still needs a path onward');
  assert.equal(plan([cell(16, 88, 4, 'stone'), ...hill]), undefined);
  assert.equal(plan([lip, cell(15, 88, 4, 'lava'), ...hill]), undefined);
  assert.equal(plan([lip, cell(16, 89, 4, 'gravel'), ...hill]), undefined);
  assert.equal(plan(hill).step, undefined, 'already walkable');
});

test('tosm09, YAGtOp: stack, step onto the shelf and recheck safety before cutting the next foothold', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  for (const scenario of ['open', 'during climb', 'one soft step', 'on shelf', 'changed block']) {
    const soft = !['open', 'during climb'].includes(scenario);
    const start = [0, 62, 0];
    let position = start;
    const cells = [cell(0, 61, 0), cell(2, 63, 0), ...[62, 63, 64].map(y => cell(1, y, 0, 'stone')),
      ...[2, 3, 4, 5, 6, 7].map(x => cell(x, 64, 0))];
    // The route west needs a long stone cut. The shelf east only needs one grass block cleared.
    const lip = cell(2, 66, 0);
    if (soft) {
      cells.push(lip, cell(2, 65, 0), ...[3, 4, 5, 6, 7].flatMap(x => [cell(x, 65, 0), cell(x, 66, 0)]),
        ...[62, 63, 64, 65].map(y => cell(-1, y, 0, 'stone')), cell(-2, 63, 0),
        ...[2, 3, 4, 5, 6, 7].map(x => cell(-x, 64, 0)));
    }
    const placed = [];
    const cuts = [];
    let aimed;
    const state = () => ({ inWorld: true, onGround: true, health: 20,
      position: { x: position[0] + 0.5, y: position[1], z: position[2] + 0.5 },
      crosshair: aimed && { pos: aimed, block: scenario === 'changed block' ? 'minecraft:stone' : lip.b },
      threats: (scenario === 'during climb' && placed.length || scenario === 'on shelf' && position[0] === 1)
        ? [{ distance: 4 }] : [] });
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return state();
        case 'get_inventory': return { slots: [{ id: 'minecraft:dirt', slot: 0, count: 2 - placed.length }] };
        case 'select_slot': return { mainHand: { id: 'minecraft:dirt' } };
        case 'get_blocks': return { cells, size: args.size,
          origin: args.center.map((v, i) => v - Math.floor(args.size[i] / 2)) };
        case 'place_block':
          assert.deepEqual(args.pos, position);
          placed.push(args.pos);
          cells.push(cell(...position, 'dirt'));
          position = [0, position[1] + 1, 0];
          return { placed: true };
        case 'look': aimed = args.at; return {};
        case 'break_block':
          assert.deepEqual(position, [1, 65, 0]);
          cuts.push(args.pos);
          cells.splice(cells.indexOf(lip), 1);
          return { broken: true };
        case 'go_to': position = args.pos; return { arrived: true, position };
        default: assert.fail(name);
      }
    };
    await stepOut(action, state(), [start, start, start], undefined, 'timber', new Set(),
      undefined, undefined, 90, { rejectedClimbs: new Set() });
    assert.equal(placed.length, scenario === 'during climb' ? 1 : 2);
    assert.deepEqual(cuts, scenario === 'one soft step' ? [[2, 66, 0]] : []);
    assert.deepEqual(position, scenario === 'during climb' ? [0, 63, 0] : cuts.length ? [2, 66, 0] : [1, 65, 0]);
  }
});

test('a deeper scouting ledge can use a verified five-step route to the surface', async () => {
  const { scoutingStairExit } = await import('./expedition-navigation.mjs');
  const start = [0, 64, 0];
  const floor = [cell(0, 63, 0)];
  for (let x = 1; x <= 5; x++) {
    for (let dy = -1; dy <= 1; dy++) floor.push(cell(x, 64 + x + dy, 0, 'stone'));
  }
  for (let x = 6; x <= 10; x++) floor.push(cell(x, 68, 0));
  assert.deepEqual(scoutingStairExit(floor, start, new Set(), start)?.map(step => step.landing),
    [[1, 65, 0], [2, 66, 0], [3, 67, 0], [4, 68, 0], [5, 69, 0]]);
});

test('nyYWdZ: shave the loose top off a two-block step without undercutting a stack', async () => {
  const { uphillScoutingStep } = await import('./expedition-navigation.mjs');
  const start = [-44, 67, -12];
  const next = [-44, 68, -13];
  const footing = [cell(-44, 66, -12, 'red_sand'), cell(-44, 67, -13, 'orange_terracotta')];
  const stair = (cells, options) => uphillScoutingStep(cells, start, [-52, 104, -38], new Set(), options);
  for (const surface of ['red_sand', 'sand', 'gravel']) {
    const bank = [...footing, cell(...next, surface)];
    assert.deepEqual(stair(bank), { landing: next, clear: [next] });
    assert.equal(stair(bank.slice(2)), null, 'no support');
    assert.equal(stair(bank, { protectedGround: new Set([String(next)]) }), null);
    assert.equal(stair([...bank, cell(-44, 69, -13, surface)]), null, 'stacked');
    assert.equal(stair([...bank, cell(-44, 69, -13, 'stone')]), null, 'no open headroom');
    assert.equal(stair([...bank, cell(-43, 68, -13, 'water')]), null, 'flooding');
    assert.equal(stair([...bank, cell(-43, 68, -13, 'gravel')]), null, 'unsupported neighbor');
  }
});

test('a scout can cut the pit wall beside supported sand, never under it (ksZ1it)', async () => {
  const { scoutingStairExit } = await import('./expedition-navigation.mjs');
  const start = [0, 64, 0];
  const wall = [cell(0, 63, 0, 'stone')];
  for (const z of [0, 1]) {
    for (let y = 63; y <= 67; y++) wall.push(cell(1, y, z, 'stone'));
    for (let x = 2; x <= 8; x++) {
      wall.push(cell(x, 62, z, 'sandstone'));
      for (let y = 63; y <= 65; y++) wall.push(cell(x, y, z, 'sand'));
    }
  }
  const exit = cells => scoutingStairExit(cells, start, new Set(), undefined,
    { onlyIfTrapped: true, allowHandRock: true });
  const stairs = exit(wall);
  assert.deepEqual(stairs?.map(step => step.landing), [[1, 65, 0], [1, 66, 1]]);
  assert.ok(stairs.every(step => step.clear.every(([x]) => x === 1)));
  assert.equal(exit(wall.filter(({ x, y }) => x !== 2 || y !== 62)), undefined);
  assert.equal(exit([...wall, cell(1, 68, 0, 'sand')]), undefined);
  for (const hazard of ['water', 'lava', 'powder_snow']) {
    assert.equal(exit([...wall, cell(1, 65, -1, hazard)]), undefined);
  }
});

for (const searchedSpur of [false, true]) test(searchedSpur
  ? 'a timber scout cuts an exit when the only walk leads to searched ground'
  : 'a timber scout revisiting the stone pit cuts steps to reachable ground', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [63, 62, -64];
  let position = start;
  let aim;
  let cells = [];
  for (const z of [-64, -63]) {
    for (const x of [63, 64, 65]) cells.push(cell(x, 61, z, 'stone'));
    for (let y = 61; y <= 65; y++) cells.push(cell(62, y, z, 'stone'));
    cells.push(cell(61, 64, z, 'snow_block'), cell(60, 64, z));
    for (let x = 55; x <= 59; x++) cells.push(cell(x, 63, z));
  }
  const cuts = [];
  const state = () => ({ inWorld: true, onGround: true, health: 20,
    position: { x: position[0] + 0.5, y: position[1], z: position[2] + 0.5 },
    crosshair: aim && { pos: aim, block: 'minecraft:stone' } });
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'observe': return state();
      case 'get_inventory': return { slots: [] };
      case 'look': aim = args.at; return {};
      case 'break_block':
        assert.ok(args.maxTicks >= 150, 'allow time to break stone by hand');
        cuts.push(args.pos);
        cells = cells.filter(({ x, y, z }) => String([x, y, z]) !== String(args.pos));
        return { broken: true };
      case 'go_to': position = args.pos; return { arrived: true, position };
      default: assert.fail(name);
    }
  };
  const visited = [];
  if (searchedSpur) {
    for (let x = 66; x <= 70; x++) {
      cells.push(cell(x, 61, -64, 'stone'), cell(x, 61, -63, 'stone'));
      visited.push([x, 62, -64]);
    }
  }
  visited.push(start, [64, 62, -64], start, [63, 62, -63], start);
  await stepOut(action, state(), visited, undefined, 'timber', new Set(), undefined, undefined, 90,
    { rejectedClimbs: new Set() });
  assert.deepEqual(position, [62, 64, -63], 'climb both steps in the west wall');
  assert.ok(cuts.length > 0);
});

const timberCanopyExits = [
  ['climbs through a canopy to a checked three-block drop', 3, 20, 'grass_block', true],
  ['uses the existing four-block descent at full health (Q6hTl8)', 4, 20, 'grass_block', true],
  ['skips a four-block drop when hurt', 4, 16, 'grass_block', false],
  ['skips a canopy exit over water', 3, 20, 'water', false],
  ['cuts steps into leaves when there is a dry way down (gv68pq)', 3, 20, 'grass_block', true, 'mangrove_leaves'],
  ['does not climb the leaves above an unsafe landing (gv68pq)', 3, 20, 'water', false, 'mangrove_leaves'],
];

for (const [name, drop, health, landingBlock, escapes, wall = 'stone'] of timberCanopyExits) test(`a timber scout ${name}`, async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [0, 64, 0];
  const landingY = 67 - drop;
  let position = start;
  let aim;
  let cells = [];
  for (let z = 0; z <= 2; z++) {
    cells.push(cell(0, 63, z, 'stone'));
    for (let y = 63; y <= 67; y++) cells.push(cell(1, y, z, y < 66 ? 'stone' : wall));
  }
  for (let x = 2; x <= 7; x++) {
    cells.push(cell(x, 66, 2, 'oak_leaves'), cell(x, landingY - 1, 2, landingBlock));
  }
  const cuts = [];
  const state = () => ({
    inWorld: true, onGround: true, health,
    position: { x: position[0] + 0.5, y: position[1], z: position[2] + 0.5 },
    crosshair: aim && { pos: aim, block: cells.find(c => String([c.x, c.y, c.z]) === String(aim))?.b },
  });
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'observe': return state();
      case 'get_inventory': return { slots: [] };
      case 'look': aim = args.at; return {};
      case 'break_block':
        cuts.push(args.pos);
        cells = cells.filter(({ x, y, z }) => String([x, y, z]) !== String(args.pos));
        if (String(args.pos) === String([position[0], position[1] - 1, position[2]])) position = [position[0], landingY, 2];
        return { broken: true };
      case 'go_to': position = args.pos; return { arrived: true, position };
      default: assert.fail(name);
    }
  };
  const visited = [start, [0, 64, 1], start, [0, 64, 2], start];
  assert.equal(await stepOut(action, state(), visited, undefined, 'timber', new Set(), undefined, undefined, 90,
    { rejectedClimbs: new Set() }), true);
  if (escapes) assert.deepEqual(position, [6, landingY, 2]);
  else {
    assert.equal(position[0], 0);
    assert.deepEqual(cuts, []);
  }
});

test('KLJ7bi: finish the open climb out of a scouting loop before chasing the flock again', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const path = [[22, 58, 11], [23, 59, 11], [24, 60, 11], [25, 61, 11], [26, 62, 11],
    [27, 63, 11], [27, 64, 12], [27, 64, 13], [28, 64, 13], [29, 63, 13]];
  const terrain = path.map(([x, y, z]) => cell(x, y - 1, z));
  let here = path[0];
  let surveyed = false;
  const walks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        assert.ok(!surveyed || here[0] >= 28, 'The dry exit was abandoned halfway up the bank');
        return { slots: here[0] >= 28 ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, gameTime: 1000,
        position: { x: here[0] + 0.5, y: here[1], z: here[2] + 0.5 } };
      case 'get_entities': return { entities: [] };
      case 'get_blocks':
        surveyed ||= args.size[0] === 27;
        return { cells: terrain, stats: { unloadedChunks: 0 } };
      case 'look': return {};
      case 'go_to':
        walks.push(args.pos);
        here = args.pos;
        return { arrived: true, position: here };
      default: assert.fail(name);
    }
  };
  const history = [0, 1, 2, 3, 2, 1, 0, 1].map(i => path[i]);
  assert.equal(await gatherWool(action, async () => false, undefined, undefined, undefined, history), 'white');
  assert.equal(surveyed, true);
  assert.deepEqual(walks.at(-1), [28, 64, 13]);
});

test('a ravine scout cuts a way out when the walkable route stays on searched ground (K1JYcG)', async () => {
  const { scoutingStairExit } = await import('./expedition-navigation.mjs');
  const start = [1, 58, -84];
  const ravine = [[1, 57, -85], [1, 57, -86], [2, 58, -86], [2, 58, -87],
    [2, 57, -88], [2, 57, -89], [2, 57, -90]];
  const stairs = [[2, 59, -84], [3, 60, -84], [3, 61, -85]];
  const newGround = [[4, 62, -85], [5, 62, -85], [6, 63, -85], [6, 62, -84], [7, 62, -84]];
  const cells = [start, ...ravine, ...stairs, ...newGround].map(([x, y, z]) => cell(x, y - 1, z));
  cells.push(...stairs.map(pos => cell(...pos)), cell(3, 61, -84, 'dirt'), cell(3, 62, -84));

  assert.equal(scoutingStairExit(cells, start, new Set(), undefined, { onlyIfTrapped: true }), undefined);
  const exit = scoutingStairExit(cells, start, new Set(), undefined,
    { onlyIfTrapped: true, searched: [...ravine, [2, 60, -84], [2, 59, -85]] });
  assert.deepEqual(exit?.map(step => step.landing), stairs);
});

test('the wool scout cuts a surveyed exit when it keeps circling on an isolated ledge', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const start = [0, 64, 0];
  const top = [2, 66, 0];
  let blocks = [
    cell(0, 63, 0), cell(0, 63, 1),
    ...[64, 65, 66].map(y => cell(1, y, 0, 'dirt')),
    ...[65, 66, 67].map(y => cell(2, y, 0, 'dirt')),
    ...Array.from({ length: 7 }, (_, index) => cell(index + 3, 66, 0)),
  ];
  let position = start;
  let aimedAt;
  let walks = 0;
  const cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: String(position) === String(top)
        ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe': return {
        inWorld: true, onGround: true, health: 20, food: 20, dimension: 'minecraft:overworld', gameTime: 1000,
        position: { x: position[0] + 0.5, y: position[1], z: position[2] + 0.5 },
        crosshair: aimedAt && { pos: aimedAt, block: 'minecraft:dirt' },
      };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells: blocks, stats: { unloadedChunks: 0 } };
      case 'look': aimedAt = args.at; return {};
      case 'break_block':
        cuts.push(args.pos);
        blocks = blocks.filter(({ x, y, z }) => String([x, y, z]) !== String(args.pos));
        return { broken: true };
      case 'go_to':
        assert.ok(++walks < 26, 'The scout never escaped the two landing tiles');
        position = args.pos;
        return { arrived: true, position };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, async () => false), 'white');
  assert.deepEqual(cuts, [[1, 65, 0], [1, 66, 0], [2, 66, 0], [2, 67, 0]]);
});

test('the wool scout cuts a snow-covered step back to dry ground on 09EZBf', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const start = [91, 81, 142];
  const stair = [91, 82, 141];
  const snow = [91, 83, 141];
  const exit = [[92, 81, 141], [93, 81, 141], [94, 82, 141], [95, 82, 141], [96, 83, 141], [97, 83, 141]];
  let blocks = [cell(91, 80, 142), cell(...start, 'snow'), cell(91, 81, 141, 'dirt'),
    cell(...stair), cell(...snow, 'snow'), ...exit.map(([x, y, z]) => cell(x, y - 1, z))];
  let position = start;
  let aimedAt;
  const cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: String(position) === String(exit.at(-1))
        ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe': {
        const hit = blocks.find(({ x, y, z }) => String([x, y, z]) === String(aimedAt));
        return { inWorld: true, onGround: true, health: 20, food: 6, dimension: 'minecraft:overworld',
          gameTime: 9354, timeOfDay: 9354,
          position: { x: position[0] + 0.35, y: position[1], z: position[2] + 0.82 },
          crosshair: hit ? { pos: aimedAt, block: hit.b } : { type: 'miss' } };
      }
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells: blocks, stats: { unloadedChunks: 0 } };
      case 'look': aimedAt = args.at; return {};
      case 'break_block':
        assert.deepEqual(args.pos, stair);
        cuts.push(args.pos);
        // Removing the support also removes the snow above it.
        blocks = blocks.filter(({ x, y, z }) => ![stair, snow].some(pos => String([x, y, z]) === String(pos)));
        return { broken: true };
      case 'go_to':
        assert.equal(cuts.length, 1);
        assert.ok([stair, ...exit].some(pos => String(pos) === String(args.pos)));
        position = args.pos;
        return { arrived: true, position };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, async () => false), 'white');
  assert.deepEqual(cuts, [stair]);
});

test('the wool scout clears the leaf blocking a surveyed climb out of zPG1IK', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const west = [3, 77, 13];
  const east = [4, 77, 13];
  const rim = [5, 80, 15];
  let cells = [cell(3, 76, 13, 'stone'), cell(4, 76, 13, 'stone'),
    ...[77, 78, 79].map(y => cell(5, y, 13, 'dirt')),
    cell(5, 78, 14, 'dirt'), cell(5, 79, 14), cell(...rim, 'oak_leaves'),
    ...[[5, 15], [5, 16], [6, 16], [6, 17], [7, 17], [7, 18], [8, 18]].map(([x, z]) => cell(x, 79, z))];
  let position = [4.25, 77, 13.5];
  let aim;
  const cuts = [];
  const state = () => ({ inWorld: true, onGround: true, health: 19.33, food: 20,
    position: { x: position[0], y: position[1], z: position[2] },
    crosshair: aim && { pos: aim, block: cells.find(({ x, y, z }) => String([x, y, z]) === String(aim))?.b } });
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [] };
      case 'observe': return state();
      case 'look': aim = args.at; return {};
      case 'break_block':
        cuts.push(args.pos);
        cells = cells.filter(({ x, y, z }) => String([x, y, z]) !== String(args.pos));
        return { broken: true };
      case 'go_to':
        position = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
        return { arrived: true, position, player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  await stepOut(action, state(), [west, east, west, east, west, east], undefined, 'grass',
    new Set(), undefined, undefined, 90, { rejectedClimbs: new Set() });
  assert.deepEqual(cuts, [[5, 78, 13], [5, 79, 13], [5, 79, 14], rim]);
  assert.deepEqual(position.map(Math.floor), rim);
});

test('recorded shoreline failure zones repel downhill portal scouting from 65+ blocks away', async () => {
  const { configureExploration, dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [14, 76, 166];
  const floor = [
    ...Array.from({ length: 11 }, (_, i) => cell(14, 75, 166 - i)),
    ...Array.from({ length: 11 }, (_, i) => cell(14, 75, 166 + i)),
  ];
  try {
    let southAttempt = 0;
    for (let candidate = 0; candidate < 12; candidate++) {
      configureExploration({ seed: '2797461263257254930', attempt: candidate, failedZones: [] });
      const withoutMemory = dryWaypoint(floor, start, [start], undefined, 'surface', new Set(), undefined, undefined, {
        stayNear: { pos: [14.5, 76, 166.5], distance: 10 }, preferInland: true,
      });
      if (withoutMemory[2] < 166) {
        southAttempt = candidate;
        break;
      }
    }
    configureExploration({
      seed: '2797461263257254930',
      attempt: southAttempt,
      failedZones: [[9, 63, 99], [12, 63, 99]],
    });
    const chosen = dryWaypoint(floor, start, [start], undefined, 'surface', new Set(), undefined, undefined, {
      stayNear: { pos: [14.5, 76, 166.5], distance: 10 }, preferInland: true,
    });
    assert.ok(chosen[2] > 166, `Expected scouting to flip away from the z=99 lake failure zone, got ${chosen}`);
  } finally {
    configureExploration(null);
  }
});

test('a dry portal scout avoids sending Mushroom across the mouth of a cove', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 64, 0];
  const dog = [0.5, 64, -3.5];
  const ruin = [9, 64, 0];
  const floor = [
    ...Array.from({ length: 8 }, (_, x) => cell(x, 63, 0)),
    ...Array.from({ length: 8 }, (_, index) => cell(0, 63, index - 4)),
    ...Array.from({ length: 4 }, (_, index) => cell(-index - 1, 63, 0)),
  ];
  const water = Array.from({ length: 7 }, (_, index) =>
    [-3, -2, -1].map(z => cell(index + 1, 63, z, 'water'))).flat();
  const select = (cells, avoidWaterShortcut) => dryWaypoint(cells, start, [start], ruin, 'surface',
    new Set(), undefined, undefined, { stayNear: { pos: dog, distance: 10, avoidWaterShortcut } });
  assert.deepEqual(select(floor, true), [7, 64, 0]);
  assert.deepEqual(select([...floor, ...water], false), [7, 64, 0]);
  const safe = select([...floor, ...water], true);
  assert.ok(safe && safe[0] <= 0, 'Choose a dry approach with no water shortcut for Mushroom');
});

test('a regroup route can cross harmless flowers without routing through damaging plants', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const floor = [0, 1, 2, 3].map(x => cell(x, 69, 0));
  const flowers = [cell(1, 70, 0, 'white_tulip'), cell(2, 70, 0, 'rose_bush'), cell(2, 71, 0, 'rose_bush')];
  const start = [0, 70, 0];
  const dog = [3, 70, 0];
  const route = plants => dryWaypoint([...floor, ...plants], start, [], dog, 'surface', new Set(), undefined, [dog]);
  assert.deepEqual(route(flowers), dog);
  for (const plant of ['sweet_berry_bush', 'wither_rose']) {
    assert.equal(route([cell(1, 70, 0, plant)]), null);
  }
});

test('a ring of harmless ground cover leaves the wool scout a way out (69H4fr)', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [-14, 72, -16];
  const floor = Array.from({ length: 11 }, (_, i) => cell(-14 + i, 71, -16));
  const plants = [[-14, -17], [-13, -16], [-14, -15], [-15, -16]];
  const route = type => dryWaypoint([...floor, ...plants.map(([x, z]) => cell(x, 72, z, type))],
    start, [], undefined, 'grass', new Set(), undefined, undefined, { preferPasture: true });
  for (const type of ['bush', 'short_dry_grass', 'tall_dry_grass']) {
    assert.deepEqual(route(type), route('short_grass'), type);
    assert.ok(route(type)?.[0] > start[0]);
  }
  for (const type of ['sweet_berry_bush', 'wither_rose', 'cactus']) assert.equal(route(type), null, type);
});

test('D4s8ns: a post across the ravine is out of reach even at the same height', async () => {
  const { chooseDistantStarterLog } = await import('./expedition-home.mjs');
  const post = [-75, 71, -42];
  const tree = [-52, 104, -38];
  const player = { x: -68.5, y: 72, z: -23.5 };
  const cache = new Map();
  const columns = [];
  const action = async (name, { center }) => {
    assert.equal(name, 'get_blocks');
    columns.push(center);
    return { cells: center[0] === post[0] ? [
      ...[71, 72, 73].map(height => cell(-75, height, -42, 'dark_oak_log')),
      cell(-75, 74, -42, 'dark_oak_planks'), cell(-75, 81, -42, 'terracotta'),
    ] : [cell(...tree, 'oak_log'), cell(-52, 105, -38, 'oak_leaves')] };
  };
  assert.deepEqual(await chooseDistantStarterLog(action, [post, tree], player, cache), tree);
  assert.equal(await chooseDistantStarterLog(action, [[-75, 73, -42]], player, cache), undefined);
  assert.deepEqual(await chooseDistantStarterLog(action, [post], { x: -73.5, y: 71, z: -41.5 }, cache), post);
  assert.equal(columns.length, 2);
});

test('starter scouting skips a mineshaft support and keeps the lower hillside tree', async () => {
  const { chooseDistantStarterLog } = await import('./expedition-home.mjs');
  const player = { x: -469, y: 67, z: -114 };
  const post = [-461, 38, -99];
  const tree = [-483, 59, -96];
  const surveys = [];
  const action = async (name, { center, size }) => {
    assert.equal(name, 'get_blocks');
    assert.deepEqual(size, [1, 17, 1]);
    surveys.push(center);
    const base = center[0] === post[0] ? post : tree;
    const cap = [base[0], base[1] + 1, base[2]];
    return { cells: [cell(...base, 'oak_log'), cell(...cap, base === post ? 'oak_planks' : 'oak_leaves')],
      stats: { unloadedChunks: 0 } };
  };
  const surveyedCaps = new Map();
  assert.deepEqual(await chooseDistantStarterLog(action, [tree, post], player, surveyedCaps), tree);
  assert.deepEqual(await chooseDistantStarterLog(action, [post], player, surveyedCaps), undefined);
  assert.equal(await chooseDistantStarterLog(action, [post], { ...player, y: 39 }, surveyedCaps), undefined);
  assert.deepEqual(await chooseDistantStarterLog(action, [post], { x: -462, y: 39, z: -99 }, surveyedCaps), post);
  assert.deepEqual(surveys, [[-461, 46, -99], [-483, 67, -96]]);
});

test('starter scouting skips the entire dark oak support below the badlands', async () => {
  const { chooseDistantStarterLog } = await import('./expedition-home.mjs');
  const player = { x: -20, y: 99, z: 53 };
  const post = [-10, 68, 64];
  const upperLog = [-10, 71, 64];
  const tree = [-35, 75, 65];
  const blocks = [
    ...[68, 69, 70, 71, 72].map(height => cell(-10, height, 64, 'dark_oak_log')),
    cell(-10, 73, 64, 'dark_oak_planks'),
    cell(...tree, 'oak_log'),
    cell(-35, 76, 65, 'oak_leaves'),
  ];
  const surveys = [];
  const action = async (name, { center, size }) => {
    assert.equal(name, 'get_blocks');
    surveys.push(center);
    const radius = Math.floor(size[1] / 2);
    const cells = blocks.filter(({ x, y, z }) => x === center[0] && z === center[2] && Math.abs(y - center[1]) <= radius);
    return { cells, stats: { unloadedChunks: 0 } };
  };
  const surveyedCaps = new Map();
  assert.deepEqual(await chooseDistantStarterLog(action, [post, upperLog, tree], player, surveyedCaps), tree);
  assert.deepEqual(await chooseDistantStarterLog(action, [upperLog], player, surveyedCaps), undefined);
  assert.equal(surveys.length, 2);
});

test('hDpIHZ: a nearby oak across a stream needs reachable chopping ground', async () => {
  const { approachStarterTrunk } = await import('./expedition-home.mjs');
  const player = { position: { x: -42.43, y: 62, z: -48.5 }, onGround: true };
  const logs = [63, 64, 65].map(y => [-48, y, -51]);
  const cells = [
    cell(-43, 61, -49), cell(-44, 60, -49), cell(-45, 59, -49),
    cell(-46, 59, -49, 'water'), cell(-47, 56, -49, 'water'),
    cell(-47, 62, -52), cell(-48, 62, -51),
    ...logs.map(([x, y, z]) => cell(x, y, z, 'oak_log')),
  ];
  const action = async name => {
    assert.equal(name, 'get_blocks');
    return { cells, stats: { unloadedChunks: 0 } };
  };
  assert.equal(await approachStarterTrunk(action, player, logs, [], new Set(), { nearby: true }), 'unreachable');
});

for (const fluid of ['lava', 'water']) test(`starter timber above ${fluid} is approached along surveyed dry ground`, async () => {
  const { approachStarterTrunk } = await import('./expedition-home.mjs');
  const player = { position: { x: 0.5, y: 74, z: 21.5 }, onGround: true };
  const logs = [72, 73, 74].map(y => [4, y, 17]);
  const cells = [
    cell(2, 70, 20, fluid),
    ...[[0, 21], [0, 20], [0, 19], [0, 18], [1, 18], [2, 18]].map(([x, z]) => cell(x, 73, z)),
    ...logs.map(([x, y, z]) => cell(x, y, z, 'oak_log')),
  ];
  const moves = [];
  const action = async (name, { pos }) => {
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    assert.equal(name, 'go_to');
    moves.push(pos);
    return { arrived: true, position: pos };
  };
  assert.equal(await approachStarterTrunk(action, player, logs, [], new Set(), { nearby: true }), 'routed');
  assert.deepEqual(moves, [[0, 74, 18]]);

  player.position = { x: 2.5, y: 74, z: 18.5 };
  assert.equal(await approachStarterTrunk(action, player, logs, [], new Set(), { nearby: true }), 'in-reach');
  assert.equal(moves.length, 1);
});

test('hDpIHZ: approach a nearby oak on solid ground around the cut in the bank', async () => {
  const { approachStarterTrunk } = await import('./expedition-home.mjs');
  const player = { position: { x: -42.43, y: 62, z: -48.5 }, onGround: true };
  const logs = [63, 64, 65].map(y => [-48, y, -51]);
  const cells = [
    ...[-49, -50, -51, -52, -53].map(z => cell(-43, 61, z)),
    ...[-44, -45, -46, -47].map(x => cell(x, 62, -53)),
    ...logs.map(([x, y, z]) => cell(x, y, z, 'oak_log')),
    cell(-46, 56, -50), cell(-47, 56, -50),
  ];
  const moves = [];
  const action = async (name, { pos }) => {
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    assert.equal(name, 'go_to');
    moves.push(pos);
    return { arrived: true, position: pos };
  };
  assert.equal(await approachStarterTrunk(action, player, logs, [], new Set(), { nearby: true }), 'routed');
  assert.deepEqual(moves, [[-43, 62, -53]]);
});

test('hDpIHZ: use the brook that reaches chopping ground instead of the lower ravine', async () => {
  const { approachStarterTrunk } = await import('./expedition-home.mjs');
  const logs = [63, 64, 65].map(y => [-48, y, -51]);
  const cells = [
    cell(-43, 61, -49), cell(-44, 60, -49), cell(-45, 59, -49), cell(-46, 59, -49, 'water'),
    cell(-43, 61, -50), cell(-44, 61, -50, 'water'), cell(-45, 61, -50, 'water'),
    cell(-46, 61, -50), cell(-46, 61, -51), cell(-47, 61, -51),
    ...logs.map(([x, y, z]) => cell(x, y, z, 'oak_log')),
  ];
  const player = { inWorld: true, position: { x: -42.43, y: 62, z: -48.5 },
    air: 300, onGround: true, health: 20, food: 20 };
  const moves = [];
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'go_to') {
      moves.push(args.pos);
      const [x, y, z] = args.pos;
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true, position: args.pos };
    }
    assert.equal(name, 'move');
    assert.deepEqual(moves, [[-43, 62, -50]]);
    assert.equal(args.forward, true);
    assert.equal(args.yaw, 90);
    player.position = { x: -45.5, y: 62, z: -49.5 };
  };
  const approach = canCross => approachStarterTrunk(action, player, logs, [], new Set(), { nearby: true, canCross });
  assert.equal(await approach(() => false), 'unreachable');
  assert.deepEqual(moves, []);
  assert.equal(await approach(fresh => fresh.onGround), 'routed');
  assert.equal(await approach(() => false), 'in-reach');
});

test('eating at camp closes the crafting screen and checks that the food was actually consumed', async () => {
  const { eatExpeditionMeal } = await import('./expedition-home.mjs');
  const player = { screen: 'CraftingScreen', food: 15 };
  for (const consumed of [false, true]) {
    const keys = [];
    const action = async (name, args) => {
      keys.push(name);
      if (name === 'get_inventory') return { slots: [{ id: 'minecraft:mutton', count: 6, slot: 1 }] };
      if (name === 'select_slot') return { mainHand: { id: 'minecraft:mutton' } };
      if (name === 'use_item') return { completed: true, food: consumed ? 17 : 15 };
      if (name === 'observe') return player;
      if (name === 'stop') assert.deepEqual(args, { closeScreen: true });
      if (name === 'look') assert.ok(args.pitch < 0);
      return {};
    };
    assert.equal(await eatExpeditionMeal(action, player, 'minecraft:mutton'), consumed);
    assert.deepEqual(keys.slice(0, 2), ['stop', 'look']);
  }
});

test('wool scouting continues when vanilla input finishes the last meal during hotbar selection', async () => {
  const { eatExpeditionMeal } = await import('./expedition-home.mjs');
  const meal = 'minecraft:chicken';
  const player = { food: 12, mainHand: { id: meal, count: 1 }, agent: { useTicksLeft: 27 } };
  for (const when of ['before inventory check', 'during selection']) {
    let consumed = when === 'before inventory check';
    const action = async (name, args) => {
      switch (name) {
        case 'look': return {};
        case 'get_inventory': return { slots: consumed ? [] : [{ id: meal, count: 1, slot: 3 }] };
        case 'select_slot':
          assert.deepEqual(args, { slot: 3 });
          consumed = true;
          return { selectedSlot: 3 };
        case 'observe': return { ...player, food: 14, mainHand: null };
        default: assert.fail(`Already consumed the portion before ${name}`);
      }
    };
    assert.equal(await eatExpeditionMeal(action, player, meal), true, when);
  }
});

test('camp placement and foot travel accept solid End terrain but reject the void', async () => {
  const { nearbyBuildingSpots, dryWaypoint } = await import('./expedition-navigation.mjs');
  const rocks = [cell(0, 64, 0, 'end_stone'), cell(1, 64, 0, 'end_stone'), cell(2, 64, 0, 'obsidian')];
  const player = { x: 0.5, y: 65, z: 0.5 };
  assert.deepEqual(nearbyBuildingSpots(rocks, player, false), [[2, 65, 0]]);
  assert.deepEqual(dryWaypoint(rocks, [0, 65, 0], [], [3, 65, 0]), [2, 65, 0]);
});

test('a wounded player regroups by leaving a canopy for a verified bank in daylight', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const cells = [cell(0, 64, 0, 'oak_leaves'), cell(1, 64, 0, 'oak_leaves'),
    cell(2, 64, 0, 'oak_log'), cell(3, 64, 0), cell(4, 64, 0)];
  const dog = { uuid: 'original', health: 12, pos: [7.5, 68, 0.5] };
  let x = 0.5;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 7.4, food: 11,
        timeOfDay: 2254, position: { x, y: 65, z: 0.5 } };
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [{ ...dog, distance: Math.hypot(dog.pos[0] - x, 3) }] };
      case 'get_blocks': return { cells };
      case 'go_to':
        assert.deepEqual(args.pos, [3, 65, 0]);
        x = 3.5;
        return { arrived: true, position: [x, 65, 0.5] };
      default: assert.fail(name);
    }
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
  assert.equal(x, 3.5);
});

test('an exposed diamond vein is firm footing for a dry approach', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const floor = [cell(0, 5, 0, 'stone'), cell(1, 5, 0, 'deepslate_diamond_ore'), cell(2, 5, 0, 'diamond_ore')];
  assert.deepEqual(dryWaypoint(floor, [0, 6, 0], [], [2, 6, 0], 'surface'), [2, 6, 0]);
});

test('a roofed Nether passage can cross solid quartz and gold ore floors', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [4, 63, 21];
  const target = [6, 63, 21];
  const floor = [cell(4, 62, 21, 'netherrack'), cell(5, 62, 21, 'nether_quartz_ore'),
    cell(6, 62, 21, 'nether_gold_ore')];
  const roof = [4, 5, 6].map(x => cell(x, 65, 21, 'netherrack'));
  assert.deepEqual(dryWaypoint([...floor, ...roof], start, [], target), target);
  assert.equal(dryWaypoint([...floor, ...roof, cell(5, 63, 21, 'lava')], start, [], target), null);
});

test('an icebound spawn can walk toward timber over the frozen river', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const floor = [cell(16, 62, 0, 'ice'), cell(15, 62, 0, 'ice'),
    cell(14, 62, 0, 'packed_ice'), cell(13, 62, 0, 'blue_ice'), cell(12, 62, 0, 'water')];
  assert.deepEqual(dryWaypoint(floor, [16, 63, 0], [], [12, 63, 0], 'surface'), [13, 63, 0]);
});

test('67Nps1: leave room to slide before the ice path turns beside open water', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [-158, 62, 416];
  const corner = [-162, 63, 416];
  const approach = [-159, -160, -161, -162].map(x => cell(x, 62, 416, 'ice'));
  const north = [415, 414, 413, 412, 411].map(z => cell(-162, 62, z, 'ice'));
  const scout = beyond => dryWaypoint([...approach, ...north, cell(-163, 62, 416, beyond)],
    start, [start], undefined, 'grass');
  assert.deepEqual(scout('water'), [-161, 63, 416]);
  assert.deepEqual(scout('ice'), corner);
});

test('a badlands spawn can follow its solid colored terracotta shelf', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const shelf = [
    cell(0, 88, 0, 'light_gray_terracotta'), cell(1, 88, 0, 'light_gray_terracotta'),
    cell(2, 88, 0, 'orange_terracotta'), cell(3, 88, 0, 'red_terracotta'),
    cell(2, 89, 1, 'terracotta'), cell(2, 90, 1, 'terracotta'),
  ];
  assert.deepEqual(dryWaypoint(shelf, [0, 89, 0], [], [3, 89, 0], 'surface'), [3, 89, 0]);
});

test('a timber scout can step down two blocks when the full drop is clear', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [8, 89, 0];
  const lower = [9, 87, 0];
  const shelf = [cell(8, 88, 0, 'light_gray_terracotta'), cell(9, 86, 0, 'red_terracotta')];
  const plan = cells => dryWaypoint(cells, start, [], lower, 'downhill', new Set(), undefined, undefined,
    { allowTwoBlockDrop: true });
  assert.equal(dryWaypoint(shelf, start, [], lower, 'downhill'), null);
  assert.deepEqual(plan(shelf), lower);
  assert.equal(plan([...shelf, cell(9, 89, 0, 'terracotta'), cell(9, 90, 0, 'terracotta')]), null);
  assert.equal(plan([shelf[0], cell(9, 85, 0, 'red_terracotta')]), null);
});

test('a water exit follows the surface around a cliff to a dry supporting block', async () => {
  const { waterExitWaypoint } = await import('./expedition-navigation.mjs');
  const basin = [cell(0, 59, 0, 'water'), cell(0, 60, 0, 'water'), cell(0, 61, 0, 'water'), cell(0, 62, 0, 'water'),
    cell(1, 62, 0, 'stone'), cell(1, 63, 0, 'stone'),
    cell(0, 62, 1, 'water'), cell(1, 62, 1, 'kelp'), cell(2, 62, 1, 'dirt')];
  assert.deepEqual(waterExitWaypoint(basin, [0, 59, 0], 65), { surface: 62, waypoint: [0, 1] });
  assert.equal(waterExitWaypoint(basin, [0, 59, 0], 62), null);
  assert.deepEqual(waterExitWaypoint(basin.slice(0, -1), [0, 59, 0], 65), { surface: 62, waypoint: null });
});

test('a scout skips a swim back to the bank it can walk along (utLUeg)', async () => {
  const { waterExitWaypoint } = await import('./expedition-navigation.mjs');
  const entry = [134, 63, 16];
  const nearBank = [132, 63, 16];
  const farBank = [130, 63, 30];
  // Keep the two-step dry walk and both landings from survey 724, with space to walk inland from either bank.
  const dryLink = cell(133, 62, 16, 'red_sand');
  const shore = [
    cell(134, 62, 16, 'red_sand'), dryLink, cell(132, 62, 16, 'red_sand'),
    ...[131, 130, 129].map(x => cell(x, 62, 16, 'red_sand')),
    ...[130, 129, 128, 127].map(x => cell(x, 62, 30, 'red_sand')),
    cell(133, 62, 17, 'water'), cell(132, 62, 17, 'water'),
    ...Array.from({ length: 14 }, (_, i) => cell(134, 62, 17 + i, 'water')),
    ...[131, 132, 133].map(x => cell(x, 62, 30, 'water')),
  ];
  const acceptBank = landing => [nearBank, farBank].some(bank => String(bank) === String(landing));
  const plan = cells => waterExitWaypoint(cells, entry, 69, { fromShore: true, acceptBank });
  assert.deepEqual(plan(shore), { surface: 62, waypoint: [134, 20], bank: farBank });
  assert.deepEqual(plan(shore.filter(block => block !== dryLink)),
    { surface: 62, waypoint: [134, 17], bank: nearBank });
});

test('a known tree guides the dry approach to a crossing (MEvXM6)', async () => {
  const { leaveSearchedShore } = await import('./expedition-home.mjs');
  const start = [14, 64, -77];
  const entry = [14, 63, -76];
  const bank = [15, 63, -64];
  const tree = [36, 65, -50];
  // Retain the two shore approaches from the archived survey and the water between the entry and far bank.
  const cells = [
    cell(14, 63, -77), cell(14, 62, -76), cell(15, 62, -77),
    ...[63, 64, 64, 64, 64, 63, 63, 63, 63, 62, 62].map((height, i) => cell(15, height, -78 - i)),
    cell(16, 62, -77, 'water'), cell(14, 62, -88, 'water'),
    ...Array.from({ length: 12 }, (_, i) => cell(15, 62, -76 + i, 'water')),
    cell(15, 62, -64, 'sand'), cell(16, 62, -64, 'sand'),
  ];
  let pos = start;
  const player = () => ({
    inWorld: true, onGround: true, inWater: false, health: 20, air: 300,
    position: { x: pos[0] + 0.5, y: pos[1], z: pos[2] + 0.5 },
  });
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'observe') return player();
    if (name === 'go_to') {
      assert.deepEqual(args.pos, entry);
      pos = args.pos;
      return { arrived: true };
    }
    if (name === 'move') {
      assert.equal(args.yaw, -90);
      pos = bank;
      return {};
    }
    assert.fail(name);
  };

  assert.equal(await leaveSearchedShore(action, player(), tile => String(tile) === String(bank), tree), true);
});

for (const distance of [13, 24]) test(`ve9qXp: check a bank ${distance} blocks away below a three-block ledge`, async () => {
  const { leaveSearchedShore } = await import('./expedition-home.mjs');
  const bank = [-64 + distance, 63, 16];
  const player = { inWorld: true, onGround: true, inWater: false, health: 20, air: 300,
    position: { x: -63.5, y: 66, z: 16.5 } };
  const terrain = [cell(-64, 65, 16), cell(-65, 66, 16, 'stone'), cell(-64, 66, 17, 'stone'),
    ...Array.from({ length: distance - 1 }, (_, i) => cell(-63 + i, 62, 16, 'water')),
    cell(bank[0], 62, 16), cell(bank[0] + 1, 62, 16)];
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') {
      const [x, y, z] = args.center;
      const [w, h, d] = args.size;
      return { cells: terrain.filter(c => Math.abs(c.x - x) < w / 2 && Math.abs(c.y - y) < h / 2
        && Math.abs(c.z - z) < d / 2) };
    }
    if (name === 'move') { moves.push(args); return {}; }
    if (name === 'observe') return moves.length === 1
      ? { ...player, onGround: false, inWater: true, position: { x: -62.5, y: 62.8, z: 16.5 } }
      : { ...player, position: { x: bank[0] + 0.5, y: 63, z: 16.5 } };
    assert.fail(name);
  };
  const cross = () => leaveSearchedShore(action, player, tile => String(tile) === String(bank));
  assert.equal(await cross(), false, 'A shallow entry is not enough');
  assert.equal(moves.length, 0);
  terrain.push(cell(-63, 61, 16, 'water'));
  assert.ok(await cross());
  assert.ok(moves[0].forward && !moves[0].jump && moves[0].yaw === -90);
  assert.ok(moves[1].forward && moves[1].jump);
});

test('qVj8Ut: step off isolated ice into shallow water only with solid footing and a dry route', async () => {
  const { leaveSearchedShore } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, inWater: false, health: 20, air: 300, food: 6,
    position: { x: 349.5, y: 73, z: 124.5 } };
  const shore = [cell(349, 72, 124, 'packed_ice'), cell(349, 71, 123, 'water'),
    cell(348, 71, 123, 'packed_ice')];
  const bottom = cell(349, 70, 123, 'snow_block');
  const onward = cell(348, 71, 122, 'packed_ice');
  const cross = async (...extra) => {
    const moves = [];
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells: [...shore, ...extra] };
      if (name === 'move') { moves.push(args); return {}; }
      if (name === 'observe') return moves.length === 1
        ? { ...player, inWater: true, position: { x: 349.5, y: 71, z: 123.5 } }
        : { ...player, position: { x: 348.5, y: 72, z: 123.5 } };
      assert.fail(name);
    };
    const reached = await leaveSearchedShore(action, player);
    assert.equal(reached, moves.length > 0);
    return moves;
  };
  assert.deepEqual(await cross(onward), [], 'unseen bottom');
  assert.deepEqual(await cross(bottom), [], 'isolated landing');
  assert.deepEqual(await cross(bottom, onward, cell(349, 73, 123, 'packed_ice')), [], 'blocked entry');
  const moves = await cross(bottom, onward);
  assert.equal(moves.length, 2);
  assert.ok(moves[0].forward && !moves[0].jump && Math.abs(moves[0].yaw) === 180);
  assert.ok(moves[1].forward && moves[1].yaw === 90);
});

test('Tm1415: a stranded scout steps down into surveyed water with a walkable bank', async () => {
  const { leaveSearchedShore } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, inWater: false, health: 20, air: 300,
    position: { x: 57.5, y: 65, z: -544.5 } };
  const start = [57, 65, -545];
  const entry = [57, 62, -546];
  const bank = [61, 63, -554];
  const waterTiles = [[57, -546], [57, -547], [58, -547], [59, -547], [59, -548],
    ...Array.from({ length: 7 }, (_, i) => [60, -548 - i])];
  const terrain = [
    cell(57, 64, -545, 'sand'), cell(57, 65, -544, 'sandstone'), cell(57, 66, -544, 'sand'),
    cell(58, 65, -545, 'stone'), cell(58, 66, -545, 'stone'), cell(58, 64, -546, 'sand'),
    ...waterTiles.map(([x, z]) => cell(x, 62, z, 'water')),
    cell(57, 61, -546, 'water'), cell(61, 62, -554), cell(61, 62, -555),
  ];
  const moves = [];
  let falling = true;
  const acceptBank = tile => String(tile) === String(bank);
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: terrain };
    if (name === 'move') { moves.push(args); return {}; }
    if (name === 'observe') {
      if (falling) {
        falling = false;
        return { ...player, onGround: false, position: { x: 57.5, y: 64, z: -545.8 } };
      }
      const [x, y, z] = moves.length === 1 ? entry : bank;
      return { ...player, onGround: moves.length > 1, inWater: moves.length === 1,
        position: { x: x + 0.5, y: y + (moves.length === 1 ? 0.8 : 0), z: z + 0.5 } };
    }
    assert.fail(name);
  };
  assert.equal(await leaveSearchedShore(action, player, acceptBank), true);
  assert.ok(moves[0].forward && !moves[0].jump && Math.abs(moves[0].yaw) === 180);
  assert.ok(moves[1].forward && moves[1].jump);
  moves.length = 0;
  terrain.push(cell(entry[0], start[1] - 1, entry[2], 'stone'));
  assert.equal(await leaveSearchedShore(action, player, acceptBank), false);
  terrain.pop();
  terrain.splice(-2);
  assert.equal(await leaveSearchedShore(action, player, acceptBank), false);
  assert.deepEqual(moves, []);
});

test('a wool scout can leave a lily pad for a bank with a dry route onward (yM1T6w)', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  const { waterExitWaypoint } = await import('./expedition-navigation.mjs');
  const origin = [-35, 63, 43];
  const pad = cell(...origin, 'lily_pad');
  const terrain = [
    pad, cell(-35, 62, 43, 'water'), cell(-34, 62, 43, 'water'),
    cell(-33, 62, 43, 'grass_block'), cell(-32, 62, 43, 'grass_block'),
  ];
  const player = { inWorld: true, onGround: true, inWater: false, health: 20, air: 300,
    position: { x: -34.84, y: 63.09375, z: 43.5 } };
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: args.size[0] === 1
      ? terrain.filter(({ x, y, z }) => String([x, y, z]) === String(args.center)) : terrain };
    if (name === 'move') { moves.push(args); return {}; }
    if (name === 'observe') return { ...player, position: { x: -32.5, y: 63, z: 43.5 } };
    assert.fail(name);
  };
  assert.equal(await swimToDryGround(action, player, true), true);
  assert.deepEqual(moves, [{ yaw: -90, forward: true, jump: false, ticks: 14 }]);
  assert.equal(waterExitWaypoint([...terrain, cell(-35, 64, 43, 'stone')], origin, 69), null);
  assert.deepEqual(waterExitWaypoint(terrain.slice(0, 3), origin, 69), { surface: 62, waypoint: null });
});

test('a submerged wool scout rises for air before aiming and returning to dry ground', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  const start = { inWorld: true, health: 10, onGround: false, air: 214, inWater: true,
    position: { x: 0.5, y: 59.8, z: 0.5 } };
  const surface = { ...start, air: 300, position: { ...start.position, y: 62.2 } };
  const land = { ...surface, inWater: false, onGround: true, position: { x: 1.5, y: 63, z: 0.5 } };
  const basin = [59, 60, 61, 62].map(y => cell(0, y, 0, 'water')).concat(cell(1, 62, 0, 'dirt'));
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: basin };
    if (name === 'move') { moves.push(args); return {}; }
    if (name === 'observe') return moves.length === 1 ? surface : land;
    assert.fail(name);
  };
  assert.equal(await swimToDryGround(action, start), true);
  assert.deepEqual(moves, [{ jump: true, ticks: 18 }, { yaw: -90, forward: true, jump: true, ticks: 14 }]);
});

test('iw39gi: swim away from a pursuer even when the near bank lies on the way to the goal', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  const creeper = { id: 77, type: 'minecraft:creeper', distance: 6.9, lineOfSight: true };
  const player = { inWorld: true, health: 19, inWater: true, air: 300, threats: [creeper],
    position: { x: -663.5, y: 61.8, z: -30.5 } };
  const water = [-667, -666, -665, -664, -663, -662].map(x => cell(x, 62, -31, 'water'));
  const cells = [...water, ...[-669, -668, -661, -660].map(x => cell(x, 62, -31))];
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [{ ...creeper, hostile: true, pos: [-658.34, 65.55, -28.77] }] };
    if (name === 'move') { moves.push(args.yaw); return {}; }
    if (name === 'observe') return { ...player, onGround: true, inWater: false, position: { x: -667.5, y: 63, z: -30.5 } };
    assert.fail(name);
  };
  assert.ok(await swimToDryGround(action, player, false, [-655, 63, -31]));
  assert.deepEqual(moves, [90]);
});

test('iw39gi: with no safe bank in view, paddle into clear water for one stroke and reassess', async () => {
  const { waterExitWaypoint } = await import('./expedition-navigation.mjs');
  const hazards = [[3.5, 63, 0.5]];
  const water = [cell(0, 62, 0, 'water'), cell(1, 62, 0), cell(-1, 62, 0, 'water'), cell(0, 62, 1, 'water')];
  const plan = cells => waterExitWaypoint(cells, [0, 62, 0], 68, { hazards });
  assert.deepEqual(plan(water), { surface: 62, waypoint: [-1, 0] });
  assert.deepEqual(plan([...water, cell(-1, 63, 0, 'stone')]), { surface: 62, waypoint: [0, 1] });
  assert.deepEqual(plan(water.slice(0, 2)), { surface: 62, waypoint: null });
});

test('r9B6pR: a surveyed swim checks the stroke before yielding to a shore search', async t => {
  const { mkdtemp, rm, writeFile } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { swimToDryGround } = await import('./expedition-home.mjs');
  const { requestName, watcherWheel } = await import('./expedition-wheel.mjs');
  const report = await mkdtemp(join(tmpdir(), 'swim-wheel-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const request = join(report, requestName);
  const at = '2026-12-11T16:33:46.794Z';
  const ask = intent => writeFile(request, JSON.stringify({ id: intent, at, intent }));
  const handoffs = [];
  const yieldWheel = watcherWheel(report, {
    now: () => Date.parse(at), wait: () => rm(request), log: row => handoffs.push(row.state),
  });
  const bank = [99, 63, 34];
  const terrain = [
    cell(91, 62, 20), cell(91, 62, 19, 'water'), cell(91, 61, 18, 'water'),
    ...Array.from({ length: 9 }, (_, i) => cell(91 + i, 62, 18, 'water')),
    ...Array.from({ length: 15 }, (_, i) => cell(99, 62, 19 + i, 'water')),
    ...[99, 100, 101, 102].map(x => cell(x, 62, 34)),
  ];
  let position = { x: 91.5, y: 63, z: 20.27 };
  let strokes = 0;
  let inWater = false;
  const pose = () => ({ inWorld: true, inWater, onGround: !inWater, air: 300, health: 20, position });
  const action = async (name, args) => {
    const yielded = await yieldWheel();
    assert.equal(yielded, strokes === 3 && name === 'get_blocks', 'Yield only after a fresh observation shows a stall');
    switch (name) {
      case 'get_blocks':
        if (yielded) throw new Error('Watcher helped after the stall');
        return { cells: terrain.filter(({ x, y, z }) => [x, y, z].every((v, i) =>
          Math.abs(v - args.center[i]) <= Math.floor(args.size[i] / 2))) };
      case 'observe':
        if (strokes === 3) await ask('help with the stalled crossing');
        return pose();
      case 'move':
        assert.equal(args.forward, true);
        if (++strokes === 1) {
          inWater = true;
          position = { x: 91.5, y: 61.65, z: 18.25 };
        } else if (strokes === 2) {
          assert.ok(Math.abs(args.yaw + 86.47) < 0.1);
          position = { x: 93.07, y: 62.4, z: 18.0 };
          await ask('sprint along the shore');
          return { error: 'action still running after 5700 ms' };
        } else {
          assert.equal(strokes, 3);
        }
        return {};
      default: assert.fail(name);
    }
  };
  await assert.rejects(swimToDryGround(action, pose(), true, undefined,
    { acceptBank: candidate => String(candidate) === String(bank) }), /Watcher helped after the stall/);
  assert.deepEqual(handoffs, ['declined', 'yielded', 'resumed']);
});

test('pHWCkK: a wool scout turns toward the bank before swimming past the waypoint', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  // Surface cells from the 17:20:02.300 UTC survey of the turn into the bank.
  const bank = [123, 63, -43];
  const terrain = [
    ...[122, 123, 124].flatMap(x => [-41, -42].map(z => cell(x, 62, z, 'water'))),
    cell(122, 62, -43, 'water'),
    cell(123, 62, -43), cell(124, 62, -43), cell(123, 62, -44),
  ];
  const start = { x: 122.36605805050868, y: 62.56389978724432, z: -40.498757969760035 };
  const eastwardTravel = 124.00578241689747 - start.x;
  let player = { inWorld: true, inWater: true, onGround: false, air: 300, health: 20, position: start };
  let strokes = 0;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: terrain };
    if (name === 'observe') return player;
    assert.equal(name, 'move');
    if (++strokes === 1) {
      assert.ok(Math.abs(args.yaw + 90) < 1);
      // Replay the observed surface travel per tick through the next observation.
      player = { ...player, position: { ...start, x: start.x + args.ticks * eastwardTravel / 14 } };
    } else {
      assert.equal(strokes, 2);
      assert.ok(Math.abs(args.yaw) > 170, 'Turn north to the bank instead of swimming back west');
      player = { ...player, inWater: false, onGround: true, position: { x: 123.5, y: 63, z: -42.5 } };
    }
    return {};
  };
  assert.equal(await swimToDryGround(action, player, false, undefined, {
    acceptBank: candidate => String(candidate) === String(bank),
  }), true);
  assert.equal(strokes, 2);
});

test('Wi7ss9: swim to new walking ground instead of a tiny island when exploring', async () => {
  const { waterExitWaypoint } = await import('./expedition-navigation.mjs');
  const island = [0, 9, 10].map(x => cell(x, 62, 0, 'stone'));
  const channel = Array.from({ length: 8 }, (_, i) => cell(i + 1, 62, 0, 'water'));
  const beyond = Array.from({ length: 12 }, (_, i) => cell(6, 62, i + 1, i < 8 ? 'water' : 'grass_block'));
  const start = [0, 63, 0];
  const survey = [...island, ...channel];
  const options = { fromShore: true, acceptBank: ([x, , z]) => Math.hypot(x, z) >= 8 };
  assert.deepEqual(waterExitWaypoint([...survey, ...beyond], start, 69, options).bank, [6, 63, 9]);
  assert.equal(waterExitWaypoint(survey, start, 69, options).waypoint, null);
  assert.deepEqual(waterExitWaypoint(survey, [8, 62, 0], 68).waypoint, [9, 0], 'still escape to the islet from water');
  assert.deepEqual(waterExitWaypoint(survey, start, 69, { ...options, toward: [10, 63, 0] }).bank, [9, 63, 0]);
});

test('bKLgX1: a swimmer goes around a bank lip when repeated strokes only bob in place', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  const terrain = [
    cell(28, 62, -63, 'water'), cell(28, 65, -63, 'oak_leaves'),
    cell(27, 62, -63, 'grass_block'), cell(26, 62, -63, 'grass_block'),
    cell(28, 62, -64, 'water'), cell(27, 62, -64, 'water'),
    cell(26, 62, -64, 'grass_block'), cell(25, 62, -64, 'grass_block'),
  ];
  const at = (x, y, z, inWater) => ({
    inWorld: true, health: 20, air: 300, inWater, onGround: !inWater && y === 63,
    position: { x, y, z },
  });
  let player = at(28.3, 62, -62.5, true);
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: terrain };
    if (name === 'observe') {
      const observed = player;
      if (player.position.y > 63) player = at(28.3, 62, -62.5, true);
      return observed;
    }
    assert.equal(name, 'move');
    moves.push(args);
    if (args.yaw < -160) player = at(28.5, 62.7, -63.5, true);
    else if (player.position.z < -63) player = at(26.5, 63, -63.5, false);
    else player = at(28.3, 63.78, -62.5, false);
    return {};
  };
  assert.equal(await swimToDryGround(action, player), true);
  assert.deepEqual(moves.map(({ yaw }) => Math.round(yaw)), [90, 90, -169, 90]);
});

test('8W2NDa: walk off the wet lip of a bank instead of bouncing up the vines', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  const { waterExitWaypoint } = await import('./expedition-navigation.mjs');
  const terrain = [
    cell(133, 62, -25, 'mud'), cell(133, 63, -25, 'vine'), cell(133, 64, -25, 'vine'),
    cell(134, 62, -25, 'water'), cell(133, 62, -24, 'water'),
    cell(133, 62, -26, 'sand'), cell(133, 62, -27, 'sand'),
  ];
  const player = { inWorld: true, onGround: true, inWater: true, health: 20, air: 300,
    position: { x: 133.75, y: 62.875, z: -24.3 } };
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: terrain };
    if (name === 'move') {
      assert.equal(args.forward, true);
      assert.equal(args.jump, false);
      assert.ok(args.yaw > 160 && args.yaw < 180);
      assert.equal(args.ticks, 7);
      return {};
    }
    if (name === 'observe') return { ...player, inWater: false, position: { x: 133.5, y: 63, z: -25.5 } };
    assert.fail(name);
  };
  assert.ok(await swimToDryGround(action, player));
  assert.equal(waterExitWaypoint(terrain, [133, 62, -25], 68), null);
  const lowRoof = [...terrain, cell(133, 64, -26, 'mangrove_roots')];
  assert.deepEqual(waterExitWaypoint(lowRoof, [133, 62, -25], 68, { wetFooting: 62 }),
    { surface: 62, waypoint: null });
});

test('8o7oXw: a wool scout walks through hanging vines over dry mud instead of turning back', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, position: { x: -20.5, y: 65.875, z: -33.5 } };
  const terrain = [-35, -34, -33, -32, -31, -30].map(z => cell(-21, 65, z, 'mud'));
  const back = [-21, 65, -35];
  const route = async (floor, plant) => {
    let goal;
    const volume = { cells: [...floor, cell(-21, 66, -33, plant), cell(-21, 67, -33, plant)] };
    const action = async (name, args) => {
      if (name === 'observe') return player;
      assert.equal(name, 'go_to');
      goal = args.pos;
      return { arrived: true, position: goal };
    };
    await stepOut(action, player, [back, [-21, 65, -34]], undefined, 'grass', new Set(), undefined, undefined,
      90, { volume, preferPasture: true, avoidReversal: back });
    return goal;
  };
  assert.ok((await route(terrain, 'vine'))[2] > -34);
  assert.ok((await route(terrain.filter(c => c.z !== -33), 'vine'))[2] < -34);
  assert.ok((await route(terrain, 'sweet_berry_bush'))[2] < -34);
});

test('uLl6lU: a swimmer can leave the water under hanging vines', async () => {
  const { waterExitWaypoint } = await import('./expedition-navigation.mjs');
  const terrain = [
    cell(27, 62, -59, 'water'), cell(27, 63, -59, 'vine'),
    cell(27, 62, -58, 'water'), cell(27, 63, -58, 'vine'),
    cell(27, 62, -57, 'grass_block'), cell(27, 62, -56, 'grass_block'),
  ];
  assert.deepEqual(waterExitWaypoint(terrain, [27, 62, -59], 68),
    { surface: 62, waypoint: [27, -57] });
});

test('an emergency swim looks outside the local view for reachable dry ground', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  const water = Array.from({ length: 41 }, (_, x) => cell(x, 62, 0, 'water'));
  const terrain = [...water, cell(41, 62, 0, 'dirt'), cell(42, 62, 0, 'dirt')];
  let x = 0.5;
  let largeViews = 0;
  const observe = () => ({ inWorld: true, health: 16, onGround: x >= 41, inWater: x < 41, air: 300,
    position: { x, y: x < 41 ? 62.45 : 63, z: 0.5 } });
  const action = async (name, args) => {
    if (name === 'observe') return observe();
    if (name === 'get_blocks') {
      if (args.size[0] > 35) largeViews++;
      return { cells: terrain.filter(({ x, y, z }) => [x, y, z].every((axis, index) =>
        Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
    }
    assert.equal(name, 'move');
    if (args.forward) {
      assert.equal(args.yaw, -90);
      x = Math.min(41.5, x + 3);
    }
    return {};
  };
  assert.equal(await swimToDryGround(action, observe(), false, [-30, 63, 0]), true);
  assert.equal(largeViews, 4);
});

test('a wool scout keeps swimming to a new bank when the searched shore is closer', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  const shore = [-2, -1, 29, 30].map(x => cell(x, 62, 0, 'dirt'));
  const water = Array.from({ length: 29 }, (_, x) => cell(x, 62, 0, 'water'));
  const terrain = [...shore, ...water];
  let x = 0.5;
  let wideViews = 0;
  const observe = () => ({ inWorld: true, health: 20, air: 300, onGround: x >= 29, inWater: x < 29,
    position: { x, y: x < 29 ? 62.45 : 63, z: 0.5 } });
  const action = async (name, args) => {
    if (name === 'observe') return observe();
    if (name === 'get_blocks') {
      if (args.size[0] > 35) wideViews++;
      return { cells: terrain.filter(({ x, y, z }) => [x, y, z].every((axis, index) =>
        Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
    }
    assert.equal(name, 'move');
    assert.deepEqual(args, { yaw: -90, forward: true, jump: true, ticks: 14 });
    x = Math.min(29.5, x + 2);
    return {};
  };
  assert.equal(await swimToDryGround(action, observe(), false, undefined, { acceptBank: ([x]) => x >= 8 }), true);
  assert.equal(x, 29.5);
  assert.equal(wideViews, 4);
});

test('a wool scout can finish a swim when surface bobs take extra observations', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  // d1TnIe surfaced near z=206 and stopped at z=233 with the bank at z=237.
  const bank = 237;
  const terrain = Array.from({ length: bank - 206 }, (_, i) => cell(-503, 62, 206 + i, 'water'))
    .concat(cell(-503, 62, bank, 'stone'), cell(-503, 62, bank + 1, 'stone'));
  let z = 206.0795;
  let y = 61.1568;
  let bobbing = false;
  let strokes = 0;
  const observe = () => ({
    inWorld: true, health: 13, air: 300, inWater: z < bank && !bobbing, onGround: z >= bank && !bobbing,
    position: { x: -502.5, y: bobbing ? 63.10 : y, z },
  });
  const action = async (name, args) => {
    if (name === 'observe') {
      const player = observe();
      bobbing = false;
      return player;
    }
    if (name === 'get_blocks') {
      return { cells: terrain.filter(({ x, z }) => Math.abs(x - args.center[0]) <= args.size[0] / 2
        && Math.abs(z - args.center[2]) <= args.size[2] / 2) };
    }
    assert.equal(name, 'move');
    assert.equal(args.jump, true);
    if (args.forward) {
      assert.equal(Math.abs(args.yaw), 0);
      strokes++;
      z = Math.min(bank + 0.5, z + 1.2);
      bobbing = true;
    }
    y = z < bank ? 62.56 : 63;
  };
  assert.equal(await swimToDryGround(action, observe()), true);
  assert.equal(strokes, 26);
});

test('7ZYvLv: step back onto the bank without walking through it into water', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  const terrain = [cell(35, 62, 20, 'seagrass'), cell(35, 62, 21, 'water'),
    cell(35, 62, 22), cell(35, 62, 23, 'water'), cell(36, 62, 22), cell(36, 62, 23)];
  const swimmer = { inWorld: true, health: 20, air: 300, inWater: true, onGround: false,
    position: { x: 35.7353, y: 62.1659, z: 20.7744 } };
  const edge = { ...swimmer, inWater: false, onGround: true, position: { x: 35.4881, y: 63, z: 23.1801 } };
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: terrain };
    if (name === 'move') { moves.push(args); return {}; }
    if (name === 'observe') return moves.length === 1 ? edge
      : { ...edge, position: { x: 35.5, y: 63, z: 22.5 } };
    assert.fail(name);
  };
  assert.ok(await swimToDryGround(action, swimmer, false, undefined, {
    acceptBank: ([x, , z]) => x === 35 && z === 22,
  }));
  assert.deepEqual(moves.map(({ jump, ticks }) => [jump, ticks]), [[true, 14], [false, 4]]);
  assert.ok(Math.abs(moves[1].yaw + 179) < 0.1);
});

test('standing on a boat over water does not count as reaching a dry bank', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  const at = (x, y, inWater) => ({ inWorld: true, health: 16, air: 300, onGround: !inWater, inWater,
    position: { x: x + 0.5, y, z: 0.5 } });
  const boat = at(0, 63.085, false);
  const swimming = at(1, 62.8, true);
  const bank = at(2, 63, false);
  const cells = [cell(0, 62, 0, 'water'), cell(1, 62, 0, 'water'),
    cell(2, 62, 0, 'dirt'), cell(3, 62, 0, 'dirt')];
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'observe') return moves.length === 1 ? swimming : bank;
    if (name === 'move') { moves.push(args); return {}; }
    assert.fail(name);
  };
  assert.equal(await swimToDryGround(action, boat), true);
  assert.deepEqual(moves, [
    { yaw: -90, forward: true, jump: false, ticks: 14 },
    { yaw: -90, forward: true, jump: true, ticks: 14 },
  ]);
});

test('T7cl7u: climb onto a dry log if trapped in a water pocket', async () => {
  const { waterExitWaypoint } = await import('./expedition-navigation.mjs');
  const start = [-32, 62, -39];
  const pool = [cell(...start, 'water'), cell(-33, 62, -39, 'mangrove_log'),
    cell(-31, 62, -39, 'mangrove_leaves'), cell(-31, 64, -39, 'mangrove_leaves')];
  const exit = (cells, options) => waterExitWaypoint(cells, start, 68, options);
  assert.deepEqual(exit(pool), { surface: 62, waypoint: [-33, -39] });
  assert.equal(exit(pool, { requireContinuation: true }).waypoint, null);
  assert.equal(exit([...pool, cell(-33, 64, -39, 'mangrove_leaves')]).waypoint, null);
  const bank = [cell(-32, 62, -38), cell(-32, 62, -37), cell(-32, 62, -36)];
  assert.deepEqual(exit([...pool, ...bank]).waypoint, [-32, -38]);
});

test('a wool scout stranded on a shelf swims past isolated blocks to find a walkable bank', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  const at = (x, y, inWater) => ({ inWorld: true, health: 10, onGround: !inWater, air: 300, inWater,
    position: { x: x + 0.5, y, z: 0.5 } });
  const shelf = at(0, 63, false);
  const water = at(1, 62.8, true);
  const bank = at(3, 63, false);
  const cells = [cell(0, 62, 0), cell(1, 62, 0, 'water'), cell(2, 62, 0, 'water'),
    cell(1, 62, 1), cell(3, 62, 0), cell(4, 63, 0)];
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'move') { moves.push(args); return {}; }
    if (name === 'observe') return moves.length === 1 ? water : bank;
    assert.fail(name);
  };
  assert.equal(await swimToDryGround(action, shelf, true), true);
  assert.deepEqual(moves, [
    { yaw: -90, forward: true, jump: false, ticks: 14 },
    { yaw: -90, forward: true, jump: true, ticks: 14 },
  ]);
  cells.pop();
  moves.length = 0;
  assert.equal(await swimToDryGround(action, shelf, true), false);
  assert.deepEqual(moves, []);
});

for (const atNight of [false, true]) {
  test(`regrouping tries a verified swim after circling the bank ${atNight ? 'at night' : 'in daylight'}`, async () => {
    const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
    const dog = { uuid: 'original', health: 11, pos: [0.5, 64, 15.5] };
    const cells = [
      cell(0, 62, 0), cell(1, 62, 0),
      ...Array.from({ length: 9 }, (_, z) => cell(0, 62, z + 1, 'water')),
      ...Array.from({ length: 6 }, (_, z) => cell(0, 62, z + 10)),
    ];
    let position = [0.5, 63, 0.5];
    let daylight = !atNight;
    let swimming = false;
    let walks = 0;
    let swimPulses = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe':
          return { inWorld: true, onGround: !swimming, inWater: swimming, air: 300, health: 20,
            timeOfDay: daylight ? 0 : 13_500, gameTime: 26_200, dimension: 'minecraft:overworld',
            position: { x: position[0], y: position[1], z: position[2] } };
        case 'get_entities':
          return { entities: [{ ...dog, distance: Math.hypot(...dog.pos.map((value, axis) => value - position[axis])) }] };
        case 'get_blocks':
          return { cells: args.size[1] === 7 ? [cell(1, 63, 0, 'red_bed')] : cells };
        case 'interact_block':
          assert.ok(!daylight && walks >= 8);
          assert.deepEqual(args.pos, [1, 63, 0]);
          daylight = true;
          return { screenOpened: 'InBedChatScreen' };
        case 'go_to':
          walks++;
          position = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
          return { arrived: true, position };
        case 'move':
          assert.ok(daylight, 'Cross only after daylight');
          assert.equal(args.jump, swimming);
          assert.ok(args.forward && Math.abs(args.yaw) < 1);
          swimming = ++swimPulses === 1;
          position = swimming ? [0.5, 62.9, 4.5] : [0.5, 63, 10.5];
          return {};
        default:
          assert.fail(name);
      }
    };
    assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
    assert.equal(swimPulses, 2);
    assert.ok(walks >= 8 && walks < 22, 'Stop circling once the recent moves stay on the same bank');
  });
}

test('a quarry stair skips leaf litter above headroom and still removes the solid face', async () => {
  const { quarryStep } = await import('./expedition-navigation.mjs');
  const start = [318, 69, 289];
  const bed = [298, 69, 251];
  const forest = [
    cell(318, 70, 288, 'leaf_litter'), cell(318, 69, 288), cell(318, 68, 288, 'dirt'),
    cell(318, 67, 288, 'dirt'), cell(317, 69, 289),
  ];
  assert.deepEqual(quarryStep(forest, start, bed, [[317, 70, 289]]),
    { landing: [318, 68, 288], clear: [[318, 69, 288], [318, 68, 288]] });
});

test('a quarry can cut through a terracotta cap and stand on the next layer (B7X9kU)', async () => {
  const { quarryStep, quarryLandingIsClear } = await import('./expedition-navigation.mjs');
  const from = [121, 107, 203];
  const floor = cell(122, 105, 203, 'terracotta');
  const bank = [floor, cell(122, 106, 203, 'orange_terracotta'), cell(122, 107, 203)];
  const landing = [122, 106, 203];
  assert.deepEqual(quarryStep(bank, from, undefined, []),
    { landing, clear: [[122, 107, 203], landing] });
  assert.equal(quarryLandingIsClear([floor], landing), true);
  assert.equal(quarryStep([...bank, cell(122, 108, 203, 'red_sand')], from, undefined, []), null);
  assert.equal(quarryStep([...bank, cell(122, 106, 204, 'water')], from, undefined, []), null);
});

test('a stone kit quarry takes the stair that cuts recipe stone', async () => {
  const { quarryStep } = await import('./expedition-navigation.mjs');
  const start = [457, 59, 666];
  const bed = [455, 64, 658];
  const walked = [[457, 60, 665], [457, 61, 664], [457, 62, 663], [457, 63, 662]];
  // MuNF5T, survey at 00:16:05.668 UTC. The south stair leads into andesite.
  const columns = [
    [456, 666, ['andesite', 'stone', 'dirt', 'dirt']],
    [458, 666, ['stone', 'dirt', 'dirt', 'dirt']],
    [457, 667, ['andesite', 'dirt', 'dirt', 'dirt']],
  ];
  const cells = columns.flatMap(([x, z, blocks]) => blocks.map((block, i) => cell(x, 57 + i, z, block)));
  const options = { wantedBlocks: new Set(['minecraft:stone']) };
  assert.deepEqual(quarryStep(cells, start, bed, walked, options), {
    landing: [456, 58, 666],
    clear: [[456, 60, 666], [456, 59, 666], [456, 58, 666]],
  });
  const westFooting = new Set(['456,58,666']);
  assert.deepEqual(quarryStep(cells, start, bed, walked, { ...options, protectedGround: westFooting }).landing,
    [457, 58, 667]);
});

test('a dry level turn at the quarry waterline preserves the stairs and opens another descent', async () => {
  const { quarryStep } = await import('./expedition-navigation.mjs');
  const here = [-218, 56, -84];
  const bed = [-193, 71, -91];
  const walked = [[-216, 58, -84], [-217, 57, -84]];
  const water = new Set(['-219,54,-84', '-219,55,-85', '-220,55,-84', '-219,55,-83', '-220,56,-84']);
  const cells = [];
  for (let x = -221; x <= -215; x++) {
    for (let y = 54; y <= 57; y++) {
      for (let z = -87; z <= -81; z++) {
        if (x !== here[0] || z !== here[2] || y < here[1]) {
          cells.push(cell(x, y, z, water.has(`${x},${y},${z}`) ? 'water' : 'andesite'));
        }
      }
    }
  }
  assert.equal(quarryStep(cells, here, bed, walked), null);
  const turn = quarryStep(cells, here, bed, walked, { waterBypass: true });
  assert.deepEqual(turn, { landing: [-218, 56, -83], clear: [[-218, 57, -83], [-218, 56, -83]] });
  const opened = cells.filter(({ x, y, z }) => !turn.clear.some(pos => String(pos) === `${x},${y},${z}`));
  assert.equal(quarryStep(opened, turn.landing, bed, [...walked, here])?.landing[1], 55);
  const withoutNextFloor = cells.filter(({ y }) => y > 54);
  assert.equal(quarryStep(withoutNextFloor, here, bed, walked, { waterBypass: true }), null);
});

test('eKbSOS: clear tall grass in the sightline and finish the first quarry step', async () => {
  const { descendQuarry } = await import('./expedition-home.mjs');
  const grass = [85, 68, 185];
  const landing = [84, 66, 185];
  const cells = [cell(85, 66, 185, 'grass_block'), cell(85, 67, 185, 'tall_grass'),
    cell(...grass, 'tall_grass'), cell(84, 67, 185, 'short_grass'),
    cell(...landing, 'grass_block'), cell(84, 65, 185, 'dirt')];
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 85.159, y: 67, z: 185.5 } };
  const broken = [];
  let aim;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'look': aim = args.at; return {};
      case 'observe': return { ...player, crosshair: broken.length
        ? { pos: aim, block: aim[1] === 67 ? 'minecraft:short_grass' : 'minecraft:grass_block' }
        : { pos: grass, block: 'minecraft:tall_grass' } };
      case 'get_inventory': return { slots: [] };
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'go_to': player.position = { x: 84.5, y: 66, z: 185.5 }; return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await descendQuarry(action, player, [89, 68, 189], [], new Set()), landing);
  assert.deepEqual(broken, [grass, [84, 67, 185], landing]);
});

test('a grounded granite quarry landing can continue to the next dry stair', async () => {
  const { descendQuarry } = await import('./expedition-home.mjs');
  const here = [-49, 56, -74];
  const landing = [-48, 55, -74];
  const volume = [cell(-49, 55, -74, 'granite'), cell(-48, 54, -74, 'granite')];
  const at = ([x, y, z]) => ({ inWorld: true, onGround: true, health: 20, position: { x: x + 0.5, y, z: z + 0.5 } });
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: volume };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, landing);
      return { arrived: true };
    }
    if (name === 'observe') return at(landing);
    assert.fail(name);
  };
  const stairs = [];
  assert.deepEqual(await descendQuarry(action, at(here), [0, 64, 0], stairs, new Set()), landing);
  assert.deepEqual(stairs, [here]);
  volume[0] = cell(-49, 55, -74, 'water');
  assert.equal(await descendQuarry(action, at(here), [0, 64, 0], [], new Set()), 'unavailable');
});

test('the quarry waits for the coal pickup jump to settle before surveying the next stair', async () => {
  const { descendQuarry } = await import('./expedition-home.mjs');
  const here = [151, 57, -18];
  const landing = [152, 56, -18];
  const volume = [cell(151, 56, -18, 'stone'), cell(152, 55, -18, 'stone')];
  const at = ([x, y, z]) => ({ inWorld: true, onGround: true, health: 20, position: { x: x + 0.5, y, z: z + 0.5 } });
  let moved = false;
  let grounded = false;
  const action = async (name, args) => {
    if (name === 'observe') {
      grounded = true;
      return at(moved ? landing : here);
    }
    if (name === 'get_blocks') {
      assert.ok(grounded);
      assert.deepEqual(args.center, here);
      return { cells: volume };
    }
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, landing);
    moved = true;
    return { arrived: true };
  };
  const stairs = [[150, 58, -18]];
  const airborne = { ...at([151, 58, -18]), onGround: false };
  assert.deepEqual(await descendQuarry(action, airborne, [-40, 71, -61], stairs, new Set()), landing);
  assert.deepEqual(stairs, [[150, 58, -18], here]);
});

test('a copper seam is a mineable quarry turn beside the cavern drop', async () => {
  const { descendQuarry } = await import('./expedition-home.mjs');
  const here = [196, 42, -50];
  const landing = [196, 41, -49];
  const volume = [cell(196, 41, -50, 'stone'), cell(196, 40, -49, 'stone'),
    cell(196, 41, -49, 'copper_ore'), cell(196, 42, -49, 'copper_ore'), cell(196, 43, -49, 'stone')];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 3, count: 1, maxDamage: 131, damage: 50 };
  const at = ([x, y, z]) => ({ inWorld: true, onGround: true, health: 20, position: { x: x + 0.5, y, z: z + 0.5 } });
  let player = at(here);
  let aim;
  let held;
  const mined = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: volume };
      case 'get_inventory': return { slots: [pick], mainHand: held };
      case 'select_slot': assert.equal(args.slot, pick.slot); held = pick; return { mainHand: pick };
      case 'look': aim = args.at; return {};
      case 'observe': return { ...player, crosshair: aim && { pos: aim, block: volume.find(c => String([c.x, c.y, c.z]) === String(aim))?.b } };
      case 'break_block': assert.equal(held, pick); mined.push(args.pos); return { broken: true };
      case 'go_to': assert.deepEqual(args.pos, landing); player = at(landing); return { arrived: true };
      default: assert.fail(name);
    }
  };
  const stairs = [[195, 43, -50]];
  const protectedGround = new Set();
  assert.deepEqual(await descendQuarry(action, player, [-40, 71, -61], stairs, protectedGround), landing);
  assert.deepEqual(mined, [[196, 43, -49], [196, 42, -49], landing]);
  assert.ok(protectedGround.has('196,40,-49'));
});

test('a one-way scouting ledge can be cut into a dry one-block step', async () => {
  const { uphillScoutingStep } = await import('./expedition-navigation.mjs');
  const here = [-168, 65, -32];
  const toward = [-162, 72, -31];
  const face = [cell(-168, 65, -33, 'dirt'), cell(-168, 66, -33, 'dirt'), cell(-168, 67, -33)];
  assert.deepEqual(uphillScoutingStep(face, here, toward), {
    landing: [-168, 66, -33],
    clear: [[-168, 67, -33], [-168, 66, -33]],
  });
  assert.equal(uphillScoutingStep([...face, cell(-167, 67, -33, 'water')], here, toward), null);
  assert.equal(uphillScoutingStep(face, here, toward, new Set(['-168,66,-33'])), null);
  const ceiling = cell(-168, 67, -32, 'stone');
  assert.equal(uphillScoutingStep([...face, ceiling], here, toward), null);
  assert.deepEqual(uphillScoutingStep([...face, ceiling], here, toward, new Set(), { allowCeiling: true }), {
    landing: [-168, 66, -33], clear: [[-168, 67, -32], [-168, 67, -33], [-168, 66, -33]],
  });
  assert.equal(uphillScoutingStep([...face, ceiling, cell(-168, 68, -32, 'water')], here, toward,
    new Set(), { allowCeiling: true }), null);
});

test('lzFZZl: clear the leaves over the jump to a supported step toward the flock', async () => {
  const { uphillScoutingStep } = await import('./expedition-navigation.mjs');
  const start = [123, 65, 82];
  const target = [119.83, 67, 87.54];
  const step = cell(123, 65, 83, 'podzol');
  const branch = cell(123, 67, 82, 'oak_leaves');
  const overStep = cell(123, 67, 83, 'oak_leaves');
  const plan = (cells, options) => uphillScoutingStep(cells, start, target, new Set(), options);
  assert.deepEqual(plan([step, branch, overStep]), {
    landing: [123, 66, 83], clear: [[123, 67, 82], [123, 67, 83]],
  });
  assert.deepEqual(plan([step, branch]), { landing: [123, 66, 83], clear: [[123, 67, 82]] });
  assert.equal(plan([step]), null, 'an open jump needs no cut');
  assert.equal(plan([branch, overStep]), null, 'no support');
  assert.equal(plan([step, branch, cell(123, 68, 82, 'sand')]), null);
  assert.equal(plan([step, branch, overStep], { protectedGround: new Set(['123,67,82']) }), null);
  assert.equal(plan([step, cell(123, 67, 82, 'stone'), overStep]), null);
});

test('climbing out of a scouting ledge keeps the reached elevation', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const floor = [cell(0, 63, 0), cell(-1, 63, 0), cell(1, 62, 0), cell(2, 62, 0), cell(3, 62, 0)];
  const start = [0, 64, 0];
  const target = [3, 68, 0];
  assert.deepEqual(dryWaypoint(floor, start, [], target, 'elevation'), [3, 63, 0]);
  assert.deepEqual(dryWaypoint(floor, start, [], target, 'uphill'), [-1, 64, 0]);
});

for (const [type, start, landing, base = type, top = type] of [
  ['stone', [0, 63, 0], [1, 64, 0]],
  ['terracotta', [71, 87, 131], [70, 88, 131]], // j8n7rA, first stair on the third visit
  ['white_terracotta', [70, 88, 131], [70, 89, 132], 'terracotta', 'light_gray_terracotta'],
]) test(`a starter without tools can clear checked ${type} for a dry climb`, async () => {
  const { cutScoutingFoothold } = await import('./expedition-home.mjs');
  const [x, y, z] = landing;
  const cells = [cell(x, y - 1, z, base), cell(x, y, z, type), cell(x, y + 1, z, top)];
  const cut = [];
  let at = start;
  let lookedAt;
  const state = () => ({ inWorld: true, onGround: true, health: 20,
    position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 },
    crosshair: lookedAt && { pos: lookedAt, block: cells.find(block => block.y === lookedAt[1])?.b } });
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [] };
      case 'look': lookedAt = args.at; return {};
      case 'observe': return state();
      case 'break_block':
        assert.ok(args.maxTicks >= 150);
        cut.push(args.pos);
        return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, landing);
        at = landing;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const options = { anchor: landing, allowCeiling: true, allowHandRock: true };
  assert.equal(await cutScoutingFoothold(action, state(), { ...options, rejectedClimbs: new Set() }), true);
  assert.deepEqual(cut, [[x, y + 1, z], landing]);
  at = start;
  assert.equal(await cutScoutingFoothold(action, state(), { ...options, allowHandRock: false, rejectedClimbs: new Set() }), false);
  cells.push(cell(x, y + 2, z, 'water'));
  assert.equal(await cutScoutingFoothold(action, state(), { ...options, rejectedClimbs: new Set() }), false);
  assert.equal(cut.length, 2);
});

test('a planned portal stair clears the lower face that hides the higher cut', async () => {
  const { cutScoutingFoothold } = await import('./expedition-home.mjs');
  const start = [14, 76, 197];
  const landing = [13, 77, 197];
  const upper = [13, 78, 197];
  const cells = [cell(14, 75, 197), cell(13, 76, 197, 'dirt'),
    cell(...landing, 'dirt'), cell(...upper, 'dirt')];
  let at = start;
  let looked;
  const cut = [];
  const state = () => ({
    inWorld: true, onGround: true, health: 20,
    position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 },
    crosshair: looked && { pos: !cut.length && String(looked) === String(upper) ? landing : looked,
      block: 'minecraft:dirt' },
  });
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [] };
      case 'look': looked = args.at; return {};
      case 'observe': return state();
      case 'break_block': cut.push(args.pos); return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, landing);
        assert.deepEqual(cut, [landing, upper]);
        at = landing;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await cutScoutingFoothold(action, state(), { anchor: landing, landing, allowCeiling: true,
    rejectedClimbs: new Set(), protectedDog: start }));
});

test('a planned portal stair clears the overhead block hiding the far cut', async () => {
  const { cutScoutingFoothold } = await import('./expedition-home.mjs');
  const start = [13, 75, 197];
  const landing = [12, 76, 197];
  const upper = [12, 77, 197];
  const ceiling = [13, 77, 197];
  const cells = [cell(13, 74, 197), cell(12, 75, 197, 'stone'),
    ...[landing, upper, ceiling].map(pos => cell(...pos, 'dirt'))];
  let at = start;
  let looked;
  const cut = [];
  const state = () => ({
    inWorld: true, onGround: true, health: 20,
    position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 },
    crosshair: looked && { pos: String(looked) === String(upper) && !cut.some(pos => String(pos) === String(ceiling))
      ? ceiling : looked,
      block: 'minecraft:dirt' },
  });
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [] };
      case 'look': looked = args.at; return {};
      case 'observe': return state();
      case 'break_block': cut.push(args.pos); return { broken: true };
      case 'go_to': at = args.pos; return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await cutScoutingFoothold(action, state(), { anchor: landing, landing, allowCeiling: true,
    rejectedClimbs: new Set(), protectedDog: [14, 75, 197] }));
  assert.deepEqual(cut, [landing, ceiling, upper]);
  assert.deepEqual(at, landing);
});

test('a cave mouth stays in the ascent plan until it has multiple open exits', async () => {
  const { hasOpenTerrace } = await import('./expedition-navigation.mjs');
  const here = [3, 72, -9];
  const shelf = [cell(4, 71, -9, 'dirt'), cell(3, 71, -10, 'dirt'), cell(3, 74, -10, 'grass_block'),
    cell(3, 70, -8, 'stone')];
  assert.equal(hasOpenTerrace(shelf, here), false);
  assert.equal(hasOpenTerrace([...shelf, cell(2, 72, -9, 'grass_block')], here), true);
});

test('P82Ls3: finish a canopy drop before handing movement back to the watcher', async () => {
  const { descendExpeditionCanopy } = await import('./expedition-home.mjs');
  const { controllerWheelReason } = await import('./expedition-wheel.mjs');
  const player = { inWorld: true, health: 20, onGround: true, position: { x: -22.55, y: 78, z: -127.48 } };
  let cut = false;
  let airborne = true;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: [cell(-23, 77, -128, 'oak_leaves'), cell(-23, 76, -128)] };
    if (name === 'break_block') {
      assert.deepEqual(args.pos, [-23, 77, -128]);
      cut = true;
      return { broken: true };
    }
    assert.equal(name, 'observe');
    assert.ok(cut && controllerWheelReason(), 'The watcher could turn the scout before the landing was checked');
    const onGround = !airborne;
    airborne = false;
    return { ...player, onGround, position: { ...player.position, y: onGround ? 77 : 77.7 } };
  };
  const landed = await descendExpeditionCanopy(action, player);
  assert.equal(landed?.position.y, 77);
  assert.equal(controllerWheelReason(), undefined);
});

test('iySSqQ: descend a stalk one verified bamboo segment at a time', async () => {
  const { canopyLanding } = await import('./expedition-navigation.mjs');
  const { descendExpeditionCanopy } = await import('./expedition-home.mjs');
  const start = [-48, 72, -16];
  const bamboo = [69, 70, 71].map(y => cell(-48, y, -16, 'bamboo'));
  let height = 72;
  const observe = () => ({ position: { x: -47.5, y: height, z: -15.5 },
    inWorld: true, onGround: true, health: 20 });
  const cuts = [];
  const action = async (name, args) => {
    if (name === 'observe') return observe();
    if (name === 'get_blocks') return { cells: bamboo.filter(block => block.y < height) };
    if (name === 'break_block') {
      cuts.push(args.pos);
      height--;
      return { broken: true };
    }
    assert.fail(`Unexpected action: ${name}`);
  };

  const firstStep = await descendExpeditionCanopy(action, observe());
  assert.equal(firstStep?.position.y, 71);
  const secondStep = await descendExpeditionCanopy(action, observe());
  assert.equal(secondStep?.position.y, 70);
  assert.deepEqual(cuts, [[-48, 71, -16], [-48, 70, -16]]);
  assert.equal(canopyLanding([bamboo[0], bamboo[2]], start, 20), null);
  assert.equal(canopyLanding([cell(-48, 70, -16, 'lava'), bamboo[2]], start, 20), null);
});

test('NjIPTc: step down solid mangrove roots and stop above the water', async () => {
  const { canopyLanding } = await import('./expedition-navigation.mjs');
  const { finishStarterCanopyDescent } = await import('./expedition-home.mjs');
  const roots = [64, 65, 66].map(y => cell(143, y, -65, 'mangrove_roots'));
  const column = [cell(143, 62, -65, 'water'), ...roots];
  let height = 67;
  const pose = () => ({ inWorld: true, onGround: true, health: 20,
    position: { x: 143.54, y: height, z: -64.49 } });
  const cuts = [];
  const action = async (name, args) => {
    if (name === 'observe') return pose();
    if (name === 'get_blocks') return { cells: column.filter(block => block.y < height) };
    assert.equal(name, 'break_block');
    cuts.push(args.pos);
    height--;
    return { broken: true };
  };
  const final = await finishStarterCanopyDescent(action, pose());
  assert.deepEqual(cuts, [[143, 66, -65], [143, 65, -65]]);
  assert.equal(final.position.y, 65);
  assert.equal(canopyLanding([...column, cell(142, 66, -65, 'water')], [143, 67, -65], 20), null);
  assert.equal(canopyLanding([roots[1], cell(143, 66, -65, 'muddy_mangrove_roots')], [143, 67, -65], 20), null);
});

test('r67aTY keeps the last leaf when every exit at head height is blocked', async () => {
  const { canopyLanding } = await import('./expedition-navigation.mjs');
  const start = [-634, 69, -84];
  const shaft = [cell(-634, 68, -84, 'dark_oak_leaves'), cell(-634, 67, -84, 'grass_block'),
    cell(-635, 69, -84, 'dark_oak_leaves'), cell(-633, 69, -84, 'dark_oak_leaves'),
    cell(-634, 69, -85, 'dark_oak_leaves'), cell(-634, 69, -83, 'dark_oak_leaves')];
  assert.equal(canopyLanding(shaft, start, 20), null);
  assert.deepEqual(canopyLanding(shaft.slice(0, -1), start, 20), [-634, 68, -84]);
});

test('canopy drops are measured to the top of the landing block and reject hazardous floors', async () => {
  const { canopyLanding } = await import('./expedition-navigation.mjs');
  const start = [160, 78, 161];
  const support = cell(160, 77, 161, 'birch_leaves');
  const floor = cell(160, 73, 161, 'birch_log');
  assert.deepEqual(canopyLanding([support, floor], start, 20), [160, 74, 161]);
  assert.equal(canopyLanding([support, floor], start, 12), null);
  assert.equal(canopyLanding([support, { ...floor, y: 72 }], start, 20), null);
  assert.equal(canopyLanding([support, floor, cell(160, 75, 161, 'water')], start, 20), null);
});

test('KCaryl: keep the log that holds back water above the wool scout landing', async () => {
  const { descendExpeditionCanopy } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: 9.500635, y: 63, z: 350.459836 } };
  const cells = [cell(9, 61, 350, 'dirt'), cell(9, 62, 350, 'oak_log'),
    cell(10, 62, 350, 'water'), cell(10, 62, 351, 'water')];
  const cuts = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') {
      return { cells: cells.filter(block => [block.x, block.y, block.z].every((axis, i) =>
        Math.abs(axis - args.center[i]) <= Math.floor(args.size[i] / 2))) };
    }
    assert.equal(name, 'break_block');
    cuts.push(args.pos);
    return { broken: false };
  };

  assert.equal(await descendExpeditionCanopy(action, player), null);
  assert.deepEqual(cuts, []);
});

test('the wool scout drops through wildflowers onto grass in 76OYeb', async () => {
  const { descendExpeditionCanopy } = await import('./expedition-home.mjs');
  const support = [-128, 66, -84];
  const cells = [cell(-128, 62, -84, 'dirt'), cell(-128, 63, -84, 'grass_block'),
    cell(-128, 64, -84, 'wildflowers'), cell(...support, 'birch_leaves')];
  let player = { inWorld: true, onGround: true, health: 20,
    position: { x: -127.52576, y: 67, z: -83.49959 } };
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_blocks') {
      assert.deepEqual(args.center, [-128, 65, -84]);
      assert.deepEqual(args.size, [3, 7, 3]);
      return { cells };
    }
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, support);
    player = { ...player, position: { ...player.position, y: 64 } };
    return { broken: true };
  };

  const landed = await descendExpeditionCanopy(action, player, { maxDrop: 3 });

  assert.equal(landed?.position.y, 64);
});

test('a wool scout clears snow before cutting the support over a surveyed landing', async () => {
  const { descendExpeditionCanopy } = await import('./expedition-home.mjs');
  const snow = [63, 91, 106];
  const support = [63, 90, 106];
  const cells = [cell(...snow, 'snow'), cell(...support, 'spruce_leaves'), cell(63, 88, 106, 'spruce_leaves')];
  let player = {
    inWorld: true, onGround: true, health: 20,
    position: { x: 63.548, y: 91, z: 106.501 },
  };
  const cuts = [];
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_blocks') return { cells };
    assert.equal(name, 'break_block');
    cuts.push(args.pos);
    if (args.pos.join(',') === snow.join(',')) return { broken: true };
    assert.deepEqual(args.pos, support);
    if (cuts.length === 1) return { status: 'blocked', blockedAt: snow };
    player = { ...player, position: { ...player.position, y: 89 } };
    return { broken: true };
  };

  const landed = await descendExpeditionCanopy(action, player, { maxDrop: 3 });

  assert.deepEqual(cuts, [snow, support]);
  assert.equal(landed?.position.y, 89);
});

test('starter crafting waits until verified short landings reach the ground below a tall trunk (mJqRvw)', async () => {
  const { finishStarterCanopyDescent } = await import('./expedition-home.mjs');
  const x = 14;
  const z = -127;
  const ground = 70;
  const top = 85;
  const trunk = new Set(Array.from({ length: top - ground }, (_, offset) => ground + offset));
  let player = { inWorld: true, onGround: true, health: 20, position: { x: x + 0.5, y: top, z: z + 0.5 } };
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_blocks') {
      const bottom = args.center[1] - Math.floor(args.size[1] / 2);
      const ceiling = bottom + args.size[1];
      const cells = [...trunk].filter(y => y >= bottom && y < ceiling)
        .map(y => cell(x, y, z, 'spruce_log'));
      if (ground - 1 >= bottom && ground - 1 < ceiling) cells.push(cell(x, ground - 1, z, 'grass_block'));
      return { cells };
    }
    assert.equal(name, 'break_block');
    const nextY = player.position.y - 1;
    assert.deepEqual(args.pos, [x, nextY, z]);
    assert.ok(trunk.delete(nextY));
    player = { ...player, position: { ...player.position, y: nextY } };
    return { broken: true };
  };

  const landed = await finishStarterCanopyDescent(action, player);

  assert.equal(landed?.position.y, ground);
  assert.equal(trunk.size, 0);
});

test('a stranded full-health starter can drop from the spawn canopy to a verified forest floor', async () => {
  const { canopyLanding } = await import('./expedition-navigation.mjs');
  const start = [0, 80, 21];
  const leaves = cell(0, 79, 21, 'oak_leaves');
  const grass = cell(0, 73, 21);
  const litter = cell(0, 74, 21, 'leaf_litter');
  const recovery = { starterRecovery: true };
  assert.equal(canopyLanding([leaves, grass, litter], start, 20), null);
  assert.deepEqual(canopyLanding([leaves, grass, litter], start, 20, recovery), [0, 74, 21]);
  assert.equal(canopyLanding([leaves, grass, litter], start, 17, recovery), null);
  assert.equal(canopyLanding([leaves, grass, cell(0, 74, 21, 'water')], start, 20, recovery), null);
  assert.equal(canopyLanding([leaves, { ...grass, y: 72 }], start, 20, recovery), null);
});

test('a stranded starter crosses surveyed canopy footing after dusk (IFxRfN)', async () => {
  const { descendExpeditionCanopy } = await import('./expedition-home.mjs');
  const player = {
    inWorld: true, onGround: true, health: 20, threats: [], timeOfDay: 13529,
    position: { x: 0.5, y: 84, z: 0.5 },
  };
  const here = [0, 84, 0];
  const branch = [0, 84, -2];
  const cells = [0, -1, -2].flatMap(z => [
    cell(0, 83, z, 'spruce_leaves'), cell(0, 84, z, 'snow'),
  ]);
  const arrived = { ...player, position: { x: 0.5, y: 84, z: -1.5 } };
  const action = async (name, args) => {
    if (name === 'get_blocks') {
      return { cells: cells.filter(({ z }) => Math.abs(z) <= Math.floor(args.size[2] / 2)),
        stats: { unloadedChunks: 0 } };
    }
    if (name === 'observe') return arrived;
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, branch);
    return { arrived: true, position: Object.values(arrived.position) };
  };

  assert.equal(await descendExpeditionCanopy(action, player, {
    starterRecovery: true, visited: [here], toward: [-19, 71, -6], rejected: new Set(),
  }), arrived);
});

test('a starter stranded over a long drop walks onto a surveyed branch toward timber', async () => {
  const { stepOffStarterCanopy } = await import('./expedition-home.mjs');
  const here = [16, 76, 0];
  const branch = [16, 75, -1];
  const timber = [16, 74, -2];
  const player = { position: { x: 16.5, y: 76, z: 0.5 } };
  const cells = [
    cell(16, 75, 0, 'oak_leaves'),
    cell(16, 65, 0),
    cell(16, 78, -1, 'oak_leaves'),
    cell(16, 74, -1, 'oak_leaves'),
    cell(...timber, 'oak_log'),
    cell(16, 75, -2, 'oak_leaves'),
    cell(16, 72, 1),
  ];
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    assert.equal(name, 'go_to');
    moves.push(args.pos);
    return { arrived: true, position: args.pos };
  };
  assert.equal(await stepOffStarterCanopy(action, player, [here], timber, new Set()), true);
  assert.deepEqual(moves, [branch]);
  cells.shift();
  assert.equal(await stepOffStarterCanopy(action, player, [here], timber, new Set()), false);
  assert.deepEqual(moves, [branch]);
});

test('a starter scout steps back onto the leaf supporting its overhanging feet', async () => {
  const { stepOffStarterCanopy } = await import('./expedition-home.mjs');
  const start = { x: 0.336, y: 83, z: -0.110 };
  const cells = [cell(0, 82, 0, 'oak_leaves'), cell(0, 81, -1, 'oak_leaves')];
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'move') {
      assert.equal(args.sneak, true);
      assert.equal(args.forward, true);
      assert.ok(args.yaw < 0 && args.yaw > -25, 'Step toward the surveyed supporting leaf');
      moves.push(args);
      return {};
    }
    assert.equal(name, 'observe');
    return { inWorld: true, onGround: true, health: 20, position: { x: 0.45, y: 83, z: 0.3 } };
  };

  assert.equal(await stepOffStarterCanopy(action, { position: start }, [[0, 83, -1]], undefined, new Set()), true);
  assert.equal(moves.length, 1);
  assert.equal(await stepOffStarterCanopy(action, { position: { ...start, z: -0.4 } },
    [[0, 83, -1]], undefined, new Set()), false);
  assert.equal(moves.length, 1);
});

test('canopy descent waits for the scout to land after picking up wood', async () => {
  const { descendExpeditionCanopy } = await import('./expedition-home.mjs');
  const player = {
    inWorld: true, onGround: false, health: 20,
    position: { x: 529.545, y: 84.407, z: 192.451 },
  };
  const column = [cell(529, 83, 192, 'birch_log'), cell(529, 82, 192, 'birch_log')];
  let observation = player;
  let polls = 0;
  const cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        if (++polls === 2) observation = { ...player, onGround: true, position: { ...player.position, y: 84 } };
        return observation;
      case 'get_blocks':
        assert.equal(observation.onGround, true);
        assert.deepEqual(args.center, [529, 82, 192]);
        return { cells: column };
      case 'break_block':
        assert.deepEqual(args.pos, [529, 83, 192]);
        cuts.push(args.pos);
        observation = { ...observation, position: { ...player.position, y: 83 } };
        return { broken: true };
      default: assert.fail(name);
    }
  };
  const landed = await descendExpeditionCanopy(action, player);
  assert.equal(landed?.position.y, 83);
  assert.deepEqual(cuts, [[529, 83, 192]]);
});

test('a full-health starter can leave spruce leaves over a snowy forest floor', async () => {
  const { canopyLanding } = await import('./expedition-navigation.mjs');
  const start = [0, 74, -1];
  const leaves = cell(0, 73, -1, 'spruce_leaves');
  const grass = cell(0, 69, -1, 'grass_block');
  const snow = cell(0, 70, -1, 'snow');
  assert.deepEqual(canopyLanding([leaves, snow, grass], start, 20), [0, 70, -1]);
  assert.equal(canopyLanding([leaves, snow, grass], start, 12), null);
  assert.equal(canopyLanding([leaves, snow], start, 20), null);
  assert.equal(canopyLanding([leaves, cell(0, 70, -1, 'powder_snow'), grass], start, 20), null);
});

test('2Iahrm: finish close combat before switching from the sword to the bed', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const bed = 'minecraft:white_bed';
  const cells = [cell(25, 71, 97), cell(26, 71, 97)];
  const distances = [2.9, 2.7, 3.5];
  let fighting;
  const action = async name => {
    switch (name) {
      case 'observe': {
        const distance = distances.shift();
        fighting = Boolean(distance);
        return { position: { x: 23.52, y: 72, z: 98.64 }, onGround: true,
          threats: fighting ? [{ id: 786, type: 'minecraft:zombie', distance, lineOfSight: true }] : [] };
      }
      case 'get_inventory': return { slots: [{ id: bed, slot: 4, count: 1 }] };
      case 'select_slot':
        assert.equal(fighting, false, 'keep the sword out while defending');
        return { mainHand: { id: bed } };
      case 'get_blocks': return { cells };
      case 'look': return {};
      case 'interact_block':
        cells.push(cell(25, 72, 97, 'white_bed'), cell(26, 72, 97, 'white_bed'));
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await placeBeside(action, bed), [25, 72, 97]);
});

test('the starter bed can use two solid tiles covered in snow layers', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const bed = 'minecraft:black_bed';
  const foot = [2, 64, 0], head = [3, 64, 0];
  const blocks = [cell(2, 63, 0), cell(3, 63, 0), cell(...foot, 'snow'), cell(...head, 'snow')];
  const cleared = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [{ id: bed, slot: 3, count: 1 }] };
      case 'select_slot': return { mainHand: { id: bed } };
      case 'observe': return { position: { x: 0.5, y: 64, z: 0.5 }, onGround: true };
      case 'get_blocks': return { cells: blocks };
      case 'look': return {};
      case 'break_block': {
        const index = blocks.findIndex(({ x, y, z, b }) => b === 'minecraft:snow'
          && String([x, y, z]) === String(args.pos));
        assert.ok(index >= 0, 'Only remove the snow covering the bed');
        blocks.splice(index, 1);
        cleared.push(args.pos);
        return { broken: true };
      }
      case 'interact_block':
        assert.deepEqual(args, { pos: [2, 63, 0], face: 'up' });
        assert.deepEqual(cleared, [foot, head]);
        blocks.push(cell(...foot, 'black_bed'), cell(...head, 'black_bed'));
        return { success: true };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await placeBeside(action, bed), foot);
});

test('a bed carried out of a dip is placed from the nearest dry shelf', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const bed = 'minecraft:white_bed';
  const start = [630, 75, 252];
  const shelf = [631, 76, 252];
  const blocks = [cell(630, 74, 252), cell(631, 75, 252), cell(629, 75, 251, 'crafting_table')];
  for (let x = 629; x <= 634; x++) {
    for (let z = 247; z <= 250; z++) blocks.push(cell(x, 76, z));
  }
  let stance = start;
  const moves = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [{ id: bed, slot: 3, count: 1 }] };
      case 'select_slot': return { mainHand: { id: bed } };
      case 'observe': {
        const [x, y, z] = stance;
        return { inWorld: true, onGround: true, health: 20, position: { x: x + 0.5, y, z: z + 0.5 } };
      }
      case 'get_blocks': return { cells: blocks, stats: { unloadedChunks: 0 } };
      case 'go_to':
        moves.push(args.pos);
        stance = args.pos;
        return { arrived: true, position: args.pos };
      case 'look': return {};
      case 'interact_block': {
        assert.deepEqual(stance, shelf);
        const [x, y, z] = args.pos;
        assert.equal(y, 76);
        assert.equal(args.face, 'up');
        blocks.push(cell(x, y + 1, z, 'white_bed'), cell(x, y + 1, z - 1, 'white_bed'));
        return { success: true };
      }
      default: assert.fail(name);
    }
  };
  assert.equal((await placeBeside(action, bed))[1], 77);
  assert.deepEqual(moves, [shelf]);
});

test('gravel placement requires a server block before the miner reuses the material', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const gravel = 'minecraft:gravel';
  const pos = [2, 64, 0];
  for (const { persisted, acknowledged } of [
    { persisted: false, acknowledged: true },
    { persisted: true, acknowledged: true },
    { persisted: true, acknowledged: false },
  ]) {
    let carried = 2;
    let placements = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [{ id: gravel, slot: 3, count: carried }] };
        case 'select_slot': return { mainHand: { id: gravel } };
        case 'observe': return { position: { x: 0.5, y: 64, z: 0.5 }, onGround: true };
        case 'get_blocks':
          return { cells: args.size[0] === 1 ? (persisted ? [cell(...pos, 'gravel')] : []) : [cell(2, 63, 0)] };
        case 'place_block':
          assert.deepEqual(args.pos, pos);
          placements++;
          carried--;
          return { placed: acknowledged, blockAtPos: gravel };
        case 'get_entities': return { entities: [] };
        default: assert.fail(name);
      }
    };
    if (persisted) assert.deepEqual(await placeBeside(action, gravel), pos);
    else await assert.rejects(placeBeside(action, gravel), /without leaving a confirmed block/);
    assert.equal(placements, 1);
  }
});

test('a wool scout takes a checked canopy descent before walking farther along the leaves', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const terrain = [
    cell(26, 74, -44, 'spruce_leaves'),
    cell(25, 74, -44, 'spruce_leaves'),
    cell(24, 74, -44, 'spruce_leaves'),
    cell(26, 71, -44, 'grass_block'),
  ];
  const player = { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 1991,
    position: { x: 26.5, y: 75, z: -43.5 } };
  let descended = false;
  const action = async name => {
    switch (name) {
      case 'get_inventory':
        return { slots: descended ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe': return player;
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells: terrain, stats: { unloadedChunks: 0 } };
      case 'go_to': assert.fail('The visible landing should take priority over another canopy walk');
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, async () => {
    descended = true;
    return { ...player, position: { ...player.position, y: 72 } };
  }), 'white');
});

test('a false drop warning can only nudge onto the verified one-block quarry stair', async () => {
  const { reachQuarryLanding } = await import('./expedition-home.mjs');
  const landing = [488, 64, 284];
  const safe = [cell(488, 63, 284, 'stone')];
  for (const blocks of [safe, [], [...safe, cell(488, 64, 284, 'water')]]) {
    let moved = false;
    const action = async (name, args) => {
      if (name === 'go_to') return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped' };
      if (name === 'observe') return {
        inWorld: true, onGround: true, health: 20,
        position: moved ? { x: 488.5, y: 64, z: 284.5 } : { x: 488.13, y: 65, z: 284.5 },
      };
      if (name === 'get_blocks') return { cells: blocks };
      assert.equal(name, 'move');
      assert.equal(args.ticks, 1);
      moved = true;
      return {};
    };
    assert.equal(await reachQuarryLanding(action, landing), blocks === safe);
    assert.equal(moved, blocks === safe);
  }
});

test('the wool scout keeps the flock bearing briefly when the next scan loses sight of it', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const ridge = Array.from({ length: 48 }, (_, index) => cell(index, 63, 0, 'stone'));
  const sheep = { id: 72, type: 'minecraft:sheep', pos: [68.5, 64, 0.5], distance: 68 };
  let x = 0;
  let walks = 0;
  let lastScanHadSheep = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: walks >= 3 ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20,
        position: { x: x + 0.5, y: 64, z: 0.5 } };
      case 'get_entities':
        if (args.type === 'minecraft:polar_bear') return { entities: [] };
        assert.equal(args.type, 'sheep');
        lastScanHadSheep = walks === 0;
        return { entities: lastScanHadSheep ? [sheep] : [] };
      case 'get_blocks': {
        const meadow = Array.from({ length: 12 }, (_, index) => cell(x, 63, index + 1, 'grass_block'));
        return { cells: [...meadow, ...ridge.filter(block => Math.abs(block.x - x) <= 11)] };
      }
      case 'go_to': {
        assert.ok(args.pos[0] > x && args.pos[2] === 0,
          `Retain the observed bearing after ${walks} walks: ${x},0 → ${args.pos}`);
        assert.equal(lastScanHadSheep, walks === 0);
        x = args.pos[0];
        walks++;
        return { arrived: true, position: [x + 0.5, 64, 0.5] };
      }
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('The flock has a dry approach')), 'white');
  assert.equal(walks, 3);
});

test('short steps that close on a lost flock keep its bearing at the next fork (ZQ8OI1)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const sheep = { id: 6005, type: 'minecraft:sheep', pos: [121.56, 69.84, 79.47], distance: 70.32 };
  const trail = [[100, 12], [101, 12], [101, 15], [102, 15], [102, 16], [103, 16], [103, 17], [104, 17]];
  const cells = [...trail, [101, 13], [101, 14], [104, 18], [104, 19], [104, 20], [104, 21]]
    .map(([x, z]) => cell(x, 66, z, 'stone'));
  for (let x = 105; x <= 114; x++) cells.push(cell(x, 66, 18));
  let walk = 0;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: walk === trail.length ? [{ id: 'minecraft:brown_wool', count: 3 }] : [] };
    const [x, z] = trail[walk];
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
      position: { x: x + 0.5, y: 67, z: z + 0.5 } };
    if (name === 'get_entities') return { entities: args.type === 'sheep' && !walk ? [sheep] : [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'go_to') {
      const [tx, tz] = trail[++walk] ?? [104, 21];
      assert.deepEqual(args.pos, [tx, 67, tz]);
      return { arrived: true, position: [tx + 0.5, 67, tz + 0.5], player: { onGround: true } };
    }
    assert.fail(name);
  };
  assert.equal(await gatherWool(action, () => assert.fail('Dry approach')), 'brown');
});

test('the wool scout switches flocks after an unsuccessful hunt below a ledge', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const lower = { id: 71, type: 'minecraft:sheep', pos: [4.5, 60, 0.5], distance: 5.66 };
  const other = { id: 70, type: 'minecraft:sheep', pos: [-28.5, 64, 0.5], distance: 29 };
  const floor = Array.from({ length: 23 }, (_, i) => cell(i - 11, 63, 0));
  let surveyingLowerSheep = false;
  let reachedOtherApproach = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: reachedOtherApproach ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20,
        position: { x: 0.5, y: 64, z: 0.5 } };
      case 'get_entities':
        surveyingLowerSheep = args.type === 'minecraft:sheep';
        return { entities: surveyingLowerSheep ? [lower] : [lower, other] };
      case 'get_blocks': {
        if (!surveyingLowerSheep) return { cells: floor };
        surveyingLowerSheep = false;
        return { cells: [cell(0, 63, 0)] };
      }
      case 'look': return {};
      case 'go_to':
        assert.ok(args.pos[0] < 0, 'Look for another flock when the lower sheep could not be reached');
        reachedOtherApproach = true;
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('The player is on dry ground')), 'white');
});

test('an empty early-game food reserve can reroute the search toward a distant pig', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, health: 20, food: 6, position: { x: 0.5, y: 64, z: 0.5 } };
  const ground = Array.from({ length: 9 }, (_, x) => cell(x, 63, 0));
  let moved = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: moved ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe': return player;
      case 'get_entities':
        if (args.type === 'sheep') return { entities: [] };
        assert.ok(args.radius >= 12, 'The pig is outside the old six-block backup search');
        return { entities: [{ id: 1, type: 'minecraft:pig', distance: 12, pos: [12, 64, 0] }] };
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        assert.ok(args.pos[0] > 0);
        moved = true;
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('The pig is reachable'), () => assert.fail('Forage by local rules')), 'white');
  assert.ok(moved);
});

test('eKICcJ: only urgent hunger warrants chasing the same escaped food again while scouting wool', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  for (const food of [14, 8]) {
    const rabbit = { id: 4, type: 'minecraft:rabbit', pos: [-86.1, 91, -134.9], distance: 5.74 };
    const player = { inWorld: true, onGround: true, health: 20, food, position: { x: -91.508, y: 90, z: -136.782 } };
    const cells = Array.from({ length: 15 }, (_, i) => cell(-92, 89, -144 + i));
    let searches = 0;
    let hunts = 0;
    const action = async (name, args) => {
      switch (name) {
        // h2sQ9W: stay in range through several cooldowns. The same meal cannot keep restarting the search.
        case 'get_inventory': return { slots: searches >= 13 ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
        case 'observe': return player;
        case 'get_entities':
          if (args.type === rabbit.type) hunts++; // Escaped before the hunt could close in.
          if (args.type) return { entities: [] };
          searches++;
          return { entities: [rabbit] };
        case 'get_blocks': return { cells };
        case 'look': return {};
        case 'go_to': return { arrived: true, position: args.pos };
        default: assert.fail(name);
      }
    };
    await gatherWool(action, async () => false);
    assert.equal(hunts, food === 14 ? 1 : 2);
  }
});

test('YbGnpA: only urgent hunger turns the wool scout away from a flock for backup food', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const sheep = { id: 467, type: 'minecraft:sheep', pos: [-45.71, 102, 106.45], distance: 61.74 };
  const rabbit = { id: 25, type: 'minecraft:rabbit', pos: [-1.48, 86, 58.17], distance: 9.37 };
  const cells = Array.from({ length: 11 }, (_, i) => cell(-1, 85, 59 + i));
  async function firstWalk(food) {
    const player = { inWorld: true, onGround: true, health: 20, food, position: { x: -0.493, y: 86, z: 67.5 } };
    let waypoint;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: waypoint ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
        case 'observe': return player;
        case 'get_entities': return { entities: args.type === 'sheep' ? [sheep] : args.type ? [] : [rabbit] };
        case 'get_blocks': return { cells };
        case 'look': return {};
        case 'go_to':
          waypoint = args.pos;
          return { arrived: true, position: waypoint };
        default: assert.fail(name);
      }
    };
    await gatherWool(action, async () => false);
    return waypoint;
  }
  assert.deepEqual(await firstWalk(15), [-1, 86, 69]);
  assert.deepEqual(await firstWalk(8), [-1, 86, 59]);
});

test('YJDwWy: skip a sideways pig chase while closing on sheep with 15 food', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 15, position: { x: 811.35, y: 71, z: 576.5 } };
  const sheep = { id: 4194, type: 'minecraft:sheep', pos: [816.24, 71, 558.18], distance: 18.93 };
  const pig = { id: 2491, type: 'minecraft:pig', pos: [813.75, 72, 576.78], distance: 2.45 };
  const cells = Array.from({ length: 9 }, (_, i) => cell(811, 70, 576 - i));
  let waypoint;
  await gatherWool(async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: waypoint ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe': return player;
      case 'get_entities':
        assert.notEqual(args.type, pig.type, 'started a pig hunt');
        return { entities: args.type === 'sheep' ? [sheep] : args.type ? [] : [pig] };
      case 'get_blocks': return { cells };
      case 'look': return {};
      case 'go_to':
        waypoint = args.pos;
        return { arrived: true, position: waypoint };
      default: assert.fail(name);
    }
  }, async () => false);
  assert.ok(waypoint[2] < 576);
});

test('gjUrAO: the wool scout heads toward food on the surface instead of a chicken below it', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 15,
    position: { x: -9.50046, y: 67, z: 13.41946 } };
  const chickens = [
    { id: 11, type: 'minecraft:chicken', pos: [-9.07, 58, 5.23], distance: 12.24 },
    { id: 12, type: 'minecraft:chicken', pos: [-26.22, 66, 30.15], distance: 23.61 },
  ];
  const floor = [
    cell(-11, 66, 13), ...[9, 10, 11, 12, 13].map(z => cell(-12, 65, z)),
    ...[13, 14, 15, 16, 17, 18].map(z => cell(-10, 66, z)),
    ...[-10, -11, -12, -13, -14, -15].map(x => cell(x, 65, 20)), cell(-10, 65, 19),
  ];
  const walked = new Error('Recorded the first scouting walk');
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'observe': return player;
      case 'get_entities': return { entities: args.type ? [] : chickens };
      case 'get_blocks': return { cells: floor };
      case 'look': return {};
      case 'go_to':
        assert.deepEqual(args.pos, [-10, 66, 20]);
        throw walked;
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false), error => error === walked);
});

test('r67aTY: step up to exposed torch coal on a short dry path and skip an unsafe face', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 19, timeOfDay: 3442,
    dimension: 'minecraft:overworld', position: { x: -435.5, y: 75, z: -136.5 }, threats: [] };
  const ground = Array.from({ length: 11 }, (_, i) => cell(-436 + i, 74, -137, 'stone'));
  for (const hazard of [false, true]) {
    const cells = [...ground, cell(-436, 74, -138, 'stone'), cell(-436, 75, -139, 'stone'),
      cell(-436, 75, -140, 'coal_ore'), cell(-436, 76, -140, 'coal_ore')];
    if (hazard) cells.push(cell(-437, 76, -140, 'lava'));
    const walks = [];
    const action = async (name, args) => {
      if (name === 'observe') return player;
      if (name === 'look') return {};
      assert.equal(name, 'go_to');
      walks.push(args.pos);
      return { arrived: true };
    };
    await stepOut(action, player, [], undefined, 'grass', new Set(), undefined, undefined, 90,
      { volume: { cells }, needTorchCoal: true, preferPasture: true });
    assert.deepEqual(walks, [hazard ? [-426, 75, -137] : [-436, 76, -139]]);
  }
});

test('eKICcJ, SARAuu: take one exposed coal for a shelter torch without leaving the wool route', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  async function scout({ torch, hazard, sheep, noPick, roof } = {}) {
    const stock = [{ id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, maxDamage: 59 },
      { id: 'minecraft:stick', slot: 7, count: 1 }, { id: 'minecraft:spruce_planks', slot: 8, count: 5 }];
    if (noPick) stock.shift();
    if (torch) stock.push({ id: 'minecraft:torch', slot: 4, count: 1 });
    const floor = Array.from({ length: 9 }, (_, i) => cell(-122 - i, 90, -122, 'coal_ore'));
    const ore = cell(-122, 91, -122, 'coal_ore');
    if (roof) floor.push(cell(-122, 92, -122, roof));
    if (hazard) floor.push(cell(-122, 91, -123, hazard));
    let aim, hand;
    const cuts = [];
    const walked = new Error('Resumed scouting');
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', health: 20, food: 19,
          timeOfDay: 2045, onGround: true, position: { x: -122.43, y: 91, z: -121.5 },
          crosshair: aim && { type: 'block', pos: aim, block: ore.b } };
        case 'get_inventory':
          if (roof && cuts.length && !stock.some(s => s.id === 'minecraft:coal')) {
            stock.push({ id: 'minecraft:coal', slot: 2, count: 1 });
          }
          return { slots: stock, mainHand: hand };
        case 'get_blocks': return { cells: cuts.length ? floor : [...floor, ore] };
        case 'get_entities':
          if (args.type === 'item' && cuts.length && !stock.some(s => s.id === 'minecraft:coal')) {
            return { entities: [{ id: 4, item: { id: 'minecraft:coal' }, pos: [-121.5, 91.15, -121.5] }] };
          }
          return { entities: sheep && args.type === 'sheep'
            ? [{ id: 8, type: 'minecraft:sheep', pos: [-122 - sheep, 91, -122], distance: sheep }] : [] };
        case 'look': aim = args.at; return {};
        case 'select_slot': hand = stock.find(slot => slot.slot === args.slot); return { mainHand: hand };
        case 'break_block':
          assert.equal(hand.id, 'minecraft:wooden_pickaxe');
          cuts.push(args.pos);
          assert.deepEqual(args.pos, [-122, 91, -122]);
          return { broken: true };
        case 'go_to':
          if (args.entityId !== 4) throw walked;
          assert.ok(!roof, 'stay on the route when the coal is under stone');
          stock.push({ id: 'minecraft:coal', slot: 2, count: 1 });
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    await assert.rejects(gatherWool(action, async () => false), error => error === walked);
    assert.equal(stock.some(s => s.id === 'minecraft:coal'), cuts.length === 1);
    return cuts;
  }
  assert.deepEqual(await scout(), [[-122, 91, -122]]);
  assert.deepEqual(await scout({ noPick: true }), []);
  assert.deepEqual(await scout({ torch: true }), []);
  assert.deepEqual(await scout({ hazard: 'water' }), []);
  assert.deepEqual(await scout({ sheep: 15 }), []);
  assert.deepEqual(await scout({ sheep: 67, roof: 'gravel' }), []);
  assert.deepEqual(await scout({ sheep: 67, roof: 'stone', hazard: 'lava' }), []);
  assert.deepEqual(await scout({ sheep: 67, roof: 'stone' }), [[-122, 91, -122]]);
});

test('7HcYml: a hungry wool scout harvests and eats reachable berries before walking farther', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const bush = [-12, 64, -110];
  const berries = 'minecraft:sweet_berries';
  const player = { inWorld: true, onGround: true, dimension: 'minecraft:overworld',
    position: { x: -10.624, y: 64, z: -109.479 }, health: 17, food: 11, timeOfDay: 6844, threats: [] };
  const ground = [cell(...bush, 'sweet_berry_bush'), ...Array.from({ length: 5 }, (_, i) => cell(-11, 63, -110 + i))];
  let aimedAt;
  let stock = 0;
  let moved = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: moved ? [{ id: 'minecraft:white_wool', count: 3 }]
        : stock ? [{ id: berries, count: stock, slot: 0 }] : [{ id: 'minecraft:crafting_table', count: 1, slot: 1 }] };
      case 'observe': return { ...player, crosshair: aimedAt && { pos: aimedAt, block: 'minecraft:sweet_berry_bush' } };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells: ground, stats: { unloadedChunks: 0 } };
      case 'look': aimedAt = args.at; return {};
      case 'interact_block':
        assert.deepEqual(args.pos, bush);
        assert.deepEqual(aimedAt, bush);
        stock = 2;
        return { success: true };
      case 'select_slot': return { mainHand: { id: berries } };
      case 'use_item':
        assert.ok(stock > 0);
        stock--;
        player.food += 2;
        return { completed: true, food: player.food };
      case 'go_to':
        assert.equal(player.food, 15, 'Eat the reachable food before resuming the wool search');
        moved = true;
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, async () => false), 'white');
});

test('QPnnrX: a wounded wool scout collects and eats the adjacent melon before following the sheep', async () => {
  const { gatherWool, canRecoverDaylightFood } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, dimension: 'minecraft:overworld', timeOfDay: 699,
    health: 6.898778, food: 11, threats: [], position: { x: -50.54, y: 83, z: -55.52 } };
  const melon = [-52, 83, -57];
  const floor = [cell(-51, 82, -56), cell(-51, 82, -57), cell(-52, 82, -57, 'dirt'), cell(-51, 82, -55)];
  const sheep = { id: 3766, type: 'minecraft:sheep', pos: [-50.31, 83.06, -42.57], distance: 12.95 };
  const slices = { id: 'minecraft:melon_slice', count: 4, slot: 3 };
  let broken = false;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player };
      case 'get_inventory': return { slots: collected ? [slices] : [] };
      case 'get_entities': return { entities: args.type !== 'item' ? [sheep] : broken && !collected
        ? [{ id: 1, item: slices, pos: [-51.5, 83, -56.5] }] : [] };
      case 'get_blocks': return { cells: broken ? floor : [...floor, cell(...melon, 'melon')] };
      case 'look': player.crosshair = { pos: args.at, block: 'minecraft:melon' }; return {};
      case 'break_block':
        assert.deepEqual(args.pos, melon);
        broken = true;
        return { broken };
      case 'go_to':
        assert.ok(broken, 'Harvest the melon before walking farther');
        assert.equal(args.maxTicks, 22);
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        collected = String(args.pos) === String(melon);
        return { arrived: true, position: args.pos };
      case 'select_slot': assert.equal(args.slot, slices.slot); return { mainHand: slices };
      case 'use_item': return { completed: true, food: player.food += 2 };
      default: assert.fail(name);
    }
  };
  assert.equal(canRecoverDaylightFood({ ...player, threats: [{ distance: 9.9 }] }), false);
  assert.equal(canRecoverDaylightFood({ ...player, health: 3.898778 }), false);
  const ate = new Error('ate the slices');
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, async () => {
    if (player.food >= 18) throw ate;
  }), error => error === ate);
});

test('a hungry wool scout retreats from observed polar bears even when the threat list is empty', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 14, food: 6,
    position: { x: -89.5, y: 63, z: 55.5 }, threats: [] };
  const bears = [
    { id: 1, type: 'minecraft:polar_bear', distance: 3.7, pos: [-93.16, 63, 55.5] },
    { id: 2, type: 'minecraft:polar_bear', distance: 6.6, pos: [-96.1, 63, 55.5] },
  ];
  const shore = Array.from({ length: 15 }, (_, index) => cell(-97 + index, 62, 55, 'stone'));
  const reflexChanges = [];
  let retreated = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: retreated ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe': return player;
      case 'get_entities': return { entities: args.type === 'sheep' ? [] : bears };
      case 'get_blocks': return { cells: shore };
      case 'set_reflexes':
        if (args) reflexChanges.push(args.interruptOnDamage);
        return { interruptOnDamage: true };
      case 'go_to':
        assert.equal(args.maxTicks, 40, 'Do not take a normal scouting walk with a bear in pursuit');
        assert.ok(args.pos[0] > player.position.x);
        retreated = true;
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('The shore is dry')), 'white');
  assert.deepEqual(reflexChanges, [false, true]);
});

test('OOgxqt: scout around a bear just outside retreat range instead of walking back into it', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 5, threats: [],
    position: { x: 466.526, y: 79, z: 172.287 } };
  const bear = { id: 2910, type: 'minecraft:polar_bear', distance: 18.35, pos: [471.99, 82, 155.04] };
  const cells = Array.from({ length: 9 }, (_, i) => cell(466, 78, 164 + i, 'grass_block'));
  cells.push(cell(465, 78, 172), cell(464, 77, 172), cell(463, 76, 172), cell(462, 76, 172));
  let step;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: step ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe': return player;
      case 'get_entities': return { entities: args.radius >= bear.distance && args.type !== 'sheep' ? [bear] : [] };
      case 'get_blocks': return { cells };
      case 'go_to':
        step = args.pos;
        return { arrived: true, position: step };
      default: assert.fail(name);
    }
  };
  await gatherWool(action, () => assert.fail('Dry ground'));
  assert.ok(step[0] < 466, `Expected the west exit, got ${step}`);
});

test('a wool scout gives a stationary polar bear a wide berth before crossing the ice', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 14,
    position: { x: -155.5, y: 63, z: 108.5 }, threats: [] };
  const bear = { id: 9, type: 'minecraft:polar_bear', distance: 14.22, pos: [-169.55, 63, 108] };
  const ice = Array.from({ length: 23 }, (_, index) => cell(-166 + index, 62, 108, 'ice'));
  let checkedGroup = false;
  let avoided = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: avoided ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe': return player;
      case 'get_entities':
        if (args.type === 'sheep') return { entities: [] };
        if (args.radius === 19) checkedGroup = true;
        return { entities: [bear] };
      case 'get_blocks': return { cells: ice };
      case 'go_to':
        assert.ok(checkedGroup, 'Confirm the danger before taking another scouting step');
        assert.ok(args.pos[0] > player.position.x);
        avoided = true;
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('The ice is traversable')), 'white');
});

test('a wool scout gives bears room before hunger triggers a food search', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  // WR9z4m: combine the earlier well-fed vitals with the first logged bear group and its surveyed ice lane.
  const player = { inWorld: true, onGround: true, health: 20, food: 18,
    position: { x: -486.76186, y: 63, z: -617.41574 }, threats: [] };
  const bears = [
    { id: 1400, type: 'minecraft:polar_bear', distance: 5.56, pos: [-491.59, 63, -615.75] },
    { id: 1402, type: 'minecraft:polar_bear', distance: 6.96, pos: [-493.21, 63, -616.51] },
    { id: 1401, type: 'minecraft:polar_bear', distance: 7.37, pos: [-493.66, 63, -618.1] },
  ];
  const ice = Array.from({ length: 17 }, (_, index) => cell(-495 + index, 62, -618, 'ice'));
  let retreated = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [{ id: 'minecraft:mutton', count: 1 },
        { id: 'minecraft:black_wool', count: retreated ? 3 : 1 }] };
      case 'observe': return player;
      case 'get_entities': return { entities: args.type === 'sheep' ? [] : bears };
      case 'get_blocks': return { cells: ice };
      case 'set_reflexes': return { interruptOnDamage: true };
      case 'go_to':
        assert.equal(args.maxTicks, 40, 'Retreat before the next ordinary scouting walk');
        assert.ok(args.pos[0] > player.position.x);
        retreated = true;
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('The ice is traversable')), 'black');
});

test('a wool scout follows wider grass instead of descending onto a cliff ledge', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  // Ground heights from the 10:09:36 UTC survey in IKqYX4.
  const blocks = [cell(50, 100, -60)];
  const ledgeHeights = [99, 98, 97, 97, 96, 95, 95, 95, 95, 95, 95];
  ledgeHeights.forEach((y, i) => blocks.push(cell(50, y, -59 + i)));
  const ridgeHeights = [101, 102, 102, 103, 103, 103, 103, 103, 103, 103, 103];
  ridgeHeights.forEach((y, i) => {
    blocks.push(cell(51 + i, y, -60), cell(51 + i, y, -61));
  });
  let walked = false;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: walked ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
      position: { x: 50.29261, y: 101, z: -59.47286 } };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: blocks };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, [60, 104, -60]);
      walked = true;
      return { arrived: true, position: [60.5, 104, -59.5] };
    }
    assert.fail(name);
  };
  assert.equal(await gatherWool(action, () => assert.fail('The ridge is walkable')), 'white');
});

test('a wool scout leaves familiar pasture for fresh ground', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  // Reduced terrain and visits from jbBs4E at 19:52:21.578 UTC.
  const start = [109, 109, -14];
  const visited = [[115, 110, -14], start];
  const pasture = [cell(109, 108, -13), cell(109, 108, -12),
    cell(108, 108, -11), cell(109, 108, -11)];
  const ridge = Array.from({ length: 10 }, (_, i) => cell(110 + i, i < 4 ? 108 : 109, -14));
  const terrain = [...pasture, ...ridge, cell(119, 109, -15)];
  const next = dryWaypoint(terrain, start, visited, undefined, 'downhill',
    new Set(), undefined, undefined, { preferPasture: true });
  assert.deepEqual(next, [119, 110, -14]);
});

test('BJXoTM: follow the bank toward the oak over a climb in the opposite direction', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  // The two dry stretches after the river crossing, including their original heights.
  const start = [-49, 64, -12];
  const east = [64, 65, 65, 66, 67, 68, 68, 69, 69, 70];
  const west = [64, 63, 63, 63, 64, 64, 64, 64, 63];
  const cells = [cell(-49, 63, -12, 'terracotta'),
    ...east.map((y, i) => cell(-48 + i, y - 1, -12, 'terracotta')),
    ...west.map((y, i) => cell(-50 - i, y - 1, -12, 'terracotta'))];
  const trail = [[-48, 63, -11], [-49, 63, -11], start];
  const step = dryWaypoint(cells, start, trail, [-77, 71, -42], 'elevation');
  assert.ok(step[0] < start[0], 'Take the west bank toward the oak');
});

test('lhl5ln: follow the valley toward the oak instead of climbing back onto the same shelf', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  // Terracotta under the two routes at survey 81. The previous high point was at Y82.
  const cells = [
    ...[-21, -20, -19, -18].map(x => cell(x, 79, 4, 'terracotta')),
    cell(-18, 80, 5, 'terracotta'),
    ...[78, 77, 76, 73, 71].map((y, i) => cell(-19, y, 3 - i, 'terracotta')),
  ];
  const trail = [[-16, 81, 16], [-18, 81, 16], [-18, 82, 8], [-20, 81, 8],
    [-20, 81, 6], [-21, 80, 6], [-21, 80, 4]];
  const step = dryWaypoint(cells, trail.at(-1), trail, [-31, 103, -28], 'elevation',
    new Set(), undefined, undefined, { checkDropExit: true, maxDrop: 3 });
  assert.deepEqual(step, [-19, 80, 4], 'turn north at the opening before the path up the old shelf');
});

test('sRcOuP: take the clearing that extends the search past the old trail', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  // Two level routes at [16,70,-336]. The north clearing curves back toward the prior sweep.
  const start = [16, 70, -336];
  const recent = [[25, 70, -341], [25, 70, -338], [25, 70, -337], [25, 70, -336], [15, 70, -336], start];
  const trail = [[23, 70, -351], [25, 69, -351], ...recent];
  const cells = [
    [16, -337], [16, -338], [16, -339], [16, -340], [16, -341], [16, -342],
    [15, -342], [14, -342], [14, -343], [14, -344], [14, -345], [14, -346], [13, -346],
    [15, -336], [14, -336], [14, -335], [14, -334], [14, -333], [14, -332],
    [13, -332], [12, -332], [11, -332], [10, -332], [9, -332], [8, -332], [8, -333],
  ].map(([x, z]) => cell(x, 69, z));
  const scout = (visited, target) => dryWaypoint(cells, start, visited, target, 'grass',
    new Set(), undefined, undefined, { preferPasture: true, minimumRange: 4 });
  assert.deepEqual(scout(recent), [16, 70, -342]);
  assert.deepEqual(scout(trail), [14, 70, -336]);
  assert.deepEqual(scout(trail, [14, 70, -346]), [16, 70, -342]);
});

test('HXaKpC: take the snowy exit instead of circling back to grass by the ravine', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  // Two dry routes from the 07:58:58.415 survey. The grass at [119,62,37] is beside the old trail.
  const start = [114, 63, 30];
  const visited = [[122, 56, 30], [115, 60, 27], [116, 61, 27], [118, 62, 35], [114, 63, 34], start];
  const cells = [cell(113, 62, 30), cell(112, 62, 30), cell(115, 62, 30), cell(116, 61, 30)];
  for (const [x, y, z] of [
    [111, 63, 30], [110, 63, 30], [110, 63, 29], [110, 62, 28], [107, 62, 26], [106, 62, 26],
    [117, 62, 30], [118, 62, 30], [119, 62, 30], [119, 62, 31], [119, 63, 32], [119, 63, 33], [119, 62, 34],
  ]) cells.push(cell(x, y - 1, z), cell(x, y, z, 'snow'));
  for (const [x, z] of [[109, 28], [108, 28], [108, 27], [107, 27]]) {
    cells.push(cell(x, 61, z), cell(x, 64, z, 'spruce_leaves'));
  }
  cells.push(cell(119, 61, 35), cell(119, 61, 36), cell(119, 61, 37),
    cell(118, 61, 37), cell(120, 61, 37), cell(119, 61, 38));
  const scout = trail => dryWaypoint(cells, start, trail, undefined, 'grass', undefined, undefined, undefined,
    { preferPasture: true, minimumRange: 4 });
  assert.deepEqual(scout(visited), [110, 63, 30]);
  assert.deepEqual(scout([start]), [119, 62, 30], 'The same clearing is worth checking on a fresh start');
});

test('a wool scout continues beyond a searched clearing (8lFNgu)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  // Reduced 17:49:18 UTC survey. The scout had just walked east from [104, 84, -79].
  const cells = Array.from({ length: 12 }, (_, i) => cell(104 + i, 83, -79));
  for (let z = -78; z <= -68; z++) cells.push(cell(115, 83, z));
  cells.push(cell(104, 83, -80), cell(103, 83, -81), cell(104, 83, -81), cell(105, 83, -81),
    cell(104, 84, -81, 'large_fern'), cell(104, 85, -81, 'large_fern'), cell(105, 84, -81, 'snow'),
    cell(115, 84, -69, 'snow'), cell(115, 84, -68, 'snow'));
  const player = { inWorld: true, onGround: true, position: { x: 114.65, y: 84, z: -78.50 } };
  const visited = [[104, 84, -79], [114, 84, -79]];
  const action = async (name, args) => {
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, [115, 84, -79]);
    return { arrived: true, position: [115.5, 84, -78.5] };
  };
  assert.equal(await stepOut(action, player, visited, undefined, 'grass', new Set(), undefined, undefined, 90,
    { volume: { cells }, preferPasture: true }), true);
});

test('rPSzMy: scout fresh ground instead of returning beside the middle of a long walk', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 73, 0];
  const visited = [[-5, 73, 7], [5, 73, 7], start];
  const south = Array.from({ length: 7 }, (_, z) => cell(0, 72, z));
  south.push(cell(1, 72, 6), cell(-1, 72, 6));
  const west = Array.from({ length: 5 }, (_, x) => cell(-1 - x, 72, 0));
  const scout = cells => dryWaypoint(cells, start, visited, undefined, 'grass', undefined, undefined, undefined,
    { minimumRange: 4, preferPasture: true });
  assert.deepEqual(scout([...south, ...west]), [-5, 73, 0]);
  assert.ok(scout(south), 'The scout can still walk back when there is no other route');
});

test('yLE40r: turn onto fresh ground before walking across the middle of a previous search', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [-579, 68, -83];
  const visited = [[-574, 68, -77], [-574, 68, -84], [-583, 67, -83], start];
  const east = Array.from({ length: 11 }, (_, i) => cell(-579 + i, 67, -83));
  const north = Array.from({ length: 5 }, (_, i) => cell(-579, 67, -84 - i));
  const scout = cells => dryWaypoint(cells, start, visited, undefined, 'grass', undefined, undefined, undefined,
    { minimumRange: 4, preferPasture: true });
  assert.deepEqual(scout([...east, ...north]), [-579, 68, -88]);
  assert.deepEqual(scout(east), [-569, 68, -83]);
});

test('w2P5cE: leave a trail crossed mid-walk for the fresh rise west', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [-422, 72, 47];
  const visited = [[-422, 72, 50], [-422, 72, 40], [-424, 73, 44], [-414, 70, 47], start];
  const trail = Array.from({ length: 8 }, (_, i) => cell(-422, 71, 40 + i));
  trail.push(cell(-421, 71, 43), cell(-422, 72, 42, 'fern'));
  const rise = [cell(-423, 71, 47), cell(-424, 72, 47), cell(-425, 72, 47),
    cell(-426, 73, 47), cell(-427, 74, 47), cell(-428, 74, 47, 'snow_block')];
  const scout = cells => dryWaypoint(cells, start, visited, undefined, 'grass', undefined, undefined, undefined,
    { minimumRange: 4, preferPasture: true });
  assert.deepEqual(scout([...trail, ...rise]), [-428, 75, 47]);
  assert.ok(scout(trail), 'The old trail remains usable when it is the only exit');
});

test('OIeBPs: take an equally short turn inland before doubling back along the shore', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [8, 63, -253];
  const visited = [[18, 63, -253], start];
  const shore = [8, 9, 10, 11, 12, 13].map(x => cell(x, 62, -253));
  const inland = [8, 9, 10, 11, 12, 13].map(x => cell(x, 62, -252));
  const scout = cells => dryWaypoint(cells, start, visited, undefined, 'grass', undefined, undefined, undefined,
    { preferPasture: true, minimumRange: 4 });
  assert.deepEqual(scout([...shore, ...inland]), [8, 63, -252]);
  assert.deepEqual(scout(shore), [13, 63, -253]);
});

test('fTYU45: the wool scout remembers a dry landing across an avatar walk', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const cells = [75, 76, 76, 76, 77, 77, 77, 77, 77].map((y, i) => cell(118, y, 138 - i));
  for (let x = 119; x <= 123; x++) cells.push(cell(x, 75, 138));
  const walks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: walks.length < 2 ? [] : [{ id: 'minecraft:brown_wool', count: 3 }] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 14,
        // The avatar moved between the first arrival and the next scouting round.
        position: walks.length ? { x: 119.5, y: 76, z: 138.72 } : { x: 118.52, y: 76, z: 138.5 } };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells };
      case 'go_to':
        walks.push(args.pos);
        return { arrived: true, position: walks.length === 1 ? [118.5, 78, 130.59] : args.pos, player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  await gatherWool(action, async () => false);
  assert.deepEqual(walks, [[118, 78, 130], [123, 76, 138]]);
});

test('a grass scout takes a short dry turn after returning to a shoreline tile', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  // FNclhE, 15:30:37.090 UTC. The northbound climb is three blocks long.
  const shoreHeights = [62, 62, 63, 63, 64, 65, 65];
  const cells = shoreHeights.map((y, i) => cell(-186 + i, y, 365));
  cells.push(cell(-186, 63, 364), cell(-186, 64, 363), cell(-186, 65, 362));
  const start = [-186, 63, 365];
  const visited = [[-182, 65, 365], start, [-176, 63, 365], [-179, 65, 365], [-184, 64, 365], start];
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: -185.5121, y: 63, z: 365.5000 } };
  const action = async (name, args) => {
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, [-186, 66, 362]);
    return { arrived: true, position: [-185.5, 66, 362.5] };
  };
  assert.equal(await stepOut(action, player, visited, undefined, 'grass', new Set(), undefined, undefined, 90,
    { volume: { cells }, preferPasture: true }), true);
});

test('wvOG8e: keep moving away when the bears leave the wool scout’s scan', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const bear = { id: 22, type: 'minecraft:polar_bear', distance: 17.92, pos: [630.63, 63, -405.65] };
  const cells = [cell(645, 62, -415, 'ice'), cell(646, 62, -415, 'ice'), cell(646, 62, -414, 'ice')];
  for (let z = -415; z >= -422; z--) cells.push(cell(647, 62, z, 'ice'));
  for (let x = 636; x <= 646; x++) cells.push(cell(x, 62, -413, 'ice'));
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: walks.length === 2 ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 19, threats: [],
      position: walks.length ? { x: 647.63, y: 63, z: -414.4 } : { x: 645.69, y: 63, z: -414.5 } };
    if (name === 'get_entities') return { entities: !walks.length && args.type !== 'sheep' ? [bear] : [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'set_reflexes' || name === 'look' || name === 'scan_blocks') return {};
    if (name === 'go_to') {
      walks.push(args.pos);
      return { arrived: true, position: args.pos };
    }
    assert.fail(name);
  };
  assert.equal(await gatherWool(action, () => assert.fail('The ice is walkable')), 'white');
  assert.deepEqual(walks, [[647, 63, -415], [647, 63, -422]]);
});

test('a wool scout keeps clear of a threat on the first walk after retreating (7jQkWy)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const creeper = { id: 2240, type: 'minecraft:creeper', pos: [-248.25, 72, 413.17],
    distance: 13.2, hostile: true, lineOfSight: false };
  const slope = [73, 73, 72, 72, 72, 72, 71];
  const cells = slope.map((y, index) => cell(-253, y, 425 + index));
  cells.push(cell(-252, 73, 426), cell(-252, 73, 425), cell(-251, 73, 426),
    cell(-253, 73, 424), cell(-253, 76, 425, 'spruce_leaves'));
  for (let x = -263; x <= -253; x++) cells.push(cell(x, 71, 431, 'stone'));
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: walks.length === 2 ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 18,
      position: walks.length ? { x: -252.5, y: 72, z: 431.95 } : { x: -252.5, y: 74, z: 425.62 },
      threats: walks.length ? [] : [creeper] };
    if (name === 'get_entities') return { entities: args.type === creeper.type ? [creeper] : [] };
    if (name === 'get_blocks') return { cells };
    if (name === 'set_reflexes' || name === 'look' || name === 'scan_blocks') return {};
    if (name === 'go_to') {
      walks.push(args.pos);
      const [x, y, z] = args.pos;
      return { arrived: true, position: [x + 0.5, y, z + 0.5] };
    }
    assert.fail(name);
  };

  assert.equal(await gatherWool(action, () => assert.fail('The slope is walkable')), 'white');
  assert.deepEqual(walks, [[-253, 72, 431], [-263, 72, 431]]);
});

test('a wool scout takes the route toward open grass above the beach (2k5TDT)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  // Reduced terrain from the 13:17:36 UTC survey. The beach descent starts at y=66.
  const sandHeights = [62, 63, 63, 63, 63, 63, 64, 64, 64, 65, 65, 65, 66, 66, 66];
  const blocks = sandHeights.map((y, i) => cell(-735 + i, y, 359, 'sand'));
  for (let x = -724; x <= -719; x++) {
    blocks.push(cell(x, 66, 358, 'sand'), cell(x, 66, 357), cell(x, 66, 356));
  }
  const player = { inWorld: true, onGround: true, health: 20, food: 6,
    position: { x: -724.578, y: 66, z: 359.499 } };
  const firstStep = new Error('Recorded the first scouting move');
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') return player;
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: blocks };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, [-721, 67, 359]);
      throw firstStep;
    }
    assert.fail(name);
  };
  await assert.rejects(gatherWool(action, () => assert.fail('The ridge is walkable')),
    error => error === firstStep);
});

test('YI071W: search outside the cave for sheep, but follow a real sighting under the roof', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 18, threats: [],
    position: { x: -129.5, y: 101, z: 27.5 } };
  const sheep = { id: 15, type: 'minecraft:sheep', distance: 8, pos: [-121.5, 100, 27.5] };
  const floor = [-133, -132, -131, -130, -129, -128, -127, -126, -125]
    .map(x => cell(x, x <= -130 ? 100 : 99, 27, 'terracotta'));
  for (const [roof, flock, expected, covered = false] of [
    ['stone', [], [-133, 101, 27]],
    ['stone', [], [-125, 100, 27], true],
    ['oak_leaves', [], [-125, 100, 27]],
    ['stone', [sheep], [-125, 100, 27]],
  ]) {
    const cells = [...floor, ...floor.filter(c => covered || c.x > -130).map(c => cell(c.x, 104, 27, roof))];
    const walked = new Error('First walk');
    const action = async (name, args) => {
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'observe') return player;
      if (name === 'get_entities') return { entities: args.type === 'sheep' ? flock : [] };
      if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
      if (name === 'go_to') {
        assert.deepEqual(args.pos, expected);
        throw walked;
      }
      assert.fail(name);
    };
    await assert.rejects(gatherWool(action, () => assert.fail('The ridge is walkable')), error => error === walked);
  }
});

test('a wool scout takes dry footing toward a distant sheep uphill', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  // bvL9ud, 16:30:49 UTC. Keep the surveyed footholds south of the scout.
  const player = { inWorld: true, onGround: true, health: 20, food: 16,
    position: { x: 239.66, y: 66, z: 143.51 } };
  const sheep = { id: 7055, type: 'minecraft:sheep', distance: 86.49, pos: [293.84, 106, 197.84] };
  const blocks = [cell(239, 65, 143), cell(239, 65, 144), cell(238, 66, 144),
    cell(237, 66, 144), cell(237, 67, 145), cell(239, 64, 145), cell(239, 64, 146)];
  const reachedWaypoint = new Error('Recorded the first scouting move');
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:black_wool', count: 1 }] };
    if (name === 'observe') return player;
    if (name === 'get_entities') return { entities: [sheep] };
    if (name === 'get_blocks') return { cells: blocks };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, [239, 66, 144]);
      throw reachedWaypoint;
    }
    assert.fail(name);
  };
  await assert.rejects(gatherWool(action, () => assert.fail('Dry footing is available')),
    error => error === reachedWaypoint);
});

test('a wool scout can take supported steps toward food uphill before becoming desperate', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 14, position: { x: 0.5, y: 87, z: 0.5 } };
  const meadow = Array.from({ length: 10 }, (_, i) => cell(-i, 86, 0, 'grass_block'));
  const slope = Array.from({ length: 7 }, (_, i) => cell(i + 1, 87 + i, 0, 'stone'));
  let moved = false;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: moved ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
    if (name === 'observe') return player;
    if (name === 'get_entities') return { entities: args.type === 'sheep' ? []
      : [{ id: 1, type: 'minecraft:pig', distance: 22.65, pos: [13.4, 105, 0.5] }] };
    if (name === 'get_blocks') return { cells: [...meadow, ...slope] };
    if (name === 'go_to') {
      const [x, y] = args.pos;
      assert.ok(x > 0 && y > 87, 'Follow the climb toward the pig instead of scouting the meadow');
      moved = true;
      return { arrived: true, position: args.pos };
    }
    assert.fail(name);
  };
  assert.equal(await gatherWool(action, () => assert.fail('There are supported steps uphill')), 'white');
  assert.ok(moved);
});

test('the wool scout verifies an emergency meal before taking the next scouting step', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const flesh = { id: 'minecraft:rotten_flesh', count: 1, slot: 2 };
  const player = { inWorld: true, onGround: true, health: 9, food: 6,
    position: { x: 0.5, y: 64, z: 0.5 }, crosshair: { type: 'block', block: 'minecraft:crafting_table' } };
  let used = false;
  let aimedAway = false;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: used ? [{ id: 'minecraft:white_wool', count: 3 }] : [flesh] };
    if (name === 'observe') return player;
    if (name === 'look') {
      aimedAway = args.pitch < 0;
      return {};
    }
    if (name === 'select_slot') {
      assert.equal(args.slot, flesh.slot);
      return { mainHand: flesh };
    }
    if (name === 'use_item') {
      assert.ok(aimedAway);
      used = true;
      return { completed: true, food: player.food + 4 };
    }
    assert.fail(`Scouted before eating with ${name}`);
  };
  assert.equal(await gatherWool(action, () => assert.fail('Already on dry ground')), 'white');
  assert.ok(used);
});

test('ewQ7hf: the wool scout eats its last ration when it can start healing', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const flesh = { id: 'minecraft:rotten_flesh', count: 1, slot: 4 };
  const resumed = new Error('Resumed looking for sheep');
  for (const food of [16, 17]) {
    const player = { inWorld: true, onGround: true, health: 13, food, saturation: 0,
      position: { x: 35.4998, y: 72, z: 315.5120 }, threats: [] };
    const action = async (name, args) => {
      if (name === 'get_inventory') return { slots: player.food === food ? [flesh] : [] };
      if (name === 'observe') return { ...player };
      if (name === 'get_entities' && args.type === 'sheep') {
        assert.equal(player.food, 20, 'Eat while the hostile mobs are clear so health can regenerate');
        throw resumed;
      }
      if (name === 'look') return {};
      if (name === 'select_slot') {
        assert.equal(args.slot, flesh.slot);
        return { mainHand: flesh };
      }
      if (name === 'use_item') {
        player.food = Math.min(20, player.food + 4);
        return { completed: true, food: player.food };
      }
      assert.fail(name);
    };
    await assert.rejects(gatherWool(action, () => assert.fail('Already on dry ground')), error => error === resumed);
  }
});

test('P2ilZP: a wool scout still checks for sheep while daylight remains', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = {
    inWorld: true, onGround: true, health: 20, food: 13, dimension: 'minecraft:overworld',
    timeOfDay: 10_520, gameTime: 10_520, threats: [],
    position: { x: -1048.501, y: 79, z: -401.713 },
  };
  const scouting = new Error('Checked for sheep before the dusk cutoff');
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [
      { id: 'minecraft:brown_wool', count: 1 },
      { id: 'minecraft:birch_planks', count: 5, slot: 8 },
    ] };
    if (name === 'observe') return player;
    if (name === 'get_entities' && args.type === 'sheep') throw scouting;
    assert.fail(`Expected to use the remaining daylight for wool scouting before ${name}`);
  };
  await assert.rejects(gatherWool(action, async () => false), error => error === scouting || assert.fail(error.message));
});

test('a wool scout looks for overnight cover in late daylight while hostiles are still clear', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 18, dimension: 'minecraft:overworld',
    timeOfDay: 11_500, gameTime: 11_500, position: { x: 0.5, y: 64, z: 0.5 } };
  const examiningGround = new Error('Checking the local dugout terrain');
  const continuingWoolSearch = new Error('Continuing the wool search');
  for (const hostiles of [[], [{ id: 1, type: 'minecraft:zombie', hostile: true, distance: 17 }]]) {
    const action = async (name, args) => {
      if (name === 'get_inventory') return { slots: [{ id: 'minecraft:oak_planks', count: 4, slot: 1 }] };
      if (name === 'observe') return player;
      if (name === 'get_entities' && args.type === 'sheep') throw continuingWoolSearch;
      if (name === 'get_entities') {
        assert.ok(args.radius >= 24);
        return { entities: hostiles };
      }
      assert.equal(name, 'get_blocks');
      assert.deepEqual(args, { center: [0, 64, 0], size: [9, 11, 9], format: 'json' });
      throw examiningGround;
    };
    const expected = hostiles.length ? continuingWoolSearch : examiningGround;
    await assert.rejects(gatherWool(action, () => assert.fail('Already on dry ground')), error => error === expected);
  }
});

test('a wool scout that is gaining ground uses the remaining daylight before digging in (i91CMd)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const sheep = { id: 2166, type: 'minecraft:sheep', distance: 22.02, pos: [-184.54, 112, -321.55] };
  const approach = [cell(-165, 109, -331), cell(-166, 109, -331)];
  // The open ledge bends south around the spruce trunk after the first step.
  const ledge = Array.from({ length: 4 }, (_, i) => cell(-166, 109, -330 + i));
  const nextWalk = new Error('Continued toward the sheep');
  const surveyedShelter = new Error('Surveyed the ground for shelter');
  for (const timeOfDay of [10_501, 11_500]) {
    const player = { inWorld: true, onGround: true, health: 20, food: 16, dimension: 'minecraft:overworld',
      timeOfDay: 10_491, gameTime: 10_491, threats: [], position: { x: -164.509, y: 110, z: -330.453 } };
    const action = async (name, args) => {
      if (name === 'get_inventory') return { slots: [{ id: 'minecraft:spruce_planks', count: 5, slot: 8 }] };
      if (name === 'observe') return { ...player };
      if (name === 'get_entities') return { entities: [sheep] };
      if (name === 'get_blocks') {
        if (args.size[0] === 9) throw surveyedShelter;
        return { cells: player.timeOfDay < 10_500 ? approach : [...approach, ...ledge] };
      }
      if (name === 'go_to') {
        if (player.timeOfDay >= 10_500) {
          assert.deepEqual(args.pos, [-166, 110, -327]);
          throw nextWalk;
        }
        assert.deepEqual(args.pos, [-166, 110, -331]);
        const position = [-165.33, 110, -330.50];
        Object.assign(player, { timeOfDay, gameTime: timeOfDay,
          position: { x: position[0], y: position[1], z: position[2] } });
        return { arrived: true, position, player: { onGround: true } };
      }
      assert.fail(name);
    };
    const expected = timeOfDay === 10_501 ? nextWalk : surveyedShelter;
    await assert.rejects(gatherWool(action, async () => false), error => error === expected);
  }
});

test('a wool scout steps onto suitable ground before digging at dusk', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const { planEmergencyDugout } = await import('./expedition-navigation.mjs');
  // Keep the stance, cap, and obstructed south wall from xQUs6X's dusk survey.
  const here = [-656, 70, 335];
  const next = [-656, 70, 334];
  const terrain = [cell(...next, 'leaf_litter')];
  for (let x = -660; x <= -652; x++) {
    for (let z = 331; z <= 339; z++) {
      for (let y = 66; y < 70; y++) {
        const southWall = y === 69 && z === 336;
        const block = southWall ? (x === -656 ? 'oak_log' : 'leaf_litter') : y === 69 ? 'grass_block' : 'dirt';
        terrain.push(cell(x, y, z, block));
      }
    }
  }
  assert.equal(planEmergencyDugout(terrain, here), null);
  assert.deepEqual(planEmergencyDugout(terrain, next)?.cap, [-656, 69, 334]);
  const startedDigging = new Error('Started preparing the verified dugout');
  const player = { inWorld: true, onGround: true, health: 20, food: 15, dimension: 'minecraft:overworld',
    timeOfDay: 11_500, gameTime: 11_500, threats: [],
    position: { x: -655.489, y: 70, z: 335.385 } };
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [{ id: 'minecraft:dirt', count: 1, slot: 0 }] };
      case 'observe': return player;
      case 'get_blocks': return { cells: terrain };
      case 'go_to':
        assert.deepEqual(args.pos, next);
        player.position = { x: -655.5, y: 70, z: 334.5 };
        return { arrived: true };
      case 'look':
        assert.equal(player.position.z, 334.5);
        assert.deepEqual(args.at, next);
        throw startedDigging;
      default: assert.fail(`Expected the scout to seek nearby shelter before ${name}`);
    }
  };
  await assert.rejects(gatherWool(action, async () => false), error => error === startedDigging);
});

test('a wool scout uses a dugout with a supported sand wall at dusk (j6UpN2)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const { planEmergencyDugout } = await import('./expedition-navigation.mjs');
  const here = [54, 63, -182];
  const [x, y, z] = here;
  const makeColumn = (dx, dz, ...blocks) => blocks.map((block, height) => cell(x + dx, y - 4 + height, z + dz, block));
  // Keep the native survey's shaft, four walls, and north stair. The other exits meet sand or water.
  const terrain = [
    ...makeColumn(0, 0, 'dirt', 'dirt', 'dirt', 'grass_block'),
    ...makeColumn(1, 0, 'stone', 'dirt', 'dirt', 'dirt', 'sand'),
    ...makeColumn(0, 1, 'stone', 'dirt', 'dirt', 'sand', 'sand'),
    ...makeColumn(-1, 0, 'dirt', 'dirt', 'dirt', 'grass_block'),
    ...makeColumn(-2, 0, 'dirt', 'dirt', 'dirt', 'grass_block'),
    cell(51, 62, -182, 'water'),
    ...makeColumn(0, -1, 'dirt', 'dirt', 'dirt', 'grass_block', 'short_grass'),
    ...makeColumn(0, -2, 'dirt', 'dirt', 'dirt', 'grass_block'),
    ...makeColumn(0, -3, 'dirt', 'dirt', 'dirt', 'grass_block'),
  ];
  const player = { inWorld: true, onGround: true, health: 20, food: 6, dimension: 'minecraft:overworld',
    timeOfDay: 11_988, gameTime: 11_988, threats: [], position: { x: 54.5, y, z: -181.5 } };
  const startedDigging = new Error('Started digging at the verified dusk shelter');
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:oak_planks', count: 5, slot: 8 }] };
    if (name === 'observe') return player;
    if (name === 'get_blocks') return { cells: terrain };
    if (name === 'look') {
      assert.deepEqual(args.at, [54, 62, -182]);
      throw startedDigging;
    }
    assert.fail(`Expected to dig before continuing with ${name}`);
  };
  await assert.rejects(gatherWool(action, async () => false), error => error === startedDigging);
  assert.deepEqual(planEmergencyDugout(terrain, here)?.exit.map(step => step.landing),
    [[54, 61, -183], [54, 62, -184], [54, 63, -185]]);
  const unsupported = terrain.filter(({ x, y, z }) => x !== 54 || y !== 61 || z !== -181);
  assert.equal(planEmergencyDugout(unsupported, here), null);
});

test('a sheltered wool scout waits out a close skeleton and resumes near a distant daylight spider', async () => {
  await assertWoolScoutResumesAtDawn([{ type: 'minecraft:spider', distance: 14.2 }]);
});

test('Q1VXqi: a sheltered wool scout resumes at dawn near hidden creepers beyond immediate range', async () => {
  await assertWoolScoutResumesAtDawn([
    { type: 'minecraft:creeper', distance: 9.3, lineOfSight: false },
    { type: 'minecraft:creeper', distance: 11, lineOfSight: false },
    { type: 'minecraft:spider', distance: 11.9, lineOfSight: false },
  ]);
});

async function assertWoolScoutResumesAtDawn(dawnThreats) {
  const { gatherWool } = await import('./expedition-home.mjs');
  let position = { x: 0.5, y: 64, z: 0.5 };
  let searches = 0;
  let dawnSearches = 0;
  let shelter;
  let cap;
  let shelteredPolls = 0;
  let aim;
  const cleared = new Set();
  const plank = { id: 'minecraft:oak_planks', count: 4, slot: 0 };
  const action = async (name, args) => {
    const dawn = shelter && position.y === 64 && shelteredPolls >= 2;
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_inventory':
        return { slots: dawnSearches >= 8 ? [{ id: 'minecraft:white_wool', count: 3 }] : [plank], mainHand: plank };
      case 'observe': {
        const sealed = cap && !cleared.has(String(cap));
        const timeOfDay = sealed ? (shelteredPolls++ === 0 ? 13_000 : 1_000)
          : dawn ? 1_000 : searches >= 397 ? 11_500 : 9_000;
        if (sealed && String(aim) !== String(cap)) {
          assert.ok(shelteredPolls <= 3, 'Distant dawn threats kept the owner inside the dugout');
        }
        const threats = !sealed ? [] : shelteredPolls === 2
          ? [{ type: 'minecraft:skeleton', distance: 6.4, lineOfSight: false }]
          : dawnThreats;
        return { inWorld: true, onGround: true, health: 20, food: 20, dimension: 'minecraft:overworld',
          position, timeOfDay, threats, gameTime: dawn ? 25_000 : timeOfDay,
          crosshair: aim && { pos: aim, block: 'minecraft:dirt' } };
      }
      case 'get_entities':
        if (args.type === 'sheep') {
          searches++;
          if (dawn) dawnSearches++;
        }
        return { entities: [] };
      case 'get_blocks': {
        const [x, , z] = args.center;
        const dugoutScan = args.size[0] === 9 && args.size[1] === 11;
        if (dugoutScan) shelter = args.center;
        const cells = [];
        const radius = dugoutScan ? 3 : 12;
        for (let px = x - radius; px <= x + radius; px++) {
          for (let pz = z - 3; pz <= z + 3; pz++) {
            for (let y = dugoutScan ? 60 : 63; y <= 63; y++) {
              if (!cleared.has(String([px, y, pz]))) cells.push(cell(px, y, pz, 'dirt'));
            }
          }
        }
        return { cells };
      }
      case 'look': aim = args.at; return {};
      case 'select_slot': return { mainHand: plank };
      case 'break_block': {
        const [x, y, z] = args.pos;
        if (cap && String(args.pos) === String(cap)) {
          assert.ok(shelteredPolls >= 3, 'Do not open the roof while the nearby skeleton is still present');
        }
        cleared.add(String(args.pos));
        if (x === shelter[0] && z === shelter[2] && y === position.y - 1) position = { ...position, y };
        return { broken: true };
      }
      case 'place_block':
        cap = args.pos;
        cleared.delete(String(cap));
        return { blockAtPos: plank.id };
      case 'go_to':
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: Object.values(position) };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('This scout remains on dry ground')), 'white');
  assert.ok(shelteredPolls >= 2);
  assert.equal(dawnSearches, 8);
}

test('a wool scout without a flock leaves a high ridge on a supported slope', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const ridge = Array.from({ length: 12 }, (_, x) => cell(x, 95, 0, 'grass_block'));
  const slope = Array.from({ length: 6 }, (_, z) => cell(0, 94 - z, z + 1, 'stone'));
  let reachedLowerGround = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        return { slots: reachedLowerGround ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 20, position: { x: 0.5, y: 96, z: 0.5 } };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells: [...ridge, ...slope] };
      case 'go_to':
        assert.ok(args.pos[1] < 96, 'Choose the supported slope over another walk along the grassy ridge');
        reachedLowerGround = true;
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('A dry route exists')), 'white');
});

test('bxXWGo: check fresh dry ground before handing off the wool search', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const { controllerWheelReason } = await import('./expedition-wheel.mjs');
  for (const end of [-25, -17]) {
    const cells = Array.from({ length: -14 - end }, (_, i) => cell(-15 - i, 63, 41));
    let position = [-14.49, 64, 41.54];
    let landed = false;
    let checked = false;
    const action = async (name, args) => {
      if (landed && !checked) assert.equal(Boolean(controllerWheelReason()), end === -25, name);
      switch (name) {
        case 'get_inventory': return { slots: checked ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
        case 'observe':
          checked = landed;
          return { inWorld: true, onGround: true, health: 20, food: 14,
            position: { x: position[0], y: position[1], z: position[2] } };
        case 'get_entities': return { entities: [] };
        case 'get_blocks': return { cells };
        case 'go_to':
          if (landed) return { arrived: false, position };
          assert.deepEqual(args.pos, [end, 64, 41]);
          landed = true;
          position = [end + 0.6, 64, 41.5];
          return { arrived: true, position, player: { onGround: true } };
        default: assert.fail(name);
      }
    };
    assert.equal(await gatherWool(action, async () => false), 'white');
  }
});

test('OCEhid: try the nearby sheep again only after closing the gap', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  for (const closer of [false, true]) {
    const sheep = { id: 7026, type: 'minecraft:sheep', pos: [-381.27, 69, -290.69], distance: 5.4 };
    const other = { id: 7027, type: sheep.type, pos: [-391.66, 69, -314.45], distance: 26.42 };
    const position = { x: -386.51, y: 70, z: -291.42 };
    const cells = Array.from({ length: 7 }, (_, i) => cell(i - 387, i ? 68 : 69, -292));
    const attempts = [];
    let moved = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [] };
        case 'observe': return { inWorld: true, health: 20, food: 20, onGround: true, position: { ...position }, threats: [] };
        case 'get_entities':
          if (args.type === sheep.type) {
            attempts.push(sheep.id);
            if (moved) throw new Error('second choice');
            return { entities: [] };
          }
          return { entities: args.type === 'sheep' ? [sheep, other] : [] };
        case 'get_blocks':
          if (moved) throw new Error('second choice');
          return { cells };
        case 'go_to':
          moved = true;
          Object.assign(position, { x: -380.69, y: 69, z: -290.51 });
          Object.assign(sheep, { distance: closer ? 3.2 : 5.2, pos: closer ? [-378.24, 69, -288.24] : [-375.49, 69, -290.51] });
          return { arrived: true, position: Object.values(position), player: { onGround: true } };
        default: assert.fail(name);
      }
    };
    await assert.rejects(gatherWool(action, async () => false), /second choice/);
    assert.deepEqual(attempts, closer ? [7026, 7026] : [7026]);
  }
});

test('YGXUiM: short steps toward a visible sheep outlast a fixed finish window, but a retreating flock does not', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  for (const retreating of [false, true]) {
    let rounds = 0;
    let walks = 0;
    const action = async (name, args) => {
      const x = -532 - walks;
      switch (name) {
        case 'get_inventory': return { slots: walks === 44 ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
        case 'observe': return { inWorld: true, health: 20, food: 6, onGround: true,
          position: { x: x + 0.5, y: 69, z: 234.5 }, threats: [] };
        case 'get_entities': {
          const distance = retreating ? 60 : 60 - walks;
          return { entities: args.type === 'sheep' ? [{ id: 7417, type: 'minecraft:sheep',
            pos: [x + 0.5 - distance, 69, 234.5], distance }] : [] };
        }
        case 'get_blocks': return { cells: [cell(x, 68, 234), cell(x - 1, 68, 234)] };
        case 'go_to':
          assert.deepEqual(args.pos, [x - 1, 69, 234]);
          walks++;
          return { arrived: true, position: [x - 0.5, 69, 234.5], player: { onGround: true } };
        default: assert.fail(name);
      }
    };
    const search = gatherWool(action, async () => false, undefined, undefined, undefined, [],
      { tendSupplies: async () => ++rounds < 400 });
    if (retreating) await assert.rejects(search, /Sheep search ended/);
    else assert.equal(await search, 'white');
    assert.equal(walks, retreating ? 33 : 44);
  }
});

test('G6DD7W: finish closing on a flock at the scouting limit, without extending a stalled pursuit', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  for (const [dx, dz] of [[0, 1], [1, 0], [0, 0]]) {
    const advancing = dx + dz > 0;
    let rounds = 0;
    let walks = 0;
    const sheep = { id: 7013, type: 'minecraft:sheep', pos: [194, 64, 122], distance: 20 };
    const position = { x: 189.54, y: 63, z: 103.48 };
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: walks ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
        case 'observe': return { inWorld: true, health: 20, food: 10, onGround: true, position: { ...position }, threats: [] };
        case 'get_entities': return { entities: args.type === 'sheep' ? [sheep] : [] };
        case 'get_blocks': return { cells: [cell(189, 62, 103), cell(189 + dx, 62, 104 - dx)] };
        case 'go_to':
          assert.deepEqual(args.pos, [189 + dx, 63, 104 - dx]);
          walks++;
          position.z += dz * 0.83;
          position.x += dx * 0.82;
          return { arrived: advancing, position: Object.values(position), player: { onGround: true } };
        default: assert.fail(name);
      }
    };
    const result = gatherWool(action, async () => false, undefined, undefined, undefined, [],
      { tendSupplies: async () => ++rounds < 400 });
    if (advancing) assert.equal(await result, 'white');
    else await assert.rejects(result, /Sheep search ended/);
    assert.equal(walks, 1);
  }
});

test('a watcher waits while a dry sheep approach gains ground (4ZA72r)', async t => {
  const { mkdtemp, rm, writeFile } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { gatherWool } = await import('./expedition-home.mjs');
  const { requestName, watcherWheel } = await import('./expedition-wheel.mjs');
  const report = await mkdtemp(join(tmpdir(), 'wool-wheel-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const request = join(report, requestName);
  const at = '2026-12-10T13:57:41.491Z';
  const ask = intent => writeFile(request, JSON.stringify({ id: intent, at, intent }));
  const rows = [];
  const yieldWheel = watcherWheel(report, {
    now: () => Date.parse(at), wait: () => rm(request), log: row => rows.push(row),
  });
  const sheep = { id: 396, type: 'minecraft:sheep', pos: [-629.58, 74.14, 287.89] };
  let position = [-616.525, 68, 290.499];
  const landing = [-625, 71, 290];
  const arrivedAt = [-624.35, 71, 290.5];
  const heights = [67, 67, 68, 68, 68, 69, 69, 69, 70, 70, 70, 71, 71];
  const cells = heights.flatMap((y, i) => [cell(-617 - i, y, 290), cell(-617 - i, y - 1, 290, 'dirt')]);
  let walks = 0;
  const action = async (name, args) => {
    const yielded = await yieldWheel();
    assert.equal(yielded, walks === 2, 'Only yield after the approach has stalled');
    switch (name) {
      case 'get_inventory':
        return { slots: yielded ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe':
        return { inWorld: true, onGround: true, inWater: false, health: 20, food: 18,
          position: { x: position[0], y: position[1], z: position[2] } };
      case 'get_entities':
        return { entities: [{ ...sheep, distance: Math.hypot(...sheep.pos.map((v, i) => v - position[i])) }] };
      case 'get_blocks': return { cells: walks === 0 ? cells.filter(block => block.x >= -625) : cells };
      case 'go_to':
        if (++walks === 1) {
          assert.deepEqual(args.pos, landing);
          position = arrivedAt;
          await ask('walk back toward the lake');
          return { arrived: true, position, player: { onGround: true } };
        }
        await ask('find another way to the sheep');
        return { arrived: false, position, reason: 'blocked by minecraft:spruce_log at -626,71,290 (feet)' };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, async () => false), 'white');
  assert.deepEqual(rows.map(({ state, intent }) => [state, intent]), [
    ['declined', undefined], ['yielded', 'find another way to the sheep'], ['resumed', undefined],
  ]);
});

test('a meal keeps a productive sheep approach through the next scan (xaUFFa)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const { controllerWheelReason } = await import('./expedition-wheel.mjs');
  const resumed = new Error('Resumed the approach');
  const mutton = { id: 'minecraft:mutton', count: 3, slot: 2 };
  let x = 80.36;
  let food = 17;
  const action = async (name, args) => {
    if (food === 18) assert.ok(controllerWheelReason(), `Handed off at ${name} after eating`);
    switch (name) {
      case 'get_inventory': return { slots: [mutton] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food, position: { x, y: 64, z: 22.5 } };
      case 'get_entities': return { entities: args.type === 'sheep'
        ? [{ id: 1052, type: 'minecraft:sheep', pos: [105, 68, 23], distance: Math.hypot(105 - x, 4, 0.5) }] : [] };
      case 'get_blocks': return { cells: Array.from({ length: 17 }, (_, i) => cell(args.center[0] - 8 + i, 63, 22)) };
      case 'go_to':
        if (food === 18) {
          assert.ok(args.pos[0] > x);
          throw resumed;
        }
        assert.deepEqual(args.pos, [88, 64, 22]);
        x = 88.5;
        food = 16;
        return { arrived: true, position: [88.35, 64, 22.5], player: { onGround: true } };
      case 'look': return {};
      case 'select_slot': return { mainHand: mutton };
      case 'use_item':
        food = 18;
        mutton.count--;
        return { completed: true, food };
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false), resumed);
});

test('a watcher waits when dry steps close on a sheep that moved (y9ReYI)', async t => {
  const { mkdtemp, rm, writeFile } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { gatherWool } = await import('./expedition-home.mjs');
  const { requestName, watcherWheel } = await import('./expedition-wheel.mjs');
  const report = await mkdtemp(join(tmpdir(), 'moving-sheep-wheel-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const request = join(report, requestName);
  const at = '2026-12-11T12:54:01.067Z';
  const rows = [];
  const yieldWheel = watcherWheel(report, {
    now: () => Date.parse(at), wait: () => rm(request), log: row => rows.push(row),
  });
  const sightings = [[124.59, 63, -69.41], [121.78, 63, -72.22]];
  const landings = [[125.38, 63, -67.5], [122.75, 63, -67.5]];
  const cells = Array.from({ length: 9 }, (_, i) => 117 + i)
    .flatMap(x => [-69, -68, -67].map(z => cell(x, 62, z)));
  let position = [117.578, 63, -67.5];
  let walks = 0;
  let approached = false;
  let collected = false;
  const action = async (name, args) => {
    assert.equal(await yieldWheel(), false, 'Keep the dry approach after the sheep moves');
    switch (name) {
      case 'get_inventory':
        return { slots: [{ id: 'minecraft:white_wool', count: collected ? 3 : 2 }] };
      case 'observe':
        return { inWorld: true, onGround: true, inWater: false, health: 20, food: 17,
          position: { x: position[0], y: position[1], z: position[2] },
          crosshair: approached ? { type: 'entity', id: 1108 } : { type: 'miss' } };
      case 'get_entities': {
        if (collected) return { entities: [] };
        const pos = sightings[Math.min(walks, 1)];
        if (args.radius === 16) {
          await writeFile(request, JSON.stringify({ at, intent: 'Bridge the ravine to the sheep' }));
        }
        return { entities: [{ id: 1108, type: 'minecraft:sheep', pos,
          distance: Math.hypot(...pos.map((value, i) => value - position[i])) }] };
      }
      case 'get_blocks': return { cells };
      case 'go_to':
        if (args.entityId) {
          assert.equal(args.entityId, 1108);
          approached = true;
          return { arrived: true, position, player: { onGround: true } };
        }
        assert.deepEqual(args.pos, landings[walks].map(Math.floor));
        position = walks === 0 ? [125.711, 63, -67.5] : [122.631, 63, -67.5];
        return { arrived: true, position: landings[walks++], player: { onGround: true } };
      case 'look': return {};
      case 'attack_entity':
        assert.equal(args.entityId, 1108);
        collected = true;
        return {};
      default: assert.fail(name);
    }
  };
  const chooseRoute = (_, routes) => {
    const planned = landings[walks].map(Math.floor);
    const route = routes.find(candidate => String(candidate.pos) === String(planned));
    assert.ok(route, `Expected ${planned} among ${routes.map(candidate => candidate.pos).join(' / ')}`);
    return route;
  };
  assert.equal(await gatherWool(action, async () => false, chooseRoute), 'white');
  assert.equal(walks, 2);
  assert.deepEqual(rows.map(({ state }) => state), ['declined']);
});

test('a wool scout stops if the world closes between observations (9tMXXV)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  let worldOpen = true;
  const action = async name => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'observe': return worldOpen
        ? { inWorld: true, onGround: true, health: 20, food: 20, position: { x: 0.5, y: 64, z: 0.5 } }
        : { inWorld: false };
      case 'get_entities':
        worldOpen = false;
        return { entities: [] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await assert.rejects(gatherWool(action, () => assert.fail('Already on dry ground')),
    { message: 'The world closed during the wool search' });
});

test('a long search without a flock offers a bounded choice between observed dry routes', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  let x = 0;
  let walks = 0;
  let picked;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        return { slots: picked && x === picked[0] ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 20, position: { x: x + 0.5, y: 64, z: 0.5 } };
      case 'get_entities':
        return { entities: [] };
      case 'get_blocks':
        return { cells: Array.from({ length: 25 }, (_, i) => cell(x + i - 12, 63, 0, 'grass_block')) };
      case 'go_to':
        assert.ok(++walks <= 13, 'Offer a route choice before continuing indefinitely without a flock');
        if (picked) assert.deepEqual(args.pos, picked);
        x = args.pos[0];
        return { arrived: true, position: [x + 0.5, 64, 0.5] };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('Both routes are dry'), (_, routes, target) => {
    assert.equal(target, undefined);
    assert.equal(walks, 12);
    assert.equal(routes.length, 2);
    picked = routes[1].pos;
    return routes[1];
  }), 'white');
  assert.equal(walks, 13);
});

test('a nearly starving player may eat the final mutton and still build the bed once the wool is ready', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 15, food: 6, position: { x: 0.5, y: 64, z: 0.5 } };
  let ate = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [{ id: 'minecraft:white_wool', count: ate ? 3 : 2 },
        ...(!ate ? [{ id: 'minecraft:mutton', count: 1, slot: 1 }] : [])] };
      case 'observe': return player;
      case 'look': return {};
      case 'select_slot': return { mainHand: { id: 'minecraft:mutton' } };
      case 'use_item': ate = true; return { completed: true, food: 8 };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells: [cell(0, 63, 0), cell(1, 63, 0)] };
      case 'go_to': return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('Already on dry ground')), 'white');
  assert.ok(ate);
});

test('a flower that finishes the available color is preferred over a closer new color', async () => {
  const { findDyeSource } = await import('./expedition-home.mjs');
  const stock = { slots: [{ id: 'minecraft:white_wool', count: 2 }, { id: 'minecraft:black_wool', count: 1 },
    { id: 'minecraft:poppy', count: 2 }] };
  const action = async name => {
    assert.equal(name, 'scan_blocks');
    return { matches: [{ name: 'minecraft:dandelion', positions: [[1, 64, 0]] },
      { name: 'minecraft:poppy', positions: [[3, 64, 0]] }] };
  };
  const target = await findDyeSource(action, { position: { x: 0.5, y: 64, z: 0.5 } }, stock, new Set());
  assert.equal(target.name, 'minecraft:poppy');
});

test('the wool scout harvests the last dye beside it when the wide scan truncates it in siEeiN', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const bluet = 'minecraft:azure_bluet';
  const nearby = [152, 104, 53];
  const flowerHarvested = new Error('Harvested the nearby azure bluet');
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [
        { id: 'minecraft:white_wool', count: 2 },
        { id: 'minecraft:light_gray_wool', count: 1 },
        { id: 'minecraft:black_wool', count: 1 },
        { id: bluet, count: 1 },
      ] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 19,
        position: { x: 150.49997, y: 103, z: 54.41901 } };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks':
        if (!args.blocks.includes(bluet)) return { matches: [] };
        return { matches: [{ name: bluet,
          positions: args.radius <= 4 ? [nearby] : [[166, 102, 45], [167, 102, 45], [168, 103, 45]] }] };
      case 'get_blocks':
        assert.deepEqual(args.center, [152, 103, 53], 'Check the nearby flower before planning another walk');
        return { cells: [cell(152, 103, 53, 'grass_block')] };
      case 'break_block':
        assert.deepEqual(args.pos, nearby);
        throw flowerHarvested;
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, () => assert.fail('Already on dry ground'), undefined,
    () => assert.fail('The last flower must be harvested before crafting')), error => error === flowerHarvested);
});

test('nearby cocoa finishes two brown wool and one light gray wool in bcODq9', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 20,
    position: { x: 103.4936340315154, y: 101, z: -104.68277605313371 } };
  const cocoa = [102, 101, -105];
  const stock = new Map([['minecraft:brown_wool', 2], ['minecraft:light_gray_wool', 1]]);
  let harvested = false;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: Array.from(stock, ([id, count]) => ({ id, count })) };
      case 'observe': return player;
      case 'scan_blocks':
        if (args.blocks.some(id => id.endsWith('_bed'))) return { matches: [] };
        assert.ok(args.blocks.includes('minecraft:cocoa'), 'Search for the cocoa pod, not the dropped beans');
        return { matches: [{ name: 'minecraft:cocoa', positions: [cocoa, [101, 101, -104]] }] };
      case 'get_blocks':
        assert.deepEqual(args.center, [102, 100, -105]);
        return { cells: [cell(102, 100, -105)] };
      case 'break_block':
        assert.deepEqual(args.pos, cocoa);
        harvested = true;
        return { broken: true };
      case 'get_entities': return { entities: args.type === 'item' && harvested && !collected
        ? [{ id: 7, item: { id: 'minecraft:cocoa_beans' } }] : [] };
      case 'go_to':
        assert.equal(args.entityId, 7, 'Collect the beans before scouting farther');
        stock.set('minecraft:cocoa_beans', 1);
        collected = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const crafted = [];
  const craft = async (item, quantity) => {
    assert.equal(quantity, 1);
    crafted.push(item);
    if (item === 'minecraft:brown_dye') {
      assert.ok(stock.delete('minecraft:cocoa_beans'));
      stock.set(item, 1);
    } else {
      assert.equal(item, 'minecraft:brown_wool');
      assert.ok(stock.delete('minecraft:brown_dye'));
      assert.ok(stock.delete('minecraft:light_gray_wool'));
      stock.set(item, stock.get(item) + 1);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('The pod is within reach on dry ground'), undefined, craft), 'brown');
  assert.deepEqual(crafted, ['minecraft:brown_dye', 'minecraft:brown_wool']);
});

test('mixed wool finishes with nearby squid ink before chasing the distant flock in RLCOu8', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, inWater: false, health: 20, food: 18, air: 300,
    dimension: 'minecraft:overworld', timeOfDay: 9978, threats: [],
    position: { x: 146.62757, y: 63, z: 453.49856 } };
  const sheep = { id: 1541, type: 'minecraft:sheep', pos: [196.81, 63, 484.71], distance: 59.08 };
  // The frames show squid, but the trial did not query their positions. Simulate one within hunt range.
  const squid = { id: 8, type: 'minecraft:squid', pos: [150.5, 62, 455.5], distance: 4.5 };
  const ink = 'minecraft:ink_sac';
  const dye = 'minecraft:black_dye';
  const black = 'minecraft:black_wool';
  const gray = 'minecraft:gray_wool';
  const stock = new Map([[black, 2], [gray, 1], ['minecraft:brown_wool', 1], ['minecraft:mutton', 5]]);
  let killed = false;
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: Array.from(stock, ([id, count]) => ({ id, count })) };
      case 'observe': return { ...player, crosshair: { id: squid.id } };
      case 'scan_blocks': return { matches: [] };
      case 'get_entities':
        if (args.type === 'sheep') return { entities: [sheep] };
        if (args.type === squid.type) return { entities: killed ? [] : [squid] };
        if (args.type === 'minecraft:polar_bear') return { entities: [] };
        assert.equal(args.type, 'item');
        return { entities: [{ id: 9, item: { id: ink } }] };
      case 'go_to':
        assert.ok([squid.id, 9].includes(args.entityId), 'Collect ink before walking farther for sheep');
        if (args.entityId === 9) {
          pickedUp = true;
          stock.set(ink, 1);
        }
        return { arrived: true };
      case 'look': return {};
      case 'attack_entity':
        assert.equal(args.entityId, squid.id);
        killed = true;
        return {};
      default: assert.fail(`Collect ink before scouting farther. Unexpected ${name}`);
    }
  };
  const crafted = [];
  const craft = async (item, amount) => {
    assert.ok(pickedUp);
    assert.equal(amount, 1);
    crafted.push(item);
    if (item === dye) {
      assert.ok(stock.delete(ink));
      stock.set(dye, 1);
    } else {
      assert.equal(item, black);
      assert.ok(stock.delete(dye));
      assert.ok(stock.delete(gray));
      stock.set(black, stock.get(black) + 1);
    }
  };
  assert.equal(await gatherWool(action, async () => false, undefined, craft), 'black');
  assert.deepEqual(crafted, [dye, black]);
});

test('mixed wool uses a single collected dye to complete the most common color', async () => {
  const { matchWoolWithDye } = await import('./expedition-home.mjs');
  const stock = { slots: [{ id: 'minecraft:white_wool', count: 2 }, { id: 'minecraft:black_wool', count: 1 },
    { id: 'minecraft:lily_of_the_valley', count: 1 }] };
  const craft = [];
  const action = async name => {
    assert.equal(name, 'get_inventory');
    return { slots: craft.length === 1 ? [{ id: 'minecraft:white_dye', count: 1 }]
      : [{ id: 'minecraft:white_wool', count: 3 }] };
  };
  assert.equal(await matchWoolWithDye(action, async (item, amount) => craft.push([item, amount]), stock), 'white');
  assert.deepEqual(craft, [['minecraft:white_dye', 1], ['minecraft:white_wool', 1]]);
});

test('the wool scout spots the two-dye flowers beside the Bm6nvI birches', async () => {
  const { findDyeSource } = await import('./expedition-home.mjs');
  const player = { position: { x: 66.573, y: 112, z: -41.5 } };
  const stock = { slots: [{ id: 'minecraft:white_wool', count: 2 }, { id: 'minecraft:gray_wool', count: 1 }] };
  const positions = [[57, 112, -43], [59, 112, -42]];
  for (const [name, color] of [['minecraft:lilac', 'magenta'], ['minecraft:peony', 'pink']]) {
    const action = async (_, { blocks, radius }) => ({
      matches: radius >= 10 && blocks.includes(name) ? [{ name, positions }] : [],
    });
    const target = await findDyeSource(action, player, stock, new Set());
    assert.deepEqual(target?.pos, positions[1]);
    assert.equal(target.color, color);
    assert.equal(target.dyeYield, 2);
  }
});

test('zP6czl: spot yellow dye at our feet with two white wool and one gray', async () => {
  const { findDyeSource } = await import('./expedition-home.mjs');
  const player = { position: { x: 52.497, y: 88, z: -134.394 } };
  const stock = { slots: [{ id: 'minecraft:white_wool', count: 2 }, { id: 'minecraft:gray_wool', count: 1 }] };
  const name = 'minecraft:wildflowers';
  const positions = [[52, 88, -137], [53, 88, -135], [55, 89, -134], [55, 89, -136]];
  const action = async (_, { blocks }) => ({ matches: blocks.includes(name) ? [{ name, positions }] : [] });
  const target = await findDyeSource(action, player, stock, new Set());
  assert.deepEqual(target?.pos, [53, 88, -135]);
  assert.equal(target.color, 'yellow');
  assert.equal(target.dyeYield, 1);
});

test('two nearby sunflowers finish two white and one black wool in EICe7L', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const sunflower = 'minecraft:sunflower';
  const dye = 'minecraft:yellow_dye';
  const wool = 'minecraft:yellow_wool';
  const sources = [[147, 70, 106], [147, 70, 108]];
  const stock = new Map([['minecraft:white_wool', 2], ['minecraft:black_wool', 1]]);
  const inventory = () => ({ slots: Array.from(stock, ([id, count]) => ({ id, count })) });
  const position = { x: 147.41, y: 70, z: 106.5 };
  let picked = 0;
  const action = async (name, args) => {
    const [x, y, z] = sources[picked] ?? [];
    switch (name) {
      case 'get_inventory': return inventory();
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 17, position };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks': return { matches: args.blocks.includes(sunflower)
        ? [{ name: sunflower, positions: sources.slice(picked).map(([sx, sy, sz]) => [sx, sy + 1, sz]) }] : [] };
      case 'get_blocks':
        assert.deepEqual(args.center, [x, y, z]);
        return { cells: [cell(x, y, z, 'sunflower')] };
      case 'break_block':
        assert.deepEqual(args.pos, [x, y, z]);
        assert.equal(crafted.length, 0);
        picked++;
        stock.set(sunflower, picked);
        return { broken: true };
      default: assert.fail(`Expected to gather dye beside the player, got ${name}`);
    }
  };
  const consume = id => {
    assert.ok(stock.get(id) > 0, `No ${id} left to craft with`);
    stock.set(id, stock.get(id) - 1);
  };
  const crafted = [];
  const craft = async (item, quantity) => {
    assert.equal(quantity, 1);
    crafted.push(item);
    if (item === dye) {
      consume(sunflower);
      stock.set(dye, (stock.get(dye) ?? 0) + 2);
    } else {
      assert.equal(item, wool);
      consume(dye);
      consume(stock.get('minecraft:white_wool') ? 'minecraft:white_wool' : 'minecraft:black_wool');
      stock.set(wool, (stock.get(wool) ?? 0) + 1);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('The flowers are on dry ground'), undefined, craft), 'yellow');
  assert.equal(picked, 2);
  assert.deepEqual(crafted, [dye, dye, wool, wool, wool]);
  assert.equal(stock.get(wool), 3);
});

test('a mixed-wool scout keeps walking toward an observed flower when the next scan would omit it', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const flower = [9, 65, 0];
  const floor = Array.from({ length: 12 }, (_, x) => cell(x, x >= 5 ? 64 : 63, 0));
  let position = { x: 0.5, y: 64, z: 0.5 };
  let scanned = false;
  let crushed = false;
  let collected = false;
  let dyeReady = false;
  let bedReady = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        return { slots: bedReady ? [{ id: 'minecraft:white_wool', count: 3 }] : [
          { id: 'minecraft:white_wool', count: 2 }, { id: 'minecraft:gray_wool', count: 1 },
          ...(dyeReady ? [{ id: 'minecraft:white_dye', count: 1 }]
            : collected ? [{ id: 'minecraft:lily_of_the_valley', count: 1 }] : []),
        ] };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 20, position,
          crosshair: !crushed && { pos: flower, block: 'minecraft:lily_of_the_valley' } };
      case 'scan_blocks':
        if (args.blocks.some(block => block.endsWith('_bed'))) return { matches: [] };
        if (args.radius < 24) return { matches: [] };
        assert.ok(!scanned, 'The scout dropped its known flower target between steps');
        scanned = true;
        return { matches: [{ name: 'minecraft:lily_of_the_valley', positions: [flower] }] };
      case 'get_entities':
        return { entities: args.type === 'item' && crushed && !collected
          ? [{ id: 7, item: { id: 'minecraft:lily_of_the_valley' } }] : [] };
      case 'get_blocks':
        return { cells: floor };
      case 'go_to':
        if (args.entityId === 7) {
          collected = true;
          return { arrived: true, position: Object.values(position) };
        }
        assert.ok(args.pos[0] > position.x - 0.5, 'Stay on the route toward the flower');
        position = { x: Math.min(args.pos[0], Math.floor(position.x) + 2) + 0.5,
          y: args.pos[1], z: 0.5 };
        return { arrived: true, position: Object.values(position) };
      case 'look': return {};
      case 'break_block':
        assert.deepEqual(args.pos, flower);
        crushed = true;
        return { broken: true };
      default: assert.fail(name);
    }
  };
  const craft = async item => {
    if (item === 'minecraft:white_dye') dyeReady = true;
    if (item === 'minecraft:white_wool') bedReady = true;
  };
  assert.equal(await gatherWool(action, () => assert.fail('A dry path leads to the flower'), undefined, craft), 'white');
  assert.ok(collected);
});

test('the wool scout tries another flower from the same footing after an obstructed harvest in Jay5GL', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const position = { x: -137.49981551956017, y: 66, z: -121.473908216614 };
  const inventory = { slots: [
    { id: 'minecraft:brown_wool', count: 2 }, { id: 'minecraft:white_wool', count: 1 },
    { id: 'minecraft:light_gray_wool', count: 1 }, { id: 'minecraft:dandelion', count: 1 },
  ] };
  const dandelion = [-136, 66, -120];
  const poppy = [-138, 66, -121];
  const reachedPoppy = new Error('Reached the next flower without walking away');
  const attempts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return inventory;
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 18, position };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks':
        return { matches: args.blocks.includes('minecraft:poppy') ? [
          { name: 'minecraft:poppy', positions: [poppy, [-139, 66, -120], [-142, 67, -119]] },
          { name: 'minecraft:dandelion', positions: [dandelion, [-119, 66, -120]] },
        ] : [] };
      case 'get_blocks':
        if (args.size.every(length => length === 1)) {
          const [x, y, z] = args.center;
          return { cells: [cell(x, y, z, 'grass_block')] };
        }
        return { cells: [cell(-138, 65, -122), cell(-137, 65, -122)] };
      case 'break_block':
        attempts.push(args.pos);
        if (String(args.pos) === String(dandelion)) return { broken: false, reason: 'blocked' };
        assert.deepEqual(args.pos, poppy);
        throw reachedPoppy;
      case 'go_to': assert.fail('Try the surveyed poppy before leaving the patch');
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, () => assert.fail('Already on dry ground'),
    undefined, () => assert.fail('No bed ingredients have been crafted yet')), error => error === reachedPoppy);
  assert.deepEqual(attempts, [dandelion, poppy]);
});

test('the wool scout takes the other surveyed exit after repeating a ledge switchback (FbeqUB)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const north = [174, 63, 68];
  const junction = [174, 63, 69];
  const exit = [174, 62, 70];
  const sheep = { id: 1115, type: 'minecraft:sheep', pos: [183.49, 69, 63.72], distance: 12.31 };
  const cells = [north, junction, exit].map(([x, y, z]) => cell(x, y - 1, z));
  let tile = north;
  let position = [174.5, 63, 68.62];
  let walks = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        return { slots: tile === exit ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 15,
          position: { x: position[0], y: position[1], z: position[2] } };
      case 'get_entities': return { entities: [sheep] };
      case 'get_blocks': return { cells };
      case 'go_to':
        tile = [junction, north, junction, exit][walks++];
        assert.deepEqual(args.pos, tile);
        position = [tile[0] + 0.5, tile[1], tile[2] + 0.5];
        return { arrived: true, position, player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, async () => false), 'white');
  assert.equal(walks, 4);
});

test('the wool scout leaves a ledge after the first return from a dead end (bD2qGQ)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const ledge = [1, 75, 5];
  const deadEnd = [0, 74, 5];
  const exit = [1, 74, 6];
  const sheep = { id: 6, type: 'minecraft:sheep', pos: [-38, 69, 28], distance: 45.89 };
  const cells = [ledge, deadEnd, exit].map(([x, y, z]) => cell(x, y - 1, z));
  const steps = [ledge, deadEnd, ledge, exit];
  const landings = [[1.534, 75, 5.422], [0.378, 74, 5.522], [1.579, 75, 5.503]];
  const reachedExit = Symbol('reached exit');
  let position = [1.298, 74, 6.508];
  let walks = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20,
        position: { x: position[0], y: position[1], z: position[2] } };
      case 'get_entities': return { entities: [sheep] };
      case 'get_blocks': return { cells, origin: [-8, 70, -3], size: [17, 9, 17] };
      case 'go_to':
        assert.deepEqual(args.pos, steps[walks]);
        if (walks === landings.length) throw reachedExit;
        position = landings[walks++];
        return { arrived: true, position, player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false), error => error === reachedExit);
});

test('a48TEI: a wool scout turns off a slope after retracing it past the starting tile', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const trail = [[-72, 64, -105], [-79, 65, -105]];
  const cells = [64, 64, 64, 63, 63, 63, 63, 63, 63, 62].map((y, i) => cell(-79 + i, y, -105));
  for (const z of [-106, -107, -108]) cells.push(cell(-70, 62, z));
  const turned = new Error('Took the north exit');
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20,
        position: { x: -69.101, y: 63, z: -104.5 } };
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells };
      case 'look': return {};
      case 'go_to':
        assert.deepEqual(args.pos, [-70, 63, -108]);
        throw turned;
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, undefined, trail),
    error => error === turned);
});

test('the wool scout clears the blocked step before repeating a ledge (9TUUOL)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [26, 84, -5];
  const reversal = [27, 84, -5];
  const exit = [26, 84, -4];
  const leaf = [26, 85, -4];
  const player = { inWorld: true, onGround: true, health: 20, threats: [],
    position: { x: 26.515, y: 84, z: -4.496 } };
  const floor = [start, reversal, exit].map(([x, y, z]) => cell(x, y - 1, z));
  let cleared = false;
  let waypoint;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'look': return {};
      case 'get_blocks': return { cells: cleared ? floor : [...floor, cell(...leaf, 'oak_leaves')] };
      case 'break_block':
        assert.deepEqual(args.pos, leaf);
        cleared = true;
        return { broken: true };
      case 'go_to':
        assert.ok(cleared, `Clear the exit before walking back to ${args.pos}`);
        waypoint = args.pos;
        return { arrived: true, position: [26.5, 84, -3.5], player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  const scout = () => stepOut(action, player, [start, reversal, start], undefined, 'grass', undefined,
    undefined, undefined, 90, { avoidReversal: reversal, preferPasture: true });
  assert.ok(await scout());
  assert.ok(cleared);
  assert.equal(waypoint, undefined);
  assert.ok(await scout());
  assert.deepEqual(waypoint, exit);
});

test('the wool scout clears one block when a repeated ledge has no other dry exit (OGtQJr)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const ledge = [118, 73, 229];
  const lower = [117, 72, 229];
  const landing = [119, 74, 229];
  const sheep = { id: 1495, type: 'minecraft:sheep', pos: [127.59, 75, 231.3], distance: 9.52 };
  const cells = [
    cell(117, 71, 229), cell(118, 72, 229), cell(118, 73, 229, 'leaf_litter'),
    cell(119, 73, 229, 'dirt'), cell(...landing), cell(119, 75, 229, 'leaf_litter'),
    cell(118, 73, 228, 'dirt'), cell(118, 74, 228, 'dirt'), cell(118, 75, 228),
    cell(118, 73, 230, 'dirt'), cell(118, 74, 230, 'dirt'), cell(118, 75, 230),
  ];
  let position = { x: 118.51, y: 73, z: 229.49 };
  let crosshair;
  let cut;
  const reachedStep = new Error('Resumed scouting from the upper foothold');
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        if (position.y === landing[1]) throw reachedStep;
        return { slots: [{ id: 'minecraft:white_wool', count: 2 }] };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 17, position, crosshair };
      case 'get_entities': return { entities: [sheep] };
      case 'get_blocks': return { cells };
      case 'look': crosshair = { pos: args.at, block: 'minecraft:grass_block' }; return {};
      case 'break_block': cut = args.pos; return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, landing, 'Climb the supported step before repeating the dead-end walk');
        assert.deepEqual(cut, landing);
        position = { x: 119.35, y: 74, z: 229.5 };
        return { arrived: true, position: Object.values(position), player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, undefined, [ledge, lower]),
    error => error === reachedStep);
});

test('K78JEA: clear the approach to an uphill step before turning back along a ravine', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [154, 63, 45];
  const trail = [[144, 63, 45], start];
  const flock = [141, 69, 60];
  const cells = [
    ...Array.from({ length: 11 }, (_, i) => cell(145 + i, 62, 45)),
    cell(155, 63, 45, 'short_grass'), cell(155, 64, 45), cell(155, 62, 44, 'water'),
    cell(155, 63, 46, 'dirt'), cell(155, 64, 46, 'dirt'), cell(155, 65, 46),
    cell(154, 64, 46), cell(153, 64, 46), cell(153, 65, 47), cell(153, 66, 48),
    cell(153, 67, 49), cell(153, 67, 50),
  ];
  const { uphillScoutingStep } = await import('./expedition-navigation.mjs');
  const plan = terrain => uphillScoutingStep(terrain, start, flock, new Set(), { approachSurvey: { cells: terrain } });
  assert.equal(plan(cells.filter(b => b.x !== 155 || b.y !== 62 || b.z !== 45)), null, 'missing floor');
  assert.equal(plan([...cells, cell(155, 64, 44, 'water')]), null, 'water behind the cut');
  assert.equal(plan(cells.filter(b => b.x !== 153)), null, 'no uphill route beyond the stair');
  const player = { inWorld: true, onGround: true, health: 20, food: 20, threats: [],
    position: { x: 154.7, y: 63, z: 45.5 } };
  const cuts = [];
  const walks = [];
  const at = pos => cells.findIndex(({ x, y, z }) => String([x, y, z]) === String(pos));
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: [...cells] };
      case 'get_inventory': return { slots: [] };
      case 'observe': return player;
      case 'look': player.crosshair = { pos: args.at, block: cells[at(args.at)]?.b }; return {};
      case 'break_block':
        assert.ok(at(args.pos) >= 0);
        cells.splice(at(args.pos), 1);
        cuts.push(args.pos);
        return { broken: true };
      case 'go_to': {
        const [x, y, z] = args.pos;
        walks.push(args.pos);
        player.position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: Object.values(player.position), player: { onGround: true } };
      }
      default: assert.fail(name);
    }
  };
  assert.ok(await stepOut(action, player, trail, flock, 'elevation', new Set(),
    undefined, undefined, 90, { rejectedClimbs: new Set() }));
  assert.deepEqual(walks, [[155, 63, 45], [155, 64, 46]]);
  assert.deepEqual(cuts, [[155, 64, 45], [155, 64, 46], [155, 65, 46]]);
});

test('the wool scout cuts a step before retracing a level ledge toward higher sheep (qDPykT)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const trail = [[4, 96, -11], [4, 96, -16]];
  const flock = [73.73, 130, 12.48];
  const cells = Array.from({ length: 9 }, (_, i) => cell(4, 95, -16 + i));
  cells.push(cell(5, 96, -16, 'dirt'), cell(5, 97, -16, 'dirt'), cell(5, 98, -16));
  const player = { inWorld: true, onGround: true, health: 20, food: 20,
    position: { x: 4.499, y: 96, z: -15.588 } };
  const cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [] };
      case 'observe': return player;
      case 'look':
        player.crosshair = { pos: args.at, block: args.at?.[1] === 98 ? 'minecraft:grass_block' : 'minecraft:dirt' };
        return {};
      case 'break_block': cuts.push(args.pos); return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, [5, 97, -16]);
        assert.deepEqual(cuts, [[5, 98, -16], [5, 97, -16]]);
        player.position = { x: 5.5, y: 97, z: -15.5 };
        return { arrived: true, position: Object.values(player.position), player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  assert.ok(await stepOut(action, player, trail, flock, 'elevation', new Set(),
    undefined, undefined, 90, { rejectedClimbs: new Set() }));
  assert.equal(player.position.y, 97);
});

test('the wool scout steps across a branch to a checked grass landing (dDbZhw)', async () => {
  const { descendExpeditionCanopy, gatherWool } = await import('./expedition-home.mjs');
  let position = [-96.69, 116, -20.62];
  let cells = [
    cell(-97, 115, -21, 'oak_leaves'),
    cell(-96, 115, -21, 'oak_leaves'), cell(-96, 116, -21, 'oak_leaves'),
    cell(-95, 115, -21, 'oak_leaves'), cell(-95, 116, -21, 'oak_leaves'),
    cell(-96, 111, -21), cell(-96, 112, -21, 'leaf_litter'),
    cell(-95, 112, -21), cell(-95, 113, -21, 'leaf_litter'),
  ];
  const walks = [];
  const cuts = [];
  const reachedGround = new Error('The wool search resumed on grass');
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        if (position[1] === 112) throw reachedGround;
        return { slots: [] };
      case 'observe':
        return { inWorld: true, onGround: true, health: position[1] === 112 ? 19 : 20, food: 20,
          position: { x: position[0], y: position[1], z: position[2] } };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells };
      case 'look': return {};
      case 'go_to':
        walks.push(args.pos);
        assert.deepEqual(args.pos, [-96, 116, -21]);
        position = [-95.5, 116, -20.5];
        return { arrived: true, position, player: { onGround: true } };
      case 'break_block':
        cuts.push(args.pos);
        cells = cells.filter(({ x, y, z }) => String([x, y, z]) !== String(args.pos));
        if (String(args.pos) === '-96,115,-21') position = [-95.5, 112, -20.5];
        return { broken: true };
      default: assert.fail(name);
    }
  };

  await assert.rejects(gatherWool(action, player => descendExpeditionCanopy(action, player)), reachedGround);
  assert.deepEqual(walks, [[-96, 116, -21]]);
  assert.deepEqual(cuts, [[-96, 116, -21], [-96, 115, -21]]);
});

test('GkN4BO: climb the hillside toward high sheep instead of walking under it', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 18, threats: [],
    position: { x: 40.5, y: 91, z: -51.5 } };
  const sheep = { id: 15, type: 'minecraft:sheep', distance: 49.9, pos: [71.48, 103, -88.72] };
  const cells = [
    [40, 91, -52], [40, 92, -53], [40, 92, -54],
    [40, 92, -55], [40, 92, -56], [40, 92, -57], [40, 91, -58], [40, 91, -59], [40, 91, -60],
    [41, 91, -60], [42, 90, -60], [42, 90, -61], [43, 89, -61],
    [41, 92, -54], [42, 93, -54], [43, 93, -54], [44, 94, -54], [45, 95, -54], [46, 96, -54],
    [46, 96, -55], [46, 96, -56], [47, 97, -56], [48, 98, -56],
  ].map(([x, y, z]) => cell(x, y - 1, z));
  cells.push(cell(40, 94, -60, 'grass_block'), cell(41, 95, -60, 'grass_block'));
  const first = new Error('Recorded first step');
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') return player;
    if (name === 'get_entities') return { entities: args.type === 'sheep' ? [sheep] : [] };
    if (name === 'get_blocks') return { cells, origin: [29, 82, -63], size: [23, 19, 23] };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, [40, 92, -54]);
      throw first;
    }
    return {};
  };
  await assert.rejects(gatherWool(action, async () => false), error => error === first);
});

test('the wool scout takes the lower route toward a distant flock (D8Xfyh)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const ice = [257, 63, 175];
  const cells = [
    ...Array.from({ length: 6 }, (_, i) => cell(247 - i, 66 + i, 176)),
    ...Array.from({ length: 12 }, (_, i) => cell(247 + i, Math.max(62, 65 - i), 175,
      i >= 5 ? 'ice' : 'grass_block')),
    cell(258, 62, 174, 'ice'),
  ];
  let position = { x: 247.5, y: 66, z: 175.2 };
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        return { slots: position.y === ice[1] ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 17, position };
      case 'get_entities':
        return { entities: [{ id: 1768, type: 'minecraft:sheep', pos: [301, 75, 146], distance: 61.65 }] };
      case 'get_blocks': return { cells, origin: [236, 59, 164], size: [23, 15, 23] };
      case 'go_to':
        assert.deepEqual(args.pos, ice);
        position = { x: 257.5, y: 63, z: 175.5 };
        return { arrived: true, position: [position.x, position.y, position.z], player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, async () => false), 'white');
});

test('the wool scout descends to sheep on a shelf with a dry exit (PXDxs5)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const sheep = { id: 1297, type: 'minecraft:sheep', pos: [22.5, 84, -166.72] };
  let position = { x: 24.349, y: 90, z: -165.503 };
  const landing = [24, 87, -167];
  const cells = [
    cell(24, 89, -166), cell(25, 90, -166),
    cell(23, 86, -166), // Closer to the sheep, with no exit in this survey.
    cell(24, 86, -167), cell(25, 87, -167), cell(26, 87, -167), cell(27, 88, -167),
  ];
  const huntStarted = new Error('Started hunting from the lower shelf');
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [{ id: 'minecraft:white_wool', count: 2 }] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 19, position };
      case 'get_entities':
        if (args.type === 'minecraft:polar_bear') return { entities: [] };
        if (args.radius === 16) {
          assert.equal(position.y, landing[1]);
          throw huntStarted;
        }
        return { entities: [{ ...sheep, distance: Math.hypot(
          sheep.pos[0] - position.x, sheep.pos[1] - position.y, sheep.pos[2] - position.z) }] };
      case 'get_blocks':
        return { cells, origin: [16, 86, -174], size: [17, 9, 17], stats: { unloadedChunks: 0 } };
      case 'go_to':
        assert.deepEqual(args.pos, landing);
        position = { x: 24.5, y: 87, z: -166.5 };
        return { arrived: true, position: [position.x, position.y, position.z], player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false), huntStarted);
});

test('the wool scout takes the climb when a nearby flock is above the hollow (yi7Yhq)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const rise = [-533, 65, 514];
  const cells = [
    cell(-533, 62, 518),
    ...[517, 516, 515].map(z => cell(-533, 63, z)),
    cell(-533, 64, 514), cell(-534, 65, 514),
    cell(-534, 62, 518), ...[518, 519, 520].map(z => cell(-535, 62, z)),
    ...[-536, -537, -538, -539].map(x => cell(x, 61, 520)),
  ];
  let position = { x: -532.47, y: 63, z: 518.68 };
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: position.y === rise[1] ? [{ id: 'minecraft:black_wool', count: 3 }] : [] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 19, position };
      case 'get_entities':
        return { entities: [{ id: 17, type: 'minecraft:sheep', pos: [-540.49, 67, 522.25], distance: 9.69 }] };
      case 'get_blocks':
        return { cells, origin: args.center.map((coordinate, axis) => coordinate - Math.floor(args.size[axis] / 2)),
          size: args.size };
      case 'go_to':
        assert.deepEqual(args.pos, rise);
        position = { x: -532.5, y: 65, z: 514.5 };
        return { arrived: true, position: Object.values(position), player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, async () => false), 'black');
});

test('the wool scout keeps following short steps that gain ground on the flock (SMI6pb)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const trail = [[351, 66, 100], [355, 66, 105], [356, 66, 105], [356, 66, 106],
    [357, 66, 106], [356, 66, 106], [357, 65, 106], [357, 66, 107]];
  const sheep = { id: 1352, type: 'minecraft:sheep', pos: [382.84, 66, 135.18], distance: 36.79 };
  const step = [358, 66, 108];
  const cells = [cell(358, 64, 107), cell(357, 65, 107), cell(358, 65, 108),
    cell(359, 62, 107), cell(359, 64, 108), cell(358, 66, 108, 'fern')];
  let position = { x: 358.631, y: 65, z: 107.481 };
  let advanced = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: advanced ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        air: 300, health: 20, food: 18, timeOfDay: 4044, position };
      case 'get_entities': return { entities: [sheep] };
      case 'get_blocks': return { cells };
      case 'go_to':
        assert.deepEqual(args.pos, step, 'Take the next supported step toward the flock');
        advanced = true;
        position = { x: 358.5, y: 66, z: 108.5 };
        return { arrived: true, position: Object.values(position), player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, async () => false, undefined, undefined, undefined, trail), 'white');
  assert.ok(advanced);
});

test('a successful two-tile sheep loop retraces dry ground and defers the stationary sheep', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const floor = Array.from({ length: 41 }, (_, i) => cell(i - 20, 63, 0, 'grass_block'));
  const sheep = { id: 72, type: 'minecraft:sheep', distance: 55, pos: [55.5, 64, 0.5] };
  let x = -11;
  let walks = 0;
  let escaped = false;
  let freshWalk = false;
  let modelDecisions = 0;
  const scouting = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        return { slots: freshWalk ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe':
        return { inWorld: true, onGround: true, position: { x: x + 0.5, y: 64, z: 0.5 }, health: 20, food: 20 };
      case 'get_entities':
        if (args.type === 'minecraft:polar_bear') return { entities: [] };
        assert.equal(args.type, 'sheep');
        return { entities: [sheep] };
      case 'get_blocks':
        return { cells: floor };
      case 'go_to': {
        if (++walks <= 8) {
          // Successful arrivals can bounce inside the same small patch.
          x = walks % 2;
        } else if (!escaped) {
          assert.ok(args.pos[0] < 0, 'Retrace the route out before making more decisions about the flock');
          x = args.pos[0];
          escaped = x <= -9;
        } else {
          x = args.pos[0];
          freshWalk = true;
        }
        return { arrived: true, position: [x + 0.5, 64, 0.5] };
      }
      default: assert.fail(name);
    }
  };
  const color = await gatherWool(action, () => assert.fail('Known dry way out'), (_, routes) => {
    assert.ok(!escaped, 'The same stationary sheep must not immediately restart the loop');
    modelDecisions++;
    return routes[0];
  }, undefined, message => scouting.push(message));
  assert.equal(color, 'white');
  assert.equal(modelDecisions, 8);
  assert.ok(scouting.some(message => message.startsWith('The route keeps returning')));
});

test('the wool scout cuts a supported step into hunt range when a ledge loops (LST70E)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const trail = [
    [-328, 72, 216], [-328, 72, 215], [-326, 74, 215], [-326, 75, 216],
    [-327, 74, 216], [-326, 75, 216], [-326, 74, 215],
  ];
  const landing = [-326, 76, 217];
  const sheep = { id: 1550, type: 'minecraft:sheep', pos: [-328.46, 80, 220.20] };
  let position = { x: -325.49975, y: 75, z: 216.51672 };
  const cells = [
    ...trail.map(([x, y, z]) => cell(x, y - 1, z, 'grass_block')),
    cell(-326, 75, 217, 'dirt'), cell(-326, 76, 217, 'dirt'), cell(-326, 77, 217, 'grass_block'),
  ];
  const cut = [];
  let lookedAt;
  const huntStarted = new Error('Started the hunt from the upper foothold');
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [{ id: 'minecraft:white_wool', count: 2 }] };
      case 'observe': return {
        inWorld: true, onGround: true, health: 20, food: 18, position,
        crosshair: lookedAt && { pos: lookedAt, block: cells.find(({ x, y, z }) =>
          String([x, y, z]) === String(lookedAt))?.b },
      };
      case 'get_entities':
        if (args.radius === 16) {
          assert.equal(position.y, landing[1]);
          throw huntStarted;
        }
        return { entities: [{ ...sheep, distance: Math.hypot(...sheep.pos.map((value, axis) =>
          value - Object.values(position)[axis])) }] };
      case 'get_blocks': return { cells };
      case 'look': lookedAt = args.at; return {};
      case 'break_block': cut.push(args.pos); return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, landing, 'Climb onto the supported step before retracing');
        assert.deepEqual(cut, [[-326, 77, 217], [-326, 76, 217]]);
        position = { x: -325.5, y: 76, z: 217.5 };
        return { arrived: true, position: Object.values(position), player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, undefined, trail), error => {
    assert.equal(error, huntStarted);
    return true;
  });
});

test('a looping wool scout cuts a step toward distant uphill sheep before backtracking (Ezmvml)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const trail = [
    [218, 119, -20], [217, 116, -20], [217, 115, -19], [216, 114, -19],
    [216, 115, -20], [215, 114, -20], [216, 115, -20],
  ];
  const player = { inWorld: true, onGround: true, health: 20, food: 17,
    position: { x: 217.549, y: 116, z: -19.501 } };
  const sheep = { id: 712, type: 'minecraft:sheep', pos: [220.5, 127, 6.16], distance: 28.07 };
  const cells = [cell(217, 115, -20), cell(218, 116, -20, 'dirt'),
    cell(218, 117, -20, 'dirt'), cell(218, 118, -20)];
  const cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'observe': return player;
      case 'get_entities': return { entities: args.type === 'sheep' ? [sheep] : [] };
      case 'get_blocks': return { cells };
      case 'look':
        player.crosshair = { pos: args.at, block: args.at[1] === 118 ? 'minecraft:grass_block' : 'minecraft:dirt' };
        return {};
      case 'break_block': cuts.push(args.pos); return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, [218, 117, -20]);
        player.position = { x: 218.5, y: 117, z: -19.5 };
        return { arrived: true, position: Object.values(player.position), player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  const decision = new Error('First scouting decision');
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, () => { throw decision; }, trail),
    error => error === decision);
  assert.deepEqual(cuts, [[218, 118, -20], [218, 117, -20]]);
  assert.equal(player.position.y, 117);
});

test('a much closer approach can reopen a deferred sheep pursuit (82i1VU)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const ledge = { x: -194.514, y: 112, z: 1.356 };
  const afterPickup = { x: -194.579, y: 112, z: -6.470 };
  const firstSighting = { id: 4543, type: 'minecraft:sheep', pos: [-199.46, 117, -7.2], distance: 11.08 };
  const closerSighting = { ...firstSighting, pos: [-199.07, 116, -3.93], distance: 6.53 };
  const trail = Array.from({ length: 7 }, (_, i) => [-195, 112, 1 + i % 2]);
  const grass = [-195, -194, -193, -192, -191, -190].map(x => cell(x, 111, -7, 'grass_block'));
  grass.push(cell(-196, 111, -7, 'grass_block'), cell(-197, 112, -7, 'grass_block'));
  let inventoryReads = 0;
  let sightings = 0;
  let approach;
  const decisions = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        inventoryReads++;
        return { slots: [{ id: 'minecraft:white_wool', count: approach ? 3 : inventoryReads === 1 ? 0 : 1 }] };
      case 'observe':
        return { inWorld: true, onGround: true, health: 19, food: 17, timeOfDay: 6000,
          position: inventoryReads === 1 ? ledge : afterPickup };
      case 'get_entities':
        if (args.type === 'minecraft:polar_bear') return { entities: [] };
        return { entities: [sightings++ === 0 ? firstSighting : closerSighting] };
      case 'get_blocks':
        return sightings < 2 ? { cells: [] } : { cells: grass };
      case 'go_to':
        assert.deepEqual(args.pos, [-197, 113, -7], 'Take the supported uphill approach to the sheep');
        approach = args.pos;
        return { arrived: true, position: approach, player: { onGround: true } };
      default: assert.fail(name);
    }
  };
  const color = await gatherWool(action, async () => false, undefined, undefined,
    message => decisions.push(message), trail);
  assert.equal(color, 'white');
  assert.ok(decisions.some(message => message.startsWith('The route keeps returning')));
  assert.ok(decisions.some(message => message.startsWith('Saw a sheep about 7 blocks away')));
});

test('a stalled ravine approach defers the distant flock together (XJrGFT)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const trail = [[30, 81, 20], [32, 81, 20], [32, 81, 21], [31, 81, 21],
    [32, 81, 21], [32, 81, 20], [33, 81, 20]];
  const flock = [
    { id: 141, pos: [36.49, 95, 76.73], distance: 57.98 },
    { id: 140, pos: [36.06, 94, 78.74], distance: 59.70 },
    { id: 142, pos: [36, 94, 81], distance: 61.90 },
    { id: 139, pos: [40.28, 94, 82.5], distance: 63.63 },
  ];
  const nextDistances = [60.36, 61.96, 64.11, 66.51];
  const beganNewSearch = new Error('Started the next search');
  let backedAway = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'observe': return { inWorld: true, onGround: true, health: 18, food: 17,
        position: { x: backedAway ? 23.340 : 34.394, y: 81, z: backedAway ? 19.508 : 20.500 } };
      case 'get_entities': return { entities: args.type !== 'sheep' ? [] : backedAway
        ? flock.map((sheep, index) => ({ ...sheep, distance: nextDistances[index] })) : flock };
      case 'get_blocks': return { cells: [] };
      default: assert.fail(name);
    }
  };
  const report = message => {
    if (backedAway) {
      assert.match(message, /^No sheep nearby/);
      throw beganNewSearch;
    }
    assert.match(message, /^The route keeps returning/);
    backedAway = true;
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, report, trail),
    error => error === beganNewSearch || assert.fail(error.message));
});

test('the wool scout switches flocks instead of retrying the far end of the same flock (xCRnrj)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const trail = [[116, 73, 111], [123, 73, 115], [123, 73, 116], [124, 73, 116],
    [124, 73, 117], [125, 73, 117], [125, 73, 118], [125, 73, 117]];
  const sheep = [
    { id: 865, pos: [150.83, 77, 98.24] },
    { id: 864, pos: [157.19, 78, 98.2] },
    { id: 863, pos: [156.68, 78, 95.92] },
    { id: 862, pos: [160.22, 77, 95.47] },
    { id: 1020, pos: [93.55, 64, 181.49] },
  ];
  const decisions = [];
  const action = async (name, args) => {
    const backedAway = decisions.length > 0;
    const distances = backedAway ? [37.84, 43.82, 44.2, 47.52, 72.3] : [32.87, 38.29, 39.08, 42.16, 71.64];
    switch (name) {
      case 'get_inventory': return { slots: [{ id: 'minecraft:white_wool', count: 1 }] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 18,
        position: backedAway ? { x: 116.62, y: 73, z: 113.5 } : { x: 124.41, y: 73, z: 117.52 } };
      case 'get_entities': return { entities: args.type !== 'sheep' ? [] :
        sheep.map((animal, index) => ({ ...animal, distance: distances[index] })) };
      case 'get_blocks': return { cells: [] };
      default: assert.fail(name);
    }
  };
  const report = message => {
    decisions.push(message);
    if (decisions.length === 2) throw new Error('Chose a flock');
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, report, trail), /Chose a flock/);
  assert.match(decisions[0], /^The route keeps returning/);
  assert.match(decisions[1], /^Saw a sheep about 72 blocks away/);
});

test('a nearer flank outside the stalled survey reopens the wool chase (pp95NN)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const trail = [[10, 74, -65], [9, 75, -65], [8, 76, -65], [10, 74, -65],
    [9, 75, -65], [8, 76, -65], [9, 75, -65]];
  const sheep = { id: 4241, pos: [77.34, 87, -91.34] };
  const nextDecision = new Error('Resumed from new ground');
  let moved = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 17,
        position: moved ? { x: 16.5, y: 79, z: -77.39 } : { x: 9.48, y: 76, z: -65.52 } };
      case 'get_entities': return { entities: args.type === 'sheep'
        ? [{ ...sheep, distance: moved ? 62.91 : 73.42 }] : [] };
      case 'get_blocks': return { cells: [] };
      default: assert.fail(name);
    }
  };
  const report = message => {
    if (moved) {
      assert.match(message, /^Saw a sheep about 63 blocks away/);
      throw nextDecision;
    }
    assert.match(message, /^The route keeps returning/);
    moved = true;
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, report, trail),
    error => error === nextDecision || assert.fail(error.message));
});

test('a wool scout notices repeated footing across a small island before another lap', async () => {
  const { scoutingDetour } = await import('./expedition-home.mjs');
  const trail = [
    [-550, 63, -473], [-554, 63, -473], [-554, 64, -471], [-551, 64, -471], [-555, 64, -471], [-551, 64, -471], [-555, 64, -471], [-552, 64, -471],
    [-552, 64, -471], [-556, 64, -471], [-552, 64, -471], [-552, 63, -475], [-552, 64, -471], [-553, 64, -471], [-552, 64, -471], [-552, 64, -472],
  ];
  assert.deepEqual(scoutingDetour(trail)?.origin, trail.at(-1));

  const freshGround = Array.from({ length: 16 }, (_, index) => [index % 8, 64, Math.floor(index / 8)]);
  assert.equal(scoutingDetour(freshGround), null);
});

test('DmmSq1: the wool scout leaves a small patch after walking several lengths of it', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const trail = [
    [50, 63, 92], [50, 63, 96], [49, 63, 96], [49, 63, 97], [48, 64, 97], [48, 63, 98],
    [41, 64, 98], [41, 64, 97], [45, 64, 97], [45, 63, 87], [45, 63, 93], [45, 64, 95],
    [46, 64, 95], [46, 64, 98], [43, 64, 98],
  ];
  const action = async name => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20,
        position: { x: 43.5001, y: 63, z: 94.4341 } };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells: [] };
      default: assert.fail(name);
    }
  };
  const recovered = new Error('Chose to leave the searched ground');
  const report = message => {
    assert.match(message, /^The route keeps returning/);
    throw recovered;
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, report, trail),
    error => error === recovered || assert.fail(error.message));
});

test('ESLAhj: a wool scout resumes searching when its backtrack circles the same ledge', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const east = [-43, 77, -239];
  const west = [-44, 77, -239];
  const south = [-44, 77, -240];
  const laps = [east, west, south, west, east, west, south, west];
  const earlierTrail = [[-47, 80, -227], ...laps.slice(0, 7)];
  const terrain = [east, west, south].map(([x, y, z]) => cell(x, y - 1, z, 'grass_block'));
  const resumed = new Error('Resumed scouting after the backtrack loop');
  let walks = 0;
  let searches = 0;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:white_wool', count: 2 }] };
    if (name === 'observe') {
      const [x, y, z] = laps[walks];
      return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        position: { x: x + 0.5, y, z: z + 0.5 }, health: 20, food: 16, timeOfDay: 2110, threats: [] };
    }
    if (name === 'get_entities') {
      if (args.type === 'sheep' && ++searches === 2) throw resumed;
      return { entities: [] };
    }
    if (name === 'get_blocks') return { cells: terrain };
    if (name === 'look') return {};
    assert.equal(name, 'go_to');
    assert.ok(++walks < laps.length, 'The scout started another lap instead of looking for fresh footing');
    const [x, y, z] = laps[walks];
    return { arrived: true, position: [x + 0.5, y, z + 0.5] };
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, undefined, earlierTrail),
    error => error === resumed);
  assert.equal(walks, 7);
});

test('bR8PmR: a wool scout takes a side route when its dry backtrack starts oscillating', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const south = [-2, 108, -36];
  const north = [-2, 108, -40];
  const side = [-1, 108, -40];
  const trail = [south, north, south, north, south, north, south];
  const terrain = Array.from({ length: 5 }, (_, index) => cell(-2, 107, -40 + index, 'stone'));
  terrain.push(cell(-1, 107, -40, 'stone'));
  const turned = new Error('The scout took the surveyed side route');
  let position = north;
  let walks = 0;
  const action = async (name, args) => {
    const [x, y, z] = position;
    if (name === 'observe') return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
      position: { x: x + 0.5, y, z: z + 0.5 }, health: 20, food: 15, timeOfDay: 2110, threats: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: terrain };
    if (name === 'look') return {};
    assert.equal(name, 'go_to');
    if (++walks === 3) {
      assert.deepEqual(args.pos, side);
      throw turned;
    }
    assert.deepEqual(args.pos, walks === 1 ? south : north);
    position = args.pos;
    return { arrived: true, position: [position[0] + 0.5, position[1], position[2] + 0.5] };
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, undefined, trail),
    error => error === turned);
});

test('a wool scout leaves a dry walking loop by crossing to surveyed new ground', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const shore = [-4, -3, -2, 29, 30, 31, 32].map(x => cell(x, 62, 0, 'grass_block'));
  const water = Array.from({ length: 30 }, (_, index) => cell(index - 1, 62, 0, 'water'));
  const terrain = [...shore, ...water];
  const trail = Array.from({ length: 8 }, (_, index) => [-3 - index % 2, 63, 0]);
  let x = -2.5;
  const observe = () => {
    const inWater = x >= -1 && x < 29;
    return { inWorld: true, onGround: !inWater, inWater, air: 300, health: 20, food: 20, timeOfDay: 6000,
      position: { x, y: inWater ? 62.45 : 63, z: 0.5 }, threats: [] };
  };
  const action = async (name, args) => {
    if (name === 'observe') return observe();
    if (name === 'get_inventory') {
      return { slots: x >= 29 ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
    }
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') {
      return { cells: terrain.filter(({ x, y, z }) => [x, y, z].every((axis, index) =>
        Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
    }
    if (name === 'go_to') {
      assert.deepEqual(args.pos, [-2, 63, 0], 'Walk to the surveyed water entry before swimming');
      assert.equal(args.maxTicks, 40);
      x = -1.5;
      return { arrived: true };
    }
    assert.equal(name, 'move');
    assert.equal(args.yaw, -90);
    assert.equal(args.jump, observe().inWater);
    x = Math.min(29.5, x + 2);
    return {};
  };
  assert.equal(await gatherWool(action, async () => false, undefined, undefined, undefined, trail), 'white');
  assert.equal(x, 29.5);
});

test('a4DwBy: a wool scout takes a fresh bank when the dry backtrack leads into searched ground', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const trail = [
    [-54, 63, 146], [-59, 63, 141], [-62, 63, 141], [-62, 63, 140],
    [-63, 63, 140], [-63, 63, 136], [-60, 63, 136], [-61, 63, 136],
  ];
  const terrain = Array.from({ length: 29 }, (_, index) => {
    const z = 118 + index;
    return cell(-61, 62, z, z > 121 && z < 134 ? 'water' : 'grass_block');
  });
  const resumed = new Error('The scout checked for sheep from the new bank');
  let z = 138.62;
  const observe = () => {
    const inWater = z >= 122 && z < 134;
    return { inWorld: true, dimension: 'minecraft:overworld', onGround: !inWater, inWater,
      air: 300, health: 20, food: 20, timeOfDay: 1796, threats: [],
      position: { x: -60.5, y: inWater ? 62.45 : 63, z } };
  };
  const action = async (name, args) => {
    if (name === 'observe') return observe();
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:brown_wool', count: 1 }] };
    if (name === 'get_entities') {
      if (args.type === 'sheep' && z === 121.5) throw resumed;
      return { entities: [] };
    }
    if (name === 'get_blocks') {
      const [x, y, centerZ] = args.center;
      const [width, height, depth] = args.size;
      return { cells: terrain.filter(block => Math.abs(block.x - x) <= Math.floor(width / 2)
        && Math.abs(block.y - y) <= Math.floor(height / 2) && Math.abs(block.z - centerZ) <= Math.floor(depth / 2)) };
    }
    if (name === 'look') return {};
    if (name === 'go_to') {
      assert.equal(args.maxTicks, 40, 'Walk to the water entry before returning to the searched loop');
      z = args.pos[2] + 0.5;
      return { arrived: true };
    }
    assert.equal(name, 'move');
    assert.ok(Math.abs(args.yaw) === 180 && args.forward, 'Swim toward the surveyed landing');
    z = Math.max(121.5, z - 1.5);
    return {};
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, undefined, trail),
    error => error === resumed);
});

test('a wool scout crosses to a bank closer to the flock after a dry loop (P3tmBP)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const trail = [[104, 63, -130], [102, 64, -140], [103, 63, -140], [102, 64, -140],
    [102, 63, -141], [101, 64, -141], [101, 63, -142], [101, 64, -141]];
  const sheep = { id: 815, type: 'minecraft:sheep', pos: [153, 63, -156], distance: 52.6 };
  const bank = 160;
  const terrain = [101, 102, bank].map(x => cell(x, 62, -141, 'grass_block'))
    .concat(cell(bank, 62, -140, 'grass_block'))
    .concat(Array.from({ length: bank - 103 }, (_, i) => cell(103 + i, 62, -141, 'water')));
  let x = 102.739;
  const observe = () => {
    const inWater = x >= 103 && x < bank;
    return { inWorld: true, dimension: 'minecraft:overworld', onGround: !inWater, inWater,
      air: 300, health: 20, food: 19, timeOfDay: 2580,
      position: { x, y: inWater ? 62.45 : 63, z: -140.501 }, threats: [] };
  };
  const action = async (name, args) => {
    if (name === 'observe') return observe();
    if (name === 'get_inventory') return { slots: x >= bank ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
    if (name === 'get_entities') return { entities: [sheep] };
    if (name === 'get_blocks') {
      return { cells: terrain.filter(({ x, y, z }) => [x, y, z].every((axis, index) =>
        Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
    }
    assert.equal(name, 'move', 'Cross from the shoreline before retracing the exhausted dry path');
    assert.ok(Math.abs(args.yaw + 90) < 0.1);
    assert.equal(args.jump, observe().inWater);
    x = Math.min(bank + 0.5, x + 2);
    return {};
  };
  assert.equal(await gatherWool(action, async () => false, undefined, undefined, undefined, trail), 'white');
  assert.equal(x, bank + 0.5);
});

test('xA0Fgn: approach the river on the side toward the flock after a dry loop', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const trail = [[136, 65, -222], [136, 63, -223], [135, 64, -223], [136, 63, -223],
    [135, 64, -223], [134, 65, -223], [134, 63, -224]];
  const sheep = { id: 9, type: 'minecraft:sheep', pos: [171, 63, -274], distance: 62.96 };
  // Survey 267 had a one-step approach east and an eight-step approach west.
  const cells = [cell(133, 63, -224), cell(134, 62, -224), cell(134, 62, -225, 'water'),
    cell(132, 64, -224), cell(132, 64, -223), cell(131, 64, -223), cell(131, 64, -222),
    cell(130, 64, -222), cell(129, 63, -222), cell(128, 62, -222), cell(127, 62, -222),
    cell(127, 62, -223, 'water')];
  const approach = new Error('Shore approach chosen');
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
      health: 20, food: 20, air: 300, timeOfDay: 1078, position: { x: 133.469, y: 64, z: -223.407 } };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') return { entities: [sheep] };
    if (name === 'get_blocks') return { cells };
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, [134, 63, -224]);
    throw approach;
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, undefined, undefined, trail),
    error => error === approach);
});

test('fHPYeJ: measure a crossing from the actual takeoff, after walking to the shore', async () => {
  const { waterExitWaypoint } = await import('./expedition-navigation.mjs');
  const cells = [cell(-109, 62, -145), cell(-110, 62, -145, 'water'),
    cell(-110, 62, -144), cell(-111, 62, -144)];
  const plan = () => waterExitWaypoint(cells, [-109, 63, -145], 69, {
    fromShore: true, toward: [-110, 71, -220],
    acceptBank: ([x, y, z], departureDistance = Infinity) =>
      Math.hypot(x + 110, y - 71, z + 220) < Math.min(77.89, departureDistance),
  });
  assert.equal(plan().waypoint, null);
  cells.push(cell(-110, 62, -146), cell(-110, 62, -147));
  assert.deepEqual(plan().bank, [-110, 63, -146]);
});

test('rh786f: cross toward the flock when both river exits are walkable', async () => {
  const { leaveSearchedShore } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, air: 300,
    position: { x: -5.431, y: 63, z: -0.486 } };
  const flock = [-5.4, 67, -24.87];
  const cells = [cell(-6, 62, -1), cell(-6, 62, -13, 'sand'), cell(-6, 62, -14, 'sand'),
    cell(2, 62, -5), cell(2, 62, -6), cell(2, 62, -4, 'water'),
    ...Array.from({ length: 11 }, (_, i) => cell(-6, 62, -2 - i, 'water')),
    ...Array.from({ length: 8 }, (_, i) => cell(-5 + i, 62, -3, 'water'))];
  const secondStroke = async acceptBank => {
    const strokes = [];
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells };
      if (name === 'observe') return strokes.length === 1 ? { ...player, onGround: false, inWater: true,
        position: { x: -5.57, y: 61.986, z: -2.605 } } : null;
      assert.equal(name, 'move');
      strokes.push(args.yaw);
    };
    await leaveSearchedShore(action, player, acceptBank, flock);
    return strokes[1];
  };
  assert.ok(Math.abs(await secondStroke(() => true)) > 170, 'Keep swimming north toward the flock');
  assert.ok(Math.abs(await secondStroke(([x]) => x === 2) + 90) < 10, 'Turn east if the sand is excluded');
});

for (const [trial, bankX, flock] of [
  ['a8eUa3', 29, [44.13, 73, 9.86]],
  // FNj3F8: four blocks of water separated the island from the bank toward the sheep.
  ['FNj3F8', 23, [30.18, 64, 19.23]],
]) test(`a short river crossing advances a stalled wool pursuit (${trial})`, async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const shore = [18, 63, 19];
  const bank = [bankX, 63, 19];
  const trail = [[10, 67, 13], ...Array.from({ length: 8 }, () => shore)];
  const terrain = [cell(18, 62, 19, 'sand'), cell(bankX, 62, 19, 'grass_block'), cell(bankX, 62, 20, 'grass_block'),
    ...Array.from({ length: bankX - 19 }, (_, offset) => cell(19 + offset, 62, 19, 'water'))];
  let x = 18.5;
  const decisions = [];
  const action = async (name, args) => {
    const inWater = x >= 19 && x < bank[0];
    switch (name) {
      case 'observe':
        return { inWorld: true, dimension: 'minecraft:overworld', onGround: !inWater, inWater,
          air: 300, health: 20, food: 20, timeOfDay: 3631, position: { x, y: inWater ? 62.45 : 63, z: 19.5 } };
      case 'get_inventory':
        return { slots: x >= bank[0] ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'get_entities':
        return { entities: [{ id: 20, type: 'minecraft:sheep', pos: flock,
          distance: Math.hypot(x - flock[0], 63 - flock[1], 19.5 - flock[2]) }] };
      case 'get_blocks':
        return { cells: terrain.filter(({ x, y, z }) => [x, y, z].every((value, axis) =>
          Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
      case 'move':
        assert.deepEqual(decisions, [], 'Swim directly out of the detected loop');
        assert.equal(args.yaw, -90);
        x = Math.min(bank[0] + 0.5, x + 2);
        return {};
      default:
        assert.fail(`Expected to swim to the closer dry bank, got ${name}`);
    }
  };
  assert.equal(await gatherWool(action, async () => false, undefined, undefined,
    message => decisions.push(message), trail), 'white');
  assert.equal(x, bank[0] + 0.5);
  assert.deepEqual(decisions, ['Crossed to a new dry shore. Continuing the wool search.']);
});

test('a crossing that closes on the flock counts as daylight pursuit (hsxCok)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const flock = [115, 71, 59];
  const bank = 92.463;
  const z = 19.233;
  const trail = Array.from({ length: 8 }, () => [75, 63, 19]);
  // Straighten the surveyed crossing, keeping the trial's shore elevations and landing.
  const terrain = [cell(75, 62, 19, 'sand'), cell(92, 62, 20),
    ...Array.from({ length: 16 }, (_, i) => cell(76 + i, 62, 19, 'water')),
    ...Array.from({ length: 7 }, (_, i) => cell(92 + i, 62, 19))];
  const nextWalk = new Error('Continued toward the flock');
  const surveyedShelter = new Error('Surveyed the ground for shelter');
  for (const arrivalTick of [10_613, 11_500]) {
    let x = 75.5;
    const action = async (name, args) => {
      const inWater = x >= 76 && x < bank;
      const timeOfDay = x >= bank ? arrivalTick : 10_254;
      if (name === 'observe') return { inWorld: true, dimension: 'minecraft:overworld', onGround: !inWater,
        inWater, air: 300, health: 20, food: 17, timeOfDay, gameTime: timeOfDay, threats: [],
        position: { x, y: inWater ? 62.45 : 63, z } };
      if (name === 'get_inventory') return { slots: [{ id: 'minecraft:oak_planks', count: 5 }] };
      if (name === 'get_entities') return { entities: [{ id: 2595, type: 'minecraft:sheep', pos: flock,
        distance: Math.hypot(x - flock[0], 63 - flock[1], z - flock[2]) }] };
      if (name === 'get_blocks') {
        if (args.size[0] === 9) throw surveyedShelter;
        return { cells: terrain.filter(({ x, y, z }) => [x, y, z].every((value, axis) =>
          Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
      }
      if (name === 'go_to') {
        assert.equal(x, bank);
        assert.ok(args.pos[0] > 92);
        throw nextWalk;
      }
      assert.equal(name, 'move');
      x = Math.min(bank, x + 2);
      return {};
    };
    const expected = arrivalTick === 10_613 ? nextWalk : surveyedShelter;
    await assert.rejects(gatherWool(action, async () => false, undefined, undefined, undefined, trail),
      error => error === expected);
  }
});

test('a stalled wool scout crosses the three-block stream to the dandelions in pGkQja', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const dandelion = 'minecraft:dandelion';
  const flowers = [[-46, 63, 4], [-48, 63, 4], [-49, 63, 4]];
  const cells = flowers.map(([x, y, z]) => cell(x, y, z, 'dandelion'));
  for (const z of [4, 5, 6]) {
    for (const x of [-49, -48, -47, -46, -42, -41, -40, -39]) {
      if (x === -42 && z === 6) cells.push(cell(x, 62, z, 'water'));
      else cells.push(cell(x, 62, z));
    }
    for (const x of [-45, -44, -43]) cells.push(cell(x, 62, z, 'water'));
  }
  const stances = [[-41.445, 5.500], [-41.472, 4.675], [-40.678, 4.512],
    [-41.262, 4.525], [-41.485, 5.377], [-41.464, 4.794]];
  let [x, z] = stances[0];
  let walks = 0;
  const harvested = new Error('Harvested the first dandelion across the stream');
  const action = async (name, args) => {
    const inWater = x < -42 && x >= -45;
    const position = { x, y: inWater ? 62.45 : 63, z };
    switch (name) {
      case 'observe': return { inWorld: true, onGround: !inWater, inWater, position,
        air: 300, health: 20, food: 20, dimension: 'minecraft:overworld', timeOfDay: 3200 };
      case 'get_inventory': return { slots: [{ id: 'minecraft:white_wool', count: 2 },
        { id: 'minecraft:gray_wool', count: 1 }] };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks': return { matches: args.blocks.includes(dandelion)
        ? [{ name: dandelion, positions: flowers }] : [] };
      case 'get_blocks': return { cells: cells.filter(({ x, y, z }) => [x, y, z].every((value, axis) =>
        Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
      case 'look': return {};
      case 'go_to':
        assert.ok(++walks <= 6, 'The dry approach stalled. Cross the stream before taking another dry step.');
        [x, z] = stances[Math.min(walks, stances.length - 1)];
        return { arrived: true, position: [x, 63, z] };
      case 'move':
        assert.ok(Math.abs(args.yaw - 90) < 20, 'Swim west toward the surveyed flower bank');
        assert.equal(args.jump, inWater);
        x = Math.max(-45.5, x - 1);
        return {};
      case 'break_block':
        assert.equal(Math.floor(x), -46, 'Harvest from dry ground on the far bank');
        assert.deepEqual(args.pos, flowers[0]);
        throw harvested;
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false, undefined, () => assert.fail('Harvest first')),
    error => error === harvested || assert.fail(error.message));
});

test('a scout with mixed wool retraces dry ground when it loops after losing sight of the flock', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const floor = Array.from({ length: 24 }, (_, i) => cell(80 + i, 62, 41, 'grass_block'));
  const observedTrail = [[86, 64, 41], ...Array.from({ length: 8 }, (_, i) => [97 + i % 2, 63, 41])];
  let x = 97;
  let escaped = false;
  const scouting = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        return { slots: [{ id: 'minecraft:white_wool', count: escaped ? 3 : 2 },
          { id: 'minecraft:black_wool', count: 2 }, { id: 'minecraft:mutton', count: 7 }] };
      case 'observe':
        return { inWorld: true, onGround: true, position: { x: x + 0.5, y: 63, z: 41.5 }, health: 20, food: 17 };
      case 'get_entities':
        if (args.type === 'minecraft:polar_bear') return { entities: [] };
        assert.equal(args.type, 'sheep');
        return { entities: [] };
      case 'get_blocks':
        return { cells: floor };
      case 'go_to':
        assert.ok(scouting.some(message => message.startsWith('The route keeps returning')),
          'A successful two-tile bounce needs a change of plan even when the flock is out of sight');
        assert.ok(args.pos[0] < 97, 'Retrace toward the last distinct patch of dry ground');
        x = args.pos[0];
        escaped = x <= 89;
        return { arrived: true, position: [x + 0.5, 63, 41.5] };
      default: assert.fail(name);
    }
  };
  assert.equal(await gatherWool(action, () => assert.fail('A dry path leads out of the patch'),
    () => assert.fail('Retracing an observed route needs no model decision'), undefined,
    message => scouting.push(message), observedTrail), 'white');
  assert.ok(escaped);
});

test('an observed closer approach makes a previously deferred stationary sheep eligible again', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const stalledTrail = [[-11, 64, 0], ...Array.from({ length: 8 }, (_, i) => [i % 2, 64, 0])];
  let x = 0;
  let backtracked = false;
  let reconsidered = false;
  let walks = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        return { slots: reconsidered ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 20, position: { x: x + 0.5, y: 64, z: 0.5 } };
      case 'get_entities':
        return { entities: [{ id: 72, type: 'minecraft:sheep', pos: [55.5, 64, 0.5], distance: Math.abs(55 - x) }] };
      case 'get_blocks': {
        const left = backtracked ? x : -12;
        return { cells: Array.from({ length: x + 13 - left }, (_, i) => cell(left + i, 63, 0, 'grass_block')) };
      }
      case 'go_to':
        assert.ok(++walks <= 10, 'A stationary sheep must become eligible from a materially closer approach');
        x = args.pos[0];
        backtracked ||= x <= -9;
        return { arrived: true, position: [x + 0.5, 64, 0.5] };
      default: assert.fail(name);
    }
  };
  const color = await gatherWool(action, () => assert.fail('A dry route is available'), (_, routes) => {
    assert.ok(backtracked && x >= 12, 'Recheck the flock only after reaching a materially different approach');
    reconsidered = true;
    return routes[0];
  }, undefined, undefined, stalledTrail);
  assert.equal(color, 'white');
});

test('ei9Zqh: run straight away from a pursuer just off the path instead of turning toward the group', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const player = { position: { x: 0.5, y: 85, z: 22.46 }, timeOfDay: 800, health: 13.2,
    threats: [{ id: 282, type: 'minecraft:pillager', distance: 11.9, lineOfSight: true }] };
  const entities = [[2.97, 87, 10.99], [-15.59, 84.14, 19.66], [-10.7, 79.28, 33.51]]
    .map((pos, i) => ({ type: 'minecraft:pillager', hostile: true, id: 282 + i, pos }));
  const cells = [cell(0, 84, 22), cell(0, 84, 23), cell(0, 84, 24), cell(0, 84, 25),
    cell(-1, 84, 22), cell(-2, 84, 22), cell(-3, 83, 22), cell(-3, 83, 23), cell(1, 84, 25)];
  let step;
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities };
    if (name === 'get_blocks') return { cells };
    if (name === 'set_reflexes') return {};
    assert.equal(name, 'go_to');
    step = args.pos;
    return { arrived: true, position: step };
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.deepEqual(step, [0, 85, 25]);
});

test('an unarmored scout runs away from a close skeleton along native dry waypoints', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const player = { position: { x: 0.5, y: 64, z: 0.5 }, timeOfDay: 15_000, health: 20,
    threats: [{ id: 71, type: 'minecraft:skeleton', distance: 4 }] };
  const ground = Array.from({ length: 17 }, (_, i) => cell(i - 8, 63, 0));
  let stepped = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [{ id: 71, hostile: true, pos: [4.5, 64, 0.5] }] };
      case 'get_blocks': return { cells: ground };
      case 'go_to': stepped = args.pos[0] < 0; return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.ok(stepped);
});

test('a wounded scout retreats from a witch before entering melee range', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const witch = { id: 42, type: 'minecraft:witch', distance: 11.4, hostile: true, pos: [11.9, 63, 0.5] };
  const player = { position: { x: 0.5, y: 63, z: 0.5 }, timeOfDay: 960, health: 10.36,
    threats: [witch] };
  const ground = Array.from({ length: 17 }, (_, index) => cell(index - 8, 62, 0));
  const steps = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: args.radius >= witch.distance ? [witch] : [] };
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        steps.push(args.pos);
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.ok(steps[0][0] < player.position.x);
});

test('rq48Lm: leave a visible witch’s range before scouting or stopping for food', async () => {
  const { retreatFromNearbyMob, canPauseForHealingMeal } = await import('./expedition-home.mjs');
  const witch = { id: 1590, type: 'minecraft:witch', hostile: true, distance: 9.3, pos: [-91.2, 119, 197.5] };
  const threat = { id: witch.id, type: witch.type, distance: witch.distance, lineOfSight: true };
  const player = { position: { x: -100.5, y: 119, z: 197.5 }, inWorld: true, onGround: true,
    timeOfDay: 6814, health: 20, food: 18, threats: [threat] };
  const steps = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: args.radius >= witch.distance ? [witch] : [] };
      case 'get_blocks': return { cells: Array.from({ length: 15 }, (_, i) => cell(-108 + i, 118, 197)) };
      case 'look': case 'set_reflexes': return {};
      case 'go_to':
        steps.push(args.pos);
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.ok(steps[0][0] < Math.floor(player.position.x));
  const hurt = { ...player, health: 10, food: 17 };
  assert.equal(canPauseForHealingMeal(hurt), false);
  const hidden = [{ ...threat, lineOfSight: false }];
  assert.equal(canPauseForHealingMeal({ ...hurt, threats: hidden }), true);
  assert.equal(await retreatFromNearbyMob(action, { ...player, threats: hidden }, [], new Set()), false);
  const protectedScout = { ...player, offhand: { id: 'minecraft:shield' } };
  assert.equal(await retreatFromNearbyMob(action, protectedScout, [], new Set(), 7, 16, 7), true);
});

test('a scout lowers the movement camera for an observed Enderman in daylight', async () => {
  const { lookAlongWalk } = await import('./expedition-home.mjs');
  const player = { dimension: 'minecraft:overworld', timeOfDay: 3361,
    threats: [{ type: 'minecraft:enderman', distance: 10.5 }] };
  const calls = [];
  const action = async (name, args) => {
    calls.push([name, args]);
    if (name === 'get_entities') return { entities: [{ type: 'minecraft:enderman' }] };
  };
  await lookAlongWalk(action, player);
  assert.deepEqual(calls.splice(0), [['look', { pitch: 26 }]]);
  await lookAlongWalk(action, { ...player, threats: [] });
  assert.deepEqual(calls.splice(0), [['look', { pitch: 4 }]]);
  await lookAlongWalk(action, { ...player, timeOfDay: 16_000, threats: [] });
  assert.deepEqual(calls, [
    ['get_entities', { type: 'enderman', radius: 18, max: 8 }],
    ['look', { pitch: 26 }],
  ]);
});

test('an Overworld scout routes away from an Enderman before the melee reflex can engage', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const enderman = { id: 4655, type: 'minecraft:enderman', distance: 11, health: 40,
    hostile: true, pos: [77.5, 80, 24.0] };
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 720,
    dimension: 'minecraft:overworld', position: { x: 86.45, y: 80, z: 30.25 }, threats: [enderman] };
  const ground = [86, 87, 88, 89, 90].map(x => cell(x, 79, 30));
  const walked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities':
        return { entities: args.radius >= 11 ? [enderman] : [] };
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        walked.push(args.pos);
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.deepEqual(walked, [[90, 80, 30]]);
  assert.equal(await retreatFromNearbyMob(action, { ...player, dimension: 'minecraft:the_end' }, [], new Set()), false);
});

test('a skeleton in shooting range interrupts an exposed daylight wait before it reaches seven blocks', async () => {
  const { waitForDaylightRecovery } = await import('./expedition-home.mjs');
  const skeleton = { id: 3029, type: 'minecraft:skeleton', hostile: true, distance: 10.3, pos: [10.8, 94, 0.5] };
  const floor = Array.from({ length: 17 }, (_, i) => cell(i - 8, 93, 0));
  let escaped = false;
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, dimension: 'minecraft:overworld',
      position: { x: 0.5, y: 94, z: 0.5 }, health: 20, timeOfDay: escaped ? 20 : 22_800,
      gameTime: 35_500, threats: escaped ? [] : [skeleton] };
    if (name === 'get_entities') return { entities: args.radius >= 11 ? [skeleton] : [] };
    if (name === 'get_blocks') return { cells: floor };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'go_to') {
      assert.ok(args.pos[0] < 0);
      escaped = true;
      return { arrived: true, position: args.pos };
    }
    assert.fail(name);
  };
  await waitForDaylightRecovery(action, [50, 94, 0], () => {});
  assert.ok(escaped);
});

test('a daylight wait measures an uneventful night in game ticks instead of completed evasions', async () => {
  const { waitForDaylightRecovery } = await import('./expedition-home.mjs');
  const startOfNight = 12_543;
  let x = 0;
  let elapsed = 0;
  let evasions = 0;
  const action = async (name, args) => {
    const archer = { id: 4485, type: 'minecraft:skeleton', distance: 10, hostile: true,
      pos: [x + 10.5, 64, 0.5] };
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
        position: { x: x + 0.5, y: 64, z: 0.5 }, threats: [archer],
        timeOfDay: (startOfNight + elapsed) % 24_000, gameTime: 30_000 + elapsed };
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [archer] };
      case 'get_blocks': return { cells: Array.from({ length: 17 }, (_, index) => cell(x + index - 8, 63, 0)) };
      case 'go_to':
        assert.ok(args.pos[0] < x);
        x = args.pos[0];
        evasions++;
        elapsed += 19;
        return { arrived: true, position: [x + 0.5, 64, 0.5] };
      default: assert.fail(name);
    }
  };
  await waitForDaylightRecovery(action, [50, 64, 0]);
  assert.ok(evasions > 500);
  assert.ok(startOfNight + elapsed >= 24_000);
});

test('a stalled native pause menu is closed before waiting for dawn', async () => {
  const { waitForDaylightRecovery } = await import('./expedition-home.mjs');
  let paused = true;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
        timeOfDay: paused ? 23_999 : 0, gameTime: paused ? 47_999 : 48_000,
        screen: paused ? 'PauseScreen' : undefined, position: { x: 0.5, y: 64, z: 0.5 } };
      case 'get_inventory': return { slots: [] };
      case 'get_blocks': return { cells: [] };
      case 'get_entities': return { entities: [] };
      case 'stop':
        assert.deepEqual(args, { closeScreen: true });
        paused = false;
        return {};
      default: assert.fail(name);
    }
  };
  const stationary = [];
  action.reportStationary = (phase, tick) => {
    stationary.push({ phase, tick });
    assert.equal(stationary.length, 1, 'The runner left the QA client paused');
  };
  await waitForDaylightRecovery(action, [50, 64, 0]);
  assert.equal(paused, false);
  assert.deepEqual(stationary, [{ phase: 'daylight', tick: 47_999 }]);
});

test('a night scout retries a missed inventory read, sleeps near camp, and repacks the field bed', async () => {
  const { waitForDaylightRecovery } = await import('./expedition-home.mjs');
  const stocked = { id: 'minecraft:white_bed', count: 1, slot: 1 };
  const ground = [cell(0, 63, 0), cell(2, 63, 0), cell(3, 63, 0)];
  let inventoryReads = 0;
  let placed;
  let slept = false;
  let packed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
        timeOfDay: slept ? 20 : 15_000, gameTime: 35_500, position: { x: 0.5, y: 64, z: 0.5 } };
      case 'get_inventory': return ++inventoryReads === 1 ? null
        : { slots: !slept || packed ? [stocked] : [], mainHand: stocked };
      case 'get_blocks': return { cells: placed ? [cell(...placed, 'white_bed'),
        cell(placed[0] === 2 ? 3 : 2, 64, 0, 'white_bed')] : ground };
      case 'select_slot':
        assert.equal(args.slot, stocked.slot);
        return { mainHand: stocked };
      case 'look': return {};
      case 'interact_block':
        if (args.face === 'up') {
          const [x, y, z] = args.pos;
          placed = [x, y + 1, z];
          return { success: true };
        }
        assert.ok(placed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      case 'break_block':
        assert.ok(slept);
        assert.deepEqual(args.pos, placed);
        placed = undefined;
        return { broken: true };
      case 'get_entities': return { entities: [{ id: 15, item: stocked, distance: 2, pos: [2, 64, 0] }] };
      case 'go_to':
        assert.equal(args.entityId, 15);
        packed = true;
        return { arrived: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await waitForDaylightRecovery(action, [18, 64, 0]);
  assert.ok(slept && packed, 'The scout must leave with the same field bed after sleeping');
  assert.equal(inventoryReads, 4, 'Retry one failed read before selecting the bed');
});

test('cover across an impassable gap does not draw the owner away from the dog', async () => {
  const { waitForDaylightRecovery } = await import('./expedition-home.mjs');
  const floor = [0, 1, 2, 4].map(x => cell(x, 63, 0, 'stone'));
  const cover = [cell(4, 66, 0), cell(5, 64, 0), cell(5, 65, 0), cell(4, 64, 1), cell(4, 65, 1)];
  let lookedForRoute = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay: lookedForRoute ? 20 : 18_000,
        gameTime: 35_500, position: { x: 0.5, y: 64, z: 0.5 }, threats: [] };
      case 'get_blocks':
        if (args.size[0] === 17) lookedForRoute = true;
        return { cells: [...floor, ...cover] };
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [] };
      default: assert.fail(`Unexpected action toward unreachable cover: ${name}`);
    }
  };
  await waitForDaylightRecovery(action, [50, 64, 0], () => {});
  assert.ok(lookedForRoute);
});

test('a nighttime catch-up wait does not postpone taking cover on a verified quarry stair', async () => {
  const { waitForDaylightRecovery } = await import('./expedition-home.mjs');
  const entrance = [-52, 74, 138];
  const shelter = [-55, 71, 138];
  // The failed native run had a three-step staircase under a grass overhang
  // with solid walls on both sides of the lowest landing.
  const terrain = [
    cell(-52, 73, 138), cell(-53, 72, 138, 'dirt'), cell(-54, 71, 138, 'stone'), cell(-55, 70, 138, 'stone'),
    cell(-55, 74, 138), cell(-55, 71, 137, 'dirt'), cell(-55, 72, 137, 'dirt'), cell(-55, 73, 137),
    cell(-55, 71, 139, 'stone'), cell(-55, 72, 139, 'dirt'), cell(-55, 73, 139, 'dirt'),
  ];
  let position = entrance;
  let surveyed = false;
  let waitedAtShelter = false;
  let exposedCatchUps = 0;
  const action = async (name, args) => {
    if (name === 'observe') {
      const [x, y, z] = position;
      return { inWorld: true, onGround: true, health: 20, threats: [], dimension: 'minecraft:overworld',
        timeOfDay: waitedAtShelter ? 50 : 12_858, gameTime: 30_000, position: { x: x + 0.5, y, z: z + 0.5 } };
    }
    if (name === 'get_blocks') {
      if (args.size[0] === 19) surveyed = true;
      return { cells: terrain };
    }
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, shelter);
      position = args.pos;
      return { arrived: true, position };
    }
    assert.fail(name);
  };
  await waitForDaylightRecovery(action, [-14, 79, 157], () => {}, {
    protectCompanion: async () => {
      if (!surveyed) {
        assert.equal(++exposedCatchUps, 1, 'Check for cover before another exposed catch-up wait');
        return true;
      }
      if (!waitedAtShelter) {
        assert.deepEqual(position, shelter, 'The next wait would leave the player and dog exposed above the covered stair');
        waitedAtShelter = true;
        return true;
      }
      return false;
    },
  });
  assert.ok(waitedAtShelter);
});

test('foraging stops waiting through the night if the original dog is starving or a meal is carried', async () => {
  const { waitForDaylightRecovery } = await import('./expedition-home.mjs');
  const camp = [226, 73, 1];
  for (const { health, carried } of [{ health: 8, carried: 0 }, { health: 12, carried: 2 }]) {
    const dog = { uuid: 'original', health, distance: 7, pos: [227, 69, -6] };
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld',
          gameTime: 68_719, timeOfDay: 18_609, health: 20, position: { x: 223.5, y: 66, z: -11.8 } };
        case 'get_inventory': return { slots: carried ? [{ id: 'minecraft:rotten_flesh', count: carried }] : [] };
        case 'get_entities':
          assert.equal(args.type, 'mushroom_yorkie:mushroom_yorkie', 'Check the dog before looking for cover');
          return { entities: [{ ...dog, uuid: 'other', health: 20 }, dog] };
        default: assert.fail(`The foraging wait delayed care by attempting ${name}`);
      }
    };
    await waitForDaylightRecovery(action, camp, undefined, { foragingCompanion: dog.uuid });
  }
});

test('at dawn the owner climbs out of water before finishing the wait or reunion', async () => {
  const { regroupExpeditionCompanion, waitForDaylightRecovery } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', distance: 4, health: 12, pos: [89.5, 64, 116.5] };
  for (const reunite of [false, true]) {
    let inWater = true;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: !inWater, inWater, air: inWater ? 140 : 300,
          dimension: 'minecraft:overworld', timeOfDay: 24, health: 17, position: { x: 85.5, y: inWater ? 61 : 64, z: 116.5 } };
        case 'get_blocks': return { cells: [] };
        case 'get_entities': return { entities: [dog] };
        case 'move':
          assert.equal(args.jump, true);
          inWater = false;
          return {};
        default: assert.fail(name);
      }
    };
    if (reunite) assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
    else await waitForDaylightRecovery(action, [90, 64, 116]);
    assert.equal(inWater, false, 'Verify dry footing before resuming an overland reunion');
  }
});

test('a wounded owner faces the archer with an offhand shield before taking a step toward Mushroom', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const archer = { id: 69, type: 'minecraft:skeleton', distance: 14 };
  const dog = { uuid: 'original', pos: [5.5, 64, 0.5], distance: 10, health: 2 };
  let shielded = false;
  let looked = false;
  let reunited = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, health: 5, onGround: true,
        position: { x: reunited ? 2.5 : -4.5, y: 64, z: 0.5 }, threats: shielded ? [] : [archer] };
      case 'get_entities': return { entities: [reunited ? { ...dog, distance: 3 } : dog] };
      case 'get_inventory': return { selectedSlot: 0, slots: [{ slot: 0, id: 'minecraft:stone_pickaxe' },
        { slot: 40, id: 'minecraft:shield', maxDamage: 336, damage: 1 }] };
      case 'look': assert.equal(args.entityId, archer.id); looked = true; return {};
      case 'use_item':
        assert.ok(looked && args.ticks >= 36);
        shielded = true;
        return { completed: true, health: 5 };
      case 'get_blocks': return { cells: Array.from({ length: 13 }, (_, x) => cell(x - 5, 63, 0)) };
      case 'go_to':
        assert.ok(shielded, 'Started across open ground before shielding');
        reunited = true;
        return { arrived: true, position: [2.5, 64, 0.5] };
      default: assert.fail(name);
    }
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
  assert.ok(reunited);
});

test('companion protection can interrupt a shield input without ending a living reunion', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const archer = { id: 69, type: 'minecraft:skeleton', distance: 13 };
  const dog = { uuid: 'original', pos: [5.5, 64, .5], distance: 10, health: 9 };
  let interrupted = false;
  let lastObserved = false;
  let arrived = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        if (interrupted) lastObserved = true;
        return { inWorld: true, health: 6, onGround: true, gameTime: interrupted ? 1_005 : 1_000,
          timeOfDay: 3000, position: { x: arrived ? 2.5 : -4.5, y: 64, z: .5 },
          threats: interrupted ? [] : [archer] };
      case 'get_entities': return { entities: [arrived ? { ...dog, distance: 3 } : dog] };
      case 'get_inventory': return { selectedSlot: 0, slots: [{ slot: 0, id: 'minecraft:stone_pickaxe' },
        { slot: 40, id: 'minecraft:shield', maxDamage: 336, damage: 1 }] };
      case 'look':
        assert.equal(args.entityId, archer.id);
        return {};
      case 'use_item':
        assert.equal(interrupted, false, 'The guard has already interrupted the shield input');
        interrupted = true;
        return null;
      case 'get_blocks': return { cells: Array.from({ length: 13 }, (_, x) => cell(x - 5, 63, 0)) };
      case 'go_to':
        assert.ok(lastObserved, 'Regrouping must observe the outcome of the companion intervention first');
        arrived = true;
        return { arrived: true, position: [2.5, 64, .5] };
      default: assert.fail(name);
    }
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
  assert.ok(interrupted && arrived);
});

test('a wool scout checks for a dugout at dusk despite mobs below the hillside', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const surveyed = new Error('The scout checked for a dugout');
  const player = {
    inWorld: true, onGround: true, health: 20, food: 18, dimension: 'minecraft:overworld',
    position: { x: -527.24, y: 72, z: 285.5 }, gameTime: 11_500, timeOfDay: 11_500,
    threats: [
      { type: 'minecraft:skeleton', pos: [-528.18, 58, 269.26], distance: 21.46, lineOfSight: false },
      { type: 'minecraft:zombie', pos: [-537.51, 52, 278.91], distance: 23.43, lineOfSight: false },
    ],
  };
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'observe') return player;
    if (name === 'get_blocks') {
      assert.deepEqual(args.size, [9, 11, 9]);
      throw surveyed;
    }
    assert.fail('The scout kept looking for wool before it checked for shelter');
  };
  await assert.rejects(gatherWool(action, async () => false), error => error === surveyed);
});

test('a wool scout starting after dark checks for shelter before chasing sheep (cHcD4I)', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const surveyed = new Error('The scout checked for a dugout');
  const player = { inWorld: true, onGround: true, health: 20, food: 20, dimension: 'minecraft:overworld',
    position: { x: -6.5198, y: 72, z: 8.4277 }, gameTime: 1038, timeOfDay: 14801, threats: [] };
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:cobblestone', count: 16 }] };
    if (name === 'observe') return player;
    if (name === 'get_blocks') {
      assert.deepEqual(args.center, [-7, 72, 8]);
      assert.deepEqual(args.size, [9, 11, 9]);
      throw surveyed;
    }
    assert.fail(`The scout used ${name} before checking for shelter`);
  };
  await assert.rejects(gatherWool(action, async () => false), error => error === surveyed);
});

test('an unshielded owner checks for a dugout before pursuing Mushroom under nighttime arrows', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const archer = { id: 31, type: 'minecraft:skeleton', distance: 13, pos: [47.5, 70, 606.5] };
  const dog = { uuid: 'original', health: 12, distance: 10, pos: [24.5, 70, 606.5] };
  const player = { inWorld: true, health: 10, onGround: true, dimension: 'minecraft:overworld',
    position: { x: 34.5, y: 70, z: 606.5 }, timeOfDay: 17_461, gameTime: 54_183, threats: [archer] };
  const surveyed = new Error('Surveyed terrain for an emergency dugout');
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_entities': return { entities: [dog] };
      case 'get_inventory': return { slots: [{ slot: 0, id: 'minecraft:stone_pickaxe', count: 1 }] };
      case 'get_blocks':
        assert.deepEqual(args.size, [9, 11, 9], 'Survey close cover before looking for a route through the open');
        throw surveyed;
      default: assert.fail(`Unexpected action before surveying cover: ${name}`);
    }
  };
  await assert.rejects(regroupExpeditionCompanion(action, dog.uuid, dog.pos), error => error === surveyed);
});

test('a wounded owner crosses an adjacent quarry step with the shield raised toward the archer', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const waiting = { uuid: 'original', health: 12, pos: [6.0, 54, 216.63] };
  const skeleton = { id: 27, type: 'minecraft:skeleton', pos: [4.3, 51.62, 219.51], distance: 5.48, hostile: true };
  const cover = [-1, 54, 216];
  const blocks = [cell(-1, 52, 217, 'stone'), cell(-1, 53, 216, 'stone'), cell(-1, 57, 216, 'stone'),
    ...[54, 55, 56].flatMap(y => [cell(-2, y, 216, 'stone'), cell(-1, y, 215, 'stone')])];
  let position = { x: -0.52, y: 53, z: 217.3 };
  let dog = waiting;
  const controls = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { position, inWorld: true, onGround: true, health: 13, threats: [skeleton] };
      case 'get_inventory': return { selectedSlot: 0, slots: [{ slot: 40, id: 'minecraft:shield', maxDamage: 336 }] };
      case 'get_entities': return { entities: args.type === 'minecraft:skeleton'
        ? [skeleton] : [{ ...dog, distance: Math.hypot(...Object.values(position).map((axis, i) => axis - dog.pos[i])) }] };
      case 'get_blocks': return { cells: blocks };
      case 'look': controls.push({ name, ...args }); return {};
      case 'move': controls.push({ name, ...args }); return { started: true };
      case 'stop': return {};
      case 'use_item':
        controls.push({ name, ...args });
        position = { x: cover[0] + 0.5, y: cover[1], z: cover[2] + 0.5 };
        dog = { ...dog, pos: [3.21, 54, 216.63] };
        return { health: 13, completed: true };
      case 'go_to': assert.fail('A walking pulse without the shield would expose the owner');
      default: assert.fail(name);
    }
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
  assert.deepEqual(controls, [
    { name: 'look', yaw: -90, pitch: 15 },
    { name: 'move', left: true, jump: true, ticks: 11, wait: false },
    { name: 'use_item', ticks: 14 },
  ]);
});

test('an emergency dugout requires solid ground and leaves a three-step exit after its cap is removed', async () => {
  const { planEmergencyDugout } = await import('./expedition-navigation.mjs');
  const terrain = [];
  for (let x = -3; x <= 3; x++) {
    for (let z = -3; z <= 3; z++) {
      for (let y = 60; y < 64; y++) terrain.push(cell(x, y, z, 'stone'));
    }
  }
  const plan = planEmergencyDugout(terrain, [0, 64, 0]);
  assert.deepEqual(plan.dig, [[0, 63, 0], [0, 62, 0], [0, 61, 0]]);
  assert.deepEqual(plan.floor, [0, 61, 0]);
  assert.deepEqual(plan.cap, [0, 63, 0]);
  assert.deepEqual(plan.exit.map(step => step.landing), [[1, 62, 0], [2, 63, 0], [3, 64, 0]]);
  assert.ok(plan.exit.every(step => step.clear.every(block => String(block) !== String(plan.cap))));
  const raised = [...terrain, cell(1, 64, 0, 'grass_block'), cell(2, 64, 0, 'dirt')];
  assert.deepEqual(planEmergencyDugout(raised, [0, 64, 0]).exit[1].clear, [
    [1, 64, 0], [2, 63, 0], [2, 64, 0],
  ], "Open the ceiling over the player's head before aiming at the upper face of the next stair");
  const hillside = [...raised, cell(3, 66, 0, 'stone')];
  assert.deepEqual(planEmergencyDugout(hillside, [0, 64, 0]).exit.at(-1).landing, [0, 64, 3],
    'Prefer a stair that reaches open ground when the first direction ends under a hillside');
  const flooded = terrain.map(block => block.x === 0 && block.z === 0 && block.y === 60
    ? cell(0, 60, 0, 'lava') : block);
  assert.equal(planEmergencyDugout(flooded, [0, 64, 0]), null);
});

test('the last dugout stair leaves room to jump onto the bank (k7v0Rh)', async () => {
  const { planEmergencyDugout, dryWaypoint } = await import('./expedition-navigation.mjs');
  const shaft = [542, 68, 124];
  const bank = [539, 69, 125];
  const terrain = [cell(...bank, 'snow')];
  for (const [i, y] of [68, 67, 66, 66, 66, 66].entries()) terrain.push(cell(539, y, 125 + i, 'snow_block'));
  for (const [x, z, top] of [[542, 124, 67], [543, 124, 67], [542, 125, 67], [542, 123, 69],
    [541, 124, 68], [540, 124, 69], [539, 124, 70]]) {
    for (let y = 64; y <= top; y++) terrain.push(cell(x, y, z, 'snow_block'));
  }
  const plan = planEmergencyDugout(terrain, shaft);
  const rim = plan.exit.at(-1).landing;
  assert.deepEqual(rim, [539, 68, 124]);
  const cuts = new Set([...plan.dig, ...plan.exit.flatMap(step => step.clear)].map(String));
  const after = terrain.filter(({ x, y, z }) => !cuts.has(String([x, y, z])));
  let route;
  dryWaypoint(after, rim, [], undefined, 'grass', new Set(), undefined, undefined,
    { plannedRoute: path => { route = path; } });
  assert.deepEqual(route[0], bank);
  assert.equal(planEmergencyDugout([...terrain, cell(539, 71, 124, 'gravel')], shaft), null);
});

test('an emergency dugout can use solid snow but rejects a powder snow wall', async () => {
  const { planEmergencyDugout } = await import('./expedition-navigation.mjs');
  const terrain = [];
  for (let x = -3; x <= 3; x++) {
    for (let z = -3; z <= 3; z++) {
      for (let y = 60; y < 64; y++) terrain.push(cell(x, y, z, y > 61 ? 'snow_block' : 'stone'));
    }
  }
  const plan = planEmergencyDugout(terrain, [0, 64, 0]);
  assert.deepEqual(plan?.dig, [[0, 63, 0], [0, 62, 0], [0, 61, 0]]);
  assert.deepEqual(plan.exit.at(-1).landing, [3, 64, 0]);
  const powder = terrain.map(block => block.x === -1 && block.z === 0 && block.y === 62
    ? cell(-1, 62, 0, 'powder_snow') : block);
  assert.equal(planEmergencyDugout(powder, [0, 64, 0]), null);
});

test('a dusk scout mines a reachable terracotta dugout with the starter pickaxe (MVDePC)', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const cells = ['orange_terracotta', 'terracotta', 'red_terracotta', 'terracotta'].flatMap((type, layer) =>
    [64, 65, 66].flatMap(z => [493, 494, 495, 496, 497].map(x => cell(x, 92 + layer, z, type))));
  const player = { inWorld: true, onGround: true, health: 20, food: 6, timeOfDay: 10_507, threats: [],
    position: { x: 494.64, y: 96, z: 64.5 } };
  const options = { waitThroughNight: true, allowNearbySite: true };
  const checkedCut = new Error('Started mining the red terracotta layer');
  for (const damage of [58, 0]) {
    const slots = [{ id: 'minecraft:crafting_table', slot: 0, count: 1 },
      { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, damage, maxDamage: 59 },
      { id: 'minecraft:oak_planks', slot: 8, count: 5 }];
    let mainHand = slots[0];
    let position = player.position;
    let aim;
    const action = async (name, args) => {
      switch (name) {
        case 'get_blocks': return { cells };
        case 'go_to':
          assert.deepEqual(args.pos, [494, 96, 65]);
          position = { x: 494.5, y: 96, z: 65.5 };
          return { arrived: true };
        case 'get_inventory': return { slots, mainHand };
        case 'select_slot': mainHand = slots.find(stack => stack.slot === args.slot); return { mainHand };
        case 'look': aim = args.at; return {};
        case 'observe': return { ...player, position, crosshair: aim && {
          pos: aim, block: cells.find(({ x, y, z }) => String([x, y, z]) === String(aim))?.b,
        } };
        case 'break_block':
          assert.equal(damage, 0, 'Keep the shaft closed if the pickaxe cannot finish the route');
          assert.equal(mainHand.id, 'minecraft:wooden_pickaxe');
          assert.deepEqual(args.pos, [494, position.y - 1, 65]);
          if (position.y === 95) throw checkedCut;
          position = { ...position, y: 95 };
          return { broken: true };
        default: assert.fail(name);
      }
    };
    if (damage) assert.equal(await shelterUnderRangedFire(action, player, options), false);
    else await assert.rejects(shelterUnderRangedFire(action, player, options), error => error === checkedCut);
  }
});

test('a scout can take one supported step away from arrows to a usable dugout site', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const terrain = [];
  for (let x = -4; x <= 4; x++) {
    for (let z = -4; z <= 4; z++) {
      for (let y = 60; y <= 63; y++) terrain.push(cell(x, y, z, x === 1 && y === 61 && z === 0 ? 'water' : 'stone'));
    }
  }
  const owner = { inWorld: true, onGround: true, health: 9, position: { x: 0.5, y: 64, z: 0.5 },
    threats: [{ id: 22, type: 'minecraft:skeleton', distance: 8 }] };
  const checkedMove = new Error('Reached the sheltered step');
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: terrain };
    if (name === 'get_entities') return { entities: [{ id: 22, pos: [8.5, 64, 0.5] }] };
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, [-1, 64, 0]);
    throw checkedMove;
  };
  await assert.rejects(shelterUnderRangedFire(action, owner, { allowNearbySite: true }), error => error === checkedMove);
});

test('a zombie can interrupt the first dugout cut before shelter is retried from safe footing', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const terrain = new Map();
  for (let x = -3; x <= 3; x++) {
    for (let z = -3; z <= 3; z++) {
      for (let y = 60; y < 64; y++) terrain.set(String([x, y, z]), cell(x, y, z, 'stone'));
    }
  }
  terrain.set('0,64,0', cell(0, 64, 0, 'leaf_litter'));
  let position = { x: 0.82, y: 64, z: 0.25 };
  const player = { inWorld: true, health: 9.7, onGround: true, position };
  let health = player.health;
  let aim;
  let centered = false;
  let covered = false;
  let coveredPolls = 0;
  let combatInterrupt = true;
  let finalCutInterrupts = 0;
  let defenseWaits = 0;
  let selectedSlot = 0;
  const slots = [{ slot: 0, id: 'minecraft:stone_pickaxe', count: 1, maxDamage: 131 },
    { slot: 1, id: 'minecraft:cobblestone', count: 3 }];
  const ascents = [];
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks': return { cells: [...terrain.values()] };
      case 'get_inventory': return { slots, mainHand: slots[selectedSlot] };
      case 'select_slot': selectedSlot = args.slot; return { mainHand: slots[selectedSlot] };
      case 'move':
        assert.deepEqual({ ticks: args.ticks, forward: args.forward }, { ticks: 2, forward: true });
        position = { x: 0.5, y: 64, z: 0.5 };
        centered = true;
        return {};
      case 'look': aim = args.at; return {};
      case 'observe': {
        const hit = String(aim) === '0,63,0' && terrain.has('0,64,0') ? [0, 64, 0] : aim;
        const timeOfDay = covered ? [11_050, 13_000, 1_000][Math.min(coveredPolls++, 2)] : 11_000;
        const gameTime = timeOfDay === 1_000 ? 25_000 : timeOfDay;
        // WoY9IX: the spider is still closing after the first grounded sample.
        const threats = finalCutInterrupts && defenseWaits < 2
          ? [{ type: 'minecraft:spider', distance: 3.6 - defenseWaits * 0.2, lineOfSight: true }] : [];
        return { ...player, health, position, timeOfDay, gameTime, threats,
          crosshair: hit && { pos: hit, block: terrain.get(String(hit))?.b } };
      }
      case 'break_block':
        if (combatInterrupt && String(args.pos) === '0,63,0') {
          combatInterrupt = false;
          return { broken: false, reason: 'interrupted: defending against minecraft:zombie' };
        }
        if (String(args.pos) === '0,61,0' && finalCutInterrupts++ === 0) {
          assert.equal(position.y, 62);
          return { broken: false, reason: 'interrupted: defending against minecraft:spider' };
        }
        if (String(args.pos) === '0,61,0') assert.equal(defenseWaits, 4, 'Wait for three clear samples after the spider leaves');
        if (covered && String(args.pos) === '0,63,0') {
          assert.ok(coveredPolls >= 3, 'Keep the roof closed until the first daylight sample after sunset');
        }
        assert.ok(centered && terrain.delete(String(args.pos)));
        if (args.pos[0] === 0 && args.pos[2] === 0 && args.pos[1] === position.y - 1) {
          position = { ...position, y: args.pos[1] };
          // An arrow hit after the floor broke. The landing itself remains dry.
          if (position.y === 63) health = 6.7;
        }
        return { broken: true };
      case 'place_block':
        assert.equal(position.y, 61);
        assert.equal(health, 6.7);
        assert.deepEqual(args.pos, [0, 63, 0]);
        assert.equal(slots[selectedSlot].id, 'minecraft:cobblestone');
        terrain.set(String(args.pos), cell(...args.pos, 'cobblestone'));
        covered = true;
        return { blockAtPos: 'minecraft:cobblestone' };
      case 'go_to':
        assert.ok(covered && args.stopDistance >= 0.3);
        assert.ok(coveredPolls >= 3, 'Stay covered through sunset and resume at the next daylight');
        assert.equal(terrain.has('0,63,0'), false);
        ascents.push(args.pos[1]);
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), false);
  assert.ok(!covered && terrain.has('0,63,0') && !terrain.has('0,64,0'));
  assert.equal(await shelterUnderRangedFire(action, player, {
    waitThroughNight: true,
    wait: async () => { if (finalCutInterrupts === 1) defenseWaits++; },
  }), true);
  assert.equal(finalCutInterrupts, 2, 'Retry the interrupted cut once after verifying footing');
  assert.deepEqual(ascents, [62, 63, 64]);
});

for (const [cover, position, timeOfDay] of [
  ['short_grass', { x: -373.494, y: 64, z: 243.5 }, 10_532],
  ['wildflowers', { x: 12.511, y: 97, z: 7.431 }, 14_954], // ErbVZ7
]) test(`the emergency dugout clears ${cover} before mining the ground beneath it`, async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay, position };
  const surface = [Math.floor(position.x), position.y, Math.floor(position.z)];
  const [sx, sy, sz] = surface;
  const floor = [sx, sy - 1, sz];
  const terrain = [cell(...surface, cover)];
  for (let x = sx - 3; x <= sx + 3; x++) {
    for (let z = sz - 3; z <= sz + 3; z++) {
      for (let y = sy - 4; y < sy; y++) terrain.push(cell(x, y, z, y === sy - 1 ? 'grass_block' : 'dirt'));
    }
  }
  const attempted = [];
  let aim;
  let covered = true;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: terrain };
      case 'get_inventory': return { slots: [{ id: 'minecraft:oak_planks', count: 4 }] };
      case 'look': aim = args.at; return {};
      case 'observe': return { ...player, crosshair: {
        type: 'block', pos: covered ? surface : aim, block: covered ? `minecraft:${cover}` : 'minecraft:grass_block',
      } };
      case 'break_block':
        attempted.push(args.pos);
        if (covered) {
          assert.deepEqual(args.pos, surface);
          covered = false;
          return { broken: true };
        }
        assert.deepEqual(args.pos, floor);
        return { broken: false, reason: 'interrupted: defending against minecraft:zombie' };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), false);
  assert.deepEqual(attempted, [surface, floor]);
});

test('sRHafN: yield to a native retreat before the first dugout block opens', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 11, position: { x: 0.5, y: 78, z: 0.5 } };
  const cells = [];
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) {
    for (let y = 74; y <= 77; y++) cells.push(cell(x, y, z, y === 77 ? 'grass_block' : 'dirt'));
  }
  let cuts = 0;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:oak_planks', count: 5 }] };
    if (name === 'look') return {};
    if (name === 'observe') return { ...player, crosshair: { type: 'block', pos: [0, 77, 0], block: 'minecraft:grass_block' } };
    if (name === 'break_block') {
      cuts++;
      assert.deepEqual(args.pos, [0, 77, 0]);
      return { broken: false, ticks: 3, reason: 'interrupted: retreating from a nearby threat' };
    }
    assert.fail(name);
  };
  assert.equal(await shelterUnderRangedFire(action, player), false);
  assert.equal(cuts, 1);
});

test('a watcher request after the first dugout landing cannot interrupt the shelter (vTQ2gz)', async t => {
  const { mkdtemp, rm, writeFile } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const { requestName, watcherWheel } = await import('./expedition-wheel.mjs');
  const report = await mkdtemp(join(tmpdir(), 'dugout-wheel-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const request = join(report, requestName);
  const clock = Date.parse('2026-12-10T10:50:54.830Z');
  const ask = id => writeFile(request, JSON.stringify({ id, at: new Date(clock).toISOString() }));
  let position = { x: -92.46736583217441, y: 68, z: -103.50016948035379 };
  const player = { inWorld: true, onGround: true, health: 20, food: 10, timeOfDay: 10_741, position };
  const yieldWheel = watcherWheel(report, {
    now: () => clock, log: () => {}, wait: async () => {
      position = { x: -83.30000001192093, y: 68, z: -92.30000001192093 };
      await rm(request);
    },
  });
  const terrain = new Map();
  const put = (x, y, z, type) => terrain.set(String([x, y, z]), cell(x, y, z, type));
  for (let x = -97; x <= -89; x++) {
    for (let z = -108; z <= -100; z++) {
      for (let y = 63; y <= 67; y++) put(x, y, z, y === 67 ? 'grass_block' : 'dirt');
    }
  }
  put(-93, 68, -104, 'leaf_litter');
  const dirt = { id: 'minecraft:dirt', count: 3, slot: 2 };
  let aim;
  let requested = false;
  let capped = false;
  const action = async (name, args) => {
    await yieldWheel();
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks': return { cells: [...terrain.values()] };
      case 'get_inventory': return { slots: [dirt], mainHand: dirt };
      case 'select_slot': return { mainHand: dirt };
      case 'look': aim = args.at; return {};
      case 'observe': {
        if (position.y === 67 && !requested) {
          requested = true;
          await ask('scout-southeast');
        }
        const block = terrain.get(String(aim));
        const visible = block && Math.hypot(position.x - block.x - 0.5, position.z - block.z - 0.5) < 4;
        return { ...player, position,
          crosshair: visible ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block': {
        assert.ok(terrain.delete(String(args.pos)));
        const [x, y, z] = args.pos;
        if (!capped && x === -93 && z === -104 && y === position.y - 1) {
          position = y === 67
            ? { x: -92.28798607825378, y: 68, z: -103.50126992916736 }
            : { ...position, y };
        }
        return { broken: true };
      }
      case 'move':
        position = { x: -92.69999998807907, y: 67, z: -103.49839480520838 };
        return {};
      case 'place_block':
        assert.equal(position.y, 65);
        assert.deepEqual(args.pos, [-93, 67, -104]);
        put(...args.pos, 'dirt');
        capped = true;
        return { blockAtPos: dirt.id };
      case 'go_to':
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), true);
  assert.ok(requested && capped);
  assert.equal(position.y, 68);
  assert.equal(await yieldWheel(), false, 'Discard the scouting request based on the old position');
  await ask('new-plan');
  assert.equal(await yieldWheel(), true, 'A fresh plan can take over after the shelter exit');
});

test('aoBWoq: a slow night still leaves time for the dugout exit to clear at dawn', async () => {
  const beforeDawn = Array.from({ length: 596 }, (_, i) => 10_627 + Math.floor(i * (23_997 - 10_627) / 595));
  await waitForSafeDugoutExit([...beforeDawn, 24_018, 24_043, 24_075, 24_096, 24_121], () => 5.4);
});

test('55IkYb waits safely when the last hidden mob is already moving away at the dawn deadline', async () => {
  await waitForSafeDugoutExit([23_956, 24_005, 24_347, 24_396, 24_443, 24_510],
    tick => tick >= 24_396 ? 4.7 : 3);
});

test('a mob pacing back and forth at dawn cannot keep extending the shelter wait', async () => {
  await assert.rejects(waitForSafeDugoutExit([23_956, 24_005, 24_396, 24_450, 24_750, 24_800, 24_950],
    tick => [24_396, 24_750].includes(tick) ? 4.7 : 3), /exit stayed unsafe/);
});

test('a visible hazard moving away does not buy another dawn wait', async () => {
  await assert.rejects(waitForSafeDugoutExit([23_956, 24_005, 24_396, 24_443, 24_510],
    tick => tick >= 24_396 ? 4.7 : 3, true), /exit stayed unsafe/);
});

test('o8oEDS reports a closed world separately from a player hurt in a sealed dugout', async () => {
  await assert.rejects(verifyDugoutOpening([40_154, 40_155], () => [], undefined, { inWorld: false }),
    { message: 'The world closed while waiting in the dugout' });
  await assert.rejects(verifyDugoutOpening([40_154, 40_155], () => [], undefined, { health: 18 }),
    /dugout did not keep the player safe/);
  await assert.rejects(verifyDugoutOpening([40_154, 40_155], () => [], undefined, { inWorld: false, dead: true }),
    /dugout did not keep the player safe/);
});

test('FymM0x: keep the lid on while a hidden mob is closing on the dugout at dawn', async () => {
  const distances = new Map([[23_912, 15.1], [23_962, 13], [24_012, 9.6], [24_062, 4.9], [24_112, 8.3]]);
  await verifyDugoutOpening([...distances.keys()], tick => [
    { id: 4478, type: 'minecraft:creeper', distance: distances.get(tick), lineOfSight: false },
  ]);
});

test('a distant mob appearing at dawn does not inherit another mob’s approach', async () => {
  await verifyDugoutOpening([23_962, 24_012], tick => [
    { id: tick, type: 'minecraft:zombie', distance: tick < 24_000 ? 13 : 9.6, lineOfSight: false },
  ]);
});

test('eKICcJ: cover the shaft with dirt picked up on the way down instead of spending bed planks', async () => {
  await verifyDugoutOpening([23_962, 24_012], () => [], undefined, { collectDirt: true, planks: 3 });
});

test('2oTkK3: wait for a hidden creeper to clear the exit stairs even when the shaft is safe', async () => {
  const creeper = { id: 984, type: 'minecraft:creeper', distance: 7.9, lineOfSight: false };
  const offset = Math.sqrt(creeper.distance ** 2 - 3 ** 2);
  // The fixture climbs east. Keep the same range from the floor on both sides.
  await verifyDugoutOpening([23_977, 24_027, 24_327], () => [creeper],
    tick => [{ ...creeper, pos: [53.5 + (tick === 24_027 ? offset : -offset), 70, 1.5] }]);
});

function waitForSafeDugoutExit(ticks, distance, lineOfSight = false) {
  return verifyDugoutOpening(ticks, tick => tick < ticks.at(-1)
    ? [{ type: 'minecraft:skeleton', distance: distance(tick), lineOfSight }] : []);
}

test('7SeUS0: light the sealed dugout once when the zombie clears, then exit at dawn', async () => {
  const zombie = { type: 'minecraft:zombie', distance: 12.8, lineOfSight: false };
  const lights = await verifyDugoutOpening([17_486, 17_536, 17_586, 24_008],
    tick => tick === 17_486 ? [zombie] : [], undefined, { torches: 32 });
  assert.deepEqual(lights, [{ tick: 17_536, pos: [53, 66, 1], face: 'up' }]);
});

test('a sealed scout makes a torch from pocket supplies without spending the bed planks', async () => {
  const night = [17_486, 17_536, 17_586, 24_008];
  const safe = () => [];
  for (const fuel of ['coal', 'charcoal']) {
    const lights = await verifyDugoutOpening(night, safe, undefined, { fuel, sticks: 1 });
    assert.deepEqual(lights, [{ tick: 17_486, pos: [53, 66, 1], face: 'up' }]);
  }
  assert.deepEqual(await verifyDugoutOpening(night, safe, undefined, { fuel: 'coal', planks: 3 }), []);
  assert.deepEqual(await verifyDugoutOpening(night, safe, undefined, { sticks: 1 }), []);
});

test('z3Du5E: stop sprinting inside a sealed shaft and restore evasion on exit or timeout', async () => {
  const reflexes = { evadeCreepers: true };
  const distances = new Map([[23_569, 4], [24_021, 3.6], [24_423, 3.4]]);
  const hidden = tick => {
    assert.equal(reflexes.evadeCreepers, false, 'A sealed shaft has no room to flee');
    return [{ id: 4578, type: 'minecraft:creeper', distance: distances.get(tick), lineOfSight: false }];
  };
  await assert.rejects(verifyDugoutOpening([...distances.keys()], hidden, undefined, { reflexes }),
    /exit stayed unsafe/);
  assert.equal(reflexes.evadeCreepers, true);
  await verifyDugoutOpening([23_569, 24_021, 24_172], tick => tick === 24_172 ? [] : hidden(tick), undefined, { reflexes });
});

test('z3Du5E: leave a guarded roof intact and check the new opening from inside', async () => {
  const ticks = [23_569, 24_021, 24_423];
  const creeper = { id: 4578, type: 'minecraft:creeper', lineOfSight: false };
  const position = [52.53, 70, 2.78];
  const tunnel = { opened: [], walks: [] };
  const threats = () => [{ ...creeper, distance: tunnel.walks.length ? 8.6 : 3.4 }];
  const entities = () => [{ ...creeper, pos: position }];
  await verifyDugoutOpening(ticks, threats, entities, { tunnel, reflexes: { evadeCreepers: true } });
  assert.ok(tunnel.walks.length);
  assert.equal(tunnel.opened.length, 1);
  assert.notEqual(String(tunnel.opened[0]), '53,69,1');

  // The mob follows the scout to the new opening while the passage is being dug.
  tunnel.opened.length = tunnel.walks.length = 0;
  tunnel.start = ticks.at(-1);
  await assert.rejects(verifyDugoutOpening([...ticks, 24_824], () => [{ ...creeper, distance: 3.4 }], () => [
    { ...creeper, pos: tunnel.walks.length ? tunnel.walks.at(-1).map((v, i) => v + (i === 1 ? 3 : 0.5)) : position },
  ], { tunnel }), /exit stayed unsafe/);
  assert.ok(tunnel.walks.length);
  assert.deepEqual(tunnel.opened, []);

  tunnel.walks.length = 0;
  await assert.rejects(verifyDugoutOpening(ticks, threats, () => tunnel.walks.length ? [] : entities(), { tunnel }),
    /Could not confirm the new stairs/);
  assert.deepEqual(tunnel.opened, []);
});

test('MgbwrA: take one step down to keep the roof as the hillside drops away', async () => {
  const tunnel = { lower: true, opened: [], walks: [] };
  const creeper = { id: 5248, type: 'minecraft:creeper', lineOfSight: false };
  await verifyDugoutOpening([23_569, 24_021, 24_423],
    () => [{ ...creeper, distance: tunnel.walks.length ? 8.6 : 3.4 }],
    () => [{ ...creeper, pos: [52.53, 70, 2.78] }], { tunnel, reflexes: { evadeCreepers: true } });
  assert.deepEqual(tunnel.walks[0], [54, 66, 1]);
  assert.deepEqual(tunnel.opened, [[59, 68, 1]]);
});

test('a descending tunnel still needs a solid roof, floor and walls at the first drop', async () => {
  const { planCoveredExit } = await import('./expedition-navigation.mjs');
  const terrain = [];
  for (let x = 0; x <= 12; x++) for (let z = -1; z <= 1; z++) {
    for (let y = 66; y <= (x < 3 ? 70 : 69); y++) terrain.push(cell(x, y, z, 'dirt'));
  }
  const plan = cells => planCoveredExit(cells, [0, 68, 0], [[0.5, 71, 0.5]]);
  assert.deepEqual(plan(terrain)?.floor, [8, 67, 0]);
  for (const [x, y, z] of [[1, 70, 0], [1, 69, 1], [1, 66, 0], [1, 67, -1], [2, 69, 0]]) {
    const gap = terrain.filter(c => c.x !== x || c.y !== y || c.z !== z);
    assert.equal(plan(gap), null);
    assert.equal(plan([...gap, cell(x, y, z, 'water')]), null);
  }
});

test('the covered exit checks other stairs at the same opening before digging farther', async () => {
  const { planCoveredExit } = await import('./expedition-navigation.mjs');
  const cells = [];
  for (let x = -5; x <= -1; x++) for (let z = -126; z <= -114; z++) {
    for (let y = 62; y <= 65; y++) cells.push(cell(x, y, z, 'dirt'));
  }
  const plan = planCoveredExit(cells, [-3, 63, -115], [[-3.47, 66, -113.22]]);
  assert.deepEqual(plan.floor, [-3, 63, -121]);
  assert.deepEqual(plan.exit.map(step => step.landing), [[-3, 64, -122], [-3, 65, -123], [-3, 66, -124]]);
});

test('kuGRiP: give a newly guarded exit time to clear after reaching it under cover', async () => {
  const tunnel = { start: 24_423, lower: true, opened: [], walks: [] };
  const creeper = { id: 4578, type: 'minecraft:creeper', lineOfSight: false };
  const threats = tick => tick === 24_473 ? [] : [{ ...creeper, distance: tunnel.walks.length ? 5.9 : 6.2 }];
  await verifyDugoutOpening([23_569, 24_021, 24_423, 24_473], threats,
    () => [{ ...creeper, pos: [52.53, 70, 2.78] }], { tunnel, reflexes: { evadeCreepers: true } });
  assert.ok(tunnel.walks.length);
  assert.equal(tunnel.opened.length, 1);
});

test('1109xJ: a mob following the tunnel can leave a safe exit a few steps farther on', async () => {
  const tunnel = { start: 24_423, opened: [], walks: [] };
  const creeper = { id: 76, type: 'minecraft:creeper', lineOfSight: false };
  const hazard = () => tunnel.walks.length ? 53.4 : 50.4;
  const threats = () => [{ ...creeper, distance: Math.hypot(53.5 + tunnel.walks.length - hazard(), 3) }];
  await verifyDugoutOpening([23_569, 24_021, 24_423, 24_824], threats,
    () => [{ ...creeper, pos: [hazard(), 70, 1.5] }], { tunnel, reflexes: { evadeCreepers: true } });
  assert.equal(tunnel.walks.length, 7);
  assert.deepEqual(tunnel.opened, [[60, 69, 1]]);
});

test('5tnyGn: turn under a solid roof when the only clear steps are off the straight line', async () => {
  const { planCoveredExit } = await import('./expedition-navigation.mjs');
  // A pillager is on the lid. The west edge loses a wall at roof height.
  const terrain = [];
  for (let x = -10; x <= 0; x++) for (let z = -1; z <= 4; z++) {
    for (let y = 79; y <= 82; y++) {
      if (x === 0 && z === 0 && (y === 80 || y === 81)) continue;
      if (z === -1 && x <= -7 && y === 82) continue;
      terrain.push(cell(x, y, z, 'dirt'));
    }
  }
  const plan = (cells, dug = 0) => planCoveredExit(cells, [0, 80, 0], [[0.54, 83, 0.81]], dug);
  const route = plan(terrain);
  assert.deepEqual(route?.floor, [-7, 80, 1]);
  assert.equal(route.passage.length, 8);
  assert.ok(route.exit.every(({ landing: [x, , z] }) => !route.passage.some(([px, , pz]) => x === px && z === pz)));
  assert.equal(plan(terrain, 1), null, 'a bend does not renew the digging budget');
  for (const gap of ['-4,82,0', '-4,81,0', '-4,79,0']) {
    const missing = terrain.filter(c => String([c.x, c.y, c.z]) !== gap && String([c.x, c.y, c.z]) !== gap.replace(/0$/, '1'));
    assert.equal(plan(missing), null, 'the corner still needs a dry, enclosed passage');
  }
});

test('a covered stair cannot stand on the passage the scout just dug', async () => {
  const { planCoveredExit } = await import('./expedition-navigation.mjs');
  const bank = [];
  for (let x = -9; x <= 0; x++) for (let z = -1; z <= 1; z++) {
    for (let y = -1; y <= 2; y++) {
      // The roof has a thin edge. The first enclosed shaft is six steps west.
      if (y === 2 && z === 1 && x >= -5) continue;
      if (x === 0 && z === 0 && y >= 0) continue;
      bank.push(cell(x, y, z, 'dirt'));
    }
  }
  const plan = cells => planCoveredExit(cells, [0, 0, 0], [[4.8, 3, 0.5]]);
  assert.deepEqual(plan(bank).exit[0].landing, [-7, 1, 0]);
  assert.equal(plan(bank.filter(c => c.x !== -8 || c.y !== 1 || c.z !== 0)), null);
});

test('the covered exit needs a continuous roof, floor and dry walls, and clear stairs', async () => {
  const { planCoveredExit } = await import('./expedition-navigation.mjs');
  const terrain = [];
  for (let x = -1; x <= 12; x++) for (let z = -1; z <= 1; z++) {
    for (let y = 62; y <= 65; y++) terrain.push(cell(x, y, z, 'dirt'));
  }
  const plan = (cells, ...others) => planCoveredExit(cells, [0, 63, 0], [[0.5, 66, 0.5], ...others]);
  assert.deepEqual(plan(terrain).floor, [8, 63, 0]);
  assert.equal(planCoveredExit(terrain, [0, 63, 0], [[0.5, 66, 0.5]], 1), null,
    'A mob following the player does not reset the eight-step limit');
  for (const [x, y, z] of [[2, 65, 0], [4, 62, 0], [6, 64, 1], [5, 63, -1]]) {
    const gap = terrain.filter(c => c.x !== x || c.y !== y || c.z !== z);
    assert.equal(plan(gap), null);
    assert.equal(plan([...gap, cell(x, y, z, 'water')]), null);
  }
  assert.equal(plan(terrain, [16.5, 66, 0.5]), null, 'Stairs climb back within seven blocks');
});

async function verifyDugoutOpening(ticks, threatsAt, entitiesAt = () => [], {
    collectDirt = false, torches = 0, fuel, sticks = 0, planks = 5, reflexes = {}, tunnel, ...finalObservation
  } = {}) {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const terrain = new Map();
  for (let x = 49; x <= 57; x++) {
    for (let z = -3; z <= 5; z++) {
      const surface = x <= 50 ? 69 : 70;
      for (let y = 65; y < surface; y++) terrain.set(String([x, y, z]), cell(x, y, z, 'dirt'));
    }
  }
  if (tunnel) {
    for (let x = 58; x <= 65; x++) for (let z = 0; z <= 2; z++) {
      for (let y = 65; y < 70; y++) terrain.set(String([x, y, z]), cell(x, y, z, 'dirt'));
    }
  }
  if (tunnel?.lower) {
    for (const [key, c] of terrain) if (c.x >= 56 && c.y === 69) terrain.delete(key);
  }
  const cap = '53,69,1';
  const plank = { id: 'minecraft:oak_planks', count: planks, slot: 8 };
  const slots = [plank];
  if (fuel) slots.push({ id: 'minecraft:' + fuel, count: 1, slot: 1 });
  if (sticks) slots.push({ id: 'minecraft:stick', count: sticks, slot: 2 });
  if (torches) slots.push({ id: 'minecraft:torch', count: torches, slot: 4 });
  const lights = [];
  let mainHand = plank;
  const player = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    position: { x: 53.50109352789152, y: 70, z: 1.583436191560793 } };
  let aim;
  let sealed = false;
  let poll = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes':
        assert.ok(sealed);
        return Object.assign(reflexes, args);
      case 'get_entities': return { entities: entitiesAt(ticks[poll]) };
      case 'get_blocks': return { cells: [...terrain.values()] };
      case 'get_inventory': return { slots, mainHand };
      case 'select_slot': mainHand = slots.find(item => item.slot === args.slot); return { mainHand };
      case 'craft':
        assert.ok(sealed && fuel && sticks > 0);
        assert.deepEqual(args, { item: 'minecraft:torch', count: 4 });
        slots.push({ id: args.item, count: args.count, slot: 4 });
        return { success: true };
      case 'interact_block':
        assert.ok(sealed);
        assert.equal(mainHand.id, 'minecraft:torch');
        lights.push({ tick: ticks[poll], ...args });
        terrain.set('53,67,1', cell(53, 67, 1, 'torch'));
        return { success: true };
      case 'look': aim = args.at; return {};
      case 'observe': {
        const gameTime = sealed ? ticks[Math.min(poll, ticks.length - 1)] : 10_627;
        if (sealed && gameTime === ticks.at(-1) && Object.keys(finalObservation).length) return { ...player, ...finalObservation };
        const block = terrain.get(String(aim));
        return { ...player, gameTime, timeOfDay: gameTime % 24_000,
          threats: sealed ? threatsAt(gameTime) : [],
          crosshair: block ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block':
        assert.ok(terrain.delete(String(args.pos)));
        if (sealed) {
          if (tunnel) {
            assert.ok(terrain.has(cap), 'Keep the old roof closed');
            if (!tunnel.walks.length) assert.equal(ticks[poll], tunnel.start ?? ticks.at(-1), 'Wait before tunneling');
            if (args.pos[1] < (tunnel.lower && args.pos[0] >= 56 ? 68 : 69)) return { broken: true };
            tunnel.opened.push(args.pos);
          } else assert.equal(String(args.pos), cap);
          assert.notEqual(reflexes.evadeCreepers, false, 'Restore evasion before lifting the lid');
          assert.equal(ticks[poll], ticks.at(-1), 'Open the cap after a fresh dawn check clears the threat');
          sealed = false;
        } else if (args.pos[0] === 53 && args.pos[2] === 1) {
          player.position.y = args.pos[1];
          if (collectDirt && String(args.pos) === cap) {
            slots.push({ id: 'minecraft:dirt', count: 1, slot: 3 });
          }
        }
        return { broken: true };
      case 'place_block':
        assert.equal(String(args.pos), cap);
        assert.equal(mainHand.id, collectDirt ? 'minecraft:dirt' : plank.id);
        terrain.set(cap, cell(...args.pos, mainHand.id.slice('minecraft:'.length)));
        sealed = true;
        return { blockAtPos: mainHand.id };
      case 'go_to':
        if (sealed) tunnel.walks.push(args.pos);
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player, {
    waitThroughNight: true,
    wait: async ms => { if (ms === 2_500) assert.ok(++poll < ticks.length); },
  }), true);
  assert.equal(player.position.y, tunnel?.lower ? 69 : 70);
  return lights;
}

test('a dugout stair still works after snow falls away with its support', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const surface = [-29, 70, -29];
  const unsupportedSnow = [-28, 70, -29];
  const terrain = new Map([[String(unsupportedSnow), cell(...unsupportedSnow, 'snow')]]);
  for (let x = -33; x <= -25; x++) {
    for (let z = -33; z <= -25; z++) {
      for (let y = 65; y < 70; y++) terrain.set(String([x, y, z]), cell(x, y, z, 'dirt'));
    }
  }
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 100,
    position: { x: -28.5, y: 70, z: -28.5 } };
  const walks = [];
  let aim;
  let covered = false;
  let checkedSnow = false;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks':
        if (args.size.every(side => side === 1)) {
          assert.deepEqual(args.center, unsupportedSnow);
          checkedSnow = true;
          return { cells: [] };
        }
        return { cells: [...terrain.values()] };
      case 'get_inventory': return { mainHand: { id: 'minecraft:dirt' },
        slots: [{ id: 'minecraft:dirt', count: 4, slot: 0 }] };
      case 'select_slot': return { mainHand: { id: 'minecraft:dirt' } };
      case 'look': aim = args.at; return {};
      case 'observe': {
        const block = terrain.get(String(aim));
        return { ...player, crosshair: block ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block': {
        const [x, y, z] = args.pos;
        assert.ok(terrain.delete(String(args.pos)));
        if (!covered && x === surface[0] && z === surface[2]) player.position.y = y;
        if (String(args.pos) === '-28,69,-29') terrain.delete(String(unsupportedSnow));
        return { broken: true };
      }
      case 'place_block':
        covered = true;
        terrain.set(String(args.pos), cell(...args.pos, 'dirt'));
        return { blockAtPos: 'minecraft:dirt' };
      case 'go_to':
        walks.push(args.pos);
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), true);
  assert.equal(checkedSnow, true);
  assert.deepEqual(walks, [[-28, 68, -29], [-27, 69, -29], [-26, 70, -29]]);
});

test('eKkBje: a dugout exit aims below the block center at a supported snow layer', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const snow = [16, 79, 195];
  const terrain = new Map([[String(snow), cell(...snow, 'snow')]]);
  for (let x = 9; x <= 17; x++) {
    for (let z = 191; z <= 199; z++) {
      for (let y = 74; y < 79; y++) terrain.set(String([x, y, z]), cell(x, y, z, 'snow_block'));
    }
  }
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 100,
    position: { x: 13.5, y: 79, z: 195.5 } };
  const walks = [];
  let aim;
  let covered = false;
  let aimedLow = false;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks':
        return { cells: args.size.every(side => side === 1)
          ? [terrain.get(String(args.center))].filter(Boolean) : [...terrain.values()] };
      case 'get_inventory':
        return { mainHand: { id: 'minecraft:dirt' }, slots: [{ id: 'minecraft:dirt', count: 4, slot: 0 }] };
      case 'select_slot': return { mainHand: { id: 'minecraft:dirt' } };
      case 'look':
        if (args.at) {
          aim = String(args.at) === String(snow) ? [17, 79, 195] : args.at;
        } else {
          assert.equal(player.position.y, 78, 'Aim from the last confirmed step');
          assert.ok(args.pitch > 20 && args.pitch < 40, 'Aim at the shallow layer beneath the block center');
          aimedLow = true;
          aim = snow;
        }
        return {};
      case 'observe': {
        const block = terrain.get(String(aim));
        return { ...player, crosshair: block ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block': {
        assert.ok(terrain.delete(String(args.pos)));
        if (!covered && args.pos[0] === 13 && args.pos[2] === 195) player.position.y = args.pos[1];
        return { broken: true };
      }
      case 'place_block':
        covered = true;
        terrain.set(String(args.pos), cell(...args.pos, 'dirt'));
        return { blockAtPos: 'minecraft:dirt' };
      case 'go_to':
        walks.push(args.pos);
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), true);
  assert.ok(aimedLow);
  assert.deepEqual(walks, [[14, 77, 195], [15, 78, 195], snow]);
});

test('9BP11D: a creeper retreat that lands on the cut stair can finish the dugout exit', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const terrain = new Map([['-119,64,-32', cell(-119, 64, -32, 'birch_log')]]);
  for (let x = -124; x <= -116; x++) {
    for (let z = -36; z <= -28; z++) {
      for (let y = 60; y <= 63; y++) terrain.set(String([x, y, z]), cell(x, y, z, 'dirt'));
    }
  }
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 37,
    position: { x: -119.5, y: 64, z: -31.5 } };
  const walks = [];
  let aim;
  let capped = false;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks': return { cells: [...terrain.values()] };
      case 'get_inventory': return { mainHand: { id: 'minecraft:birch_planks' },
        slots: [{ id: 'minecraft:birch_planks', count: 5, slot: 8 }] };
      case 'select_slot': return { mainHand: { id: 'minecraft:birch_planks' } };
      case 'look': aim = args.at; return {};
      case 'observe': {
        const block = terrain.get(String(aim));
        return { ...player, crosshair: block ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block':
        assert.ok(terrain.delete(String(args.pos)));
        if (!capped) player.position.y = args.pos[1];
        return { broken: true };
      case 'place_block':
        capped = true;
        terrain.set(String(args.pos), cell(...args.pos, 'birch_planks'));
        return { blockAtPos: 'minecraft:birch_planks' };
      case 'go_to':
        walks.push(args.pos);
        if (walks.length === 1) {
          assert.deepEqual(args.pos, [-120, 62, -31]);
          player.position = { x: -119.46, y: 62, z: -30.65 };
          return { arrived: false, reason: 'backed away from a creeper' };
        }
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), true);
  assert.deepEqual(walks, [[-120, 62, -31], [-120, 63, -30], [-120, 64, -29]]);
});

test('fLZ65S: finish a dugout exit on the surface where the retreat actually stops', async () => {
  await checkSurfaceRetreat();
});

test('3Cd4Zx: resume scouting on a safe landing before the pursuing mob closes the gap', async () => {
  await checkSurfaceRetreat(true);
});

test('kdIMVE: a retreat from the second stair can reach the surface under a tree', async () => {
  await checkSurfaceRetreat(true, 'dark_oak_log');
  await assert.rejects(checkSurfaceRetreat(true, 'stone'), /Could not climb the emergency exit stair/);
});

async function checkSurfaceRetreat(pursued = false, roof) {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const surface = [-16, 71, -66];
  const exit = roof ? [-14, 70, -66] : [-13, 71, -66];
  const actualLanding = [-10, roof ? 70 : 72, -67];
  const terrain = new Map();
  for (let x = -20; x <= -9; x++) {
    for (let z = -70; z <= -62; z++) {
      const grassY = x > surface[0] ? 71 : 70;
      for (let y = 67; y <= grassY; y++) {
        terrain.set(String([x, y, z]), cell(x, y, z, y === grassY ? 'grass_block' : y === 67 ? 'stone' : 'dirt'));
      }
    }
  }
  if (roof) {
    for (let y = 69; y <= 73; y++) {
      const pos = [-10, y, -67];
      if (y === 70 || y === 71) terrain.delete(String(pos));
      else terrain.set(String(pos), cell(...pos, y === 69 ? 'grass_block' : roof));
    }
  }
  terrain.set(String(surface), cell(...surface, 'snow'));
  const plank = { id: 'minecraft:spruce_planks', count: 5, slot: 8 };
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 412,
    position: { x: -15.5, y: 71, z: -65.5 } };
  // The native retreat may have nearly finished before control comes back.
  const retreat = pursued ? [
    [-10.042, 72, -66.294, true, 1],
    [-9.893, 72, -66.333, true, 0],
    [-9.869, 72, -66.339, true, 0],
  ] : [
    [-13.281, 71.001, -65.515, false, 22],
    [-13.095, 71.252, -65.575, false, 19],
    [-12.752, 71, -65.673, true, 16],
    [-12.300, 71.420, -65.700, false, 14],
    [-12.239, 72.166, -65.716, false, 11],
    [-11.996, 72.177, -65.780, false, 8],
    [-11.752, 72, -65.844, true, 6],
    [-10.994, 72, -66.043, true, 3],
    [-10.728, 72, -66.113, true, 2],
    [-10.042, 72, -66.294, true, 0],
    [-9.893, 72, -66.333, true, 0],
    [-9.869, 72, -66.339, true, 0],
  ];
  let aim;
  let capped = false;
  let fleeing = false;
  let sample = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks':
        if (fleeing) {
          assert.deepEqual(args.center, [actualLanding[0], actualLanding[1] + 1, actualLanding[2]]);
          assert.ok(sample >= retreat.length, 'Survey after the retreat and its drift stop');
        }
        return { cells: [...terrain.values()].filter(({ x, y, z }) =>
          [x, y, z].every((value, axis) => Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
      case 'get_inventory': return { slots: [plank], mainHand: plank };
      case 'select_slot': return { mainHand: plank };
      case 'look': aim = args.at; return {};
      case 'observe': {
        if (fleeing) {
          const [x, y, z, onGround, moveTicksLeft] = retreat[Math.min(sample++, retreat.length - 1)];
          const threats = pursued ? [{ type: 'minecraft:creeper', distance: sample <= 7 ? 7.5 : 5.7 }] : [];
          return { ...player, position: { x, y: roof ? 70 : y, z }, onGround, agent: { moveTicksLeft }, threats };
        }
        const block = terrain.get(String(aim));
        return { ...player, crosshair: block ? { pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block':
        assert.ok(terrain.delete(String(args.pos)));
        if (!capped) player.position.y = args.pos[1];
        return { broken: true };
      case 'place_block':
        capped = true;
        terrain.set(String(args.pos), cell(...args.pos, 'spruce_planks'));
        return { blockAtPos: plank.id };
      case 'go_to': {
        const [x, y, z] = args.pos;
        if (String(args.pos) === String(exit)) {
          fleeing = true;
          return { arrived: false, reason: 'backed away from a creeper' };
        }
        player.position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), true);
}

test('3O6NDe: jump when the walker mistakes the cleared stair support for a wall', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const surface = [924, 87, 89];
  const firstStep = [924, 85, 90];
  const support = [924, 84, 90];
  const floorPosition = { x: 924.5250883072592, y: 84, z: 89.50044737078272 };
  const stoppedPosition = { x: 924.5126034812453, y: 84, z: 89.69999998807907 };
  const terrain = new Map();
  for (let x = 921; x <= 927; x++) {
    for (let z = 86; z <= 92; z++) {
      const grassY = x === 927 && z >= 89 ? 85 : 86;
      for (let y = 83; y <= grassY; y++) terrain.set(String([x, y, z]), cell(x, y, z, y === grassY ? 'grass_block' : 'dirt'));
    }
  }
  terrain.set(String(surface), cell(...surface, 'snow'));
  terrain.set('924,87,90', cell(924, 87, 90, 'snow'));
  const stack = { id: 'minecraft:cobblestone', count: 16, slot: 5 };
  const pickaxe = { id: 'minecraft:diamond_pickaxe', count: 1, slot: 8, maxDamage: 1561, damage: 0 };
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 43,
    position: { ...floorPosition, y: surface[1] } };
  let mainHand = stack;
  let aim;
  let capped = false;
  let jumped = false;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks':
        return { cells: [...terrain.values()].filter(({ x, y, z }) =>
          [x, y, z].every((value, axis) => Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
      case 'get_inventory': return { slots: [stack, pickaxe], mainHand };
      case 'select_slot':
        mainHand = args.slot === pickaxe.slot ? pickaxe : stack;
        return { mainHand };
      case 'look': aim = args.at; return {};
      case 'observe': {
        const block = terrain.get(String(aim));
        return { ...player, crosshair: block ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block':
        assert.notDeepEqual(args.pos, support);
        assert.ok(terrain.delete(String(args.pos)));
        if (!capped && args.pos[1] < surface[1]) player.position = { ...floorPosition, y: args.pos[1] };
        if (String(args.pos) === '924,86,90') terrain.delete('924,87,90');
        return { broken: true };
      case 'place_block':
        capped = true;
        terrain.set(String(args.pos), cell(...args.pos, 'cobblestone'));
        return { blockAtPos: stack.id };
      case 'go_to':
        if (String(args.pos) === String(firstStep)) {
          assert.deepEqual(player.position, floorPosition);
          player.position = stoppedPosition;
          return { arrived: false, reason: `blocked by minecraft:dirt at ${support} (feet); break it or go around` };
        }
        assert.ok(jumped, 'Reach the first stair before continuing up');
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      case 'move':
        assert.deepEqual(player.position, stoppedPosition);
        assert.ok(args.forward && args.jump && Math.abs(args.yaw - 0.9025832) < 0.01);
        jumped = true;
        player.position = { x: 924.5, y: 85, z: 90.5 };
        return {};
      default: assert.fail(name);
    }
  };
  assert.equal(await shelterUnderRangedFire(action, player), true);
  assert.ok(jumped && terrain.has(String(support)));
  assert.deepEqual(player.position, { x: 924.5, y: 87, z: 92.5 });
});

test('the dugout scout checks footing and resumes a stair cut interrupted by combat', async () => {
  await verifyInterruptedDugoutExit(false);
});

test('PSrzMN: finish defending the stair before retrying a cut through the opening', async () => {
  await verifyInterruptedDugoutExit(true);
});

test('FymM0x: let a hop finish before aiming back at the stair instead of the snow above it', async () => {
  await verifyInterruptedDugoutExit('hop');
});

test('SjYfE2: a mob briefly recoiling at the opening has not cleared the stair', async () => {
  await verifyInterruptedDugoutExit('recoil');
});

async function verifyInterruptedDugoutExit(obstruction) {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  const cap = [-108, 71, -97];
  const firstStep = [-108, 70, -96];
  const terrain = new Map();
  for (let x = -111; x <= -105; x++) {
    for (let z = -100; z <= -94; z++) {
      for (let y = 68; y <= 71; y++) terrain.set(String([x, y, z]), cell(x, y, z, y === 71 ? 'grass_block' : 'dirt'));
    }
  }
  // The east exit is covered, leaving the stairs toward positive Z as the open route.
  terrain.set('-105,74,-97', cell(-105, 74, -97, 'jungle_log'));
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 48,
    position: { x: -107.5, y: 72, z: -96.5 } };
  const stack = { id: 'minecraft:jungle_planks', count: 5, slot: 8 };
  const walks = [];
  let aim;
  let capped = false;
  let landingSamples = 0;
  let interruptedCut;
  let retriedCut = false;
  let waited = 0;
  let airborne = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'set_reflexes': return { evadeCreepers: false };
      case 'get_blocks':
        return { cells: args.size.every(side => side === 1)
          ? [terrain.get(String(args.center))].filter(Boolean) : [...terrain.values()] };
      case 'get_inventory': return { mainHand: stack, slots: [stack] };
      case 'select_slot': return { mainHand: stack };
      case 'look':
        if (walks.length === 1) assert.ok(player.onGround && landingSamples >= 3, 'Verify stable footing before cutting again');
        aim = args.at;
        return {};
      case 'observe': {
        const block = terrain.get(String(aim));
        if (walks.length === 1 && landingSamples++ === 1) {
          player.onGround = true;
          player.position = { x: -107.7101336274139, y: 70.1212968405392, z: -95.30000001192093 };
        }
        if (obstruction === 'hop' && walks.length === 1 && landingSamples > 3 && !interruptedCut && block) {
          interruptedCut = aim;
          airborne = 2;
        }
        if (airborne > 0) {
          airborne--;
          return { ...player, onGround: false, position: { ...player.position, y: player.position.y + 1.24 },
            crosshair: { type: 'block', pos: [aim[0], aim[1] + 1, aim[2]], block: 'minecraft:snow' } };
        }
        const threats = obstruction === 'recoil' && interruptedCut && waited < 1_000
          ? [{ type: 'minecraft:zombie', distance: 3.3, lineOfSight: waited !== 375 }]
          : obstruction === true && interruptedCut && waited < 1_000
          ? [{ type: 'minecraft:witch', distance: 1.3, lineOfSight: true }] : [];
        return { ...player, threats, crosshair: block ? { type: 'block', pos: aim, block: block.b } : { type: 'miss' } };
      }
      case 'break_block':
        if (walks.length === 1 && !interruptedCut) {
          interruptedCut = args.pos;
          if (obstruction) return { broken: false, reason: 'interrupted: defending against minecraft:witch' };
          player.health = 16;
          return { broken: false, reason: 'interrupted: took damage from minecraft:skeleton #3570 (health 16.0)' };
        }
        if (walks.length === 1 && String(args.pos) === String(interruptedCut)) {
          assert.ok(!obstruction || obstruction === 'hop' || waited >= 1_000, 'The opening is still guarded');
          retriedCut = true;
        }
        assert.ok(terrain.delete(String(args.pos)));
        if (!capped) player.position.y = args.pos[1];
        if (String(args.pos) !== String(firstStep)) return { broken: true };
        player.health = 19;
        player.position = { x: -107.50039650380147, y: 69, z: -96.30000001192093 };
        return { broken: false, reason: 'interrupted: took damage from unknown (fall, projectile or effect) (health 19.0)' };
      case 'place_block':
        assert.deepEqual(args.pos, cap);
        capped = true;
        terrain.set(String(cap), cell(...cap, 'jungle_planks'));
        return { blockAtPos: stack.id };
      case 'go_to':
        walks.push(args.pos);
        if (walks.length === 1) {
          assert.deepEqual(args.pos, firstStep);
          player.onGround = false;
          player.position = { x: -107.71645400619776, y: 70.7531999805212, z: -95.30000001192093 };
          return { arrived: true, ticks: 0, player: { onGround: false } };
        }
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const wait = async ms => { if (interruptedCut && !retriedCut) waited += ms; };
  assert.equal(await shelterUnderRangedFire(action, player, { wait }), true);
  assert.ok(retriedCut, 'Finish the interrupted cut from the same stair before moving');
  assert.deepEqual(walks, [firstStep, [-108, 71, -95], [-108, 72, -94]]);
}

test('a creeper at fourteen blocks diverts the next scouting walk before the fuse', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const player = { position: { x: 0.5, y: 64, z: 0.5 }, timeOfDay: 5_850, health: 16,
    threats: [{ id: 8721, type: 'minecraft:creeper', distance: 14.5 }] };
  const ground = Array.from({ length: 17 }, (_, i) => cell(i - 8, 63, 0));
  const action = async (name, args) => {
    if (name === 'get_entities') {
      assert.ok(args.radius >= 15);
      return { entities: [{ id: 8721, hostile: true, pos: [15, 64, 0.5] }] };
    }
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'go_to') {
      assert.ok(args.pos[0] < 0);
      return { arrived: true, position: args.pos };
    }
    assert.fail(name);
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
});

test('ohSDdb: flee west along the beach to gain ground on both the skeleton and the zombies', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const entities = [
    { id: 430, type: 'minecraft:skeleton', hostile: true, pos: [1003.18, 68, 417.3] },
    { id: 431, type: 'minecraft:creeper', hostile: true, pos: [1007.56, 67.14, 418.47] },
    { id: 333, type: 'minecraft:zombie', hostile: true, pos: [1002.33, 68, 434.37] },
    { id: 332, type: 'minecraft:zombie', hostile: true, pos: [1001.52, 68, 437.71] },
  ];
  const player = { position: { x: 997.075, y: 69.466, z: 422.382 }, health: 16, timeOfDay: 14317,
    threats: [{ id: 430, type: 'minecraft:skeleton', distance: 8, lineOfSight: true }] };
  const cells = [422, 423, 424, 425, 426].flatMap(z =>
    Array.from({ length: 8 }, (_, i) => cell(990 + i, i === 0 && z === 422 ? 67 : 68, z, 'sand')));
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities };
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells };
    if (name === 'go_to') {
      walks.push(args.pos);
      return { arrived: true, position: args.pos };
    }
    assert.fail(name);
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.deepEqual(walks, [[990, 68, 422]]);
});

test('LBTaby: retreat sideways when a spider and skeleton block the way away from a zombie', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const entities = [
    { id: 1171, type: 'minecraft:zombie', hostile: true, pos: [-115.19, 71, 9.58], distance: 6.25 },
    { id: 1053, type: 'minecraft:spider', hostile: true, pos: [-103.31, 67.24, 12.29], distance: 6.57 },
    { id: 585, type: 'minecraft:skeleton', hostile: true, pos: [-98.37, 66, 11.92], distance: 11.62 },
  ];
  const player = { position: { x: -109.41, y: 69, z: 11.50 }, health: 16, timeOfDay: 4669, onGround: true,
    threats: entities.map(({ id, type, distance }) => ({ id, type, distance, lineOfSight: true })) };
  const cells = [
    ...[69, 69, 68, 68, 68, 67, 67].map((y, i) => cell(-110 + i, y - 1, 11)),
    ...[67, 67, 68, 68, 69, 69].map((y, i) => cell(-104, y - 1, 12 + i)),
    ...[69, 69, 70, 70, 70].map((y, i) => cell(-110, y - 1, 12 + i)),
  ];
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities };
    if (name === 'get_blocks') return { cells };
    if (name === 'set_reflexes') return {};
    if (name === 'go_to') {
      walks.push(args.pos);
      return { arrived: true, position: args.pos };
    }
    assert.fail(name);
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.equal(walks.length, 1);
  assert.ok(walks[0][2] > 11, `Expected the side exit, walked to ${walks[0]}`);
});

test('QAOHuL: escaping a close creeper takes priority over a nearer spider', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const spider = { id: 3605, type: 'minecraft:spider', distance: 1.7, lineOfSight: true,
    hostile: true, pos: [-138.98, 72.37, 8.73] };
  const creeper = { id: 3468, type: 'minecraft:creeper', distance: 4.3, lineOfSight: true,
    hostile: true, pos: [-139, 72, 14.28] };
  const player = { dimension: 'minecraft:overworld', timeOfDay: 378, health: 18, onGround: true,
    position: { x: -139.96, y: 72, z: 10.26 }, threats: [spider, creeper] };
  const terrain = [
    ...[-144, -143, -142, -141].flatMap(x => [9, 10, 11].flatMap(z => [
      cell(x, 70, z, 'dirt'), cell(x, 71, z, 'grass_block'),
    ])),
    cell(-140, 70, 9, 'grass_block'), cell(-140, 70, 10, 'dirt'), cell(-139, 70, 10, 'fern'),
    cell(-140, 71, 9, 'short_grass'), cell(-140, 71, 10, 'grass_block'),
    cell(-140, 71, 11, 'grass_block'), cell(-139, 71, 11, 'grass_block'),
    cell(-144, 72, 9, 'short_grass'), cell(-143, 72, 9, 'vine'), cell(-142, 72, 9, 'short_grass'),
    cell(-140, 72, 10, 'short_grass'), cell(-144, 72, 11, 'short_grass'), cell(-143, 72, 11, 'fern'),
    cell(-141, 72, 11, 'short_grass'), cell(-143, 73, 9, 'cocoa'), cell(-142, 73, 9, 'vine'),
    cell(-144, 73, 11, 'vine'),
  ];
  const walks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: args.type ? [creeper] : [spider, creeper] };
      case 'get_blocks': return { cells: terrain };
      case 'set_reflexes': return {};
      case 'go_to':
        walks.push(args.pos);
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.equal(walks.length, 1);
  const [x, , z] = walks[0];
  assert.ok(Math.hypot(x + 0.5 - creeper.pos[0], z + 0.5 - creeper.pos[2]) > creeper.distance,
    `Retreat stepped toward the creeper at ${walks[0]}`);
});

test('Pbpw0G, gP8aAc: keep walking while the creeper stays outside a sealed passage', async () => {
  const { retreatFromCloseCreeper } = await import('./expedition-home.mjs');
  const creeper = { id: 90, type: 'minecraft:creeper', hostile: true, pos: [-1.39, 66, -115.65], distance: 3.34 };
  const threat = { ...creeper, lineOfSight: false };
  const player = { onGround: true, health: 20, position: { x: -2.30, y: 63, z: -114.70 }, threats: [threat] };
  const walls = [-4, -3, -2].flatMap(x => [-118, -117, -116, -115, -114].flatMap(z =>
    [62, 63, 64, 65].filter(y => x !== -3 || z === -114 || z === -118 || y === 62 || y === 65)
      .map(y => cell(x, y, z, x === -3 && z === -115 && y === 65 ? 'oak_planks' : 'dirt'))));
  const step = [-3, 63, -116];
  let unloadedChunks = 0;
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [creeper] };
    if (name === 'get_blocks') return { stats: { unloadedChunks }, cells: walls.filter(({ x, y, z }) =>
      [x, y, z].every((value, axis) => {
        const low = args.center[axis] - Math.floor(args.size[axis] / 2);
        return value >= low && value < low + args.size[axis];
      })) };
    if (name === 'set_reflexes' || name === 'stop') return {};
    assert.fail(name);
  };
  const retreats = target => retreatFromCloseCreeper(action, player, target);
  assert.equal(await retreats(step), false);
  // MgbwrA: the first step can go down one block inside a closed passage.
  const floor = walls.find(c => c.x === -3 && c.y === 62 && c.z === -116);
  floor.b = 'minecraft:air';
  walls.push(cell(-3, 61, -116, 'stone'));
  assert.equal(await retreats([-3, 62, -116]), false);
  walls.pop();
  assert.equal(await retreats([-3, 62, -116]), true, 'an open drop is not sealed');
  floor.b = 'minecraft:dirt';
  assert.equal(await retreats([-3, 64, -116]), true, 'climbing out is exposed');
  assert.equal(await retreats([-3, 63, -117]), true, 'the roof covers only the next block');
  creeper.pos = [2.61, 64, -117.54];
  assert.equal(await retreats(step), false, 'the creeper ran downhill outside the tunnel');
  creeper.pos = [-2.5, 63, -116.5];
  assert.equal(await retreats(step), true, 'inside the same passage');
  creeper.pos = [-1.39, 66, -115.65];
  threat.hissing = true;
  assert.equal(await retreats(step), true);
  threat.hissing = false;
  threat.lineOfSight = true;
  assert.equal(await retreats(step), true);
  threat.lineOfSight = false;
  unloadedChunks = 1;
  assert.equal(await retreats(step), true);
  unloadedChunks = 0;
  const wall = walls.find(c => c.x === -4 && c.y === 64 && c.z === -117);
  wall.b = 'minecraft:air';
  assert.equal(await retreats(step), true, 'an opening farther along the tunnel');
  wall.b = 'minecraft:dirt';
  walls.find(c => c.x === step[0] && c.y === 65 && c.z === step[2]).b = 'minecraft:oak_leaves';
  assert.equal(await retreats(step), true, 'the ceiling must be solid over the landing');
});

test('VQuUFY: a cut stair stays usable while nearby creepers are sealed in rock', async () => {
  const { retreatFromCloseCreeper } = await import('./expedition-home.mjs');
  const creepers = [
    { id: 160, pos: [98.5, -41, -225.5], distance: 4.1 },
    { id: 161, pos: [99.5, -41, -227.5], distance: 5.8 },
    { id: 308, pos: [88.4, -39, -220.58], distance: 10 },
  ].map(creeper => ({ ...creeper, type: 'minecraft:creeper', hostile: true, lineOfSight: false }));
  const player = { onGround: true, health: 20, position: { x: 96.5, y: -44, z: -223.5 },
    threats: [...creepers, { id: 159, type: 'minecraft:zombie_villager', distance: 6.6, lineOfSight: false }] };
  const floor = [cell(96, -45, -224, 'stone'), cell(97, -46, -224, 'stone'), cell(95, -45, -224, 'stone')];
  const burial = creepers.slice(0, 2).flatMap(({ pos }) => {
    const [x, y, z] = pos.map(Math.floor);
    return [-1, 0, 1].flatMap(dx => [-1, 0, 1].flatMap(dz => [0, 1].map(dy =>
      cell(x + dx, y + dy, z + dz, 'stone'))));
  });
  let breached = false;
  const walks = [];
  const terrain = Array.from(new Map([...floor, ...burial].map(block =>
    [[block.x, block.y, block.z].join(','), block])).values());
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: creepers };
    if (name === 'get_blocks') return { cells: terrain.filter(({ x, y, z }) =>
      !(breached && x === 97 && y === -41 && z === -225)
      && [x, y, z].every((value, axis) => {
        const start = args.center[axis] - Math.floor(args.size[axis] / 2);
        return value >= start && value < start + args.size[axis];
      })) };
    if (name === 'set_reflexes') return {};
    if (name === 'go_to') {
      walks.push(args.pos);
      return { arrived: true };
    }
    if (name === 'stop') return {};
    assert.fail(name);
  };
  const walkStair = async () => {
    if (await retreatFromCloseCreeper(action, player)) return false;
    return (await action('go_to', { pos: [97, -45, -224] })).arrived;
  };
  assert.equal(await walkStair(), true);
  assert.deepEqual(walks, [[97, -45, -224]]);
  breached = true;
  assert.equal(await walkStair(), false);
  assert.equal(walks.filter(pos => pos[0] === 97).length, 1);
});

test('TmBlIL: keep walking above a hidden creeper only while the ground covers it', async () => {
  const { retreatFromCloseCreeper } = await import('./expedition-home.mjs');
  const creeper = { id: 521, type: 'minecraft:creeper', hostile: true, pos: [-184.31, 75.29, -204.09], distance: 5.22 };
  const player = { onGround: true, health: 20, position: { x: -186.485, y: 80, z: -203.501 },
    threats: [{ id: 521, type: creeper.type, distance: 5.2, lineOfSight: false }] };
  const bank = Array.from({ length: 8 }, (_, i) => cell(-187 - i, 79, -204));
  const cover = [-186, -185, -184].flatMap(x =>
    [cell(x, 77, -206, 'dirt'), cell(x, 77, -205, 'dirt'), cell(x, 79, -204)]);
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [creeper] };
    if (name === 'get_blocks') return { cells: [...bank, ...cover].filter(({ x, y, z }) =>
      [x, y, z].every((v, i) => {
        const start = args.center[i] - Math.floor(args.size[i] / 2);
        return v >= start && v < start + args.size[i];
      })) };
    if (name === 'set_reflexes') return {};
    if (name === 'go_to') return { arrived: true, position: args.pos };
    assert.fail(name);
  };
  assert.equal(await retreatFromCloseCreeper(action, player), false);
  player.threats[0].lineOfSight = true;
  assert.equal(await retreatFromCloseCreeper(action, player), true);
  player.threats[0].lineOfSight = false;
  player.threats[0].hissing = true;
  assert.equal(await retreatFromCloseCreeper(action, player), true);
  player.threats[0].hissing = false;
  cover.pop();
  assert.equal(await retreatFromCloseCreeper(action, player), true);
});

test('Z1XQPI: keep following sheep over a creeper buried in badlands terrain', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const player = { position: { x: 219.5, y: 105, z: -78.608 }, onGround: true, health: 20,
    threats: [{ id: 1989, type: 'minecraft:creeper', distance: 15.3, lineOfSight: false }] };
  const creeper = { id: 1989, hostile: true, pos: [217.7, 99, -64.7] };
  const cover = [cell(218, 101, -68, 'orange_terracotta'), cell(218, 102, -70, 'terracotta'),
    cell(218, 103, -73, 'terracotta'), cell(218, 104, -75, 'coarse_dirt')];
  const ground = Array.from({ length: 9 }, (_, i) => cell(219, 104, -79 - i, 'coarse_dirt'));
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [creeper] };
    if (name === 'get_blocks') return { cells: args.size[0] === 17 ? ground : cover };
    if (name === 'go_to') return { arrived: true, position: args.pos };
    assert.fail(name);
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), false);
  cover.splice(1, 2);
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
});

test('solid rock above or below keeps a separated creeper from trapping a scout in retreat', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const cases = [
    { playerY: 65, creeperY: 56, rock: [cell(1, 65, 0, 'stone'), cell(1, 64, 0, 'stone'), cell(2, 63, 0, 'stone')] },
    { playerY: 56, creeperY: 65, rock: [cell(1, 58, 0, 'stone'), cell(1, 59, 0, 'stone'), cell(2, 60, 0, 'stone')] },
  ];
  for (const { playerY, creeperY, rock } of cases) {
    const player = { position: { x: 0.5, y: playerY, z: 0.5 }, onGround: true, health: 20,
      threats: [{ id: 9, type: 'minecraft:creeper', distance: 10.6 }] };
    const creeper = { id: 9, hostile: true, pos: [6.5, creeperY, 0.5] };
    const ground = Array.from({ length: 9 }, (_, index) => cell(-index, playerY - 1, 0, 'grass_block'));
    let terrain = rock;
    let retreat = false;
    const action = async (name, args) => {
      if (name === 'get_entities') return { entities: [creeper] };
      if (name === 'get_blocks') return { cells: args.size[0] === 17 ? ground : terrain };
      if (name === 'go_to') {
        assert.ok(args.pos[0] < 0);
        retreat = true;
        return { arrived: true, position: args.pos };
      }
      assert.fail(name);
    };
    assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), false);
    terrain = rock.slice(0, 2);
    assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
    assert.ok(retreat);
  }
});

test('EtBCx1: a scout lets the native creeper retreat finish after an interrupted walk', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 379,
    position: { x: -211.418, y: 78, z: 7.7 },
    threats: [{ id: 4893, type: 'minecraft:creeper', distance: 3.4, lineOfSight: true, hissing: true }] };
  const creeper = { id: 4893, hostile: true, pos: [-211.5, 80, 5.01], distance: 3.36 };
  const terrain = Array.from({ length: 6 }, (_, i) => cell(-212, 77, 7 + i, 'dirt'));
  for (const z of [8, 9, 10]) terrain.push(cell(-212, 78, z, 'grass_block'));
  const activeMovement = [14, 0];
  let walks = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [creeper] };
      case 'get_blocks': return { cells: terrain };
      case 'set_reflexes': return { evadeCreepers: true };
      case 'go_to':
        walks++;
        assert.deepEqual(args.pos, [-212, 78, 12]);
        return { arrived: false, reason: 'interrupted: fleeing a creeper', ticks: 7,
          position: [-211.42, 79.25, 7.83] };
      case 'observe': return { ...player, agent: { moveTicksLeft: activeMovement.shift() } };
      default: assert.fail(`Keep the active retreat input. Received ${name}.`);
    }
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.equal(walks, 1);
  assert.deepEqual(activeMovement, []);

  // The shared walk guard can delegate this same retreat before the outer walk starts.
  const guardedWalk = (name, args) => name === 'go_to'
    ? { arrived: false, reason: 'backed away from a creeper' }
    : action(name, args);
  assert.equal(await retreatFromNearbyMob(guardedWalk, player, [], new Set()), true);
});

test('qV6gyL: the controller reassesses when native movement takes over a retreat', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const pillager = { id: 123, type: 'minecraft:pillager', pos: [-6.58, 74, 37.65], distance: 4.46, hostile: true };
  const player = { inWorld: true, onGround: true, health: 14.000002, dimension: 'minecraft:overworld',
    position: { x: -4.225527870561782, y: 72, z: 34.42465739733258 },
    threats: [{ id: pillager.id, type: pillager.type, distance: 4.5, lineOfSight: true }] };
  const terrain = Array.from({ length: 6 }, (_, x) => cell(x - 5, 71, 34, 'sand'));
  const walks = [];
  let observations = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [pillager] };
      case 'get_blocks': return { cells: terrain };
      case 'set_reflexes': return { interruptOnDamage: true };
      case 'go_to':
        walks.push(args.pos);
        return { arrived: false, reason: 'interrupted: retreating from a nearby threat', ticks: 3,
          position: [-4.69, 72, 34.73] };
      case 'observe':
        observations++;
        return { ...player, health: 11.000002, agent: { moveTicksLeft: 0 } };
      default: assert.fail(name);
    }
  };
  const handled = await retreatFromNearbyMob(action, player, [], new Set());
  assert.deepEqual(walks, [[0, 72, 34]]);
  assert.equal(handled, true);
  assert.equal(observations, 1);
});

test('2HXOT5: open space from both zombies before turning across their path', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const floor = [-40, -41, -42].flatMap(x => [-96, -97, -98, -99].map(z => cell(x, 70, z)));
  const threats = [[-38.52, 71, -93.45], [-47.32, 71, -94.49], [-31.23, 72, -96.16]];
  const step = dryWaypoint(floor, [-40, 71, -96], [], [-48, 71, -104], undefined, new Set(), threats);
  assert.deepEqual(step, [-40, 71, -99]);
});

test('retreat navigation rejects a route whose first step would approach the threat', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const floor = [cell(0, 63, 0), cell(1, 63, 0), cell(2, 63, 0)];
  const here = [0, 64, 0];
  const threat = [3, 64, 0];
  assert.equal(dryWaypoint(floor, here, [], [-4, 64, 0], undefined, new Set(), threat), null);
  floor.push(cell(0, 63, -1), cell(0, 63, -2));
  assert.deepEqual(dryWaypoint(floor, here, [], [-4, 64, 0], undefined, new Set(), threat), [0, 64, -1]);
});

test('a sheltered camp crafts supplies without placing its workbench in the porch exit', async () => {
  const { prepareShelteredCamp } = await import('./expedition-home.mjs');
  const inside = [0, 64, 0];
  const door = [1, 64, 0];
  const entrance = [2, 64, 0];
  const porchExit = [3, 63, 0];
  const table = [2, 64, 2];
  const bed = [-1, 64, 0];
  const slots = ['wooden_pickaxe', 'crafting_table', 'cobblestone', 'stick', 'mutton']
    .map((item, slot) => ({ id: `minecraft:${item}`, slot, count: [1, 1, 11, 4, 2][slot] }));
  const events = [];
  let at = inside;
  let open = false;
  let timeOfDay = 8_000;
  let crosshair;
  let tablePlaced = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { onGround: true, health: 20, timeOfDay, crosshair: { pos: crosshair },
        position: { x: at[0] + (at === entrance ? 0.28 : 0.5), y: at[1], z: at[2] + 0.5 } };
      case 'get_inventory': return { slots };
      case 'go_to':
        if (!open && String(at) !== String(args.pos)) return { arrived: false };
        at = args.pos;
        return { arrived: true };
      case 'look': crosshair = args.at; return {};
      case 'interact_block':
        if (String(args.pos) === String(door)) {
          open = !open;
          events.push(open ? 'open door' : 'close door');
          return { success: true };
        }
        assert.deepEqual(args.pos, table);
        return { screenOpened: 'CraftingScreen' };
      case 'select_slot': return { mainHand: slots.find(item => item.slot === args.slot) };
      case 'get_blocks': return { cells: tablePlaced && String(args.center) === String(table)
        ? [cell(...table, 'crafting_table')] : [cell(...porchExit), cell(2, 63, 2)] };
      case 'place_block':
        assert.deepEqual(args.pos, table);
        assert.deepEqual(at, entrance);
        tablePlaced = true;
        return { placed: true, blockAtPos: 'minecraft:crafting_table' };
      case 'stop': return {};
      default: assert.fail(name);
    }
  };
  const camp = { bed, door, entrance };
  const craft = async item => { events.push(item); };
  await prepareShelteredCamp(action, craft, camp);
  assert.deepEqual(events, ['open door', 'minecraft:stone_pickaxe', 'minecraft:furnace', 'close door']);
  assert.deepEqual(camp.table, table);
  assert.deepEqual(at, inside);
  assert.equal(open, false);
  events.length = 0;
  timeOfDay = 9_000;
  await prepareShelteredCamp(action, craft, camp);
  assert.deepEqual(events, []);
});

test('daylight stone work stays within nine blocks of an established shelter porch', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const porch = [12, 64, -387];
  const camp = { bed: [8, 65, -387], table: [13, 64, -386] };
  const terrain = Array.from({ length: 13 }, (_, index) => cell(12, 63, -387 - index));
  const pickaxe = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const planned = new Error('Reached the daylight scouting step');
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay: 1500,
        position: { x: 12.5, y: 64, z: -386.5 } };
      case 'get_inventory': return { slots: [pickaxe], mainHand: pickaxe };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells: terrain };
      case 'go_to':
        assert.ok(Math.hypot(args.pos[0] - porch[0], args.pos[2] - porch[2]) <= 9, String(args.pos));
        throw planned;
      default: assert.fail(name);
    }
  };
  await assert.rejects(earnStoneKit(action, () => assert.fail('No stone yet'), camp,
    { beforeNight: true, surfaceOnly: true, returnPoint: porch }), error => error === planned);
});

for (const [title, ingredient] of [
  ['WhdZGU: with meals packed, cut a walkable quarry stair before waiting indoors', 'bread'],
  ['u3reQR: bake three loaves then quarry before waiting indoors', 'hay_block'],
]) test(title, async () => {
  const { prepareShelteredCamp } = await import('./expedition-home.mjs');
  const camp = { bed: [804, 64, -375], door: [807, 64, -376], entrance: [809, 63, -376], table: [810, 63, -377] };
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, damage: 1, maxDamage: 59 };
  const meal = { id: 'minecraft:' + ingredient, count: ingredient === 'bread' ? 4 : 1 };
  const slots = [pick, meal, { id: 'minecraft:cobblestone', count: 1 }];
  const floor = Array.from({ length: 17 }, (_, dx) =>
    Array.from({ length: 17 }, (_, dz) => cell(801 + dx, 62, -384 + dz))).flat();
  const path = [cell(814, 63, -370, 'dirt_path'), cell(814, 62, -370, 'dirt'),
    cell(814, 63, -369), cell(814, 62, -369, 'dirt'), cell(814, 61, -369, 'dirt')];
  const cuts = [];
  const stairs = [];
  let at = [805, 64, -376];
  let surveys = 0;
  let aim;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, threats: [],
        timeOfDay: cuts.length ? 11_000 : ingredient === 'bread' ? 3770 : 3303, position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 },
        crosshair: { pos: aim, block: 'minecraft:grass_block' } };
      case 'get_inventory': return { slots, mainHand: pick };
      case 'get_blocks':
        if (String(args.size) === '11,9,11') surveys++;
        return { cells: surveys === 8 && !cuts.length ? path : floor };
      case 'go_to':
        if (cuts.length && stairs.length < 2) stairs.push(args.pos);
        at = surveys === 7 || String(args.pos) === '814,64,-370' ? [814, 63.9375, -370] : args.pos;
        return { arrived: true };
      case 'look': aim = args.at; return {};
      case 'select_slot': return {};
      case 'break_block': cuts.push(args.pos); return { broken: true };
      case 'interact_block': return { success: true, screenOpened: 'CraftingScreen' };
      case 'stop': return {};
      default: assert.fail(name);
    }
  };
  await prepareShelteredCamp(action, (id, count) => Object.assign(meal, { id, count }), camp);
  if (ingredient === 'hay_block') assert.deepEqual(meal, { id: 'minecraft:bread', count: 3 });
  assert.deepEqual(cuts, [[814, 63, -369]]);
  assert.deepEqual(stairs, [[814, 63, -369], [814, 64, -370]]);
  assert.deepEqual(at, [805, 64, -376]);
});

test('zGdSX1: a surface-only stone search yields at the quarry decision', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const porch = [43, 67, 5];
  const camp = { bed: [45, 68, 9], table: [42, 67, 4] };
  const pickaxe = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, damage: 1, maxDamage: 59 };
  const slots = [pickaxe, { id: 'minecraft:cobblestone', slot: 1, count: 1 }];
  const floor = Array.from({ length: 21 }, (_, dx) =>
    Array.from({ length: 21 }, (_, dz) => cell(porch[0] + dx - 10, 66, porch[2] + dz - 10, 'grass_block'))).flat();
  let at = porch;
  let surveys = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 1511,
        position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 } };
      case 'get_inventory': return { slots, mainHand: pickaxe };
      case 'get_blocks':
        if (args.size[0] === 11) surveys++;
        assert.ok(surveys <= 8, 'continued scouting after stone work selected a quarry');
        return { cells: floor };
      case 'look': return {};
      case 'go_to':
        at = args.pos;
        return { arrived: true, position: [at[0] + 0.5, at[1], at[2] + 0.5] };
      default: assert.fail(name);
    }
  };
  await earnStoneKit(action, () => assert.fail('Only one cobblestone is available'), camp,
    { beforeNight: true, surfaceOnly: true, returnPoint: porch });
  assert.equal(surveys, 8);
  assert.ok(Math.hypot(...at.map((coordinate, axis) => coordinate - porch[axis])) <= 3);
});

test('a village camp harvests a nearby crop before bedtime and returns through its door', async () => {
  const { prepareShelteredCamp } = await import('./expedition-home.mjs');
  const inside = [0, 64, 0];
  const camp = { bed: [-1, 64, 0], door: [1, 64, 0], entrance: [2, 64, 0] };
  const melon = [8, 64, 0];
  const slices = 'minecraft:melon_slice';
  const floor = Array.from({ length: 10 }, (_, x) => cell(x, 63, 0));
  const drop = { id: 21, item: { id: slices }, pos: [8.5, 64, 0.5], distance: 1 };
  let at = inside;
  let open = false;
  let aimed;
  let harvested = false;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20, timeOfDay: 6000,
          position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 },
          crosshair: aimed && { pos: aimed, block: 'minecraft:melon' } };
      case 'get_inventory': return { slots: collected ? [{ id: slices, count: 4 }] : [] };
      case 'get_entities': return { entities: harvested && !collected ? [drop] : [] };
      case 'get_blocks': return { cells: harvested ? floor : [...floor, cell(...melon, 'melon')] };
      case 'go_to':
        if (!open) return { arrived: false };
        if (args.entityId === drop.id) collected = true;
        else at = args.pos;
        return { arrived: true, position: at };
      case 'look': aimed = args.at; return {};
      case 'break_block':
        assert.deepEqual(args.pos, melon);
        harvested = true;
        return { broken: true };
      case 'interact_block':
        assert.deepEqual(args.pos, camp.door);
        open = !open;
        return { success: true };
      default: assert.fail(name);
    }
  };
  await prepareShelteredCamp(action, () => assert.fail('There is no workbench'), camp);
  assert.ok(harvested && collected);
  assert.deepEqual(at, inside);
  assert.equal(open, false);
});

test('O8qNI9: the first-meal trip leaves a village bed in daylight with no food', async () => {
  const { prepareShelteredCamp } = await import('./expedition-home.mjs');
  const camp = { bed: [51, 96, 14], door: [53, 96, 13], entrance: [55, 95, 13] };
  const inside = { x: 52.37568417651187, y: 96, z: 13.51305423622433 };
  const slots = ['crafting_table', 'white_terracotta', 'terracotta', 'wooden_sword', 'wooden_pickaxe', 'stick', 'oak_planks']
    .map((item, index) => ({ id: `minecraft:${item}`, slot: [0, 1, 2, 5, 6, 7, 8][index], count: index === 6 ? 5 : 1 }));
  const meal = { id: 21, distance: 1, pos: [55.5, 95, 14.5], item: { id: 'minecraft:apple', count: 2 } };
  const walked = [];
  let position = inside;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20, food: 20,
          timeOfDay: 1551, position, crosshair: { pos: camp.door }, threats: [] };
      case 'get_inventory': return { slots };
      case 'get_blocks': return { cells: [] };
      case 'get_entities': return { entities: [meal] };
      case 'go_to':
        walked.push(args.pos ?? args.entityId);
        if (args.entityId === meal.id) slots.push(meal.item);
        else position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      case 'look': return {};
      case 'interact_block':
        assert.deepEqual(args.pos, camp.door);
        return { success: true };
      default: assert.fail(`The first-meal trip should skip stone work, got ${name}`);
    }
  };
  await prepareShelteredCamp(action, () => assert.fail('Only food is needed'), camp, { prepareStoneKit: false });
  assert.deepEqual(walked, [camp.entrance, meal.id, [51, 96, 13]]);
  assert.ok(slots.includes(meal.item));
});

test('htkfJJ: finish the drop from the shelter door before looking for the first meal', async () => {
  const { prepareShelteredCamp } = await import('./expedition-home.mjs');
  const camp = { bed: [-21, 65, 34], door: [-22, 65, 32], entrance: [-22, 64, 30] };
  const inside = [-22, 65, 34];
  const slots = ['crafting_table', 'oak_log', 'torch', 'cobblestone', 'oak_planks', 'wooden_sword',
    'stick', 'wooden_pickaxe', 'birch_planks'].map((item, slot) => ({ id: `minecraft:${item}`, slot, count: 1 }));
  // The native trace never made a food scan. Offer a meal only once the player has landed.
  const meal = { id: 21, distance: 1, pos: [-21.5, 64, 29.5], item: { id: 'minecraft:apple', count: 2 } };
  let outside = false;
  let firstPorchObservation = true;
  let onGround = true;
  const walked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': {
        const falling = outside && firstPorchObservation;
        if (outside) firstPorchObservation = false;
        onGround = !falling;
        return {
          inWorld: true, dimension: 'minecraft:overworld', health: 20, food: 20, onGround,
          timeOfDay: falling ? 1598 : outside ? 1608 : 1414,
          position: falling ? { x: -21.50955053298941, y: 64.76636799395752, z: 30.688226951693466 }
            : outside ? { x: -21.5, y: 64, z: 30.5 } : { x: -21.4966, y: 65, z: 34.4971 },
          crosshair: { pos: camp.door },
        };
      }
      case 'get_inventory': return { slots };
      case 'get_blocks': return { cells: [] };
      case 'get_entities':
        assert.ok(outside && onGround, 'Look for food from dry footing');
        return { entities: [meal] };
      case 'go_to':
        walked.push(args.pos ?? args.entityId);
        if (args.entityId === meal.id) slots.push(meal.item);
        else outside = String(args.pos) === String(camp.entrance);
        return { arrived: true };
      case 'look': return {};
      case 'interact_block': return { success: true };
      default: assert.fail(name);
    }
  };
  await prepareShelteredCamp(action, () => assert.fail('Only food is needed'), camp, { prepareStoneKit: false });
  assert.ok(slots.includes(meal.item), 'Gather the meal after landing');
  assert.deepEqual(walked, [camp.entrance, meal.id, inside]);
});

test('7a7A5Q: check the reachable cabin chest for a first meal before leaving to forage', async () => {
  const { prepareShelteredCamp } = await import('./expedition-home.mjs');
  const camp = { bed: [248, 113, 144], door: [251, 113, 145], entrance: [253, 112, 145] };
  const chest = [250, 113, 144];
  const slots = ['birch_log', 'crafting_table', 'wooden_sword', 'wooden_pickaxe', 'stick', 'birch_planks']
    .map((item, i) => ({ id: `minecraft:${item}`, slot: [0, 1, 5, 6, 7, 8][i], count: i === 5 ? 5 : 1 }));
  // The recorded run never opened the chest. Supply bread to exercise the successful pickup.
  const bread = { id: 'minecraft:bread', count: 2 };
  let aimed;
  let screen;
  const calls = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 2411,
        position: { x: 250.36400350139232, y: 113, z: 145.50758731655858 }, screen,
        crosshair: aimed && { pos: aimed, block: 'minecraft:chest' } };
      case 'get_inventory': return { slots };
      case 'get_blocks': return { cells: [cell(...chest, 'chest')] };
      case 'look': aimed = args.at; return {};
      case 'interact_block':
        assert.deepEqual(args.pos, chest, 'Check the chest before opening the door');
        calls.push('chest');
        screen = 'ContainerScreen';
        return { screenOpened: screen };
      case 'get_container': return { slots: [{ ...bread, section: 'container' }] };
      case 'transfer_items':
        assert.deepEqual(args, { to: 'player', item: bread.id });
        slots.push(bread);
        calls.push('bread');
        return { moved: bread.count };
      case 'stop':
        assert.equal(args.closeScreen, true);
        screen = undefined;
        calls.push('close');
        return {};
      default: assert.fail(`Unexpected action ${name}`);
    }
  };
  await prepareShelteredCamp(action, () => assert.fail('Only food is needed'), camp, { prepareStoneKit: false });
  assert.deepEqual(calls, ['chest', 'bread', 'close']);
  assert.equal(screen, undefined);
});

async function scoutForMeal(visible, { scoutGrass = false, threats = [] } = {}) {
  const { prepareShelteredCamp } = await import('./expedition-home.mjs');
  const camp = { bed: [-92, 74, 47], door: [-95, 74, 47], entrance: [-96, 74, 47] };
  const inside = [-94, 74, 47];
  const floor = [cell(-95, 73, 47, 'acacia_wood'),
    ...Array.from({ length: 11 }, (_, index) => cell(-96 - index, 73, 47, 'grass_block')),
    ...Array.from({ length: 9 }, (_, index) => cell(-96, 73, 48 + index, 'dirt'))];
  const slots = ['crafting_table', 'wooden_sword', 'wooden_pickaxe', 'stick', 'acacia_planks']
    .map((item, index) => ({ id: `minecraft:${item}`, slot: [0, 5, 6, 7, 8][index], count: index === 4 ? 5 : 1 }));
  let position = [-93.42033609435154, 74, 47.50814408019511];
  let timeOfDay = 839;
  let crosshair;
  let mealScans = 0;
  const walked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 20, dimension: 'minecraft:overworld',
          timeOfDay, position: { x: position[0], y: position[1], z: position[2] }, crosshair: { pos: crosshair } };
      case 'get_inventory': return { slots };
      case 'get_blocks': return { cells: floor };
      case 'get_entities': {
        mealScans++;
        // After a fresh look, a dropped meal can be picked up without pursuing the animal.
        if (visible && !scoutGrass ? position[2] > 49 : position[0] < -97) return { entities: [{
          id: 21, distance: 1, pos: [position[0] - 1, 74, position[2]], item: { id: 'minecraft:apple', count: 2 },
        }] };
        return { entities: visible ? [{ id: 181, distance: 8.43, pos: [-95.5, 74, 55.93], ...visible }, ...threats] : [] };
      }
      case 'go_to':
        walked.push(args.pos ?? args.entityId);
        if (args.entityId === 21) slots.push({ id: 'minecraft:apple', count: 2 });
        else position = args.pos.map((axis, index) => axis + (index === 1 ? 0 : 0.5));
        if (String(args.pos) === String(camp.entrance)) timeOfDay = 990;
        return { arrived: true, position };
      case 'look': crosshair = args.at; return {};
      case 'interact_block':
        assert.deepEqual(args.pos, camp.door);
        return { success: true };
      default: assert.fail(name);
    }
  };
  await prepareShelteredCamp(action, () => assert.fail('Only food is needed'), camp, { prepareStoneKit: false });
  assert.ok(mealScans > 1, 'Check for food again from fresh ground');
  const scoutingSteps = walked.slice(1, walked.indexOf(21));
  assert.ok(scoutingSteps.length);
  assert.ok(scoutingSteps.every(([x, y, z]) => Math.hypot(x + 0.5 + 96, y - 74, z + 0.5 - 47) <= 16));
  assert.ok(slots.some(stack => stack.id === 'minecraft:apple'));
  assert.deepEqual(walked.at(-1), inside);
  return scoutingSteps;
}

test('LYu2O0: scout from an empty camp food scan before returning to the bed', async () => {
  await scoutForMeal();
});

test('Ou1fIq: approach visible livestock inside the shelter radius before wandering onto grass', async () => {
  const [first] = await scoutForMeal({ type: 'minecraft:chicken' });
  assert.ok(first[2] > 47, 'Turn toward the chicken before following the empty grass trail');
});

test('walk toward a dropped camp meal beyond pickup range', async () => {
  const [first] = await scoutForMeal({ item: { id: 'minecraft:apple', count: 2 },
    distance: 19.5, pos: [-95.5, 74, 67] });
  assert.ok(first[2] > 47);
});

test('stay near the shelter and avoid guarded food while scouting', async () => {
  const chicken = { type: 'minecraft:chicken' };
  const [outside] = await scoutForMeal({ ...chicken, distance: 25.5, pos: [-95.5, 74, 73] }, { scoutGrass: true });
  const [guarded] = await scoutForMeal(chicken, {
    scoutGrass: true, threats: [{ hostile: true, pos: [-95.5, 74, 61], distance: 13.5 }],
  });
  assert.equal(outside[2], 47);
  assert.equal(guarded[2], 47);
});

for (const { title, distance, rise = 0, table, sheepNearby = false } of [
  { title: 'a desert shelter turns harvested hay into bread at its nearby workbench', distance: 4, table: [4, 64, 1] },
  // 1tVYAM: the hay at [-197,71,932] was 17 blocks along Z from the table at [-199,73,915].
  { title: '1tVYAM: bring hay back to a workbench beyond the local survey', distance: 16, table: [1, 64, 1] },
  { title: 'a sheltered adoption camp gathers hay with a packed workbench even when sheep pass nearby',
    distance: 14, sheepNearby: true },
  // Porch [16,70,11] to bale [-4,72,11], rotated onto the fixture path.
  { title: 'vs4zYS: follow village hay beyond the scouting radius and return with bread', distance: 20, rise: 2 },
]) {
  test(title, async () => {
    const { prepareShelteredCamp } = await import('./expedition-home.mjs');
    const tablePacked = !table;
    const camp = { bed: [-1, 64, 0], door: [1, 64, 0], entrance: [2, 64, 0], table };
    const hay = [2 + distance, 64 + rise, 0];
    const sheep = { id: 20, type: 'minecraft:sheep', pos: [1.5, 64, 1.5], distance: 2 };
    const drop = { id: 21, item: { id: 'minecraft:hay_block' }, pos: [hay[0] + 0.5, hay[1], 0.5], distance: 2 };
    const pathHeight = x => 64 + Math.min(rise, Math.floor(x / 7));
    const floor = Array.from({ length: hay[0] + 3 }, (_, x) => (tablePacked && x >= 3 ? [-1, 0, 1] : [0])
      .map(z => cell(x, pathHeight(x) - 1, z, 'sandstone'))).flat();
    let at = [0, 64, 0];
    let open = false;
    let aimed;
    let harvested = false;
    const workbench = 'minecraft:crafting_table';
    let stock = tablePacked ? [{ id: workbench, slot: 1, count: 1 }] : [];
    let placed;
    const crafts = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
          food: 10, timeOfDay: 6000, position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 },
          crosshair: aimed && { pos: aimed, block: 'minecraft:hay_block' } };
        case 'get_inventory': return { slots: stock };
        case 'get_blocks': return { cells: [...floor, ...(!harvested ? [cell(...hay, 'hay_block')] : []),
          ...(placed ? [cell(...placed, 'crafting_table')] : [])]
          .filter(({ x, y, z }) => [x, y, z].every((v, i) => Math.abs(v - args.center[i]) < args.size[i] / 2)) };
        case 'get_entities':
          assert.notEqual(args.type, sheep.type, 'Keep collecting the reachable hay before trying a hunt');
          if (harvested && !stock.some(item => item.id === drop.item.id)) return { entities: [drop] };
          return { entities: sheepNearby && !harvested ? [sheep] : [] };
        case 'select_slot': return { mainHand: stock.find(item => item.slot === args.slot) };
        case 'place_block':
          assert.ok(harvested, 'Place the packed workbench after finding hay');
          assert.ok(stock.some(item => item.id === drop.item.id));
          placed = args.pos;
          stock = stock.filter(item => item.id !== workbench);
          return { placed: true, blockAtPos: workbench };
        case 'look': aimed = args.at; return {};
        case 'break_block':
          assert.deepEqual(args.pos, hay);
          harvested = true;
          return { broken: true };
        case 'go_to':
          if (!open) return { arrived: false };
          if (args.entityId === drop.id) {
            at = hay;
            stock.push({ id: drop.item.id, count: 1 });
          } else if (args.maxTicks <= 24 && Math.abs(args.pos[0] - at[0]) > 3) {
            // Short walks can time out on either leg of the trip.
            const x = at[0] + 3 * Math.sign(args.pos[0] - at[0]);
            at = [x, pathHeight(x), 0];
            return { arrived: false, position: at };
          } else at = args.pos;
          return { arrived: true, position: at };
        case 'interact_block':
          if (String(args.pos) === String(camp.door)) {
            open = !open;
            return { success: true };
          }
          assert.deepEqual(args.pos, camp.table);
          return { screenOpened: 'CraftingScreen' };
        case 'stop': return {};
        default: assert.fail(name);
      }
    };
    await prepareShelteredCamp(action, async (item, count) => {
      crafts.push([item, count]);
      stock = [{ id: item, count }];
    }, camp, { prepareStoneKit: false });
    assert.deepEqual(crafts, [['minecraft:wheat', 9], ['minecraft:bread', 3]]);
    if (tablePacked) assert.deepEqual(camp.table, placed);
    assert.deepEqual(at, [0, 64, 0]);
  });
}

test('qgpO1c: dismiss the reopened crafting table before using the bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [8, 69, 214];
  const clicks = [];
  let screen = 'CraftingScreen';
  let slept = false;
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'look') return {};
    if (name === 'stop') {
      assert.deepEqual(args, { closeScreen: true });
      assert.equal(screen, 'CraftingScreen');
      clicks.push('close');
      screen = undefined;
      return {};
    }
    if (name === 'observe') {
      const pose = { inWorld: true, onGround: true, health: 20, screen,
        dimension: 'minecraft:overworld', gameTime: 18_497, timeOfDay: 18_497,
        position: { x: 9.5, y: 69, z: 213.45 } };
      if (screen === 'InBedChatScreen') {
        slept = true;
        screen = undefined;
      }
      return pose;
    }
    assert.notEqual(screen, 'CraftingScreen', 'close the stale screen before resuming camp actions');
    if (name === 'get_entities') return { entities: slept ? [{ uuid: 'mushroom', health: 12 }] : [] };
    if (name === 'interact_block') {
      assert.deepEqual(args, { pos: bed });
      clicks.push('sleep');
      screen = 'InBedChatScreen';
      return { screenOpened: screen };
    }
    assert.fail(`Unexpected action: ${name}`);
  };

  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'older', priorDog: 'mushroom' }), 'mushroom');
  assert.deepEqual(clicks, ['close', 'sleep']);
});

test('s9LukS: an accepted bed gets time to finish sleeping after a long dusk wait', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-12, 70, -82];
  const standing = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    position: { x: -9.615, y: 70, z: -80.517 } };
  const sleepTicks = [12604, 12610, 12618, 12626, 12631, 12638, 12642, 12646, 12649, 12652, 12657,
    12659, 12663, 12668, 12672, 12675, 12677, 12680, 12681, 12682, 12684];
  let bedUses = 0;
  let standingSamples = 0;
  let sleepSamples = 0;
  let woke = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': {
        if (!bedUses) {
          const tick = ++standingSamples === 159 ? 12590 : 6668;
          return { ...standing, gameTime: tick, timeOfDay: tick };
        }
        const tick = sleepTicks[sleepSamples++];
        if (tick !== undefined) {
          return { ...standing, position: { x: -11.5, y: 70.5625, z: -82.5 },
            gameTime: tick, timeOfDay: tick, screen: 'InBedChatScreen' };
        }
        woke = true;
        return { ...standing, gameTime: 12702, timeOfDay: 0 };
      }
      case 'get_entities':
        assert.ok(!bedUses || woke, 'Wait for the sleep screen to close before looking for Mushroom');
        return { entities: woke ? [{ uuid: 'mushroom', health: 20 }] : [] };
      case 'get_inventory': return { slots: [] };
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        assert.equal(++bedUses, 1);
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.idlePulse = async () => true;

  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'older', priorDog: 'mushroom' }), 'mushroom');
});

test('a stocked camp stays beside the bed instead of starting another timber trip before adoption', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-268, 66, -148];
  const player = { position: { x: -268.3, y: 66.56, z: -148.5 }, inWorld: true,
    onGround: true, health: 20, timeOfDay: 5550 };
  const packed = { slots: [
    { id: 'minecraft:mutton', count: 7 },
    { id: 'minecraft:cooked_mutton', count: 2 },
    { id: 'minecraft:stone_pickaxe', count: 1 },
    { id: 'minecraft:furnace', count: 1 },
    { id: 'minecraft:spruce_log', count: 1 },
  ] };
  let checkingForMushroom = false;
  const action = async name => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return checkingForMushroom
        ? { slots: [{ id: 'mushroom_yorkie:field_guide', count: 1 }] } : packed;
      case 'look': checkingForMushroom = true; return {};
      case 'get_entities': return { entities: [{ name: 'Mushroom', uuid: 'original' }] };
      default: assert.fail(`Stocked camp started an extra errand: ${name}`);
    }
  };
  assert.equal(await adoptAtNight(action, { bed }, () => assert.fail('No more crafting needed')), 'original');
});

test('iuftYb: a field camp with Mushroom’s meal stays on the adoption objective', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-58, 72, -109];
  const position = { x: -57.4674, y: 73, z: -109.7698 };
  const slots = [
    { id: 'minecraft:mutton', count: 4 },
    { id: 'minecraft:wooden_pickaxe', count: 1 },
    { id: 'minecraft:stick', count: 1 },
    { id: 'minecraft:spruce_planks', count: 2 },
  ];
  let waiting = false;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', position,
        onGround: true, health: 20, food: 19, timeOfDay: waiting ? 12555 : 9345 };
      case 'get_inventory': return { slots: slept ? [...slots, { id: 'mushroom_yorkie:field_guide', count: 1 }] : slots };
      case 'get_entities': return { entities: slept ? [{ name: 'Mushroom', uuid: 'original' }] : [] };
      case 'look': waiting = true; return {};
      case 'interact_block': {
        assert.deepEqual(args.pos, bed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      }
      case 'scan_blocks': return assert.fail('A stocked adoption camp searched for timber');
      default: assert.fail(name);
    }
  };

  assert.equal(await adoptAtNight(action, { bed }, () => assert.fail('No kit needed'), { prepareStoneKit: false }), 'original');
});

test('YajkRT: land at camp before checking for daylight supplies', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-60, 95, 101];
  const stock = [
    { id: 'minecraft:mutton', count: 4 },
    { id: 'minecraft:stone_pickaxe', count: 1 },
    { id: 'minecraft:furnace', count: 1 },
    { id: 'minecraft:stick', count: 3 },
  ];
  const checkedTimber = new Error('Surveyed for timber after landing');
  let observations = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': {
        const onGround = ++observations >= 3;
        return { inWorld: true, onGround, health: 20, food: 20, timeOfDay: onGround ? 6301 : 6295,
          position: { x: -60.50, y: onGround ? 95 : 96.18, z: 102.23 } };
      }
      case 'scan_blocks':
        assert.ok(observations >= 3, 'Wait for the player to land before provisioning');
        assert.ok(args.blocks.includes('acacia_log'));
        throw checkedTimber;
      case 'get_inventory': return { slots: stock };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };

  await assert.rejects(adoptAtNight(action, { bed }, () => assert.fail('The timber survey comes first')),
    error => error === checkedTimber);
});

test('ecogcP: let the last camp pickup land before starting dinner', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [120, 80, 152];
  const slots = [
    { id: 'minecraft:spruce_log', count: 3, slot: 2 },
    { id: 'minecraft:mutton', count: 3, slot: 3 },
    { id: 'minecraft:stone_pickaxe', count: 1, slot: 8 },
    { id: 'minecraft:furnace', count: 1, slot: 35 },
  ];
  const startedCooking = new Error('Started preparing furnace fuel');
  let scans = 0;
  let landingSamples = 0;
  const action = async name => {
    switch (name) {
      case 'observe': {
        const airborne = scans === 2 && ++landingSamples === 1;
        return { inWorld: true, onGround: !airborne, health: 20, food: 17, threats: [],
          timeOfDay: airborne ? 7065 : 7067,
          position: airborne ? { x: 114.418, y: 79.432, z: 147.3 } : { x: 114.367, y: 79, z: 147.3 } };
      }
      case 'get_inventory': return { slots };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks': scans++; return { matches: [] };
      default: assert.fail(`Skipped dinner and tried ${name}`);
    }
  };
  const craft = async (item, amount) => {
    assert.equal(landingSamples, 2);
    assert.deepEqual([item, amount], ['minecraft:spruce_planks', 4]);
    throw startedCooking;
  };
  await assert.rejects(adoptAtNight(action, { bed }, craft), error => error === startedCooking);
});

test('XZoSL4: start dinner with carried sticks when there are no logs near the bed', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [158, 64, 126];
  const position = { x: 157.29922124967737, y: 64, z: 126.0823471157248 };
  const slots = [
    { id: 'minecraft:mutton', count: 6, slot: 3 },
    { id: 'minecraft:stick', count: 3, slot: 7 },
    { id: 'minecraft:stone_pickaxe', count: 1, slot: 8 },
    { id: 'minecraft:furnace', count: 1, slot: 35 },
  ];
  const startedCooking = new Error('Selected furnace for dinner');
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 16, threats: [],
        timeOfDay: 6906, gameTime: 6906, position };
      case 'get_inventory': return { slots, selectedSlot: 6 };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks': return { matches: [] };
      case 'get_container': return { slots: [{ section: 'player', invSlot: 35, slot: 35 }] };
      case 'click_slot':
        assert.deepEqual(args, { slot: 35, action: 'swap', hotbar: 6 });
        throw startedCooking;
      default: assert.fail(`Skipped dinner and tried ${name}`);
    }
  };
  await assert.rejects(adoptAtNight(action, { bed }, () => assert.fail('No planks to craft')),
    error => error === startedCooking);
});

test('ICKf4A: land on the camp furnace before opening it and packing it for the morning', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [449, 64, 6];
  const furnace = [450, 63, 7];
  const item = { id: 'minecraft:furnace', count: 1, slot: 2 };
  const pick = { id: 'minecraft:stone_pickaxe', count: 1, slot: 3, damage: 0, maxDamage: 131 };
  const food = { id: 'minecraft:mutton', count: 5, slot: 1 };
  const fuel = { id: 'minecraft:oak_planks', count: 2, slot: 8 };
  const waiting = new Error('Returned to the bed');
  const jump = [[5805, 64.001], [5807, 64.249], [5809, 64.177], [5815, 64]];
  const loaded = [];
  const collected = [];
  let placed = false;
  let packed = false;
  let tick;
  let opened;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': {
        const [gameTime, y] = placed ? jump.shift() ?? [5815, 64] : [5791, 63];
        tick = gameTime;
        return { inWorld: true, onGround: Number.isInteger(y), health: 20, food: 18, threats: [],
          gameTime, timeOfDay: gameTime, position: { x: placed ? 450.75 : 449.31, y, z: 7.48 },
          crosshair: { type: 'block', pos: furnace, block: item.id } };
      }
      case 'get_inventory': return { slots: [food, pick, fuel, ...(!placed || packed ? [item] : [])] };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks': return { matches: [] };
      case 'get_blocks': return { cells: [cell(450, 62, 7)] };
      case 'select_slot': return { mainHand: args.slot === pick.slot ? pick : item };
      case 'place_block':
        assert.deepEqual(args.pos, furnace);
        placed = true;
        return { placed: true, pillared: true, blockAtPos: item.id };
      case 'interact_block':
        assert.deepEqual(args.pos, furnace);
        opened = tick;
        return { screenOpened: 'FurnaceScreen' };
      case 'get_container': return { type: item.id, slots: loaded.length
        ? [{ section: 'result', id: 'minecraft:cooked_mutton', count: 3 }]
        : [food, fuel].map(stack => ({ ...stack, section: 'player' })) };
      case 'click_slot':
        if (args.action === 'right') loaded.push(args.slot);
        return {};
      case 'transfer_items': collected.push(args.item); return {};
      case 'stop': return {};
      case 'break_block': assert.deepEqual(args.pos, furnace); return { broken: true };
      case 'go_to': packed = true; return { arrived: true };
      case 'look': if (args.pitch === 4) throw waiting; return {};
      default: assert.fail(name);
    }
  };
  await assert.rejects(adoptAtNight(action, { bed }), error => error === waiting);
  assert.equal(opened, 5815);
  assert.deepEqual(loaded, [0, 0, 0, 1, 1]);
  assert.ok(collected.includes('minecraft:cooked_mutton'));
  assert.ok(packed);
});

test('3SyJst: let the native furnace menu replace a stale crafting screen before cooking', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-163, 67, 21];
  const furnace = [-162, 67, 21];
  const position = { x: -161.9307107144064, y: 68, z: 20.34017545315873 };
  const mutton = { id: 'minecraft:mutton', count: 6, slot: 0 };
  const sticks = { id: 'minecraft:stick', count: 3, slot: 6 };
  const pickaxe = { id: 'minecraft:stone_pickaxe', count: 1, slot: 7, damage: 0, maxDamage: 131 };
  const furnaceItem = { id: 'minecraft:furnace', count: 1, slot: 35 };
  const staged = new Error('Started waiting beside the bed');
  const loaded = [];
  const collected = [];
  let clicked = false;
  let packed = true;
  let menuReads = 0;
  let gameTime = 5977;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, food: 17, threats: [], position, timeOfDay: gameTime, gameTime,
        crosshair: { type: 'block', pos: furnace, block: furnaceItem.id } };
      case 'get_inventory': return { selectedSlot: 0, slots: [mutton, sticks, pickaxe, ...(packed ? [furnaceItem] : [])] };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks': return { matches: [] };
      case 'get_blocks': return { cells: args.size[0] === 1
        ? [cell(...furnace, 'furnace')] : [cell(-162, 66, 21)] };
      case 'get_container':
        if (!clicked) return { type: 'inventory', slots: [{ section: 'player', invSlot: 35, slot: 35 }] };
        if (++menuReads <= 12) return { type: 'minecraft:crafting', open: true, slots: [] };
        return { type: furnaceItem.id, open: true, containerId: 2, slots: loaded.length === 3
          ? [{ id: 'minecraft:cooked_mutton', count: 1, section: 'result' }]
          : [mutton, sticks].map(stack => ({ ...stack, section: 'player' })) };
      case 'click_slot':
        if (args.action === 'right') loaded.push(args.slot);
        return {};
      case 'select_slot': return { mainHand: args.slot === 7 ? pickaxe : furnaceItem };
      case 'place_block':
        assert.deepEqual(args.pos, furnace);
        packed = false;
        return { placed: true, blockAtPos: furnaceItem.id, screenOpened: 'CraftingScreen' };
      case 'interact_block':
        assert.deepEqual(args.pos, furnace);
        clicked = true;
        return { success: true, blockAtPos: furnaceItem.id, screenOpened: 'CraftingScreen' };
      case 'stop':
        if (loaded.length === 3) gameTime += 200;
        return {};
      case 'transfer_items': collected.push(args.item); return { moved: 1 };
      case 'break_block': return { broken: true };
      case 'go_to': packed = true; return { arrived: true };
      case 'look':
        if (args.pitch !== 4) return {};
        throw staged;
      default: assert.fail(name);
    }
  };
  await assert.rejects(adoptAtNight(action, { bed }, () => assert.fail('The sticks are enough fuel')),
    error => error === staged);
  assert.deepEqual(loaded, [0, 1, 1], 'Cook one of six mutton with two of the three sticks');
  assert.ok(collected.includes('minecraft:cooked_mutton'));
  assert.ok(packed);
});

test('QocMey: start dinner only when the batch fits before the camp work deadline', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-275, 119, 566];
  const position = { x: -275.7721149258788, y: 120, z: 566.4338524651484 };
  const slots = [
    { id: 'minecraft:birch_log', count: 2, slot: 0 },
    { id: 'minecraft:mutton', count: 8, slot: 1 },
    { id: 'minecraft:stick', count: 3, slot: 7 },
    { id: 'minecraft:stone_pickaxe', count: 1, slot: 8 },
    { id: 'minecraft:furnace', count: 1, slot: 35 },
  ];
  for (const [timeOfDay, shouldCook] of [[10_440, true], [11_000, false]]) {
    const startedCooking = new Error('Prepared fuel for dinner');
    const waited = new Error('Started waiting by the bed');
    const action = async name => {
      switch (name) {
        case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
          health: 20, food: 18, threats: [], timeOfDay, gameTime: timeOfDay, position };
        case 'get_inventory': return { slots };
        case 'look': throw waited;
        default: assert.fail(name);
      }
    };
    const craft = async (item, amount) => {
      assert.deepEqual([item, amount], ['minecraft:birch_planks', 4]);
      throw startedCooking;
    };
    await assert.rejects(adoptAtNight(action, { bed }, craft),
      error => error === (shouldCook ? startedCooking : waited));
  }
});

test('GLjByp: keep the furnace and wait for night when dinner cannot be set up', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [3, 63, 105];
  const blocked = [3, 63, 108];
  const slots = [
    { id: 'minecraft:mutton', count: 7, slot: 1 },
    { id: 'minecraft:jungle_planks', count: 4, slot: 2 },
    { id: 'minecraft:stone_pickaxe', count: 1, slot: 3 },
    { id: 'minecraft:furnace', count: 1, slot: 4 },
  ];
  const waiting = new Error('Started waiting by the bed');
  let attempted = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, food: 15, threats: [], timeOfDay: 8250, gameTime: 8250, position: { x: 3.5, y: 63, z: 106.5 } };
      case 'get_inventory': return { slots };
      case 'get_entities': return { entities: [] };
      case 'scan_blocks': return { matches: [] };
      case 'select_slot': return { mainHand: slots.find(stack => stack.slot === args.slot) };
      case 'get_blocks': return { cells: [cell(3, 62, 108, 'grass_block')] };
      case 'place_block':
        assert.deepEqual(args.pos, blocked);
        attempted = true;
        return { placed: false, reason: 'blocked' };
      case 'look':
        assert.ok(attempted, 'Try the surveyed support before deferring cooking');
        throw waiting;
      default: assert.fail(name);
    }
  };
  await assert.rejects(adoptAtNight(action, { bed }, () => assert.fail('Fuel is available')),
    error => error === waiting);
});

test('ZbX4Jp: put the recovered bed down before waiting for night', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const camp = { bed: [125, 80, 120] };
  const oldBed = camp.bed;
  const replacement = [125, 80, 119];
  const bedItem = { id: 'minecraft:white_bed', count: 1, slot: 3 };
  const position = { x: 124.90214752342052, y: 80, z: 121.43013712523489 };
  let timeOfDay = 9155;
  let placed = false;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, position, timeOfDay, gameTime: timeOfDay };
      case 'get_inventory': return { slots: [
        { id: 'minecraft:dark_oak_log', count: 21 }, { id: 'minecraft:mutton', count: 2 },
        ...(!placed ? [bedItem] : []),
        ...(slept ? [{ id: 'mushroom_yorkie:field_guide', count: 1 }] : []),
      ] };
      case 'get_entities': return { entities: slept ? [{ name: 'Mushroom', uuid: 'adopted' }] : [] };
      case 'get_blocks':
        if (String(args.center) === String(oldBed)) return { cells: [] };
        if (placed) return { cells: [cell(...replacement, 'white_bed'), cell(125, 80, 118, 'white_bed')] };
        return { cells: [cell(125, 79, 119), cell(125, 79, 118)] };
      case 'select_slot':
        assert.equal(args.slot, bedItem.slot);
        return { mainHand: bedItem };
      case 'look': return {};
      case 'interact_block':
        if (args.face === 'up') {
          assert.deepEqual(args.pos, [125, 79, 119]);
          placed = true;
          return { success: true };
        }
        assert.deepEqual(args.pos, replacement);
        assert.ok(placed);
        slept = true;
        timeOfDay = 20;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.idlePulse = async (_scope, _player, { anchor }) => {
    assert.ok(placed, 'Place the carried bed before waiting for night');
    assert.deepEqual(anchor, [125.5, 80, 119.5]);
    timeOfDay = 12_596;
    return { job: 'survey' };
  };
  assert.equal(await adoptAtNight(action, camp, () => assert.fail('The bed is already in the hotbar')), 'adopted');
  assert.deepEqual(camp.bed, replacement);
});

test('2oVF9Y: pick up the missing camp bed and put it down again before sleeping', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const oldBed = [-124, 71, -162];
  const camp = { bed: oldBed };
  const bedItem = { id: 'minecraft:white_bed', count: 1, slot: 4 };
  const drop = { id: 3042, item: bedItem, pos: [-121.55, 71, -161.44] };
  let position = { x: -123.85, y: 71, z: -161.58 };
  const ground = Array.from({ length: 7 }, (_, index) => cell(-122, 70, -164 + index));
  let pickedUp = false;
  let placed;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, position, timeOfDay: slept ? 20 : 13_000, threats: [] };
      case 'get_inventory': return { slots: slept ? [{ id: 'mushroom_yorkie:field_guide', count: 1 }]
        : pickedUp && !placed ? [bedItem] : [] };
      case 'get_entities': return { entities: args.type === 'item' ? [drop]
        : slept ? [{ name: 'Mushroom', uuid: 'adopted' }] : [] };
      case 'get_blocks': return { cells: placed
        ? [...ground, cell(...placed, 'white_bed'), cell(placed[0], placed[1], placed[2] - 1, 'white_bed')]
        : ground };
      case 'look':
        position = { x: -121.54, y: 71, z: -160.50 };
        return {};
      case 'select_slot': return { mainHand: bedItem };
      case 'go_to':
        if (args.entityId === undefined) return { arrived: false };
        assert.equal(args.entityId, drop.id);
        pickedUp = true;
        return { arrived: true };
      case 'interact_block':
        if (args.face === 'up') {
          assert.ok(pickedUp);
          const [x, y, z] = args.pos;
          placed = [x, y + 1, z];
          return { success: true };
        }
        if (String(args.pos) === String(oldBed)) return { error: 'there is no block at -124, 71, -162' };
        assert.deepEqual(args.pos, placed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.idlePulse = () => assert.fail('A bed within pickup range should be back down before waiting again');
  assert.equal(await adoptAtNight(action, camp, () => assert.fail('The bed already exists'), {
    prepareStoneKit: false,
  }), 'adopted');
  assert.deepEqual(camp.bed, placed);
});

test('a destroyed field bed is replaced while daylight remains (l3GDLq)', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const oldBed = [84, 72, 8];
  const newBed = [84, 72, 6];
  const camp = { bed: oldBed };
  let timeOfDay = 7_000;
  let missing = false;
  let replaced = false;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return {
        inWorld: true, onGround: true, health: 17, gameTime: timeOfDay, timeOfDay,
        dimension: 'minecraft:overworld', position: { x: 84.43, y: 72, z: 6.34 },
      };
      case 'look': return {};
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: slept ? [{ uuid: 'original', health: 12 }] : [] };
      case 'get_blocks': {
        if (missing && !replaced) return { cells: [] };
        return { cells: [cell(...camp.bed, 'white_bed')] };
      }
      case 'interact_block':
        assert.deepEqual(args.pos, newBed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.idlePulse = async () => {
    if (!missing) {
      missing = true;
      timeOfDay += 200;
    } else {
      assert.ok(replaced, 'Check the bed again after it disappears during the wait');
      timeOfDay = 13_000;
    }
    return true;
  };
  assert.equal(await adoptAtNight(action, camp, undefined, {
    fallen: 'previous', priorDog: 'original',
    replaceFieldCamp: async current => {
      assert.ok(timeOfDay < 12_000, 'Find a replacement before it is too late to sleep');
      assert.equal(current, camp);
      assert.ok(missing);
      current.bed = newBed;
      replaced = true;
    },
  }), 'original');
});

test('after adoption the player can sleep in a nearby vanilla bed at night', async () => {
  const { sleepNearby } = await import('./expedition-home.mjs');
  const player = { inWorld: true, dimension: 'minecraft:overworld', timeOfDay: 15_000,
    position: { x: 0.5, y: 1, z: 0.5 } };
  const interactions = [];
  let wakeObservations = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: [
        { x: 1, y: 1, z: 0, b: 'mushroom_yorkie:dog_bed' }, cell(2, 1, 0, 'white_bed'),
      ] };
      case 'observe':
        if (!interactions.length) return player;
        return { ...player, timeOfDay: ++wakeObservations === 1 ? 21_549 : 12 };
      case 'interact_block':
        interactions.push(args.pos);
        return { screenOpened: 'InBedChatScreen' };
      default: throw new Error(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await sleepNearby(action, player), true);
  assert.equal(wakeObservations, 2);
  assert.deepEqual(interactions, [[2, 1, 0]]);
  assert.equal(await sleepNearby(async () => assert.fail('Daylight started a sleep action'),
    { ...player, timeOfDay: 2_000 }), false);
});

test('route sleep tries the other reachable half when the first Use leaves the player standing', async () => {
  const { sleepNearby } = await import('./expedition-home.mjs');
  const bed = [2, 1, 0];
  const foot = [2, 1, 1];
  const player = { inWorld: true, dimension: 'minecraft:overworld', timeOfDay: 15_000,
    position: { x: 0.5, y: 1, z: 0.5 } };
  const clicks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: [cell(...bed, 'white_bed'), cell(...foot, 'white_bed')] };
      case 'observe': return { ...player, timeOfDay: clicks.length === 2 ? 20 : 15_000 };
      case 'interact_block':
        clicks.push(args.pos);
        return { success: true, screenOpened: clicks.length === 2 ? 'InBedChatScreen' : undefined };
      default: assert.fail(`Unexpected route sleep action: ${name}`);
    }
  };
  assert.equal(await sleepNearby(action, player), true);
  assert.deepEqual(clicks, [bed, foot]);
});

test('18BaSe: use the exposed side of the camp bed from the lower ground', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [8, 82, -40];
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 12_542, dimension: 'minecraft:overworld',
    position: { x: 9.589495, y: 81, z: -37.505004 } };
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return player;
      case 'get_entities': return { entities: slept ? [{ uuid: 'mushroom', health: 20 }] : [] };
      case 'get_inventory': return { slots: [] };
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        assert.equal(args.face, undefined, 'The top-only ray missed this half-height bed from the bank');
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'old', priorDog: 'mushroom' }), 'mushroom');
});

test('field camp can sleep from dry footing already in native reach after provisioning', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-29, 72, 56];
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return {
        inWorld: true, onGround: true, health: 20, food: 19, dimension: 'minecraft:overworld',
        position: { x: -29.46, y: 70, z: 55.5 },
        timeOfDay: slept ? 20 : 12_542,
      };
      case 'get_entities': return { entities: slept ? [{ name: 'Mushroom', uuid: 'original' }] : [] };
      case 'get_inventory': return { slots: [
        { id: 'minecraft:mutton', count: 2 },
        ...(slept ? [{ id: 'mushroom_yorkie:field_guide', count: 1 }] : []),
      ] };
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(`The bed is already in native reach, so no extra approach is needed: ${name}`);
    }
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { prepareStoneKit: false }), 'original');
});

test('pTfRiv: adoption walks back to the field bed before trying to sleep', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [123, 74, 172];
  const ground = [cell(132, 72, 167), cell(...bed, 'yellow_bed'), cell(124, 74, 172, 'yellow_bed')];
  for (let z = 168; z <= 172; z++) {
    for (let x = 123; x <= (z === 172 ? 129 : 132); x++) {
      const highGround = z === 172 || x <= (z === 171 ? 125 : 124);
      ground.push(cell(x, highGround ? 73 : 72, z));
    }
  }
  let position = { x: 132.081959, y: 73, z: 167.067847 };
  let walked = false;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay: slept ? 20 : 12_625,
        dimension: 'minecraft:overworld', position };
      case 'get_entities': return { entities: slept ? [{ uuid: 'mushroom', health: 20 }] : [] };
      case 'get_inventory': return { slots: [] };
      case 'get_blocks': return { cells: ground };
      case 'go_to': {
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        walked = true;
        return { arrived: true, position: [position.x, y, position.z] };
      }
      case 'interact_block':
        assert.ok(walked, 'Walk back before the first sleep click');
        assert.deepEqual(args.pos, bed);
        assert.ok(Math.hypot(position.x - 123.5, position.y - 74, position.z - 172.5) <= 3);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'old', priorDog: 'mushroom' }), 'mushroom');
});

test('SrUc0z: swim ashore before resuming the field-bed approach', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [106, 71, 21];
  const shore = [60, 63, 31];
  const player = {
    inWorld: true, dimension: 'minecraft:overworld', health: 20, food: 18,
    timeOfDay: 9719, gameTime: 9719, onGround: false, inWater: true, air: 247,
    position: { x: 49.14728087822218, y: 59.91747473040981, z: 31.972854398088867 },
  };
  const cells = [cell(49, 59, 31, 'water'), cell(49, 60, 31, 'water'), cell(49, 61, 31, 'water')];
  for (let x = 49; x < shore[0]; x++) cells.push(cell(x, 62, 31, 'water'));
  for (let z = 31; z <= 34; z++) cells.push(cell(60, 62, z, 'gravel'));
  const dryApproach = new Error('Started the dry bed approach from the bank');
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return structuredClone(player);
      case 'look': return {};
      case 'get_inventory': return { slots: [{ id: 'minecraft:mutton', count: 3 }] };
      case 'get_entities': return { entities: [] };
      case 'get_blocks':
        if (args.size[0] === 23) {
          assert.deepEqual(args.center, shore);
          assert.equal(player.inWater, false);
          throw dryApproach;
        }
        return { cells };
      case 'move':
        assert.equal(args.jump, true);
        if (player.air < 270) {
          assert.equal(args.forward, undefined, 'Surface for air before steering');
          player.position.y = 62;
          player.air = 300;
          return {};
        }
        assert.equal(args.forward, true, 'Swim horizontally after surfacing');
        assert.ok(args.yaw < -80 && args.yaw > -105, 'Steer toward the bank east of the player');
        player.position.x = Math.min(60.5, player.position.x + 3);
        if (player.position.x === 60.5) {
          player.position.y = 63;
          player.onGround = true;
          player.inWater = false;
        }
        return {};
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  action.idlePulse = async () => assert.fail('The controller must recover footing before waiting for bedtime');

  await assert.rejects(adoptAtNight(action, { bed }, undefined, { prepareStoneKit: false }),
    error => error === dryApproach);
});

test('adoption tries the other observed bed half when Use leaves the player standing', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-20, 65, 56];
  const foot = [-20, 65, 57];
  const inside = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    position: { x: -21.514, y: 65, z: 57.464 } };
  const door = [-22, 65, 55];
  const entrance = [-22, 64, 53];
  const clicks = [];
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return { ...inside, timeOfDay: slept ? 20 : 16_400 };
      case 'get_entities': return { entities: slept ? [{ name: 'Mushroom', uuid: 'adopted' }] : [] };
      case 'get_inventory': return { slots: [{ id: 'mushroom_yorkie:field_guide', count: 1 }] };
      case 'get_blocks': return { cells: [cell(...bed, 'yellow_bed'), cell(...foot, 'yellow_bed')] };
      case 'interact_block':
        clicks.push(args.pos);
        assert.deepEqual(args.pos, clicks.length === 1 ? bed : foot);
        slept = String(args.pos) === String(foot);
        return { success: true, screenOpened: slept ? 'InBedChatScreen' : undefined };
      case 'go_to':
        assert.ok(slept);
        assert.deepEqual(args.pos, entrance);
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await adoptAtNight(action, { bed, door, entrance }, () => assert.fail('The camp is ready')), 'adopted');
  assert.deepEqual(clicks, [bed, foot]);
});

test('o3W8U9: feed the newly adopted dog before walking out of the shelter', async () => {
  const { adoptAtNight, feedAdoptedDog } = await import('./expedition-home.mjs');
  const bed = [117, 78, 58];
  const door = [118, 78, 56];
  const entrance = [118, 77, 54];
  const dog = { id: 1916, uuid: 'original', name: 'Mushroom', pos: [117.44, 78.64, 59.03],
    health: 12, distance: 1.45 };
  const food = 'minecraft:mutton';
  let meals = 4;
  let aimed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look':
        aimed = args.entityId === dog.id;
        return {};
      case 'observe':
        return { inWorld: true, onGround: true, health: 20,
          position: { x: 118.7, y: 78, z: 59.38 }, crosshair: aimed ? { id: dog.id } : { type: 'miss' } };
      case 'get_entities': return { entities: [dog] };
      case 'get_inventory': return { mainHand: { id: food },
        slots: [{ id: food, count: meals }, { id: 'mushroom_yorkie:field_guide', count: 1 }] };
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        meals--;
        return { success: true };
      case 'go_to':
        assert.deepEqual(args.pos, entrance);
        assert.equal(meals, 3, 'Mushroom should eat before the player walks away');
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const original = await adoptAtNight(action, { bed, door, entrance }, undefined, {
    beforeLeavingShelter: async uuid => assert.equal(await feedAdoptedDog(action, uuid, bed, 1, { inPlace: true }), true),
  });
  assert.equal(original, dog.uuid);
});

test('xnuGEQ: a daytime interruption returns to the field bed and declares the safe wait', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-396, 63, -236];
  const ground = Array.from({ length: 77 }, (_, i) => cell(-399 + i % 11, 62, -239 + Math.floor(i / 11)));
  let position = { x: -390.5, y: 63, z: -235.5 };
  let timeOfDay = 2009;
  let waiting = false;
  let slept = false;
  const nearBed = () => Math.hypot(position.x + 395.5, position.y - 63, position.z + 235.5) <= 3;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay, gameTime: timeOfDay,
        dimension: 'minecraft:overworld', position };
      case 'get_entities': return { entities: slept ? [{ uuid: 'mushroom', health: 12 }] : [] };
      case 'get_inventory': return { slots: [] };
      case 'get_blocks': return { cells: ground };
      case 'go_to': {
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: [position.x, y, position.z] };
      }
      case 'interact_block':
        assert.ok(nearBed());
        assert.deepEqual(args.pos, bed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.reportStationary = (activity, tick) => {
    assert.equal(activity, 'before-bed');
    assert.equal(tick, 2009);
    assert.ok(nearBed());
    waiting = true;
  };
  action.idlePulse = async () => {
    assert.ok(nearBed(), 'Return to the field bed before waiting');
    assert.ok(waiting, 'Let the watcher know the player is waiting for night');
    timeOfDay = 12_625;
    return true;
  };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'old', priorDog: 'mushroom' }), 'mushroom');
});

test('safe waiting at a bed follows native daylight even at a slow server tick rate', async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-3, 71, 9];
  let day = 4200;
  let slept = false;
  const action = async (name, args) => {
    if (name === 'look') return {};
    if (name === 'observe') {
      return { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: day, gameTime: day,
        dimension: 'minecraft:overworld', position: { x: -2.5, y: 71, z: 7.5 } };
    }
    if (name === 'get_entities') return { entities: slept ? [{ uuid: 'mushroom', health: 12 }] : [] };
    if (name === 'get_inventory') return { slots: [] };
    assert.equal(name, 'interact_block');
    assert.ok(day >= 12_542);
    assert.deepEqual(args.pos, bed);
    slept = true;
    return { screenOpened: 'InBedChatScreen' };
  };
  action.idlePulse = async () => { day += 30; return true; };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'older', priorDog: 'mushroom' }), 'mushroom');
});

for (const { name, initialTime, health, distance } of [
  { name: 't4Khsp: retreat from a skeleton before waiting at the field bed', initialTime: 7264, health: 20, distance: 14.9 },
  { name: 'aZoMBB: retreat from a skeleton before retrying sleep while wounded', initialTime: 16_400, health: 12.4, distance: 8.7 },
]) test(name, async () => {
  const { adoptAtNight } = await import('./expedition-home.mjs');
  const bed = [-48, 84, -9];
  const initial = { x: -46.50112180777972, y: 84, z: -8.419098959732766 };
  const skeleton = { id: 1620, type: 'minecraft:skeleton', distance, lineOfSight: true };
  const terrain = [
    cell(-47, 83, -9, 'grass_block'), cell(-47, 82, -10, 'grass_block'),
    cell(...bed, 'white_bed'), cell(-48, 84, -8, 'white_bed'),
  ];
  let position = initial;
  let timeOfDay = initialTime;
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': case 'set_reflexes': return {};
      case 'observe': return { inWorld: true, onGround: true, health, food: 19,
        timeOfDay, gameTime: timeOfDay, dimension: 'minecraft:overworld', position,
        threats: [{ ...skeleton, lineOfSight: position === initial }] };
      case 'get_entities':
        if (args.type === 'mushroom_yorkie:mushroom_yorkie') {
          return { entities: slept ? [{ uuid: 'mushroom', health: 12 }] : [] };
        }
        return { entities: [{ ...skeleton, hostile: true, pos: [-46.5, 84, initial.z + distance] }] };
      case 'get_inventory': return { slots: [] };
      case 'get_blocks': return { cells: terrain };
      case 'go_to':
        assert.deepEqual(args.pos, [-47, 83, -10]);
        position = { x: -46.5, y: 83, z: -9.5 };
        return { arrived: true, position: Object.values(position) };
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        assert.notStrictEqual(position, initial, 'Move out of the firing lane before attempting sleep');
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(name);
    }
  };
  action.reportStationary = () => assert.notStrictEqual(position, initial,
    'Move out of the firing lane before declaring a safe wait');
  action.idlePulse = async () => { timeOfDay = 12_579; return true; };
  assert.equal(await adoptAtNight(action, { bed }, undefined, { fallen: 'older', priorDog: 'mushroom' }), 'mushroom');
});

test('night cover requires headroom, a solid roof, and a way out', async () => {
  const { nearestCover } = await import('./expedition-navigation.mjs');
  const alcove = [
    cell(3, 0, 0, 'stone'), cell(3, 3, 0, 'stone'),
    cell(4, 1, 0, 'stone'), cell(4, 2, 0, 'stone'),
    cell(3, 1, 1, 'dirt'), cell(3, 2, 1, 'dirt'),
  ];
  const nearLeaves = [cell(1, 0, 0), cell(1, 3, 0, 'oak_leaves')];
  assert.deepEqual(nearestCover([...alcove, ...nearLeaves], [0, 1, 0]), [3, 1, 0]);
  assert.equal(nearestCover([...alcove, cell(3, 1, 0, 'lava')], [0, 1, 0]), null);
  assert.equal(nearestCover([...alcove, cell(2, 1, 0), cell(2, 2, 0), cell(3, 1, -1), cell(3, 2, -1)],
    [0, 1, 0]), null);
});

test('a sheltered stair does not send the player farther from Mushroom for a lower ceiling', async () => {
  const { nearestCover } = await import('./expedition-navigation.mjs');
  const stair = [337, 41, 119];
  const walls = [-1, 1].flatMap(dx => [0, 1, 2].map(dy => cell(337 + dx, 41 + dy, 119, 'andesite')));
  const passage = [cell(337, 40, 119, 'stone'), cell(337, 44, 119, 'andesite'), ...walls];
  const distantRoof = [cell(331, 42, 121), cell(331, 45, 121), cell(330, 43, 121), cell(330, 44, 121),
    cell(331, 43, 122), cell(331, 44, 122)];
  assert.deepEqual(nearestCover([...passage, ...distantRoof], stair), stair);
  assert.deepEqual(nearestCover([...passage.filter(block => !(block.x === 338 && block.y === 43)), ...distantRoof], stair),
    [331, 43, 121]);
});

test('stone mining keeps the block under an overlapping edge of the player (qLNhxH)', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: 77.59527018511724, y: 141, z: 113.83298727807211 } };
  const support = [77, 140, 114];
  const exposedStone = [78, 140, 113];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, damage: 5, maxDamage: 59 };
  const broken = [];
  let aimed;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player, crosshair: { pos: aimed, block: 'minecraft:stone' } };
      case 'get_blocks': return { cells: [cell(...support, 'stone'), cell(...exposedStone, 'stone')] };
      case 'look': aimed = args.at; return {};
      case 'get_inventory': return { mainHand: pick,
        slots: [pick, { id: 'minecraft:cobblestone', count: 5 + broken.length, slot: 2 }] };
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [77, 150, 108], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), true);
  assert.deepEqual(broken, [exposedStone]);
});

test('stone mining leaves the wall holding back water and takes the dry face (BkjUbo)', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const position = { x: 207.7, y: 58, z: -817.65779 };
  const wall = [208, 59, -819];
  const dry = [208, 59, -817];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, damage: 10, maxDamage: 59 };
  let aimed;
  let cobble = 8;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position,
        crosshair: { pos: aimed, block: 'minecraft:stone' } };
      case 'get_blocks': return { cells: [cell(...wall, 'stone'), cell(208, 59, -820, 'water'), cell(...dry, 'stone')] };
      case 'get_inventory': return { mainHand: pick, slots: [pick, { id: 'minecraft:cobblestone', count: cobble }] };
      case 'look': aimed = args.at; return {};
      case 'break_block':
        assert.deepEqual(args.pos, dry);
        cobble++;
        return { broken: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [185, 63, -833], new Set(), new Set(['minecraft:stone']),
    new Set(['minecraft:cobblestone']), new Set(), { uncoverShallowStone: true }), true);
});

test('a fire interruption stops further mining and walks away from the lava', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const positions = [];
  let attempts = 0;
  let target;
  let player = { inWorld: true, health: 9, position: { x: 0.5, y: 1, z: 0.5 } };
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player, crosshair: { pos: target, block: 'minecraft:stone' } };
      case 'get_blocks': return { cells: args.size[0] === 11
        ? [cell(1, 1, 0, 'stone'), cell(2, 1, 0, 'stone'), cell(-2, 0, 0, 'lava')]
        : Array.from({ length: 10 }, (_, x) => cell(x, 0, 0)) };
      case 'get_inventory': return { slots: [pick], mainHand: pick };
      case 'look':
        target = args.at;
        return {};
      case 'break_block':
        attempts++;
        player = { ...player, health: 8 };
        return { broken: false, reason: 'interrupted: took damage from fire (health 8.0)' };
      case 'go_to': {
        const [x, y, z] = args.pos;
        positions.push(args.pos);
        player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
        return { arrived: true };
      }
      default: throw new Error(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await mineVisible(action, [50, 1, 0], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), false);
  assert.equal(attempts, 1);
  assert.deepEqual(positions, [[7, 1, 0]]);
});

test('a preferred mining target goes first without losing the normal attempts', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const player = { inWorld: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 } };
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const aimed = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player, crosshair: { pos: aimed.at(-1), block: 'minecraft:iron_ore' } };
      case 'get_blocks': return { cells: [cell(1, 64, 0, 'iron_ore'), cell(2, 64, 0, 'iron_ore'),
        cell(3, 64, 0, 'iron_ore'), cell(0, 63, 0, 'iron_ore')] };
      case 'get_inventory': return { slots: [pick], mainHand: pick };
      case 'look': aimed.push(args.at); return {};
      case 'break_block': return { broken: false };
      default: assert.fail(name);
    }
  };
  const mine = chooseMiningTarget => mineVisible(action, [50, 64, 0], new Set(),
    new Set(['minecraft:iron_ore']), new Set(['minecraft:raw_iron']), new Set(), { chooseMiningTarget });
  await mine();
  assert.deepEqual(aimed.splice(0), [[1, 64, 0], [2, 64, 0], [3, 64, 0]]);
  await mine((_player, targets) => targets[1]);
  assert.deepEqual(aimed, [[2, 64, 0], [1, 64, 0], [3, 64, 0]]);
});

test('breaking an ore without picking up its drop does not count as mining progress', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  let breaks = 0;
  const action = async name => {
    switch (name) {
      case 'observe': return { inWorld: true, health: 20, position: { x: 0.5, y: 1, z: 0.5 },
        crosshair: { pos: [1, 1, 0], block: 'minecraft:iron_ore' } };
      case 'get_blocks': return { cells: [cell(1, 1, 0, 'iron_ore')] };
      case 'get_inventory': return { slots: [pick], mainHand: pick };
      case 'look': return {};
      case 'break_block':
        breaks++;
        return { broken: true };
      case 'get_entities': return { entities: [] };
      default: throw new Error(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await mineVisible(action, [50, 1, 0], new Set(),
    new Set(['minecraft:iron_ore']), new Set(['minecraft:raw_iron'])), false);
  assert.equal(breaks, 1);
});

test('a visible basalt lip is removed safely to collect the mined raw iron', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const lip = [1, 1, 0];
  const ore = [2, 2, 0];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const floor = [cell(0, 0, 0), cell(1, 0, 0, 'smooth_basalt'), cell(2, 1, 0, 'smooth_basalt')];
  const cut = [];
  let target;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 1, z: 0.5 },
        crosshair: { pos: target, block: String(target) === String(lip) ? 'minecraft:smooth_basalt' : 'minecraft:iron_ore' } };
      case 'get_blocks': return { cells: [...floor, cell(...lip, 'smooth_basalt'), ...(cut.length ? [] : [cell(...ore, 'iron_ore')])] };
      case 'get_inventory': return { slots: collected ? [pick, { id: 'minecraft:raw_iron', count: 1 }] : [pick],
        mainHand: pick };
      case 'look': target = args.at; return {};
      case 'break_block':
        cut.push(args.pos);
        return { broken: true };
      case 'get_entities': return { entities: [{ id: 1115, item: { id: 'minecraft:raw_iron', count: 1 },
        pos: [2.5, 2.15, 0.5], distance: 2.3 }] };
      case 'go_to':
        assert.equal(args.entityId, 1115);
        if (cut.length < 2) return { arrived: false, reason: 'blocked by minecraft:smooth_basalt at 1,1,0 (feet); break it or go around' };
        collected = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [50, 1, 0], new Set(),
    new Set(['minecraft:iron_ore']), new Set(['minecraft:raw_iron'])), true);
  assert.deepEqual(cut, [ore, lip]);
});

test('a miner follows the same iron drop through successive visible headroom blockers', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const ore = [3, 1, 0];
  const blockers = [[1, 2, 0], [2, 2, 0]];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const drop = { id: 17, item: { id: 'minecraft:raw_iron', count: 1 }, pos: [3.2, 1.1, 0.5] };
  const removed = new Set();
  let x = 0.5;
  let aim = ore;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y: 1, z: 0.5 },
        crosshair: { pos: aim, block: String(aim) === String(ore) ? 'minecraft:iron_ore' : 'minecraft:stone' } };
      case 'get_blocks': return { cells: [
        ...[0, 1, 2, 3].map(i => cell(i, 0, 0)),
        ...[...blockers, ore].filter(pos => !removed.has(String(pos)))
          .map(pos => cell(...pos, String(pos) === String(ore) ? 'iron_ore' : 'stone')),
      ] };
      case 'get_inventory': return { mainHand: pick, slots: collected ? [pick, drop.item] : [pick] };
      case 'look': aim = args.at; return {};
      case 'break_block': removed.add(String(args.pos)); return { broken: true };
      case 'get_entities': return { entities: [drop] };
      case 'go_to': {
        assert.equal(args.entityId, drop.id);
        const blocked = blockers.find(pos => !removed.has(String(pos)));
        if (blocked) {
          x = blocked[0] - 0.5;
          return { arrived: false, reason: `blocked by minecraft:stone at ${blocked} (head); break it or go around` };
        }
        collected = true;
        return { arrived: true };
      }
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [50, 1, 0], new Set(),
    new Set(['minecraft:iron_ore']), new Set(['minecraft:raw_iron'])), true);
  assert.deepEqual([...removed], [ore, ...blockers].map(String));
});

test('a blocked mining pickup takes the surveyed step to the drop column (7i2yXt)', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const landing = [-22, 86, 8];
  const overhang = [-22, 88, 8];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, maxDamage: 59 };
  const drop = { id: 859, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [-21.27, 86.4, 8.29] };
  const cuts = [];
  let position = { x: -20.45922, y: 87, z: 8.30000001 };
  let aim;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position,
        crosshair: { pos: aim, block: String(aim) === String(landing) ? 'minecraft:stone' : 'minecraft:dirt' } };
      case 'get_blocks': return { cells: [
        cell(-21, 86, 8), cell(-22, 85, 8, 'stone'), cell(-22, 87, 7),
        cell(-21, 85, 9, 'stone'), cell(-21, 86, 9), cell(-21, 87, 9),
        ...(cuts.length ? [] : [cell(...landing, 'stone')]),
        ...(cuts.length < 2 ? [cell(...overhang)] : []),
      ] };
      case 'get_inventory': return { mainHand: pick, slots: collected ? [pick, drop.item] : [pick] };
      case 'select_slot': return {};
      case 'look': aim = args.at; return {};
      case 'break_block': cuts.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [drop] };
      case 'go_to':
        if (args.entityId === drop.id) {
          position = { ...position, x: -20.7 };
          return { arrived: false, reason: 'blocked by minecraft:dirt at -22,87,7 (feet); break it or go around' };
        }
        assert.deepEqual(args.pos, landing);
        position = { x: -21.5, y: 86, z: 8.5 };
        collected = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [-20, 92, 12], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), true);
  assert.deepEqual(cuts, [landing, overhang]);
});

test('a blocked pickup steps back off the rim before judging the drop (BUhTDK)', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [106, 65, -109];
  const dirt = [106, 67, -109];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, maxDamage: 59 };
  const drop = { id: 1260, pos: [106.73, 65.13, -108.63], item: { id: 'minecraft:cobblestone', count: 1 } };
  const cuts = [];
  let aim;
  let position = { x: 107.30000001192093, y: 66, z: -108.34662800223416 };
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position,
        crosshair: { pos: aim, block: String(aim) === String(stone) ? 'minecraft:stone' : 'minecraft:dirt' } };
      case 'get_blocks': return { cells: [
        cell(107, 65, -109, 'stone'), cell(106, 64, -109, 'stone'),
        ...[64, 65, 66].map(y => cell(107, y, -108, 'stone')),
        cell(...dirt, 'dirt'), ...(cuts.length ? [] : [cell(...stone, 'stone')]),
      ] };
      case 'get_inventory': return { mainHand: pick, slots: position.y === 65 ? [pick, drop.item] : [pick] };
      case 'look': aim = args.at; return {};
      case 'select_slot': return {};
      case 'break_block': cuts.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [drop] };
      case 'go_to':
        if (args.entityId === drop.id && cuts.length === 1) {
          position = { x: 107.30000001192093, y: 67, z: -108.2505711097648 };
          return { arrived: false, reason: 'blocked by minecraft:dirt at 106,67,-109 (feet); break it or go around' };
        }
        assert.deepEqual(args.pos, cuts.length === 1 ? [107, 66, -109] : stone);
        position = cuts.length === 1 ? { x: 107.447, y: 66, z: -108.393 } : { x: 106.5, y: 65, z: -108.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const pickedUp = await mineVisible(action, [92, 70, -101], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone']), new Set(['107,66,-108', '107,65,-109']));
  assert.deepEqual(cuts, [stone, dirt]);
  assert.equal(pickedUp, true);
});

test('quarry pickup still counts cobblestone that enters inventory before the walk request', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [-6, 76, 204];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const drop = { id: 6060, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [-6.8, 75, 204.5] };
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: -6.8, y: 75, z: 204.5 },
        crosshair: { pos: stone, block: 'minecraft:stone' } };
      case 'get_blocks': return { cells: [cell(...stone, 'stone')] };
      case 'get_inventory': return { mainHand: pick, slots: collected ? [pick, drop.item] : [pick] };
      case 'look': return {};
      case 'break_block': assert.deepEqual(args.pos, stone); return { broken: true };
      case 'get_entities': return { entities: [drop] };
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        collected = true;
        throw new Error('{"error":"no entity with id 6060"}');
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [-14, 80, 206], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), true);
});

test('quarry pickup waits for inventory after reaching a freshly mined drop', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [1, 64, 0];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const drop = { id: 347, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [1.5, 64, 0.5] };
  let arrived = false;
  let pickupChecks = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 },
        crosshair: { pos: stone, block: 'minecraft:stone' } };
      case 'get_blocks': return { cells: [cell(...stone, 'stone')] };
      case 'get_inventory': return { mainHand: pick, slots: arrived && ++pickupChecks >= 2 ? [pick, drop.item] : [pick] };
      case 'look': return {};
      case 'break_block': assert.deepEqual(args.pos, stone); return { broken: true };
      case 'get_entities': return { entities: [drop] };
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        assert.equal(arrived, false);
        arrived = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [50, 64, 0], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), true);
  assert.equal(pickupChecks, 2);
});

test('a mining pickup retries a timed-out approach only when the drop is still closer and the player is safe', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [-17, 70, -44];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const drop = { id: 320, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [-16.6, 70.14, -43.26], distance: 3.31 };
  for (const situation of ['closer', 'same distance', 'near a threat']) {
    let walks = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20,
          position: walks ? { x: -15.7, y: 69, z: -43.1 } : { x: -13.5, y: 69, z: -43.5 },
          threats: walks && situation === 'near a threat' ? [{ distance: 2 }] : [],
          crosshair: { pos: stone, block: 'minecraft:stone' } };
        case 'get_blocks': return { cells: [cell(...stone, 'stone')] };
        case 'get_inventory': return { mainHand: pick, slots: walks === 2 ? [pick, drop.item] : [pick] };
        case 'look': return {};
        case 'break_block': assert.deepEqual(args.pos, stone); return { broken: true };
        case 'get_entities': return { entities: [{ ...drop, distance: walks && situation !== 'same distance' ? 1.56 : 3.31 }] };
        case 'go_to':
          assert.equal(args.entityId, drop.id);
          if (++walks === 1) return { arrived: false, reason: 'timed out 1.56 blocks away',
            position: [-15.7, 69.12, -43.1], player: { onGround: false } };
          return { arrived: false, reason: 'target entity is gone' };
        default: assert.fail(name);
      }
    };
    assert.equal(await mineVisible(action, [-14, 69, -42], new Set(),
      new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), situation === 'closer');
    assert.equal(walks, situation === 'closer' ? 2 : 1);
  }
});

test('a mining pickup stays on the rim of a two-block cut but takes a one-block step', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, maxDamage: 59 };
  const start = { x: 114.5407, y: 70, z: 54.5001 };
  for (const [dropY, reachable] of [[68.13, false], [69.13, true]]) {
    const stone = [114, Math.floor(dropY), 53];
    const drop = { id: 1221, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [114.53, dropY, 53.61] };
    let position = start;
    let mined = false;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, position,
          crosshair: { pos: stone, block: 'minecraft:stone' } };
        case 'get_blocks': return { cells: [cell(114, 69, 54), cell(114, stone[1] - 1, 53, 'stone'),
          ...(mined ? [] : [cell(...stone, 'stone')])] };
        case 'get_inventory': return { mainHand: pick, slots: position === start ? [pick] : [pick, drop.item] };
        case 'look': return {};
        case 'break_block': assert.deepEqual(args.pos, stone); mined = true; return { broken: true };
        case 'get_entities': return { entities: [drop] };
        case 'go_to':
          assert.equal(args.entityId, drop.id);
          position = { x: 114.64, y: stone[1], z: 53.3 };
          return { arrived: true, position: [114.6, 70, 53.67] };
        default: assert.fail(name);
      }
    };
    const pickedUp = await mineVisible(action, [104, 70, 54], new Set(),
      new Set(['minecraft:stone']), new Set(['minecraft:cobblestone']));
    assert.equal(pickedUp, reachable, `Pickup from y=${dropY}`);
    assert.equal(position.y, reachable ? 69 : 70);
  }
});

test('pickup steps down from a ledge only when the drop still has safe footing', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [113, 73, 129];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const drop = { id: 311, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [113.35, 73.17, 129.27] };
  for (const caseName of ['dry', 'gone', 'water']) {
    let position = { x: 113.43, y: 74, z: 131.57 };
    let collected = false;
    let moves = 0;
    let landingWalks = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, position,
          crosshair: { pos: stone, block: 'minecraft:stone' } };
        case 'get_blocks':
          if (args.size[0] === 11) return { cells: [cell(...stone, 'stone')] };
          assert.deepEqual(args.center, stone);
          return { cells: [cell(113, 72, 129, 'stone'),
            ...(caseName === 'water' ? [cell(...stone, 'water')] : [])] };
        case 'look': return {};
        case 'break_block': assert.deepEqual(args.pos, stone); return { broken: true };
        case 'get_inventory': return { mainHand: pick, slots: collected ? [pick, drop.item] : [pick] };
        case 'get_entities': return { entities: collected ? [] : [drop] };
        case 'go_to':
          if (args.entityId === drop.id) {
            position = { x: 113.35, y: 74, z: 130.11 };
            collected = caseName === 'gone';
          } else {
            assert.deepEqual(args.pos, stone);
            landingWalks++;
            position = { x: 113.26, y: 74, z: 129.68 };
          }
          return { arrived: true, position: [position.x, position.y, position.z] };
        case 'move':
          moves++;
          position = { x: 113.5, y: 73, z: 129.5 };
          collected = true;
          return {};
        default: assert.fail(name);
      }
    };
    assert.equal(await mineVisible(action, [50, 74, 0], new Set(), new Set(['minecraft:stone']),
      new Set(['minecraft:cobblestone'])), caseName !== 'water');
    assert.equal(moves, caseName === 'dry' ? 1 : 0);
    assert.equal(landingWalks, caseName === 'dry' ? 1 : 0);
  }
});

test('bvJmr6: aim at the soil above shallow stone when snow at the feet blocks the lower sightline', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [-29, 61, 1];
  const dirt = [-29, 62, 1];
  const turf = [-29, 63, 1];
  const snow = [-29, 63, 2];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const cuts = [];
  const mined = new Set();
  let dogPresent = true;
  let aim;
  const action = async (name, args) => {
    const face = [turf, dirt, stone][cuts.length];
    switch (name) {
      case 'get_blocks': return { cells: [cell(...snow, 'snow'), cell(-29, 62, 2, 'grass_block'),
        ...[cell(...turf, 'grass_block'), cell(...dirt, 'dirt'), cell(...stone, 'stone')].slice(cuts.length)] };
      case 'observe': {
        const clear = String(aim) === String(face);
        return { inWorld: true, onGround: true, health: 20, position: { x: -28.57, y: 63, z: 2.49 },
          crosshair: clear ? { pos: face, block: ['minecraft:grass_block', 'minecraft:dirt', 'minecraft:stone'][cuts.length] }
            : { pos: snow, block: 'minecraft:snow' } };
      }
      case 'look': aim = args.at; return {};
      case 'get_inventory': return { slots: [pick, { id: 'minecraft:cobblestone', count: Number(cuts.length === 3) }] };
      case 'get_entities': return { entities: dogPresent ? [{ pos: [-28.5, 64, 1.5] }] : [] };
      case 'select_slot': return { mainHand: pick };
      case 'break_block':
        assert.deepEqual(args.pos, face);
        cuts.push(args.pos);
        return { broken: true };
      default: assert.fail(name);
    }
  };
  const quarry = () => mineVisible(action, [-39, 63, 7], mined, new Set(['minecraft:stone']),
    new Set(['minecraft:cobblestone']), new Set(), { uncoverShallowStone: true });
  assert.equal(await quarry(), false);
  assert.deepEqual(cuts, []);
  dogPresent = false;
  assert.equal(await quarry(), true);
  assert.deepEqual(cuts, [turf]);
  assert.equal(mined.size, 0);
  assert.equal(await quarry(), true);
  assert.deepEqual(cuts, [turf, dirt, stone]);
  assert.deepEqual([...mined], [String(stone)]);
});

test('the starter quarry removes the observed soil cap over nearby stone', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const home = [71, 71, 57];
  const stone = [107, 64, 28];
  const cap = [107, 65, 28];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const shovel = { id: 'minecraft:wooden_shovel', slot: 1, count: 1, maxDamage: 59 };
  let selected = 0;
  let aimed;
  const broken = [];
  let collected = false;
  const actions = async (name, args) => {
    switch (name) {
      case 'observe': {
        const pos = !broken.length && aimed && String(aimed) === String(stone) ? cap : aimed;
        return { inWorld: true, onGround: true, health: 20, position: { x: 107.5, y: 64, z: 27.5 },
          crosshair: pos && { pos, block: String(pos) === String(cap) ? 'minecraft:dirt' : 'minecraft:stone' } };
      }
      case 'get_blocks': return { cells: [cell(107, 63, 27, 'stone'), cell(...cap, 'dirt'), cell(...stone, 'stone')] };
      case 'get_inventory':
        return { slots: [pick, shovel, ...(collected ? [{ id: 'minecraft:cobblestone', count: 1 }] : [])],
          mainHand: [pick, shovel][selected], selectedSlot: selected };
      case 'look': aimed = args.at; return {};
      case 'select_slot': selected = args.slot; return { mainHand: [pick, shovel][selected] };
      case 'break_block':
        broken.push(args.pos);
        return { broken: true };
      case 'get_entities': return { entities: args.type === 'item'
        ? [{ id: 17, item: { id: 'minecraft:cobblestone', count: 1 }, pos: [107.5, 64, 28.5], distance: 1 }] : [] };
      case 'go_to': collected = true; return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await mineVisible(actions, home, new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone']), new Set(), { uncoverShallowStone: true }));
  assert.deepEqual(broken, [cap, stone]);
});

test('the stone kit retrieves cobblestone one step below through observed dry headroom', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const stone = [1, 63, 0];
  const dirt = [1, 65, 0];
  const pick = { id: 'minecraft:wooden_pickaxe', slot: 0, count: 1, maxDamage: 59 };
  const floor = [cell(0, 63, 0), cell(1, 62, 0)];
  const cut = [];
  let aim;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 },
        crosshair: { pos: aim, block: String(aim) === String(dirt) ? 'minecraft:dirt' : 'minecraft:stone' } };
      case 'get_blocks': return { cells: [...floor, cell(...dirt, 'dirt'), ...(cut.length ? [] : [cell(...stone, 'stone')])] };
      case 'get_inventory': return { slots: collected ? [pick, { id: 'minecraft:cobblestone', count: 1 }] : [pick],
        mainHand: pick };
      case 'look': aim = args.at; return {};
      case 'break_block': cut.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [{ id: 17, item: { id: 'minecraft:cobblestone', count: 1 },
        pos: [1.5, 63.3, 0.5], distance: 1.2 }] };
      case 'select_slot': return { selectedSlot: args.slot };
      case 'go_to':
        assert.equal(args.entityId, 17);
        if (cut.length < 2) return { arrived: false, reason: 'blocked by minecraft:dirt at 1,65,0 (head); break it or go around' };
        collected = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [50, 64, 0], new Set(),
    new Set(['minecraft:stone']), new Set(['minecraft:cobblestone'])), true);
  assert.deepEqual(cut, [stone, dirt]);
});

test('the miner takes reachable iron at the actual crosshair when it lands on a neighboring block', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const ore = [5, 34, 83];
  const coveredOre = [5, 33, 83];
  const stone = [5, 35, 83];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const mined = new Set();
  let hit = { pos: stone, block: 'minecraft:stone' };
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 6.5, y: 34, z: 83.3 },
        crosshair: hit };
      case 'get_blocks': return { cells: [cell(...stone), cell(...ore, 'iron_ore'), cell(...coveredOre, 'iron_ore')] };
      case 'get_inventory': return { mainHand: pick, slots: collected ? [pick, { id: 'minecraft:raw_iron', count: 1 }] : [pick] };
      case 'look':
        hit = String(args.at) === String(coveredOre) ? { pos: ore, block: 'minecraft:iron_ore' }
          : { pos: stone, block: 'minecraft:stone' };
        return {};
      case 'break_block':
        assert.deepEqual(args.pos, ore);
        collected = true;
        return { broken: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  assert.equal(await mineVisible(action, [-7, 78, 156], mined, new Set(['minecraft:iron_ore']),
    new Set(['minecraft:raw_iron'])), true);
  assert.deepEqual([...mined], [String(ore)]);
});

test('the miner aims at the exposed side of ore under an overhang', async () => {
  const { mineVisible } = await import('./expedition-home.mjs');
  const ore = [5, 73, -3];
  const support = [5, 74, -3];
  const position = { x: 6.5126, y: 73, z: -2.3951 };
  const pick = { id: 'minecraft:stone_pickaxe', slot: 1, count: 1, maxDamage: 131 };
  const breaks = [];
  let hit;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position,
        crosshair: hit && { pos: hit, block: hit === support ? 'minecraft:stone' : 'minecraft:iron_ore' } };
      case 'get_blocks': return { cells: [cell(...ore, 'iron_ore'), cell(...support)] };
      case 'get_inventory': return { mainHand: pick, slots: breaks.length
        ? [pick, { id: 'minecraft:raw_iron', count: 1 }] : [pick] };
      case 'look': {
        if (args.at) {
          assert.deepEqual(args.at, ore);
          hit = support;
        } else {
          const yaw = args.yaw * Math.PI / 180;
          const pitch = args.pitch * Math.PI / 180;
          const toFace = (ore[0] + 1 - position.x) / -Math.sin(yaw);
          const faceY = position.y + 1.62 - Math.tan(pitch) * toFace;
          const faceZ = position.z + Math.cos(yaw) * toFace;
          assert.ok(faceY > ore[1] && faceY < ore[1] + 1, 'Aim enters the exposed side below the overhang');
          assert.ok(faceZ > ore[2] && faceZ < ore[2] + 1, 'Aim stays within the ore face');
          hit = ore;
        }
        return {};
      }
      case 'break_block':
        breaks.push(args.pos);
        return { broken: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  for (const protectedGround of [new Set(), new Set([String(support)])]) {
    assert.equal(await mineVisible(action, [50, 64, 0], new Set(), new Set(['minecraft:iron_ore']),
      new Set(['minecraft:raw_iron']), protectedGround), true);
    assert.deepEqual(breaks.splice(0), [ore]);
  }
});

test('the quarry changes tools at the soil-to-stone boundary and keeps the pickaxe off dirt', async () => {
  const { breakVisible } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, damage: 0, maxDamage: 131 };
  const shovel = { id: 'minecraft:wooden_shovel', slot: 1, count: 1, damage: 0, maxDamage: 59 };
  const pos = [1, 1, 0];
  let slots = [pick, shovel];
  let selectedSlot = 0;
  let block = 'minecraft:dirt';
  const breaking = [];
  const action = async (name, args) => {
    const mainHand = () => slots.find(stack => stack.slot === selectedSlot);
    if (name === 'look') return {};
    if (name === 'observe') return { crosshair: { pos, block } };
    if (name === 'get_inventory') return { selectedSlot, mainHand: mainHand(), slots };
    if (name === 'select_slot') {
      selectedSlot = args.slot;
      return { mainHand: mainHand() };
    }
    assert.equal(name, 'break_block');
    breaking.push(mainHand()?.id);
    return { broken: true };
  };
  assert.ok((await breakVisible(action, pos))?.broken);
  block = 'minecraft:iron_ore';
  assert.ok((await breakVisible(action, pos))?.broken);
  block = 'minecraft:grass_block';
  slots = [pick];
  assert.ok((await breakVisible(action, pos))?.broken);
  block = 'minecraft:iron_ore';
  slots = [{ ...pick, id: 'minecraft:wooden_pickaxe' }];
  assert.equal(await breakVisible(action, pos), null);
  assert.deepEqual(breaking, [shovel.id, pick.id, undefined]);
});

test('an animal masking a stair block can be avoided by aiming at its exposed edge (uXIBSa)', async () => {
  const { breakVisible } = await import('./expedition-home.mjs');
  const pos = [50, 87, 67];
  const animal = { type: 'entity', id: 5021, entity: 'minecraft:trader_llama' };
  const player = { inWorld: true, onGround: true, position: { x: 51.7, y: 85, z: 67.3 } };
  const broken = [];
  let edgeVisible = true;
  let aim;
  const action = async (name, args) => {
    switch (name) {
      case 'look': aim = args; return {};
      case 'observe': return { ...player, crosshair: edgeVisible && Math.abs(aim.pitch) < 22
        ? { type: 'block', pos, block: 'minecraft:grass_block' } : animal };
      case 'get_inventory': return { slots: [] };
      case 'break_block': broken.push(args.pos); return { broken: true };
      default: assert.fail(`Unexpected control while an animal is in the way: ${name}`);
    }
  };
  assert.ok((await breakVisible(action, pos))?.broken);
  assert.deepEqual(broken, [pos]);
  edgeVisible = false;
  assert.equal(await breakVisible(action, pos), null);
  assert.deepEqual(broken, [pos]);
});

test('a quarry cut reaches the exposed dirt face below an overhang (f8SV8M)', async () => {
  const { breakVisible } = await import('./expedition-home.mjs');
  const pos = [12, 63, 21];
  const overhang = [12, 64, 21];
  const player = { inWorld: true, onGround: true,
    position: { x: 12.032673081227571, y: 63, z: 22.30000001192093 } };
  let aim;
  let faceOpen = true;
  const broken = [];
  const action = async (name, args) => {
    switch (name) {
      case 'look': aim = args; return {};
      case 'observe': {
        // The near face is at z=22. The center aim hits the block directly above it.
        const radians = Math.PI / 180;
        const distance = (player.position.z - 22) / -Math.cos(aim.yaw * radians);
        const x = player.position.x - distance * Math.sin(aim.yaw * radians);
        const y = player.position.y + 1.62 - distance * Math.tan(aim.pitch * radians);
        const visible = faceOpen && x >= 12 && x < 13 && y >= 63 && y < 64;
        return { ...player, crosshair: { type: 'block', pos: visible ? pos : overhang, block: 'minecraft:dirt' } };
      }
      case 'get_inventory': return { slots: [] };
      case 'break_block': broken.push(args.pos); return { broken: true };
      default: assert.fail(name);
    }
  };
  assert.ok((await breakVisible(action, pos))?.broken);
  assert.deepEqual(broken, [pos]);
  faceOpen = false;
  assert.equal(await breakVisible(action, pos), null);
  assert.deepEqual(broken, [pos]);
});

test('packing a starter table can clear the leaf block actually in its sightline', async () => {
  const { breakVisible } = await import('./expedition-home.mjs');
  const table = [-461, 69, -292];
  const obstruction = [-462, 70, -292];
  const broken = [];
  const action = async (name, args) => {
    if (name === 'look') return {};
    if (name === 'observe') return { crosshair: broken.length
      ? { pos: table, block: 'minecraft:crafting_table' }
      : { pos: obstruction, block: 'minecraft:oak_leaves' } };
    if (name === 'get_inventory') return { slots: [] };
    assert.equal(name, 'break_block');
    broken.push(args.pos);
    return { broken: true };
  };
  assert.equal(await breakVisible(action, table), null);
  assert.ok((await breakVisible(action, table, undefined, { clearNearbyLeaves: true }))?.broken);
  assert.deepEqual(broken, [obstruction, table]);
});

test('a route to an elevated camp climbs instead of stopping directly below it', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const terrain = [
    cell(0, 0, 0), cell(1, 0, 0), cell(2, 0, 0),
    cell(0, 1, 1), cell(1, 2, 1), cell(2, 3, 1), cell(2, 3, 0),
  ];
  assert.deepEqual(dryWaypoint(terrain, [0, 1, 0], [], [2, 4, 0]), [0, 2, 1]);
});

test('Nether powder crafting spends only as many rods as needed when resuming', async () => {
  const { craftBlazePowder } = await import('./expedition-blaze-rods.mjs');
  const powderItem = 'minecraft:blaze_powder';
  let powder = 10;
  let rods = 2;
  const action = async name => {
    assert.equal(name, 'get_inventory');
    return { slots: [{ id: powderItem, count: powder }, { id: 'minecraft:blaze_rod', count: rods }] };
  };
  const craft = async (item, amount) => {
    assert.equal(item, powderItem);
    assert.equal(amount, 2);
    powder += amount;
    rods--;
  };
  await craftBlazePowder(action, craft, 12);
  await craftBlazePowder(action, craft, 12);
  assert.equal(powder, 12);
  assert.equal(rods, 1);
});

test('the respawn route picks up the original dropped guide before the remaining gear', async () => {
  const { recoverDroppedLoadout } = await import('./expedition-home.mjs');
  const guide = 'mushroom_yorkie:field_guide';
  const picked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, health: 20, position: { x: 11.5, y: 64, z: 10.5 } };
      case 'get_entities': return { entities: [
        { id: 10, item: { id: 'minecraft:stone_pickaxe' }, pos: [10.2, 64, 10] },
        { id: 11, item: { id: guide }, pos: [10.8, 64, 10] },
        { id: 12, item: { id: 'minecraft:coal' }, pos: [11, 61, 11] },
      ] };
      case 'go_to':
        assert.equal(args.stopDistance, 0.3, 'The native bridge requires at least 0.3 blocks');
        picked.push(args.entityId);
        return { arrived: true };
      case 'get_inventory': return { slots: picked.includes(11) ? [{ id: guide, count: 1 }] : [] };
      default: throw new Error(`Unexpected action: ${name}`);
    }
  };
  await recoverDroppedLoadout(action, [10, 64, 10]);
  assert.deepEqual(picked, [11, 10]);
});

test('the respawn route can verify the original live companion when the guide is gone', async () => {
  const { recoverDroppedLoadout } = await import('./expedition-home.mjs');
  const companionUuid = '032ed6d2-13a5-466b-8750-1f1b02ce3e36';
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, health: 15, position: { x: 10, y: 64, z: 10 } };
      case 'get_inventory': return { slots: [
        { id: 'minecraft:stone_pickaxe', count: 1 },
        { id: 'minecraft:furnace', count: 1 },
      ] };
      case 'get_entities': return { entities: args.type === 'mushroom_yorkie:mushroom_yorkie'
        ? [{ uuid: companionUuid, health: 5 }] : [] };
      default: throw new Error(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await recoverDroppedLoadout(action, [10, 64, 10], { companionUuid }), 'companion');
});

test('visible gear selects direct recovery in safe daylight, then equips the shield', async () => {
  const { daylightLoadoutIsVisible, recoverDroppedLoadout } = await import('./expedition-home.mjs');
  const guide = 'mushroom_yorkie:field_guide';
  const shield = 'minecraft:shield';
  const player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
    health: 18.3, food: 17, timeOfDay: 2_200,
    position: { x: -20.5, y: 63, z: 51.5 } };
  const destination = [-21, 63, 51];
  const picked = [];
  let equipped = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_entities': return { entities: [
        { id: 10, item: { id: shield }, pos: [-18.7, 64, 51.7] },
        { id: 11, item: { id: guide }, pos: [-21.3, 63, 51.5] },
      ] };
      case 'go_to': picked.push(args.entityId); return { arrived: true };
      case 'get_container': return { slots: [{ id: shield, section: 'player', slot: 38 }] };
      case 'click_slot':
        assert.deepEqual(args, { slot: 38, action: 'swap', hotbar: 40 });
        equipped = true;
        return {};
      case 'get_inventory': return { slots: [
        ...picked.includes(10) ? [{ id: shield, slot: equipped ? 40 : 2, count: 1 }] : [],
        ...picked.includes(11) ? [{ id: guide, slot: 3, count: 1 }] : [],
      ] };
      default: assert.fail(name);
    }
  };
  assert.equal(await daylightLoadoutIsVisible(action, { ...player, timeOfDay: 14_000 }, destination), false);
  assert.equal(await daylightLoadoutIsVisible(action, player, [0, 63, 0]), false);
  assert.equal(await daylightLoadoutIsVisible(action, player, destination), true);
  assert.equal(await recoverDroppedLoadout(action, destination, { direct: true }), 'guide');
  assert.deepEqual(picked, [11, 10]);
  assert.equal(equipped, true);
});

test('recovery widens its distance from pursuing zombies before returning to gear', async () => {
  const { recoverDroppedLoadout } = await import('./expedition-home.mjs');
  const zombie = { id: 36, type: 'minecraft:zombie', pos: [8.2, 64, 0.5], distance: 7.7, hostile: true };
  const guide = 'mushroom_yorkie:field_guide';
  const floor = Array.from({ length: 9 }, (_, x) => cell(-x, 63, 0));
  let retreated = false;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, health: 20, threats: retreated ? [] : [zombie],
          position: { x: retreated ? -5.5 : 0.5, y: 64, z: 0.5 } };
      case 'get_entities':
        return { entities: args.type === 'item'
          ? [{ id: 80, item: { id: guide }, pos: [-5, 64, 0] }] : [zombie] };
      case 'get_blocks':
        return { cells: floor };
      case 'go_to':
        if (args.pos) {
          assert.ok(args.pos[0] < 0);
          retreated = true;
          return { arrived: true, position: args.pos };
        }
        assert.ok(retreated);
        assert.equal(args.entityId, 80);
        collected = true;
        return { arrived: true };
      case 'get_inventory':
        return { slots: collected ? [{ id: guide, count: 1 }] : [] };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await recoverDroppedLoadout(action, [-5, 64, 0]), 'guide');
});

test('a gear recovery with low health stops before approaching the old death location', async () => {
  const { recoverDroppedLoadout } = await import('./expedition-home.mjs');
  await assert.rejects(recoverDroppedLoadout(async name => {
    assert.equal(name, 'observe');
    return { inWorld: true, health: 5, position: { x: 11.5, y: 64, z: 10.5 } };
  }, [10, 64, 10]), /return to the dropped gear became unsafe/);
});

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

test('a timed-out hunt detours toward the latest sighting of the rabbit (dIrywr)', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const rabbit = { id: 161, type: 'minecraft:rabbit', pos: [56.44, 75, 95.77] };
  const movedRabbit = { ...rabbit, pos: [57.64, 77.26, 89.72] };
  const floor = [
    cell(56, 75, 93), cell(56, 75, 94), cell(56, 74, 95), cell(56, 74, 96),
    cell(56, 76, 92), cell(56, 76, 91), cell(57, 75, 91),
    cell(57, 76, 90), cell(57, 76, 89),
  ];
  let position = { x: 55.4816, y: 76, z: 99.896 };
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
    floor: [cell(85, 62, 141), cell(85, 62, 140), cell(85, 62, 139), cell(85, 64, 139, 'oak_leaves')],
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

test('QK4niz: leave livestock alone when a neutral animal crowds it on arrival', async () => {
  const { hunt } = await import('./expedition-home.mjs');
  const sheep = { id: 75, type: 'minecraft:sheep', pos: [-53.33, 69, 59.48], health: 3 };
  for (const [type, offset, leave] of [['wolf', 0, true], ['bee', 1, true], ['wolf', 4, false], ['pig', 0, false]]) {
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

test('a recorded quarry exit with no footing can be restored from a dry adjacent ledge', async () => {
  const { missingQuarryExitSupport } = await import('./expedition-navigation.mjs');
  const target = [256, 85, -64];
  const floor = [
    { x: 256, y: 82, z: -64, b: 'minecraft:grass_block' },
    { x: 256, y: 83, z: -65, b: 'minecraft:grass_block' },
  ];
  assert.deepEqual(missingQuarryExitSupport(floor, target), {
    stances: [[256, 84, -65]],
    blocksToPlace: [[256, 83, -64], [256, 84, -64]],
  });
  assert.equal(missingQuarryExitSupport([
    ...floor, { x: 256, y: 83, z: -64, b: 'minecraft:water' },
  ], target), null);
  assert.equal(missingQuarryExitSupport(floor.slice(1), target), null);
});

test('a dry two-block quarry stair can be climbed by building one block under the player', async () => {
  const { climbQuarry } = await import('./expedition-home.mjs');
  const lower = [439, -14, -281];
  const middle = [439, -13, -281];
  const upper = [439, -12, -280];
  const blocks = [cell(439, -15, -281, 'deepslate'), cell(439, -13, -280, 'deepslate')];
  const material = { id: 'minecraft:cobblestone', slot: 2, count: 8 };
  let standing = lower;
  let placement = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, threats: [],
        position: { x: standing[0] + .5, y: standing[1], z: standing[2] + .5 } };
      case 'get_blocks': return { cells: blocks, stats: { unloadedChunks: 0 } };
      case 'get_entities': return { entities: [] };
      case 'get_inventory': return { slots: [material], mainHand: material };
      case 'select_slot': assert.equal(args.slot, material.slot); return { mainHand: material };
      case 'place_block':
        assert.deepEqual(args.pos, lower);
        placement++;
        standing = middle;
        return { placed: true, blockAtPos: material.id };
      case 'go_to':
        if (standing === lower) return { arrived: false, reason: 'two-block rise' };
        assert.deepEqual(args.pos, upper);
        standing = upper;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await climbQuarry(action, upper), true);
  assert.equal(placement, 1);
});

test('a missing quarry stair gives way to a dry exit after the first fall (hwCNPu)', async () => {
  const { leaveQuarry } = await import('./expedition-home.mjs');
  const stair = [-65, 64, 79];
  const cells = [
    cell(-65, 60, 79, 'stone'), cell(-66, 61, 79, 'stone'), cell(-66, 60, 80, 'stone'),
    cell(-66, 61, 81, 'stone'), cell(-65, 62, 81, 'stone'), cell(-65, 62, 82, 'stone'),
    cell(-65, 62, 83, 'stone'), cell(-65, 63, 84), cell(-65, 64, 85),
  ];
  let at = [-65, 63, 78];
  let falls = 0;
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, threats: [],
      position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 } };
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'look') return {};
    assert.equal(name, 'go_to');
    if (String(args.pos) === String(stair)) {
      assert.equal(++falls, 1, 'walked back into the hole');
      at = [-65, 61, 79];
    } else at = args.pos;
    return { arrived: true };
  };
  await leaveQuarry(action, [[-65, 65, 85], stair]);
  assert.equal(falls, 1);
  assert.deepEqual(at, [-65, 65, 85]);
});

test('a verified flat quarry exit can finish a short move after a false drop warning', async () => {
  const { climbQuarry } = await import('./expedition-home.mjs');
  const target = [915, 68, 206];
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 915.52, y: 68, z: 206.87 } };
  let nudged = false;
  const action = async (name, args) => {
    switch (name) {
      case 'go_to': return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped' };
      case 'observe': return nudged ? { ...player, position: { ...player.position, z: 206.74 } } : player;
      case 'get_blocks':
        assert.deepEqual(args.center, target);
        return { cells: [{ x: 915, y: 67, z: 206, b: 'minecraft:stone' }] };
      case 'move':
        assert.equal(args.ticks, 1);
        nudged = true;
        return {};
      default: assert.fail(name);
    }
  };
  assert.ok(await climbQuarry(action, target));
  assert.ok(nudged);
});

test('the quarry exit wakes the original dog when a settled stair brings him into reach', async () => {
  const { leaveQuarry } = await import('./expedition-home.mjs');
  const { wakeQuarryCompanion } = await import('./expedition-gear.mjs');
  const dog = { id: 42, uuid: 'original', health: 12, pos: [-118.71, 61, 177.79], sleeping: true };
  const route = [[-115, 64, 177], [-116, 63, 177], [-117, 62, 177],
    [-118, 61, 177], [-119, 60, 177], [-120, 59, 177], [-121, 58, 177]];
  let position = { x: -133.5, y: 46, z: 176.5 };
  let crosshair;
  const climbed = [];
  const pokes = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position, crosshair };
      case 'go_to': {
        const next = route[route.length - 1 - climbed.length];
        assert.deepEqual(args.pos, next, 'Every walk has to stay on the recorded stairs');
        climbed.push(next);
        position = { x: next[0] + 0.5, y: next[1], z: next[2] + 0.5 };
        return { arrived: true };
      }
      case 'get_entities': {
        const distance = Math.hypot(dog.pos[0] - position.x, dog.pos[1] - position.y, dog.pos[2] - position.z);
        return { entities: distance <= args.radius ? [{ ...dog, distance }] : [] };
      }
      case 'look':
        assert.equal(args.entityId, dog.id);
        crosshair = { id: dog.id };
        return {};
      case 'get_inventory': return { selectedSlot: 0, slots: [] };
      case 'select_slot': assert.equal(args.slot, 0); return {};
      case 'interact_entity':
        assert.equal(args.entityId, dog.id);
        assert.ok(dog.sleeping, 'An extra Use would issue a sit order');
        pokes.push(position.y);
        if (pokes.length === 2) dog.sleeping = false;
        return { success: true };
      default: assert.fail(name);
    }
  };
  await leaveQuarry(action, route, { prepareQuarryCompanion: options => wakeQuarryCompanion(action, dog.uuid, options) });
  assert.deepEqual(pokes, [59, 59], 'Wake Mushroom on the first stair within safe Use range');
  assert.equal(dog.sleeping, false);
  assert.deepEqual(climbed, [...route].reverse());
});

test('quarry exit follows the full dry detour around a blocked stair face', async () => {
  const { climbQuarry } = await import('./expedition-home.mjs');
  const shelf = [-60, 65, 58];
  const lowerLanding = [-60, 64, 57];
  const nextStair = [-61, 65, 57];
  const exit = [-61, 66, 58];
  const cells = [
    cell(-60, 64, 58, 'stone'), cell(-60, 63, 57, 'stone'),
    cell(-61, 64, 57, 'stone'), cell(-61, 65, 58, 'stone'),
    cell(-60, 67, 58, 'dirt'), cell(-60, 67, 57, 'dirt'),
  ];
  const walked = [];
  let current = shelf;
  let blocked = 0;
  const position = () => [current[0] + 0.5, current[1], current[2] + 0.5];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': {
        const [x, y, z] = position();
        return { inWorld: true, onGround: true, health: 20, position: { x, y, z } };
      }
      case 'get_blocks': return { cells };
      case 'look': return {};
      case 'go_to': {
        const adjacent = Math.abs(current[0] - args.pos[0]) + Math.abs(current[2] - args.pos[2]) === 1;
        if (String(args.pos) === String(exit) && String(current) !== String(nextStair)) {
          blocked++;
          current = shelf;
          return { arrived: false, reason: 'blocked by minecraft:stone at -61,65,58 (feet); break it or go around' };
        }
        if (adjacent) {
          current = args.pos;
          walked.push(current);
          return { arrived: true, position: position() };
        }
        return { arrived: false, reason: 'no direct route' };
      }
      default: assert.fail(name);
    }
  };
  assert.ok(await climbQuarry(action, exit));
  assert.deepEqual(walked, [lowerLanding, nextStair, exit]);
  assert.equal(blocked, 1);
});

test('quarry exit clears verified headroom when the blocked direct path keeps undoing the detour (6CjlRV)', async () => {
  const { climbQuarry } = await import('./expedition-home.mjs');
  const ledge = [-17, 62, -171];
  const besideLedge = [-16, 62, -171];
  const firstStair = [-17, 63, -172];
  const exit = [-16, 63, -173];
  const ceiling = [-17, 64, -171];
  let cells = [
    cell(-17, 61, -171, 'stone'), cell(-16, 61, -171, 'stone'),
    cell(-17, 62, -172, 'coal_ore'), cell(-16, 62, -172, 'coal_ore'),
    cell(-17, 62, -173, 'stone'), cell(-16, 62, -173, 'dirt'),
    cell(-16, 63, -172, 'dirt'), cell(...ceiling, 'dirt'),
  ];
  let current = ledge;
  let aim;
  let blocked = 0;
  const walked = [];
  const position = () => [current[0] + 0.5, current[1], current[2] + 0.5];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': {
        const [x, y, z] = position();
        return { inWorld: true, onGround: true, health: 20, position: { x, y, z },
          crosshair: aim ? { pos: aim, block: 'minecraft:dirt' } : null };
      }
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [] };
      case 'look':
        aim = args.at;
        return {};
      case 'break_block':
        assert.deepEqual(args.pos, ceiling);
        cells = cells.filter(({ x, y, z }) => String([x, y, z]) !== String(ceiling));
        return { broken: true };
      case 'go_to':
        if (String(args.pos) === String(exit)
            && Math.abs(current[0] - exit[0]) + Math.abs(current[2] - exit[2]) > 1) {
          blocked++;
          current = besideLedge;
          return { arrived: false, reason: 'blocked by minecraft:coal_ore at -16,62,-172 (feet); break it or go around' };
        }
        current = args.pos;
        walked.push(current);
        return { arrived: true, position: position() };
      default: assert.fail(name);
    }
  };
  assert.ok(await climbQuarry(action, exit));
  assert.deepEqual(walked.slice(0, 2), [ledge, firstStair]);
  assert.deepEqual(walked.at(-1), exit);
  assert.equal(blocked, 1);
});

for (const [description, connected, surfaceY] of [
  ['climbs from the bank along connected dry ground', true],
  ['holds at a bank disconnected from the old stairs', false],
  ['takes another route to the surface when the old stairs are across water', false, 64],
]) {
  test(`a quarry exit ${description}`, async () => {
    const { climbQuarry } = await import('./expedition-home.mjs');
    const target = connected ? [2, 64, 0] : [5, 66, 0];
    const wet = { inWorld: true, health: 20, air: 300, inWater: true, onGround: false,
      position: { x: 0.5, y: 62.2, z: 0.5 } };
    const bank = { ...wet, inWater: false, onGround: true, position: { x: 1.5, y: 63, z: 0.5 } };
    const floor = [cell(0, 61, 0, 'water'), cell(0, 62, 0, 'water'),
      cell(1, 62, 0, 'stone'), cell(2, 63, 0, 'stone')];
    let current = wet;
    const moves = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return current;
        case 'get_blocks': return { cells: floor };
        case 'move':
          moves.push(args);
          current = bank;
          return {};
        case 'go_to':
          assert.ok(!current.inWater && current.onGround, 'Find dry footing before trying to climb');
          assert.ok(connected || surfaceY, 'The dry bank has no route back to the stairs');
          assert.deepEqual(args.pos, [2, 64, 0]);
          current = { ...bank, position: { x: 2.5, y: 64, z: 0.5 } };
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await climbQuarry(action, target, undefined, surfaceY), connected);
    assert.deepEqual(moves, [{ yaw: -90, forward: true, jump: true, ticks: 14 }]);
    assert.equal(current.position.y, connected || surfaceY ? 64 : 63);
  });
}

test('a quarry exits away from a cliff when the checked stair ends above water', async () => {
  const { quarryStep } = await import('./expedition-navigation.mjs');
  const start = [149, 65, -88];
  const east = [150, 64, -88];
  const south = [149, 64, -87];
  const terrain = [
    cell(150, 63, -88, 'stone'), cell(150, 64, -88, 'dirt'),
    cell(149, 63, -87, 'stone'), cell(149, 64, -87, 'dirt'),
    cell(151, 62, -88, 'water'),
  ];
  assert.deepEqual(quarryStep(terrain, start, undefined, []).landing, south);
  assert.deepEqual(quarryStep([...terrain, cell(151, 63, -88, 'stone')], start, undefined, []).landing, east);
});

test('a quarry goes around the support for a surveyed return shelf', async () => {
  const { quarryStep } = await import('./expedition-navigation.mjs');
  const here = [0, 54, 0];
  const belowShelf = [1, 53, 0];
  const detour = [0, 53, 1];
  const cells = [
    cell(1, 52, 0, 'stone'), cell(1, 54, 0, 'stone'),
    cell(0, 52, 1, 'stone'), cell(0, 53, 1, 'stone'),
  ];
  const toward = [6, 53, 0];
  assert.deepEqual(quarryStep(cells, here, undefined, [], { toward }).landing, belowShelf);
  const protectedGround = new Set(['1,54,0']);
  assert.deepEqual(quarryStep(cells, here, undefined, [], { toward, protectedGround }).landing, detour);
  assert.equal(quarryStep(cells, here, undefined, [], {
    toward, protectedGround, rejected: new Set([String(detour)]),
  }), null);
});

test('a recorded quarry exit can cut a raised dirt path from a backed stair', async () => {
  const { climbQuarry } = await import('./expedition-home.mjs');
  const target = [47, 70, 10];
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 47.5, y: 69, z: 11.3 } };
  const floor = [
    { x: 47, y: 68, z: 11, b: 'minecraft:stone' },
    { x: 47, y: 69, z: 10, b: 'minecraft:dirt' },
    { x: 47, y: 70, z: 10, b: 'minecraft:dirt_path' },
  ];
  for (const unsafe of [false, true]) {
    let removed = false;
    let landed = false;
    const action = async (name, args) => {
      switch (name) {
        case 'go_to': {
          landed = removed && String(args.pos) === String(target);
          return landed ? { arrived: true } : { arrived: false,
            reason: 'blocked by minecraft:dirt at 47,69,10 (feet); break it or go around' };
        }
        case 'observe': return landed
          ? { ...player, position: { x: 47.5, y: 70, z: 10.5 } }
          : { ...player, crosshair: { pos: target, block: 'minecraft:dirt_path' } };
        case 'get_blocks': return { cells: [
          ...floor.filter(cell => !(removed && cell.b === 'minecraft:dirt_path')),
          ...(unsafe ? [{ x: 48, y: 70, z: 10, b: 'minecraft:lava' }] : []),
        ] };
        case 'get_inventory': return { slots: [] };
        case 'look': return {};
        case 'break_block':
          assert.deepEqual(args.pos, target);
          removed = true;
          return { broken: true, block: 'minecraft:dirt_path' };
        default: assert.fail(name);
      }
    };
    assert.equal(await climbQuarry(action, target), !unsafe);
    assert.equal(removed, !unsafe);
  }
});

test('stronghold scouting walks from half-block footing onto the next slab', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const floor = [
    { x: 0, y: -6, z: 0, b: 'minecraft:smooth_stone_slab' },
    { x: 1, y: -5, z: 0, b: 'minecraft:stone_brick_slab' },
    { x: 2, y: -5, z: 0, b: 'minecraft:mossy_stone_bricks' },
    { x: 1, y: -4, z: 0, b: 'minecraft:cave_air' },
    { x: 2, y: -4, z: 0, b: 'minecraft:cave_air' },
    { x: 2, y: -3, z: 0, b: 'minecraft:stone_button' },
  ];
  const player = { position: { x: 0.5, y: -5.5, z: 0.5 }, onGround: true };
  const action = async (name, args) => {
    if (name === 'get_blocks') {
      assert.deepEqual(args.center, [0, -5, 0]);
      return { cells: floor };
    }
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, [2, -4, 0]);
    return { arrived: true, position: [2.5, -4, 0.5] };
  };
  assert.ok(await stepOut(action, player, [], [2, -4, 0], 'stronghold'));
});

test('an escape between two clouds avoids both centers', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const cells = [];
  for (let x = -6; x <= 6; x++) {
    for (let z = -6; z <= 6; z++) cells.push({ x, y: 63, z, b: 'minecraft:end_stone' });
  }
  const escaped = dryWaypoint(cells, [0, 64, 0], [], [-8, 64, 0], 'surface', new Set(),
    [[2, 64, 0], [-3, 64, 0]]);
  assert.equal(escaped[0], 0);
  assert.notEqual(escaped[2], 0);
});

test('timber scouting continues toward an observed tree while the route gets closer', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const tree = [24, 64, 0];
  let x = 0;
  let aimed = false;
  let stock = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: stock };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: x + 0.5, y: 64, z: 0.5 },
        crosshair: aimed ? { block: 'minecraft:oak_log', pos: tree } : undefined };
      case 'scan_blocks': return { matches: args.radius === 32 || x >= 13 ? [{ name: 'minecraft:oak_log', positions: [tree] }] : [] };
      case 'get_blocks': return { cells: [cell(x, 63, 0), cell(x + 1, 63, 0)] };
      case 'go_to':
        x = args.pos[0];
        return { arrived: true, position: [x + 0.5, 64, 0.5] };
      case 'look': aimed = true; return {};
      case 'break_block':
        assert.deepEqual(args.pos, tree);
        stock = [{ id: 'minecraft:oak_log', count: 1 }];
        return { broken: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  await ensurePlanks(action, async item => {
    assert.equal(item, 'minecraft:oak_planks');
    stock = [{ id: item, count: 4 }];
  }, 2);
  assert.equal(x, tree[0]);
});

test('a starter scout harvests the exposed log from its current footing (2nz1Ni)', async () => {
  const { harvestAimedStarterLog } = await import('./expedition-home.mjs');
  const log = [-82, 75, 419];
  const player = {
    inWorld: true, onGround: true, health: 20, threats: [],
    position: { x: -81.50912363396854, y: 74, z: 420.76124990984187 },
    crosshair: { type: 'block', pos: log, block: 'minecraft:jungle_log', face: 'south' },
  };
  const actions = [];
  const action = async (name, args) => {
    actions.push(name);
    if (name === 'get_blocks') {
      assert.deepEqual(args.center, log);
      return { cells: [] };
    }
    assert.equal(name, 'break_block');
    assert.deepEqual(args, { pos: log, maxTicks: 100 });
    return { broken: true };
  };
  const harvest = observation => harvestAimedStarterLog(action, observation, [], new Set(),
    () => actions.push('collect'));

  assert.equal(await harvest(player), true);
  assert.equal(await harvest({ ...player, crosshair: { ...player.crosshair, pos: [-82, 73, 420] } }), undefined);
  assert.deepEqual(actions, ['get_blocks', 'break_block', 'collect']);
});

test('an aimed starter log below foot level is safe beside the player but not under a foot (XB5v7F)', async () => {
  const { harvestAimedStarterLog } = await import('./expedition-home.mjs');
  const log = [8, 110, 5];
  const player = {
    inWorld: true, onGround: true, health: 20, threats: [],
    position: { x: 8.50087637743344, y: 111, z: 4.524448083650666 },
    crosshair: { type: 'block', pos: log, block: 'minecraft:pale_oak_log', face: 'up' },
  };
  const swings = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: [cell(...log, 'pale_oak_log'), cell(8, 109, 5, 'pale_oak_log')] };
    assert.equal(name, 'break_block');
    swings.push(args.pos);
    return { broken: true };
  };
  const harvest = position => harvestAimedStarterLog(action, { ...player, position }, [], new Set(),
    () => swings.push('collect'));
  assert.equal(await harvest({ ...player.position, z: 4.8 }), undefined);
  assert.equal(await harvest(player.position), true);
  assert.deepEqual(swings, [log, 'collect']);
});

test('an aimed starter harvest keeps the next log at foot height in the same trunk (hxMOh6)', async () => {
  const { harvestAimedStarterLog } = await import('./expedition-home.mjs');
  const aimed = [-586, 64, 12];
  const next = [-586, 63, 12];
  const buried = [-586, 62, 12];
  const player = {
    inWorld: true, onGround: true, health: 20,
    position: { x: -585.5008668221426, y: 63, z: 11.344938713701008 },
    crosshair: { type: 'block', pos: aimed, block: 'minecraft:oak_log' },
  };
  let lowerReachable = true;
  let threats = [];
  const swings = [];
  let collected = 0;
  const action = async (name, { pos, center } = {}) => {
    if (name === 'observe') return { ...player, threats };
    if (name === 'get_blocks') {
      assert.deepEqual(center, aimed);
      return { cells: [cell(...next, 'oak_log')] };
    }
    assert.equal(name, 'break_block');
    assert.notDeepEqual(pos, buried);
    swings.push(pos);
    return lowerReachable || String(pos) === String(aimed) ? { broken: true } : { reason: 'out of reach' };
  };
  assert.equal(await harvestAimedStarterLog(action, player, [], new Set(), () => { collected++; }), true);
  assert.deepEqual(swings, [aimed, next]);
  assert.equal(collected, 1);
  lowerReachable = false;
  assert.equal(await harvestAimedStarterLog(action, player, [], new Set(), () => { collected++; }), 'partial');
  assert.equal(collected, 2);
  threats = [{ distance: 8 }];
  assert.equal(await harvestAimedStarterLog(action, player, [], new Set(), () => { collected++; }), false);
  assert.equal(collected, 2);
});

test('an aimed starter harvest cuts the oak log overhead before pickup (f0pQAw)', async () => {
  const { harvestAimedStarterLog } = await import('./expedition-home.mjs');
  const aimed = [-13, 65, 15];
  const below = [-13, 64, 15];
  const above = [-13, 66, 15];
  const column = [below, aimed, above].map(pos => cell(...pos, 'oak_log'));
  const player = {
    inWorld: true, onGround: true, health: 20, threats: [],
    position: { x: -10.475693199106683, y: 64, z: 13.475822966662857 },
    crosshair: { type: 'block', pos: aimed, block: 'minecraft:oak_log', face: 'north' },
  };
  const actions = [];
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_blocks') {
      return { cells: column.filter(({ y }) => Math.abs(y - args.center[1]) <= Math.floor(args.size[1] / 2)) };
    }
    assert.equal(name, 'break_block');
    actions.push(args.pos);
    return { broken: true };
  };

  assert.equal(await harvestAimedStarterLog(action, player, [], new Set(), () => actions.push('collect')), true);
  assert.deepEqual(actions, [aimed, below, above, 'collect']);
});

test('PghkYO: swap the packed axe for the shovel before the first oak swing', async () => {
  const { harvestAimedStarterLog } = await import('./expedition-home.mjs');
  const log = [-3, 80, 2];
  const player = { inWorld: true, onGround: true, health: 20, threats: [],
    position: { x: -0.37248, y: 79, z: 1.391 },
    crosshair: { type: 'block', pos: log, block: 'minecraft:oak_log' } };
  const shovel = { id: 'minecraft:iron_shovel', slot: 0, maxDamage: 250, count: 1 };
  const axe = { id: 'minecraft:iron_axe', slot: 9, maxDamage: 250, count: 1 };
  const stock = { slots: [shovel, axe], selectedSlot: 0, mainHand: shovel };
  const cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_blocks': return { cells: [79, 80, 81].map(y => cell(-3, y, 2, 'oak_log')) };
      case 'get_inventory': return stock;
      case 'get_container': return { slots: [{ section: 'player', invSlot: 9, slot: 9 }] };
      case 'click_slot':
        assert.deepEqual(args, { slot: 9, action: 'swap', hotbar: 0 });
        [axe.slot, shovel.slot] = [shovel.slot, axe.slot];
        return {};
      case 'select_slot':
        stock.mainHand = stock.slots.find(item => item.slot === args.slot);
        return stock;
      case 'break_block':
        assert.equal(stock.mainHand.id, 'minecraft:iron_axe');
        cuts.push(args.pos);
        return { broken: true };
      default: assert.fail(name);
    }
  };
  await harvestAimedStarterLog(action, player, [], new Set(), undefined, stock);
  assert.deepEqual(cuts, [log, [-3, 79, 2], [-3, 81, 2]]);
});

test('cd7h0O: defense on the first swing keeps the starter log for a safe retry', async () => {
  const { chopStarterTrunk } = await import('./expedition-home.mjs');
  const logs = [124, 125, 126].map(y => [-15, y, 32]);
  const swings = [];
  const action = async (name, args) => {
    assert.equal(name, 'break_block');
    swings.push(args.pos);
    return { broken: false, block: 'minecraft:oak_log', ticks: 29, reason: 'interrupted: defending against minecraft:spider' };
  };
  assert.deepEqual(await chopStarterTrunk(action, logs, [], new Set()), { interruptedLog: logs[0] });
  assert.deepEqual(swings, [logs[0]]);
});

test('a timed out starter break keeps the active swing until the log is gone', async () => {
  const { chopStarterTrunk } = await import('./expedition-home.mjs');
  const log = [68, 66, 129];
  const nextLog = [68, 67, 129];
  let observed = 0;
  const events = [];
  const action = async (name, args) => {
    events.push(name);
    if (name === 'break_block') return String(args.pos) === String(log) ? null : { broken: true };
    if (name === 'observe') {
      return { inWorld: true, onGround: true, health: 20, agent: { breaking: ++observed <= 2 ? String(log) : null } };
    }
    if (name === 'get_blocks') {
      assert.deepEqual(args, { center: log, size: [1, 1, 1], format: 'json' });
      return { cells: [], stats: { unloadedChunks: 0 } };
    }
    assert.fail(name);
  };
  assert.equal(await chopStarterTrunk(action, [log, nextLog], [], new Set(), () => events.push('collect')), true);
  assert.deepEqual(events, ['break_block', 'observe', 'observe', 'observe', 'get_blocks', 'observe', 'break_block', 'collect']);
});

test('starter trunk retries the log after clearing the leaf blocking its mining ray', async () => {
  const { chopStarterTrunk } = await import('./expedition-home.mjs');
  const log = [0, 65, 448];
  const leaf = [1, 66, 448];
  const swings = [];
  let cleared = false;
  const action = async (name, { pos, center } = {}) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
      position: { x: 3.12, y: 65, z: 448.58 } };
    if (name === 'get_blocks') {
      assert.deepEqual(center, leaf);
      return { cells: [cell(...leaf, 'minecraft:oak_leaves')] };
    }
    assert.equal(name, 'break_block');
    swings.push(pos);
    if (String(pos) === String(leaf)) cleared = true;
    return cleared ? { broken: true } : { status: 'blocked', blockedAt: leaf };
  };
  assert.equal(await chopStarterTrunk(action, [log], [], new Set()), true);
  assert.deepEqual(swings, [log, leaf, log]);
});

test('EP1qls: clear the vine across the first mangrove log but leave solid cover in place', async () => {
  const { chopStarterTrunk } = await import('./expedition-home.mjs');
  const log = [130, 76, -58], cover = [131, 77, -61];
  for (const block of ['vine', 'mangrove_roots']) {
    const swings = [];
    const action = async (name, args) => {
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
        position: { x: 131.578, y: 75.875, z: -60.517 } };
      if (name === 'get_blocks') return { cells: [cell(...cover, block)] };
      assert.equal(name, 'break_block');
      swings.push(args.pos);
      return swings.length === 1 ? { status: 'blocked', blockedAt: cover } : { broken: true };
    };
    const clear = block === 'vine';
    assert.equal(await chopStarterTrunk(action, [log], [], new Set()), clear);
    assert.deepEqual(swings, clear ? [log, cover, log] : [log]);
  }
});

test('Ji2wwj: clear a lower leaf in front of the log unless it supports the player', async () => {
  const { chopStarterTrunk } = await import('./expedition-home.mjs');
  const log = [63, 73, -2];
  const leaf = [64, 74, -1];
  for (const z of [0.5, 0.28]) {
    const swings = [];
    const action = async (name, args) => {
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
        position: { x: 64.5, y: 75, z } };
      if (name === 'get_blocks') return { cells: [cell(...leaf, 'oak_leaves')] };
      assert.equal(name, 'break_block');
      swings.push(args.pos);
      return swings.length === 1 ? { status: 'blocked', blockedAt: leaf } : { broken: true };
    };
    const clear = z === 0.5;
    assert.equal(await chopStarterTrunk(action, [log], [], new Set()), clear);
    assert.deepEqual(swings, clear ? [log, leaf, log] : [log]);
  }
});

test('starter trunk clears successive leaves on the way to the third log (54KtTg)', async () => {
  const { chopStarterTrunk } = await import('./expedition-home.mjs');
  const logs = [[-2, 110, 11], [-2, 111, 11], [-2, 112, 11]];
  const leaves = [[0, 111, 10], [0, 111, 11]];
  const remaining = [...leaves];
  const swings = [];
  let collected = false;
  const action = async (name, { pos, center } = {}) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
      position: { x: 0.3, y: 109, z: 11.48 } };
    if (name === 'get_blocks') return { cells: [cell(...center, 'minecraft:spruce_leaves')] };
    assert.equal(name, 'break_block');
    swings.push(pos);
    if (String(pos) === String(logs[2]) && remaining.length) {
      return { status: 'blocked', blockedAt: remaining[0] };
    }
    if (String(pos) === String(remaining[0])) remaining.shift();
    return { broken: true };
  };
  assert.equal(await chopStarterTrunk(action, logs, [], new Set(), () => { collected = true; }), true);
  assert.deepEqual(swings, [logs[0], logs[1], logs[2], leaves[0], logs[2], leaves[1], logs[2]]);
  assert.equal(collected, true);
});

test('starter trunk harvests the exposed logs that block the lower target (gIUQyu)', async () => {
  const { chopStarterTrunk } = await import('./expedition-home.mjs');
  const bottom = [49, 67, 33];
  const middle = [49, 68, 33];
  const top = [49, 69, 33];
  const remaining = new Set([bottom, middle, top]);
  const broken = [];
  const action = async (name, { pos, center } = {}) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
      position: { x: 49.69999998807907, y: 69, z: 32.49310560083529 } };
    if (name === 'get_blocks') return { cells: [cell(...center, 'spruce_log')] };
    assert.equal(name, 'break_block');
    const target = [bottom, middle, top].find(log => String(log) === String(pos));
    assert.ok(remaining.has(target), 'each log should be cut only once');
    const blocker = [top, middle].find(log => log[1] > target[1] && remaining.has(log));
    if (blocker) return { status: 'blocked', blockedAt: blocker };
    remaining.delete(target);
    broken.push(target);
    return { broken: true };
  };
  assert.equal(await chopStarterTrunk(action, [bottom, middle, top], [], new Set()), true);
  assert.deepEqual(broken, [top, middle, bottom]);
});

test('starter harvest clears supported wooden cover and leaves the stone under it intact (GnOwTz)', async () => {
  const { chopStarterTrunk } = await import('./expedition-home.mjs');
  const logs = [66, 67, 68].map(y => [-538, y, 697]);
  const stair = [-539, 68, 697], stone = [-539, 67, 697];
  for (const [support, x, safe] of [['cobblestone', -539.405, true], ['lava', -539.405, false], ['cobblestone', -539.2, false]]) {
    const position = { x, y: 68.5, z: 697.5 };
    const terrain = [cell(...stone, support), cell(...stair, 'oak_stairs'), ...logs.map(log => cell(...log, 'oak_log'))];
    const broken = [];
    const action = async (name, { pos, center, size } = {}) => {
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20, position };
      if (name === 'get_blocks') return { cells: terrain.filter(c => c.x === center[0] && Math.abs(c.y - center[1]) < size[1] / 2) };
      assert.equal(name, 'break_block');
      if (pos === logs[0]) return { status: 'blocked', blockedAt: broken.length ? stone : stair };
      if (pos === logs[1] && !broken.includes(logs[2])) return { status: 'blocked', blockedAt: logs[2] };
      broken.push(pos);
      return { broken: true };
    };
    const result = await chopStarterTrunk(action, logs, [], new Set());
    assert.deepEqual(broken, safe ? [stair, logs[2], logs[1]] : []);
    assert.equal(result, safe ? 'partial' : false);
  }
});

test('a blocked trunk base leaves upper logs to collect from dry footing (GjwYE9, FAIZhr)', async () => {
  const { chopStarterTrunk } = await import('./expedition-home.mjs');
  for (const { base, blocker, block, position } of [
    { base: [-586, 62, 12], blocker: [-586, 62, 11], block: 'sand',
      position: { x: -585.498, y: 63, z: 9.88 } },
    { base: [49, 89, -15], blocker: [49, 89, -14], block: 'grass_block',
      position: { x: 49.499, y: 90, z: -11.88 } },
  ]) {
    const logs = [base, [base[0], base[1] + 1, base[2]], [base[0], base[1] + 2, base[2]]];
    const swings = [];
    let collected = false;
    const action = async (name, { pos, center } = {}) => {
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20, position };
      if (name === 'get_blocks') {
        assert.deepEqual(center, blocker);
        return { cells: [cell(...blocker, block)] };
      }
      assert.equal(name, 'break_block');
      swings.push(pos);
      return String(pos) === String(base) ? { status: 'blocked', blockedAt: blocker } : { broken: true };
    };
    assert.equal(await chopStarterTrunk(action, logs, [], new Set(), () => { collected = true; }), 'partial');
    assert.deepEqual(swings, logs);
    assert.equal(collected, true);
  }
});

test('swfjbj: craft with logs picked up on a blocked walk to the next tree', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const log = 'minecraft:mangrove_log';
  const planks = 'minecraft:mangrove_planks';
  const tree = [159, 68, -54];
  let stock = [];
  let walks = 0;
  const action = async name => {
    if (name === 'get_inventory') return { slots: stock };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
      position: { x: 159.53, y: 67, z: -50.7 }, crosshair: { type: 'miss' } };
    if (name === 'scan_blocks') return { matches: [{ name: log, positions: [tree] }] };
    if (name === 'look') return {};
    if (name === 'go_to') {
      walks++;
      stock = [{ id: log, count: 3 }];
      return { arrived: false, reason: 'timed out 3.2 blocks away' };
    }
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_blocks') return { cells: [] };
    assert.fail(name);
  };
  const craft = async (item, amount) => {
    assert.equal(item, planks);
    assert.equal(amount, 4);
    assert.ok(stock[0].count > 0);
    stock = [{ id: log, count: stock[0].count - 1 }, { id: planks, count: (stock[1]?.count ?? 0) + amount }];
  };
  assert.equal(await ensurePlanks(action, craft, 12), true);
  assert.equal(walks, 1);
  assert.equal(stock[1].count, 12);
});

test('timber collection clears leaves blocking the walk and the mining crosshair', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const entrance = [1, 65, 0];
  const branch = [2, 65, 0];
  const log = [3, 65, 0];
  const broken = [];
  let stock = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: stock };
      case 'scan_blocks': return { matches: [{ name: 'minecraft:oak_log', positions: [log] }] };
      case 'go_to':
        if (args.entityId) stock = [{ id: 'minecraft:oak_log', count: 1 }];
        return broken.length ? { arrived: true }
          : { arrived: false, reason: 'blocked by minecraft:oak_leaves at 1,65,0 (head)' };
      case 'look': return {};
      case 'observe': return { position: { x: 0.5, y: 64, z: 0.5 },
        crosshair: broken.length === 1 ? { pos: branch, block: 'minecraft:oak_leaves' } : { pos: log } };
      case 'break_block':
        broken.push(args.pos);
        return { broken: true };
      case 'get_entities': return { entities: [{ id: 11, item: { id: 'minecraft:oak_log' } }] };
      default: throw new Error(`Unexpected action: ${name}`);
    }
  };
  await ensurePlanks(action, async (item, quantity) => { stock = [{ id: item, count: quantity }]; }, 3);
  assert.deepEqual(broken, [entrance, branch, log]);
  assert.deepEqual(stock, [{ id: 'minecraft:oak_planks', count: 4 }]);
});

test('starter planks can use a reachable fourth log above the first three', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, position: { x: -13.7, y: 63, z: -5.9 } };
  const log = [-14, 66, -6];
  const blocks = [{ name: 'minecraft:oak_log', positions: [log, [-14, 67, -6]] }];
  let stock = [{ id: 'minecraft:oak_planks', count: 12 }];
  const broken = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: stock };
      case 'scan_blocks': return { matches: blocks };
      case 'look': assert.deepEqual(args.at, log); return {};
      case 'observe': return { ...player, crosshair: { pos: log, block: 'minecraft:oak_log' } };
      case 'go_to':
        if (args.entityId) stock.push({ id: 'minecraft:oak_log', count: 1 });
        return { arrived: true };
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [{ id: 11, item: { id: 'minecraft:oak_log' } }] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await ensurePlanks(action, async (item, quantity) => { stock = [{ id: item, count: 12 + quantity }]; }, 14);
  assert.deepEqual(broken, [log]);
  assert.equal(stock[0].count, 16);
});

test('plank restocking picks up a fallen log before leaving the chopped tree', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const camp = [182, 70, -168];
  const logs = [
    { id: 545, item: { id: 'minecraft:oak_log' }, pos: [182.26, 69, -168.87] },
    { id: 561, item: { id: 'minecraft:oak_log' }, pos: [182.88, 69, -168.12] },
    { id: 562, item: { id: 'minecraft:oak_log' }, pos: [183, 66, -168] },
  ];
  let stock = [{ id: 'minecraft:oak_planks', count: 4 }];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: stock };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 182.7, y: 70, z: -167.93 } };
      case 'scan_blocks': return { matches: [] };
      case 'get_entities': return { entities: logs };
      case 'go_to':
        assert.equal(args.entityId, 561);
        stock.push({ id: 'minecraft:oak_log', count: 1 });
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await ensurePlanks(action, async (item, quantity) => {
    assert.equal(item, 'minecraft:oak_planks');
    stock = [{ id: item, count: stock[0].count + quantity }];
  }, 8, undefined, { camp }), true);
  assert.equal(stock[0].count, 8);
});

test('timber scouting leaves a failed canopy log for a reachable trunk found farther away', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const canopy = [0, 69, 0];
  const trunk = [15, 64, 0];
  let x = 0.5;
  let lookedAt;
  let stock = [{ id: 'minecraft:oak_planks', count: 2 }];
  const approached = [];
  const broken = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: stock };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x, y: 64, z: 0.5 },
        crosshair: lookedAt === trunk ? { pos: trunk, block: 'minecraft:oak_log' } : undefined };
      case 'scan_blocks': {
        const positions = args.radius > 12 || x >= 5 ? [canopy, trunk] : [canopy];
        return { matches: [{ name: 'minecraft:oak_log', positions }] };
      }
      case 'get_blocks': return { cells: Array.from({ length: 17 }, (_, i) => cell(i, 63, 0, 'grass_block')) };
      case 'go_to':
        if (args.entityId === 11) {
          stock.push({ id: 'minecraft:oak_log', count: 1 });
        } else if (args.maxTicks === 65) {
          approached.push(args.pos);
          if (args.pos === canopy) return { arrived: false, reason: 'timed out above the ground' };
        } else {
          assert.ok(args.pos[0] > x, 'walk toward the other trunk');
          x = args.pos[0] + 0.5;
        }
        return { arrived: true };
      case 'look': lookedAt = args.at; return {};
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [{ id: 11, item: { id: 'minecraft:oak_log' } }] };
      default: assert.fail(name);
    }
  };
  await ensurePlanks(action, async (item, count) => { stock = [{ id: item, count: 2 + count }]; }, 3);
  assert.deepEqual(approached, [canopy, trunk]);
  assert.deepEqual(broken, [trunk]);
  assert.equal(stock[0].count, 6);
});

test('a log cut from above is collected after it falls into reach', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const log = [1, 69, 0];
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 } };
  const axe = { id: 'minecraft:stone_axe', slot: 1, maxDamage: 131 };
  const stock = [axe];
  let selected = false;
  let scans = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: stock, mainHand: selected ? axe : undefined };
      case 'scan_blocks': return { matches: [{ name: 'minecraft:oak_log', positions: [log] }] };
      case 'look': return {};
      case 'observe': return { ...player, crosshair: { pos: log, block: 'minecraft:oak_log' } };
      case 'select_slot': selected = args.slot === axe.slot; return { mainHand: axe };
      case 'break_block': return { broken: true };
      case 'get_entities':
        return { entities: ++scans < 2 ? [] : [{ id: 11, item: { id: 'minecraft:oak_log' } }] };
      case 'go_to':
        if (args.entityId === 11) stock.push({ id: 'minecraft:oak_log', count: 1 });
        return { arrived: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await ensurePlanks(action, async (item, count) => stock.push({ id: item, count }), 3);
  assert.equal(stock.at(-1).id, 'minecraft:oak_planks');
  assert.ok(selected, 'use the owned axe for chopping timber');
});

test('starter timber pickup clears head-level leaves after cutting a log', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const trunk = [4, 69, 4];
  const leaves = [4, 71, 3];
  const drop = { id: 574, pos: [4.25, 69.5, 4], item: { id: 'minecraft:oak_log' } };
  const stock = [];
  const broken = [];
  let pickups = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 3.7, y: 70, z: 3.7 },
        crosshair: { pos: trunk, block: 'minecraft:oak_log' } };
      case 'scan_blocks': return { matches: [{ name: 'minecraft:oak_log', positions: [trunk] }] };
      case 'get_blocks': return { cells: [] };
      case 'get_inventory': return { slots: stock };
      case 'look': return {};
      case 'get_entities': return { entities: [drop] };
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'go_to':
        if (!args.entityId) return { arrived: true };
        pickups++;
        if (broken.length < 2) return { arrived: false, position: [3.7, 70, 3.7],
          reason: 'blocked by minecraft:oak_leaves at 4,71,3 (head); break it or go around' };
        stock.push({ id: 'minecraft:oak_log', count: 1 });
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  await ensurePlanks(action, async (item, count) => stock.push({ id: item, count }), 4);
  assert.deepEqual(broken, [trunk, leaves]);
  assert.equal(pickups, 2);
  assert.ok(stock.some(stack => stack.id === 'minecraft:oak_planks' && stack.count === 4));
});

test('the player clears tall grass from the crosshair before packing the camp furnace', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-226, 69, -120];
  const grass = [-225, 70, -119];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, maxDamage: 131 };
  const broken = [];
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe':
        return { crosshair: broken.length ? { pos: furnace, block: 'minecraft:furnace' }
          : { pos: grass, block: 'minecraft:tall_grass' } };
      case 'get_inventory': return { slots: pickedUp ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe],
        mainHand: pickaxe };
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, furnace);
        assert.deepEqual(broken, [grass, furnace]);
        pickedUp = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.ok(pickedUp);
});

test('packing the furnace follows the item that fell onto the lower bank', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-14, 79, 156];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 6, maxDamage: 131 };
  const walks = [];
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return { crosshair: { pos: furnace, block: 'minecraft:furnace' } };
      case 'get_inventory': return { slots: pickedUp ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe],
        mainHand: pickaxe };
      case 'break_block': return { broken: true };
      case 'get_entities': return { entities: [
        { id: 60, pos: [-13.5, 79, 156.5], item: { id: 'minecraft:birch_log' } },
        { id: 61, pos: [-14.875, 78, 157.475], item: { id: 'minecraft:furnace' } },
      ] };
      case 'go_to':
        walks.push(args.pos ?? args.entityId);
        if (args.entityId === 61) pickedUp = true;
        return { arrived: true, position: args.entityId ? [-14.875, 78, 157.475] : [-13.39, 79.56, 156.66] };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.deepEqual(walks, [furnace, 61]);
});

test('the player clears the spruce leaf block that hides the camp furnace', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [120, 71, 206];
  const leaves = [120, 72, 206];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 3, maxDamage: 131 };
  const broken = [];
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': return { crosshair: broken.length ? { pos: furnace, block: 'minecraft:furnace' }
        : { pos: leaves, block: 'minecraft:spruce_leaves' } };
      case 'get_inventory': return { slots: pickedUp ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe],
        mainHand: pickaxe };
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, furnace);
        assert.deepEqual(broken, [leaves, furnace]);
        pickedUp = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.ok(pickedUp);
});

test('RWFOUU: aim under the canopy to pack a furnace from the bank where we just used it', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-88, 66, 59];
  const position = { x: -83.34393, y: 66, z: 58.49817 };
  const pick = { id: 'minecraft:stone_pickaxe', slot: 8, count: 1, maxDamage: 131 };
  let hit, packed = false;
  const broken = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: packed ? [pick, { id: 'minecraft:furnace', count: 1 }] : [pick], mainHand: pick };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position, crosshair: hit };
      case 'look': {
        // The initial ray enters the canopy at z=59. A lower ray must still hit the east face of the furnace.
        const yaw = (args.yaw ?? 76.44724) * Math.PI / 180;
        const pitch = (args.pitch ?? 14.68049) * Math.PI / 180;
        const leafDistance = (59 - position.z) / Math.cos(yaw);
        const faceDistance = (position.x + 87) / Math.sin(yaw);
        const faceHeight = position.y + 1.62 - faceDistance * Math.tan(pitch);
        const faceZ = position.z + faceDistance * Math.cos(yaw);
        hit = position.y + 1.62 - leafDistance * Math.tan(pitch) >= 67
          ? { type: 'block', block: 'minecraft:oak_leaves', pos: [-86, 67, 59] }
          : faceHeight >= 66 && faceHeight < 67 && faceZ >= 59 && faceZ < 60
            ? { type: 'block', block: 'minecraft:furnace', pos: furnace } : { type: 'miss' };
        return {};
      }
      case 'get_blocks': return { cells: [] };
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, furnace);
        assert.deepEqual(broken, [furnace]);
        packed = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await recoverPlacedFurnace(action, furnace));
  assert.ok(packed);
});

test('the player shovels the supported grass beside a furnace screened by leaves', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-9, 75, 144];
  const leaves = [[-9, 76, 145], [-9, 76, 144]];
  const grass = [-9, 75, 145];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 2, maxDamage: 131 };
  const shovel = { id: 'minecraft:wooden_shovel', slot: 3, maxDamage: 59 };
  const broken = [];
  let aim;
  let mainHand = pickaxe;
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': aim = args; return {};
      case 'observe': {
        const crosshair = Number.isFinite(aim.pitch)
          ? (broken.includes(grass) ? { pos: furnace, block: 'minecraft:furnace' } : { pos: grass, block: 'minecraft:grass_block' })
          : { pos: leaves[Math.min(broken.length, 1)], block: 'minecraft:oak_leaves' };
        return { inWorld: true, onGround: true, health: 20, position: { x: -9.3, y: 75, z: 145.3 }, crosshair };
      }
      case 'get_blocks': return { cells: [cell(-9, 74, 145, 'dirt')] };
      case 'get_inventory': return { slots: pickedUp ? [pickaxe, shovel, { id: 'minecraft:furnace', count: 1 }] : [pickaxe, shovel], mainHand };
      case 'select_slot':
        mainHand = [pickaxe, shovel].find(tool => tool.slot === args.slot);
        return { mainHand };
      case 'break_block':
        if (String(args.pos) === String(grass)) assert.equal(mainHand, shovel);
        if (String(args.pos) === String(furnace)) assert.equal(mainHand, pickaxe);
        broken.push([leaves[0], grass, furnace].find(pos => String(pos) === String(args.pos)));
        return { broken: true };
      case 'go_to': pickedUp = true; return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.deepEqual(broken, [leaves[0], grass, furnace]);
});

test('packing a low furnace clears the supported birch log on the sightline', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-69, 68, -157];
  const log = [-69, 68, -156];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 2, maxDamage: 131 };
  const broken = [];
  let mainHand = pickaxe;
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position: { x: -68.46, y: 68, z: -154.7 },
          crosshair: broken.length ? { pos: furnace, block: 'minecraft:furnace' }
            : { pos: log, block: 'minecraft:birch_log' } };
      case 'get_blocks': return { cells: [cell(-69, 67, -156, 'dirt')] };
      case 'get_inventory': return { slots: pickedUp ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe], mainHand };
      case 'select_slot':
        mainHand = args.slot === pickaxe.slot ? pickaxe : undefined;
        return { mainHand };
      case 'break_block':
        assert.equal(mainHand, broken.length ? pickaxe : undefined);
        broken.push(args.pos);
        return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, furnace);
        pickedUp = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.deepEqual(broken, [log, furnace]);
});

test('the player steps onto dry ground beside Mushroom before packing the camp furnace', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [252, 83, 149];
  const side = [251, 83, 149];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, maxDamage: 131 };
  const cells = [cell(251, 82, 150), cell(251, 82, 149), cell(252, 83, 149, 'furnace')];
  let position = [251.38, 83, 150.46];
  let moved = false;
  let broken = false;
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': {
        const [x, y, z] = position;
        return { inWorld: true, onGround: true, health: 20, position: { x, y, z },
          crosshair: moved ? { pos: furnace, block: 'minecraft:furnace' }
            : { type: 'entity', id: 3340, entity: 'mushroom_yorkie:mushroom_yorkie' } };
      }
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: pickedUp ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe],
        mainHand: pickaxe };
      case 'go_to':
        assert.deepEqual(args.pos, broken ? furnace : side);
        if (broken) pickedUp = true;
        else moved = true;
        position = args.pos;
        return { arrived: true, position };
      case 'break_block':
        assert.ok(moved);
        assert.deepEqual(args.pos, furnace);
        broken = true;
        return { broken: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.ok(pickedUp);
});

test('matching wool switches recipes for mixed dye ingredients and wool colors', async () => {
  const { matchWoolWithDye } = await import('./expedition-home.mjs');
  const stacks = new Map([
    ['minecraft:white_wool', 1],
    ['minecraft:black_wool', 1],
    ['minecraft:light_gray_wool', 1],
    ['minecraft:azure_bluet', 1],
    ['minecraft:oxeye_daisy', 1],
  ]);
  const inventory = () => ({ slots: Array.from(stacks, ([id, count]) => ({ id, count })) });
  const dye = 'minecraft:light_gray_dye';
  const wool = 'minecraft:light_gray_wool';
  const ingredientByOutput = new Map([
    [dye, ['minecraft:azure_bluet', 'minecraft:oxeye_daisy']],
    [wool, ['minecraft:white_wool', 'minecraft:black_wool']],
  ]);
  const craft = async (item, quantity) => {
    const ingredient = ingredientByOutput.get(item).find(id => stacks.get(id));
    assert.ok(stacks.get(ingredient) >= quantity, 'The selected native recipe uses only one ingredient type');
    stacks.set(ingredient, stacks.get(ingredient) - quantity);
    if (item === wool) {
      assert.ok(stacks.get(dye) >= quantity);
      stacks.set(dye, stacks.get(dye) - quantity);
    }
    stacks.set(item, (stacks.get(item) ?? 0) + quantity);
  };
  const action = async name => {
    assert.equal(name, 'get_inventory');
    return inventory();
  };
  assert.equal(await matchWoolWithDye(action, craft, inventory()), 'light_gray');
  assert.equal(stacks.get(wool), 3);
});

test('the player steps around the crafting table blocking the camp furnace', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-139, 75, -513];
  const table = [-139, 75, -512];
  const side = [-138, 75, -513];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 6, maxDamage: 131 };
  const cells = [cell(-138, 74, -512), cell(-138, 74, -513),
    cell(...furnace, 'furnace'), cell(...table, 'crafting_table')];
  let position = [-137.57, 75, -511.26];
  let moved = false;
  let broken = false;
  let packed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': {
        const [x, y, z] = position;
        return { inWorld: true, onGround: true, health: 20, position: { x, y, z },
          crosshair: moved ? { pos: furnace, block: 'minecraft:furnace' }
            : { pos: table, block: 'minecraft:crafting_table' } };
      }
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: packed ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe],
        mainHand: pickaxe };
      case 'go_to':
        assert.deepEqual(args.pos, broken ? furnace : side);
        if (broken) packed = true;
        else moved = true;
        position = args.pos;
        return { arrived: true, position };
      case 'break_block':
        assert.deepEqual(args.pos, furnace);
        broken = true;
        return { broken: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.ok(packed);
});

test('the player clears the bamboo across the camp furnace sightline (0nUq5F)', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [29, 78, 78];
  const bamboo = [30, 79, 79];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, maxDamage: 131 };
  const position = { x: 31.55, y: 78, z: 79.39 };
  const cuts = [];
  let packed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position, crosshair: cuts.length
          ? { pos: furnace, block: 'minecraft:furnace' } : { pos: bamboo, block: 'minecraft:bamboo' } };
      case 'get_blocks': return { cells: [cell(31, 77, 79), cell(...furnace, 'furnace'), cell(...bamboo, 'bamboo')] };
      case 'get_inventory':
        return { slots: packed ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe], mainHand: pickaxe };
      case 'break_block':
        cuts.push(args.pos);
        return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, furnace);
        packed = true;
        return { arrived: true, position: args.pos };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.deepEqual(cuts, [bamboo, furnace]);
});

test('the player walks around a solid sightline obstruction to pack a reachable furnace', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [-220, 73, 134];
  const stem = [-219, 73, 134];
  const side = [-220, 73, 135];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 8, maxDamage: 131 };
  const cells = [
    ...[-220, -219, -218].flatMap(x => [135, 136].map(z => cell(x, 72, z, 'grass_block'))),
    cell(-217, 72, 136, 'grass_block'),
    cell(-220, 73, 136, 'white_bed'),
    cell(...stem, 'mushroom_stem'),
    cell(...furnace, 'furnace'),
  ];
  let position = [-217.3956, 73, 136.4732];
  let hasSight = false;
  let furnaceBroken = false;
  let packed = false;

  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': {
        const [x, y, z] = position;
        return { inWorld: true, onGround: true, health: 20, position: { x, y, z },
          crosshair: hasSight ? { pos: furnace, block: 'minecraft:furnace' }
            : { pos: stem, block: 'minecraft:mushroom_stem' } };
      }
      case 'get_blocks': return { cells };
      case 'get_inventory':
        return { slots: packed ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe], mainHand: pickaxe };
      case 'go_to':
        if (furnaceBroken) {
          assert.deepEqual(args.pos, furnace);
          packed = true;
        } else {
          assert.ok(cells.some(tile => tile.x === args.pos[0] && tile.y === args.pos[1] - 1
            && tile.z === args.pos[2] && tile.b === 'minecraft:grass_block'));
          hasSight = String(args.pos) === String(side);
        }
        position = args.pos;
        return { arrived: true, position };
      case 'break_block':
        assert.ok(hasSight);
        assert.deepEqual(args.pos, furnace);
        furnaceBroken = true;
        return { broken: true };
      default: assert.fail(name);
    }
  };

  assert.equal(await recoverPlacedFurnace(action, furnace), true);
  assert.ok(packed);
});

test('the player walks around the camp bed to pack an out-of-reach furnace', async () => {
  const { recoverPlacedFurnace } = await import('./expedition-home.mjs');
  const furnace = [0, 1, 0];
  const bed = [0, 1, 3];
  const side = [1, 1, 0];
  const pickaxe = { id: 'minecraft:iron_pickaxe', slot: 0, maxDamage: 250 };
  const floor = Array.from({ length: 8 }, (_, z) => cell(1, 0, z));
  const cells = [...floor, cell(...furnace, 'furnace'), cell(...bed, 'white_bed')];
  let position = [1.5, 1, 7.5];
  let reached = false;
  let broken = false;
  let packed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'look': return {};
      case 'observe': {
        const [x, y, z] = position;
        return { inWorld: true, onGround: true, health: 20, position: { x, y, z },
          crosshair: reached ? { pos: furnace, block: 'minecraft:furnace' } : { pos: bed, block: 'minecraft:white_bed' } };
      }
      case 'get_blocks': return { cells };
      case 'get_inventory':
        return { slots: packed ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe], mainHand: pickaxe };
      case 'go_to':
        assert.deepEqual(args.pos, broken ? furnace : side);
        position = args.pos;
        reached = true;
        packed = broken;
        return { arrived: true, position };
      case 'break_block':
        assert.ok(reached);
        assert.deepEqual(args.pos, furnace);
        broken = true;
        return { broken: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverPlacedFurnace(action, furnace), true);
});

test('a loose furnace is picked up after clearing the leaf that blocks headroom (vEnBZF)', async () => {
  const { collectCampFurnace } = await import('./expedition-home.mjs');
  const furnace = 'minecraft:furnace';
  const leaf = [6, 66, 23];
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 5.7, y: 65, z: 23.32 } };
  let cleared = false;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: collected ? [{ id: furnace, count: 1 }] : [] };
      case 'get_entities': return { entities: [{ id: 1556, item: { id: furnace }, pos: [6.1, 65, 23.3] }] };
      case 'observe': return player;
      case 'go_to':
        assert.equal(args.entityId, 1556);
        if (cleared) {
          collected = true;
          return { arrived: true };
        }
        return { arrived: false, position: [5.7, 65, 23.32],
          reason: 'blocked by minecraft:oak_leaves at 6,66,23 (head); break it or go around' };
      case 'break_block':
        assert.deepEqual(args.pos, leaf);
        cleared = true;
        return { broken: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await collectCampFurnace(action, [4, 64, 23], 0), true);
});

test('RWFOUU: cut just enough headroom beside a trunk to walk up to the dropped furnace', async () => {
  const { collectCampFurnace } = await import('./expedition-home.mjs');
  const drop = { id: 364, item: { id: 'minecraft:furnace', count: 1 }, pos: [-88.02, 66, 58.83] };
  let cells = [-88, -87, -86].flatMap(x => [cell(x, 65, 58), cell(x, 65, 59), cell(x, 67, 59, 'oak_leaves')]);
  cells.push(cell(-87, 66, 58, 'oak_log'));
  let position = { x: -85.7, y: 66, z: 58.7 };
  const cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: position.x === -87.5 && position.z === 59.5 ? [drop.item] : [] };
      case 'get_entities': return { entities: [drop] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position };
      case 'get_blocks': return { cells };
      case 'break_block':
        cuts.push(args.pos);
        cells = cells.filter(c => String([c.x, c.y, c.z]) !== String(args.pos));
        return { broken: true };
      case 'go_to': {
        if (args.entityId === drop.id) {
          assert.equal(cuts.length, 0, 'do not turn back into the trunk midway around it');
          return { arrived: false, reason: 'blocked by minecraft:oak_log at -87,66,58 (feet)' };
        }
        const [x, y, z] = args.pos;
        assert.ok(!cells.some(c => c.x === x && c.z === z && c.y >= y));
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: Object.values(position) };
      }
      default: assert.fail(name);
    }
  };
  assert.equal(await collectCampFurnace(action, [-88, 66, 59], 0), true);
  assert.deepEqual(cuts, [[-86, 67, 59], [-87, 67, 59], [-88, 67, 59]]);
});

test('a furnace under leaves can be picked up from the gap beside a log (NEVmEH)', async () => {
  const { collectCampFurnace } = await import('./expedition-home.mjs');
  const drop = { id: 1574, item: { id: 'minecraft:furnace', count: 1 }, pos: [-66.96, 74, -73.64] };
  const cells = [-68, -67].flatMap(x => [cell(x, 73, -72), cell(x, 73, -73, 'dirt'),
    cell(x, 73, -74), cell(x, 75, -74, 'oak_leaves')]);
  cells.push(cell(-67, 74, -73, 'oak_log'));
  let position = { x: -66.997, y: 74, z: -71.7 };
  const steps = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: position.x === -67.5 && position.z === -72.5 ? [drop.item] : [] };
      case 'get_entities': return { entities: [drop] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, position };
      case 'get_blocks': return { cells };
      case 'go_to':
        if (args.entityId === drop.id) return { arrived: false, reason: 'blocked by minecraft:oak_log at -67,74,-73 (feet)' };
        steps.push(args.pos);
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: [position.x, y, position.z] };
      default: assert.fail(name);
    }
  };
  assert.equal(await collectCampFurnace(action, [-68, 74, -73], 0), true);
  assert.deepEqual(steps, [[-68, 74, -72], [-68, 74, -73]]);
});

test('a dropped furnace on a shelf is collected by taking the dry route around an obstructed climb', async () => {
  const { collectCampFurnace } = await import('./expedition-home.mjs');
  const furnace = { id: 3419, item: { id: 'minecraft:furnace', count: 1 }, pos: [2.2, 65, 0.35] };
  const terrain = [cell(0, 63, 0, 'dirt'), cell(0, 63, 1, 'dirt'), cell(1, 64, 0, 'dirt'),
    cell(1, 66, 0, 'oak_leaves'), cell(1, 64, 1, 'dirt'), cell(2, 64, 1, 'dirt'), cell(2, 64, 0, 'dirt')];
  let onApproach = false;
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: pickedUp ? [furnace.item] : [] };
      case 'get_entities': return { entities: [furnace] };
      case 'get_blocks': return { cells: terrain, stats: { unloadedChunks: 0 } };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 } };
      case 'go_to':
        if (args.pos) {
          assert.deepEqual(args.pos, [0, 64, 1]);
          onApproach = true;
          return { arrived: true, position: [0.5, 64, 1.5] };
        }
        assert.equal(args.entityId, furnace.id);
        if (!onApproach) return { arrived: false, reason: 'blocked by minecraft:dirt at 1,64,0 (feet)' };
        pickedUp = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.equal(await collectCampFurnace(action, [2, 65, 0], 0), true);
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

test('a rabbit-only forage earns a meal for the original Mushroom', async () => {
  const { dogMealCount, forageExpeditionMeal } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 10, distance: 2, pos: [0, 64, 2] };
  const rabbit = { id: 11, type: 'minecraft:rabbit', distance: 2, pos: [2.5, 64, 0.5] };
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
        return { entities: hunted ? [] : [rabbit] };
      case 'get_blocks': return { cells: Array.from({ length: 3 }, (_, index) => cell(index, 63, 0)) };
      case 'go_to':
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
          const food = x >= 34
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
    assert.equal(x, mode === 'closing' ? 34 : mode === 'stalled' ? 28 : 30, mode);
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
  const drop = { id: 32, item: { id: 'minecraft:mutton' }, distance: 2, pos: [8.5, 64, 0.5] };
  let sightings = 0;
  let attempts = 0;
  let moved = false;
  let struck = false;
  let collected = false;
  let x = 0.5;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: { x, y: 64, z: 0.5 }, crosshair: moved ? { id: sheep.id } : { type: 'block' } };
      case 'get_inventory': return { slots: collected ? [{ id: drop.item.id, count: 1 }] : [] };
      case 'get_entities':
        if (!args.type && args.radius === 32) sightings++;
        return { entities: args.type === 'item' ? (collected ? [] : [drop])
          : struck ? [] : [moved ? { ...sheep, pos: drop.pos } : sheep] };
      case 'get_blocks': return { cells: sightings < 2 ? [] : Array.from({ length: 9 }, (_, index) => cell(index, 63, 0)) };
      case 'go_to':
        if (args.entityId === sheep.id) {
          attempts++;
          assert.ok(attempts === 1 || moved, 'Do not retry unchanged blocked footing');
          return { arrived: moved };
        }
        assert.ok(args.pos);
        moved = true;
        x = args.pos[0] + 0.5;
        if (struck) collected = x === 8.5;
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

test('a wool scout climbs only as far as the hillside survey shows headroom', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [-159, 86, -421];
  const player = { inWorld: true, onGround: true, position: { x: -158.5, y: 86, z: -420.73 } };
  // Westward cross-section at z=-421 from yS6Y4E. The survey clipped the ridge at Y=90.
  const floor = [85, 86, 86, 87, 88, 89, 90, 90, 90, 90, 90];
  const cells = floor.map((y, i) => cell(-159 - i, y, -421, i < 6 ? 'grass_block' : i < 8 ? 'dirt' : 'stone'));
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells, origin: [-170, 82, -432], size: [23, 9, 23] };
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, [-163, 89, -421]);
    return { arrived: true, position: args.pos };
  };
  assert.ok(await stepOut(action, player, [start], undefined, 'grass'));
});

test('a wool scout takes a ground route past a canopy loop (PtRGDa)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [-387, 68, 14];
  const player = { inWorld: true, onGround: true, position: { x: -386.493, y: 68, z: 14.581 } };
  const cells = [
    ...Array.from({ length: 12 }, (_, index) => cell(-387, 67, 14 - index)),
    cell(-386, 68, 14, 'oak_leaves'), cell(-386, 69, 15, 'oak_leaves'),
    cell(-386, 69, 16, 'oak_leaves'), cell(-386, 68, 17, 'oak_leaves'),
    cell(-386, 67, 18), cell(-386, 67, 19, 'oak_leaves'),
    ...Array.from({ length: 5 }, (_, index) => cell(-386, 66, 20 + index)),
  ];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells, origin: [-398, 64, 3], size: [23, 9, 23] };
    if (name === 'observe') return player;
    if (name === 'look') return {};
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, [-387, 68, 4]);
    return { arrived: true, position: args.pos };
  };
  assert.ok(await stepOut(action, player, [[-387, 68, 10], start], undefined, 'grass'));
});

test('a surveyed route will not assume headroom above the captured volume', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const cells = [cell(0, 63, 0), cell(1, 64, 0)];
  const from = [0, 64, 0];
  const to = [1, 65, 0];
  const route = size => dryWaypoint(cells, from, [], to, 'surface', new Set(), undefined, [to], {
    longDryRoute: true,
    survey: { origin: [-1, 63, -1], size },
  });
  assert.equal(route([4, 3, 4]), null);
  assert.deepEqual(route([4, 4, 4]), to);
});

test('regrouping routes to feeding range when a nearby lower dog tile is isolated', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', pos: [0.5, 64, 3.5], health: 9 };
  const floor = [
    cell(0, 69, 0), cell(0, 69, 1), cell(0, 63, 3),
    ...Array.from({ length: 12 }, (_, x) => cell(x + 1, 69, 0)),
    ...Array.from({ length: 7 }, (_, z) => cell(12, 67 - Math.min(4, z), z + 1)),
    ...Array.from({ length: 12 }, (_, x) => cell(x, 63, 7)),
  ];
  let owner = [0, 70, 0];
  let shortAttempts = 0;
  const route = [];
  const action = async (name, args) => {
    const [x, y, z] = owner;
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 17, timeOfDay: 2000, dimension: 'minecraft:overworld',
          position: { x: x + 0.5, y, z: z + 0.5 }, threats: [] };
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [{ ...dog, distance: Math.hypot(x, y - 64, z - 3) }] };
      case 'get_blocks':
        return { cells: floor.filter(({ x, y, z }) => [x, y, z].every((value, axis) =>
          Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))) };
      case 'go_to':
        if (args.maxTicks !== 52 && shortAttempts++ < 8) {
          owner = [0, 70, z === 0 ? 1 : 0];
          return { arrived: true, position: owner };
        }
        assert.equal(args.maxTicks, 52, 'Reach the lower stance by the connected dry route');
        owner = args.pos;
        route.push(owner);
        return { arrived: true, position: owner };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const together = await regroupExpeditionCompanion(action, dog.uuid, dog.pos);
  assert.ok(route[0][0] > 0);
  assert.ok(together.distance <= 6 && Math.abs(owner[1] - dog.pos[1]) <= 3);
  assert.notDeepEqual(owner, dog.pos.map(Math.floor));
});

test('regrouping revisits the dry descent when the dog climbs onto a reachable ledge', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const lower = [463.77, 85, 37.95];
  const upper = [463.49, 87, 34.52];
  const beside = [464, 87, 33];
  const grass = [34, 35, 36, 37, 38].flatMap(z => [463, 464, 465].map(x => cell(x, 88, z, 'grass_block')));
  const floor = [...grass, cell(463, 84, 37, 'jungle_leaves'), cell(463, 85, 37, 'vine'),
    cell(463, 86, 34, 'jungle_leaves'), cell(464, 86, 33, 'jungle_leaves')];
  let owner = [463, 89, 35];
  let dogPosition = lower;
  const wideSurveys = [];
  const walks = [];
  const action = async (name, args) => {
    const [x, y, z] = owner;
    if (name === 'observe') {
      return { inWorld: true, onGround: true, health: 20, timeOfDay: 7000,
        dimension: 'minecraft:overworld', position: { x: x + 0.5, y, z: z + 0.5 }, threats: [] };
    }
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') {
      return { entities: [{ uuid: 'original', health: 12, pos: dogPosition,
        distance: Math.hypot(x + 0.5 - dogPosition[0], y - dogPosition[1], z + 0.5 - dogPosition[2]) }] };
    }
    if (name === 'get_blocks') {
      if (args.size[0] >= 37) {
        wideSurveys.push(dogPosition);
        dogPosition = upper;
      }
      return { cells: floor, stats: { unloadedChunks: 0 } };
    }
    if (name === 'go_to') {
      if (args.maxTicks === 52) {
        owner = args.pos;
        walks.push(owner);
        return { arrived: true, position: owner };
      }
      return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped' };
    }
    if (name === 'break_block' || name === 'look' || name === 'can_reach') return {};
    assert.fail(`Unexpected action: ${name}`);
  };

  const found = await regroupExpeditionCompanion(action, 'original', lower, [], { confirmWalkable: true });
  assert.deepEqual(wideSurveys, [lower, upper]);
  assert.deepEqual(walks, [[464, 89, 35], [464, 89, 34], beside]);
  assert.ok(found.distance < 2.5);
});

test('l8SjeI: regroup walks into shelter release range after the pond retreat', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', pos: [13.68, 87, 16.65], health: 12, sitting: false, sleeping: false };
  const bank = Array.from({ length: 8 }, (_, x) => Array.from({ length: 12 }, (_, z) =>
    cell(x + 9, 86, z + 11, 'grass_block'))).flat();
  let owner = [10.4423, 87, 19.5615];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay: 1673,
        dimension: 'minecraft:overworld', position: { x: owner[0], y: owner[1], z: owner[2] } };
      case 'get_entities':
        return { entities: [{ ...dog, distance: Math.hypot(...dog.pos.map((v, i) => v - owner[i])) }] };
      case 'get_inventory': return { slots: [] };
      case 'get_blocks': return { cells: bank, stats: { unloadedChunks: 0 } };
      case 'go_to':
        owner = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
        return { arrived: true, position: owner };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const nearby = await regroupExpeditionCompanion(action, dog.uuid, dog.pos, [], { confirmWalkable: true });
  assert.ok(nearby.distance > 4 && nearby.distance < 4.5, `Ordinary regroup stopped at ${nearby.distance}`);
  const reunited = await regroupExpeditionCompanion(action, dog.uuid, dog.pos, [],
    { confirmWalkable: true, reachRetreatedDog: true });
  assert.ok(reunited.distance <= 1.8, `Stopped ${reunited.distance.toFixed(2)} blocks from sheltered Mushroom`);
});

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

test('a wounded player retreats from a close zombie before digging cover from a distant skeleton', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', pos: [-10.5, 64, 0.5], health: 12 };
  const zombie = { id: 12, type: 'minecraft:zombie', pos: [3, 64, 0.5], distance: 2.5, hostile: true };
  const skeleton = { id: 13, type: 'minecraft:skeleton', distance: 14 };
  for (const escapeIsOpen of [false, true]) {
    let x = 0.5;
    let retreats = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 5, position: { x, y: 64, z: 0.5 }, threats: [zombie, skeleton] };
        case 'get_entities': return { entities: args.radius === 128 ? [{ ...dog, distance: Math.abs(dog.pos[0] - x) }] : [zombie] };
        case 'get_blocks':
          assert.notDeepEqual(args.size, [9, 11, 9], 'Do not start a dugout under a close melee threat');
          return { cells: Array.from({ length: escapeIsOpen ? 9 : 1 }, (_, i) => cell(-i, 63, 0, 'grass_block')) };
        case 'set_reflexes': return { interruptOnDamage: true };
        case 'go_to':
          assert.ok(args.pos[0] < 0, 'Retreat must increase distance from the pursuing zombie');
          assert.ok(args.maxTicks <= 40);
          x = args.pos[0] + 0.5;
          retreats++;
          return { arrived: true, position: [x, 64, 0.5] };
        default: assert.fail(`Unexpected action: ${name}`);
      }
    };
    if (escapeIsOpen) {
      assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
    } else {
      await assert.rejects(regroupExpeditionCompanion(action, dog.uuid, dog.pos), /unsafe during regrouping/);
    }
    assert.equal(retreats, Number(escapeIsOpen));
  }
});

test('pqTWS3: step off the leaf edge onto a dropped log without cutting its support', async () => {
  const { clearPickupLeaves } = await import('./expedition-home.mjs');
  const drop = { pos: [1.13, 168, -2.62] };
  for (const hazard of ['none', 'water', 'deeper', 'unloaded', 'blocked']) {
    const cells = [cell(0, 168, -3, 'spruce_leaves'), cell(1, hazard === 'deeper' ? 166 : 167, -3, 'spruce_log')];
    if (hazard === 'water') cells.push(cell(1, 168, -2, 'water'));
    if (hazard === 'blocked') {
      for (const [x, z] of [[0, -3], [2, -3], [1, -2], [1, -4]]) cells.push(cell(x, 169, z, 'stone'));
    }
    let stepped = false;
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells, stats: { unloadedChunks: Number(hazard === 'unloaded') } };
      if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
        position: stepped ? { x: 1.5, y: 168, z: -2.5 } : { x: 1.11, y: 169, z: -2.6 } };
      assert.equal(name, 'go_to');
      assert.deepEqual(args.pos, [1, 168, -3]);
      assert.ok(args.stopDistance <= 0.2);
      stepped = true;
      return { arrived: true };
    };
    const result = { arrived: true, position: [1.11, 169, -2.6] };
    assert.equal(await clearPickupLeaves(action, result, new Set(), drop), hazard === 'none', hazard);
    assert.equal(stepped, hazard === 'none');
  }
});

for (const [gap, reason] of [
  ['no block ahead', 'stuck 2 blocks away: no block directly ahead'],
  ['DQItq6 deep drop', 'drop of more than 3 blocks ahead, stopped'],
]) test(`log pickup checks a dry side route after a gap warning (${gap})`, async () => {
  const { collectDroppedLog } = await import('./expedition-home.mjs');
  const log = { id: 324, pos: [2.5, 64, 0.5], item: { id: 'minecraft:spruce_log' } };
  for (const dryAlternative of [true, false]) {
    let lateral = false;
    let pickups = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe':
          return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 } };
        case 'get_entities':
          return { entities: [log] };
        case 'get_blocks':
          return { cells: [cell(0, 63, 0), cell(0, 63, 1, dryAlternative ? 'grass_block' : 'water')] };
        case 'go_to':
          if (args.entityId === log.id) {
            if (lateral) {
              pickups++;
              return { arrived: true };
            }
            return { arrived: false, reason, position: [0.5, 64, 0.5] };
          }
          assert.deepEqual(args.pos, [0, 64, 1]);
          lateral = true;
          return { arrived: true, position: [0.5, 64, 1.5] };
        default:
          assert.fail(`Unexpected action: ${name}`);
      }
    };
    await collectDroppedLog(action, log);
    assert.equal(pickups, Number(dryAlternative));
  }
});

test('FHQbjm: leave the tree before starting another log when a pursuer catches up', () => checkInterruptedHarvest(1));
test('WCnzwB: leave a blocked tree before cutting through more leaves when a pursuer catches up', () => checkInterruptedHarvest(2));

async function checkInterruptedHarvest(dangerAt) {
  const { chopStarterTrunk } = await import('./expedition-home.mjs');
  const logs = [[-312, 68, -350], [-312, 69, -350]];
  const leaves = [-313, 69, -348];
  const mob = { id: 159, type: 'minecraft:pillager', distance: 7.6, lineOfSight: true };
  const attempted = [];
  const walks = [];
  const action = async (name, args) => {
    if (name === 'break_block') {
      attempted.push(args.pos);
      return attempted.length === 2 ? { status: 'blocked', blockedAt: leaves } : { broken: true };
    }
    if (name === 'observe') return { inWorld: true, onGround: true, health: 10.33,
      position: { x: -314.5, y: 68, z: -346.5 }, threats: attempted.length >= dangerAt ? [mob] : [] };
    if (name === 'get_entities') return { entities: [{ ...mob, hostile: true, pos: [-322.1, 68, -346.5] }] };
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells: args.size[0] === 1
      ? [cell(...leaves, 'spruce_leaves')] : Array.from({ length: 9 }, (_, i) => cell(-315 + i, 67, -347)) };
    if (name === 'go_to') {
      walks.push(args.pos);
      return { arrived: true, position: [args.pos[0] + 0.5, 68, -346.5] };
    }
    assert.fail(name);
  };
  const harvested = await chopStarterTrunk(action, logs, [], new Set());
  assert.deepEqual(attempted, logs.slice(0, dangerAt));
  assert.ok(walks[0]?.[0] > -315);
  assert.equal(harvested, false);
}

test('a hit while chopping starter wood abandons the trunk and retreats from the distant attacker', async () => {
  const { chopStarterTrunk } = await import('./expedition-home.mjs');
  const pillager = { id: 17, type: 'minecraft:pillager', pos: [13.5, 64, 0.5], distance: 13, hostile: true };
  const logs = [[2, 64, 0], [2, 65, 0], [2, 66, 0]];
  const attempted = [];
  let retreated = false;
  const action = async (name, args) => {
    switch (name) {
      case 'break_block':
        attempted.push(args.pos);
        return { broken: attempted.length === 1, reason: 'interrupted: took damage from unknown (health 16.0)' };
      case 'observe':
        return { inWorld: true, onGround: true, health: 16, position: { x: 0.5, y: 64, z: 0.5 }, threats: [pillager] };
      case 'get_entities': return { entities: [pillager] };
      case 'get_blocks': return { cells: Array.from({ length: 9 }, (_, i) => cell(-i, 63, 0)) };
      case 'go_to':
        assert.ok(args.pos[0] < 0);
        retreated = true;
        return { arrived: true, position: [args.pos[0] + 0.5, 64, 0.5] };
      default: assert.fail(name);
    }
  };
  assert.equal(await chopStarterTrunk(action, logs, [], new Set()), false);
  assert.deepEqual(attempted, logs.slice(0, 2));
  assert.ok(retreated);
});

test('NBlC7w: a healthy unshielded scout retreats from a visible skeleton before the first hit', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const skeleton = { id: 2946, type: 'minecraft:skeleton', distance: 9.42, hostile: true,
    pos: [-234.5, 88, -282.83] };
  const threat = { id: skeleton.id, type: skeleton.type, distance: 9.6, lineOfSight: true };
  const player = { inWorld: true, onGround: true, health: 20, dimension: 'minecraft:overworld',
    position: { x: -235.3, y: 87, z: -273.5 }, threats: [threat] };
  // The survey shows grass under a stone overhang on the dry route south.
  const terrain = [-274, -273, -272].flatMap(z => [
    cell(-236, 86, z, 'grass_block'), cell(-236, z === -272 ? 89 : 90, z, 'stone'),
  ]);
  const walks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [skeleton] };
      case 'get_blocks': return { cells: terrain };
      case 'set_reflexes': case 'look': return {};
      case 'observe': return player;
      case 'go_to':
        walks.push(args.pos);
        return { arrived: true, position: [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5] };
      default: assert.fail(name);
    }
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.deepEqual(walks, [[-236, 87, -272]]);
  assert.equal(await retreatFromNearbyMob(action, {
    ...player, threats: [{ ...threat, lineOfSight: false }],
  }, [], new Set()), false);
  assert.equal(await retreatFromNearbyMob(action, {
    ...player, offhand: { id: 'minecraft:shield' },
  }, [], new Set()), false);
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set(), 7, 16, 7), false);
});

test('a skeleton hit during a short retreat forces a new observation before scouting', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const skeleton = { id: 5843, type: 'minecraft:skeleton', hostile: true, distance: 3.5, pos: [163.7, 87, 49.3] };
  const player = { position: { x: 160.5, y: 86, z: 48.4 }, health: 16, onGround: true, threats: [skeleton] };
  const floor = Array.from({ length: 9 }, (_, step) => cell(160 - step, 85, 48));
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [skeleton] };
    if (name === 'get_blocks') return { cells: floor };
    if (name === 'go_to') {
      assert.ok(args.pos[0] < 160);
      return { arrived: false, position: [160.41, 86, 48.7],
        reason: 'interrupted: took damage from minecraft:skeleton #5843 (health 12.0)' };
    }
    assert.fail(name);
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
});

test('DS6o5F: eat a spare meal in cover before the next hit stops the wool search', async () => {
  const { canPauseForHealingMeal, spareExpeditionMeal } = await import('./expedition-home.mjs');
  const pillager = { type: 'minecraft:pillager', distance: 14.4, lineOfSight: false };
  const player = { inWorld: true, onGround: true, health: 17, maxHealth: 20, food: 17, threats: [pillager] };
  const meal = count => spareExpeditionMeal({ slots: [{ id: 'minecraft:mutton', count, slot: 4 }] });
  assert.equal(canPauseForHealingMeal(player), true);
  assert.equal(meal(4), 'minecraft:mutton');
  assert.equal(meal(1), undefined, 'keep the last meal for Mushroom');
  assert.equal(canPauseForHealingMeal({ ...player, threats: [{ ...pillager, lineOfSight: true }] }), false);
  assert.equal(canPauseForHealingMeal({ ...player, food: 18 }), false);
  assert.equal(canPauseForHealingMeal({ ...player, health: 20 }), false);
});

test('Qnvjhi: a wounded scout waits until the skeleton loses its shot to eat', async () => {
  const { canPauseForHealingMeal } = await import('./expedition-home.mjs');
  const skeleton = { id: 3092, type: 'minecraft:skeleton', distance: 9.2, lineOfSight: true };
  const player = { inWorld: true, onGround: true, health: 14, food: 16, threats: [skeleton] };

  assert.equal(canPauseForHealingMeal(player), false, 'Keep retreating with an archer in range');
  assert.equal(canPauseForHealingMeal({ ...player, threats: [{ ...skeleton, lineOfSight: false }] }), true);
  assert.equal(canPauseForHealingMeal({ ...player, threats: [{ ...skeleton, distance: 16.1 }] }), true);
  assert.equal(canPauseForHealingMeal({ ...player, threats: [{ type: 'minecraft:zombie', distance: 6 }] }), false);
});

test('Ird359: a wounded scout keeps retreating from an Overworld Enderman before eating', async () => {
  const { canPauseForHealingMeal } = await import('./expedition-home.mjs');
  const enderman = { id: 3893, type: 'minecraft:enderman', distance: 6.6, lineOfSight: true };
  const player = { inWorld: true, onGround: true, health: 6, food: 17, dimension: 'minecraft:overworld',
    threats: [enderman] };

  assert.equal(canPauseForHealingMeal(player), false);
  assert.equal(canPauseForHealingMeal({ ...player, threats: [{ ...enderman, distance: 16.1 }] }), true);
  assert.equal(canPauseForHealingMeal({ ...player, dimension: 'minecraft:the_end' }), true);
});

test('IKQBsu: a wounded scout can break sight before sprinting past a safe dugout', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const enemy = { id: 165, type: 'minecraft:pillager', pos: [4.5, 88, -201.28],
    distance: 15, hostile: true, lineOfSight: true };
  const player = { inWorld: true, onGround: true, health: 14, food: 13, timeOfDay: 2509,
    position: { x: 4.5, y: 86, z: -215.55 }, threats: [enemy] };
  const ground = [];
  for (let x = 0; x <= 8; x++) {
    for (let z = -220; z <= -212; z++) {
      for (let y = 82; y <= 85; y++) ground.push(cell(x, y, z, y === 85 ? 'grass_block' : 'dirt'));
    }
  }
  const lid = { id: 'minecraft:dark_oak_planks', count: 5, slot: 1 };
  let slots = [lid];
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [enemy] };
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'get_inventory') return { slots };
    if (name === 'set_reflexes') return {};
    if (name === 'observe') return player;
    if (name === 'look') {
      assert.deepEqual(args.at, [4, 85, -216]);
      throw new Error('dig at the last sheltered crossing');
    }
    assert.equal(name, 'go_to');
    throw new Error('keep running');
  };
  const retreat = () => retreatFromNearbyMob(action, player, [], new Set());
  await assert.rejects(retreat(), /dig at the last sheltered crossing/);
  slots = [];
  await assert.rejects(retreat(), /keep running/);
  slots = [lid];
  enemy.distance = 4;
  enemy.pos = [4.5, 86, -211.5];
  await assert.rejects(retreat(), /keep running/);
});

test('6nmOeJ: a wounded scout takes cover when a visible archer pins the retreat', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const { dryStepKey } = await import('./expedition-navigation.mjs');
  const here = [-40, 90, 121];
  const skeleton = { id: 684, type: 'minecraft:skeleton', distance: 9.5, hostile: true,
    lineOfSight: true, pos: [-35.94, 89, 112.68] };
  const player = { inWorld: true, onGround: true, health: 9, position: { x: -39.5, y: 90, z: 121.5 },
    dimension: 'minecraft:overworld', threats: [skeleton] };
  const terrain = [];
  for (let x = -44; x <= -36; x++) {
    for (let y = 86; y < 90; y++) {
      for (let z = 117; z <= 125; z++) terrain.push(cell(x, y, z, 'snow_block'));
    }
  }
  const rejected = new Set(terrain.filter(({ y }) => y === 89).map(({ x, z }) => dryStepKey(here, [x, 90, z])));
  const digging = new Error('Started digging solid cover');
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: [skeleton] };
    if (name === 'get_blocks') return { cells: terrain };
    if (name === 'observe') return player;
    if (name === 'set_reflexes') return {};
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:spruce_planks', count: 4, slot: 1 }] };
    if (name === 'look') {
      assert.deepEqual(args.at, [-40, 89, 121]);
      throw digging;
    }
    assert.fail(`Unexpected action before taking cover: ${name}`);
  };

  await assert.rejects(retreatFromNearbyMob(action, player, [], rejected), error => error === digging);
});

test('a close hostile retreat gets its escape step before the companion tether', async () => {
  const { createCompanionTether } = await import('./expedition-companion-tether.mjs');
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const zombie = { id: 695, type: 'minecraft:zombie', hostile: true, distance: 3.3,
    pos: [-1458.09, 63, -577.21] };
  const dog = { uuid: 'original', health: 12, sitting: false, sleeping: false, distance: 17.29,
    pos: [-1470.56, 64, -584.45] };
  const player = { inWorld: true, onGround: true, health: 17, gameTime: 1973, dimension: 'minecraft:overworld',
    position: { x: -1456.50, y: 63, z: -574.36 }, threats: [zombie] };
  const floor = Array.from({ length: 17 }, (_, x) =>
    Array.from({ length: 17 }, (_, z) => cell(-1465 + x, 62, -583 + z, 'sand'))).flat();
  const moved = [];
  const direct = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: args.type === 'mushroom_yorkie:mushroom_yorkie' ? [dog] : [zombie] };
      case 'get_blocks': return { cells: floor, stats: { unloadedChunks: 0 } };
      case 'observe': return player;
      case 'set_reflexes': case 'look': case 'stop': return {};
      case 'go_to': {
        const [x, y, z] = args.pos;
        moved.push(args.pos);
        return { arrived: true, position: [x + 0.5, y, z + 0.5] };
      }
      default: assert.fail(name);
    }
  };
  const tether = createCompanionTether(direct, async () => assert.fail('Regrouping interrupted a retreat'), () => {});
  const action = async (name, args) => {
    if (name === 'go_to') await tether.beforeTravel(player, dog.uuid, args.pos);
    return direct(name, args);
  };
  action.evade = direct;

  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.equal(moved.length, 1);
  const [x, , z] = moved[0];
  assert.ok(Math.hypot(x + 0.5 - zombie.pos[0], z + 0.5 - zombie.pos[2]) > zombie.distance);
});

test('a wounded player keeps the retreat active through a pillager hit and restores the interrupt', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  const pillager = { id: 2194, type: 'minecraft:pillager', pos: [11.5, 64, 0.5], distance: 11, hostile: true };
  const player = { position: { x: 0.5, y: 64, z: 0.5 }, health: 9, threats: [pillager] };
  const changes = [];
  let interrupt = true;
  let escape;
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities': return { entities: [pillager] };
      case 'get_blocks': return { cells: Array.from({ length: 9 }, (_, i) => cell(-i, 63, 0)) };
      case 'set_reflexes':
        if (args) {
          interrupt = args.interruptOnDamage;
          changes.push(interrupt);
        }
        return { interruptOnDamage: interrupt };
      case 'go_to':
        if (interrupt) return { arrived: false, position: [0.5, 64, 0.5], reason: 'interrupted: took damage from minecraft:pillager' };
        assert.ok(args.pos[0] < 0 && args.maxTicks <= 40);
        escape = args.pos;
        return { arrived: true, position: [args.pos[0] + 0.5, 64, 0.5] };
      default: assert.fail(name);
    }
  };
  assert.ok(await retreatFromNearbyMob(action, player, [], new Set()));
  assert.ok(escape);
  assert.deepEqual(changes, [false, true]);
});

test('a critically injured player can retreat from a zombie 13 blocks away before regrouping', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', pos: [-10.5, 74, 0.5], health: 11.5 };
  const zombie = { id: 5751, type: 'minecraft:zombie', pos: [13.9, 74, 0.5], distance: 13.4, hostile: true };
  let x = 0.5;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 4, position: { x, y: 74, z: 0.5 }, threats: [zombie] };
      case 'get_entities': return { entities: args.radius === 128 ? [{ ...dog, distance: Math.abs(dog.pos[0] - x) }] : [zombie] };
      case 'get_blocks': return { cells: Array.from({ length: 9 }, (_, i) => cell(-i, 73, 0, 'grass_block')) };
      case 'go_to':
        assert.ok(args.pos[0] < 0);
        x = args.pos[0] + 0.5;
        return { arrived: true, position: [x, 74, 0.5] };
      default: assert.fail(name);
    }
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
  assert.ok(x < 0);
});

test('a regroup climb can cut dry headroom instead of taking the same staircase down', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', pos: [2.5, 65, 0.5], health: 12, distance: 4.5 };
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const walls = [cell(0, 63, 0, 'stone'), cell(1, 62, 0, 'stone'), cell(1, 63, 0, 'stone')];
  const broken = [];
  let aim;
  let stoodOnStep = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: stoodOnStep ? { x: 1.5, y: 62, z: 0.5 } : { x: 0.5, y: 61, z: 0.5 },
        crosshair: aim && { pos: aim, block: 'minecraft:stone' } };
      case 'get_entities': return { entities: [dog] };
      case 'get_inventory': return { mainHand: pick, slots: [pick] };
      case 'get_blocks': return { cells: [cell(0, 60, 0, 'stone'), cell(-1, 59, 0, 'stone'),
        cell(1, 61, 0, 'stone'), ...walls] };
      case 'look': aim = args.at; return {};
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, [1, 62, 0]);
        stoodOnStep = true;
        return { arrived: true, position: [1.5, 62, 0.5] };
      default: assert.fail(name);
    }
  };
  assert.equal(await regroupExpeditionCompanion(action, dog.uuid, dog.pos), dog);
  assert.deepEqual(broken, [[0, 63, 0], [1, 63, 0], [1, 62, 0]]);
});

test('regrouping cuts an ascent when flat steps keep circling below Mushroom', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', pos: [0.5, 65, 0.5], health: 12, distance: 4.5 };
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const floor = [cell(0, 60, 0, 'stone'), cell(0, 60, -1, 'stone')];
  const wall = [cell(1, 61, 0, 'stone'), cell(1, 62, 0, 'stone'), cell(1, 63, 0, 'stone')];
  const broken = [];
  let stance = [0, 61, 0];
  let flatMoves = 0;
  let aim;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: { x: stance[0] + 0.5, y: stance[1], z: stance[2] + 0.5 },
        crosshair: aim && { pos: aim, block: 'minecraft:stone' } };
      case 'get_entities': return { entities: [dog] };
      case 'get_inventory': return { mainHand: pick, slots: [pick] };
      case 'get_blocks': return { cells: [...floor, ...wall.filter(({ x, y, z }) =>
        !broken.some(pos => String(pos) === String([x, y, z])))] };
      case 'look': aim = args.at; return {};
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'go_to':
        if (args.pos[1] === 61) flatMoves++;
        stance = args.pos;
        return { arrived: true, position: [stance[0] + 0.5, stance[1], stance[2] + 0.5] };
      default: assert.fail(name);
    }
  };
  assert.equal(await regroupExpeditionCompanion(action, dog.uuid, dog.pos), dog);
  assert.ok(flatMoves >= 7 && flatMoves < 15);
  assert.deepEqual(broken, [[1, 63, 0], [1, 62, 0]]);
});

test('regrouping can take a long dry ascent that initially leads away from Mushroom', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 12, pos: [18.5, 65, 0.5] };
  const route = [
    ...Array.from({ length: 7 }, (_, x) => [-x, 57, 0]),
    ...Array.from({ length: 13 }, (_, z) => [-6, Math.min(65, 58 + z), -z - 1]),
    ...Array.from({ length: 24 }, (_, x) => [x - 5, 65, -13]),
    ...Array.from({ length: 13 }, (_, z) => [18, 65, z - 12]),
  ];
  // The near bank leads directly toward Mushroom, but there is no climb at its end.
  const shelves = Array.from({ length: 8 }, (_, x) => [x + 1, 57, 0]);
  const cells = [...route, ...shelves].map(([x, y, z]) => cell(x, y - 1, z, 'stone'));
  let position = [0.5, 57, 0.5];
  let wideSurveys = 0;
  const walked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, timeOfDay: 2000,
          position: { x: position[0], y: position[1], z: position[2] } };
      case 'get_entities':
        return { entities: [{ ...dog, distance: Math.hypot(...dog.pos.map((value, axis) => value - position[axis])) }] };
      case 'get_blocks':
        if (args.size[0] > 23) wideSurveys++;
        return { cells: cells.filter(c => ['x', 'y', 'z'].every((axis, i) =>
          Math.abs(c[axis] - args.center[i]) <= Math.floor(args.size[i] / 2))), stats: { unloadedChunks: 0 } };
      case 'go_to':
        assert.ok(route.some(tile => String(tile) === String(args.pos)), 'The near bank cannot reach Mushroom');
        if (position[1] !== args.pos[1]) {
          assert.equal(Math.abs(args.pos[0] - Math.floor(position[0])) + Math.abs(args.pos[2] - Math.floor(position[2])), 1);
        }
        walked.push(args.pos);
        position = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
        return { arrived: true, position };
      default:
        assert.fail(name);
    }
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
  assert.ok(walked[0][0] < 0);
  assert.equal(wideSurveys, 1);
});

test('regrouping steps down through a tree to solid ground near Mushroom', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 8, pos: [4.5, 65, 0.5] };
  const cells = [cell(0, 69, 0, 'oak_leaves'), cell(1, 68, 0, 'oak_leaves'),
    cell(2, 67, 0, 'dirt'), cell(3, 66, 0, 'dirt'), cell(4, 64, 0)];
  let position = [0.5, 70, 0.5];
  const walked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 18, timeOfDay: 18_250, dimension: 'minecraft:overworld',
          position: { x: position[0], y: position[1], z: position[2] } };
      case 'get_entities':
        return { entities: [{ ...dog, distance: Math.hypot(...dog.pos.map((value, axis) => value - position[axis])) }] };
      case 'get_blocks':
        return { cells };
      case 'go_to':
        walked.push(args.pos);
        position = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
        return { arrived: true, position };
      default:
        assert.fail(name);
    }
  };
  assert.equal((await regroupExpeditionCompanion(action, dog.uuid, dog.pos)).uuid, dog.uuid);
  assert.deepEqual(walked, [[2, 68, 0]]);
});

test('nzpBpz: open stairs to Mushroom and leave a way back up instead of pacing on his roof', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const dog = [456, 79, 851];
  const cells = [cell(457, 80, 852), cell(456, 80, 852), cell(457, 80, 851), cell(456, 80, 851),
    cell(457, 79, 851, 'oak_leaves'), cell(456, 78, 851, 'oak_leaves')];
  let position = { x: 457.501, y: 81, z: 852.593 };
  let aim;
  const walks = [];
  const action = async (name, args) => {
    if (name === 'observe') return { position, inWorld: true, onGround: true, health: 20,
      crosshair: aim && { pos: aim, block: 'minecraft:grass_block' } };
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'look') { aim = args.at; return; }
    if (name === 'break_block') {
      const index = cells.findIndex(({ x, y, z }) => String([x, y, z]) === String(args.pos));
      assert.equal(cells[index]?.b, 'minecraft:grass_block');
      cells.splice(index, 1);
      return { broken: true };
    }
    if (name === 'go_to') {
      walks.push(args.pos);
      const [x, y, z] = args.pos;
      position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true };
    }
    assert.fail(name);
  };
  assert.ok(await recoverWalkRoute(action, dog, [], new Set(), 'elevation'));
  assert.deepEqual(walks, [[457, 80, 851], dog]);
  assert.ok(dryWaypoint(cells, dog, [], undefined, 'grass', undefined, undefined, [[457, 81, 852]]));
});

test('the tether descends past the rim before releasing Mushroom on a walkable route', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 12, pos: [3.5, 76, 0.5] };
  const cells = [cell(0, 78, 0), cell(1, 76, 0), cell(2, 74, 0), cell(3, 75, 0)];
  let position = [0.5, 79, 0.5];
  const walked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, timeOfDay: 1_000, dimension: 'minecraft:overworld',
          position: { x: position[0], y: position[1], z: position[2] } };
      case 'get_entities':
        return { entities: [{ ...dog, distance: Math.hypot(...dog.pos.map((value, axis) => value - position[axis])) }] };
      case 'get_blocks':
        return { cells, stats: { unloadedChunks: 0 } };
      case 'get_inventory':
        return { slots: [] };
      case 'go_to':
        walked.push(args.pos);
        position = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
        return { arrived: true, position };
      default:
        assert.fail(name);
    }
  };
  const reunited = await regroupExpeditionCompanion(action, dog.uuid, dog.pos, [], { confirmWalkable: true });
  assert.equal(reunited.uuid, dog.uuid);
  assert.deepEqual(walked, [[1, 77, 0], [2, 75, 0]]);
});

test('regrouping reaches Mushroom below a surveyed three-block canopy landing', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 12, pos: [113.51, 76, 259.49] };
  const cells = [
    ...[113, 114, 115, 116].flatMap(x => [258, 259].map(z => cell(x, 79, z))),
    ...[[116, 76, 257], [116, 74, 258], [115, 74, 258], [114, 75, 258],
      [115, 75, 259], [114, 75, 259], [113, 75, 259]].map(pos => cell(...pos, 'birch_leaves')),
  ];
  let position = [113.7005, 80, 259.2454];
  const walked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, timeOfDay: 1_000, dimension: 'minecraft:overworld',
          position: { x: position[0], y: position[1], z: position[2] } };
      case 'get_entities':
        return { entities: [{ ...dog, distance: Math.hypot(...dog.pos.map((value, axis) => value - position[axis])) }] };
      case 'get_blocks':
        return { cells, stats: { unloadedChunks: 0 } };
      case 'get_inventory':
        return { slots: [] };
      case 'go_to': {
        walked.push(args.pos);
        const [x, y, z] = args.pos;
        if (!cells.some(block => block.x === x && block.y === y - 1 && block.z === z)) {
          return { arrived: false, position, reason: 'drop of more than 3 blocks ahead, stopped' };
        }
        position = [x + 0.5, y, z + 0.5];
        return { arrived: true, position };
      }
      default:
        assert.fail(name);
    }
  };
  const reunited = await regroupExpeditionCompanion(action, dog.uuid, dog.pos, [], { confirmWalkable: true });
  assert.equal(reunited.uuid, dog.uuid);
  assert.deepEqual(walked.find(([, y]) => y < 80), [116, 77, 257]);
  assert.ok(reunited.distance <= 2.5);
});

test('5Yvguq: use the solid clay as the next stair instead of trying to place a floor inside it', async () => {
  const { tunnelTowardCompanion } = await import('./expedition-home.mjs');
  const events = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, threats: [],
        position: { x: -2373.44, y: 28, z: 258.58 } };
      case 'get_blocks': return { cells: [cell(-2374, 27, 258, 'stone'), cell(-2374, 30, 258, 'diorite'),
        ...[27, 28, 29, 30].map(y => cell(-2374, y, 257, 'clay'))] };
      case 'get_inventory': return { slots: [{ id: 'minecraft:cobblestone', slot: 0, count: 16 }] };
      case 'select_slot': return { mainHand: { id: 'minecraft:cobblestone' } };
      case 'place_block': events.push(['place', args.pos]); return { error: 'cell is occupied by minecraft:clay' };
      case 'break_block': events.push(['cut', args.pos]); return { broken: true };
      case 'go_to': events.push(['walk', args.pos]); return { arrived: true };
      default: assert.fail(name);
    }
  };
  await tunnelTowardCompanion(action, async () => ({ pos: [-2360, 29, 242], distance: 21 }), 1);
  assert.deepEqual(events, [
    ['cut', [-2374, 29, 257]], ['cut', [-2374, 30, 257]], ['cut', [-2374, 30, 258]],
    ['walk', [-2374, 29, 257]],
  ]);
});

test('xnVD5m: clear the ceiling before jumping onto a block placed underfoot', async () => {
  const { tunnelTowardCompanion } = await import('./expedition-home.mjs');
  const feet = [364, -31, -2217], ceiling = [364, -29, -2217], goal = [364, -28, -2216];
  for (const mode of ['brick', 'clear', 'lava', 'gravel', 'refused']) {
    const cells = [cell(364, -32, -2217, 'spawner')];
    if (mode !== 'clear') cells.push(cell(...ceiling, 'infested_stone_bricks'));
    if (mode === 'lava' || mode === 'gravel') cells.push(cell(364, -28, -2217, mode));
    const slots = [{ slot: 0, id: 'minecraft:iron_pickaxe', count: 1 },
      { slot: 1, id: 'minecraft:cobblestone', count: 4 }];
    let held;
    const events = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20,
          position: { x: 364.5, y: -31, z: -2216.5 } };
        case 'get_blocks': return { cells };
        case 'get_entities': return { entities: [] };
        case 'get_inventory': return { slots };
        case 'select_slot': return { mainHand: slots[held = args.slot] };
        case 'break_block':
          events.push(['cut', held, args.pos]);
          return { broken: mode !== 'refused' };
        case 'place_block':
          events.push(['lay', held, args.pos]);
          return { placed: true, blockAtPos: slots[held].id };
        case 'go_to': events.push(['walk', args.pos]); return { arrived: true };
        default: assert.fail(name);
      }
    };
    await tunnelTowardCompanion(action, async () => ({ pos: goal, distance: 3.2 }), 1);
    const expected = [];
    if (mode === 'brick' || mode === 'refused') expected.push(['cut', 0, ceiling]);
    if (mode === 'brick' || mode === 'clear') expected.push(['lay', 1, feet], ['walk', [364, -30, -2217]]);
    assert.deepEqual(events, expected, mode);
  }
});

test('IHvYAP: leave a crowded pillar alone until Mushroom steps clear', async () => {
  const { raiseQuarryStance } = await import('./expedition-home.mjs');
  const player = { inWorld: true, health: 20, onGround: true, position: { x: 365.48, y: -30, z: -2215.45 } };
  const item = { id: 'minecraft:cobblestone', slot: 8, count: 3 };
  const volume = { cells: [cell(365, -31, -2216, 'cobblestone'), cell(364, -29, -2216, 'stone_bricks')] };
  let pos = [365.40, -30, -2215.97];
  const placements = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_blocks': return volume;
      case 'get_entities': return { entities: [{ pos }] };
      case 'get_inventory': return { slots: [item] };
      case 'select_slot': return { mainHand: item };
      case 'place_block':
        placements.push(args.pos);
        player.position.y++;
        return { placed: true, blockAtPos: item.id };
      default: assert.fail(name);
    }
  };
  const climb = () => raiseQuarryStance(action, player, [364, -28, -2216]);
  assert.equal(await climb(), false);
  assert.deepEqual(placements, []);
  pos = [362.62, -32, -2218.66];
  assert.equal(await climb(), true);
  assert.deepEqual(placements, [[365, -30, -2216]]);
});

test('Kopwe8: use loose blocks on a solid base, never suspend them across a drop', async () => {
  const { tunnelTowardCompanion } = await import('./expedition-home.mjs');
  for (const [ground, material, lay] of [
    ['mossy_cobblestone', 'gravel', true], ['stone', 'sand', true], ['stone', 'red_sand', true],
    ['cave_air', 'gravel', false], ['torch', 'sand', false], ['lava', 'gravel', false],
  ]) {
    const slots = [{ slot: 0, id: 'minecraft:' + material, count: 3 }];
    const attempts = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20,
          position: { x: 363.50, y: -32, z: -2214.21 } };
        case 'get_blocks': return { cells: [cell(363, -33, -2215, ground)] };
        case 'get_entities': return { entities: [] };
        case 'get_inventory': return { slots };
        case 'select_slot': return { mainHand: slots[args.slot] };
        case 'place_block': attempts.push(args.pos); return { placed: true, blockAtPos: slots[0].id };
        case 'go_to': attempts.push(args.pos); return { arrived: true };
        default: assert.fail(name);
      }
    };
    await tunnelTowardCompanion(action, async () => ({ pos: [363, -28, -2216], distance: 4.4 }), 1);
    assert.deepEqual(attempts, lay ? [[363, -32, -2215], [363, -31, -2215]] : [], ground + '/' + material);
  }
});

test('0sKyXW: clear both bars before filling a level gap from the stronghold wall', async () => {
  const { tunnelTowardCompanion } = await import('./expedition-home.mjs');
  const step = [-329, -11, -1518], floor = [-329, -12, -1518];
  for (const mode of ['bars', 'no material', 'refused cut', 'lava', 'refused floor']) {
    const cells = [cell(-329, -12, -1517, 'stone_bricks'), cell(...step, 'iron_bars'),
      cell(...floor, 'iron_bars'), cell(-329, -13, -1518, 'mossy_stone_bricks')];
    if (mode === 'lava') cells.push(cell(-328, -12, -1518, 'lava'));
    const slots = [{ slot: 0, id: 'minecraft:iron_pickaxe', count: 1 }];
    if (mode !== 'no material') slots.push({ slot: 1, id: 'minecraft:cobbled_deepslate', count: 1 });
    const events = [];
    let held;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: -328.5, y: -11, z: -1516.48 },
          threats: [{ type: 'minecraft:silverfish', distance: 3.5 }] };
        case 'get_blocks': return { cells };
        case 'get_inventory': return { slots };
        case 'select_slot': return { mainHand: slots[held = args.slot] };
        case 'break_block':
          if (![step, floor].some(pos => String(pos) === String(args.pos))) return { broken: false };
          events.push(['cut', held, args.pos]);
          return { broken: mode !== 'refused cut' };
        case 'place_block': events.push(['lay', held, args.pos]); return { placed: mode !== 'refused floor' };
        case 'go_to': events.push(['walk', args.pos]); return { arrived: true };
        default: assert.fail(name);
      }
    };
    await tunnelTowardCompanion(action, async () => ({ pos: [-329, -11, -1524], distance: 7 }), 1);
    const expected = [];
    if (!['no material', 'lava'].includes(mode)) {
      expected.push(['cut', 0, step]);
      if (mode !== 'refused cut') {
        expected.push(['cut', 0, floor], ['lay', 1, floor]);
        if (mode !== 'refused floor') expected.push(['walk', step]);
      }
    }
    assert.deepEqual(events, expected, mode);
  }
});

test('Gn5SBC: open a blocked stair before placing its support and trying to walk up', async () => {
  const { tunnelTowardCompanion } = await import('./expedition-home.mjs');
  const base = [1380, 7, -261], landing = [1380, 8, -261];
  for (const mode of ['bars', 'air', 'no material', 'refused cut', 'refused support', 'lava']) {
    const cells = [cell(1380, 6, -262, 'mossy_stone_bricks'), cell(...landing, 'mossy_stone_bricks'),
      cell(...base, mode === 'air' ? 'cave_air' : 'iron_bars')];
    if (mode === 'lava') cells.push(cell(1381, 8, -261, 'lava'));
    const slots = [{ slot: 0, id: 'minecraft:iron_pickaxe', count: 1 }];
    if (mode !== 'no material') slots.push({ slot: 1, id: 'minecraft:cracked_stone_bricks', count: 3 });
    const events = [];
    let held;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: 1380.5, y: 7, z: -261.5 },
          threats: [{ type: 'minecraft:silverfish', distance: 2.4 }] };
        case 'get_blocks': return { cells };
        case 'get_inventory': return { slots };
        case 'select_slot': return { mainHand: slots[held = args.slot] };
        case 'break_block':
          if ([base, landing].some(pos => String(pos) === String(args.pos))) events.push(['cut', held, args.pos]);
          return { broken: mode !== 'refused cut' };
        case 'place_block': events.push(['lay', held, args.pos]); return { placed: mode !== 'refused support' };
        case 'go_to': events.push(['walk', args.pos]); return { arrived: true };
        default: assert.fail(name);
      }
    };
    await tunnelTowardCompanion(action, async () => ({ pos: [1401, 15, -239], distance: 32 }), 1);
    const expected = [];
    if (!['no material', 'lava'].includes(mode)) {
      expected.push(['cut', 0, landing]);
      if (mode !== 'refused cut') {
        if (mode !== 'air') expected.push(['cut', 0, base]);
        expected.push(['lay', 1, base]);
        if (mode !== 'refused support') expected.push(['walk', landing]);
      }
    }
    assert.deepEqual(events, expected, mode);
  }
});

test('TQrMzh: cross the existing bridge, extend it over air, then descend onto solid stairs', async () => {
  const { tunnelTowardCompanion } = await import('./expedition-home.mjs');
  const goal = [823, -1, 1297];
  const cells = [cell(823, -1, 1303, 'stone_bricks'), cell(823, -1, 1302, 'stone_bricks'),
    cell(823, -2, 1300, 'stone_brick_stairs')];
  let position = [823.43, 0, 1303.46];
  const floors = [], walked = [], cuts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, threats: [],
          position: { x: position[0], y: position[1], z: position[2] } };
      case 'get_blocks': return { cells, stats: { unloadedChunks: 0 } };
      case 'get_inventory': return { slots: [{ id: 'minecraft:stone_bricks', slot: 1, count: 2 }] };
      case 'select_slot': return { selectedSlot: 1, mainHand: { id: 'minecraft:stone_bricks', count: 2 } };
      case 'break_block':
        cuts.push(args.pos);
        return { broken: false };
      case 'place_block':
        floors.push(args.pos);
        cells.push(cell(...args.pos, 'stone_bricks'));
        return { placed: true, blockAtPos: 'minecraft:stone_bricks' };
      case 'go_to':
        walked.push(args.pos);
        position = args.pos.map((value, axis) => value + (axis === 1 ? 0 : 0.5));
        return { arrived: true, position };
      default: assert.fail(name);
    }
  };
  await tunnelTowardCompanion(action, async () => ({ pos: goal,
    distance: Math.hypot(...goal.map((value, axis) => value - position[axis])) }), 3);
  assert.ok(!cuts.some(pos => String(pos) === '823,-1,1302'), 'Keep the bridge block under the next step');
  assert.deepEqual(floors, [[823, -1, 1301]]);
  assert.deepEqual(walked, [[823, 0, 1302], [823, 0, 1301], [823, -1, 1300]]);
});

test('Wfbcbn and SvA8Pl: open the headroom before leaning out to extend the floor', async () => {
  const { tunnelTowardCompanion } = await import('./expedition-home.mjs');
  for (const result of ['cross', 'refused cut', 'refused floor', 'no blocks', 'lava']) {
    const floor = [192, 0, -1584], step = [192, 1, -1584], head = [192, 2, -1584];
    const cells = [cell(192, 0, -1583, 'andesite'), cell(...floor, 'cave_air'),
      cell(...step, 'cave_air'), cell(...head, 'infested_stone_bricks')];
    if (result === 'lava') cells.push(cell(193, 2, -1584, 'lava'));
    const slots = [{ id: 'minecraft:iron_pickaxe', slot: 0 }];
    if (result !== 'no blocks') slots.push({ id: 'minecraft:andesite', slot: 1, count: 5 });
    let selected, cleared = false, laid = false;
    const events = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, threats: [],
          position: { x: 192.5, y: 1, z: -1582.7 } };
        case 'get_blocks': return { cells, stats: { unloadedChunks: 0 } };
        case 'get_inventory': return { slots };
        case 'select_slot': return { mainHand: slots[selected = args.slot] };
        case 'break_block':
          if (String(args.pos) === String(step)) return { broken: false };
          events.push(['cut', selected, args.pos]);
          cleared = result !== 'refused cut';
          return { broken: cleared };
        case 'place_block':
          events.push(['lay', selected, args.pos]);
          if (!cleared) return { placed: false, reason: 'blocked', blockedAt: [192, 0, -1583] };
          laid = result !== 'refused floor';
          return { placed: laid };
        case 'move': events.push('pushed against wall'); return {};
        case 'go_to': events.push(['walk', laid, args.pos]); return { arrived: true };
        default: assert.fail(name);
      }
    };
    await tunnelTowardCompanion(action, async () => ({ pos: [192, 0, -1601], distance: 18 }), 1);
    const expected = [];
    if (!['lava', 'no blocks'].includes(result)) expected.push(['cut', 0, head]);
    if (['cross', 'refused floor'].includes(result)) expected.push(['lay', 1, floor]);
    if (result === 'cross') expected.push(['walk', true, step]);
    assert.deepEqual(events, expected, result);
  }
});

test('an unsupported downhill crossing stops on a refused bridge or an unsafe survey', async () => {
  const { tunnelTowardCompanion } = await import('./expedition-home.mjs');
  for (const hazard of ['refused', 'lava', 'unloaded']) {
    let placements = 0;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, position: { x: 0.5, y: 10, z: 0.5 }, onGround: true, health: 20 };
        case 'get_blocks': return { cells: hazard === 'lava' ? [cell(1, 11, 1, 'lava')] : [],
          stats: { unloadedChunks: Number(hazard === 'unloaded') } };
        case 'get_inventory': return { slots: [{ id: 'minecraft:cobblestone', slot: 1, count: 2 }] };
        case 'select_slot': return { mainHand: { id: 'minecraft:cobblestone' } };
        case 'place_block':
          placements++;
          assert.deepEqual(args.pos, [1, 9, 0]);
          return { placed: false, reason: 'out_of_range' };
        default: assert.fail(name);
      }
    };
    assert.equal(await tunnelTowardCompanion(action, async () => ({ pos: [7, 9, 0], distance: 7 }), 1), null);
    assert.equal(placements, Number(hazard === 'refused'));
  }
});

test('regrouping can drop through the canopy when the next downhill step has no support', async () => {
  const { tunnelTowardCompanion } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', pos: [-2.28, 65, -228.47], health: 12 };
  const leaf = [5, 70, -229];
  const cells = [cell(...leaf, 'spruce_leaves'), cell(5, 66, -229, 'grass_block'),
    cell(4, 66, -229, 'grass_block'), cell(4, 67, -229, 'snow')];
  let position = [5.584733161128483, 71, -228.50005085454362];
  const walked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, timeOfDay: 2078, threats: [],
          position: { x: position[0], y: position[1], z: position[2] } };
      case 'get_blocks':
        return { cells: cells.filter(({ x, y, z }) => [x, y, z].every((value, axis) =>
          Math.abs(value - args.center[axis]) <= Math.floor(args.size[axis] / 2))), stats: { unloadedChunks: 0 } };
      case 'get_inventory':
        return { slots: [{ slot: 0, id: 'minecraft:dirt', count: 3 }] };
      case 'select_slot':
        return { selectedSlot: 0 };
      case 'break_block':
        if (String(args.pos) !== String(leaf)) return { broken: false };
        position = [position[0], 67, position[2]];
        return { broken: true };
      case 'go_to':
        walked.push(args.pos);
        return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped' };
      case 'place_block':
        return { placed: false, reason: 'out_of_range' };
      default:
        assert.fail(name);
    }
  };
  await tunnelTowardCompanion(action, async () => ({ ...dog,
    distance: Math.hypot(...dog.pos.map((value, axis) => value - position[axis])) }), 1);
  assert.equal(position[1], 67);
  assert.deepEqual(walked, []);
});

test('foraging can open one supported fence passage and leaves an unsafe bank intact', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const pig = { id: 251, type: 'minecraft:pig', pos: [3.5, 64, 0.5], distance: 3 };
  const drop = { id: 301, item: { id: 'minecraft:porkchop' }, pos: pig.pos };
  const fence = [[1, 65, 0], [1, 64, 0]];
  for (const unsafe of [false, true]) {
    const removed = [];
    let aim;
    let killed = false;
    let collected = false;
    let falling = false;
    let position = [0.5, 64, 0.5];
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: collected ? [{ id: 'minecraft:porkchop', count: 1 }] : [] };
        case 'observe': {
          const onGround = !falling;
          falling = false;
          return { inWorld: true, onGround, health: 20,
            position: { x: position[0], y: position[1] + (onGround ? 0 : 0.75), z: position[2] },
            crosshair: aim?.at ? { pos: aim.at, block: 'minecraft:acacia_fence' }
              : removed.length === 2 ? { id: pig.id } : { type: 'miss' } };
        }
        case 'get_entities': return { entities: killed
          ? (args.type === 'item' && !collected ? [drop] : []) : [pig] };
        case 'get_blocks': return { cells: [
          ...Array.from({ length: 5 }, (_, x) => cell(x, 63, 0)),
          ...Array.from({ length: 3 }, (_, x) => cell(x, 63, 1)),
          ...fence.filter(pos => !removed.some(cut => String(cut) === String(pos)))
            .map(pos => cell(...pos, 'acacia_fence')),
          ...(unsafe ? [cell(2, 64, 0, 'water')] : []),
        ] };
        case 'look': aim = args; return {};
        case 'go_to':
          if (removed.length === 2 && killed) {
            assert.ok(args.pos);
            position = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
            collected = position[0] === 3.5 && position[2] === 0.5;
            return { arrived: true, position };
          }
          if (removed.length === 2) return { arrived: true };
          if (args.pos) falling = true;
          return { arrived: false, reason: args.entityId ? 'timed out 2.88 blocks away'
            : 'blocked by minecraft:acacia_fence at 1,64,0 (feet); break it or go around' };
        case 'break_block': removed.push(args.pos); return { broken: true, block: 'minecraft:acacia_fence' };
        case 'attack_entity': assert.equal(args.entityId, pig.id); killed = true; return {};
        default: assert.fail(name);
      }
    };
    assert.equal(await forageExpeditionMeal(action), !unsafe);
    assert.deepEqual(removed, unsafe ? [] : fence);
  }
});

test('a shared forage hunt breaks off when a short approach separates Mushroom vertically', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const pig = { id: 93, type: 'minecraft:pig', distance: 4.5, pos: [-15.55, 86, 9.32] };
  let separated = false;
  const attempts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay: 10_000,
        position: { x: separated ? -15.26 : -18.26, y: separated ? 86 : 87, z: separated ? 9.7 : 7.46 },
        crosshair: { id: pig.id } };
      case 'get_entities':
        if (args.type !== 'mushroom_yorkie:mushroom_yorkie') return { entities: [pig] };
        return { entities: [{ uuid: 'original-dog', health: 12, distance: separated ? 8.5 : 2,
          pos: separated ? [-18.26, 80, 4.47] : [-19.14, 87, 5.59] }] };
      case 'go_to':
        assert.equal(args.entityId, pig.id);
        attempts.push(args.maxTicks);
        separated = true;
        return { arrived: true };
      case 'look': return {};
      case 'attack_entity': assert.fail('The hunt struck while the original dog was stranded below the player');
      default: assert.fail(name);
    }
  };
  assert.equal(await forageExpeditionMeal(action, {
    companionUuid: 'original-dog', regroup: async () => separated,
  }), false);
  assert.equal(attempts.length, 1);
  assert.ok(attempts[0] < 40);
});

test('packing a nearby meal keeps the player and Mushroom together without starting a distant hunt', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original-dog', health: 12, distance: 3, pos: [3, 64, 0] };
  const porkchop = { id: 12, item: { id: 'minecraft:porkchop' }, distance: 2, pos: [2, 64, 0] };
  const cattle = { id: 13, type: 'minecraft:cow', distance: 22, pos: [22, 64, 0] };
  const walked = [];
  for (const conditions of ['daylight', 'night', 'separated']) {
    let collected = false;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, health: 20, onGround: true,
          timeOfDay: conditions === 'night' ? 14_000 : 2_000, position: { x: 0, y: 64, z: 0 } };
        case 'get_inventory': return { slots: collected ? [{ id: porkchop.item.id, count: 1 }] : [] };
        case 'get_entities':
          if (args.type === 'mushroom_yorkie:mushroom_yorkie') {
            return { entities: conditions === 'separated' ? [] : [dog] };
          }
          return { entities: collected ? [cattle] : [porkchop, cattle] };
        case 'go_to':
          assert.equal(args.entityId, porkchop.id);
          walked.push(conditions);
          collected = true;
          return { arrived: true };
        default: assert.fail(`Unexpected action: ${name}`);
      }
    };
    assert.equal(await forageExpeditionMeal(action, { nearbyCompanion: dog.uuid, minimum: 2 }), false);
    assert.equal(collected, conditions === 'daylight');
  }
  assert.deepEqual(walked, ['daylight']);
});

test('a disappearing food drop is checked in inventory before a second nearby hunt', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original-dog', health: 12, distance: 3, pos: [3, 64, 0] };
  const food = { id: 12, item: { id: 'minecraft:porkchop' }, distance: 2, pos: [2, 64, 0] };
  const cow = { id: 13, type: 'minecraft:cow', distance: 4, pos: [4, 64, 0] };
  let portions = 1;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, health: 20, onGround: true, timeOfDay: 2_000, position: { x: 0, y: 64, z: 0 } };
      case 'get_inventory': return { slots: [{ id: food.item.id, count: portions }] };
      case 'get_entities': return { entities: args.type === 'mushroom_yorkie:mushroom_yorkie' ? [dog] : [food, cow] };
      case 'go_to':
        assert.equal(args.entityId, food.id);
        portions++;
        return { arrived: false, reason: 'Entity no longer exists' };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await forageExpeditionMeal(action, { nearbyCompanion: dog.uuid, minimum: 2 }), true);
  assert.equal(portions, 2);
});

test('a failed quarry meal search retries for the healthy original dog and stays urgent for an injured dog', async () => {
  const { prepareQuarryCareMeal } = await import('./expedition-home.mjs');
  const original = { uuid: 'original', health: 12, distance: 1.9, pos: [-90.4, 80, 216.63] };
  const owner = { inWorld: true, onGround: true, health: 19, food: 13, gameTime: 44_000, position: { x: -92, y: 80, z: 216 } };
  let dog = original;
  let portions = 0;
  const action = async (name, args) => {
    if (name === 'observe') return owner;
    if (name === 'get_inventory') return { slots: portions ? [{ id: 'minecraft:mutton', count: portions }] : [] };
    if (name === 'get_entities') return { entities: args.type ? [dog] : [] };
    if (name === 'get_blocks') return { cells: [] };
    assert.fail(`Unexpected action during the meal search: ${name}`);
  };
  const tryMeal = (alreadyFed = true) => prepareQuarryCareMeal(action, { companionUuid: original.uuid }, alreadyFed);
  assert.equal(await tryMeal(), 44_600);
  await assert.rejects(tryMeal(false), /Could not gather a meal near the original dog/);
  dog = { ...original, health: 8 };
  await assert.rejects(tryMeal(), /Could not gather a meal near the original dog/);
  portions = 1;
  assert.equal(await tryMeal(), undefined);
});

test('a quarry meal check waits for the last scouting step to settle before deferring care', async () => {
  const { prepareQuarryCareMeal } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 12, distance: 3.8, pos: [246.59, 65, 28.45] };
  const owner = { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
    health: 20, timeOfDay: 14_133, gameTime: 26_802, position: { x: 246.47, y: 65, z: 24.87 }, threats: [] };
  for (const inWater of [false, true]) {
    let searchFinished = false;
    let checks = 0;
    const action = async (name, args) => {
      if (name === 'observe') {
        if (!searchFinished) return owner;
        if (++checks === 1) return { ...owner, onGround: false };
        return { ...owner, gameTime: 26_807, onGround: !inWater, inWater };
      }
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'get_entities') {
        // No sighting ends the forage, then the dog comes back into view.
        if (args.radius === 12) {
          searchFinished = true;
          return { entities: [] };
        }
        return { entities: [dog] };
      }
      assert.fail(name);
    };
    const options = { companionUuid: dog.uuid };
    if (inWater) {
      await assert.rejects(prepareQuarryCareMeal(action, options, true), /Could not gather a meal/);
    } else {
      assert.equal(await prepareQuarryCareMeal(action, options, true), 27_407);
    }
    assert.equal(checks, 2);
  }
});

test('an injured owner brings the healthy original dog back to camp instead of foraging at night', async () => {
  const { prepareQuarryCareMeal } = await import('./expedition-home.mjs');
  const owner = { inWorld: true, onGround: true, dimension: 'minecraft:overworld',
    health: 10.3, food: 17, timeOfDay: 18_337,
    position: { x: -105.47, y: 61, z: -481.54 } };
  const action = async (name, args) => {
    if (name === 'observe') return owner;
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities' && args.type) return { entities: [
      { uuid: 'original', health: 12, distance: 3.22, pos: [-106.53, 61, -478.5] },
    ] };
    assert.fail(`Shelter should come before searching for a routine meal: ${name}`);
  };
  assert.equal(await prepareQuarryCareMeal(action, { companionUuid: 'original' }, true), 'camp');
});

test('a failed quarry meal search returns the original dog to a nearby camp for provisions', async () => {
  const { prepareQuarryCareMeal } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20, food: 18,
    gameTime: 59_500, timeOfDay: 2_000, position: { x: -48.3, y: 73, z: -12.1 }, threats: [] };
  const original = { uuid: 'original', pos: [-54.56, 72, -10.42], distance: 7.12, health: 9 };
  let dog = original;
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') return { entities: args.type && args.radius >= dog.distance ? [dog] : [] };
    if (name === 'get_blocks') return { cells: [] };
    assert.fail(name);
  };
  const options = { companionUuid: original.uuid };
  assert.equal(await prepareQuarryCareMeal(action, options, true, [-56, 72, -30]), 'camp');
  await assert.rejects(prepareQuarryCareMeal(action, options, true, [-48, 73, -13]), /Could not gather a meal/);
  dog = { ...original, health: 8 };
  await assert.rejects(prepareQuarryCareMeal(action, options, true, [-56, 72, -30]), /Could not gather a meal/);
});

test('foraging can rejoin Mushroom on a dry shelf two blocks below the player', async () => {
  const { joinCompanionOnForagingFooting } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: -25.14, y: 87, z: -0.51 } };
  const dog = { distance: 2.4, health: 12, pos: [-25.79, 85, -1.64] };
  for (const support of ['grass_block', 'water']) {
    const allowed = support === 'grass_block';
    const moves = [];
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells: [
        cell(-26, 86, -1), cell(-27, 87, -1), cell(-25, 84, -1, support),
        cell(-26, 84, -2), cell(-26, 87, -2, 'dirt'), cell(-26, 85, -1, 'dirt'),
      ] };
      if (name === 'observe') return { ...player, position: { x: -24.5, y: 85, z: -0.5 } };
      assert.equal(name, 'go_to');
      moves.push(args.pos);
      assert.ok(allowed, 'Do not descend to water or an unsupported drop');
      return { arrived: true, position: [-24.5, 85, -0.5] };
    };
    assert.equal(await joinCompanionOnForagingFooting(action, player, dog), allowed);
    assert.deepEqual(moves, allowed ? [[-25, 85, -1]] : []);
  }
});

test('a wounded owner takes the dry bank above the swimming original dog', async () => {
  const { joinCompanionOnForagingFooting } = await import('./expedition-home.mjs');
  const owner = { inWorld: true, onGround: true, health: 10.3,
    position: { x: -141.44, y: 66, z: -460.42 } };
  const dog = { distance: 3.02, health: 9, pos: [-142.1, 63.73, -458.54] };
  const bank = [-142, 64, -460];
  const arrived = { ...owner, position: { x: -141.5, y: 64, z: -459.5 } };
  const walks = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: [
      cell(-142, 65, -461, 'grass_block'), cell(-142, 63, -460, 'sand'), cell(-143, 63, -459, 'water'),
    ] };
    if (name === 'observe') return arrived;
    assert.equal(name, 'go_to');
    walks.push(args.pos);
    return { arrived: true, position: [arrived.position.x, 64, arrived.position.z] };
  };
  assert.equal(await joinCompanionOnForagingFooting(action, owner, dog), true);
  assert.deepEqual(walks, [bank]);
});

test('a stranded portal scout can descend three clear blocks to Mushroom on dry footing', async () => {
  const { joinCompanionOnForagingFooting } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: 14.55, y: 79, z: 196.57 } };
  const dog = { distance: 3.07, health: 12, pos: [14.5, 76, 197.22] };
  const landing = [14, 76, 197];
  for (const obstructed of [false, true]) {
    const cells = [cell(14, 78, 196), cell(14, 75, 197)];
    if (obstructed) cells.push(cell(14, 78, 197, 'stone'));
    const walks = [];
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells };
      if (name === 'observe') return { ...player, position: { x: 14.5, y: 76, z: 197.5 } };
      assert.equal(name, 'go_to');
      walks.push(args.pos);
      return { arrived: true };
    };
    assert.equal(await joinCompanionOnForagingFooting(action, player, dog, { maxDrop: 3 }), !obstructed);
    assert.deepEqual(walks, obstructed ? [] : [landing]);
  }
});

test('a forage shelf stop at the next drop uses the verified landing', async () => {
  const { joinCompanionOnForagingFooting } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: -25.14, y: 87, z: -0.51 } };
  const dog = { distance: 2.4, health: 12, pos: [-25.79, 85, -1.64] };
  const landing = [-25, 85, -1];
  const ground = [cell(-26, 86, -1), cell(-25, 84, -1), cell(-26, 84, -2), cell(-26, 87, -2, 'dirt')];
  let moved = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        assert.deepEqual(args.pos, landing);
        return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped',
          position: [-24.89, 87, -0.51] };
      case 'observe':
        return { ...player, position: { x: moved ? -24.65 : -24.81, y: moved ? 85 : 87, z: -0.5 } };
      case 'move':
        assert.equal(args.ticks, 1);
        assert.equal(args.forward, true);
        moved = true;
        return {};
      default: assert.fail(name);
    }
  };
  assert.ok(await joinCompanionOnForagingFooting(action, player, dog));
  assert.ok(moved);
});

test('companion forage checks again after regrouping before looking for food', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const player = { inWorld: true, health: 20, position: { x: 912, y: 72, z: 205 } };
  let checked = 0;
  let searched = 0;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { slots: collected ? [{ id: 'minecraft:mutton', count: 1 }] : [] };
      case 'get_entities':
        assert.equal(checked, 2, 'Searching for food before regrouping would leave Mushroom below the quarry');
        searched++;
        return { entities: [{ id: 12, item: { id: 'minecraft:mutton' }, pos: [914, 72, 205], distance: 2 }] };
      case 'go_to':
        assert.equal(args.entityId, 12);
        collected = true;
        return { arrived: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await forageExpeditionMeal(action, {
    regroup: async current => {
      assert.equal(current, player);
      checked++;
      return checked === 1;
    },
  }), true);
  assert.equal(searched, 1);
});

test('a forage climb rechecks Mushroom before walking the full length of a rising bank', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const bank = Array.from({ length: 11 }, (_, x) => cell(x, 62 + Math.floor(x / 2), 0, 'grass_block'));
  const cow = { id: 8, type: 'minecraft:cow', pos: [16.5, 68, 0.5], distance: 16 };
  const dog = { uuid: 'original', health: 12, pos: [0.5, 63, 0.5] };
  const meal = { id: 12, item: { id: 'minecraft:beef' }, pos: [5, 65, 0.5], distance: 1 };
  let position = { x: 0.5, y: 63, z: 0.5 };
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld',
        health: 20, timeOfDay: 8_400, position };
      case 'get_inventory': return { slots: collected ? [{ id: meal.item.id, count: 1 }] : [] };
      case 'get_entities': return { entities: args.type
        ? [{ ...dog, distance: Math.hypot(position.x - dog.pos[0], position.y - dog.pos[1]) }]
        : position.x === 4.5 ? [meal] : [cow] };
      case 'get_blocks': return { cells: bank };
      case 'go_to': {
        if (args.entityId === meal.id) {
          collected = true;
          return { arrived: true };
        }
        assert.ok(args.pos[0] >= 4, 'The observed dry bank must lead toward the cow');
        const x = args.maxTicks <= 22 ? 4 : args.pos[0];
        position = { x: x + 0.5, y: 63 + Math.floor(x / 2), z: 0.5 };
        return { arrived: x === args.pos[0], position: [position.x, position.y, position.z] };
      }
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.ok(await forageExpeditionMeal(action, { companionUuid: dog.uuid }));
  assert.ok(collected);
});

test('repeated nighttime regrouping pauses forage until daylight', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const drop = { id: 12, item: { id: 'minecraft:mutton' }, pos: [914, 72, 205], distance: 2 };
  let rested = false;
  let regroups = 0;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', health: 20,
        timeOfDay: rested ? 100 : 13_900, position: { x: 912, y: 72, z: 205 } };
      case 'get_inventory': return { slots: collected ? [{ id: drop.item.id, count: 1 }] : [] };
      case 'get_entities':
        assert.ok(rested, 'Do not resume the same nighttime forage');
        return { entities: [drop] };
      case 'go_to':
        assert.equal(args.entityId, drop.id);
        collected = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await forageExpeditionMeal(action, {
    regroup: async () => { regroups++; return !rested; },
    restUntilDaylight: async () => {
      assert.equal(regroups, 2);
      rested = true;
    },
  }));
  assert.ok(collected);
});

test('daylight forage tries a different trail after a walk separates Mushroom', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const sheep = { id: 8, type: 'minecraft:sheep', pos: [15, 64, 0], distance: 15 };
  const drop = { id: 12, item: { id: 'minecraft:mutton' }, pos: [-4, 64, 0], distance: 2 };
  const ground = Array.from({ length: 19 }, (_, index) => cell(index - 9, 63, 0, 'grass_block'));
  const steps = [];
  let x = 0;
  let collected = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20,
        timeOfDay: 1_200, position: { x: x + 0.5, y: 64, z: 0.5 } };
      case 'get_inventory': return { slots: collected ? [{ id: drop.item.id, count: 1 }] : [] };
      case 'get_entities': return { entities: x < 0 ? [drop] : [sheep] };
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        if (args.entityId === drop.id) collected = true;
        else {
          x = args.pos[0];
          steps.push(Math.sign(x));
          assert.ok(steps.length === 1 || x < 0, 'The player repeated the route that separated Mushroom');
        }
        return { arrived: true, position: [x, 64, 0] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.ok(await forageExpeditionMeal(action, {
    regroup: async () => {
      if (x <= 0) return false;
      x = 0;
      return true;
    },
  }));
  assert.deepEqual(steps, [1, -1]);
});

test('daylight forage leads the injured original dog toward a visible meal above the bank', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const drop = { id: 12, item: { id: 'minecraft:rotten_flesh' }, pos: [17.5, 67, 0.5] };
  const cow = { id: 13, type: 'minecraft:cow', pos: [0.5, 60, -9.5], distance: 11 };
  const ground = Array.from({ length: 18 }, (_, x) => cell(x, 63 + Math.floor(x / 5), 0));
  for (let z = -1; z >= -10; z--) ground.push(cell(0, 63 - Math.floor(-z / 2), z));
  let position = [0, 64, 0];
  let collected = false;
  let pickupWalks = 0;
  let checkedCompanion = false;
  const action = async (name, args) => {
    const [x, y, z] = position;
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 10.3,
        timeOfDay: 2_000, position: { x: x + 0.5, y, z: z + 0.5 } };
      case 'get_inventory': return { slots: collected ? [{ id: drop.item.id, count: 1 }] : [] };
      case 'get_entities':
        if (args.type) {
          checkedCompanion = true;
          return { entities: [{ uuid: 'original', health: 7, distance: 1.5, pos: [x, y, z] }] };
        }
        return { entities: [cow, { ...drop, distance: Math.hypot(17 - x, 67 - y, z) }] };
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        assert.ok(args.maxTicks <= 22, 'Check on Mushroom between each movement');
        assert.ok(checkedCompanion, 'Recheck Mushroom before another movement');
        checkedCompanion = false;
        if (args.entityId === drop.id) {
          pickupWalks++;
          if (17 - x > 4) {
            position = [x + 4, 64 + Math.floor((x + 4) / 5), 0];
            return { arrived: false, reason: 'timed out before pickup',
              position: [position[0] + 0.5, position[1], 0.5] };
          }
          collected = true;
        } else {
          assert.ok(args.pos[0] > x && args.pos[2] === 0, 'Follow the dry path toward the dropped meal');
          position = args.pos;
        }
        return { arrived: true, position };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await forageExpeditionMeal(action, { companionUuid: 'original' }), true);
  assert.ok(pickupWalks > 1);
});

test('daylight forage crosses toward an observed animal after circling a small shore', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const cow = { id: 8, type: 'minecraft:cow', pos: [9.5, 64, 0.5] };
  const drop = { id: 12, item: { id: 'minecraft:beef' }, pos: [7.5, 64, 0.5] };
  const shore = Array.from({ length: 11 }, (_, x) => cell(x, 63, 0,
    x >= 2 && x <= 5 ? 'water' : 'grass_block'));
  let x = 0;
  let collected = false;
  let crossed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20,
        air: 300, timeOfDay: 1_200, position: { x: x + 0.5, y: 64, z: 0.5 }, threats: [] };
      case 'get_inventory': return { slots: collected ? [{ id: drop.item.id, count: 1 }] : [] };
      case 'get_entities': {
        const entity = crossed ? drop : cow;
        return { entities: [{ ...entity, distance: entity.pos[0] - x - 0.5 }] };
      }
      case 'get_blocks': return { cells: shore };
      case 'move':
        assert.ok(args.forward && args.yaw < -80 && args.yaw > -100, 'Swim east toward the dry bank');
        x = 6;
        crossed = true;
        return {};
      case 'go_to':
        if (args.entityId === drop.id) collected = true;
        else x = args.pos[0];
        return { arrived: true, position: [x + 0.5, 64, 0.5] };
      default: assert.fail(name);
    }
  };
  assert.ok(await forageExpeditionMeal(action));
  assert.ok(crossed && collected);
});

test('the forager holds safe footing while the original dog catches up', async () => {
  const { waitForForagingCompanion } = await import('./expedition-home.mjs');
  const owner = { inWorld: true, onGround: true, health: 20, threats: [],
    position: { x: 125.5, y: 64, z: 16.5 } };
  const dog = { uuid: 'original', health: 12, distance: 11, pos: [124.5, 62.5, 27.5] };
  const other = { ...dog, uuid: 'other', distance: 1 };
  const approaching = { ...dog, distance: 7.5, pos: [125.5, 63, 24] };
  const actions = [];
  const action = async name => {
    actions.push(name);
    if (name === 'observe') return owner;
    if (name === 'get_entities') return { entities: [other, approaching] };
    assert.fail(name);
  };
  assert.equal(await waitForForagingCompanion(action, owner, dog), true);
  assert.deepEqual(actions, ['observe', 'get_entities']);
  const threatened = { ...owner, threats: [{ distance: 6 }] };
  assert.equal(await waitForForagingCompanion(action, threatened, dog), false);
});

test('bWb2oA: a nudge across a tile seam is still the same place to wait for Mushroom', async () => {
  const { waitForForagingCompanion } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, threats: [], dimension: 'minecraft:overworld',
    position: { x: 279.002, y: 64, z: 144.3 } };
  const dog = { uuid: 'original', health: 12, distance: 14.99, pos: [273.06, 65, 158.03] };
  const nudged = { x: 278.925, y: 64, z: 144.378 };
  for (const [change, safe] of [
    [{}, true],
    [{ position: { ...nudged, x: 279.85 } }, false],
    [{ position: { ...nudged, y: 63 } }, false],
    [{ threats: [{ distance: 6 }] }, false],
    [{ onGround: false }, false],
    [{ dimension: 'minecraft:the_nether' }, false],
  ]) {
    const action = async name => {
      if (name === 'observe') return { ...player, position: nudged, ...change };
      assert.ok(safe && name === 'get_entities');
      return { entities: [{ ...dog, distance: 7, pos: [278.95, 64, 151.38] }] };
    };
    assert.equal(await waitForForagingCompanion(action, player, dog), safe);
  }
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

test('a feeding attempt walks away from a zombie before offering the meal', async () => {
  const { feedAdoptedDog } = await import('./expedition-home.mjs');
  const threat = { id: 12, type: 'minecraft:zombie_villager', pos: [1.5, 1, 0.5], distance: 1, hostile: true };
  const dog = { id: 22, uuid: 'original', pos: [-7.5, 1, 0.5], distance: 1 };
  let retreated = false;
  let meals = 1;
  const reflexChanges = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, health: 12, position: { x: retreated ? -8.5 : 0.5, y: 1, z: 0.5 },
          threats: retreated ? [] : [threat], crosshair: { id: dog.id } };
      case 'get_inventory':
        return { mainHand: { id: 'minecraft:mutton' }, slots: [{ id: 'minecraft:mutton', count: meals }] };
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

test('forest-floor litter can be cleared for a bed with two dry supports', async () => {
  const { buildingSpotsWithGroundCover, nearbyBuildingSpots } = await import('./expedition-navigation.mjs');
  const position = { x: 0.15, y: 1, z: 0.5 };
  const blocks = [cell(1, 0, 0), cell(2, 0, 0), cell(1, 1, 0, 'leaf_litter'),
    cell(2, 1, 0, 'short_grass'), cell(1, 0, 1), cell(1, 1, 1, 'water')];
  assert.deepEqual(nearbyBuildingSpots(blocks, position, true), []);
  assert.deepEqual(buildingSpotsWithGroundCover(blocks, position, true), [
    { pos: [1, 1, 0], clear: [[1, 1, 0], [2, 1, 0]] },
  ]);
});

test('a soil-covered quarry has a dry descending step without undermining camp', async () => {
  const { quarryStep } = await import('./expedition-navigation.mjs');
  const start = [0, 5, 0];
  const bed = [-3, 5, 0];
  const blocks = [
    cell(1, 5, 0, 'dirt'), cell(1, 4, 0), cell(1, 3, 0, 'stone'),
    cell(0, 4, 1, 'dirt'), cell(0, 3, 1, 'stone'), cell(0, 4, 2, 'water'),
    cell(-1, 4, 0, 'dirt'), cell(-1, 3, 0, 'stone'),
  ];
  assert.deepEqual(quarryStep(blocks, start, bed, []), {
    landing: [1, 4, 0], clear: [[1, 5, 0], [1, 4, 0]],
  });
  assert.equal(quarryStep(blocks, start, bed, [[1, 5, 0]]), null);
});

test('a horizontal arrival still waits for the player to land one block lower', async () => {
  const { settleOnDryStep } = await import('./expedition-home.mjs');
  const landing = [410, 68, 235];
  const reports = [
    { position: { x: 410.5, y: 69, z: 235.29 }, onGround: true, inWorld: true, health: 20 },
    { position: { x: 410.5, y: 68.6, z: 235.44 }, onGround: false, inWorld: true, health: 20 },
    { position: { x: 410.5, y: 68, z: 235.52 }, onGround: true, inWorld: true, health: 20 },
  ];
  const action = async name => {
    assert.equal(name, 'observe');
    return reports.shift();
  };
  assert.equal(await settleOnDryStep(action, landing, async () => {}), true);
  assert.equal(reports.length, 0);
});

test('a surveyed drop waits for dry footing after the walker reports stopping above it (cF0g1k)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const landing = [140, 61, 3];
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: 140.50, y: 62, z: 4.57 } };
  const readings = [
    { x: 140.48, y: 62, z: 3.76, onGround: true },
    { x: 140.50, y: 61.92, z: 3.59, onGround: false },
    { x: 140.50, y: 61.54, z: 3.52, onGround: false },
    { x: 140.35, y: 61, z: 3.51, onGround: true },
  ];
  const volume = { cells: [cell(140, 61, 4), cell(140, 60, 3), cell(140, 61, 3, 'short_grass')] };
  const arrivals = [];
  const action = async (name, args) => {
    if (name === 'go_to') {
      assert.deepEqual(args.pos, landing);
      return { arrived: false, position: [140.48, 62, 3.76],
        reason: 'landed at y 62 on top of 140,61,3 instead of in it' };
    }
    assert.equal(name, 'observe');
    const { onGround, ...position } = readings.shift();
    return { ...player, onGround, position };
  };
  assert.equal(await stepOut(action, player, [], undefined, 'elevation', undefined, undefined, undefined, 90,
    { volume, exactTargets: [landing], onDryArrival: at => arrivals.push(at) }), true);
  assert.deepEqual(arrivals, [[140.35, 61, 3.51]]);
  assert.equal(readings.length, 0);
});

test('a stair landing that drifts into the next column is not recorded as settled', async () => {
  const { settleOnDryStep } = await import('./expedition-home.mjs');
  const landing = [161, 81, 160];
  const readings = [161.99, 162.03];
  const action = async name => {
    assert.equal(name, 'observe');
    return { inWorld: true, health: 20, onGround: true,
      position: { x: readings.shift(), y: 81, z: 160.5 } };
  };
  assert.equal(await settleOnDryStep(action, landing, async () => {}, true), false);
  assert.equal(readings.length, 0);
});

test('a player supported by the rim walks into the verified dugout opening (gHKuqU)', async () => {
  const { settleOnDryStep } = await import('./expedition-home.mjs');
  const landing = [575, 91, 157];
  const position = { x: 575.0151047064609, y: 92, z: 157.69999998807907 };
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 19, position: { ...position } };
    assert.equal(name, 'move');
    assert.equal(args.forward, true);
    const yaw = args.yaw * Math.PI / 180;
    position.x -= Math.sin(yaw) * 0.18;
    position.z += Math.cos(yaw) * 0.18;
    // The player's west edge still overlaps the grass rim until x reaches 575.3.
    if (position.x >= 575.3) position.y = 91;
  };
  assert.equal(await settleOnDryStep(action, landing, async () => {}, false, 0), true);
});

test('a grounded stair landing gets time for lateral drift to settle within its column', async () => {
  const { settleOnDryStep } = await import('./expedition-home.mjs');
  const landing = [298, 57, 115];
  const readings = [[298.52, 115.64], [298.50, 115.53], [298.48, 115.36], [298.537, 115.31],
    [298.648, 115.32], [298.7, 115.36], [298.7, 115.41], [298.7, 115.47], [298.7, 115.59],
    [298.7, 115.699], [298.7, 115.7]];
  let sample = 0;
  const action = async name => {
    assert.equal(name, 'observe');
    if (sample === readings.length) return null;
    const [x, z] = readings[sample++];
    return { inWorld: true, health: 20, onGround: sample > 3,
      position: { x, y: sample > 3 ? 57 : 57.6, z } };
  };
  assert.equal(await settleOnDryStep(action, landing, async () => {}, true), true);
  assert.equal(sample, readings.length);
});

test('a timber scout at the native collision edge can return to the supporting ledge', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: 1.300000011920929, y: 72, z: 111.05105433280917 } };
  const terrain = [
    cell(0, 71, 111, 'packed_ice'), cell(1, 70, 111, 'packed_ice'),
    cell(0, 72, 110, 'packed_ice'),
  ];
  const moves = [];
  let settledObservations = 0;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: terrain, stats: { unloadedChunks: 0 } };
    if (name === 'go_to' || name === 'move') {
      moves.push({ name, ...args });
      return { arrived: true };
    }
    assert.equal(name, 'observe');
    settledObservations++;
    return { ...player, position: { x: 0.5, y: 72, z: 111.5 } };
  };
  const moved = await stepOut(action, player, [[1, 72, 111]], undefined, 'surface');
  assert.deepEqual(moves.map(({ name, forward, sneak }) => ({ name, forward, sneak })),
    [{ name: 'move', forward: true, sneak: true }]);
  assert.ok(moves[0].yaw > 0 && moves[0].yaw < 90, 'crouch west and south onto the ledge');
  assert.equal(settledObservations, 2);
  assert.equal(moved, true);
});

test('a scout overhanging a village path crouches back and settles on its shallow top (PudjDJ)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: 305.1552847271237, y: 120.9375, z: 73.49595184354328 } };
  const cells = [cell(304, 120, 73, 'dirt_path'), cell(304, 121, 73, 'short_grass'),
    cell(304, 121, 74), cell(305, 121, 74)];
  let observations = 0;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'observe') {
      observations++;
      return { ...player, position: { ...player.position, x: 304.5 } };
    }
    assert.equal(name, 'move');
    assert.ok(args.forward && args.sneak && Math.abs(args.yaw - 90) < 1);
    return {};
  };
  assert.equal(await stepOut(action, player, [], [283.84, 117, 46.16]), true);
  assert.equal(observations, 2);
});

test('RCHW1T: center on the supporting leaf before seeking solid ground', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 17,
    position: { x: 19.30000001192093, y: 72, z: 288.7127285944203 } };
  const volume = { cells: [cell(19, 71, 288, 'vine'), cell(19, 71, 289, 'jungle_leaves'), cell(19, 72, 289, 'vine')] };
  const moves = [];
  const action = async (name, args) => {
    if (name === 'move') return moves.push(args);
    assert.equal(name, 'observe');
    return { ...player, position: { x: 19.5, y: 72, z: 289.5 } };
  };
  assert.equal(await stepOut(action, player, [], [35.8, 83, 319.16], 'surface',
    new Set(), undefined, undefined, 90, { volume }), true);
  assert.equal(moves.length, 1);
  assert.ok(moves[0].forward && moves[0].sneak && Math.abs(moves[0].yaw + 14.25) < 1);
});

test('a grounded player overhanging a drop centers on the supporting shelf before scouting farther', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const uphill = [-74, 70, -13];
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: -78.089, y: 66, z: -12.507 } };
  const terrain = Array.from({ length: 5 }, (_, step) => cell(-78 + step, 65 + step, -13, 'grass_block'));
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: terrain, stats: { unloadedChunks: 0 } };
    if (name === 'move') {
      moves.push(args);
      return {};
    }
    assert.equal(name, 'observe');
    return { ...player, position: { x: -77.5, y: 66, z: -12.5 } };
  };
  assert.equal(await stepOut(action, player, [], uphill, 'iron'), true);
  assert.equal(moves.length, 1);
  assert.ok(moves[0].forward && moves[0].sneak);
  assert.ok(Math.abs(moves[0].yaw + 90) < 1, 'crouch east onto the shelf');
});

test('a surveyed village path supports a one-block rise with an unloaded neighboring chunk', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const landing = [-5, 67, 81];
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: -4.5, y: 65.9375, z: 80.5 } };
  const volume = { cells: [cell(-5, 65, 80, 'dirt_path'), cell(-5, 66, 81, 'grass_block')],
    stats: { unloadedChunks: 1 } };
  const action = async (name, args) => {
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, landing);
    return { arrived: true, position: [-4.5, 67, 81.5] };
  };
  assert.equal(await stepOut(action, player, [], undefined, 'elevation', new Set(), undefined, undefined, 90,
    { volume, exactTargets: [landing] }), true);
});

test('a timber scout can start a route while standing on the surveyed top of mud (N3aGgN)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const landing = [-15, 70, 96];
  const player = { inWorld: true, onGround: true, inWater: false, health: 20,
    position: { x: -15.5, y: 69.875, z: 96.5 } };
  const volume = { cells: [cell(-16, 68, 96, 'mud'), cell(-16, 69, 96, 'mud'),
    cell(-15, 68, 96, 'mud'), cell(-15, 69, 96, 'mud')], stats: { unloadedChunks: 0 } };
  const action = async (name, args) => {
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, landing);
    return { arrived: true, position: [-14.5, 69.875, 96.5] };
  };
  assert.equal(await stepOut(action, player, [], undefined, 'surface', new Set(), undefined, undefined, 90,
    { volume, exactTargets: [landing] }), true);
});

test('a player caught in a fence corner can clear the overlapping post without cutting adjacent posts', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [-51, 86, 83];
  const landing = [-50, 86, 83];
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: -50.925, y: 86, z: 83.075 } };
  const cells = [cell(-51, 85, 83, 'grass_block'), cell(-51, 86, 83, 'oak_fence'),
    cell(-50, 85, 83, 'grass_block'), cell(-51, 86, 82, 'oak_fence')];
  for (const [reason, clearsPost, target] of [
    [`stuck: blocked by minecraft:oak_fence at ${start} (feet)`, true, landing],
    ['timed out 1.49 blocks away', true, landing],
    ['stuck: blocked by minecraft:oak_fence at -51,86,82 (feet)', false, landing],
    [undefined, true, [-40, 86, 83]],
  ]) {
    let aimed;
    let broken = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_blocks': return { cells, stats: { unloadedChunks: 0 } };
        case 'go_to':
          assert.ok(reason, 'There is no planned walk to the disconnected target');
          return { arrived: false, position: Object.values(player.position), reason };
        case 'observe': return { ...player, crosshair: aimed && { pos: aimed, block: 'minecraft:oak_fence' } };
        case 'look': aimed = args.at; return {};
        case 'get_inventory': return { slots: [] };
        case 'break_block':
          assert.deepEqual(args.pos, start);
          broken = true;
          return { broken: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await stepOut(action, player, [start], target, 'surface', undefined, undefined, undefined,
      undefined, { exactTargets: [target] }), clearsPost);
    assert.equal(broken, clearsPost);
  }
});

test('a false drop warning at a verified uphill stair allows a bounded jump', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [169, 63, 8];
  const stair = [169, 64, 7];
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: 169.566, y: 63, z: 8.505 } };
  const cells = [cell(169, 62, 8, 'netherrack'), cell(169, 63, 7, 'netherrack')];
  let jumped = false;
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, stair);
      return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped',
        position: Object.values(player.position) };
    }
    if (name === 'move') {
      assert.equal(jumped, false);
      assert.equal(args.jump, true);
      assert.equal(args.forward, true);
      assert.equal(args.ticks, 6);
      jumped = true;
      return {};
    }
    assert.equal(name, 'observe');
    return jumped ? { ...player, position: { x: 169.566, y: 64, z: 7.604 } } : player;
  };
  assert.equal(await stepOut(action, player, [start], stair, 'iron', new Set(),
    undefined, undefined, 30, { exactTargets: [stair] }), true);
  assert.equal(jumped, true);
});

test('an uphill jump is skipped when the latest survey shows the landing is blocked', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const stair = [169, 64, 7];
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 169.5, y: 63, z: 8.5 } };
  const cells = [cell(169, 62, 8, 'netherrack'), cell(169, 63, 7, 'netherrack')];
  let surveys = 0;
  const action = async name => {
    if (name === 'get_blocks') {
      return { cells: ++surveys === 1 ? cells : [...cells, cell(169, 65, 7, 'netherrack')],
        stats: { unloadedChunks: 0 } };
    }
    if (name === 'go_to') return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped' };
    assert.equal(name, 'observe');
    return player;
  };
  assert.equal(await stepOut(action, player, [], stair, 'iron', new Set(), undefined, undefined, 30,
    { exactTargets: [stair] }), false);
  assert.equal(surveys, 2);
});

test('a long return after feeding plans for dusk before it takes the exposed route', async () => {
  const { careReturnNeedsCover } = await import('./expedition-home.mjs');
  const native = { dimension: 'minecraft:overworld', position: { x: 190.35, y: 74, z: 119.5 }, timeOfDay: 13_628 };
  const bed = [-12, 63, -6];
  assert.equal(careReturnNeedsCover(native, bed), true);
  assert.equal(careReturnNeedsCover({ ...native, timeOfDay: 11_000 }, bed), true);
  assert.equal(careReturnNeedsCover({ ...native, timeOfDay: 6_000 }, bed), false);
  assert.equal(careReturnNeedsCover({ ...native, timeOfDay: 23_700 }, bed), false);
  assert.equal(careReturnNeedsCover(native, [183, 76, 119]), false);
});

test('the sheep scout takes another route after a drop guard stops a step (hjGb9g)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [-36, 69, 58];
  const stoppedStep = [-36, 68, 59];
  const alternate = [-37, 70, 58];
  const sheep = [-26.85, 64, 83.65];
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: -35.491332604155325, y: 69, z: 58.50115316031709 } };
  const cells = [cell(-36, 68, 58), cell(-36, 67, 59), cell(-37, 69, 58),
    cell(-37, 68, 59), cell(-37, 67, 60), cell(-37, 66, 61)];
  const requests = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells };
    assert.equal(name, 'go_to');
    requests.push(args.pos);
    if (requests.length === 1) {
      return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped',
        position: [-35.44, 69, 59.11] };
    }
    return { arrived: true, position: [-36.5, 70, 58.5] };
  };
  const rejected = new Set();
  const moved = await stepOut(action, player, [start], sheep, undefined, rejected);
  assert.deepEqual(requests, [stoppedStep]);
  assert.equal(moved, false, 'the 0.61-block movement ended at the rim');
  await stepOut(action, player, [start], sheep, undefined, rejected);
  assert.deepEqual(requests, [stoppedStep, alternate]);
});

test('the sheep scout waits for its only dry descent instead of rejecting it at the rim', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = { x: 306.65, y: 67, z: 438.5 };
  const landing = [307, 66, 438];
  const ground = [cell(306, 66, 438), cell(307, 65, 438), cell(306, 64, 439)];
  const player = { position: start, onGround: true, inWorld: true, health: 11 };
  const observations = [
    { ...player, position: { x: 307.34, y: 67, z: 438.54 } },
    { ...player, onGround: false, position: { x: 307.43, y: 66.77, z: 438.55 } },
    { ...player, position: { x: 307.5, y: 66, z: 438.55 } },
  ];
  const rejected = new Set();
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'observe') return observations.shift();
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, landing);
    return { arrived: true, position: [307.23, 67, 438.54] };
  };
  assert.equal(await stepOut(action, player, [], [335.31, 65, 464.24], undefined, rejected), true);
  assert.equal(observations.length, 0);
  assert.equal(rejected.size, 0);
});

test('the scout finishes a surveyed one-block descent after the drop guard stops at its rim (y4Qqxr)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [-12, 99, -56];
  const landing = [-12, 98, -57];
  const sheep = [-5.06, 82, -63.5];
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: -11.53687218798202, y: 99, z: -55.498125747538276 } };
  const rim = { x: -11.558061466941147, y: 99, z: -56.28187119131031 };
  const ground = [cell(-12, 98, -56, 'grass_block'), cell(-12, 99, -56, 'leaf_litter')];
  const floor = cell(-12, 97, -57, 'grass_block');
  for (const floorStillPresent of [true, false]) {
    const rejected = new Set();
    let nudged = false;
    const action = async (name, args) => {
      if (name === 'get_blocks') {
        const cells = args.center[1] === 99 || floorStillPresent ? [...ground, floor] : ground;
        return { cells, stats: { unloadedChunks: 0 } };
      }
      if (name === 'go_to') {
        assert.deepEqual(args.pos, landing);
        return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped',
          position: [-11.57, 99, -56.12], player: { onGround: true } };
      }
      if (name === 'move') {
        assert.ok(floorStillPresent);
        assert.equal(args.forward, true);
        assert.equal(args.ticks, 1);
        assert.ok(Math.abs(args.yaw + 165) < 1);
        nudged = true;
        return {};
      }
      assert.equal(name, 'observe');
      return { ...player, position: nudged ? { x: -11.54, y: 98, z: -56.5 } : rim };
    };
    assert.equal(await stepOut(action, player, [start], sheep, 'elevation', rejected), floorStillPresent);
    assert.equal(nudged, floorStillPresent);
    assert.equal(rejected.size, floorStillPresent ? 0 : 1);
  }
});

test('a wool scout keeps a descent that settles after a drop stop (GnFOst)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [-76, 93, -17];
  const landing = [-76, 91, -19];
  const sheep = [-75.77, 88, -19.58];
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: -75.42449812158662, y: 93, z: -16.508799939871242 } };
  const ground = [cell(-76, 92, -17, 'grass_block'), cell(-76, 91, -18, 'grass_block'),
    cell(-76, 90, -19, 'grass_block'), cell(-76, 87, -20, 'grass_block')];
  const rim = { x: -75.48591798333436, y: 92, z: -18.12982915950713 };
  const settled = [
    { x: -75.4993928659506, y: 91, z: -18.485363095390998 },
    { x: -75.49971822144093, y: 91, z: -18.49394757967434 },
  ];
  for (const reachesLanding of [true, false]) {
    let polls = 0;
    const rejected = new Set();
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells: ground, stats: { unloadedChunks: 0 } };
      if (name === 'go_to') {
        assert.deepEqual(args.pos, landing);
        return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped',
          position: [-75.49, 92, -18.13], player: { onGround: true } };
      }
      assert.equal(name, 'observe', 'confirm the landing without more movement input');
      const position = reachesLanding && polls > 0 ? settled[Math.min(polls - 1, 1)] : rim;
      polls++;
      return { ...player, position };
    };
    assert.equal(await stepOut(action, player, [start], sheep, 'elevation', rejected, undefined, undefined, 22),
      reachesLanding);
    assert.equal(rejected.size, reachesLanding ? 0 : 1);
  }
});

test('an exhausted quarry remains skipped after reattachment until its blocked footing changes', async () => {
  const { quarryFooting, repeatedQuarryEntrance } = await import('./expedition-home.mjs');
  const entrance = [911, 73, 205];
  const blockedAt = [915, 66, 208];
  let blocks = [cell(915, 65, 208, 'stone'), cell(916, 66, 208, 'water')];
  const action = async (name, args) => {
    assert.equal(name, 'get_blocks');
    assert.deepEqual(args.center, blockedAt);
    return { cells: blocks };
  };
  const restored = JSON.parse(JSON.stringify([{ entrance, blockedAt, footing: await quarryFooting(action, blockedAt) }]));
  blocks = blocks.toReversed();
  assert.equal(await repeatedQuarryEntrance(action, [913, 73, 205], restored), true);
  assert.equal(await repeatedQuarryEntrance(action, [919, 73, 205], restored), false);
  blocks = blocks.filter(block => block.b !== 'minecraft:water');
  assert.equal(await repeatedQuarryEntrance(action, entrance, restored), false);
});

test('reattaching after the iron kit was earned does not start mining again', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const calls = [];
  const action = async name => {
    calls.push(name);
    return { slots: ['iron_pickaxe', 'bucket', 'shield'].map(item => ({ id: `minecraft:${item}`, count: 1 })) };
  };
  await earnIronKit(action, () => assert.fail('kit is already earned'), { bed: [0, 60, 0] });
  assert.deepEqual(calls, ['get_inventory']);
});

test('a portal-first route can leave with a durable stone pickaxe and the earned Nether kit', async () => {
  const { earnIronKit, ironOreAlreadyEarned } = await import('./expedition-home.mjs');
  const inventory = { slots: [
    { id: 'minecraft:stone_pickaxe', count: 1, maxDamage: 131, damage: 60 },
    ...['water_bucket', 'shield', 'flint_and_steel'].map(item => ({ id: `minecraft:${item}`, count: 1 })),
  ] };
  const policy = { reserveIgnitionIron: true, deferIronPickaxe: true };
  const action = async name => {
    assert.equal(name, 'get_inventory', 'the portal-first kit needs no new ore');
    return inventory;
  };
  assert.equal(ironOreAlreadyEarned(inventory, { reserveIgnitionIron: true }), false);
  assert.equal(ironOreAlreadyEarned(inventory, policy), true);
  await earnIronKit(action, () => assert.fail('kit is already earned'), { bed: [0, 60, 0] }, policy);
  assert.equal(ironOreAlreadyEarned({ slots: inventory.slots.slice(0, -1) }, policy), false);
  assert.equal(ironOreAlreadyEarned({ slots: [{ ...inventory.slots[0], damage: 100 },
    ...inventory.slots.slice(1)] }, policy), false);
});

test('iron scouting recovers under cover after critical daylight arrow damage', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const resumed = new Error('Recovered and returned to the iron work loop');
  const start = [0, 64, 0];
  const cover = [2, 64, 0];
  const area = [cell(0, 63, 0), cell(1, 63, 0), cell(2, 63, 0), cell(2, 66, 0),
    cell(3, 64, 0), cell(3, 65, 0), cell(2, 64, 1), cell(2, 65, 1)];
  let at = start;
  let observationsInCover = 0;
  let surveyedCover = false;
  let recoilSettled = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        if (observationsInCover >= 3) throw resumed;
        return { slots: [] };
      case 'observe':
        if (at === cover) observationsInCover++;
        return { inWorld: true, onGround: recoilSettled, health: observationsInCover >= 3 ? 8.2 : 3.2, food: 20,
          gameTime: 75_400, timeOfDay: 5_400, threats: [],
          position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 } };
      case 'stop':
        assert.equal(at, start);
        recoilSettled = true;
        return {};
      case 'get_blocks':
        assert.ok(recoilSettled, 'The scout should wait for grounded footing after knockback');
        if (!surveyedCover) {
          assert.deepEqual(args.size, [19, 9, 19], 'A wounded scout should look for cover before resuming iron travel');
          surveyedCover = true;
        }
        return { cells: area };
      case 'go_to':
        assert.deepEqual(args.pos, cover);
        at = cover;
        return { arrived: true, position: cover };
      default: assert.fail(name);
    }
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('No recipe has ingredients'), { bed: [-50, 64, 0] }),
    error => error === resumed);
  assert.equal(at, cover);
});

test('iron work sleeps before a nighttime forage when the player has no meal', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const resumed = new Error('Companion checked after dawn');
  const bed = [2, 1, 0];
  let slept = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', health: 20, food: 17,
        position: { x: 0.5, y: 1, z: 0.5 }, timeOfDay: slept ? 20 : 15_000, gameTime: 26_000 };
      case 'get_blocks': return { cells: [cell(...bed, 'red_bed')] };
      case 'interact_block':
        assert.deepEqual(args.pos, bed);
        slept = true;
        return { screenOpened: 'InBedChatScreen' };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('No recipe has ingredients'), { bed }, {
    checkCompanion: async player => {
      assert.equal(player.timeOfDay, 20, 'An available bed should come before the nighttime care search');
      throw resumed;
    },
  }), error => error === resumed);
});

test('a hungry miner collects food and keeps the original dog’s portion', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const mutton = { slot: 1, id: 'minecraft:mutton', count: 2 };
  const resumed = new Error('Resumed with one portion in reserve');
  let collected = false;
  let ate = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        if (ate) throw resumed;
        return { slots: collected ? [mutton] : [] };
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', health: 20, food: 14,
        position: { x: 0.5, y: 64, z: 0.5 }, timeOfDay: 300, gameTime: 26_000 };
      case 'get_entities': return { entities: [{ id: 14, item: mutton, distance: 2, pos: [2, 64, 0] }] };
      case 'go_to':
        assert.equal(args.entityId, 14);
        collected = true;
        return { arrived: true };
      case 'look': return {};
      case 'select_slot': return { mainHand: mutton };
      case 'use_item':
        ate = true;
        return { completed: true, food: 16 };
      default: assert.fail(name);
    }
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('No recipe has ingredients'), { bed: [0, 64, 0] },
    { reserveCompanionMeal: true }), error => error === resumed);
  assert.ok(collected && ate);
});

test('a healthy Survival pair can stay in the field after a late quarry meal', async () => {
  const { quarryMealNeedsCamp } = await import('./expedition-home.mjs');
  const player = { timeOfDay: 19_478, inWorld: true, onGround: true, health: 20, threats: [] };
  const dog = { health: 12, distance: 0.85 };
  assert.equal(quarryMealNeedsCamp(player, dog), true);
  assert.equal(quarryMealNeedsCamp(player, dog, { fieldWork: true }), false);
  assert.equal(quarryMealNeedsCamp(player, { ...dog, health: 8 }, { fieldWork: true }), true);
  assert.equal(quarryMealNeedsCamp({ ...player, health: 12 }, dog, { fieldWork: true }), true);
  assert.equal(quarryMealNeedsCamp(player, { ...dog, recentlyHurt: true }, { fieldWork: true }), true);
});

test('iron work returns to camp after feeding the injured companion before spending another portion', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const checkedAt = [];
  let caredFor = false;
  let x = 0;
  let gameTime = 0;
  const atCamp = new Error('The companion was checked again at camp');
  const action = async name => {
    switch (name) {
      case 'get_inventory': return { slots: [] };
      case 'observe':
        gameTime += 50;
        return { inWorld: true, position: { x: x + 0.5, y: 1, z: 0.5 }, health: 20, food: 20, gameTime };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const policy = {
    checkCompanion: async () => {
      checkedAt.push(x);
      if (x === 8) throw atCamp;
      return 'care';
    },
    tendCompanion: async () => {
      assert.equal(x, 0);
      assert.equal(caredFor, false);
      caredFor = true;
      return true;
    },
    returnAfterCare: async () => {
      assert.ok(caredFor);
      assert.equal(x, 0);
      x = 8;
    },
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('No recipe has ingredients'), {
    bed: [8, 1, 0],
  }, policy), error => error === atCamp);
  assert.deepEqual(checkedAt, [0, 8]);
});

test('companion meals do not erase the iron search history', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  let x = 0;
  let gameTime = 0;
  let checks = 0;
  let meals = 0;
  const digging = new Error('Reached the supported staircase fallback');
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [pickaxe], mainHand: pickaxe };
      case 'observe':
        gameTime += 50;
        return { inWorld: true, onGround: true, position: { x: x + 0.5, y: 1, z: 0.5 },
          health: 20, food: 20, gameTime };
      case 'get_blocks': return { cells: Array.from({ length: 23 }, (_, offset) => cell(x + offset - 11, 0, 0)) };
      case 'go_to':
        x = args.pos[0];
        return { arrived: true, position: args.pos };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('No recipe has ingredients'), { bed: [0, 1, 0] }, {
    checkCompanion: async () => ++checks % 4 === 0 ? 'care' : null,
    tendCompanion: async () => { meals++; return false; },
    chooseWork: async (_player, _progress, fallback) => {
      if (fallback === 'quarry') throw digging;
      return fallback;
    },
  }), error => error === digging);
  assert.ok(meals >= 2);
});

test('quarry care reuses the stairs after feeding and keeps a hungry player on the surface', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const entry = [0, 64, 0];
  const landing = [1, 63, 0];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const cases = [
    { returnHome: false, carePosition: entry, expectedWalks: [entry, landing] },
    { returnHome: true, carePosition: entry, expectedWalks: [entry] },
    { returnHome: true, carePosition: landing, expectedWalks: [entry, entry] },
    { returnHome: 'deferred', carePosition: entry, expectedWalks: [entry] },
  ];
  for (const { returnHome, carePosition, expectedWalks } of cases) {
    const endpoint = new Error('Reached the next care decision');
    const deferred = returnHome === 'deferred';
    const walks = [];
    const saves = [];
    let position = landing;
    let cared = false;
    let gameTime = 0;
    const action = async (name, args) => {
      if (name === 'observe') {
        const [x, y, z] = position;
        return { inWorld: true, onGround: true, health: 20, food: deferred && cared ? 13 : 20, gameTime: gameTime += 50,
          position: { x: x + 0.5, y, z: z + 0.5 } };
      }
      if (name === 'get_inventory') return { slots: [pickaxe], mainHand: pickaxe };
      if (name === 'get_blocks') return { cells: [cell(0, 63, 0, 'stone'), cell(1, 62, 0, 'granite')] };
      if (name === 'get_entities' && deferred && cared) {
        assert.deepEqual(position, entry, 'Search for food before reentering the old stairs');
        throw endpoint;
      }
      if (name === 'go_to') {
        position = args.pos;
        walks.push(position);
        return { arrived: true, position };
      }
      assert.fail(name);
    };
    await assert.rejects(earnIronKit(action, () => assert.fail('No ore to smelt'), { bed: [-20, 64, 0] }, {
      resumeQuarry: [entry],
      resumeQuarryLanding: landing,
      checkCompanion: async () => {
        if (cared) {
          if (deferred) return null;
          throw endpoint;
        }
        return 'care';
      },
      tendCompanion: async ({ quarryEntrance } = {}) => {
        assert.deepEqual(position, entry);
        assert.deepEqual(quarryEntrance, entry, 'Keep the surface entrance available after clearing the mining route');
        position = carePosition;
        cared = true;
        return returnHome;
      },
      returnAfterCare: async () => {
        assert.equal(returnHome, true);
        assert.deepEqual(position, entry, 'Use the known stairs if feeding took the player back below the quarry entrance');
        throw endpoint;
      },
      saveQuarry: async (stairs, at, reenter) => saves.push([[...stairs], at, Boolean(reenter)]),
    }), error => error === endpoint);
    assert.deepEqual(walks, expectedWalks);
    const savesAfterCare = returnHome === true ? [[[], undefined, false]] : [[[entry], landing, true]];
    if (returnHome === false) savesAfterCare.push([[entry], landing, false]);
    assert.deepEqual(saves, [[[entry, landing], undefined, false], ...savesAfterCare]);
  }
});

test('a handoff during companion care climbs from the current stair without going deeper', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const entrance = [0, 66, 0];
  const middle = [1, 65, 0];
  const landing = [2, 64, 0];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const reachedSurface = new Error('Reached the next companion check');
  const walks = [];
  const saves = [];
  let position = middle;
  const action = async (name, args) => {
    if (name === 'observe') {
      const [x, y, z] = position;
      return { inWorld: true, onGround: true, health: 20, food: 20, gameTime: 120,
        position: { x: x + 0.5, y, z: z + 0.5 } };
    }
    if (name === 'get_inventory') return { slots: [pickaxe], mainHand: pickaxe };
    assert.equal(name, 'go_to');
    position = args.pos;
    walks.push(position);
    return { arrived: true, position };
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('No ore to smelt'), { bed: [-20, 66, 0] }, {
    resumeQuarry: [entrance, middle, landing],
    checkCompanion: async () => { throw reachedSurface; },
    saveQuarry: async route => { saves.push([...route]); },
  }), error => error === reachedSurface);
  assert.deepEqual(walks, [entrance]);
  assert.deepEqual(saves, [[]]);
});

test('a new dry quarry stair keeps the iron search going after repeated care turns', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const entry = [0, 64, 0];
  const landing = [1, 63, 0];
  const next = [2, 62, 0];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const continued = new Error('Continued working from the new stair');
  const walks = [];
  let position = landing;
  let gameTime = 0;
  let checks = 0;
  let savedNewLanding = false;
  const action = async (name, args) => {
    if (name === 'observe') {
      const [x, y, z] = position;
      return { inWorld: true, onGround: true, health: 20, food: 20, gameTime: gameTime += 50,
        position: { x: x + 0.5, y, z: z + 0.5 } };
    }
    if (name === 'get_inventory') return { slots: [pickaxe], mainHand: pickaxe };
    if (name === 'get_blocks') {
      return { cells: [cell(0, 63, 0, 'stone'), cell(1, 62, 0, 'granite'), cell(2, 61, 0, 'granite')] };
    }
    if (name === 'go_to') {
      position = args.pos;
      walks.push(position);
      return { arrived: true, position };
    }
    assert.fail(name);
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('No ore to smelt'), { bed: [-20, 64, 0] }, {
    resumeQuarry: [entry],
    resumeQuarryLanding: landing,
    checkCompanion: async () => {
      if (savedNewLanding) throw continued;
      if (++checks < 190) return 'regrouped';
    },
    saveQuarry: async (_, at) => { if (String(at) === String(next)) savedNewLanding = true; },
  }), error => error === continued);
  assert.deepEqual(walks, [next]);
});

test('a reachable Mushroom eats at the quarry landing before any return climb', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const entry = [0, 64, 0];
  const landing = [1, 63, 0];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const meal = { id: 'minecraft:mutton', slot: 1, count: 1 };
  for (const fedInPlace of [false, true]) {
    for (const returnHome of [false, true]) {
      const endpoint = new Error('Reached the next care decision');
      const events = [];
      let position = landing;
      let cared = false;
      let gameTime = 0;
      const action = async (name, args) => {
        if (name === 'observe') {
          const [x, y, z] = position;
          return { inWorld: true, onGround: true, health: 20, food: 20, gameTime: gameTime += 50,
            position: { x: x + 0.5, y, z: z + 0.5 } };
        }
        if (name === 'get_inventory') return { slots: [pickaxe, meal], mainHand: pickaxe };
        if (name === 'get_blocks') return { cells: [cell(0, 63, 0, 'stone'), cell(1, 62, 0, 'granite')] };
        assert.equal(name, 'go_to');
        position = args.pos;
        events.push(position[1] === entry[1] ? 'climb' : 'descend');
        return { arrived: true, position };
      };
      await assert.rejects(earnIronKit(action, () => assert.fail('No ore to smelt'), { bed: [-20, 64, 0] }, {
        resumeQuarry: [entry],
        resumeQuarryLanding: landing,
        checkCompanion: async () => {
          if (cared) throw endpoint;
          return 'care';
        },
        tendCompanion: async ({ inQuarry } = {}) => {
          if (inQuarry) {
            assert.deepEqual(position, landing);
            events.push('offer');
            if (!fedInPlace) return undefined;
          } else {
            assert.deepEqual(position, entry);
            events.push('forage');
          }
          cared = true;
          return returnHome;
        },
        returnAfterCare: async () => { events.push('return'); throw endpoint; },
      }), error => error === endpoint);
      const expected = ['offer'];
      if (!fedInPlace) expected.push('climb', 'forage');
      if (returnHome) expected.push(...(fedInPlace ? ['climb', 'return'] : ['return']));
      else if (!fedInPlace) expected.push('descend');
      assert.deepEqual(events, expected);
    }
  }
});

test('five spare sticks and a camp workbench avoid a timber trip for a portable table', async () => {
  const { prepareQuarryCraftingAtCamp } = await import('./expedition-home.mjs');
  const bed = [0, 64, 0];
  const table = [1, 64, 0];
  const observations = [];
  const action = async (name, args) => {
    observations.push(name);
    if (name === 'get_inventory') return { slots: [
      { id: 'minecraft:stick', count: 5, slot: 0 },
      { id: 'minecraft:oak_planks', count: 1, slot: 1 },
    ] };
    if (name === 'get_blocks') {
      assert.deepEqual(args.center, table);
      return { cells: [cell(...table, 'crafting_table')] };
    }
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 } };
    if (name === 'scan_blocks') return { matches: [] };
    assert.fail(name);
  };
  assert.equal(await prepareQuarryCraftingAtCamp(action, async () => assert.fail('The sticks are already packed'),
    { bed, table }, async () => assert.fail('An installed workbench and five sticks already cover the next pickaxe')), 'camp');
  assert.ok(observations.includes('get_blocks'), 'The controller did not verify the recorded workbench');
  assert.ok(!observations.includes('scan_blocks'), 'The controller looked for wood it did not need');
});

test('the quarry player takes a dry approach to pack the existing workbench before departure', async () => {
  const { prepareQuarryCraftingAtCamp } = await import('./expedition-home.mjs');
  const bed = [-103, 78, 183];
  const table = [-104, 78, 186];
  const slots = [{ id: 'minecraft:stick', count: 5 }];
  let position = [-107.5, 78, 181.5];
  let packed = false;
  const floor = Array.from({ length: 9 }, (_, x) =>
    Array.from({ length: 9 }, (_, z) => cell(-110 + x, 77, 180 + z, 'grass_block'))).flat();
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots };
    if (name === 'get_blocks') return { cells: [...floor, cell(...table, 'crafting_table')] };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20,
      position: { x: position[0], y: position[1], z: position[2] } };
    if (name === 'go_to') {
      assert.ok(args.pos, 'Use a surveyed landing to approach the workbench');
      position = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
      return { arrived: true, position };
    }
    assert.fail(name);
  };
  const packWorkbench = async pos => {
    assert.deepEqual(pos, table);
    assert.ok(Math.hypot(position[0] - table[0] - 0.5, position[2] - table[2] - 0.5) <= 2.5);
    slots.push({ id: 'minecraft:crafting_table', count: 1 });
    packed = true;
  };
  assert.equal(await prepareQuarryCraftingAtCamp(action, () => assert.fail('Use the existing table'), { bed, table },
    undefined, { packWorkbench }), 'portable');
  assert.ok(packed);
});

test('a long quarry trip packs a field workbench when timber can be restocked safely', async () => {
  const { prepareQuarryCraftingAtCamp } = await import('./expedition-home.mjs');
  const bed = [0, 64, 0];
  const table = [1, 64, 0];
  const slots = [{ id: 'minecraft:stick', count: 5, slot: 0 }];
  const actions = [];
  const action = async name => {
    if (name === 'get_inventory') return { slots };
    if (name === 'get_blocks') return { cells: [cell(...table, 'crafting_table')] };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 } };
    assert.fail(name);
  };
  const craft = async item => {
    assert.equal(item, 'minecraft:crafting_table');
    actions.push(item);
    slots.push({ id: item, count: 1, slot: 2 });
  };
  const restock = async needed => {
    assert.equal(needed, 4);
    actions.push('restock');
    slots.push({ id: 'minecraft:oak_planks', count: 4, slot: 1 });
    return true;
  };
  assert.equal(await prepareQuarryCraftingAtCamp(action, craft, { bed, table }, restock, { preferPortable: true }), 'portable');
  assert.deepEqual(actions, ['restock', 'minecraft:crafting_table']);
});

test('a worn pick with no field table or planks is replaced at the established camp table', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const worn = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131, damage: 124 };
  const slots = [worn, { id: 'minecraft:cobblestone', slot: 1, count: 16 }, { id: 'minecraft:stick', slot: 2, count: 2 }];
  const bed = [0, 64, 0];
  const table = [1, 64, 0];
  const events = [];
  const restored = new Error('The replacement pick is ready at camp');
  let at = [20, 64, 0];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots, mainHand: worn };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20,
        gameTime: events.length ? 160 : 100, position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 } };
      case 'get_blocks':
        assert.deepEqual(args.center, table);
        return { cells: [cell(...table, 'crafting_table')] };
      case 'interact_block':
        assert.deepEqual(args.pos, table);
        events.push('open');
        return { screenOpened: 'CraftingScreen' };
      case 'stop': return {};
      case 'select_slot': return { mainHand: slots.find(stack => stack.slot === args.slot) };
      default: assert.fail(name);
    }
  };
  const craft = async item => {
    assert.equal(item, worn.id);
    events.push('craft');
    slots.push({ ...worn, slot: 3, damage: 0 });
  };
  await assert.rejects(earnIronKit(action, craft, { bed, table }, {
    async returnForTools() {
      events.push('return');
      at = bed;
    },
    async checkCompanion() {
      if (events.includes('craft')) throw restored;
    },
  }), error => error === restored);
  assert.deepEqual(events, ['return', 'open', 'craft']);
});

test('a worn pick is replaced and its workbench packed before returning to the same quarry', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const entrance = [0, 64, 0];
  const landing = [1, 63, 0];
  const worn = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131, damage: 124 };
  const fresh = { ...worn, slot: 1, damage: 0 };
  const table = { id: 'minecraft:crafting_table', slot: 4, count: 1 };
  for (const fromSurface of [false, true]) {
    const resume = new Error('Back at the original landing with a fresh pick');
    let at = fromSurface ? entrance : landing;
    let mainHand = worn;
    const slots = [worn, { id: 'minecraft:cobblestone', slot: 2, count: 32 },
      { id: 'minecraft:oak_planks', slot: 3, count: fromSurface ? 1 : 6 },
      { id: 'minecraft:stick', slot: 5, count: 2 }];
    if (fromSurface) slots.push(table);
    const walked = [];
    const saves = [];
    let packed = false;
    let placedTable;
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, gameTime: at === landing ? 80 : 120,
          position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 } };
        case 'get_inventory': return { slots, mainHand };
        case 'get_blocks':
          if (placedTable && String(args.center) === String(placedTable)) {
            return { cells: [cell(...placedTable, 'crafting_table')] };
          }
          return { cells: [cell(0, 63, 0, 'stone'), cell(1, 62, 0, 'stone'), cell(0, 63, 2, 'stone')] };
        case 'select_slot': mainHand = slots.find(stack => stack.slot === args.slot); return { mainHand };
        case 'place_block':
          assert.deepEqual(args.pos, [0, 64, 2], 'Keep the entrance and staircase clear');
          assert.ok(slots.includes(table));
          placedTable = args.pos;
          slots.splice(slots.indexOf(table), 1);
          return { placed: true, blockAtPos: table.id };
        case 'interact_block': return { screenOpened: 'CraftingScreen' };
        case 'stop': return {};
        case 'go_to':
          at = String(args.pos) === String(entrance) ? entrance : landing;
          walked.push(at);
          return { arrived: true, position: at };
        default: assert.fail(name);
      }
    };
    const craft = async item => {
      assert.equal(at, entrance);
      if (item === table.id) {
        assert.ok(!fromSurface, 'A carried workbench should be reused');
        slots.push(table);
      }
      else if (item === fresh.id) slots.push(fresh);
      else assert.fail(item);
    };
    await assert.rejects(earnIronKit(action, craft, { bed: [-10, 64, 0] }, {
      resumeQuarry: [entrance], resumeQuarryLanding: landing, reenterQuarry: fromSurface,
      checkCompanion: async () => {},
      packFieldWorkbench: async pos => {
        assert.deepEqual(pos, [0, 64, 2]);
        assert.equal(at, entrance);
        assert.ok(!slots.includes(table));
        placedTable = undefined;
        slots.push(table);
        packed = true;
      },
      saveQuarry: async (route, lower, reenter) => {
        saves.push([[...route], lower, Boolean(reenter)]);
        if (!reenter) {
          assert.equal(at, landing);
          assert.equal(mainHand, fresh);
          assert.ok(packed && slots.includes(table));
          throw resume;
        }
      },
      saveExhaustedQuarries: async () => assert.fail('A worn pick does not exhaust the quarry'),
    }), error => error === resume);
    assert.deepEqual(walked, fromSurface ? [landing] : [entrance, landing]);
    assert.deepEqual(saves, fromSurface ? [[[entrance], landing, false]]
      : [[[entrance], landing, true], [[entrance], landing, false]]);
  }
});

test('reentering a quarry can recover from drift across dry footing', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const entrance = [0, 64, 0];
  const first = [1, 63, 0];
  const second = [2, 62, 0];
  const landing = [3, 61, 0];
  const side = [1, 63, 1];
  const stairs = [entrance, first, second];
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  for (const drift of ['downhill', 'water', 'side']) {
    const wet = drift === 'water';
    const surface = [cell(0, 63, 0, 'stone'), cell(1, 62, 0, 'stone'), cell(2, 61, 0, 'stone'),
      cell(3, 60, 0, 'stone'), ...(wet ? [cell(2, 62, 0, 'water')] : []),
      ...(drift === 'side' ? [cell(1, 62, 1, 'stone')] : [])];
    const reachedIronSearch = new Error('Reached iron work');
    const walks = [];
    const saves = [];
    let at = entrance;
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells: surface };
      if (name === 'get_inventory') return { slots: [pickaxe], mainHand: pickaxe };
      if (name === 'observe') return { inWorld: true, onGround: true, inWater: wet && at === second,
        health: 20, food: 20, gameTime: 100, position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 } };
      assert.equal(name, 'go_to');
      walks.push(args.pos);
      at = walks.length === 1 ? drift === 'side' ? side : second : args.pos;
      return { arrived: true, position: at };
    };
    await assert.rejects(earnIronKit(action, () => assert.fail('No ore to smelt'), { bed: [-20, 64, 0] }, {
      resumeQuarry: stairs,
      resumeQuarryLanding: landing,
      reenterQuarry: true,
      checkCompanion: async () => { throw reachedIronSearch; },
      saveQuarry: async (route, at) => saves.push([[...route], at]),
    }), error => error === reachedIronSearch);
    assert.deepEqual(walks, wet ? [first] : drift === 'side' ? [first, first, second, landing] : [first, landing]);
    assert.deepEqual(saves, wet ? [[[], undefined]] : [[stairs, landing]]);
  }
});

for (const { height, damage } of [{ height: 85, damage: 0 }, { height: 75, damage: 65 }]) test(
  `the first iron quarry scouts downhill from Y${height} before committing its pickaxe`, async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131, damage };
  const downhill = [-6, height - 6, 0];
  const terrain = [cell(0, height - 1, 0, 'stone')];
  for (let index = 1; index <= 6; index++) {
    terrain.push(cell(index, height - 1, 0, 'stone'), cell(-index, height - 1 - index, 0, 'grass_block'));
  }
  const foundLowerGround = new Error('Reached the supported foot of the hill');
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [pick], mainHand: pick };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, gameTime: 100,
        timeOfDay: 100, position: { x: 0.5, y: height, z: 0.5 } };
      case 'get_blocks': return { cells: terrain };
      case 'go_to':
        assert.deepEqual(args.pos, downhill);
        throw foundLowerGround;
      default: assert.fail(name);
    }
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('No ore to smelt'), { bed: [-20, height, 0] }),
    error => error === foundLowerGround);
});

test('a long quarry starts with a spare pick when materials and dry workspace are available', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const cases = [
    { height: 64, workspace: true, planks: 6, expectedSpare: true },
    { height: 35, workspace: true, planks: 6, expectedSpare: false },
    { height: 64, workspace: false, planks: 6, expectedSpare: false },
    { height: 64, workspace: true, portable: true, expectedSpare: true },
    { height: 64, workspace: true, planks: 3, used: 63, expectedSpare: false },
  ];
  for (const { height, workspace, expectedSpare, portable, planks, used = 18 } of cases) {
    const entered = new Error('Recorded the opening quarry stair');
    const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131, damage: used };
    const table = { id: 'minecraft:crafting_table', slot: 4, count: 1 };
    const slots = [pick, { id: 'minecraft:cobblestone', slot: 1, count: 16 },
      { id: 'minecraft:stick', slot: 3, count: 2 }];
    if (portable) slots.push(table);
    else slots.push({ id: 'minecraft:oak_planks', slot: 2, count: planks });
    let at = [0, height, 0];
    let mainHand = pick;
    let firstStair;
    let placedTable;
    const crafted = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, gameTime: 100,
          timeOfDay: 100, position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 } };
        case 'get_inventory': return { slots, mainHand };
        case 'get_blocks': {
          if (placedTable && String(args.center) === String(placedTable)) {
            return { cells: [cell(...placedTable, 'crafting_table')] };
          }
          const [x, y, z] = at;
          if (args.size[0] === 7) {
            firstStair = [x + 1, y - 1, z];
            return { cells: [cell(x, y - 1, z, 'stone'), cell(x + 1, y - 2, z, 'stone')] };
          }
          if (args.size[1] === 5) return { cells: workspace ? [cell(x, y - 1, z + 2, 'stone')] : [] };
          return { cells: Array.from({ length: 21 }, (_, i) => cell(x - 10 + i, y - 1, z, 'stone')) };
        }
        case 'select_slot': mainHand = slots.find(stack => stack.slot === args.slot); return { mainHand };
        case 'place_block':
          assert.ok(workspace);
          assert.notDeepEqual(args.pos, firstStair);
          placedTable = args.pos;
          return { placed: true, blockAtPos: table.id };
        case 'interact_block': return { screenOpened: 'CraftingScreen' };
        case 'stop': return {};
        case 'go_to': {
          if (args.pos[1] < height) {
            assert.deepEqual(args.pos, firstStair);
            assert.equal(slots.filter(item => item.id === pick.id).length, expectedSpare ? 2 : 1);
          }
          at = args.pos;
          return { arrived: true, position: at };
        }
        default: assert.fail(name);
      }
    };
    const craft = async item => {
      crafted.push(item);
      if (item === table.id) slots.push(table);
      else if (item === pick.id) slots.push({ ...pick, slot: 5, damage: 0 });
      else assert.fail(item);
    };
    await assert.rejects(earnIronKit(action, craft, { bed: [-50, height, 0] }, {
      chooseWork: async () => 'quarry',
      saveQuarry: async ([entry], landing) => {
        assert.equal(entry[1], height);
        assert.deepEqual(landing, firstStair);
        throw entered;
      },
    }), error => error === entered);
    assert.deepEqual(crafted, expectedSpare ? (portable ? [pick.id] : [table.id, pick.id]) : workspace ? [] : [table.id]);
  }
});

test('an open iron quarry can continue past the old height and staircase limits', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const pickaxe = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  for (const { oldLength, height } of [{ oldLength: 1, height: 20 }, { oldLength: 44, height: 30 }]) {
    const stairs = Array.from({ length: oldLength }, (_, index) => [index, height + oldLength - index, 0]);
    const landing = [oldLength, height, 0];
    const next = [oldLength + 1, height - 1, 0];
    const terrain = [...stairs, landing, next].map(([x, y, z]) => cell(x, y - 1, z, 'stone'));
    const descended = new Error('Recorded a deeper iron-quarry stair');
    let at = landing;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: [pickaxe], mainHand: pickaxe };
        case 'get_blocks': return { cells: terrain };
        case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, gameTime: 100,
          timeOfDay: 100, position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 } };
        case 'go_to':
          assert.deepEqual(args.pos, next);
          at = next;
          return { arrived: true, position: at };
        default: assert.fail(name);
      }
    };
    await assert.rejects(earnIronKit(action, () => assert.fail('No ore to smelt'), { bed: [-20, 64, 0] }, {
      resumeQuarry: stairs, resumeQuarryLanding: landing,
      saveQuarry: async (route, at) => {
        assert.deepEqual(route, [...stairs, landing]);
        assert.deepEqual(at, next);
        throw descended;
      },
    }), error => error === descended);
  }
});

test('an expedition with its portal kit already earned can craft a stone sword without another quarry trip', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const table = [2, 75, 164];
  const slots = [
    { id: 'minecraft:iron_pickaxe', count: 1, damage: 108, maxDamage: 250 },
    { id: 'minecraft:shield', count: 1 },
    { id: 'minecraft:water_bucket', count: 1 },
    { id: 'minecraft:flint_and_steel', count: 1 },
    { id: 'minecraft:cobblestone', count: 51 },
    { id: 'minecraft:oak_planks', count: 4 },
    { id: 'minecraft:stick', count: 6 },
    { id: 'minecraft:wooden_sword', count: 1, damage: 25, maxDamage: 59 },
    { id: 'minecraft:crafting_table', count: 1, slot: 0 },
  ];
  const crafted = [];
  let tablePlaced = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots };
      case 'select_slot': return { mainHand: slots.find(stack => stack.slot === args.slot) };
      case 'observe': return { position: { x: 0.5, y: 75, z: 164.5 }, onGround: true };
      case 'get_blocks': return { cells: tablePlaced && String(args.center) === String(table)
        ? [cell(...table, 'crafting_table')] : [cell(2, 74, 164)] };
      case 'place_block':
        assert.deepEqual(args.pos, table);
        tablePlaced = true;
        return { placed: true, blockAtPos: 'minecraft:crafting_table' };
      case 'interact_block':
        assert.deepEqual(args.pos, table);
        return { screenOpened: 'CraftingScreen' };
      case 'stop': return {};
      default: assert.fail(`Unexpected action before launch: ${name}`);
    }
  };
  const craft = async (id, count) => {
    crafted.push([id, count]);
    slots.push({ id, count, maxDamage: 131 });
  };
  const policy = { reserveIgnitionIron: true, makeExpeditionSword: true };
  await earnIronKit(action, craft, { bed: [0, 75, 164] }, policy);
  await earnIronKit(action, craft, { bed: [0, 75, 164] }, policy);
  assert.deepEqual(crafted, [['minecraft:stone_sword', 1]]);
});

for (const shelterDoor of [false, true]) test(`a field workbench ${shelterDoor ? 'outside a shelter' : 'in sight'} avoids a timber trip`, async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const table = [10, 76, 166];
  const stock = { slots: [
    { id: 'minecraft:iron_pickaxe', count: 1, maxDamage: 250 },
    { id: 'minecraft:shield', count: 1 },
    { id: 'minecraft:water_bucket', count: 1 },
    { id: 'minecraft:flint_and_steel', count: 1 },
    { id: 'minecraft:cobblestone', count: 51 },
    { id: 'minecraft:birch_planks', count: 1 },
    { id: 'minecraft:stick', count: 6 },
    { id: 'minecraft:wooden_sword', count: 1, damage: 25, maxDamage: 59 },
  ] };
  let aimedAt;
  let open = false;
  let doorOpen = false;
  let outside = !shelterDoor;
  const door = [11, 76, 165];
  const entrance = [11, 76, 166];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return stock;
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay: 10200,
        position: outside ? { x: 11.5, y: 76, z: 166.5 } : { x: 11.7, y: 76, z: 163.72 },
        crosshair: { pos: !outside && String(aimedAt) === String(table) ? [10, 76, 165] : aimedAt } };
      case 'get_blocks': return { cells: [cell(...table, 'crafting_table'), ...(shelterDoor ? [
        cell(...door, 'oak_door'), cell(11, 77, 165, 'oak_door'), cell(11, 75, 165, 'grass_block'),
        cell(11, 75, 166, 'grass_block'), cell(11, 75, 164, 'grass_block'), cell(11, 78, 163, 'cobblestone'),
        cell(10, 76, 165, 'cobblestone'),
      ] : [])] };
      case 'look':
        aimedAt = args.at;
        return {};
      case 'interact_block':
        if (String(args.pos) === String(door)) {
          doorOpen = true;
          return { success: true };
        }
        assert.deepEqual(args.pos, table);
        assert.ok(outside);
        open = true;
        return { screenOpened: 'CraftingScreen' };
      case 'go_to':
        assert.ok(shelterDoor);
        assert.deepEqual(args.pos, entrance);
        if (!doorOpen) return { arrived: false };
        outside = true;
        return { arrived: true };
      case 'stop':
        assert.equal(args.closeScreen, true);
        open = false;
        return {};
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const crafted = [];
  await earnIronKit(action, async (id, amount) => {
    assert.ok(open);
    crafted.push([id, amount]);
  }, { bed: [-7, 78, 156], table: [-6, 78, 155] }, {
    reserveIgnitionIron: true,
    makeExpeditionSword: true,
    restockIronWood: async () => assert.fail('Left a usable workbench to collect wood'),
    packFieldWorkbench: async () => assert.fail('Packed an existing workbench'),
  });
  assert.deepEqual(crafted, [['minecraft:stone_sword', 1]]);
  assert.equal(open, false);
});

test('the iron kit brings carried ore home before smelting it', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const home = new Error('Recorded raw iron at camp');
  const actions = [];
  const action = async name => {
    actions.push(name);
    assert.equal(name, 'get_inventory');
    return { slots: [{ id: 'minecraft:raw_iron', count: 1 }] };
  };
  await assert.rejects(earnIronKit(action, async () => assert.fail('Smelted before reaching camp'), { bed: [0, 1, 0] }, {
    bringFirstIronHome: async () => { throw home; },
  }), error => error === home);
  assert.deepEqual(actions, ['get_inventory', 'get_inventory']);
});

test('the shielded miner returns to the quarry that yielded iron before opening another', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const shield = { id: 'minecraft:shield', slot: 40, count: 1, maxDamage: 336 };
  const meal = { id: 'minecraft:mutton', slot: 3, count: 1 };
  const returned = new Error('Started by retracing the productive route');
  const previous = { stairs: [[10, 64, 0]], landing: [11, 63, 0], trail: [[0, 64, 0], [10, 64, 0]] };
  const action = async name => {
    if (name === 'get_inventory') return { slots: [pick, shield, meal], mainHand: pick };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 20,
      timeOfDay: 1_000, gameTime: 25_000, position: { x: 0.5, y: 64, z: 0.5 }, threats: [] };
    assert.fail(`Unexpected action before returning to the productive quarry: ${name}`);
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('No ore to smelt'), { bed: [0, 64, 0] }, {
    productiveQuarry: previous,
    approachProductiveQuarry: async route => {
      assert.deepEqual(route, previous);
      throw returned;
    },
  }), error => error === returned);
});

test('the exposed iron drill tries the accessible level and requires a native iron hit', async () => {
  const { sightExposedIron } = await import('./expedition-home.mjs');
  const buried = [12, 63, 107];
  const blocked = [20, 69, 107];
  const exposed = [20, 69, 106];
  const iron = 'minecraft:iron_ore';
  const attempts = [];
  let aimedAt;
  const action = async (name, args) => {
    if (name === 'scan_blocks') {
      return { matches: [{ name: iron, positions: [buried, exposed, blocked] }] };
    }
    if (name === 'look') {
      aimedAt = args.at;
      return;
    }
    assert.equal(name, 'observe');
    return {
      position: { x: 13.5, y: 69, z: 107.5 },
      crosshair: { block: aimedAt === exposed ? iron : 'minecraft:stone' },
    };
  };
  const walk = async (pos, stopDistance, options) => {
    assert.equal(stopDistance, 3);
    assert.deepEqual(options, { allowAlternate: true });
    attempts.push(pos);
    return true;
  };
  assert.equal(await sightExposedIron(action, walk), true);
  assert.deepEqual(attempts, [blocked, exposed]);
});

test('an empty quarry at the main ore level opens a supported horizontal branch', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const { quarryStep } = await import('./expedition-navigation.mjs');
  const entry = [0, 17, 0];
  const landing = [1, 16, 0];
  const branch = [2, 16, 0];
  const terrain = [cell(0, 16, 0, 'stone'), cell(1, 15, 0, 'stone'), cell(2, 15, 0, 'stone'),
    cell(2, 16, 0, 'stone'), cell(2, 17, 0, 'stone')];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const opened = new Error('Recorded the branch');
  const cut = [];
  let at = landing;
  let lookedAt;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [pick], mainHand: pick };
      case 'get_blocks': return { cells: terrain };
      case 'look': lookedAt = args.at; return {};
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 20, gameTime: 100,
        timeOfDay: 100, position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 },
        crosshair: { pos: lookedAt, block: 'minecraft:stone' } };
      case 'break_block':
        cut.push(args.pos);
        return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, branch);
        at = branch;
        return { arrived: true, position: at };
      default: assert.fail(name);
    }
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('No ore to smelt yet'), { bed: [-20, 64, 0] }, {
    resumeQuarry: [entry], resumeQuarryLanding: landing,
    saveQuarry: async (route, at) => {
      assert.deepEqual(route, [entry, landing]);
      assert.deepEqual(at, branch);
      throw opened;
    },
  }), error => error === opened);
  assert.deepEqual(cut, [[2, 17, 0], [2, 16, 0]]);
  assert.equal(quarryStep([...terrain, cell(3, 17, 0, 'lava')], landing, undefined, [entry], { level: true }), null);
});

test('an iron quarry branches toward the buried vein found in its native survey', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const entry = [532, 17, -48];
  const landing = [532, 16, -49];
  const west = [531, 16, -49];
  const east = [533, 16, -49];
  const terrain = [cell(532, 15, -49, 'stone'), ...[west, east].flatMap(([x, , z]) =>
    [15, 16, 17].map(y => cell(x, y, z, 'stone')))];
  const observed = [...terrain, cell(527, 15, -47, 'iron_ore'), cell(527, 15, -46, 'iron_ore')];
  const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
  const reached = new Error('Recorded the supported step toward ore');
  let at = landing;
  let lookedAt;
  const cut = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [pick], mainHand: pick };
      case 'get_blocks': return { cells: args.size[0] === 11 ? observed : terrain };
      case 'look': lookedAt = args.at; return {};
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 200, gameTime: 200,
          position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 },
          crosshair: { pos: lookedAt, block: 'minecraft:stone' } };
      case 'break_block': cut.push(args.pos); return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, west);
        at = west;
        return { arrived: true, position: at };
      default: assert.fail(name);
    }
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('No ore to smelt yet'), { bed: [490, 71, 53] }, {
    resumeQuarry: [entry], resumeQuarryLanding: landing,
    saveQuarry: async (route, target) => {
      assert.deepEqual(route, [entry, landing]);
      assert.deepEqual(target, west);
      throw reached;
    },
  }), error => error === reached);
  assert.deepEqual(cut, [[531, 17, -49], [531, 16, -49]]);
});

test('the first earned ingot funds a shield before scouting for the rest of the kit', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const slots = [
    { id: 'minecraft:iron_ingot', count: 1, slot: 0 },
    { id: 'minecraft:oak_planks', count: 10, slot: 1 },
  ];
  const block = 'minecraft:crafting_table';
  const shield = 'minecraft:shield';
  const crafted = [];
  let placedTable;
  const nextScoutingPass = new Error('The controller resumed scouting');
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 20, position: { x: 0.5, y: 1, z: 0.5 } };
      case 'get_blocks':
        if (placedTable && String(args.center) === String(placedTable)) {
          return { cells: [cell(...placedTable, 'crafting_table')] };
        }
        if (args.size[0] === 11) return { cells: [cell(0, 0, 0), cell(2, 0, 0)] };
        assert.deepEqual(crafted, [block, shield]);
        throw nextScoutingPass;
      case 'select_slot': return { mainHand: slots.find(item => item.slot === args.slot) };
      case 'place_block':
        placedTable = args.pos;
        return { placed: true, blockAtPos: block };
      case 'interact_block': return { screenOpened: 'CraftingScreen' };
      case 'get_container':
        return { slots: slots.map(stack => ({ ...stack, section: 'player' })) };
      case 'click_slot':
        assert.deepEqual(args, { slot: slots.find(stack => stack.id === shield).slot, action: 'swap', hotbar: 40 });
        slots.find(stack => stack.id === shield).slot = args.hotbar;
        return {};
      case 'stop': return {};
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const craft = async (item, amount) => {
    crafted.push(item);
    assert.equal(amount, 1);
    if (item === shield) slots.find(stack => stack.id === 'minecraft:iron_ingot').count--;
    slots.push({ id: item, count: amount, slot: slots.length });
  };
  await assert.rejects(earnIronKit(action, craft, { bed: [0, 1, 0] }), error => error === nextScoutingPass);
  assert.equal(slots.find(stack => stack.id === shield)?.slot, 40);
});

test('the first shield sends the player to resupply when carrying too little wood', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const restocking = new Error('The timber route was requested');
  const slots = [
    { id: 'minecraft:raw_iron', count: 1 },
    { id: 'minecraft:furnace', count: 1 },
    { id: 'minecraft:crafting_table', count: 1 },
    { id: 'minecraft:oak_planks', count: 5 },
  ];
  const action = async name => {
    if (name === 'get_inventory') return { slots };
    if (name === 'observe') {
      return { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 100,
        position: { x: 8.5, y: 64, z: 0.5 } };
    }
    assert.fail(`The recorded route should precede local scouting: ${name}`);
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('Crafted before resupplying'), { bed: [0, 64, 0] }, {
    async restockIronWood(planks) {
      assert.equal(planks, 7, 'Reserve six planks for the shield and one for the single ore');
      throw restocking;
    },
  }), error => error === restocking);
});

test('enough earned ore sends the protected miner home to upgrade before digging again', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const pick = { id: 'minecraft:stone_pickaxe', maxDamage: 131, count: 1 };
  const backAtCamp = new Error('The controller chose to bring the iron home');
  const action = async name => {
    if (name === 'get_inventory') return { mainHand: pick, slots: [pick,
      { id: 'minecraft:shield', count: 1, slot: 40 }, { id: 'minecraft:raw_iron', count: 3 },
      { id: 'minecraft:furnace', count: 1 }, { id: 'minecraft:coal', count: 1 }] };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 16,
      gameTime: 5000, timeOfDay: 5000, position: { x: 20.5, y: 72, z: 0.5 } };
    assert.fail(`Started ${name} before returning with three earned ore`);
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('Crafted away from camp'), { bed: [0, 70, 0] }, {
    returnForIronPickaxe: () => { throw backAtCamp; },
  }), error => error === backAtCamp);
});

test('a resumed quarry job uses the earned iron before looking for another stone pickaxe', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const returningForIron = new Error('The miner chose the iron upgrade');
  const entry = [5, 79, 174];
  const landing = [8, 34, 212];
  const action = async name => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 15,
      position: { x: -12.42, y: 78, z: 153.5 } };
    if (name === 'get_inventory') return { slots: [
      { id: 'minecraft:stone_pickaxe', maxDamage: 131, damage: 129, count: 1 },
      { id: 'minecraft:raw_iron', count: 3 }, { id: 'minecraft:cobblestone', count: 9 },
      { id: 'minecraft:shield', count: 1, slot: 40 }, { id: 'minecraft:furnace', count: 1 },
    ] };
    assert.fail(`Unexpected ${name} before choosing the iron upgrade`);
  };
  const saved = [];
  await assert.rejects(earnIronKit(action, () => assert.fail('Crafted the wrong pickaxe'), {
    bed: [-7, 78, 156], table: [-6, 78, 155],
  }, {
    resumeQuarry: [entry], resumeQuarryLanding: landing, reenterQuarry: true,
    saveQuarry: steps => saved.push([...steps]),
    returnForTools: () => assert.fail('Searched for wood for a replacement stone pickaxe'),
    returnForIronPickaxe: from => {
      assert.deepEqual(from, entry);
      throw returningForIron;
    },
  }), error => error === returningForIron);
  assert.deepEqual(saved, [[]]);
});

test('a protected camp can use two carried planks to smelt a pickaxe worth of iron', async () => {
  const { craftCampIronPickaxe } = await import('./expedition-home.mjs');
  const camp = { bed: [0, 1, 0], table: [2, 1, 0] };
  const player = { position: { x: 0.5, y: 1, z: 0.5 }, onGround: true, health: 20, food: 17 };
  const inventory = { slots: [
    { id: 'minecraft:raw_iron', count: 3 },
    { id: 'minecraft:oak_planks', count: 2 },
    { id: 'minecraft:stick', count: 5 },
    { id: 'minecraft:furnace', count: 1 },
    { id: 'minecraft:shield', count: 1 },
  ] };
  const checkedWorkbench = new Error('Checked the camp workbench before starting the furnace');
  await assert.rejects(craftCampIronPickaxe(async (name, args) => {
    assert.equal(name, 'get_blocks');
    assert.deepEqual(args.center, camp.table);
    throw checkedWorkbench;
  }, async () => assert.fail('The workbench has not been checked'), camp, player, inventory, async () => true),
  error => error === checkedWorkbench);
});

test('the first shield furnace moves out of a restored narrow quarry before trying to smelt', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const quarry = [67, 61, -29];
  const landing = [67, 62, -28];
  const surface = [67, 63, -26];
  const camp = { bed: [64, 63, -27], table: [67, 63, -25] };
  const furnace = 'minecraft:furnace';
  const startedSmelting = new Error('Furnace reached from verified dry footing with the original dog');
  const slots = [
    { id: 'minecraft:stone_pickaxe', count: 1, maxDamage: 131, damage: 81, slot: 0 },
    { id: 'minecraft:raw_iron', count: 1, slot: 1 }, { id: 'minecraft:coal', count: 1, slot: 2 },
    { id: furnace, count: 1, slot: 3 }, { id: 'minecraft:oak_planks', count: 6, slot: 4 },
    { id: 'minecraft:crafting_table', count: 1, slot: 5 },
  ];
  let here = quarry;
  let held = slots[0];
  let crosshair;
  let cleared = false;
  const terrain = [cell(67, 60, -29, 'dirt'), cell(67, 61, -28, 'dirt')];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots, mainHand: held };
      case 'select_slot': held = slots.find(s => s.slot === args.slot); return { mainHand: held };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 19, gameTime: 7371,
        timeOfDay: 7371, position: { x: here[0] + 0.508, y: here[1], z: here[2] + 0.581 }, threats: [], crosshair };
      case 'get_blocks': return { stats: { unloadedChunks: 0 },
        cells: [...terrain, ...(!cleared ? [cell(...landing, 'dirt')] : []),
          ...(here === landing ? [cell(67, 62, -26, 'grass_block')] : [])] };
      case 'get_entities': return { entities: [{ uuid: 'original', type: 'mushroom_yorkie:mushroom_yorkie',
        pos: [67.35, 60, -29.97], distance: 1.85, health: 12 }] };
      case 'look': crosshair = { pos: args.at, block: 'minecraft:dirt' }; return {};
      case 'break_block':
        assert.deepEqual(args.pos, landing);
        cleared = true;
        return { broken: true };
      case 'go_to':
        assert.equal(cleared, true);
        assert.deepEqual(args.pos, landing);
        here = landing;
        return { arrived: true, position: [67.508, 62, -27.419] };
      case 'place_block':
        assert.equal(held.id, furnace);
        assert.equal(here, landing);
        assert.deepEqual(args.pos, surface);
        return { placed: true, blockAtPos: furnace };
      case 'interact_block':
        assert.deepEqual(args.pos, surface);
        throw startedSmelting;
      default: assert.fail(`Unexpected quarry action ${name}`);
    }
  };
  await assert.rejects(earnIronKit(action, () => assert.fail('Crafted before setting up the furnace'), camp),
    error => error === startedSmelting);
});

test('the miner crafts earned iron at camp before leaving again to forage', async () => {
  const { earnIronKit } = await import('./expedition-home.mjs');
  const pick = 'minecraft:iron_pickaxe';
  const iron = 'minecraft:raw_iron';
  const ingot = 'minecraft:iron_ingot';
  const fuel = 'minecraft:coal';
  const furnace = 'minecraft:furnace';
  const tableAt = [2, 1, 0];
  const slots = [
    { id: iron, count: 3, slot: 0 }, { id: fuel, count: 1, slot: 1 },
    { id: furnace, count: 1, slot: 2 },
    { id: 'minecraft:stick', count: 2, slot: 4 }, { id: 'minecraft:shield', count: 1, slot: 40 },
  ];
  const crafted = [];
  const nextScoutingPass = new Error('The controller resumed scouting');
  let held;
  let furnaceAt;
  let rolledBackFurnace;
  let crosshair;
  let smelting;
  let furnaceAttempts = 0;
  let furnaceOpened = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots, mainHand: held };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, food: 13, gameTime: 6000,
          position: { x: 0.5, y: 1, z: 0.5 }, crosshair };
      case 'get_blocks':
        if (args.size[0] === 1) {
          if (String(args.center) === String(rolledBackFurnace)) {
            slots.find(stack => stack.id === furnace).count = 1;
            return { cells: [] };
          }
          assert.deepEqual(args.center, tableAt);
          return { cells: [cell(...tableAt, 'crafting_table')] };
        }
        if (args.size[1] === 5) {
          return { cells: [cell(0, 0, 0), cell(2, 0, 0), cell(0, 0, 2), cell(0, 0, -2),
            cell(...tableAt, 'crafting_table')] };
        }
        throw nextScoutingPass;
      case 'select_slot':
        held = slots.find(item => item.slot === args.slot);
        return { mainHand: held };
      case 'place_block':
        assert.equal(held.id, furnace);
        if (!furnaceAt) rolledBackFurnace = args.pos;
        else assert.notDeepEqual(args.pos, rolledBackFurnace);
        furnaceAt = args.pos;
        held.count--;
        return { placed: true, blockAtPos: furnace };
      case 'interact_block':
        if (String(args.pos) === String(tableAt)) return { screenOpened: 'CraftingScreen' };
        assert.deepEqual(args.pos, furnaceAt);
        if (furnaceAttempts++ < 2) return { success: true, blockAtPos: furnace };
        assert.deepEqual(crosshair, { pos: furnaceAt, block: furnace });
        furnaceOpened = true;
        return { screenOpened: 'FurnaceScreen' };
      case 'get_container':
        if (!furnaceOpened) return { type: 'inventory', slots };
        return { type: furnace, containerId: 1, slots: smelting ? [{ id: ingot, count: 3, section: 'result' }] :
          slots.map(stack => ({ ...stack, section: 'player' })) };
      case 'transfer_items':
        if (args.item === fuel) smelting = true;
        if (args.item === ingot) slots.push({ id: ingot, count: args.count, slot: slots.length });
        else slots.find(stack => stack.id === args.item).count -= args.count;
        return { moved: args.count };
      case 'look':
        if (String(args.at) === String(furnaceAt)) {
          crosshair = String(furnaceAt) === String(rolledBackFurnace)
            ? { pos: [furnaceAt[0], furnaceAt[1] - 1, furnaceAt[2]], block: 'minecraft:grass_block' }
            : { pos: furnaceAt, block: furnace };
        }
        return {};
      case 'break_block':
        assert.equal(held?.id, pick);
        assert.deepEqual(args.pos, furnaceAt);
        return { broken: true };
      case 'go_to':
        assert.deepEqual(args.pos, furnaceAt);
        slots.find(stack => stack.id === furnace).count++;
        return { arrived: true };
      case 'stop': return {};
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const craft = async (item, amount) => {
    crafted.push(item);
    assert.equal(amount, 1);
    if (item === pick) slots.find(stack => stack.id === ingot).count -= 3;
    slots.push({ id: item, count: amount, slot: slots.length, ...(item === pick ? { maxDamage: 250 } : {}) });
  };
  await assert.rejects(earnIronKit(action, craft, { bed: [0, 1, 0], table: tableAt }, {
    campCompanionCanWait: async () => true,
    async checkCompanion() {
      assert.deepEqual(crafted, [pick], 'The healthy dog can wait next to the workbench before foraging');
      return 'care';
    },
    async tendCompanion() { throw nextScoutingPass; },
  }), error => error === nextScoutingPass);
  assert.deepEqual(crafted, [pick]);
  assert.equal(slots.find(stack => stack.id === iron)?.count, 0);
  assert.equal(slots.find(stack => stack.id === pick)?.count, 1);
  assert.equal(slots.find(stack => stack.id === furnace)?.count, 1);
});

test('an earned upgrade at camp waits when the companion needs immediate care', async () => {
  const { craftCampIronPickaxe } = await import('./expedition-home.mjs');
  const player = { onGround: true, health: 20, food: 13, position: { x: 0.5, y: 1, z: 0.5 } };
  const inventory = { slots: [
    { id: 'minecraft:iron_ingot', count: 3 },
    { id: 'minecraft:stick', count: 2 },
    { id: 'minecraft:shield', count: 1, slot: 40 },
  ] };
  const camp = { bed: [0, 1, 0], table: [2, 1, 0] };
  const action = async name => assert.fail(`Started ${name} before urgent care`);
  assert.equal(await craftCampIronPickaxe(action, async () => assert.fail('Crafted before urgent care'),
    camp, player, inventory, async () => false), false);
});

test('a safe camp can craft the first bucket before earning spare iron for ignition', async () => {
  const { craftCampIronBucket } = await import('./expedition-home.mjs');
  const camp = { bed: [0, 64, 0], table: [2, 64, 0] };
  const player = { onGround: true, health: 20, food: 18, position: { x: 0.5, y: 64, z: 0.5 } };
  const inventory = { slots: [
    { id: 'minecraft:iron_ingot', count: 3 },
    { id: 'minecraft:iron_pickaxe', count: 1 },
    { id: 'minecraft:shield', count: 1, slot: 40 },
  ] };
  const crafted = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks':
        assert.deepEqual(args.center, camp.table);
        return { cells: [{ b: 'minecraft:crafting_table' }] };
      case 'observe': return player;
      case 'get_inventory': return inventory;
      case 'interact_block':
        assert.deepEqual(args.pos, camp.table);
        return { screenOpened: 'CraftingScreen' };
      case 'stop': return {};
      default: assert.fail(name);
    }
  };
  const craft = async (item, amount) => crafted.push([item, amount]);
  assert.equal(await craftCampIronBucket(action, craft, camp, player, inventory, async () => false), false);
  assert.equal(await craftCampIronBucket(action, craft, camp, player, inventory, async () => true), true);
  assert.deepEqual(crafted, [['minecraft:bucket', 1]]);
});

test('a dry destination across water routes around the shore', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const blocks = [
    cell(0, 0, 0), cell(1, 0, 0), cell(1, 1, 0, 'water'), cell(2, 0, 0),
    cell(0, 0, 1), cell(1, 0, 1), cell(2, 0, 1),
  ];
  assert.deepEqual(dryWaypoint(blocks, [0, 1, 0], [], [2, 1, 0]), [0, 1, 1]);
});

test('a dry scout can leave its spawn through ordinary snow layers', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 65, 16];
  const blocks = [
    cell(0, 64, 16, 'grass_block'), cell(0, 65, 16, 'snow'),
    cell(0, 65, 15, 'grass_block'), cell(0, 66, 15, 'snow'),
    cell(0, 65, 14, 'grass_block'), cell(0, 66, 14, 'snow'),
    cell(0, 65, 13, 'grass_block'), cell(0, 66, 13, 'powder_snow'),
  ];
  const target = [0, 66, 14];
  assert.deepEqual(dryWaypoint(blocks, start, [], target, 'surface'), target);
  assert.equal(dryWaypoint(blocks, target, [], [0, 66, 13], 'surface', new Set(), undefined, [[0, 66, 13]]), null);
});

test('a timber scout passes the covered downhill route for verified open footing', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const here = [0, 63, 0];
  const roof = cell(-1, 65, 0, 'grass_block');
  const ground = [
    cell(0, 62, 0, 'grass_block'), cell(1, 62, 0, 'grass_block'), cell(2, 62, 0, 'grass_block'),
    cell(-1, 61, 0, 'stone'), cell(-2, 60, 0, 'stone'),
  ];
  const route = cells => dryWaypoint(cells, here, [here], undefined, 'downhill', new Set(),
    undefined, undefined, { avoidOverheadCover: true, allowTwoBlockDrop: true });
  assert.deepEqual(route([...ground, roof]), [2, 63, 0]);
  assert.deepEqual(route([...ground, { ...roof, b: 'minecraft:spruce_leaves' }]), [-2, 61, 0]);
});

test('a timber scout leaves the low shore for an unexplored rise', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 65, 0];
  const shore = Array.from({ length: 10 }, (_, index) => cell(index + 1, index ? 62 : 63, 0, 'sand'));
  const rise = [cell(0, 65, 1), cell(0, 66, 2), cell(0, 67, 3), cell(0, 67, 4), cell(0, 67, 5)];
  const terrain = [cell(0, 64, 0), ...shore, ...rise];
  const options = { avoidOverheadCover: true, allowTwoBlockDrop: true };
  const route = (ground, visited = [start]) => dryWaypoint(terrain, start, visited, undefined, ground,
    new Set(), undefined, undefined, options);
  assert.deepEqual(route('downhill'), [10, 63, 0]);
  assert.deepEqual(route('timber'), [0, 68, 5]);
  // SiTyjx: the next spur of the same ridge offers no new view. A distant ridge still does.
  assert.deepEqual(route('timber', [[-4, 68, 0], start]), [10, 63, 0]);
  assert.deepEqual(route('timber', [[-24, 68, 0], start]), [0, 68, 5]);
  assert.deepEqual(route('timber', [start, ...rise.map(({ x, y, z }) => [x, y + 1, z])]), [10, 63, 0]);
});

test('a timber scout walks under the overhang to reach open ground (V1hZtx)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [-8, 64, 15];
  const landing = [-4, 60, 15];
  const cells = [
    cell(-8, 63, 15, 'dirt'), cell(-7, 62, 15, 'dirt'), cell(-6, 61, 15, 'dirt'),
    cell(-5, 60, 15, 'dirt'), cell(-4, 59, 15, 'dirt'),
    cell(-8, 68, 15, 'orange_terracotta'), cell(-7, 68, 15, 'orange_terracotta'),
    cell(-6, 68, 15, 'orange_terracotta'), cell(-9, 65, 15, 'orange_terracotta'),
  ];
  const player = { inWorld: true, onGround: true, health: 20,
    position: { x: -7.581, y: 64, z: 15.5 } };
  const moves = [];
  const action = async (name, args) => {
    assert.equal(name, 'go_to');
    moves.push(args.pos);
    return { arrived: true, position: [-3.5, 60, 15.5] };
  };
  assert.equal(await stepOut(action, player, [start], undefined, 'timber', new Set(), undefined, undefined, 90,
    { volume: { cells }, avoidOverheadCover: true, allowTwoBlockDrop: true }), true);
  assert.deepEqual(moves, [landing]);
});

test('a resource scout holds its bearing across new ground and turns after a loop', async () => {
  const { createScoutingBearing } = await import('./expedition-navigation.mjs');
  const scout = createScoutingBearing();
  for (let x = 0; x <= 80; x += 2) {
    assert.equal(scout.observe([x, 70, 0]), false);
    assert.equal(scout.sector, 0);
  }
  for (let step = 0; step < 13; step++) {
    assert.equal(scout.observe([79 - step % 3, 65 + step % 2, 0]), false);
  }
  assert.equal(scout.observe([79, 70, 0]), true);
  assert.equal(scout.sector, 1);
  assert.equal(scout.stagnant, 0);
  assert.equal(scout.observe([79, 70, -4]), false);
  assert.equal(scout.sector, 1);
});

test('jrQ5yO: a second unchecked drop is not a way off a mesa shelf', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  // Red sand at survey 1014. The shelf at Y67 can only descend to Y65 and two more steps.
  const start = [-34, 69, -12];
  const trail = [[-36, 71, -12], [-35, 70, -12], start];
  const cells = [69, 68, 66, 64, 63, 62].map((y, i) => cell(-35 + i, y, -12, 'red_sand'));
  const step = from => dryWaypoint(cells, from, trail, [-10, 63, -12], 'surface',
    new Set(), undefined, undefined, { checkDropExit: true, maxDrop: 3 });
  assert.equal(step([-33, 67, -12]), null);
  assert.deepEqual(step(start), [-35, 70, -12]);
  // Extend the lower path until the second drop has its own walkable exit.
  cells.push(cell(-29, 62, -12, 'red_sand'));
  assert.deepEqual(step([-33, 67, -12]), [-32, 65, -12]);
  assert.deepEqual(step(start), [-33, 67, -12]);
});

test('a timber scout takes a two-block drop only with a surveyed way onward (VLJ50Q)', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 97, 1];
  const snowLedge = [
    cell(0, 96, 1, 'stone'), cell(0, 94, 2, 'dirt'), cell(0, 95, 2, 'snow'),
    cell(-1, 93, 2, 'stone'), cell(-2, 91, 2, 'stone'), cell(-3, 90, 2, 'stone'),
    cell(-4, 88, 2, 'stone'), cell(1, 96, 1, 'stone'),
  ];
  const choose = (terrain, checkDropExit) => dryWaypoint(terrain, start, [], undefined, 'downhill',
    new Set(), undefined, undefined, { allowTwoBlockDrop: true, checkDropExit });
  assert.deepEqual(choose(snowLedge, false), [0, 95, 2]);
  assert.deepEqual(choose(snowLedge, true), [1, 97, 1]);

  const traversable = [...snowLedge, cell(1, 94, 2, 'stone'), cell(2, 93, 2, 'stone'),
    cell(3, 92, 2, 'stone')];
  assert.deepEqual(choose(traversable, true), [0, 95, 2]);
});

test('a starter scout takes the new bearing off a barren ridge without campaign settings (sYld6J)', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const here = [6, 81, 174];
  const visited = [[0, 80, 168], [6, 84, 184], here];
  const ridge = [80, 80, 80, 81, 81, 82, 82, 82, 83, 83]
    .map((y, index) => cell(6, y, 174 + index, 'terracotta'));
  const lowerBench = Array.from({ length: 11 }, (_, index) => cell(5, 79, 173 - index, 'terracotta'));
  const terrain = [...ridge, cell(5, 83, 183, 'terracotta'), cell(4, 84, 183, 'terracotta'),
    cell(3, 84, 183, 'terracotta'), cell(5, 80, 174, 'terracotta'), ...lowerBench];
  const route = explorationSector => dryWaypoint(terrain, here, visited, undefined, 'timber',
    undefined, undefined, undefined, { explorationSector, avoidOverheadCover: true, allowTwoBlockDrop: true });

  assert.deepEqual(route(0), [6, 84, 183]);
  assert.deepEqual(route(2), [5, 81, 174]);
});

test('Ahr2ek: returning to the same footholds on a slope triggers scouting recovery', async () => {
  const { scoutingDetour } = await import('./expedition-home.mjs');
  const upper = [-542, 108, -2];
  const lower = [-542, 107, 2];
  const trail = [upper, lower, upper, lower, upper, lower, upper, lower];
  assert.deepEqual(scoutingDetour(trail)?.origin, lower);

  const switchback = trail.slice(0, 4).concat([
    [-542, 109, -2], [-542, 110, 2], [-542, 111, -2], [-542, 112, 2],
  ]);
  assert.equal(scoutingDetour(switchback), null);
});

test('7Q3K0L: a second pass one block over on the same slope counts as pacing', async () => {
  const { scoutingDetour, scoutApproachStalled } = await import('./expedition-home.mjs');
  const trail = [
    [-45, 63, 225], [-45, 63, 227], [-52, 68, 227], [-50, 66, 227],
    [-46, 63, 227], [-46, 63, 228], [-53, 69, 228], [-50, 66, 228],
  ];
  const player = { x: -49.124, y: 66, z: 228.502 };
  assert.ok(scoutApproachStalled(trail, [-26.28, 74, 230.53], player));
  assert.deepEqual(scoutingDetour(trail)?.origin, trail.at(-1));
});

test('an uphill timber backtrack chooses the observed higher ground beyond the loop', async () => {
  const { scoutingDetour } = await import('./expedition-home.mjs');
  const upperTrail = [-58, 63, 34];
  const laterFlatTrail = [-55, 60, 27];
  const loop = [
    [-66, 60, 28], [-66, 61, 29], [-65, 60, 27], [-67, 60, 28],
    [-68, 60, 28], [-67, 60, 27], [-66, 60, 27], [-65, 60, 27],
  ];
  const trail = [upperTrail, laterFlatTrail, ...loop];
  assert.deepEqual(scoutingDetour(trail).anchor, laterFlatTrail);
  assert.deepEqual(scoutingDetour(trail, { minRise: 2 }).anchor, upperTrail);
});

test('a visible stand of trees can stall the scout on a lower shelf', async () => {
  const { timberScoutingRecovery } = await import('./expedition-home.mjs');
  const upperTrail = [-38, 80, -18];
  const lowerShelf = [-33, 75, -29];
  const adjacent = [-32, 74, -29];
  const trail = [upperTrail, lowerShelf, adjacent, lowerShelf, adjacent,
    lowerShelf, adjacent, lowerShelf, adjacent];
  const visibleTimber = [-23, 61, -47];
  assert.equal(timberScoutingRecovery(trail.slice(0, 4), visibleTimber, 0), null);
  assert.equal(timberScoutingRecovery(trail, undefined, 11), null);
  assert.deepEqual(timberScoutingRecovery(trail, visibleTimber, 0)?.anchor, upperTrail);
});

test('an open stretch can run ten blocks while a trunk interrupts the segment', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const ground = Array.from({ length: 13 }, (_, x) => cell(x, 0, 0));
  const start = [0, 1, 0];
  const destination = [12, 1, 0];
  assert.deepEqual(dryWaypoint(ground, start, [], destination), [10, 1, 0]);
  const trees = [...ground, cell(7, 1, 0, 'oak_log'), cell(7, 2, 0, 'oak_log')];
  assert.deepEqual(dryWaypoint(trees, start, [], destination), [6, 1, 0]);
});

test('an overland bearing crosses a slope without climbing the nearby canopy', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const terrain = [
    cell(0, 0, 0), cell(1, 0, 0), cell(2, 1, 0, 'oak_leaves'), cell(3, 1, 0, 'oak_leaves'),
    cell(3, 2, 0), cell(0, 1, 1), cell(1, 2, 1), cell(2, 3, 1), cell(3, 3, 1),
  ];
  assert.deepEqual(dryWaypoint(terrain, [0, 1, 0], [], [3, 1, 0], 'surface'), [0, 2, 1]);
});

test('a two-block sand bank and a low ceiling both block the direct step', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 1, 0];
  const bank = [cell(0, 0, 0), cell(1, 0, 0), cell(1, 1, 0, 'sand'), cell(1, 2, 0, 'sand')];
  assert.equal(dryWaypoint(bank, start, []), null);
  assert.equal(dryWaypoint([...bank.slice(0, -1), cell(0, 3, 0, 'oak_leaves')], start, []), null);
  assert.deepEqual(dryWaypoint(bank.slice(0, -1), start, []), [1, 2, 0]);
});

test('an enclosed player can clear a leaf above solid ground', async () => {
  const { dryWaypoint, exitObstruction } = await import('./expedition-navigation.mjs');
  const blocks = [
    cell(0, 0, 0), cell(1, 0, 0), cell(1, 1, 0, 'oak_leaves'), cell(1, 2, 0, 'oak_leaves'),
    cell(0, 0, 1, 'water'), cell(0, 2, 1, 'birch_leaves'),
  ];
  assert.equal(dryWaypoint(blocks, [0, 1, 0], [], [1, 1, 0]), null);
  assert.deepEqual(exitObstruction(blocks, [0, 1, 0]), [1, 1, 0]);
  assert.deepEqual(exitObstruction(blocks.filter(block => block.y !== 1), [0, 1, 0]), [1, 2, 0]);
});

test('clear a leaf over a checked drop only with a dry way onward (aCSOjN)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { position: { x: 22.58, y: 81, z: 206.5 }, onGround: true, health: 20 };
  const cells = [cell(22, 80, 206), cell(23, 82, 206, 'oak_leaves'), cell(23, 78, 206)];
  const cuts = [];
  const scout = () => stepOut(async (name, args) => {
    assert.equal(name, 'break_block');
    cuts.push(args.pos);
    return { broken: true };
  }, player, [], [68, 80, 226], undefined, new Set(), undefined, undefined, 90,
  { volume: { cells }, maxDrop: 3, checkDropExit: true });
  assert.equal(await scout(), false);
  cells.push(cell(23, 79, 205), cell(24, 78, 205), cell(24, 79, 204), cell(25, 77, 204), cell(25, 78, 203));
  assert.ok(await scout());
  assert.deepEqual(cuts, [[23, 82, 206]]);
});

test('a scout cuts a bamboo stalk instead of shuttling between the same dry tiles (7Om4gl)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const { exitObstruction } = await import('./expedition-navigation.mjs');
  const here = [-48, 67, -4];
  const stalk = [67, 68, 69].map(y => cell(-47, y, -4, 'bamboo'));
  const floor = [-50, -49, -48, -47, -46].map(x => cell(x, 66, -4, 'podzol'));
  const cells = [...floor, ...stalk];
  const player = { position: { x: -47.6, y: 67, z: -3.5 }, onGround: true, health: 20 };
  const history = [here, [-49, 67, -4], here, [-49, 67, -4], here];
  const cuts = [];
  const action = async (name, args) => {
    assert.equal(name, 'break_block');
    cuts.push(args.pos);
    return { broken: true };
  };
  assert.ok(await stepOut(action, player, history, undefined, 'pasture', new Set(), undefined,
    undefined, 90, { volume: { cells }, preferPasture: true }));
  assert.deepEqual(cuts, [[-47, 67, -4]]);
  assert.equal(exitObstruction(stalk, here), null);
  assert.equal(exitObstruction([cell(-47, 66, -4, 'lava'), ...stalk], here), null);
  assert.equal(exitObstruction([...floor, stalk[0], cell(-47, 68, -4, 'stone')], here), null);
});

test('a crafting table can be packed when it blocks a dry step toward camp', async () => {
  const { exitObstruction } = await import('./expedition-navigation.mjs');
  const here = [0, 1, 0];
  const table = [1, 2, 0];
  const blocks = [cell(0, 0, 0), cell(1, 1, 0, 'stone'), cell(...table, 'crafting_table')];
  assert.equal(exitObstruction(blocks, here), null);
  assert.equal(exitObstruction(blocks, here, [-5, 2, 0]), null);
  assert.deepEqual(exitObstruction(blocks, here, [5, 2, 0]), table);
});

test('camp placement releases the last meal input before selecting the workbench', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const table = 'minecraft:crafting_table';
  const pos = [2, 119, 6];
  let usingMeal = true;
  let placed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return {
        position: { x: 1.09, y: 118, z: 8.11 },
        agent: { useTicksLeft: usingMeal ? 23 : 0 },
      };
      case 'stop':
        usingMeal = false;
        return {};
      case 'get_inventory': return { slots: [{ id: table, slot: 0, count: 1 }] };
      case 'select_slot':
        assert.equal(usingMeal, false, 'held use would place the table as soon as it was selected');
        return { mainHand: { id: table } };
      case 'get_blocks':
        if (placed) return { cells: [cell(...pos, 'crafting_table')] };
        return { cells: [cell(1, 117, 8), cell(1, 117, 7), cell(2, 118, 6)] };
      case 'place_block':
        assert.deepEqual(args.pos, pos);
        placed = true;
        return { placed: true, blockAtPos: table };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await placeBeside(action, table), pos);
});

test('a workbench fits next to the player on a narrow jungle trunk (pmTk72)', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const table = 'minecraft:crafting_table';
  const position = { x: 5.3, y: 94, z: 0.447 };
  const spot = [5, 95, -1];
  const trunk = [
    cell(5, 93, 0, 'jungle_log'),
    cell(5, 94, -1, 'jungle_log'),
    cell(5, 94, 1, 'jungle_log'),
  ];
  let placed = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position };
      case 'get_inventory': return { slots: [{ id: table, slot: 0, count: 1 }] };
      case 'select_slot': return { mainHand: { id: table } };
      case 'get_blocks': return { cells: placed ? [cell(...spot, 'crafting_table')] : trunk };
      case 'place_block':
        assert.deepEqual(args.pos, spot);
        placed = true;
        return { placed: true, blockAtPos: table };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await placeBeside(action, table), spot);
});

test('starter crafting finds a higher terrace and clears the plant above its support', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const table = 'minecraft:crafting_table';
  const position = { x: 1.09, y: 118, z: 8.11 };
  const spot = [2, 119, 6];
  const cleared = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [{ id: table, slot: 1, count: 1 }] };
      case 'select_slot': return { mainHand: { id: table } };
      case 'observe': return { position };
      case 'get_blocks':
        if (args.size[0] === 1) return { cells: [cell(...spot, 'crafting_table')] };
        return { cells: [
          cell(1, 117, 8), cell(1, 117, 7), cell(2, 118, 6), cell(...spot, 'wildflowers'),
        ] };
      case 'break_block':
        cleared.push(args.pos);
        return { broken: true };
      case 'place_block':
        assert.deepEqual(args.pos, spot);
        assert.deepEqual(cleared, [spot]);
        return { placed: true, blockAtPos: table };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await placeBeside(action, table), spot);
});

test('starter crafting leaves the water after retrieving a dropped log', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const table = 'minecraft:crafting_table';
  const spot = [6, 63, -6];
  const bank = [cell(8, 62, -6), cell(7, 62, -6), cell(6, 62, -6)];
  const water = [cell(10, 62, -6, 'water'), cell(9, 62, -6, 'water')];
  const wet = { inWorld: true, onGround: true, inWater: true, health: 20, air: 300,
    position: { x: 10.1, y: 62, z: -5.3 } };
  let current = wet;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [{ id: table, slot: 1, count: 1 }] };
      case 'select_slot': return { mainHand: { id: table } };
      case 'observe': return current;
      case 'get_blocks': return { cells: args.size[0] === 1 ? [cell(...spot, 'crafting_table')] : [...bank, ...water] };
      case 'move':
        assert.ok(args.forward && args.jump);
        current = { ...wet, inWater: false, position: { x: 8.5, y: 63, z: -5.5 } };
        return {};
      case 'place_block':
        assert.equal(current.inWater, false);
        assert.deepEqual(args.pos, spot);
        return { placed: true, blockAtPos: table };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await placeBeside(action, table), spot);
});

test('a predicted quarry workbench must still exist before its location is accepted', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const table = 'minecraft:crafting_table';
  const position = { x: -23.5, y: 79, z: -101.756 };
  const rejected = [-24, 79, -101];
  const accepted = [-24, 79, -100];
  const attempts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [{ id: table, slot: 4, count: 1 }] };
      case 'select_slot': return { mainHand: { id: table } };
      case 'observe': return { position };
      case 'get_blocks':
        if (args.size[0] === 1) {
          return { cells: args.center[2] === accepted[2] ? [cell(...accepted, 'crafting_table')] : [] };
        }
        return { cells: [cell(-24, 78, -102), cell(-24, 78, -101), cell(-24, 78, -100)] };
      case 'get_entities': return { entities: [] };
      case 'place_block':
        attempts.push(args.pos);
        return { placed: true, blockAtPos: table };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await placeBeside(action, table), accepted);
  assert.deepEqual(attempts, [rejected, accepted]);
});

test('a consumed placement prediction gives a native quarry workbench time to appear', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const table = 'minecraft:crafting_table';
  const pos = [-97, 71, 53];
  let placed = false;
  let sample = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: placed ? [] : [{ id: table, slot: 2, count: 1 }] };
      case 'select_slot': return { mainHand: { id: table } };
      case 'observe': return { position: { x: -96.56, y: 71, z: 54.63 } };
      case 'get_blocks':
        if (args.size[0] !== 1) return { cells: [cell(-97, 70, 53), cell(-97, 70, 54)] };
        return { cells: ++sample >= 2 ? [cell(...pos, 'crafting_table')] : [] };
      case 'get_entities': return { entities: [] };
      case 'place_block':
        placed = true;
        assert.deepEqual(args.pos, pos);
        return { placed: true, blockAtPos: table };
      default: assert.fail(name);
    }
  };
  assert.deepEqual(await placeBeside(action, table), pos);
});

test('adoption replaces a consumed workbench at a newly surveyed position (2fhCCM)', async () => {
  const { prepareAdoptionCamp } = await import('./expedition-home.mjs');
  const table = 'minecraft:crafting_table';
  const bed = 'minecraft:white_bed';
  const player = { inWorld: true, onGround: true, position: { x: 0.5, y: 71, z: 0.5 }, health: 20, food: 20, timeOfDay: 7000 };
  const stock = new Map([[bed, 1], [table, 1], ['minecraft:oak_planks', 7]]);
  const placements = [];
  const terrain = [];
  for (let x = -4; x <= 14; x++) {
    for (let z = -4; z <= 4; z++) terrain.push(cell(x, 70, z));
  }
  let held;
  let placedBed;
  let placedTable;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        return { slots: [...stock.entries()].map(([id, count], slot) => ({ id, count, slot })).filter(({ count }) => count) };
      case 'select_slot':
        held = [...stock.keys()][args.slot];
        return { mainHand: { id: held } };
      case 'observe': return player;
      case 'look':
      case 'stop': return {};
      case 'get_entities': return { entities: [] };
      case 'get_blocks':
        if (args.size[0] === 11) return { cells: [...terrain, ...(placedBed ?? [])] };
        if (args.size[0] === 3) return { cells: placedBed };
        return { cells: placedTable ? [cell(...placedTable, 'crafting_table')] : [] };
      case 'place_block':
        assert.equal(held, table);
        stock.set(table, 0);
        placements.push(args.pos);
        if (placements.length === 2) placedTable = args.pos;
        return { placed: true, blockAtPos: held };
      case 'go_to':
        assert.deepEqual(args.pos, [placedBed[0].x, placedBed[0].y, placedBed[0].z]);
        return { arrived: true };
      case 'interact_block':
        if (args.face === 'up') {
          assert.equal(held, bed);
          const [x, y, z] = args.pos;
          placedBed = [cell(x, y + 1, z, 'white_bed'), cell(x, y + 1, z + 1, 'white_bed')];
          stock.set(bed, 0);
          return { success: true };
        }
        assert.deepEqual(args.pos, placedTable);
        return { screenOpened: 'CraftingScreen' };
      default: assert.fail(name);
    }
  };
  const craft = async (item, count) => {
    assert.equal(item, table);
    assert.equal(count, 1);
    stock.set(table, 1);
    stock.set('minecraft:oak_planks', 3);
    player.position = { x: 10.5, y: 71, z: 0.5 };
  };
  const camp = await prepareAdoptionCamp(action, craft, undefined, { prepareStoneKit: false });
  assert.equal(placements.length, 2);
  assert.ok(placements[0][0] < 5);
  assert.ok(placements[1][0] > 5);
  assert.deepEqual(camp.table, placements[1]);
});

test('bed placement finds a supported pair beyond a crowded immediate neighbor', async () => {
  const { nearbyBuildingSpots } = await import('./expedition-navigation.mjs');
  const position = { x: 0.05, y: 1, z: 0.4 };
  const blocks = [
    cell(0, 0, 0), cell(-1, 0, 0), cell(1, 0, 0), cell(1, 1, 0),
    cell(0, 0, -1), cell(0, 1, -1), cell(0, 0, 1), cell(0, 1, 1, 'crafting_table'),
    cell(0, 0, 2), cell(0, 0, 3),
  ];
  assert.deepEqual(nearbyBuildingSpots(blocks, position, true), [[0, 1, 2]]);
  assert.deepEqual(nearbyBuildingSpots([...blocks, cell(0, 2, 3)], position, true), []);
});

test('2Iahrm: wait for a missing bed to settle before trying another spot', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const bed = 'minecraft:white_bed';
  const floor = [cell(0, 71, 0), cell(2, 71, 0), cell(3, 71, 0), cell(0, 71, 2), cell(0, 71, 3)];
  for (const returnsToSlot of [true, false]) {
    let samples = 0;
    const clicks = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { position: { x: 0.5, y: 72, z: 0.5 } };
        case 'get_inventory': {
          const held = !clicks.length || (returnsToSlot && ++samples >= 2);
          return { slots: held ? [{ id: bed, slot: 4, count: 1 }] : [] };
        }
        case 'select_slot': return { mainHand: { id: bed } };
        case 'look': return {};
        case 'interact_block': clicks.push(args.pos); return { success: true };
        case 'get_entities': return { entities: [] };
        case 'get_blocks': {
          if (!clicks.length) return { cells: floor };
          if (returnsToSlot ? clicks.length === 1 : ++samples < 3) return { cells: [] };
          const [x, , z] = clicks.at(-1);
          return { cells: [cell(x, 72, z, 'white_bed'), cell(x + Math.sign(x), 72, z + Math.sign(z), 'white_bed')] };
        }
        default: assert.fail(name);
      }
    };
    const placed = await placeBeside(action, bed);
    assert.equal(clicks.length, returnsToSlot ? 2 : 1);
    const [x, , z] = clicks.at(-1);
    assert.deepEqual(placed, [x, 72, z]);
  }
});

test('a predicted bed is incomplete until both adjacent halves appear in the loaded world', async () => {
  const { hasPlacedBed } = await import('./expedition-navigation.mjs');
  const foot = [290, 68, 222];
  const item = 'minecraft:white_bed';
  assert.equal(hasPlacedBed([], foot, item), false);
  assert.equal(hasPlacedBed([cell(...foot, 'white_bed'), cell(289, 68, 221, 'white_bed')], foot, item), false);
  assert.equal(hasPlacedBed([cell(...foot, 'white_bed'), cell(289, 68, 222, 'white_bed')], foot, item), true);
});

test('repeated backtracking toward inaccessible sheep gives way to exploring the dry bank', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const blocks = [cell(0, 0, 0), cell(1, 0, 0), cell(0, 0, 1), cell(0, 0, 2)];
  const start = [0, 1, 0];
  const sheep = [10, 1, 0];
  assert.deepEqual(dryWaypoint(blocks, start, [], sheep), [1, 1, 0]);
  assert.deepEqual(dryWaypoint(blocks, start, Array(4).fill([1, 1, 0]), sheep), [0, 1, 1]);
});

test('a step rejected by the native movement guard is excluded from the next approach', async () => {
  const { dryStepKey, dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 1, 0];
  const blocks = [
    cell(0, 0, 0), cell(1, 1, 0, 'oak_leaves'), cell(2, 1, 0, 'oak_leaves'),
    cell(0, 0, 1), cell(1, 0, 1), cell(2, 0, 1),
  ];
  const sheep = [7, 2, 0];
  assert.deepEqual(dryWaypoint(blocks, start, [], sheep), [2, 2, 0]);
  const rejected = new Set([dryStepKey(start, [2, 2, 0])]);
  assert.deepEqual(dryWaypoint(blocks, start, [], sheep, false, rejected), [0, 1, 1]);
});

test('a sheep scout prefers observed open turf over equally reachable covered ground', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const blocks = [
    cell(0, 0, 0), cell(1, 0, 0), cell(2, 0, 0), cell(1, 3, 0, 'oak_leaves'),
    cell(0, 0, 1), cell(0, 0, 2), cell(1, 0, 2),
  ];
  assert.deepEqual(dryWaypoint(blocks, [0, 1, 0], [], undefined, 'grass'), [0, 1, 2]);
});

test('a visible log in the same trunk can supply the missing bed planks', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const aimed = [270, 102, -212];
  const actual = [270, 101, -212];
  const position = { x: 270.9, y: 100, z: -213.3 };
  const broken = [];
  let stock = [{ id: 'minecraft:oak_planks', count: 2 }];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: stock };
      case 'observe': return { position, crosshair: { pos: actual, block: 'minecraft:oak_log' } };
      case 'scan_blocks': return { matches: [{ name: 'minecraft:oak_log', positions: [aimed] }] };
      case 'go_to':
        if (args.entityId) stock.push({ id: 'minecraft:oak_log', count: 1 });
        return { arrived: true };
      case 'look': assert.deepEqual(args.at, aimed); return {};
      case 'break_block': broken.push(args.pos); return { broken: true };
      case 'get_entities': return { entities: [{ id: 100, item: { id: 'minecraft:oak_log' } }] };
      default: assert.fail(name);
    }
  };
  await ensurePlanks(action, async (item, count) => { stock = [{ id: item, count: count + 2 }]; }, 3);
  assert.deepEqual(broken, [actual]);
  assert.deepEqual(stock, [{ id: 'minecraft:oak_planks', count: 6 }]);
});

test('an exhausted highland scout prefers a supported descent to open plateau ground', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const cells = [{ x: 0, y: 98, z: 0, b: 'minecraft:stone' }];
  for (let index = 1; index <= 6; index++) {
    cells.push({ x: index, y: 98, z: 0, b: 'minecraft:stone' });
    cells.push({ x: -index, y: 98 - index, z: 0, b: 'minecraft:stone' });
  }
  cells.push({ x: 0, y: 93, z: 1, b: 'minecraft:stone' });
  assert.deepEqual(dryWaypoint(cells, [0, 99, 0], [], undefined, 'downhill'), [-6, 93, 0]);
});
test('stone scouting follows a dry approach to a rock face below the ridge (ofBqWW)', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [313, 74, -27];
  const stance = [313, 71, -28];
  const walked = [[319, 77, -24], [319, 79, -34], [319, 76, -25], [319, 77, -27], start];
  const ledges = [
    start, [314, 74, -27], [315, 74, -27], [315, 74, -26],
    [315, 73, -25], [315, 72, -24], [314, 71, -24],
    ...[-24, -25, -26, -27].map(z => [313, 71, z]),
    [313, 75, -28], ...Array.from({ length: 9 }, (_, i) => [312 - i, 75, -28]),
  ];
  const face = cell(314, 71, -28, 'stone');
  const floor = [...ledges.map(([x, y, z]) => cell(x, y - 1, z)), cell(313, 70, -28, 'stone')];
  const terrain = [...floor, face];
  let route;
  assert.deepEqual(dryWaypoint(terrain, start, walked, undefined, 'stone', undefined, undefined, undefined,
    { plannedRoute: steps => { route = steps; } }), [315, 74, -27]);
  assert.deepEqual(route.at(-1), stance);
  const continueToFace = cells => dryWaypoint(cells, [313, 71, -24], walked, undefined, 'stone',
    undefined, undefined, undefined, { requireStoneFace: true });
  assert.deepEqual(continueToFace(terrain), stance);
  assert.equal(continueToFace(floor), null);
});

test('a scout takes a dry shelter exit before retracing the hall (HhWhXC)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { onGround: true, position: { x: 269.56, y: 63, z: 251.49 } };
  const walked = [[268, 63, 250], [268, 63, 251], [269, 63, 251]];
  const hall = [
    ...[267, 268, 269, 270].map(x => cell(x, 62, 251, 'cobblestone')),
    cell(269, 66, 251, 'spruce_planks'),
    cell(270, 63, 251, 'spruce_door'), cell(270, 64, 251, 'spruce_door'),
  ];
  const scout = async footing => {
    const cells = [...hall, cell(271, 62, 251, footing)];
    const walks = [];
    await stepOut(async (name, args) => {
      if (name === 'get_blocks') return { cells };
      assert.equal(name, 'go_to');
      walks.push(args.pos);
      return { arrived: true };
    }, player, walked, undefined, 'stone');
    return walks;
  };
  assert.deepEqual(await scout('dirt_path'), [[271, 63, 251]]);
  assert.deepEqual(await scout('water'), [[267, 63, 251]]);
});

test('starter stone scouting cuts a dry exit from a two-tile camp ledge', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const bed = [487, 70, 30];
  const table = [487, 69, 27];
  const low = [487, 68, 28];
  const high = [487, 69, 29];
  const exit = [488, 70, 29];
  let terrain = [
    cell(487, 67, 28), cell(487, 68, 29), cell(487, 68, 27),
    cell(487, 69, 30), cell(487, 69, 31), cell(...table, 'crafting_table'),
    cell(...bed, 'brown_bed'), cell(487, 70, 31, 'brown_bed'),
    cell(...exit, 'dirt'), ...Array.from({ length: 8 }, (_, index) => cell(488 + index, 69, 29)),
  ];
  const pickaxe = { id: 'minecraft:wooden_pickaxe', count: 1, maxDamage: 59, damage: 0, slot: 1 };
  let at = high;
  let look;
  const cuts = [];
  const walks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: [pickaxe], mainHand: pickaxe };
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, timeOfDay: cuts.length ? 11_000 : 6000,
          position: { x: at[0] + 0.5, y: at[1], z: at[2] + 0.5 },
          crosshair: look && { pos: look, block: terrain.find(tile => String([tile.x, tile.y, tile.z]) === String(look))?.b } };
      case 'get_blocks': return { cells: terrain };
      case 'get_entities': return { entities: [] };
      case 'select_slot': return {};
      case 'look': look = args.at; return {};
      case 'break_block':
        assert.deepEqual(args.pos, exit);
        cuts.push(args.pos);
        terrain = terrain.filter(tile => String([tile.x, tile.y, tile.z]) !== String(exit));
        return { broken: true };
      case 'go_to':
        walks.push(args.pos);
        assert.ok([low, high, exit].some(tile => String(tile) === String(args.pos)));
        at = args.pos;
        return { arrived: true, position: [at[0] + 0.5, at[1], at[2] + 0.5] };
      default: assert.fail(name);
    }
  };
  await earnStoneKit(action, () => assert.fail('No materials for crafting'), { table, bed }, { beforeNight: true });
  assert.deepEqual(walks.slice(0, 2), [low, high]);
  assert.deepEqual(cuts, [exit], 'The stone scout must leave the repeated two-tile route');
  assert.deepEqual(at, exit);
});

test('a watcher takeover waits until the stone quarry stops producing (yAcm0E)', async t => {
  const { mkdtemp, rm, writeFile } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const { watcherWheel, requestName } = await import('./expedition-wheel.mjs');
  const report = await mkdtemp(join(tmpdir(), 'stone-wheel-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const at = '2026-12-10T12:19:20.022Z';
  const request = join(report, requestName);
  const ask = id => writeFile(request, JSON.stringify({ id, at, intent: id }));
  const rows = [];
  const yieldWheel = watcherWheel(report, {
    now: () => Date.parse(at), wait: () => rm(request), log: row => rows.push(row),
  });
  const camp = { table: [-312, 69, 175], bed: [-313, 69, 178] };
  const stone = 'minecraft:stone';
  const pickaxe = { id: 'minecraft:wooden_pickaxe', slot: 6, count: 1, maxDamage: 59, damage: 3 };
  const first = [-312, 65, 189];
  const next = [-312, 65, 190];
  const other = [-310, 65, 189];
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 7090, threats: [],
    position: { x: -310.7, y: 65, z: 189.677316 } };
  let cobblestone = 2;
  let aimed;
  const scouting = new Error('Reached scouting after the quarry stopped producing');
  const action = async (name, args) => {
    const yielded = await yieldWheel();
    if (cobblestone === 4 && yielded) throw scouting;
    assert.equal(yielded, false, 'A live mining streak keeps the wheel');
    switch (name) {
      case 'get_inventory': return { slots: [pickaxe, { id: 'minecraft:cobblestone', count: cobblestone }],
        mainHand: pickaxe };
      case 'observe': return { ...player, crosshair: aimed && { pos: aimed, block: stone } };
      case 'get_blocks':
        if (cobblestone === 4) {
          await ask('fresh scouting request');
          return { cells: [] };
        }
        return { cells: (cobblestone === 2 ? [first] : [next, other]).map(pos => cell(...pos, 'stone')) };
      case 'look':
        aimed = args.at;
        return {};
      case 'break_block':
        assert.deepEqual(args.pos, cobblestone === 2 ? first : next);
        cobblestone++;
        return { broken: true };
      case 'get_entities': return { entities: [] };
      default: assert.fail(name);
    }
  };
  await assert.rejects(earnStoneKit(action, () => assert.fail('The kit needs eleven cobblestone'), camp,
    { beforeNight: true, chooseMiningTarget: async (_, candidates) => {
      assert.equal(cobblestone, 3);
      await ask('dig stairs for Mushroom');
      return candidates.find(({ pos }) => String(pos) === String(next));
    } }), error => error === scouting);
  assert.deepEqual(rows.map(({ state, intent }) => [state, intent]), [
    ['declined', undefined], ['yielded', 'fresh scouting request'], ['resumed', undefined],
  ]);
});

test('keep mining until three consecutive quarries yield no more cobblestone (QqDSpb)', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const pickaxe = { id: 'minecraft:wooden_pickaxe', count: 1, damage: 10, maxDamage: 59, slot: 6 };
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 6289,
    position: { x: 27.025, y: 99, z: 116.478 } };
  const exits = [];
  let aimed;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { mainHand: pickaxe, slots: [pickaxe,
        { id: 'minecraft:cobblestone', count: exits.at(-1) ?? 0 }] };
      case 'observe': return { ...player, crosshair: { pos: aimed,
        block: aimed?.[1] === 99 ? 'minecraft:short_grass' : 'minecraft:grass_block' } };
      case 'select_slot': return {};
      case 'get_blocks':
        if (args.size[0] !== 7) return { cells: [] };
        return { cells: [cell(27, 98, 116), cell(27, 97, 117, 'dirt'), cell(27, 98, 117),
          cell(27, 99, 117, 'short_grass')] };
      case 'look': aimed = args.at; return {};
      case 'break_block':
        if (args.pos[1] === 99) return { broken: true };
        exits.push(exits.length ? 7 : 2);
        return { broken: false };
      default: assert.fail(name);
    }
  };
  await earnStoneKit(action, () => assert.fail('Still four cobblestone short'),
    { bed: [27, 98, 104], table: [25, 97, 105] }, { beforeNight: true, returnPoint: [27, 99, 116] });
  assert.deepEqual(exits, [2, 7, 7, 7, 7]);
});

test('E9M71G: bring the eleven stone back and finish both recipes before handing off', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const { controllerWheelReason } = await import('./expedition-wheel.mjs');
  const table = [214, 69, 476];
  const slots = [{ id: 'minecraft:cobblestone', count: 11 }, { id: 'minecraft:stick', count: 4 }];
  const player = { onGround: true, position: { x: 222.5, y: 69, z: 476.5 } };
  const crafts = [];
  let arrived = false;
  const action = async (name, args) => {
    // The watcher asked to go mine just as we stepped up to the table. It spent a recipe block on a step.
    if (arrived) assert.ok(controllerWheelReason(), `handed off at ${name}`);
    switch (name) {
      case 'get_inventory': return { slots };
      case 'observe': return player;
      case 'get_blocks': return { cells: [cell(...table, 'crafting_table'),
        ...Array.from({ length: 11 }, (_, i) => cell(214 + i, 68, 476))] };
      case 'look': return {};
      case 'go_to':
        player.position = { x: 215.5, y: 69, z: 476.5 };
        arrived = true;
        return { arrived: true, position: Object.values(player.position) };
      case 'interact_block':
        assert.deepEqual(args.pos, table);
        return { screenOpened: 'CraftingScreen' };
      case 'stop': return {};
      default: assert.fail(name);
    }
  };
  await earnStoneKit(action, async item => {
    assert.ok(controllerWheelReason(), `handed off before ${item}`);
    crafts.push(item);
  }, { table, bed: [216, 69, 474] });
  assert.ok(arrived);
  assert.deepEqual(crafts, ['minecraft:stone_pickaxe', 'minecraft:furnace']);
  assert.equal(controllerWheelReason(), undefined);
});

test('a carried stone pickaxe leaves only the eight-block furnace recipe (2d0Uoy)', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const pickaxe = { id: 'minecraft:stone_pickaxe', count: 1, damage: 8, maxDamage: 131 };
  const slots = [pickaxe, { id: 'minecraft:cobblestone', count: 8 }, { id: 'minecraft:stick', count: 3 },
    { id: 'minecraft:wooden_pickaxe', count: 1, damage: 11, maxDamage: 59, slot: 6 }];
  const crafts = [];
  await earnStoneKit(async name => {
    if (name === 'get_inventory') return { slots, mainHand: pickaxe };
    if (name === 'observe') return { position: { x: -94.5, y: 83, z: -10.512 }, onGround: true };
    if (name === 'interact_block') return { screenOpened: 'CraftingScreen' };
    if (name === 'stop') return {};
    assert.fail(`Unexpected ${name} with enough stone for the missing furnace`);
  }, async item => crafts.push(item), { table: [-95, 83, -12], bed: [-94, 86, -14] });
  assert.deepEqual(crafts, ['minecraft:furnace']);
});

test('a restored iron pickaxe needs only a furnace for the iron phase', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const pickaxe = { id: 'minecraft:iron_pickaxe', count: 1, maxDamage: 250, damage: 10 };
  const slots = [pickaxe, { id: 'minecraft:cobblestone', count: 8 }];
  const crafts = [];
  const table = [0, 64, 0];
  await earnStoneKit(async (name) => {
    if (name === 'get_inventory') return { slots, mainHand: pickaxe };
    if (name === 'observe') return { position: { x: 1, y: 64, z: 1 } };
    if (name === 'interact_block') return { screenOpened: 'CraftingScreen' };
    if (name === 'stop') return {};
    assert.fail(`Unexpected ${name} when the player already has a pickaxe and furnace materials`);
  }, async item => crafts.push(item), { table, bed: table }, { forIron: true });
  assert.deepEqual(crafts, ['minecraft:furnace']);
});

test('packs a bench and sticks before leaving camp to earn stone (p25pa0)', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const table = [229, 63, -165];
  const log = [230, 64, -163];
  const player = { inWorld: true, onGround: true, health: 20, timeOfDay: 550,
    position: { x: 229.4, y: 62.9375, z: -161.5 }, crosshair: { pos: log } };
  const pickaxe = { id: 'minecraft:wooden_pickaxe', count: 1, maxDamage: 59, damage: 1, slot: 6 };
  const stock = new Map([
    ['minecraft:cobblestone', 1], ['minecraft:stick', 1], ['minecraft:spruce_planks', 5],
  ]);
  const recipes = {
    'minecraft:spruce_planks': ['minecraft:spruce_log', 1],
    'minecraft:stick': ['minecraft:spruce_planks', 2],
    'minecraft:crafting_table': ['minecraft:spruce_planks', 4],
  };
  const reachStoneSurvey = new Error('Stone survey began with a portable kit');
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        return { slots: [pickaxe, ...[...stock].map(([id, count]) => ({ id, count }))] };
      case 'observe': return player;
      case 'scan_blocks': return { matches: [{ name: 'minecraft:spruce_log', positions: [log] }] };
      case 'go_to':
        assert.deepEqual(args.pos, log);
        return { arrived: true };
      case 'look': return {};
      case 'break_block':
        assert.deepEqual(args.pos, log);
        stock.set('minecraft:spruce_log', 1);
        return { broken: true };
      case 'get_entities': return { entities: [] };
      case 'select_slot': return { mainHand: pickaxe };
      case 'get_blocks':
        assert.deepEqual(args.size, [11, 9, 11]);
        assert.equal(stock.get('minecraft:crafting_table'), 1, 'Carry the workbench before scouting for stone');
        assert.equal(stock.get('minecraft:stick'), 5);
        throw reachStoneSurvey;
      default: assert.fail(`Unexpected ${name} while packing for the quarry`);
    }
  };
  await assert.rejects(earnStoneKit(action, async (item, amount) => {
    const [ingredient, cost] = recipes[item];
    assert.ok(stock.get(ingredient) >= cost);
    stock.set(ingredient, stock.get(ingredient) - cost);
    stock.set(item, (stock.get(item) ?? 0) + amount);
  }, { table, bed: [228, 63, -166] }), error => error === reachStoneSurvey);
});

for (const { title, beforeNight } of [
  { title: 'crafts the earned stone kit on supported ground when the camp table is far away', beforeNight: false },
  { title: 'Sh5HaN: use the carried log for a field table during daylight camp chores', beforeNight: true },
]) test(title, async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const campTable = beforeNight ? [28, 79, -16] : [42, 71, -30];
  const fieldTable = [29, 78, -6];
  const tableId = 'minecraft:crafting_table';
  const player = { inWorld: true, onGround: true, inWater: false, health: 17, timeOfDay: 6378,
    position: { x: 27.5, y: 78, z: -5.5 }, threats: [] };
  const items = [
    { id: 'minecraft:cobblestone', count: 11 },
    { id: 'minecraft:stick', count: 5 },
    { id: beforeNight ? 'minecraft:birch_log' : tableId, slot: 1, count: 1 },
  ];
  const crafts = [];
  let placed = false;
  let open = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory': return { slots: items };
      case 'get_blocks':
        return { cells: placed && args.size[0] === 1
          ? [cell(...fieldTable, 'crafting_table')]
          : [cell(27, 77, -6), cell(29, 77, -6)] };
      case 'select_slot': return { mainHand: { id: tableId } };
      case 'place_block':
        assert.deepEqual(args.pos, fieldTable);
        placed = true;
        return { placed: true, blockAtPos: tableId };
      case 'interact_block':
        assert.ok(placed);
        assert.deepEqual(args.pos, fieldTable);
        open = true;
        return { screenOpened: 'CraftingScreen' };
      case 'go_to':
        assert.ok(beforeNight);
        assert.deepEqual(crafts, ['minecraft:stone_pickaxe', 'minecraft:furnace']);
        return { arrived: true };
      case 'stop':
        open = false;
        return {};
      default: assert.fail(`Unexpected ${name} while crafting on the near side of the quarry`);
    }
  };
  await earnStoneKit(action, async item => {
    if (beforeNight && item === 'minecraft:birch_planks') {
      items[2] = { id: item, slot: 1, count: 4 };
      return;
    }
    if (beforeNight && item === tableId) {
      assert.equal(items[2].id, 'minecraft:birch_planks');
      items[2] = { id: item, slot: 1, count: 1 };
      return;
    }
    assert.ok(open);
    crafts.push(item);
  }, { table: campTable, bed: [37, 72, -32] }, { beforeNight });
  assert.deepEqual(crafts, ['minecraft:stone_pickaxe', 'minecraft:furnace']);
});

test('bvJmr6: keep following a long route that is closing on the quarry workbench', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const table = [0, 63, 0];
  const player = { inWorld: true, onGround: true, health: 20, food: 16, timeOfDay: 2843,
    position: { x: 29.5, y: 63, z: 0.5 } };
  const crafts = [];
  let steps = 0;
  const action = async (name, args) => {
    const x = Math.floor(player.position.x);
    switch (name) {
      case 'observe': return player;
      case 'get_inventory':
        return { slots: [{ id: 'minecraft:cobblestone', count: 11 }, { id: 'minecraft:stick', count: 5 }] };
      case 'get_blocks': return { cells: [cell(x, 62, 0), cell(x - 1, 62, 0)] };
      case 'go_to':
        if (crafts.length) return { arrived: true };
        assert.deepEqual(args.pos, [x - 1, 63, 0]);
        player.position.x--;
        steps++;
        return { arrived: true, position: Object.values(player.position) };
      case 'look': player.crosshair = { pos: args.at, block: 'minecraft:crafting_table' }; return {};
      case 'interact_block':
        assert.deepEqual(args.pos, table);
        assert.ok(x <= 3);
        return { screenOpened: 'CraftingScreen' };
      case 'stop': return {};
      default: assert.fail(name);
    }
  };
  await earnStoneKit(action, async item => crafts.push(item), { table, bed: [0, 63, 1] }, { beforeNight: true });
  assert.equal(steps, 26);
  assert.deepEqual(crafts, ['minecraft:stone_pickaxe', 'minecraft:furnace']);
});

test('small movements on the same ledge cannot extend a stalled workbench return', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  let surveys = 0;
  const action = async name => {
    if (name === 'get_inventory') return { slots: [
      { id: 'minecraft:cobblestone', count: 11 }, { id: 'minecraft:stick', count: 5 },
    ] };
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, food: 16, timeOfDay: 2843,
      position: { x: 6.95 - surveys * 0.01, y: 63, z: 0.5 } };
    if (name === 'get_blocks') {
      assert.ok(++surveys <= 24);
      return undefined;
    }
    assert.fail(name);
  };
  await assert.rejects(earnStoneKit(action, assert.fail, { table: [0, 63, 0], bed: [0, 63, 1] },
    { beforeNight: true }), /Could not walk back to the crafting table/);
  assert.equal(surveys, 24);
});

test('the workbench return cuts a stair out of a repeating quarry walk (xR5LDh)', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const table = [23, 69, 74];
  const player = { inWorld: true, onGround: true, health: 20, food: 18, timeOfDay: 8304,
    position: { x: 30.614, y: 68, z: 80.499 } };
  const cells = [cell(30, 67, 80, 'stone'), cell(31, 67, 80, 'stone'),
    cell(30, 68, 79, 'dirt'), cell(30, 69, 79, 'dirt'), cell(30, 70, 79),
    cell(30, 69, 78), cell(30, 69, 77), ...Array.from({ length: 8 }, (_, i) => cell(30 - i, 68, 76)),
    cell(23, 68, 75), cell(...table, 'crafting_table')];
  const terrain = new Map(cells.map(c => [String([c.x, c.y, c.z]), c]));
  const crafts = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return player;
      case 'get_inventory':
        return { slots: [{ id: 'minecraft:cobblestone', count: 11 }, { id: 'minecraft:stick', count: 5 }] };
      case 'get_blocks': return { cells: [...terrain.values()] };
      case 'look':
        player.crosshair = { pos: args.at, block: terrain.get(String(args.at))?.b };
        return {};
      case 'break_block':
        return { broken: terrain.delete(String(args.pos)) };
      case 'go_to': {
        const [x, y, z] = args.pos;
        if (z === 79) {
          assert.ok(terrain.has('30,68,79'));
          assert.ok(!terrain.has('30,69,79') && !terrain.has('30,70,79'));
        }
        player.position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: Object.values(player.position) };
      }
      case 'interact_block':
        assert.deepEqual(args.pos, table);
        return { screenOpened: 'CraftingScreen' };
      case 'stop': return {};
      default: assert.fail(name);
    }
  };
  await earnStoneKit(action, async item => crafts.push(item), { table, bed: [24, 69, 73] }, { beforeNight: true });
  assert.deepEqual(crafts, ['minecraft:stone_pickaxe', 'minecraft:furnace']);
});

test('rebuilds the stone workbench when the quarry blast leaves its old tile empty', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const tableId = 'minecraft:crafting_table';
  const oldTable = [-64, 83, 224];
  const newTable = [-65, 81, 225];
  const bed = [-63, 83, 225];
  const camp = { table: oldTable, bed };
  const player = { inWorld: true, onGround: true, health: 17.936855,
    position: { x: -65.7, y: 82, z: 226.11 } };
  // Supply one reachable log in the replay to exercise the replacement recipe.
  const log = [-65, 83, 228];
  const slots = [{ id: 'minecraft:cobblestone', count: 11 }, { id: 'minecraft:stick', count: 1 },
    { id: 'minecraft:oak_planks', count: 2 }];
  const crafts = [];
  let placed = false;
  let firstClick = true;
  let open = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { ...player, crosshair: { pos: log } };
      case 'get_inventory': return { slots };
      case 'get_blocks':
        if (String(args.center) === String(oldTable)) return { cells: [], stats: { unloadedChunks: 0 } };
        if (placed && args.size[0] === 1) return { cells: [cell(...newTable, 'crafting_table')] };
        return { cells: [cell(-66, 81, 226), cell(-65, 80, 225)] };
      case 'scan_blocks': return { matches: [{ name: 'minecraft:oak_log', positions: [log] }] };
      case 'look': return {};
      case 'break_block':
        assert.deepEqual(args.pos, log);
        slots.push({ id: 'minecraft:oak_log', count: 1 });
        return { broken: true };
      case 'get_entities': return { entities: [] };
      case 'select_slot': return { mainHand: { id: tableId } };
      case 'place_block':
        assert.deepEqual(args.pos, newTable);
        placed = true;
        return { placed: true, blockAtPos: tableId };
      case 'interact_block':
        if (firstClick) {
          firstClick = false;
          assert.deepEqual(args.pos, oldTable);
          return { error: 'there is no block at -64, 83, 224' };
        }
        assert.ok(placed);
        assert.deepEqual(args.pos, newTable);
        open = true;
        return { screenOpened: 'CraftingScreen' };
      case 'stop':
        open = false;
        return {};
      case 'go_to':
        assert.notDeepEqual(args.pos, oldTable);
        assert.ok([log, bed].some(pos => String(pos) === String(args.pos)), 'walk only to timber or bed');
        return { arrived: true };
      default: assert.fail(`Unexpected ${name} while replacing the missing workbench`);
    }
  };
  await earnStoneKit(action, async (item, count) => {
    crafts.push(item);
    if (item === 'minecraft:stick') {
      slots[1].count += count;
      slots[2].count -= 2;
    } else if (item === 'minecraft:oak_planks') {
      slots.pop();
      slots[2].count += count;
    } else if (item === tableId) {
      assert.equal(slots[2].count, 4);
      slots[2].count -= 4;
      slots.push({ id: tableId, count: 1, slot: 2 });
    } else assert.ok(open);
  }, camp, { beforeNight: true });
  assert.deepEqual(crafts, ['minecraft:stick', 'minecraft:oak_planks', tableId, 'minecraft:stone_pickaxe', 'minecraft:furnace']);
  assert.deepEqual(camp.table, newTable);
});

test('a restored quarry reclaims its nearby placed furnace before rebuilding tools', async () => {
  const { recoverNearbyQuarryFurnace } = await import('./expedition-home.mjs');
  const furnace = [11, 76, 163];
  const pickaxe = { id: 'minecraft:iron_pickaxe', count: 1, maxDamage: 250, damage: 10 };
  let pickedUp = false;
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, threats: [],
      position: { x: 10.5, y: 76, z: 164.2 }, crosshair: { pos: furnace, block: 'minecraft:furnace' } };
    if (name === 'scan_blocks') return { matches: [{ name: 'minecraft:furnace', positions: [[3, 76, 163], furnace] }] };
    if (name === 'get_inventory') return { mainHand: pickaxe,
      slots: pickedUp ? [pickaxe, { id: 'minecraft:furnace', count: 1 }] : [pickaxe] };
    if (name === 'look') return {};
    if (name === 'break_block') {
      assert.deepEqual(args.pos, furnace);
      return { broken: true };
    }
    if (name === 'go_to') {
      assert.deepEqual(args.pos, furnace);
      pickedUp = true;
      return { arrived: true };
    }
    assert.fail(name);
  };
  assert.equal(await recoverNearbyQuarryFurnace(action), true);
});

test('a field recovery holds a breathing surface bearing beyond the ordinary swim window', async () => {
  const { swimToDryGround } = await import('./expedition-home.mjs');
  const bank = 240;
  const terrain = Array.from({ length: bank }, (_, x) => cell(x, 62, 0, 'water'))
    .concat(cell(bank, 62, 0, 'dirt'), cell(bank + 1, 62, 0, 'dirt'));
  let x = 0.5;
  let pulses = 0;
  let largeViews = 0;
  const observe = () => ({ inWorld: true, health: 16, onGround: x >= bank, inWater: x < bank, air: 300,
    position: { x, y: x < bank ? 62.45 : 63, z: 0.5 } });
  const action = async (name, args) => {
    if (name === 'observe') return observe();
    if (name === 'get_blocks') {
      if (args.size[0] > 35) largeViews++;
      return { cells: terrain.filter(({ x, y, z }) => [x, y, z].every((value, index) =>
        Math.abs(value - args.center[index]) <= Math.floor(args.size[index] / 2))) };
    }
    assert.equal(name, 'move');
    assert.equal(args.yaw, -90);
    assert.equal(args.jump, true);
    assert.equal(args.forward, true);
    x += 3;
    pulses++;
    return {};
  };
  assert.equal(await swimToDryGround(action, observe(), false, undefined, { openWaterYaw: -90 }), true);
  assert.ok(pulses > 48);
  assert.ok(largeViews > 4);
});

test('eating restores the prior walking view', async () => {
  const { eatExpeditionMeal } = await import('./expedition-home.mjs');
  const viewChanges = [];
  const meal = 'minecraft:golden_carrot';
  const action = async (name, args) => {
    if (name === 'look') viewChanges.push(args.pitch);
    if (name === 'get_inventory') return { slots: [{ id: meal, count: 3, slot: 2 }] };
    if (name === 'select_slot') return { mainHand: { id: meal } };
    if (name === 'use_item') return { completed: true, food: 17 };
    return {};
  };
  assert.equal(await eatExpeditionMeal(action, { food: 11, pitch: 7 }, meal), true);
  assert.deepEqual(viewChanges, [-75, 7]);
});

test('aEEUwJ: cross an open snowy field without stopping for a one-block turn', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [-144, 70, -103];
  const goal = [-145, 70, -112];
  const field = [];
  for (let x = -146; x <= -143; x++) {
    for (let z = -113; z <= -102; z++) field.push(cell(x, 69, z), cell(x, 70, z, 'snow'));
  }
  const walk = cells => dryWaypoint(cells, start, [], goal, 'surface', new Set(), undefined, undefined, {
    smoothFrom: [-143.5, -102.5],
  });
  assert.deepEqual(walk(field), goal);
  for (const block of ['powder_snow', 'water', 'stone']) {
    assert.notDeepEqual(walk([...field, cell(-144, 70, -107, block)]), goal);
  }
  assert.notDeepEqual(walk([...field, cell(-144, 72, -107, 'spruce_leaves')]), goal, 'room above the snow');
  assert.notDeepEqual(walk(field.filter(c => c.x !== -144 || c.y !== 69 || c.z !== -107)), goal, 'missing ground');
});

test('a clear surveyed Overworld route walks the diagonal without braking at a grid corner', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [0, 64, 0];
  const destination = [5, 64, 5];
  const floor = Array.from({ length: 8 }, (_, x) =>
    Array.from({ length: 8 }, (_, z) => cell(x - 1, 63, z - 1))).flat();
  const route = cells => dryWaypoint(cells, start, [], destination, 'surface', new Set(), undefined, undefined, {
    smoothFrom: [0.5, 0.5],
  });
  assert.deepEqual(route(floor), destination);
  assert.notDeepEqual(route([...floor, cell(2, 64, 3, 'stone')]), destination);
  assert.notDeepEqual(route([...floor, cell(2, 63, 3, 'lava')]), destination);
});

test('Mushroom on a mineshaft fence post right beside the owner counts as regrouped', async () => {
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  // He stands on a fence top (y 0.5) 1.3 blocks away; the fence is not walkable footing for the route check.
  const dog = { uuid: 'original', health: 12, pos: [-1931.5, 0.5, -811.7] };
  const position = [-1932.5, 1, -810.9];
  const action = async name => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, timeOfDay: 1_000, dimension: 'minecraft:overworld',
          position: { x: position[0], y: position[1], z: position[2] } };
      case 'get_entities':
        return { entities: [{ ...dog, distance: Math.hypot(...dog.pos.map((value, axis) => value - position[axis])) }] };
      case 'get_blocks':
        return { cells: [{ x: -1932, y: -1, z: -812, b: 'minecraft:oak_fence' }], stats: { unloadedChunks: 0 } };
      default:
        assert.fail(name);
    }
  };
  const reunited = await regroupExpeditionCompanion(action, dog.uuid, dog.pos, [], { confirmWalkable: true });
  assert.equal(reunited.uuid, dog.uuid);
});

test('collectDroppedLog clears a feet-level leaf obstruction once and collects the log (#508)', async () => {
  const { collectDroppedLog } = await import('./expedition-home.mjs');
  const log = { id: 810, pos: [2.5, 64, 0.5], item: { id: 'minecraft:oak_log' } };
  let leafBroken = false;
  let attempts = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'go_to':
        attempts++;
        if (args.entityId === log.id && !leafBroken) {
          return { arrived: false, position: [0.5, 64, 0.5], reason: 'blocked by minecraft:oak_leaves at 1,64,0 (feet)' };
        }
        return { arrived: true, position: [2.5, 64, 0.5] };
      case 'break_block':
        assert.deepEqual(args.pos, [1, 64, 0]);
        leafBroken = true;
        return { broken: true };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  assert.equal(await collectDroppedLog(action, log), true);
  assert.equal(leafBroken, true);
  assert.equal(attempts, 2);
});

test('WOj3WP: gather the oak eleven blocks from bed without chasing timber beyond camp', async () => {
  const { harvestReachableLog } = await import('./expedition-home.mjs');
  const bed = [89, 68, -38];
  const trunk = [88, 69, -49];
  const log = { id: 'minecraft:oak_log', count: 1 };
  let position = { x: 88.96, y: 68, z: -38.30 };
  let cut = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, timeOfDay: 6688, position,
          crosshair: { pos: trunk, block: log.id } };
      case 'scan_blocks':
        return { matches: [{ name: log.id, positions: cut ? [[88, 69, -51]] : [trunk] }] };
      case 'go_to':
        assert.deepEqual(args.pos, trunk);
        position = { x: 88.5, y: 68, z: -47 };
        return { arrived: true };
      case 'look': return {};
      case 'break_block':
        assert.deepEqual(args.pos, trunk);
        cut = true;
        return { broken: true };
      case 'get_entities': return { entities: [] };
      case 'get_inventory': return { slots: cut ? [log] : [] };
      default: assert.fail(name);
    }
  };
  assert.equal(await harvestReachableLog(action, bed), log.id);
  assert.equal(await harvestReachableLog(action, bed), undefined);
});

test('WCnzwB: defer the camp wood run when a pillager has a clear shot', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const player = { position: { x: -365, y: 63, z: -357.5 }, health: 17.3, onGround: true,
    threats: [{ type: 'minecraft:pillager', distance: 7.5, lineOfSight: true }] };
  const action = async name => {
    if (name === 'get_inventory') return { slots: [{ id: 'minecraft:spruce_planks', count: 1 }] };
    if (name === 'observe') return player;
    assert.fail(`Started a wood run under fire: ${name}`);
  };
  assert.equal(await ensurePlanks(action, assert.fail, 3, undefined, { camp: [-365, 63, -358] }), false);
});

test('X7OFtt: clear the vine from the camp log and collect the wood', async () => {
  const { harvestReachableLog } = await import('./expedition-home.mjs');
  const bed = [552, 68, -145];
  const trunk = [547, 68, -152];
  const vine = [547, 68, -151];
  const log = { id: 1, pos: [547.5, 68, -151.5], item: { id: 'minecraft:jungle_log', count: 1 } };
  const cuts = [];
  let position = { x: 551.3150729629642, y: 67, z: -143.86996129211101 };
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, health: 20, timeOfDay: 8378, position,
          crosshair: cuts.length ? { pos: trunk, block: log.item.id } : { pos: vine, block: 'minecraft:vine' } };
      case 'scan_blocks': return { matches: [{ name: log.item.id, positions: [trunk] }] };
      case 'look': return {};
      case 'go_to':
        if (args.entityId === log.id) pickedUp = true;
        else position = { x: 547.7356796665649, y: 68, z: -149.91370440780636 };
        return { arrived: true };
      case 'break_block':
        cuts.push(args.pos);
        return { broken: true };
      case 'get_inventory': return { slots: pickedUp ? [log.item] : [] };
      case 'get_entities': return { entities: cuts.length === 2 && !pickedUp ? [log] : [] };
      default: assert.fail(name);
    }
  };
  assert.equal(await harvestReachableLog(action, bed, undefined, { attempts: 1 }), log.item.id);
  assert.deepEqual(cuts, [vine, trunk]);
});

test('harvestReachableLog stops chasing a permanently blocked dropped log instead of repeating 4x (#508)', async () => {
  const { harvestReachableLog } = await import('./expedition-home.mjs');
  const trunk = [1, 65, 0];
  const drop = { id: 911, pos: [2.5, 64, 0.5], item: { id: 'minecraft:oak_log' } };
  const floor = [cell(0, 63, 0), cell(0, 63, 1), cell(1, 63, 1), cell(1, 63, 0)];
  let dropWalks = 0;
  let pos = [0.5, 64, 0.5];
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return {
          inWorld: true, onGround: true, health: 20, inWater: false, dead: false,
          position: { x: pos[0], y: pos[1], z: pos[2] },
          crosshair: { pos: trunk, block: 'minecraft:oak_log' },
        };
      case 'scan_blocks':
        return { matches: [{ name: 'minecraft:oak_log', positions: [trunk] }] };
      case 'get_inventory':
        return { selectedSlot: 0, slots: [{ slot: 0, id: 'minecraft:iron_axe', count: 1 }] };
      case 'select_slot':
        return { selectedSlot: args.slot };
      case 'look':
        return { looked: true };
      case 'break_block':
        if (String(args.pos) === String(trunk)) return { broken: true };
        return { broken: false };
      case 'get_entities':
        return { entities: [drop] };
      case 'get_blocks':
        return { cells: floor, stats: { unloadedChunks: 0 } };
      case 'go_to':
        if (args.entityId === drop.id) {
          dropWalks++;
          return { arrived: false, position: pos, reason: 'blocked by minecraft:oak_leaves at 2,64,0 (feet)' };
        }
        if (args.pos) {
          pos = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
        }
        return { arrived: true, position: pos };
      default:
        assert.fail(`Unexpected action: ${name}`);
    }
  };
  await harvestReachableLog(action, [0, 64, 0], undefined, { attempts: 1 });
  assert.ok(dropWalks <= 3, `Expected blocked drop pursuit to stop quickly, got ${dropWalks} go_to calls`);
});

test('a mounted spear zombie closing on an unarmored player triggers stand-and-fight instead of walking away (#648)', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  let riderHp = 20;
  let riderX = 8.5;
  let mountVisible = false;
  const attacks = [];
  const walksAway = [];
  const player = {
    inWorld: true, onGround: true, health: 20, armor: 0, timeOfDay: 15_000,
    dimension: 'minecraft:overworld', position: { x: 0.5, y: 64, z: 0.5 },
    // The native 423J47 observe reply included the rider only. The horse was in get_entities.
    threats: [{ id: 401, type: 'minecraft:zombie', distance: 8, health: 20 }],
  };
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities':
        return {
          entities: riderHp > 0 ? [
            { id: 401, type: 'minecraft:zombie', hostile: true, distance: riderX - 0.5, health: riderHp, pos: [riderX, 65.2, 0.5] },
            ...(mountVisible ? [{ id: 402, type: 'minecraft:zombie_horse', distance: riderX - 0.5,
              health: 15, pos: [riderX, 64, 0.5] }] : []),
          ] : [],
        };
      case 'get_inventory':
        return { selectedSlot: 0, slots: [{ slot: 1, id: 'minecraft:iron_sword', count: 1 }] };
      case 'select_slot':
        return { selectedSlot: args.slot, mainHand: { id: 'minecraft:iron_sword' } };
      case 'stop':
        return { stopped: true };
      case 'look':
        return { looked: true };
      case 'observe':
        return {
          inWorld: true, onGround: true, health: 20, attackStrength: 1,
          position: { x: 0.5, y: 64, z: 0.5 },
          crosshair: riderX <= 3.6 ? { type: 'entity', id: 401 } : { type: 'miss' },
        };
      case 'go_to':
        if (args.entityId === 401) {
          riderX = 2.8;
          return { arrived: true, position: [0.5, 64, 0.5] };
        }
        walksAway.push(args.pos);
        return { arrived: true, position: args.pos };
      case 'attack_entity':
        attacks.push(args.entityId);
        riderHp -= 10;
        return { attacked: true, attackStrength: 0 };
      case 'get_blocks':
        return { cells: Array.from({ length: 17 }, (_, i) => cell(i - 8, 63, 0)) };
      default:
        assert.fail(name);
    }
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), false);
  mountVisible = true;
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.deepEqual(walksAway, []);
  assert.deepEqual(attacks, [401, 401]);
});

test('a shield-bearing player raises the shield while a mounted charger closes, then strikes it (#648)', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  let riderHp = 10;
  let riderX = 6.5;
  const uses = [];
  const attacks = [];
  const player = {
    inWorld: true, onGround: true, health: 20, armor: 0, timeOfDay: 15_000,
    dimension: 'minecraft:overworld', position: { x: 0.5, y: 64, z: 0.5 },
    offhand: { id: 'minecraft:shield' },
    threats: [{ id: 501, type: 'minecraft:zombie', distance: 6, health: 10 }],
  };
  const action = async (name, args) => {
    switch (name) {
      case 'get_entities':
        return {
          entities: riderHp > 0 ? [
            { id: 501, type: 'minecraft:zombie', hostile: true, distance: riderX - 0.5, health: riderHp, pos: [riderX, 65.2, 0.5] },
            { id: 502, type: 'minecraft:zombie_horse', hostile: false, distance: riderX - 0.5, health: 15, pos: [riderX, 64, 0.5] },
          ] : [],
        };
      case 'get_inventory':
        return { selectedSlot: 0, offhand: { id: 'minecraft:shield' }, slots: [{ slot: 0, id: 'minecraft:iron_sword', count: 1 }] };
      case 'stop':
        return { stopped: true };
      case 'look':
        return { looked: true };
      case 'use_item':
        uses.push(args.ticks);
        riderX = 3.0;
        return { completed: true };
      case 'observe':
        return {
          inWorld: true, onGround: true, health: 20, attackStrength: 1,
          offhand: { id: 'minecraft:shield' },
          position: { x: 0.5, y: 64, z: 0.5 },
          crosshair: riderX <= 3.6 ? { type: 'entity', id: 501 } : { type: 'miss' },
        };
      case 'attack_entity':
        attacks.push(args.entityId);
        riderHp = 0;
        return { attacked: true, attackStrength: 0 };
      default:
        assert.fail(name);
    }
  };
  assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
  assert.ok(uses.length >= 1, 'Expected shield raise while mounted charger closed');
  assert.deepEqual(attacks, [501]);
});

test('hwGAzO takes a quiet nighttime opening to shelter before scouting for timber again', async () => {
  const { canShelterTimberScout } = await import('./expedition-home.mjs');
  const scout = { inWorld: true, dimension: 'minecraft:overworld', timeOfDay: 14_940,
    onGround: true, health: 12.3, threats: [{ distance: 8.9, lineOfSight: false }] };
  assert.equal(canShelterTimberScout(scout), true);
  for (const change of [{ health: 20 }, { timeOfDay: 600 }, { inWater: true }, { onGround: false },
    { threats: [{ distance: 3.4, lineOfSight: false }] }, { threats: [{ distance: 9, lineOfSight: true }] },
    { threats: undefined }, { onFire: true }, { health: 6 }]) {
    assert.equal(canShelterTimberScout({ ...scout, ...change }), false);
  }
});

test('an empty-handed scout recovers dirt from the first shallow cut before digging a shelter', async () => {
  const { shelterUnderRangedFire } = await import('./expedition-home.mjs');
  for (const scenario of ['pickup', 'lost', 'stone']) {
    const terrain = new Map();
    for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) for (let y = 60; y < 64; y++) {
      terrain.set(String([x, y, z]), cell(x, y, z, y === 63 ? 'grass_block'
        : y === 62 && scenario === 'stone' ? 'stone' : 'dirt'));
    }
    const player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 12.3,
      position: { x: 0.5, y: 64, z: 0.5 }, gameTime: 14_940, timeOfDay: 14_940, threats: [] };
    const stock = { slots: [] };
    let aim;
    let slept = false;
    let pickupChecks = 0;
    const cuts = [];
    const action = async (name, args) => {
      if (name === 'set_reflexes') {
        assert.equal(args, undefined, 'Leave disabled evasion alone');
        return { evadeCreepers: false };
      }
      if (name === 'get_blocks') return { cells: [...terrain.values()] };
      if (name === 'get_inventory') {
        if (cuts.length === 1 && ++pickupChecks === 3 && scenario === 'pickup') {
          stock.slots.push({ id: 'minecraft:dirt', count: 1, slot: 0 });
          stock.mainHand = stock.slots[0];
        }
        return stock;
      }
      if (name === 'look') { aim = args.at; return {}; }
      if (name === 'observe') {
        const hit = terrain.get(String(aim));
        return { ...player, crosshair: hit ? { pos: aim, type: 'block', block: hit.b } : { type: 'miss' } };
      }
      if (name === 'select_slot') return { mainHand: stock.mainHand };
      if (name === 'break_block') {
        if (cuts.length) assert.equal(stock.mainHand?.id, 'minecraft:dirt');
        assert.ok(terrain.delete(String(args.pos)));
        cuts.push(args.pos);
        if (cuts.length <= 3) player.position.y = args.pos[1];
        return { broken: true };
      }
      if (name === 'place_block') {
        assert.deepEqual(args.pos, [0, 63, 0]);
        assert.equal(player.position.y, 61);
        terrain.set(String(args.pos), cell(...args.pos, 'dirt'));
        return { blockAtPos: stock.mainHand.id };
      }
      if (name === 'go_to') {
        player.position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      }
      assert.fail(name);
    };
    const result = await shelterUnderRangedFire(action, player, { waitThroughNight: true, wait: async ms => {
      if (ms === 2500) {
        assert.equal(terrain.get('0,63,0')?.b, 'minecraft:dirt');
        slept = true;
        player.gameTime = 24_010;
        player.timeOfDay = 10;
      }
    } });
    assert.equal(result, scenario === 'pickup', scenario);
    assert.equal(slept, scenario === 'pickup');
    if (result) assert.equal(player.position.y, 64);
    else assert.equal(cuts.length, scenario === 'stone' ? 0 : 1);
  }
});

test('VOjK6p: only dig out the floor over Mushroom when the next step can hold the player', async () => {
  const { tunnelTowardCompanion } = await import('./expedition-home.mjs');
  for (const ground of [undefined, 'short_grass', 'powder_snow', 'stone', 'stone_brick_stairs']) {
    const cells = [cell(13, 111, 12, 'grass_block')];
    if (ground) cells.push(cell(13, 110, 12, ground));
    const cuts = [], walked = [];
    const action = async (name, args) => {
      switch (name) {
        case 'observe':
          return { inWorld: true, onGround: true, health: 20, timeOfDay: 1030, threats: [],
            position: { x: 13.58, y: 112, z: 12.5 } };
        case 'get_blocks': return { cells, stats: { unloadedChunks: 0 } };
        case 'get_inventory': return { slots: [] };
        case 'break_block': cuts.push(args.pos); return { broken: true };
        case 'go_to': walked.push(args.pos); return { arrived: true };
        default: assert.fail(name);
      }
    };
    await tunnelTowardCompanion(action, async () => ({ pos: [13.2, 104, 12.1], distance: 8 }), 1);
    const supported = ['stone', 'stone_brick_stairs'].includes(ground);
    assert.equal(cuts.some(pos => String(pos) === '13,111,12'), supported, String(ground));
    assert.deepEqual(walked, supported ? [[13, 111, 12]] : []);
  }
});

test('a healthy daylight scout continues on new ground or after gathering wood (liMcEl, T3lv18)', async () => {
  const { canContinueTimberScout } = await import('./expedition-home.mjs');
  const scout = { inWorld: true, onGround: true, dimension: 'minecraft:overworld', timeOfDay: 4020,
    position: { x: -628, y: 93, z: 226 }, food: 19, health: 20, threats: [] };
  const trail = Array.from({ length: 48 }, (_, i) => [-628, 93, 130 + 2 * i]);
  assert.equal(canContinueTimberScout(scout, trail, 32), true);
  const nearby = [[-628, 82, 221], ...trail];
  const pickup = [...Array(24).fill(0), 1];
  assert.equal(canContinueTimberScout(scout, nearby, 32), false);
  assert.equal(canContinueTimberScout(scout, nearby, 32, pickup), true);
  assert.equal(canContinueTimberScout(scout, nearby, 32, Array(25).fill(1)), false);
  assert.equal(canContinueTimberScout(scout, trail.slice(-12), 32), false);
  for (const change of [{ position: undefined }, { onGround: false }, { inWater: true }, { food: 6 }, { health: 11 },
    { timeOfDay: 12_000 }, { threats: [{ distance: 8 }] }]) {
    assert.equal(canContinueTimberScout({ ...scout, ...change }, trail, 32), false);
    assert.equal(canContinueTimberScout({ ...scout, ...change }, nearby, 32, pickup), false);
  }
});

test('OTabTi steps down onto the intact spawner to reach the portal landing', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const here = [824, 0, 1299];
  const stance = [824, -1, 1297];
  const floor = [cell(824, -1, 1299, 'stone_bricks'), cell(824, -2, 1297, 'stone_bricks')];
  let route;
  const step = (...blocks) => dryWaypoint([...floor, ...blocks], here, [here], undefined,
    'stronghold', new Set(), undefined, [stance], { plannedRoute: path => { route = path; } });
  const spawner = cell(824, -2, 1298, 'spawner');
  assert.deepEqual(step(spawner), stance);
  assert.deepEqual(route, [[824, -1, 1298], stance]);
  assert.equal(step(), null);
  assert.equal(step(spawner, cell(824, -1, 1298, 'lava')), null);
});

test('IV7kng clears a vine blocking the exit cut without mining the floor or a wall', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const here = [-5, 63, -19];
  const leaf = [-4, 64, -19];
  const vine = [-5, 64, -19];
  const floor = [-5, 62, -19];
  const player = { inWorld: true, onGround: true, health: 20, position: { x: -4.3, y: 63.0625, z: -18.7 } };
  const cells = [cell(...floor, 'mangrove_leaves'), cell(-4, 62, -19, 'mangrove_leaves'),
    cell(...leaf, 'mangrove_leaves'), cell(...vine, 'vine'), cell(-5, 63, -19, 'moss_carpet'),
    cell(-6, 64, -19, 'stone')];
  for (const blocker of [vine, floor, [-6, 64, -19], leaf]) {
    const cuts = [];
    const action = async (name, { pos }) => {
      assert.equal(name, 'break_block');
      cuts.push(pos);
      return String(pos) === String(leaf)
        ? { status: 'blocked', reason: 'blocked', blockedAt: blocker } : { broken: true };
    };
    const moved = await stepOut(action, player, [here, here, here], undefined, 'timber',
      new Set(), undefined, undefined, 90, { volume: { cells } });
    assert.equal(moved, blocker === vine);
    assert.deepEqual(cuts, blocker === vine ? [leaf, vine] : [leaf]);
  }
});

test('De2whK clears the leaf in front of a workbench site before clicking through it', async () => {
  const { placeBeside } = await import('./expedition-home.mjs');
  const table = 'minecraft:crafting_table';
  const position = { x: -32.42, y: 63, z: -38.41 };
  const spot = [-32, 63, -38], screen = [-32, 64, -39];
  for (const occupied of [false, true]) {
    const cuts = [];
    const blocked = { status: 'blocked', blockedAt: screen };
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { position, inWorld: true, onGround: true };
        case 'get_inventory': return { slots: [{ id: table, slot: 0, count: 1 }] };
        case 'select_slot': return { mainHand: { id: table } };
        case 'get_blocks': return { cells: args.size[0] === 1 ? [cell(...spot, 'crafting_table')] : [
          cell(-32, 62, -38), cell(...screen, 'mangrove_leaves'),
          ...(occupied ? [cell(...spot, 'mangrove_leaves'), cell(-32, 64, -38, 'mangrove_leaves')] : []),
        ] };
        case 'break_block':
          if (String(args.pos) === String(spot) && !cuts.length) return blocked;
          cuts.push(args.pos);
          return { broken: true };
        case 'place_block':
          assert.deepEqual(args.pos, spot);
          if (!cuts.length) return blocked;
          assert.deepEqual(cuts, occupied ? [screen, spot] : [screen]);
          return { placed: true, blockAtPos: table };
        default: assert.fail(name);
      }
    };
    assert.deepEqual(await placeBeside(action, table), spot);
  }
});

test('EKQv7y: go back for the same dog when he cannot catch up on a safe food walk', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', health: 12, distance: 14.99, pos: [273.06, 65, 158.03] };
  const close = { ...dog, distance: 4, pos: [279, 64, 148.3] };
  const drop = { id: 81, distance: 2, pos: [279, 64, 142.3], item: { id: 'minecraft:rabbit' } };
  let checks = 0;
  let stocked = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots: stocked ? [{ id: drop.item.id, count: 1 }] : [] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 6, timeOfDay: 81,
        dimension: 'minecraft:overworld', position: { x: 279.002, y: 64, z: 144.3 }, threats: [] };
      case 'get_entities':
        if (!args.type) return { entities: [drop] };
        if (args.radius === 24) checks++;
        if (args.radius === 128) assert.equal(checks, 7, 'give him time to walk back first');
        return { entities: [checks < 7 || args.radius === 24 ? dog : close] };
      case 'go_to':
        assert.equal(checks, 7);
        assert.equal(args.entityId, drop.id);
        stocked = true;
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  assert.ok(await forageExpeditionMeal(action, { companionUuid: dog.uuid }));
  assert.ok(stocked);
});

test('VlIOzc: pause a safe food walk for the original dog to catch up', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const dog = { uuid: 'original', distance: 12.97, pos: [-125.73, 65, -299.06], health: 12 };
  const close = { ...dog, distance: 3, pos: [-116, 64, -295] };
  const drop = { id: 81, distance: 2, pos: [-111.8, 64, -294.4], item: { id: 'minecraft:beef' } };
  // VC9KPQ: a short walk to loose food ended just above the ground with Mushroom 17.79 blocks back.
  for (const [returning, airborne] of [[true, false], [false, false], [true, true], [false, true]]) {
    const trailing = airborne ? { ...dog, distance: 17.79, pos: [-131.59, 64, -294.4] } : dog;
    let landed = !airborne;
    let checks = 0;
    let stocked = false;
    const action = async (name, args) => {
      switch (name) {
        case 'get_inventory': return { slots: stocked ? [{ id: drop.item.id, count: 1 }] : [] };
        case 'observe': {
          const onGround = landed;
          landed = true;
          return { inWorld: true, onGround, health: 20, food: 6, timeOfDay: 68,
            dimension: 'minecraft:overworld', position: { x: -113.8, y: onGround ? 64 : 64.00133, z: -294.4 }, threats: [] };
        }
        case 'get_entities':
          if (!args.type) return { entities: [drop] };
          if (++checks === 1) return { entities: args.radius >= trailing.distance ? [trailing] : [] };
          return { entities: [{ ...close, uuid: returning ? dog.uuid : 'other' }] };
        case 'go_to':
          assert.ok(returning && checks >= 2);
          assert.equal(args.entityId, drop.id);
          stocked = true;
          return { arrived: true };
        default: assert.fail(name);
      }
    };
    assert.equal(await forageExpeditionMeal(action, { companionUuid: dog.uuid }), returning);
    assert.equal(stocked, returning);
  }
});

function snowyDrop(depth = 5, width = 5) {
  const ridge = [cell(-1, 72, 0), cell(0, 72, 0), cell(0, 71, 0, 'dirt'),
    cell(0, 70, 0, 'dirt'), cell(0, 73, 0, 'snow')];
  for (let x = 1; x <= width; x++) ridge.push(cell(x, 72 - depth, 0), cell(x, 73 - depth, 0, 'snow'));
  return ridge;
}

test('rIkZC6: clear the powder between the ridge and a lower trail toward the flock', async () => {
  const { descendScoutingLedge } = await import('./expedition-home.mjs');
  const { powderSnowExit } = await import('./expedition-navigation.mjs');
  const start = [24, 125, -111];
  const toward = [44.77, 118, -143.81];
  const floors = [124, 123, 122, 119, 117, 116, 116, 116, 116, 116];
  const cells = floors.map((y, i) => cell(24, y, -111 - i, 'dirt'));
  const drift = [0, 1, 1, 3, 3, 3].flatMap((depth, i) =>
    Array.from({ length: depth }, (_, j) => cell(24, floors[i] + j + 1, -111 - i, 'powder_snow')));
  const volume = { origin: [11, 115, -124], size: [27, 21, 27], cells: [...cells, ...drift] };
  const passage = (ground, goal = toward) => powderSnowExit([...ground, ...drift], start, { toward: goal, survey: volume });
  assert.deepEqual(powderSnowExit(volume.cells, start, { toward, survey: { ...volume, stats: { unloadedChunks: 1 } } }), [], 'unknown terrain');
  assert.deepEqual(passage([...cells, cell(24, 118, -117, 'water')]), [], 'flooded landing');
  assert.deepEqual(passage(cells.slice(0, -1)), [], 'no dry path after the crossing');
  assert.deepEqual(passage(cells.filter(c => c.z !== -114)), [], 'missing support');
  assert.deepEqual(passage(cells, [24, 125, -80]), [], 'wrong way');
  const steps = passage(cells);
  assert.deepEqual(steps.at(-1)?.landing, [24, 117, -117]);
  const walk = async (hazard, warning) => {
    let falling = false;
    const player = { inWorld: true, onGround: true, health: 20, position: { x: 24.5, y: 125, z: -110.5 } };
    const cuts = [];
    const action = async (name, args) => {
      if (name === 'get_blocks') return volume;
      if (name === 'observe') {
        if (falling) {
          falling = false;
          return { ...player, onGround: false, position: { ...player.position, y: 123.92 } };
        }
        return player;
      }
      if (name === 'get_entities') return { entities: [] };
      if (name === 'break_block') {
        assert.ok(drift.some(c => String([c.x, c.y, c.z]) === String(args.pos)));
        cuts.push(args.pos);
        return { broken: true };
      }
      if (name === 'go_to') {
        const [x, y, z] = args.pos;
        player.position = { x: x + 0.5, y, z: z + 0.5 };
        if (warning && z === -113) {
          falling = true;
          if (warning === 'water') player.inWater = true;
          return { arrived: false, position: [24.51, 124, warning === 'short' ? -111.9 : -112.17],
            reason: 'drop of more than 3 blocks ahead, stopped' };
        }
        if (hazard) player.threats = [{ distance: 5 }];
        return { arrived: true, position: Object.values(player.position) };
      }
      assert.fail(name);
    };
    await descendScoutingLedge(action, player, toward, new Set());
    return cuts;
  };
  assert.deepEqual(await walk(true), [[24, 124, -112]], 'stop before digging under threat');
  assert.deepEqual(await walk(false), steps.flatMap(s => s.clear));
  // qUcPaG: the walker stopped over the planned column while the player was still coming down.
  assert.deepEqual(await walk(false, 'landing'), steps.flatMap(s => s.clear));
  for (const stop of ['water', 'short']) {
    assert.deepEqual(await walk(false, stop), [[24, 124, -112], [24, 123, -113]]);
  }
});

test('2tVu3B: a flock beyond a five-block drop is reachable by lowering the lip from beside it', async () => {
  const { scoutingDescent } = await import('./expedition-navigation.mjs');
  const plan = (cells, goal = [61, 70, 0]) => scoutingDescent(cells, [0, 73, 0], goal);
  assert.deepEqual(plan(snowyDrop()), {
    stand: [-1, 73, 0], step: [0, 71, 0], landing: [1, 68, 0],
    clear: [[0, 73, 0], [0, 72, 0], [0, 71, 0]],
  });
  assert.deepEqual(plan(snowyDrop(4)).step, [0, 72, 0]);
  assert.equal(plan(snowyDrop(3)), undefined, 'walk a passable drop without digging');
  assert.equal(plan(snowyDrop(6)), undefined, 'do not dig out of reach');
  assert.equal(plan(snowyDrop(5, 2)), undefined, 'the landing needs a dry exit');
  assert.equal(plan(snowyDrop(), [-60, 70, 0]), undefined, 'never dig away from the flock');
  for (const block of ['water', 'lava', 'powder_snow', 'gravel']) {
    assert.equal(plan([...snowyDrop(), cell(0, 71, 1, block)]), undefined, block);
  }
});

test('the scout steps back before breaking the edge and checks both landings separately', async () => {
  const { descendScoutingLedge } = await import('./expedition-home.mjs');
  let cells = snowyDrop();
  const walked = [];
  const player = { inWorld: true, health: 20, onGround: true, position: { x: 0.5, y: 73, z: 0.5 } };
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_blocks') return { cells };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'go_to') {
      walked.push(args.pos);
      const [x, y, z] = args.pos;
      player.position = { x: x + 0.5, y, z: z + 0.5 };
      return { arrived: true };
    }
    if (name === 'look') {
      const block = cells.find(b => String([b.x, b.y, b.z]) === String(args.at));
      player.crosshair = { pos: args.at, block: block.b };
      return;
    }
    if (name === 'break_block') {
      assert.equal(player.position.x, -0.5);
      cells = cells.filter(b => String([b.x, b.y, b.z]) !== String(args.pos));
      return { broken: true };
    }
    assert.fail(name);
  };
  assert.ok(await descendScoutingLedge(action, player, [61, 70, 0], new Set()));
  assert.deepEqual(walked, [[-1, 73, 0], [0, 71, 0], [1, 68, 0]]);
});

test('m4UuLL: use the last daylight for a nearby third wool when the bed is otherwise ready', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const go = new Error('walking to flock');
  const dig = new Error('taking cover');
  for (const [wool, distance, timeOfDay, health, planks, expected] of [
    [2, 14, 11_838, 20, 5, go],
    [1, 14, 11_838, 20, 5, dig],
    [2, 48, 11_838, 20, 5, dig],
    [2, 14, 12_500, 20, 5, dig],
    [2, 14, 11_838, 12, 5, dig],
    [2, 14, 11_838, 20, 2, dig],
  ]) {
    const player = { inWorld: true, onGround: true, health, food: 19, dimension: 'minecraft:overworld',
      timeOfDay, gameTime: timeOfDay, threats: [], position: { x: -654.5, y: 71, z: -171.5 } };
    const sheep = { id: 2930, type: 'minecraft:sheep', distance, pos: [-654.5 - distance, 71, -171.5] };
    const action = async (name, args) => {
      if (name === 'get_inventory') return { slots: [
        { id: 'minecraft:crafting_table', count: 1, slot: 0 },
        { id: 'minecraft:black_wool', count: wool, slot: 3 },
        { id: 'minecraft:spruce_planks', count: planks, slot: 8 },
      ] };
      if (name === 'observe') return { ...player };
      if (name === 'get_entities') return { entities: args.type === 'sheep' ? [sheep] : [] };
      if (name === 'get_blocks') {
        if (args.size[0] === 9) throw dig;
        return { cells: Array.from({ length: 12 }, (_, i) => cell(-655 - i, 70, -172)) };
      }
      if (name === 'go_to') {
        assert.ok(args.pos[0] < -655);
        throw go;
      }
      assert.fail(name);
    };
    await assert.rejects(gatherWool(action, async () => false), error => error === expected,
      JSON.stringify({ wool, distance, timeOfDay, health, planks }));
  }
});

test('fkqggT: follow dry terraces through a valley toward a distant sheep', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const sheep = { id: 1439, type: 'minecraft:sheep', pos: [-59, 69, 245] };
  const cells = [cell(-23, 72, 214), cell(-24, 71, 214), cell(-24, 68, 215),
    cell(-24, 66, 216), cell(-24, 64, 217), ...[-24, -25, -26, -27, -28, -29].map(x => cell(x, 63, 218))];
  let position = { x: -23.836, y: 72, z: 214.494 };
  const steps = [[-24, 69, 215], [-24, 67, 216], [-24, 65, 217]];
  const descended = new Error('Reached the valley floor approach');
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, food: 12, position, threats: [] };
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: args.type === 'sheep'
        ? [{ ...sheep, distance: Math.hypot(position.x + 59, position.y - 69, position.z - 245) }] : [] };
      case 'get_blocks': {
        const bottom = args.center[1] - Math.floor(args.size[1] / 2);
        return { cells: cells.filter(c => c.y >= bottom), stats: { unloadedChunks: 0 } };
      }
      case 'go_to': {
        assert.deepEqual(args.pos, steps.shift());
        if (!steps.length) throw descended;
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: Object.values(position), player: { onGround: true } };
      }
      default: assert.fail(name);
    }
  };
  await assert.rejects(gatherWool(action, async () => false), descended);
});

test('Q2aNoq surveys above the ridge before cutting a way off a repeated ledge', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const start = [-17, 83, 21];
  const player = { inWorld: true, onGround: true, health: 20, food: 14,
    position: { x: -16.30000001192093, y: 83, z: 21.58778795786089 } };
  const blocks = [cell(-17, 82, 21, 'oak_planks'), cell(-17, 83, 20, 'dirt'), cell(-17, 84, 20),
    cell(-16, 84, 20, 'dirt'), cell(-16, 85, 20, 'dirt'), cell(-16, 86, 20),
    cell(-15, 85, 20), cell(-15, 86, 20, 'dark_oak_leaves'),
    ...[-14, -13, -12, -11].map(x => cell(x, 86, 20))];
  const firstCut = new Error('first cut');
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') {
      const origin = args.center.map((v, i) => v - Math.floor(args.size[i] / 2));
      return { origin, size: args.size, cells: blocks.filter(({ x, y, z }) =>
        [x, y, z].every((v, i) => v >= origin[i] && v < origin[i] + args.size[i])) };
    }
    if (name === 'look') {
      player.crosshair = { pos: args.at, block: 'minecraft:grass_block' };
      return {};
    }
    if (name === 'break_block') {
      assert.deepEqual(args.pos, [-17, 84, 20]);
      throw firstCut;
    }
    assert.fail(name);
  };
  await assert.rejects(stepOut(action, player, [start, start, start], [-22.51, 86, 15.88],
    undefined, new Set(), undefined, undefined, 90, { rejectedClimbs: new Set() }), firstCut);
});

test('8oDWcg: returning to camp with eight cobblestone earns the furnace before sleep', async () => {
  const { earnStoneKit } = await import('./expedition-home.mjs');
  const table = [61, 66, 1];
  const pick = { id: 'minecraft:wooden_pickaxe', count: 1, damage: 9, maxDamage: 59 };
  const crafts = [];
  await earnStoneKit(async (name, args) => {
    switch (name) {
      case 'get_inventory': return { mainHand: pick, slots: [pick, { id: 'minecraft:cobblestone', count: 8 }] };
      case 'observe': return { inWorld: true, onGround: true, health: 20, timeOfDay: 6293,
        position: { x: 60.502, y: 67, z: 2.372 } };
      case 'get_blocks': return { cells: [] };
      case 'get_entities': return { entities: [] };
      case 'interact_block': assert.deepEqual(args.pos, table); return { screenOpened: 'CraftingScreen' };
      case 'stop': assert.equal(args.closeScreen, true); return {};
      default: assert.fail(name);
    }
  }, async item => crafts.push(item), { table, bed: [62, 66, 2] },
  { beforeNight: true, chooseWork: () => 'camp' });
  assert.deepEqual(crafts, ['minecraft:furnace']);
});

test('a missed landing preserves the approach already walked down the ledge (5vGgVh)', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, position: { x: -260.5, y: 92, z: -71.5 } };
  const landing = [-267, 89, -72];
  const volume = { cells: [91, 91, 91, 90, 90, 89, 88, 88].map((y, i) => cell(-261 - i, y, -72)) };
  const rejected = new Set();
  const action = async (name, args) => {
    if (name === 'go_to') {
      assert.deepEqual(args.pos, landing);
      return { arrived: true, position: [-266.26, 90.23, -71.5] };
    }
    assert.equal(name, 'observe');
    return { ...player, position: { x: -267.012, y: 89, z: -71.5 } };
  };
  assert.equal(await stepOut(action, player, [], undefined, 'grass', rejected, undefined, undefined, 90,
    { volume, exactTargets: [landing] }), false);
  assert.equal(rejected.size, 0);
});

test('NGKY9G: leave the line between pursuers and another bear across open ice', async () => {
  const { giveBearsSpace } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, position: { x: -104.501, y: 63, z: -313.309 } };
  const entities = [
    { id: 834, pos: [-104.3, 63, -302.25], distance: 11.44 },
    { id: 835, pos: [-101.76, 63, -299.92], distance: 14.03 },
    { id: 1517, pos: [-103, 63, -326.3], distance: 12.71 },
  ].map(entity => ({ ...entity, type: 'minecraft:polar_bear' }));
  const cells = [];
  for (let x = -113; x <= -105; x++) {
    for (let z = -322; z <= -314; z++) cells.push(cell(x, 62, z, 'ice'));
  }
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities };
    if (name === 'set_reflexes') return {};
    if (name === 'get_blocks') return { cells };
    if (name === 'observe') return player;
    if (name === 'look') return {};
    assert.equal(name, 'go_to');
    assert.ok(args.pos[0] < -105, `Take the open ice west instead of heading north to ${args.pos}`);
    return { arrived: true, position: args.pos };
  };
  assert.equal(await giveBearsSpace(action, player, [], new Set(), undefined, entities), true);
});

test('8Dpp8z: step into a solid trunk before retracing a canopy branch', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { inWorld: true, position: { x: 62.54, y: 71, z: -1.58 }, onGround: true, health: 20 };
  const here = [62, 71, -2];
  const back = [61, 71, -2];
  const cells = [cell(61, 70, -2, 'oak_log'), cell(62, 70, -2, 'oak_log'),
    ...[69, 70, 71, 73].map(y => cell(63, y, -2, 'oak_log'))];
  const actions = [];
  let current = player;
  const scout = () => stepOut(async (name, args) => {
    if (name === 'observe') return current;
    if (name === 'get_blocks') return { cells: cells.filter(c => c.y !== 71) };
    if (name === 'go_to') current = { ...player, position: { x: 63.5, y: 71, z: -1.5 } };
    actions.push([name, args.pos]);
    return { broken: true, arrived: true, position: [63.5, 71, -1.5] };
  }, player, [here, back, here, back, here], [124.82, 69, 1.23], undefined, new Set(), undefined, undefined, 90,
  { volume: { cells }, leaveCanopy: async () => false });
  assert.ok(await scout());
  assert.deepEqual(actions, [['break_block', [63, 71, -2]], ['go_to', [63, 71, -2]]]);
  actions.length = 0;
  current = player;
  cells.push(cell(63, 72, -2, 'oak_log'));
  await scout();
  assert.ok(!actions.some(([name]) => name === 'break_block'));
});

test('fR2Iq7: follow the long downhill scouting leg before a tied sidestep', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const start = [-7, 80, -12];
  const cells = [
    [79, 79, 79, 79, 79, 79, 78, 78, 77, 77, 77, 76, 76],
    [79, 79, 79, 79, 78, 78, 78, 78, 77, 77, 76, 76, 76],
    [79, 79, 78, 78, 78, 78, 78, 77, 77, 77, 76, 76, 75],
    [78, 78, 78, 78, 78, 78, 77, 77, 77, 76, 76, 76, 75],
  ].flatMap((row, i) => row.map((y, j) => cell(i - 9, y, -11 - j)));
  const next = dryWaypoint(cells, start, [[-15, 86, -11], [-7, 80, -11], start],
    undefined, 'surface', new Set(), undefined, undefined, { preferPasture: true, explorationSector: 1 });
  assert.deepEqual(next, [-7, 77, -22]);
});

test('quarry exit follows stairs after arriving under the landing (unzkYP)', async () => {
  const { climbQuarry } = await import('./expedition-home.mjs');
  const bottom = [103, 82, 85];
  const exit = [103, 85, 85];
  const route = [[103, 82, 84], [104, 83, 84], [104, 84, 85], exit];
  const cells = [bottom, ...route].map(([x, y, z]) => cell(x, y - 1, z, 'stone'));
  const moves = [];
  let current = bottom;
  const action = async (name, args) => {
    const [x, y, z] = current;
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position: { x: x + 0.5, y, z: z + 0.5 } };
      case 'get_blocks': return { cells };
      case 'look': return {};
      case 'go_to':
        moves.push(args.pos);
        current = args.pos[1] > y + 1 ? bottom : args.pos;
        return { arrived: true, position: [current[0] + 0.5, current[1], current[2] + 0.5] };
      default: assert.fail(name);
    }
  };
  assert.ok(await climbQuarry(action, exit));
  assert.deepEqual(moves, [exit, ...route]);
});

test('ysGHCm: finish the surveyed drop onto a village path while scouting for stone', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 17.5, y: 76, z: -17.5 } };
  const landing = [17, 75, -19];
  const volume = { cells: [cell(17, 75, -18), cell(17, 74, -19, 'dirt_path')] };
  const arrivals = [];
  const action = async (name, args) => {
    if (name === 'go_to') {
      assert.deepEqual(args.pos, landing);
      return { arrived: true, position: [17.5, 75.94, -18.38] };
    }
    assert.equal(name, 'observe');
    return { ...player, position: { x: 17.49, y: 74.9375, z: -18.86 } };
  };
  assert.equal(await stepOut(action, player, [], undefined, 'stone', undefined, undefined, undefined, 90,
    { volume, exactTargets: [landing], onDryArrival: at => arrivals.push(at) }), true);
  assert.deepEqual(arrivals, [[17.49, 74.9375, -18.86]]);
});

test('vefYQ0: search the fresh pasture for food before walking out onto empty ice', async () => {
  const { forageExpeditionMeal } = await import('./expedition-home.mjs');
  const cells = Array.from({ length: 11 }, (_, x) => cell(x, 62, 0, 'ice'));
  for (let z = 1; z <= 6; z++) {
    for (let x = -1; x <= 1; x++) cells.push(cell(x, 62, z, 'grass_block'));
  }
  const moves = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', health: 20,
        onGround: true, timeOfDay: 1800, position: { x: 0.5, y: 63, z: 0.5 } };
      case 'get_inventory': return { slots: [] };
      case 'get_entities': return { entities: [] };
      case 'get_blocks': return { cells };
      case 'go_to': moves.push(args.pos); return { arrived: true };
      default: assert.fail(name);
    }
  };
  await forageExpeditionMeal(action, { maxAttempts: 1 });
  assert.equal(moves.length, 1);
  assert.ok(moves[0][2] >= 5, `scouted ${moves[0]}`);
});
