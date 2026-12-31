const assert = require('node:assert/strict');
const test = require('node:test');

test('stronghold triangulation accepts forward intersections and rejects unstable bearings', async () => {
  const { intersectEyeBearings } = await import('./expedition-eye-route.mjs');
  const first = { origin: { x: 0, z: 0 }, bearing: { x: 0, z: 1 } };
  const normal = Math.hypot(16, 48);
  const second = { origin: { x: 16, z: 0 }, bearing: { x: -16 / normal, z: 48 / normal } };
  const result = intersectEyeBearings(first, second);
  assert.equal(result.x, 0);
  assert.ok(Math.abs(result.z - 48) < 0.001);
  assert.equal(intersectEyeBearings(first, { ...second, bearing: { x: 0.01, z: 1 } }), null);
  assert.equal(intersectEyeBearings(first, { ...second, bearing: { x: 16 / normal, z: -48 / normal } }), null);
});

const cell = (x, y, z, block) => ({ x, y, z, b: `minecraft:${block}` });
const frame = [-1, 0, 1].flatMap(i => [
  cell(-2, 64, i, 'end_portal_frame'), cell(2, 64, i, 'end_portal_frame'),
  cell(i, 64, -2, 'end_portal_frame'), cell(i, 64, 2, 'end_portal_frame'),
]);
const center = [0, 64, 0];
const player = { x: 0.5, y: 64, z: 4.5 };
const dryFloor = [cell(0, 63, 3, 'stone_bricks'), cell(3, 63, 0, 'stone_bricks')];
const water = cell(0, 64, 3, 'water');
const roof = cell(3, 66, 0, 'stone_bricks');

test('a stronghold bearing uses observed horizontal flight and ignores vertical motion', async () => {
  const { eyeBearing } = await import('./expedition-eye-route.mjs');
  assert.equal(eyeBearing([4, 62, 3], [4, 69, 3]), null);
  assert.deepEqual(eyeBearing([4, 62, 3], [1, 63, 7]), { x: -0.6, z: 0.8, distance: 5 });
});

test('the single-eye replay walks in the observed direction with the original dog', async () => {
  const { scoutByEye } = await import('./expedition-eye-route.mjs');
  const eye = { uuid: 'thrown-eye', pos: [0, 65, 0] };
  const ground = Array.from({ length: 12 }, (_, x) => cell(x, 63, 0, 'grass_block'));
  const readings = [];
  let position = { x: 0.5, y: 64, z: 0.5 };
  let flight;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', health: 20, onGround: true, position };
      case 'get_inventory': return { slots: [{ slot: 0, id: 'minecraft:ender_eye', count: 1 }] };
      case 'select_slot': return { mainHand: { id: 'minecraft:ender_eye' } };
      case 'look': return {};
      case 'use_item': flight = 0; return {};
      case 'get_entities':
        if (args.type === 'minecraft:eye_of_ender') {
          return { entities: flight === undefined ? [] : [{ ...eye, pos: [flight++ * 5, 65, 0] }] };
        }
        return { entities: [{ uuid: 'original', health: 12 }] };
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: [position.x, position.y, position.z] };
      default: assert.fail(name);
    }
  };
  await scoutByEye(action, 'original', reading => readings.push(reading));
  assert.deepEqual(readings, [{ x: 1, z: 0, distance: 5, eye: eye.uuid }]);
  assert.ok(position.x >= 8.5);
});

test('End entry finds the full observed ring and sorts dry, unobstructed approaches by distance', async () => {
  const { findEndRing } = await import('./expedition-end-entry.mjs');
  const ring = findEndRing([...frame, ...dryFloor], player);
  assert.deepEqual(ring.center, center);
  assert.equal(ring.frame.length, 12);
  assert.deepEqual(ring.approaches, [[0, 64, 3], [3, 64, 0]]);
  assert.equal(ring.lit, false);
  assert.equal(findEndRing([...frame.slice(1), ...dryFloor], player), undefined);
  assert.equal(findEndRing([...frame, ...dryFloor, water, roof], player), undefined);
});

test('generated portal rooms expose lower interaction stances and a raised entry', async () => {
  const { findEndRing } = await import('./expedition-end-entry.mjs');
  const platform = [
    cell(-3, 64, 0, 'cracked_stone_bricks'),
    cell(0, 61, 3, 'mossy_stone_bricks'),
    cell(0, 62, 3, 'cave_air'),
  ];
  assert.deepEqual(findEndRing([...frame, ...platform], player).approaches, [[0, 62, 3], [-3, 65, 0]]);
});

test('OJTbyM: lighting the dry landing leaves it usable beside the End portal', async () => {
  const { findEndRing } = await import('./expedition-end-entry.mjs');
  const landing = [0, 65, 3];
  const ledge = [...frame, cell(0, 64, 3, 'cracked_stone_bricks')];
  assert.deepEqual(findEndRing([...ledge, cell(...landing, 'torch')], player).approaches, [landing]);
  assert.deepEqual(findEndRing([...ledge, cell(0, 66, 3, 'wall_torch')], player).approaches, [landing]);
  for (const block of ['stone_bricks', 'iron_bars', 'lava', 'water']) {
    assert.equal(findEndRing([...ledge, cell(...landing, block)], player), undefined, block);
  }
  assert.equal(findEndRing([...ledge, cell(0, 64, 0, 'torch')], player), undefined);
});

test('stronghold scouting holds the same surveyed target across walks and avoids exhausted endpoints', async () => {
  const { planStrongholdScout } = await import('./expedition-navigation.mjs');
  const cells = Array.from({ length: 7 }, (_, x) => cell(x, 63, 0, 'stone_bricks'));
  const visited = [0, 1, 2, 3].map(x => [x, 64, 0]);
  const tried = new Set(['6,64,0']);
  const rejected = new Set();
  const from = [3, 64, 0];
  const plan = planStrongholdScout(cells, from, visited, rejected, tried);
  assert.deepEqual(plan.target, [5, 64, 0]);
  assert.ok(plan.step[0] > from[0]);
  tried.add(String(plan.target));

  const afterOneStep = [4, 64, 0];
  assert.deepEqual(planStrongholdScout(cells, afterOneStep, [...visited, afterOneStep], rejected, tried, plan.target),
    { target: plan.target, step: plan.target });
  const exhausted = planStrongholdScout(cells, plan.target, [...visited, afterOneStep, plan.target], rejected, tried,
    plan.target);
  assert.equal(exhausted.target, undefined);
  assert.equal(exhausted.step, null);
});

test('stronghold scouting uses the Eye fix as a horizontal bias among unexplored corridors', async () => {
  const { planStrongholdScout } = await import('./expedition-navigation.mjs');
  const cells = Array.from({ length: 13 }, (_, x) => cell(x - 6, 63, 0, 'stone_bricks'));
  const here = [0, 64, 0];
  const rejected = new Set();
  const tried = new Set();
  const east = planStrongholdScout(cells, here, [here], rejected, tried, undefined, { surfaceFix: [90, 108, 0] });
  const west = planStrongholdScout(cells, here, [here], rejected, tried, undefined, { surfaceFix: [-90, 108, 0] });
  assert.deepEqual(east.target, [6, 64, 0]);
  assert.deepEqual(west.target, [-6, 64, 0]);

  const visited = [here, ...[1, 2, 3, 4, 5, 6].map(x => [x, 64, 0])];
  const next = planStrongholdScout(cells, here, visited, rejected, tried, undefined, { surfaceFix: [90, 108, 0] });
  assert.ok(next.target[0] < 0);
  assert.deepEqual(next.target.slice(1), [64, 0]);
});

test('stronghold scouting prefers a connected frontier, with nearby torchlight as a tie-break', async () => {
  const { planStrongholdScout } = await import('./expedition-navigation.mjs');
  const cells = Array.from({ length: 7 }, (_, x) => cell(x - 3, 63, 0, 'stone_bricks'));
  const here = [0, 64, 0];
  const tried = new Set(['3,64,-1', '3,64,1', '-3,64,-1', '-3,64,1']);
  for (const x of [-3, 3]) {
    const open = planStrongholdScout([...cells, cell(x, 63, -1, 'stone_bricks'), cell(x, 63, 1, 'stone_bricks')],
      here, [here], new Set(), tried);
    assert.deepEqual(open.target, [x, 64, 0]);
    const lit = planStrongholdScout([...cells, cell(x, 65, 1, 'wall_torch')], here, [here], new Set(), tried);
    assert.deepEqual(lit.target, [x, 64, 0]);
  }
});

test('portal-room search uses the saved Eye fix while the frame is out of view', async () => {
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  const cells = Array.from({ length: 13 }, (_, x) => cell(x - 6, 63, 0, 'stone_bricks'));
  const stop = new Error('captured the first scouting move');
  const go = [];
  const action = async (name, args) => {
    if (name === 'observe') return { position: { x: 0.5, y: 64, z: 0.5 }, inWorld: true, onGround: true,
      dimension: 'minecraft:overworld', health: 20, gameTime: 100 };
    if (name === 'get_entities') return { entities: [{ uuid: 'original', health: 12, distance: 2 }] };
    if (name === 'get_blocks') return { cells };
    if (name === 'go_to') {
      go.push(args.pos);
      throw stop;
    }
    assert.fail(name);
  };
  for (const x of [-90, 90]) {
    await assert.rejects(findStrongholdPortalRoom(action, 'original', undefined, { surfaceFix: [x, 120, 0] }), stop);
    const waypoint = go.shift();
    assert.equal(Math.sign(waypoint[0]), Math.sign(x));
    assert.deepEqual(waypoint.slice(1), [64, 0]);
  }
  assert.deepEqual(go, []);
});

test('a player on fresh bridge footing extends it across the gap before stepping back', async t => {
  let clock = 0;
  t.mock.method(performance, 'now', () => clock);
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  const cells = [...frame, dryFloor[0], cell(0, 63, 9, 'stone_bricks')];
  const stack = { slot: 1, id: 'minecraft:stone_bricks', count: 5 };
  const walks = [];
  const reached = new Error('reached the far bank');
  let position = { x: 0.5, y: 64, z: 9.5 };
  const action = async (name, args) => {
    if (name === 'observe') return { position, inWorld: true, onGround: true, health: 20,
      dimension: 'minecraft:overworld', gameTime: 100 };
    if (name === 'get_entities') return { entities: [{ uuid: 'original', health: 12, distance: 2 }] };
    if (name === 'get_blocks' && args.size[0] === 39 && stack.count === 5) clock += 21_000;
    if (name === 'get_blocks') return { cells: cells.filter(({ x, y, z }) =>
      [x, y, z].every((n, i) => Math.abs(n - args.center[i]) <= Math.floor(args.size[i] / 2))) };
    if (name === 'get_inventory') return { slots: stack.count ? [stack] : [] };
    if (name === 'select_slot') return { mainHand: stack };
    if (name === 'place_block') {
      assert.deepEqual(args.pos, [0, 63, Math.floor(position.z) - 1]);
      cells.push(cell(...args.pos, 'stone_bricks'));
      stack.count--;
      return { placed: true, blockAtPos: stack.id };
    }
    if (name === 'go_to') {
      assert.ok(cells.some(c => c.x === 0 && c.y === 63 && c.z === args.pos[2]), String(args.pos));
      assert.ok(args.pos[2] < Math.floor(position.z), 'backtracked to ' + args.pos + ' with ' + stack.count + ' blocks');
      walks.push(args.pos[2]);
      if (args.pos[2] === 3) throw reached;
      position = { x: 0.5, y: 64, z: args.pos[2] + 0.5 };
      return { arrived: true, position: [position.x, 64, position.z] };
    }
    assert.fail(name);
  };
  await assert.rejects(findStrongholdPortalRoom(action, 'original'), reached);
  assert.deepEqual(walks, [8, 7, 6, 5, 4, 3]);
  assert.equal(stack.count, 0);
});

test('v8T26e: survey from the reunion before trying a second route around lava', async () => {
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  const cells = [...frame, ...[3, 4, 5, 6, 7, 8].flatMap(z =>
    [cell(0, 63, z, 'stone_bricks'), cell(1, 63, z, 'stone_bricks')]),
  cell(1, 64, 5, 'stone_bricks'), cell(1, 65, 5, 'stone_bricks'), cell(3, 64, 8, 'lava')];
  const surveyed = new Error('surveyed from the new bank');
  let x = 0.5;
  const action = async (name, args) => {
    if (name === 'observe') return { position: { x, y: 64, z: 8.5 }, inWorld: true, onGround: true,
      dimension: 'minecraft:overworld', health: 20, gameTime: 100 };
    if (name === 'get_entities') return { entities: [{ uuid: 'original', health: 12, distance: 3 }] };
    if (name === 'get_blocks') {
      if (x === 0.5) return { cells };
      assert.deepEqual(args.center, [6, 64, 8]);
      throw surveyed;
    }
    assert.equal(name, 'go_to');
    assert.equal(x, 0.5, 'the previous fallback is now across lava');
    x = 6.5;
    return { arrived: false, position: [x, 64, 8.5], reason: 'interrupted: regrouped with Mushroom' };
  };
  await assert.rejects(findStrongholdPortalRoom(action, 'original'), surveyed);
});

test('SkLlIx: take the stairs across a lower room even when the portal is level with the ledge', async () => {
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  const cells = [...frame, cell(0, 64, 11, 'cobblestone'),
    ...[10, 9, 8, 7].map(z => cell(0, 61, z, 'stone_bricks')),
    cell(0, 62, 6, 'stone_brick_stairs'), cell(0, 63, 5, 'stone_brick_stairs'),
    cell(0, 64, 4, 'stone_bricks'), cell(0, 64, 3, 'stone_bricks')];
  const moved = new Error('Walking down to the dry aisle');
  let surveys = 0;
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, health: 20, gameTime: 500, onGround: true,
      dimension: 'minecraft:overworld', position: { x: 0.5, y: 65, z: 11.5 } };
    if (name === 'get_entities') return { entities: [{ uuid: 'original', health: 12, distance: 2 }] };
    if (name === 'get_blocks') {
      if (args.size[0] === 39) assert.equal(++surveys, 1, 'Still watching the room from the ledge');
      return { cells, stats: { unloadedChunks: 0 } };
    }
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'look') return {};
    if (name === 'go_to') {
      assert.deepEqual(args.pos, [0, 62, 10]);
      throw moved;
    }
    assert.fail(name);
  };
  await assert.rejects(findStrongholdPortalRoom(action, 'original'), moved);
});

test('oItQfp: lower the last brick of a bridge to walk under a low ceiling into a dry hall', async () => {
  const { strongholdPassage } = await import('./expedition-end-entry.mjs');
  const here = [1726, 34, 122];
  const floor = [1726, 33, 122];
  const hall = [cell(...floor, 'stone_bricks'), cell(1726, 32, 122, 'stone_bricks'),
    ...[1727, 1728, 1729].flatMap(x => [cell(x, 31, 122, 'stone_bricks'),
      cell(x, 35, 122, 'cracked_stone_bricks'), cell(x, 36, 122, 'water')])];
  const plan = (cells, targets = [[1747, 35, 122]], rejected = new Set(), descent = { maxDrop: 3, checkDropExit: true }) =>
    strongholdPassage(cells, here, targets, new Set(), rejected, undefined, [], descent);
  assert.deepEqual(plan(hall)?.clear, [floor]);
  assert.deepEqual(plan(hall)?.far, [1727, 32, 122]);
  assert.equal(plan(hall.filter(c => c.y !== 32)), null);
  assert.equal(plan(hall.filter(c => c.x !== 1728)), null);
  assert.equal(plan(hall, [[1702, 32, 122]]), null);
  assert.equal(plan(hall, undefined, new Set([String(floor)])), null);
  assert.equal(plan(hall, undefined, undefined, null), null);
  assert.equal(plan([...hall, cell(1726, 33, 121, 'water')]), null);
  assert.equal(plan([...hall, cell(1727, 34, 122, 'iron_bars')]), null);
  assert.equal(plan([...hall, cell(...floor, 'infested_stone_bricks')]), null);
});

test('V5NHoB: cut one stair beside a high ledge only if Mushroom can follow all the way to the portal', async () => {
  const { strongholdPassage } = await import('./expedition-end-entry.mjs');
  const here = [0, 66, 11];
  const wall = [1, 65, 11];
  const cells = [cell(0, 65, 11, 'stone_bricks'), cell(1, 65, 11, 'stone_bricks'),
    cell(1, 67, 11, 'mossy_stone_bricks'), cell(1, 64, 11, 'cracked_stone_bricks'),
    ...[10, 9, 8, 7].map(z => cell(1, 61, z, 'stone_bricks')),
    cell(1, 62, 6, 'stone_brick_stairs'), cell(1, 63, 5, 'stone_brick_stairs'),
    cell(1, 64, 4, 'stone_brick_stairs'), cell(1, 64, 3, 'stone_bricks')];
  const plan = (view, rejected = new Set(), descent = { maxDrop: 3, checkDropExit: true }) =>
    strongholdPassage(view, here, [[1, 65, 3]], new Set(), rejected, undefined, [], descent);
  assert.deepEqual(plan(cells)?.clear, [[1, 67, 11], wall]);
  assert.equal(plan(cells, new Set([String(wall)])), null);
  assert.equal(plan(cells, new Set(), null), null);
  assert.equal(plan(cells.filter(c => c.z !== 7)), null);
  assert.equal(plan(cells.filter(c => c.z !== 11 || c.y !== 64)), null);
  assert.equal(plan([...cells, cell(2, 65, 11, 'lava')]), null);
  assert.equal(plan([...cells, cell(1, 68, 11, 'gravel')]), null);
  assert.equal(plan([...cells, cell(1, 66, 11, 'infested_stone_bricks')]), null);
});

test('7qU0oq starts a supported cut when the room is known and no corridor continues', async () => {
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  const cells = [...frame, ...dryFloor, cell(0, 63, 12, 'stone')];
  for (let z = 8; z < 12; z++) for (let y = 63; y <= 66; y++) cells.push(cell(0, y, z, 'stone'));
  const started = new Error('started the cut');
  let rooms = 0;
  const action = async (name, args) => {
    if (name === 'observe') return { position: { x: 0.5, y: 64, z: 12.5 }, inWorld: true, onGround: true,
      dimension: 'minecraft:overworld', health: 20, gameTime: 100, crosshair: { pos: [0, 65, 11], block: 'minecraft:stone' } };
    if (name === 'get_entities') return { entities: [{ uuid: 'original', health: 12, distance: 2 }] };
    if (name === 'get_blocks') {
      if (args.size[0] === 39) assert.equal(++rooms, 1, 'same dead end surveyed again');
      return { cells: cells.filter(({ x, y, z }) =>
        [x, y, z].every((n, i) => Math.abs(n - args.center[i]) <= Math.floor(args.size[i] / 2))) };
    }
    const pick = { slot: 0, id: 'minecraft:iron_pickaxe', count: 1, maxDamage: 250, damage: 4 };
    if (name === 'get_inventory') return { slots: [pick], mainHand: pick };
    if (name === 'select_slot') return { mainHand: pick };
    if (name === 'look') return {};
    if (name === 'break_block') {
      assert.deepEqual(args.pos, [0, 65, 11]);
      throw started;
    }
    assert.fail(name);
  };
  await assert.rejects(findStrongholdPortalRoom(action, 'original'), started);
});

test('7qU0oq skips the level return step when looking for a way down', async t => {
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  let clock = 0;
  t.mock.method(performance, 'now', () => clock);
  const moved = new Error('downhill');
  const action = async (name, args) => {
    if (name === 'observe') return { position: { x: 16.5, y: 67, z: 0.5 }, inWorld: true, onGround: true,
      dimension: 'minecraft:overworld', health: 20, gameTime: 100 };
    if (name === 'get_entities') return { entities: [{ uuid: 'original', health: 12, distance: 2 }] };
    if (name === 'get_blocks') {
      if (args.size[0] === 39) {
        clock += 21_000;
        return { cells: [...frame, ...dryFloor] };
      }
      if (args.size[0] === 1 && args.size[1] === 9) {
        const [x, , z] = args.center;
        return { cells: [cell(x, x === 15 ? 66 : 65, z, 'stone')] };
      }
      return { cells: [] };
    }
    if (name === 'move') {
      assert.notEqual(args.yaw, 90, 'west just leads back along the same floor');
      throw moved;
    }
    assert.fail(name);
  };
  await assert.rejects(findStrongholdPortalRoom(action, 'original'), moved);
});

test('portal-room search backs off when the progress window expires and recovery cannot move', async t => {
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  const finished = new Error('captured the next room survey after failed recovery');
  const actualNow = performance.now.bind(performance);
  const surveys = [];
  let offset = 0;
  t.mock.method(performance, 'now', () => actualNow() + offset);
  const action = async (name, args) => {
    if (name === 'observe') return { position: { x: 16.5, y: 64, z: 0.5 }, inWorld: true, onGround: true,
      dimension: 'minecraft:overworld', health: 20, gameTime: 100 };
    if (name === 'get_entities') return { entities: [{ uuid: 'original', health: 12, distance: 2 }] };
    if (name === 'get_blocks') {
      if (args.size[0] !== 39) return { cells: [] };
      surveys.push(actualNow());
      if (surveys.length === 2) offset = 21_000;
      if (surveys.length === 3) throw finished;
      return { cells: [...frame, ...dryFloor] };
    }
    assert.fail(name);
  };
  await assert.rejects(findStrongholdPortalRoom(action, 'original'), finished);
  assert.ok(surveys[2] - surveys[1] >= 950, 'trapped recovery should wait before surveying again');
});

test('stronghold scouting resamples a missing pose before acting on a doorway', async () => {
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  let observations = 0;
  let surveys = 0;
  const reports = [];
  const action = async name => {
    if (name === 'observe') {
      observations++;
      if (observations === 2 || observations === 3) return null;
      return { position: { ...player, z: 3.5 }, onGround: true, inWorld: true, health: 20,
        dimension: 'minecraft:overworld', gameTime: 0 };
    }
    if (name === 'get_entities') return { entities: [{ uuid: 'original', health: 20, distance: 2 }] };
    if (name === 'get_blocks') return { cells: ++surveys === 1 ? [] : [...frame, ...dryFloor] };
    assert.fail(name);
  };
  const ring = await findStrongholdPortalRoom(action, 'original', label => reports.push(label));
  assert.deepEqual(ring.center, center);
  assert.deepEqual(reports, ['portal_room']);
  assert.equal(observations, 7);
});

test('portal-room completion rechecks the surveyed landing after syncing with Mushroom', async () => {
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  const landing = [0, 64, 3];
  const settled = { x: 0.5, y: 64, z: 3.5 };
  let position = settled;
  let dogChecks = 0;
  const walks = [];
  const reports = [];
  const action = async (name, args) => {
    if (name === 'observe') return { position, onGround: true, inWorld: true, health: 20,
      dimension: 'minecraft:overworld', gameTime: 0 };
    if (name === 'get_entities') {
      // The live recorder saw a takeover move the player off the landing
      // while Rules was checking that the original dog was with them.
      if (++dogChecks === 2) position = { x: 0.5, y: 64, z: 4.5 };
      return { entities: [{ uuid: 'original', health: 20, distance: 2 }] };
    }
    if (name === 'get_blocks') return { cells: [...frame, ...dryFloor, cell(0, 63, 4, 'stone_bricks')] };
    if (name === 'go_to') {
      walks.push(args.pos);
      position = settled;
      return { arrived: true, position: [position.x, position.y, position.z] };
    }
    assert.fail(name);
  };
  const room = await findStrongholdPortalRoom(action, 'original', (kind, result) => reports.push({ kind, ...result }));
  assert.deepEqual(room.center, center);
  assert.deepEqual(walks, [landing]);
  assert.deepEqual(reports, [{ kind: 'portal_room', center, from: landing }]);
});

test('the portal room is reached together only after the original Mushroom catches up', async () => {
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  const position = { x: 0.5, y: 64, z: 3.5 };
  let arrivals = 0;
  const action = async (name, args) => {
    if (name === 'observe') return { position, onGround: true, inWorld: true, health: 20,
      dimension: 'minecraft:overworld', gameTime: 0 };
    if (name === 'get_entities') {
      if (args.radius !== 64) return { entities: [{ uuid: 'original', health: 12, distance: 2 }] };
      return { entities: [
        { uuid: 'other', health: 12, distance: 2 },
        { uuid: 'original', health: 12, distance: ++arrivals === 1 ? 18 : 15.9 },
      ] };
    }
    if (name === 'get_blocks') return { cells: [...frame, ...dryFloor] };
    assert.fail(name);
  };
  const reports = [];
  await findStrongholdPortalRoom(action, 'original', kind => reports.push([kind, arrivals]));
  assert.deepEqual(reports, [['portal_room', 2]]);
});

test('End entry requires all nine vanilla portal blocks when deciding if it can cross', async () => {
  const { findEndRing } = await import('./expedition-end-entry.mjs');
  const portal = [-1, 0, 1].flatMap(x => [-1, 0, 1].map(z => cell(x, 64, z, 'end_portal')));
  assert.equal(findEndRing([...frame, ...dryFloor, ...portal.slice(1)], player), undefined);
  assert.equal(findEndRing([...frame, ...dryFloor, ...portal], player).lit, true);
});

test('starter timber recovery remembers a surviving grove after the first tree is spent', async () => {
  const { observedTimberAnchor } = await import('./expedition-eye-route.mjs');
  const observed = positions => ({ action: 'scan_blocks', observation: {
    matches: [{ name: 'minecraft:oak_log', positions }],
  } });
  const cut = pos => ({ action: 'break_block', args: { pos }, observation: { broken: true } });
  const solitary = [[24, 69, 66], [24, 70, 66], [24, 71, 66], [24, 72, 66]];
  const grove = [[42, 79, 10], [42, 80, 10], [42, 81, 10]];
  const missing = [[30, 70, 49], [30, 71, 49], [30, 72, 49]];
  const trace = [observed([...grove, ...missing]), cut(missing[1]), observed(solitary), ...solitary.map(cut)]
    .map(row => JSON.stringify(row)).join('\n') + '\n{';
  assert.deepEqual(observedTimberAnchor(trace, [24, 69, 64]), grove[0]);
  assert.equal(observedTimberAnchor(trace, [0, 69, 180]), undefined);
});

test('the ore return trail contains grounded outbound observations and ends at the first ore pickup', async () => {
  const { campOutboundTrail } = await import('./expedition-eye-route.mjs');
  const home = [0, 64, 0];
  const point = (x, changes = {}) => ({ action: 'observe', observation: {
    dimension: 'minecraft:overworld', onGround: true, position: { x, y: 64, z: 0.5 }, ...changes,
  } });
  const events = [point(0.5), point(6.5), point(12.5, { inWater: true }), point(16.5), point(6.5), point(13.5),
    { action: 'get_inventory', observation: { slots: [{ id: 'minecraft:raw_iron', count: 1 }] } }, point(88.5)];
  const trace = events.map(row => JSON.stringify(row)).join('\n{partial row\n') + '\n{"unfinished":';
  const waypoints = [[0, 64, 0], [6, 64, 0], [13, 64, 0]];
  assert.deepEqual(campOutboundTrail(trace, home, { beforeIron: true }), waypoints);
  assert.deepEqual(campOutboundTrail(trace, home), [...waypoints, [88, 64, 0]]);
  assert.deepEqual(campOutboundTrail(trace, home, { beforeIron: true, through: [13, 64, 0] }), waypoints);
  assert.deepEqual(campOutboundTrail(trace, home, { beforeIron: true, through: [88, 64, 0] }), []);
});

test('the camp return drops quarry excursions when the player revisits the same ground', async () => {
  const { campOutboundTrail } = await import('./expedition-eye-route.mjs');
  const bed = [-180, 71, -90];
  const surface = [-62, 72, -67];
  const oldExit = [-39, 70, -56];
  const last = [-53, 64, -59];
  const rows = [bed, [-66, 73, -73], surface, [-51, 72, -78], oldExit,
    [-39, 65, -54], [-47, 71, -57], [-61, 72, -65], last].map(([x, y, z]) => JSON.stringify({
    action: 'observe',
    observation: { onGround: true, dimension: 'minecraft:overworld', position: { x, y, z } },
  }));
  assert.deepEqual(campOutboundTrail(rows.join('\n') + '\n', bed), [bed, [-66, 73, -73], surface, last]);
});

test('the care return preserves the dry trail from the quarry exit to the meal', async () => {
  const { campOutboundTrail } = await import('./expedition-eye-route.mjs');
  const bed = [0, 64, 0];
  const approach = [6, 64, 0];
  const entrance = [12, 64, 0];
  const mine = [12, 56, 0];
  const surface = [12, 64, 8];
  const meal = [18, 66, 8];
  const rows = [bed, approach, entrance, mine, entrance, surface, meal, bed, [0, 70, 9]].map(([x, y, z]) => JSON.stringify({
    action: 'observe',
    observation: { onGround: true, dimension: 'minecraft:overworld', position: { x, y, z } },
  }));
  const trace = rows.slice(0, 7).join('\n') + '\n';
  assert.deepEqual(campOutboundTrail(trace, bed, { through: entrance }), [bed, approach, entrance]);
  assert.deepEqual(campOutboundTrail(trace, bed, { through: entrance, continuePast: true }),
    [bed, approach, entrance, surface, meal]);
  assert.deepEqual(campOutboundTrail(rows.join('\n') + '\n', bed, { through: entrance, continuePast: true }),
    [bed, approach, entrance], 'A later outing from camp cannot be joined to the original quarry route');
});

test('a regroup trail starts from the last same-level contact with the original dog', async () => {
  const { companionRegroupTrail } = await import('./expedition-eye-route.mjs');
  const point = (x, y, z = 0.5) => ({ action: 'observe', observation: {
    dimension: 'minecraft:overworld', onGround: true, position: { x, y, z },
  } });
  const dog = (uuid, y, distance) => ({ action: 'get_entities', observation: {
    entities: [{ uuid, pos: [0.5, y, 0.5], health: 12, distance }],
  } });
  const trace = [
    point(0.5, 62), dog('original', 62, 1), point(2.5, 63), point(6.5, 66),
    dog('other', 66, 1), dog('original', 62, 5), point(9.5, 67), point(6.5, 66), point(6.5, 68, 3.5),
  ].map(row => JSON.stringify(row)).join('\n') + '\n{"incomplete":';
  assert.deepEqual(companionRegroupTrail(trace, 'original'), [
    [0, 62, 0], [2, 63, 0], [6, 66, 0], [6, 68, 3],
  ]);
});

test('the return to an expedition bed verifies the original living dog nearby', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const { createScentFollower } = await import('./expedition-scent-follow.mjs');
  const home = [0, 64, 0];
  let position = { x: 8.5, y: 64, z: 0.5 };
  const moved = [];
  const scentSteps = [];
  const followScent = createScentFollower({
    now: () => 10_000,
    readNotice: async () => ({ at: 9_000, target: 'structure.mushroom_yorkie.mineshaft' }),
    action: async () => ({ entities: [
      { uuid: 'original', health: 9, pos: [16.5, 64, 0.5], sitting: false, sleeping: false },
    ] }),
    advance: async (_player, target) => { scentSteps.push(target); return false; },
    report: () => {},
  });
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return followScent({ inWorld: true, dimension: 'minecraft:overworld',
        onGround: true, health: 20, gameTime: 100, timeOfDay: 1000, position }, 'original');
      case 'get_entities': return { entities: [
        { uuid: 'different', health: 12, distance: 1, pos: [0.5, 64, 0.5] },
        { uuid: 'original', health: 9, distance: 2, pos: [position.x + 2, 64, 0.5] },
      ] };
      case 'get_blocks': return { cells: Array.from({ length: 26 }, (_, x) =>
        ({ x, y: 63, z: 0, b: 'minecraft:grass_block' })) };
      case 'go_to':
        moved.push(args.pos);
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: [position.x, position.y, position.z] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const outbound = [home, [6, 64, 0], [23, 64, 0], [8, 64, 0]];
  const returned = await returnToCampWithCompanion(action, 'original', home, outbound);
  assert.deepEqual(scentSteps, [], 'A new scent should not take over the return to camp');
  assert.ok(moved.length > 0);
  assert.ok(moved.every(pos => pos[0] <= 8), 'An old outbound errand should not pull the player away from camp');
  assert.equal(returned.dog.uuid, 'original');
  assert.equal(returned.dog.health, 9);
  assert.ok(Math.abs(returned.owner.position.x - 0.5) <= 4);
});

test('a nearby expedition bed can be reached by taking the connected route around a dead end', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const bed = [0, 64, 18];
  const floor = [
    ...Array.from({ length: 14 }, (_, x) => cell(x, 63, 0, 'grass_block')),
    ...Array.from({ length: 3 }, (_, z) => cell(0, 63, z + 1, 'grass_block')),
    ...Array.from({ length: 17 }, (_, z) => cell(13, 63, z + 1, 'grass_block')),
    ...Array.from({ length: 14 }, (_, x) => cell(x, 63, 18, 'grass_block')),
  ];
  let position = { x: 0.5, y: 64, z: 0.5 };
  const walked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, food: 20, gameTime: 100, position };
      case 'get_entities': return { entities: [{ uuid: 'original', health: 12, distance: 1,
        pos: [position.x, 64, position.z - 1] }] };
      case 'get_blocks': return { cells: floor.filter(({ x, y, z }) => [x, y, z].every((axis, i) =>
        Math.abs(axis - args.center[i]) <= Math.floor(args.size[i] / 2))) };
      case 'go_to':
        if (!walked.length) assert.ok(args.pos[0] > 0, 'The first walk went into the disconnected strip');
        walked.push(args.pos);
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: Object.values(position) };
      default: assert.fail(name);
    }
  };
  const result = await returnToCampWithCompanion(action, 'original', bed);
  assert.equal(result.dog.uuid, 'original');
  assert.ok(walked.length <= 6);
});

test('a care return surveys a connected route to camp beyond the local walking view', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const bed = [31, 64, 0];
  const floor = [
    ...Array.from({ length: 13 }, (_, x) => cell(x, 63, 0, 'grass_block')),
    ...Array.from({ length: 16 }, (_, z) => cell(0, 63, z + 1, 'grass_block')),
    ...Array.from({ length: 31 }, (_, x) => cell(x + 1, 63, 16, 'grass_block')),
    ...Array.from({ length: 16 }, (_, z) => cell(31, 63, z, 'grass_block')),
  ];
  let position = { x: 0.5, y: 64, z: 0.5 };
  const walked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, food: 20, gameTime: 400, timeOfDay: 400, position };
      case 'get_entities': return { entities: [{ uuid: 'original', health: 12, distance: 1,
        pos: [position.x, 64, position.z - 1] }] };
      case 'get_blocks': return { cells: floor.filter(({ x, y, z }) => [x, y, z].every((axis, i) =>
        Math.abs(axis - args.center[i]) <= Math.floor(args.size[i] / 2))) };
      case 'go_to':
        walked.push(args.pos);
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: Object.values(position) };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const arrived = await returnToCampWithCompanion(action, 'original', bed, [], { report: async () => {} });
  assert.equal(arrived.dog.uuid, 'original');
  assert.equal(walked[0][0], 0, 'Avoid starting down the disconnected strip toward camp');
  assert.ok(walked[0][2] > 0);
});

test('a nearby camp return walks a verified descent one stair at a time', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const bed = [12, 65, 0];
  const floor = Array.from({ length: 13 }, (_, x) => cell(x, Math.max(64, 72 - x), 0, 'stone'));
  let position = { x: 0.5, y: 73, z: 0.5 };
  const walked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, food: 20, gameTime: 400, timeOfDay: 400, position };
      case 'get_entities': return { entities: [{ uuid: 'original', health: 12, distance: 1,
        pos: [position.x, position.y, position.z - 1] }] };
      case 'get_blocks': return { cells: floor };
      case 'go_to':
        assert.ok(Math.abs(args.pos[1] - position.y) <= 1, 'The walker cannot settle several downhill stairs in one move');
        walked.push(args.pos);
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: Object.values(position) };
      default: assert.fail(name);
    }
  };
  const result = await returnToCampWithCompanion(action, 'original', bed, [], { report: async () => {} });
  assert.equal(result.dog.uuid, 'original');
  assert.deepEqual(walked.slice(0, 3), [[1, 72, 0], [2, 71, 0], [3, 70, 0]]);
});

test('a care return surveys the switchback to a nearby bed far below the player', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const bed = [-31, 75, 1];
  const start = [-40, 88, 17];
  const grounds = [
    ...Array.from({ length: 8 }, (_, i) => cell(-40, 87, 17 - i, 'stone')),
    ...Array.from({ length: 13 }, (_, i) => cell(-40 - i, 87 - i, 17, 'stone')),
    cell(-52, 74, 16, 'stone'),
    ...Array.from({ length: 15 }, (_, i) => cell(-52, 74, 15 - i, 'stone')),
    ...Array.from({ length: 21 }, (_, i) => cell(-51 + i, 74, 1, 'stone')),
  ];
  let position = { x: start[0] + 0.5, y: start[1], z: start[2] + 0.5 };
  const walked = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, food: 17, gameTime: 400, timeOfDay: 400, position };
      case 'get_entities': return { entities: [{ uuid: 'original', health: 12, distance: 1,
        pos: [position.x, position.y, position.z + 1] }] };
      case 'get_blocks': return { cells: grounds.filter(({ x, y, z }) => [x, y, z].every((axis, i) =>
        Math.abs(axis - args.center[i]) <= Math.floor(args.size[i] / 2))) };
      case 'go_to': {
        const [x, y, z] = args.pos;
        if (!walked.length) assert.ok(x < start[0], 'The level shelf toward camp has no way down');
        assert.ok(Math.abs(y - position.y) <= 1, 'Step down one safe block at a time');
        walked.push(args.pos);
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: Object.values(position) };
      }
      default: assert.fail(name);
    }
  };
  const returned = await returnToCampWithCompanion(action, 'original', bed, [], { report: async () => {} });
  assert.equal(returned.dog.uuid, 'original');
  assert.equal(returned.owner.position.y, 75);
  assert.ok(walked.length <= 20);
});

test('a hungry player returning with iron eats a carried meal and keeps one for Mushroom', async t => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  for (const portions of [1, 2]) {
    await t.test(`${portions} carried portions`, async () => {
      const bed = [0, 64, 0];
      let position = { x: 12.5, y: 64, z: 0.5 };
      let portionsLeft = portions;
      let food = 7;
      const action = async (name, args) => {
        switch (name) {
          case 'observe': return { inWorld: true, dimension: 'minecraft:overworld',
            onGround: true, health: 20, food, gameTime: 100, position };
          case 'get_entities': return { entities: [{ uuid: 'original', health: 12, distance: 1,
            pos: [position.x + 1, 64, 0.5] }] };
          case 'get_inventory': return { slots: [
            { id: 'minecraft:cooked_mutton', slot: 1, count: portionsLeft },
            { id: 'minecraft:raw_iron', slot: 2, count: 1 },
          ] };
          case 'select_slot': return { mainHand: { id: 'minecraft:cooked_mutton' } };
          case 'look': return {};
          case 'use_item':
            assert.equal(portionsLeft, 2);
            portionsLeft--;
            food += 6;
            return { completed: true, food };
          case 'get_blocks': return { cells: Array.from({ length: 16 }, (_, x) =>
            cell(x, 63, 0, 'grass_block')) };
          case 'go_to':
            assert.equal(food, portions === 2 ? 13 : 7, 'The first walk left without a spare meal');
            position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
            return { arrived: true, position: Object.values(position) };
          default: assert.fail(name);
        }
      };
      const result = await returnToCampWithCompanion(action, 'original', bed);
      assert.equal(result.dog.uuid, 'original');
      assert.equal(portionsLeft, 1);
    });
  }
});

test('a connected route to camp takes priority over nearby outbound waypoints', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const bed = [18, 64, 0];
  const trail = [bed, [8, 64, -5], [0, 64, 0]];
  const ground = [
    ...Array.from({ length: 19 }, (_, x) => cell(x, 63, 0, 'grass_block')),
    ...Array.from({ length: 5 }, (_, z) => cell(0, 63, -z - 1, 'grass_block')),
    ...Array.from({ length: 8 }, (_, x) => cell(x + 1, 63, -5, 'grass_block')),
  ];
  let position = { x: 0.5, y: 64, z: 0.5 };
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, food: 20, timeOfDay: 1_000, gameTime: 1_000, position };
      case 'get_entities': return { entities: [{ uuid: 'original', health: 12, distance: 1,
        pos: [position.x - 1, 64, 0.5] }] };
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        assert.ok(args.pos[0] > position.x && args.pos[2] === 0, 'Replayed the outbound detour instead of heading to camp');
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: Object.values(position) };
      default: assert.fail(name);
    }
  };
  const { owner, dog } = await returnToCampWithCompanion(action, 'original', bed, trail, { report: async () => {} });
  assert.ok(Math.abs(owner.position.x - 18.5) <= 4);
  assert.equal(dog.uuid, 'original');
});

test('a camp return can climb out of a dry shelf with the original dog', async t => {
  for (const lowerExit of [false, true]) {
    await t.test(lowerExit ? 'the only open step leads back down' : 'there is no open step', async () => {
      const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
      const bed = [8, 66, 0];
      const headroom = [1, 65, 0];
      const step = [1, 64, 0];
      const pick = { id: 'minecraft:stone_pickaxe', slot: 0, count: 1, maxDamage: 131 };
      const base = [cell(0, 62, 0, 'stone'), cell(1, 63, 0, 'stone'), cell(2, 64, 0, 'stone'),
        ...Array.from({ length: 6 }, (_, x) => cell(x + 3, 65, 0, 'stone'))];
      if (lowerExit) base.push(cell(-1, 61, 0, 'stone'));
      const remaining = new Set([String(headroom), String(step)]);
      const broken = [];
      let walks = 0;
      let position = { x: 0.5, y: 63, z: 0.5 };
      let aimed;
      const action = async (name, args) => {
        switch (name) {
          case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
            gameTime: 100, position, crosshair: aimed && { pos: aimed, block: 'minecraft:stone' } };
          case 'get_entities': return { entities: [{ uuid: 'original', health: 12, distance: 1,
            pos: [position.x, position.y, position.z + 1] }] };
          case 'get_inventory': return { slots: [pick], mainHand: pick };
          case 'get_blocks': return { cells: [...base, ...[headroom, step].filter(pos => remaining.has(String(pos)))
            .map(([x, y, z]) => cell(x, y, z, 'stone'))] };
          case 'look': aimed = args.at; return {};
          case 'break_block':
            assert.ok(remaining.delete(String(args.pos)));
            broken.push(args.pos);
            return { broken: true };
          case 'go_to':
            assert.ok(++walks <= 14, 'The player kept walking between the same two shelves');
            position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
            return { arrived: true, position: Object.values(position) };
          default: assert.fail(name);
        }
      };
      const { owner, dog } = await returnToCampWithCompanion(action, 'original', bed);
      assert.deepEqual(broken, [headroom, step]);
      assert.equal(owner.position.y, 66);
      assert.equal(dog.uuid, 'original');
    });
  }
});

test('an unfinished care return reaches the bed with an injured dog even without ore or food', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const { earnIronKit } = await import('./expedition-home.mjs');
  const bed = [0, 64, 0];
  let position = { x: 8.5, y: 64, z: 0.5 };
  let walkLimit;
  let returned;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld',
        onGround: true, health: 20, timeOfDay: 1_000, gameTime: 1_000, position };
      case 'get_inventory':
        assert.ok(returned || walkLimit === undefined, 'Inventory checked for mining before the care return');
        return { slots: returned ? [{ id: 'minecraft:iron_pickaxe', count: 1 },
          { id: 'minecraft:bucket', count: 1 }, { id: 'minecraft:shield', count: 1 }] : [] };
      case 'get_entities':
        return { entities: [{ uuid: 'original', health: 4, distance: 1, pos: [position.x + 1, 64, 0.5] }] };
      case 'get_blocks': return { cells: Array.from({ length: 12 }, (_, x) =>
        ({ x, y: 63, z: 0, b: 'minecraft:grass_block' })) };
      case 'go_to':
        walkLimit = args.maxTicks;
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: [position.x, position.y, position.z] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await earnIronKit(action, () => assert.fail('The player already has the iron kit'), { bed }, {
    returningAfterCare: true,
    returnAfterCare: async () => {
      returned = await returnToCampWithCompanion(action, 'original', bed, [], { report: () => {} });
    },
  });
  assert.ok(walkLimit < 40, 'The player should take shorter steps with an injured dog');
  assert.equal(returned.dog.uuid, 'original');
  assert.equal(returned.dog.health, 4);
  assert.ok(Math.abs(returned.owner.position.x - 0.5) <= 4);
});

test('an iron return lets a healthy nearby Mushroom catch up before walking farther from camp', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const bed = [20, 64, 0];
  const ground = Array.from({ length: 41 }, (_, x) => cell(x - 20, 63, 0, 'grass_block'));
  let position = { x: 0.5, y: 64, z: 0.5 };
  let caughtUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20, food: 19,
        position, timeOfDay: 8_000, gameTime: 8_000 };
      case 'get_entities': {
        if (args.radius === 24) caughtUp = true;
        const dogX = caughtUp ? position.x - 2 : -11.5;
        return { entities: [{ uuid: 'original', health: 12, distance: position.x - dogX, pos: [dogX, 64, 0.5] }] };
      }
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        assert.ok(caughtUp && args.pos[0] > position.x, 'The player walked away from camp to chase a nearby dog');
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: args.pos };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const result = await returnToCampWithCompanion(action, 'original', bed, [], { report: async () => {} });
  assert.equal(result.dog.uuid, 'original');
  assert.ok(caughtUp);
});

test('an exhausted dry return with the original dog is eligible for checkpoint recovery', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const { ExpeditionStall } = await import('./expedition-checkpoint.mjs');
  const dog = { uuid: 'original', pos: [-58.5, 75, 225.5], distance: 1.4, health: 12 };
  const player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20, food: 20,
    timeOfDay: 9600, gameTime: 33600, position: { x: -59.5, y: 75, z: 226.5 } };
  const action = async name => {
    if (name === 'observe') return player;
    if (name === 'get_entities') return { entities: [dog] };
    if (name === 'get_blocks') return { cells: [cell(-60, 74, 226, 'stone')] };
    assert.fail(`Unexpected action ${name}`);
  };
  const bed = [-103, 78, 183];
  await assert.rejects(returnToCampWithCompanion(action, dog.uuid, bed),
    error => error instanceof ExpeditionStall && /dry route back to the expedition bed/.test(error.message));
  assert.equal(await returnToCampWithCompanion(action, dog.uuid, bed, [], { optionalDestination: true }), null);
});

test('NCJOZJ: a camp return clears stale rejected edges and detours around a dead-end pocket', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  // Beyond the 44-block campApproach window (NCJOZJ was 108 blocks from camp), a dead-end peninsula at x=0..2, z=0
  // only opens at x=-2, z=-1..-6 before continuing east to the expedition bed at (50, 64, 0).
  const ground = [];
  for (let x = -2; x <= 2; x++) ground.push(cell(x, 63, 0, 'grass_block'));
  for (let z = -6; z <= -1; z++) ground.push(cell(-2, 63, z, 'grass_block'));
  for (let x = -2; x <= 50; x++) ground.push(cell(x, 63, -6, 'grass_block'));
  for (let z = -6; z <= 0; z++) ground.push(cell(50, 63, z, 'grass_block'));
  const bed = [50, 64, 0];
  let position = { x: 2.5, y: 64, z: 0.5 };
  let moves = 0;
  let repeatedNotices = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20, food: 20,
        position, timeOfDay: 4_000, gameTime: 4_000 + moves * 10 };
      case 'get_entities':
        return { entities: [{ uuid: 'original', health: 12, distance: 1.5, pos: [position.x - 1, 64, position.z] }] };
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        moves++;
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: args.pos };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const result = await returnToCampWithCompanion(action, 'original', bed, [], {
    report: async msg => { if (/same footholds are repeating/.test(msg)) repeatedNotices++; },
  });
  assert.equal(result.dog.uuid, 'original');
  assert.ok(repeatedNotices >= 1, 'Expected dead-end oscillation to reject local edges before recovering');
  assert.ok(Math.hypot(position.x - 50.5, position.z - 0.5) <= 4);
});

test('after Mushroom catches up partway, the next return walk is shorter', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const ground = Array.from({ length: 80 }, (_, x) => cell(x - 40, 63, 0, 'grass_block'));
  const finish = new Error('First walk after Mushroom caught up');
  let caughtUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, food: 20, timeOfDay: 2_000, gameTime: 2_000, position: { x: 0.5, y: 64, z: 0.5 } };
      case 'get_entities': {
        if (args.radius === 24) caughtUp = true;
        const distance = caughtUp ? 8 : 12;
        return { entities: [{ uuid: 'original', pos: [0.5 - distance, 64, 0.5], health: 12, distance }] };
      }
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        assert.ok(caughtUp, 'The player moved before waiting for Mushroom');
        assert.ok(args.maxTicks < 40, 'The player immediately took another full-length walk');
        throw finish;
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  await assert.rejects(returnToCampWithCompanion(action, 'original', [32, 64, 0], [], { report: async () => {} }),
    error => error === finish);
});

test('the final approach stays slow after Mushroom catches up at a camp ledge', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const ground = Array.from({ length: 45 }, (_, i) => cell(i - 20, 63, 0, 'grass_block'));
  const finish = new Error('First paired step toward camp');
  let caughtUp = false;
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
      health: 20, food: 20, timeOfDay: 2_000, gameTime: 2_000, position: { x: 0.5, y: 64, z: 0.5 } };
    if (name === 'get_entities') {
      if (args.radius === 24) caughtUp = true;
      const distance = caughtUp ? 3 : 12;
      return { entities: [{ uuid: 'original', pos: [0.5 - distance, 64, 0.5], health: 12, distance }] };
    }
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'go_to') {
      assert.ok(caughtUp);
      assert.ok(args.pos[0] > 0, 'The return took a step away from camp');
      assert.ok(args.maxTicks <= 12, `Took another ${args.maxTicks}-tick walk after catching up beside camp`);
      throw finish;
    }
    assert.fail(`Unexpected action ${name}`);
  };
  await assert.rejects(returnToCampWithCompanion(action, 'original', [13, 64, 0], [], { report: () => {} }),
    error => error === finish);
});

test('arriving at the bed checks for a dog that stalled during the last walk', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const ground = Array.from({ length: 35 }, (_, x) => cell(x - 3, 63, 0, 'grass_block'));
  let position = { x: 10.5, y: 64, z: 0.5 };
  let separatedAtBed = false;
  let helpedDog = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld',
        position, health: 20, food: 19, timeOfDay: 2_000, gameTime: 2_000 };
      case 'get_inventory': return { slots: [] };
      case 'get_entities': {
        const dogX = separatedAtBed && !helpedDog ? 15.5 : position.x + 1;
        return { entities: [{ uuid: 'original', pos: [dogX, 64, 0.5], health: 12,
          distance: Math.abs(position.x - dogX) }] };
      }
      case 'get_blocks': return { cells: ground };
      case 'go_to': {
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        if (position.x <= 4.5) separatedAtBed = true;
        if (separatedAtBed && position.x >= 9.5) helpedDog = true;
        return { arrived: true, position: args.pos };
      }
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const returned = await returnToCampWithCompanion(action, 'original', [0, 64, 0], [], { report: async () => {} });
  assert.ok(helpedDog, 'The player never went back for Mushroom');
  assert.equal(returned.dog.uuid, 'original');
  assert.ok(returned.owner.position.x <= 4.5);
});

test('paired return waits for Mushroom to climb out of water beside the destination', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const bed = [475, 65, 63];
  const owner = { inWorld: true, onGround: true, dimension: 'minecraft:overworld', health: 20,
    timeOfDay: 3000, gameTime: 3000, position: { x: 475.55, y: 65, z: 63.5 } };
  const swimmer = { uuid: 'original', health: 12, distance: 2.6, pos: [476.02, 62.84, 64.49],
    sitting: false, sleeping: false };
  const dogOnBank = { ...swimmer, distance: 1, pos: [475.5, 65, 62.5] };
  let seen = 0;
  const action = async (name, args) => {
    if (name === 'observe') return owner;
    if (name === 'get_entities') return { entities: [++seen > 3 ? dogOnBank : swimmer] };
    if (name === 'get_blocks') return { cells: args.center[2] === 64
      ? [cell(476, 62, 64, 'water')] : [cell(475, 64, 62, 'grass_block')] };
    if (name === 'get_inventory') return { slots: [] };
    assert.fail(name);
  };
  const together = await returnToCampWithCompanion(action, swimmer.uuid, bed, [], { report() {} });
  assert.deepEqual(together.dog, dogOnBank);
});

test('the camp return joins an injured Mushroom on lower dry footing before searching for food', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const landing = [50, 97, 213];
  let player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20, food: 16,
    position: { x: 49.51, y: 100, z: 213.65 }, gameTime: 2_000, timeOfDay: 2_000 };
  const checkedFood = new Error('Started food search beside the injured dog');
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_entities') return { entities: [{ uuid: 'original', pos: [51.48, 97, 211.94],
      health: 1, distance: player.position.y === 100 ? 3.97 : 1.84 }] };
    if (name === 'get_blocks') return { cells: [cell(49, 99, 213, 'grass_block'), cell(50, 96, 213, 'grass_block'),
      cell(50, 98, 212, 'grass_block'), cell(51, 96, 211, 'grass_block')] };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, landing);
      player = { ...player, position: { x: 50.5, y: 97, z: 213.5 } };
      return { arrived: true };
    }
    if (name === 'get_inventory') {
      assert.equal(player.position.y, 97, 'Food search began before joining the dog below the ledge');
      throw checkedFood;
    }
    assert.fail(`Unexpected action: ${name}`);
  };
  await assert.rejects(returnToCampWithCompanion(action, 'original', [28, 97, 212], [], { report: async () => {} }),
    error => error === checkedFood);
});

test('a hungry injured Mushroom without a meal brings the safe camp walk forward before dawn', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const player = { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20, food: 18,
    gameTime: 95_870, timeOfDay: 21_870, position: { x: 43.5, y: 72, z: 228.5 }, threats: [] };
  const dog = { uuid: 'original', distance: 0.8, health: 5.5, pos: [43.5, 72, 227.7] };
  const bed = [-7, 78, 156];
  const leftForFood = new Error('The return resumed before dawn');
  const keptCover = new Error('An active threat made the route unsafe');
  const ground = Array.from({ length: 19 }, (_, x) =>
    Array.from({ length: 19 }, (_, z) => cell(x + 34, 71, z + 219, 'grass_block'))).flat();
  for (const threats of [[], [{ type: 'minecraft:skeleton', distance: 12, pos: [31, 72, 228] }]]) {
    let leaving = false;
    const action = async (name, args) => {
      if (name === 'observe') return { ...player, threats };
      if (name === 'get_entities') return { entities: [dog] };
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'get_blocks') {
        if (args.size[0] === 1) return { cells: [cell(43, 71, 227, 'grass_block')] };
        if (threats.length) {
          assert.equal(leaving, false);
          throw keptCover;
        }
        assert.ok(leaving, 'Still checking places to wait without a meal for Mushroom');
        return { cells: ground };
      }
      if (name === 'go_to') {
        const [x, , z] = args.pos;
        assert.ok(Math.hypot(x - bed[0], z - bed[2]) < Math.hypot(43 - bed[0], 228 - bed[2]));
        throw leftForFood;
      }
      assert.fail(`Unexpected ${name}`);
    };
    const report = message => { leaving ||= message.includes('before dawn to find food'); };
    await assert.rejects(returnToCampWithCompanion(action, dog.uuid, bed, [], { report }),
      error => error === (threats.length ? keptCover : leftForFood));
  }
});

for (const depleted of [false, true]) test(`the replacement kit brings wood and the original Mushroom back from ${
  depleted ? 'a new tree past the depleted timber site' : 'the known timber site'}`, async () => {
  const { restockQuarryWood } = await import('./expedition-eye-route.mjs');
  const bed = [0, 64, 0];
  const timberSite = [-70, 64, 0];
  const tree = [depleted ? -111 : -71, 64, 0];
  const ground = Array.from({ length: 127 }, (_, x) => cell(x - 121, 63, 0, 'grass_block'));
  let position = { x: 0.5, y: 64, z: 0.5 };
  let aimed;
  let cut = false;
  let collected = false;
  let planks = 1;
  let lastDogObservation;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld',
        position, health: 20, food: 19, timeOfDay: 2_000, gameTime: 2_000,
        crosshair: aimed ? { pos: aimed, block: 'minecraft:oak_log' } : undefined };
      case 'get_inventory':
        return { slots: [{ id: 'minecraft:oak_planks', count: planks, slot: 0 },
          ...(collected && planks === 1 ? [{ id: 'minecraft:oak_log', count: 1, slot: 1 }] : [])] };
      case 'get_entities':
        if (args.type === 'item') return { entities: cut && !collected ? [{ id: 19, item: { id: 'minecraft:oak_log' }, pos: tree }] : [] };
        lastDogObservation = position.x;
        return { entities: [{ uuid: 'original', pos: [position.x + 1, position.y, position.z], health: 12, distance: 1 }] };
      case 'get_blocks': return { cells: ground };
      case 'scan_blocks':
        return { matches: !cut && Math.abs(position.x - tree[0]) <= args.radius
          ? [{ name: 'minecraft:oak_log', positions: [tree] }] : [] };
      case 'go_to': {
        if (depleted && args.pos?.[0] < -74 && !collected) {
          assert.ok(Math.abs(lastDogObservation - position.x) <= 4, 'The timber scout advanced without checking Mushroom');
        }
        const [, y, z] = args.pos ?? tree;
        position = { x: (args.pos ?? tree)[0] + 0.5, y, z: z + 0.5 };
        if (args.entityId === 19) collected = true;
        return { arrived: true, position: args.pos ?? tree };
      }
      case 'look': aimed = args.at; return {};
      case 'break_block':
        assert.deepEqual(args.pos, tree);
        cut = true;
        return { broken: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const craft = async (item, amount) => {
    assert.equal(item, 'minecraft:oak_planks');
    assert.ok(collected);
    planks += amount;
  };
  assert.equal(await restockQuarryWood(action, craft, {
    dog: 'original', bed, timberSite, planks: 2, readTrace: async () => '', report: async () => {},
  }), true);
  assert.ok(collected);
  assert.ok(Math.abs(position.x - 0.5) <= 4, 'The player did not bring the wood back to the workbench');
});

test('a distant wood restock checks for an intact nearby trunk before retracing a depleted site', async () => {
  const { restockQuarryWood } = await import('./expedition-eye-route.mjs');
  const bed = [0, 64, 0];
  const timberSite = [38, 64, 0];
  const original = 'original';
  const northOak = [[-54, 64, 0], [-54, 65, 0], [-54, 66, 0]];
  const logs = new Map([[String([24, 64, 0]), [24, 64, 0]], ...northOak.map(pos => [String(pos), pos])]);
  const ground = Array.from({ length: 132 }, (_, i) => cell(i - 80, 63, 0, 'grass_block'));
  const cut = [];
  let aim;
  let drop;
  let planks = 0;
  let carriedLogs = 0;
  let position = { x: 0.5, y: 64, z: 0.5 };

  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, onGround: true, dimension: 'minecraft:overworld',
          position, health: 20, food: 19, timeOfDay: 2_000, gameTime: 2_000,
          crosshair: aim && logs.has(String(aim)) ? { pos: aim, block: 'minecraft:oak_log' } : undefined };
      case 'get_inventory':
        return { slots: [
          ...(planks ? [{ id: 'minecraft:oak_planks', count: planks, slot: 0 }] : []),
          ...(carriedLogs ? [{ id: 'minecraft:oak_log', count: carriedLogs, slot: 1 }] : []),
        ] };
      case 'get_entities':
        return { entities: args.type === 'item' ? (drop ? [drop] : []) : [
          { uuid: original, pos: [position.x + 1, position.y, position.z], health: 12, distance: 1 },
        ] };
      case 'get_blocks': return { cells: ground };
      case 'scan_blocks': {
        const [x, y, z] = args.center ?? [position.x, position.y, position.z].map(Math.floor);
        const positions = Array.from(logs.values()).filter(([tx, ty, tz]) =>
          Math.max(Math.abs(x - tx), Math.abs(y - ty), Math.abs(z - tz)) <= args.radius);
        return { matches: positions.length ? [{ name: 'minecraft:oak_log', positions }] : [] };
      }
      case 'look': aim = args.at; return {};
      case 'go_to': {
        const [x, y, z] = args.pos ?? drop.pos;
        assert.ok(x <= 3, 'The wood restock headed for the depleted site before checking for fresh timber');
        position = { x: x + 0.5, y, z: z + 0.5 };
        if (args.entityId === drop?.id && drop) {
          carriedLogs++;
          drop = undefined;
        }
        return { arrived: true, position: [x, y, z] };
      }
      case 'break_block':
        cut.push(args.pos);
        assert.ok(logs.delete(String(args.pos)));
        drop = { id: 100 + cut.length, item: { id: 'minecraft:oak_log' }, pos: [args.pos[0], 64, 0] };
        return { broken: true };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const craft = async (item, amount) => {
    assert.equal(item, 'minecraft:oak_planks');
    assert.ok(carriedLogs > 0);
    carriedLogs--;
    planks += amount;
  };

  assert.equal(await restockQuarryWood(action, craft, {
    dog: original, bed, timberSite, planks: 7, readTrace: async () => '', report: async () => {},
  }), true);
  assert.equal(cut.length, 2);
  assert.ok(cut.every(([x]) => x === -54));
  assert.equal(planks, 8);
  assert.ok(Math.abs(position.x - 0.5) <= 4);
});

test('a care return chooses another climb after the first ledge separates Mushroom', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const bed = [26, 67, 0];
  const ground = [
    cell(0, 63, 0, 'stone'), cell(1, 64, 0, 'stone'), cell(2, 65, 0, 'stone'), cell(3, 66, 0, 'stone'),
    cell(4, 66, 0, 'stone'), cell(5, 66, 0, 'stone'),
    cell(0, 63, 1, 'stone'), cell(0, 63, 2, 'stone'),
    ...Array.from({ length: 27 }, (_, x) => cell(x, Math.max(63, Math.min(66, x + 49)), -1, 'stone')),
  ];
  let position = { x: 0.5, y: 64, z: 0.5 };
  let highLedgeVisits = 0;
  let pairedRoute = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 20,
        food: 20, position, timeOfDay: 3_000, gameTime: 3_000 };
      case 'get_entities': {
        const pos = pairedRoute ? [position.x - 1, position.y, position.z] : [0.5, 62, 2.5];
        return { entities: [{ uuid: 'original', health: 12, pos,
          distance: Math.hypot(position.x - pos[0], position.y - pos[1], position.z - pos[2]) }] };
      }
      case 'get_blocks': return { cells: ground };
      case 'go_to': {
        const [x, y, z] = args.pos;
        if (z === 0 && y === 67) {
          assert.equal(++highLedgeVisits, 1, 'The controller repeated the same climb while Mushroom stayed below');
        }
        if (z === -1) {
          assert.equal(highLedgeVisits, 1, 'The first climb must separate the dog before trying the alternate route');
          pairedRoute = true;
        }
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true, position: [position.x, y, position.z] };
      }
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const result = await returnToCampWithCompanion(action, 'original', bed, [], { report: async () => {} });
  assert.ok(pairedRoute);
  assert.equal(result.dog.uuid, 'original');
  assert.equal(result.dog.health, 12);
});

test('a nighttime care return turns back to an injured dog beyond the ordinary survey radius', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const bed = [50, 64, 0];
  const ground = Array.from({ length: 51 }, (_, x) => cell(x, 63, 0, 'grass_block'));
  const messages = [];
  const walked = [];
  let position = { x: 30.5, y: 64, z: 0.5 };
  let joined = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true, health: 9,
        position, timeOfDay: joined ? 1_000 : 18_000, gameTime: 24_000 + walked.length * 45 };
      case 'get_entities': {
        const dogX = joined ? position.x - 1 : 0.5;
        const dog = { uuid: 'original', health: 2, distance: Math.abs(dogX - position.x), pos: [dogX, 64, 0.5] };
        return { entities: dog.distance <= args.radius ? [dog] : [] };
      }
      case 'get_inventory': return { slots: [] };
      case 'get_blocks': return { cells: ground };
      case 'go_to':
        assert.ok(joined || args.pos[0] < position.x, 'The owner walked toward camp before regrouping');
        walked.push(args.pos[0]);
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        if (position.x <= 6.5) joined = true;
        return { arrived: true, position: [position.x, position.y, position.z] };
      default: assert.fail(`Unexpected action: ${name}`);
    }
  };
  const result = await returnToCampWithCompanion(action, 'original', bed, [], { report: message => messages.push(message) });
  assert.ok(walked[0] < 30);
  assert.ok(joined);
  assert.equal(result.dog.uuid, 'original');
  assert.equal(result.dog.health, 2);
  assert.ok(result.owner.position.x >= 46.5);
  assert.match(messages[0], /Regroup/);
  assert.match(messages[1], /back within reach/);
});

test('a stronghold descent recognizes a dry doorway but refuses flooded masonry', async () => {
  const { strongholdEntrance } = await import('./expedition-end-entry.mjs');
  const from = [0, 58, 0];
  const roof = [cell(1, 61, 0, 'stone_bricks'), cell(2, 61, 0, 'stone_bricks')];
  const floor = [cell(0, 57, 0, 'stone'), cell(1, 57, 0, 'stone_bricks'), cell(2, 57, 0, 'stone_bricks'), ...roof];
  assert.deepEqual(strongholdEntrance(floor, from), { entry: [1, 58, 0], landing: [1, 58, 0] });
  assert.equal(strongholdEntrance([cell(0, 57, 0, 'stone_bricks'), cell(1, 58, 0, 'stone_bricks')], from), null);
  const wall = [cell(1, 58, 0, 'stone_bricks'), cell(1, 59, 0, 'stone_bricks')];
  assert.deepEqual(strongholdEntrance([...floor, ...wall], from), {
    landing: [1, 58, 0], entry: [2, 58, 0], clear: [[1, 59, 0], [1, 58, 0]],
  });
  const flood = cell(2, 58, 0, 'lava');
  assert.equal(strongholdEntrance([...floor, ...wall, flood], from), null);
  assert.equal(strongholdEntrance([...floor, cell(1, 58, 0, 'infested_stone_bricks'), cell(1, 59, 0, 'stone_bricks')], from), null);
});

test('a descending stair favors the observed Eye fix and rejects a failed footing', async () => {
  const { quarryStep } = await import('./expedition-navigation.mjs');
  const from = [0, 64, 0];
  const terrain = [-1, 1].flatMap(x => [62, 63, 64].map(y => cell(x, y, 0, 'stone')));
  const options = { toward: [-5, 64, 0], rejected: new Set() };
  assert.deepEqual(quarryStep(terrain, from, undefined, [], options).landing, [-1, 63, 0]);
  options.rejected.add('-1,63,0');
  assert.deepEqual(quarryStep(terrain, from, undefined, [], options).landing, [1, 63, 0]);
});

test('the stronghold route allows a checked three-block descent through masonry', async () => {
  const { quarryStep } = await import('./expedition-navigation.mjs');
  const from = [0, 64, 0];
  const stone = [cell(1, 60, 0, 'stone_bricks'), cell(1, 63, 0, 'stone_bricks'), cell(1, 64, 0, 'stone')];
  const options = { toward: [1, 64, 0], masonry: true };
  assert.deepEqual(quarryStep(stone, from, undefined, [], options), {
    landing: [1, 61, 0], clear: [[1, 64, 0], [1, 63, 0]],
  });
  assert.equal(quarryStep([...stone, cell(2, 62, 0, 'lava')], from, undefined, [], options), null);
});

test('portal routing accepts a longer dry route to any reachable approach', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const from = [0, 64, 0];
  const floor = [cell(0, 63, 0, 'stone_bricks'), cell(1, 63, 0, 'stone_bricks'), cell(2, 63, 0, 'stone_bricks'),
    cell(-1, 63, 0, 'stone_bricks'), cell(-2, 63, 0, 'stone_bricks'), cell(-2, 63, 1, 'stone_bricks')];
  const wall = [cell(1, 64, 0, 'stone_bricks'), cell(1, 65, 0, 'stone_bricks')];
  const route = targets => dryWaypoint([...floor, ...wall], from, [], undefined, 'stronghold', new Set(), undefined, targets);
  assert.deepEqual(route([[2, 64, 0], [-2, 64, 1]]), [-2, 64, 0]);
  assert.equal(route([[2, 64, 0]]), null);
});

test('a solid corridor wall is opened only if it connects two dry routes to the portal', async () => {
  const { strongholdPassage } = await import('./expedition-end-entry.mjs');
  const from = [0, 64, 0];
  const wanted = [[0, 64, 3]];
  const floor = [0, 1, 2, 3].map(z => cell(0, 63, z, 'stone_bricks'));
  const wall = [cell(0, 64, 1, 'mossy_stone_bricks'), cell(0, 65, 1, 'stone_bricks')];
  const plan = cells => strongholdPassage(cells, from, wanted, new Set(), new Set());
  const passage = plan([...floor, ...wall]);
  assert.equal(passage.segment, null);
  assert.deepEqual(passage.clear, [[0, 65, 1], [0, 64, 1]]);
  assert.equal(plan([...floor, ...wall, cell(0, 64, 2, 'lava')]), null);
  assert.equal(plan([...floor.slice(0, 3), ...wall]), null);

  // The current scan can already show the wall cleared by another driver.
  const opened = cells => strongholdPassage(cells, from, wanted, new Set(), new Set(), [wall[0]]);
  assert.deepEqual(opened(floor), { near: from, far: [0, 64, 2], wall: [0, 64, 1], clear: [], segment: null });
  assert.equal(opened([...floor, wall[1]]), null);
  assert.equal(opened([...floor, cell(0, 64, 2, 'lava')]), null);
});

test('overlapping iron bars prompt a short outward step onto surveyed open footing', async () => {
  const { stepOffStrongholdBarrier } = await import('./expedition-end-entry.mjs');
  const stance = {
    inWorld: true, onGround: true, health: 20, position: { x: 0.86, y: 64, z: 0.55 },
  };
  const room = { cells: [
    cell(0, 64, 0, 'iron_bars'), cell(-1, 63, 0, 'stone_bricks'), cell(1, 63, 0, 'stone_bricks'),
    cell(0, 63, 1, 'stone_bricks'), cell(0, 64, 1, 'lava'), cell(0, 63, -1, 'stone_bricks'),
  ] };
  const actions = [];
  const action = async (name, args) => {
    if (name === 'move') {
      actions.push(args);
      return { completed: true };
    }
    assert.equal(name, 'observe');
    return { ...stance, position: { x: 1.25, y: 64, z: 0.55 } };
  };
  assert.equal(await stepOffStrongholdBarrier(action, stance, [0, 64, 0], room, new Set()), true);
  assert.equal(actions.length, 1);
  assert.ok(actions[0].yaw < -85 && actions[0].yaw > -100);
  assert.equal(actions[0].ticks, 5);
});

test('an operable door takes priority over a nearer cut, while iron doors are left intact', async () => {
  const { strongholdPassage } = await import('./expedition-end-entry.mjs');
  const from = [0, 64, 0];
  const goals = [[0, 64, 3]];
  const floor = [0, 1, 2, 3].flatMap(z => [0, 1, 2].map(x => cell(x, 63, z, 'stone_bricks')));
  const barrier = type => [
    cell(0, 64, 1, 'stone_bricks'), cell(0, 65, 1, 'stone_bricks'),
    cell(1, 64, 1, 'stone_bricks'), cell(1, 65, 1, 'stone_bricks'),
    cell(2, 64, 1, type), cell(2, 65, 1, type),
  ];
  const passage = type => strongholdPassage([...floor, ...barrier(type)], from, goals, new Set(), new Set());
  assert.deepEqual(passage('oak_door').open, [2, 64, 1]);
  assert.deepEqual(passage('iron_door').wall, [0, 64, 1]);
});

test('survey the loaded neighborhood when local stronghold walking cannot see a portal frame', async () => {
  const { surveyPortalRoom } = await import('./expedition-end-entry.mjs');
  const calls = [];
  const from = [0, 64, 0];
  const center = [36, 64, 0];
  const cells = [];
  for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    for (const offset of [-1, 0, 1]) {
      cells.push(cell(center[0] + dx * 2 + offset * dz, 64, dz * 2 + offset * dx, 'end_portal_frame'));
    }
  }
  cells.push(cell(center[0] + 3, 63, 0, 'stone_bricks'));
  const action = async (name, args) => {
    calls.push({ name, args });
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    return { matches: args.center[0] + args.radius >= center[0]
      ? [{ name: 'minecraft:end_portal_frame', positions: [[34, 64, 0]] }] : [] };
  };
  const ring = await surveyPortalRoom(action, from, { x: 0.5, y: 64, z: 0.5 });
  assert.deepEqual(ring.center, center);
  assert.ok(calls.some(call => call.name === 'scan_blocks' && call.args.center[0] > 0));
});

test('a timber return abandons a two-block shelf loop while Mushroom waits below', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const ground = [cell(-471, 60, 270, 'stone'), cell(-470, 60, 270, 'stone')];
  const stance = { x: -470.5, y: 61, z: 270.5 };
  const original = { uuid: 'original', pos: [-472.78, 57, 273.93], health: 12 };
  const moves = [];
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
      health: 20, food: 16, timeOfDay: 10_000, gameTime: 46_700, position: { ...stance } };
    if (name === 'get_entities') return { entities: [{ ...original,
      distance: Math.hypot(stance.x - original.pos[0], stance.y - original.pos[1], stance.z - original.pos[2]),
    }] };
    if (name === 'get_blocks') return { cells: ground };
    if (name === 'go_to') {
      moves.push(args.pos);
      [stance.x, stance.y, stance.z] = [args.pos[0] + 0.5, args.pos[1], args.pos[2] + 0.5];
      return { arrived: true, position: Object.values(stance) };
    }
    assert.fail(`Unexpected ${name}`);
  };
  const result = await returnToCampWithCompanion(action, original.uuid, [-468, 61, 275], [], {
    report: () => {}, optionalDestination: true,
  });
  assert.equal(result, null);
  assert.ok(moves.length > 0 && moves.length <= 6, `Made ${moves.length} walks without leaving the shelf`);
});

for (const waterAhead of [false, true]) {
  test(waterAhead
    ? 'recoverWalkRoute stops a tunnel batch before opening the wall against water'
    : 'recoverWalkRoute batch-digs consecutive surveyed tunnel steps in a single survey (#547)',
  () => checkTunnelBatch(waterAhead && [cell(4, 65, 0, 'water')]));
}

test('FLOBBE keeps the lower tunnel block closed until the gravel above it settles', async () => {
  await checkTunnelBatch(false, true);
});

test('KHMMtE: stop before cutting the last support under a gravel roof that can flood the tunnel', async () => {
  const gravel = [cell(3, 66, 0, 'gravel'), cell(3, 67, 0, 'gravel')];
  await checkTunnelBatch([...gravel, cell(3, 68, 0, 'water')]);
  await checkTunnelBatch([...gravel, cell(3, 68, 0, 'gravel')]); // Unknown cap outside the survey.
  await checkTunnelBatch([cell(3, 66, 0, 'sand'), cell(3, 67, 0, 'sand'), cell(3, 67, 1, 'lava')]);
});

test('pvQOfg can cut through a solid tuff brick wall on the way to the portal', async () => {
  await checkTunnelBatch(false, false, 'minecraft:tuff_bricks');
});

test('l6Mrtc: survey the same tunnel again when combat interrupts the first cut', async () => {
  await checkTunnelBatch(false, false, 'minecraft:cracked_stone_bricks', 'interrupted: defending against minecraft:silverfish');
});

async function checkTunnelBatch(hazards, gravel = false, wall = 'minecraft:stone_bricks', interruption) {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  let player = { x: 0.5, y: 64, z: 0.5 };
  let crosshair;
  let surveys = 0;
  const broken = [];
  const terrain = new Map();
  const put = (x, y, z, b) => terrain.set(String([x, y, z]), { x, y, z, b });
  for (let x = -2; x <= 4; x++) {
    for (let z = -2; z <= 2; z++) {
      put(x, 63, z, 'minecraft:stone_bricks');
      if (z !== 0 && x >= 0) {
        put(x, 64, z, 'minecraft:stone_bricks');
        put(x, 65, z, 'minecraft:stone_bricks');
      }
    }
  }
  // Three solid blocks ahead along +x. A chamber can supply the lower course.
  for (let x = 1; x <= 3; x++) {
    put(x, 64, 0, wall);
    put(x, 65, 0, 'minecraft:stone_bricks');
  }
  // A ceiling alone is no reason to spend a torch. Use the same light
  // sample as normal walking even when the next block has to be dug.
  put(0, 66, 0, 'minecraft:stone_bricks');
  let gameTime = 100;
  let fallingAt;
  if (gravel) {
    for (const y of [64, 65, 66]) put(1, y, 0, 'minecraft:gravel');
    put(2, 66, 0, 'minecraft:sand');
  }
  for (const { x, y, z, b } of hazards || []) put(x, y, z, b);
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        gameTime += 3;
        if (fallingAt && gameTime >= fallingAt.time) {
          put(fallingAt.x, 65, 0, fallingAt.block);
          fallingAt = undefined;
        }
        return { gameTime, inWorld: true, dead: false, onGround: true, inWater: false, onFire: false,
          health: 20, dimension: 'minecraft:overworld', position: { ...player }, threats: [], crosshair };
      case 'get_blocks': {
        if (String(args.size) === '9,9,9') surveys++;
        assert.notEqual(String(args.size), '9,5,9', 'a bright tunnel should not trigger a torch search');
        const [cx, cy, cz] = args.center;
        const [sx, sy, sz] = args.size;
        const cells = [];
        for (const c of terrain.values()) {
          if (Math.abs(c.x - cx) <= Math.floor(sx / 2) && Math.abs(c.y - cy) <= Math.floor(sy / 2)
              && Math.abs(c.z - cz) <= Math.floor(sz / 2)) cells.push(c);
        }
        return { cells, stats: { unloadedChunks: 0 } };
      }
      case 'get_inventory':
        return { selectedSlot: 0, mainHand: { id: 'minecraft:iron_pickaxe' },
          slots: [{ slot: 0, id: 'minecraft:iron_pickaxe', count: 1, maxDamage: 250, damage: 0 }] };
      case 'select_slot':
        return { selectedSlot: 0, mainHand: { id: 'minecraft:iron_pickaxe' } };
      case 'look':
        crosshair = args.at && { pos: args.at, block: terrain.get(String(args.at))?.b };
        return { crosshair };
      case 'break_block':
        if (interruption && surveys === 1) return { broken: false, reason: interruption };
        if (gravel) {
          const [x, y] = args.pos;
          const above = terrain.get(String([x, y + 1, 0]));
          if (y === 64) {
            assert.ok(!fallingAt && !above, 'Mushroom can walk into the falling column');
          } else if (above) {
            terrain.delete(String([x, y + 1, 0]));
            fallingAt = { x, time: gameTime + 9, block: above.b };
          }
        }
        broken.push(args.pos);
        terrain.delete(String(args.pos));
        return { broken: true };
      case 'go_to':
        player = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: [player.x, player.y, player.z] };
      default:
        return {};
    }
  };
  const lightChecks = [];
  action.lightAtWaypoint = () => lightChecks.push([player.x, broken.length]);
  const rejected = new Set();
  const advance = () => recoverWalkRoute(action, [6, 64, 0], [], rejected, 'stronghold');
  if (interruption) {
    assert.equal(await advance(), false);
    assert.equal(surveys, 1);
    assert.deepEqual(lightChecks.splice(0), [[0.5, 0]], 'stop digging while fighting');
  }
  const ok = await advance();
  assert.deepEqual(lightChecks, [[0.5, 0]], 'check the light before the first cut in a tunnel batch');
  assert.equal(ok, true);
  assert.equal(surveys, interruption ? 2 : 1, 'Expected one area survey per tunnel batch');
  assert.equal(Math.floor(player.x), hazards ? 2 : 3);
  if (gravel) assert.deepEqual(broken.slice(0, 6), [
    [1, 65, 0], [1, 65, 0], [1, 64, 0], [2, 65, 0], [2, 65, 0], [2, 64, 0],
  ]);
  assert.equal(broken.length, hazards ? 4 : gravel ? 8 : 6);
}

test('recoverWalkRoute does not dig out footing it previously placed (#644)', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  let player = { x: 0.5, y: 64, z: 0.5 };
  const terrain = new Map();
  const put = (x, y, z, b) => terrain.set(String([x, y, z]), { x, y, z, b });
  put(0, 63, 0, 'minecraft:stone_bricks');
  put(2, 63, 0, 'minecraft:stone_bricks');
  // Gap at (1, 63, 0) requires placing support.
  const placed = [];
  const broken = [];
  const rejected = new Set();
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, dead: false, onGround: true, inWater: false, onFire: false,
          health: 20, dimension: 'minecraft:overworld', position: { ...player }, threats: [] };
      case 'get_blocks':
        return { cells: [...terrain.values()], stats: { unloadedChunks: 0 } };
      case 'get_entities':
        return { entities: [] };
      case 'get_inventory':
        return { selectedSlot: 0, mainHand: { id: 'minecraft:cobblestone' },
          slots: [
            { slot: 0, id: 'minecraft:cobblestone', count: 16 },
            { slot: 1, id: 'minecraft:iron_pickaxe', count: 1, maxDamage: 250, damage: 0 },
          ] };
      case 'select_slot':
        return { selectedSlot: args.slot, mainHand: { id: args.slot === 0 ? 'minecraft:cobblestone' : 'minecraft:iron_pickaxe' } };
      case 'place_block':
        placed.push(args.pos);
        put(...args.pos, 'minecraft:cobblestone');
        return { placed: true, blockAtPos: 'minecraft:cobblestone' };
      case 'break_block':
        broken.push(args.pos);
        terrain.delete(String(args.pos));
        return { broken: true };
      case 'go_to':
        player = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true, position: [player.x, player.y, player.z] };
      default:
        return {};
    }
  };
  assert.equal(await recoverWalkRoute(action, [3, 64, 0], [], rejected, 'stronghold'), true);
  assert.deepEqual(placed, [[1, 63, 0]]);
  // Now stand at (0, 63, 0) trying to tunnel through (1, 63, 0): must refuse digging placed footing.
  put(0, 62, 0, 'minecraft:stone_bricks');
  put(1, 62, 0, 'minecraft:stone_bricks');
  player = { x: 0.5, y: 63, z: 0.5 };
  await recoverWalkRoute(action, [3, 63, 0], [], rejected, 'stronghold');
  assert.ok(!broken.some(pos => String(pos) === '1,63,0'), 'Must never break recently placed footing');
});

test('FrNCuq: a new side passage cannot revive the hallway step that already led us back', async () => {
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  const { walkHandoff } = await import('./walk-progress.mjs');
  const { dryStepKey } = await import('./expedition-navigation.mjs');
  const ahead = [0, 64, 3];
  const here = [0, 64, 7];
  const back = [0, 64, 8];
  const floor = [3, 4, 5, 6, 7, 8, 9].map(z => cell(0, 63, z, 'stone_bricks'));
  floor.push(cell(1, 63, 8, 'stone_bricks'), cell(2, 63, 8, 'stone_bricks'));
  let position = { x: 0.5, y: 64, z: 9.5 };
  const next = new Error('Second approach');
  let turns = 0;
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, position,
      dimension: 'minecraft:overworld', gameTime: 0 };
    if (name === 'get_entities') return { entities: [{ uuid: 'original', health: 12, distance: 2 }] };
    if (name === 'get_blocks') {
      if (turns) walkHandoff().rejected.add(dryStepKey(here, back));
      return { cells: [...frame, ...floor, ...(turns ? [] : [cell(1, 64, 8, 'stone_bricks')])] };
    }
    if (name === 'go_to') {
      if (turns++) {
        assert.deepEqual(args.pos, ahead);
        throw next;
      }
      position = { x: 0.5, y: 64, z: 7.5 };
      return { arrived: true, position: [0.5, 64, 7.5] };
    }
    assert.fail(name);
  };
  await assert.rejects(findStrongholdPortalRoom(action, 'original'), error => error === next);
});

test('cPfklW: a support above a frame retires the old approach even when the ring center is unchanged', async t => {
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  const previous = process.env.MUSHROOM_MOB_PATH;
  t.after(() => {
    if (previous === undefined) delete process.env.MUSHROOM_MOB_PATH;
    else process.env.MUSHROOM_MOB_PATH = previous;
  });
  process.env.MUSHROOM_MOB_PATH = '1';
  const targets = [];
  const finished = new Error('two surveys');
  const action = async (name, args) => {
    if (name === 'observe') return { position: player, inWorld: true, onGround: true,
      dimension: 'minecraft:overworld', health: 20, gameTime: 100 };
    if (name === 'get_entities') return { entities: [{ uuid: 'original', health: 12, distance: 2 }] };
    if (name === 'get_blocks') return { cells: [...frame, ...dryFloor,
      ...(targets.length ? [cell(0, 66, 2, 'cobblestone')] : [])] };
    if (name === 'mob_path') {
      targets.push(args.to);
      if (targets.length === 2) throw finished;
      return { reached: true, nodes: [{ pos: [0,64,4] }, { pos: [0,64,3] }] };
    }
    if (name === 'go_to') return { arrived: false, position: [0.5,64,4.5] };
    assert.fail(name);
  };
  await assert.rejects(findStrongholdPortalRoom(action, 'original'), finished);
  assert.deepEqual(targets, [[0,64,3], [3,64,0]]);
});

test('dSeDrU: cross an old stair to reach a surveyed side passage without reversing the walk', async () => {
  const { findStrongholdPortalRoom } = await import('./expedition-end-entry.mjs');
  const { recordStrongholdDrop } = await import('./expedition-home.mjs');
  const { walkHandoff } = await import('./walk-progress.mjs');
  const landing = [-3, 64, 10];
  const cells = [...frame, cell(0, 62, 0, 'lava'),
    ...[7, 8, 9, 10].map(z => cell(-3, 63, z, 'stone')),
    ...[7, 8, 9, 10, 11].map(z => cell(-3, 66, z, 'stone')),
    cell(-3, 65, 12, 'stone'), cell(-3, 63, 11, 'torch'),
    cell(-3, 62, 11, 'stone'), cell(-3, 61, 12, 'stone'),
    ...[61, 62, 63].map(y => cell(-2, y, 12, 'stone_bricks')),
    cell(-1, 61, 12, 'stone'), cell(-1, 62, 11, 'stone'),
    ...Array.from({ length: 8 }, (_, i) => cell(-1, 63, i + 3, 'stone_bricks'))];
  let position = { x: -2.5, y: 64, z: 7.5 };
  const walks = [];
  const reached = new Error('Reached the passage');
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
      health: 20, position, gameTime: 1 };
    if (name === 'get_entities') return { entities: [{ uuid: 'original', health: 12, distance: 2 }] };
    if (name === 'get_blocks') {
      if (!walks.length) recordStrongholdDrop(walkHandoff().rejected, landing, { reason: 'drop of more than 3 blocks' });
      return { cells: cells.filter(({ x, y, z }) => [x, y, z].every((n, i) =>
        Math.abs(n - args.center[i]) <= Math.floor(args.size[i] / 2))) };
    }
    if (name === 'go_to') {
      walks.push(args.pos);
      assert.ok(walks.length < 5, 'turned around on the stair');
      if (args.pos[2] === 12) throw reached;
      position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
      return { arrived: true, position: Object.values(position) };
    }
    assert.fail(name);
  };
  await assert.rejects(findStrongholdPortalRoom(action, 'original'), error => error === reached);
  assert.deepEqual(walks, [landing, [-3, 63, 11], [-3, 62, 12]]);
});

test('EuvGls: get a clear angle and call the seated Mushroom before walking home with the iron', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const dog = { uuid: 'original', id: 3050, health: 12, pos: [-0.25, 63, 0.5], sitting: true, sleeping: false };
  const floor = [cell(-1, 62, 0, 'dirt'), cell(0, 64, 0, 'snow'), cell(0, 63, 1, 'grass_block'),
    ...Array.from({ length: 14 }, (_, x) => cell(x, 63, 0, 'grass_block'))];
  let position = { x: 0.58, y: 64, z: 0.51 }, crosshair, calls = 0;
  const action = async (name, args) => {
    const distance = Math.hypot(position.x - dog.pos[0], position.y - dog.pos[1], position.z - dog.pos[2]);
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, dimension: 'minecraft:overworld',
        health: 20, food: 20, gameTime: 100, position, crosshair };
      case 'get_entities': return { entities: [{ ...dog, id: 71, uuid: 'other', distance: 1 }, { ...dog, distance }] };
      case 'get_blocks': return { cells: floor.filter(({ x, y, z }) => [x, y, z].every((v, i) =>
        Math.abs(v - args.center[i]) <= Math.floor(args.size[i] / 2))) };
      case 'get_inventory': return { slots: [{ slot: 1, id: 'minecraft:raw_iron', count: 1 }], selectedSlot: 0 };
      case 'look':
        assert.equal(args.entityId, dog.id);
        crosshair = position.x < 1 && position.z < 1
          ? { type: 'block', block: 'minecraft:snow', pos: [0, 64, 0] } : { type: 'entity', id: dog.id };
        return {};
      case 'interact_entity':
        assert.equal(crosshair.id, dog.id);
        assert.equal(args.entityId, dog.id);
        calls++;
        dog.sitting = false;
        return { success: true };
      case 'go_to':
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        if (dog.sitting) assert.ok(Math.hypot(position.x + 0.25, position.z - 0.5) <= 3.4, 'left Mushroom sitting');
        else dog.pos = [position.x - 1, 64, position.z];
        return { arrived: true, position: Object.values(position) };
      default: assert.fail(name);
    }
  };
  const arrived = await returnToCampWithCompanion(action, dog.uuid, [13, 64, 0], [], { report: async () => {} });
  assert.equal(calls, 1);
  assert.equal(arrived.dog.uuid, dog.uuid);
  assert.equal(arrived.dog.sitting, false);
});

test('4Y1q9a: a care return at the bed waits for Mushroom to stand beside the player, not at the edge of reach', async () => {
  const { returnToCampWithCompanion } = await import('./expedition-eye-route.mjs');
  const bed = [0, 64, 0];
  const floor = Array.from({ length: 9 }, (_, x) => cell(x - 4, 63, 0, 'grass_block'));
  const position = { x: 0.5, y: 64, z: 0.5 };
  let looks = 0;
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, dimension: 'minecraft:overworld', onGround: true,
        health: 20, food: 20, gameTime: 400, timeOfDay: 400, position };
      // The real trial's dog hovered 5.1-5.9 blocks away, then left to 6.7 right after the stage ended.
      case 'get_entities': return { entities: [{ uuid: 'original', health: 10, distance: ++looks < 12 ? 5.9 : 3, pos: [3.5, 64, 0.5] }] };
      case 'get_blocks': return { cells: floor };
      default: assert.fail(name);
    }
  };
  const arrived = await returnToCampWithCompanion(action, 'original', bed, [], { report: async () => {} });
  assert.ok(arrived.dog.distance <= 5, `Finished with Mushroom ${arrived.dog.distance} blocks away`);
});
