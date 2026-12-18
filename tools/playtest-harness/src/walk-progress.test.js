const assert = require('node:assert/strict');
const test = require('node:test');

test('local arrivals that return to a visited cell cannot masquerade as route progress', async () => {
  const { observeWalk } = await import('./walk-progress.mjs');
  const rejected = new Set();
  const goal = [8, 22, 3];
  const a = [0.5, 22, 0.5];
  const b = [1.5, 22, 0.5];
  assert.equal(observeWalk(rejected, a, { arrived: true, position: b }, goal, 0).arrived, true);
  const returned = observeWalk(rejected, b, { arrived: true, position: a }, goal, 500);
  assert.equal(returned.trapped, true);
  assert.equal(returned.arrived, false);
  assert.ok(rejected.has('1,22,0>0,0'));
  assert.ok(rejected.has('0,22,0>1,0'));
});

test('a blocked bridge result cannot report an arrival, even with ok true', async () => {
  const { walkResult } = await import('./walk-progress.mjs');
  const result = { ok: true, arrived: true, reason: 'blocked by minecraft:stone_bricks at 1,22,0 (head)' };
  assert.equal(walkResult(result).arrived, false);
  assert.equal(result.arrived, true);
});

test('a switchback gets time to rejoin the route, and roaming never refills the stall clock', async () => {
  const { observeWalk } = await import('./walk-progress.mjs');
  const rejected = new Set();
  const goal = [8, 22, 0];
  for (let index = 0; index < 10; index++) {
    const result = observeWalk(rejected, [-index + 0.5, 22, 0.5],
      { arrived: true, position: [-index - 0.5, 22, 0.5] }, goal, index * 1000);
    assert.equal(result.arrived, true);
  }
  let result;
  for (let index = 10; index <= 20; index++) {
    result = observeWalk(rejected, [-index + 0.5, 22, 0.5],
      { arrived: true, position: [-index - 0.5, 22, 0.5] }, goal, index * 1000);
  }
  assert.equal(result.trapped, true);
  assert.equal(result.goalProgress.withoutProgressMs, 20_000);
  assert.equal(result.goalProgress.best, 8);
});

test('a verified new opening permits one detour without resetting the measured stall', async () => {
  const { observeWalk, resetWalkProgress } = await import('./walk-progress.mjs');
  const route = new Set();
  const goal = [6, 20, -5];
  const before = [0.5, 20, 0.5];
  const blocked = { position: before, arrived: false };
  observeWalk(route, before, blocked, goal, 0);
  const stall = observeWalk(route, before, blocked, goal, 21000);
  assert.equal(stall.trapped, true);

  resetWalkProgress(route, { terrainChanged: true, now: 21000 });
  const opened = [-0.5, 20, 0.5];
  const detour = observeWalk(route, before, { position: opened, arrived: true }, goal, 22000);
  assert.equal(detour.arrived, true);
  assert.equal(detour.goalProgress.gained, false);
  assert.equal(detour.goalProgress.best, stall.goalProgress.best);
  assert.equal(detour.goalProgress.withoutProgressMs, 22000);

  resetWalkProgress(route, { terrainChanged: true, now: 40000 });
  const continued = observeWalk(route, opened, { position: [-1.5, 20, 0.5], arrived: true }, goal, 41001);
  assert.equal(continued.trapped, true);
  assert.equal(continued.goalProgress.withoutProgressMs, 41001);
});

test('a moving target keeps the same route clock and cannot earn progress for a stationary player', async () => {
  const { movingWalkGoal, observeWalk } = await import('./walk-progress.mjs');
  const rejected = new Set();
  const position = [0.25, 64, 0.25];
  let initial;
  let latest;
  for (let second = 0; second <= 20; second++) {
    const goal = movingWalkGoal({ id: 37, pos: [12.25 - second * 0.3, 64, 0.25] });
    latest = observeWalk(rejected, position, { position }, goal, second * 1000);
    initial ??= latest.goalProgress.route;
    assert.equal(latest.goalProgress.route, initial);
    assert.equal(latest.goalProgress.gained, false);
  }
  assert.equal(latest.goalProgress.best, 12);
  assert.ok(Math.abs(latest.goalProgress.remaining - 6) < 0.001);
  assert.equal(latest.trapped, true);
  const goal = movingWalkGoal({ id: 37, pos: [6.25, 64, 0.25] });
  const walked = observeWalk(rejected, position, { position: [1.25, 64, 0.25] }, goal, 21_000);
  assert.equal(walked.goalProgress.best, 5);
  assert.equal(walked.goalProgress.gained, true);
  assert.equal(walked.goalProgress.withoutProgressMs, 0);

  const secondBlaze = movingWalkGoal({ id: 38, pos: [18.2, 64, 0.25] });
  const next = observeWalk(rejected, [1.25, 64, 0.25], { position: [1.25, 64, 0.25] }, secondBlaze, 26_000);
  assert.notEqual(next.goalProgress.route, initial);
  assert.equal(next.goalProgress.withoutProgressMs, 0);
});

test('a measured control keeps the original walk answers and planner edges', async () => {
  const { walkTowardGoal } = await import('./walk-progress.mjs');
  const rejected = new Set();
  const goal = [8, 22, 3];
  const a = [0.5, 22, 0.5];
  const b = [1.5, 22, 0.5];
  const original = { arrived: true, position: a, reason: 'blocked by minecraft:stone at 2,22,0 (feet)' };
  const measured = (from, result) => walkTowardGoal(async () => result, {}, rejected, from, goal, { observeOnly: true });
  await measured(a, { arrived: true, position: b });
  assert.equal(await measured(b, original), original);
  assert.equal(rejected.size, 0);
});

test('changing the surveyed goal clears only the previous goal’s failed watcher handoff', async () => {
  const { handoffCanRetry, observeWalk, setWalkHandoffGoal, walkHandoff, withWalkHandoff } =
    await import('./walk-progress.mjs');
  const rejected = new Set();
  withWalkHandoff(rejected, () => {
    const goals = [[5, 70, 1], [5, 70, 2]];
    setWalkHandoffGoal(goals);
    const observed = observeWalk(rejected, [0.5, 70, 1.5], { position: [0.5, 70, 1.5] }, goals);
    const handoff = walkHandoff();
    handoff.failedRevision = observed.goalProgress.revision;
    handoff.needsRecovery = true;
    setWalkHandoffGoal([...goals].reverse());
    assert.equal(handoffCanRetry(handoff), false);
    assert.equal(handoff.needsRecovery, true);
    setWalkHandoffGoal([[6, 70, 1]]);
    assert.equal(handoffCanRetry(handoff), true);
    assert.equal(handoff.needsRecovery, false);
  });
});

test('a verified scent lead resets the stall clock without inventing distance toward the room', async () => {
  const { creditScentTravel, observeWalk } = await import('./walk-progress.mjs');
  const route = new Set();
  const player = [1, 26, 1];
  const goals = [[8, 26, 6]];
  const previous = observeWalk(route, player, { position: player }, goals, 1_000);
  assert.equal(observeWalk(route, player, { position: player }, goals, 22_000).trapped, true);
  creditScentTravel(route, 22_000);
  const after = observeWalk(route, player, { position: player }, goals, 23_000);
  assert.equal(after.trapped, undefined);
  assert.equal(after.goalProgress.withoutProgressMs, 1_000);
  assert.equal(after.goalProgress.best, previous.goalProgress.best);
});

test('AuwrWy: following Mushroom back to the same bricks cannot erase a failed retreat', async () => {
  const { creditScentTravel, observeWalk } = await import('./walk-progress.mjs');
  const route = new Set();
  const wall = [1738.53, 32, 123.5];
  const aisle = [1728.5, 32, 123.5];
  const goals = [[1747, 35, 123]];
  observeWalk(route, wall, { position: wall }, goals, 1000);
  observeWalk(route, wall, { position: aisle }, goals, 3000);
  creditScentTravel(route, 5000, [1738.34, 32, 123.5]);
  const repeat = observeWalk(route, wall, { position: aisle }, goals, 7000);
  assert.equal(repeat.trapped, true);
  assert.equal(repeat.goalProgress.withoutProgressMs, 6000);
  assert.equal(creditScentTravel(route, 8000, [1739, 32, 123]), true);
});

test('trapped share charges only measured walks in a stalled best-distance stretch', async () => {
  const { movementShare } = await import('./walk-progress.mjs');
  const walk = [
    { route: 1, revision: 1, gained: true, elapsedMs: 1000, withoutProgressMs: 0 },
    { route: 1, revision: 1, elapsedMs: 3000, withoutProgressMs: 19_000 },
    { route: 1, revision: 1, elapsedMs: 5000, withoutProgressMs: 24_000 },
  ];
  assert.deepEqual(movementShare(walk), {
    movement_seconds: 9, trapped_seconds: 8, trapped_share: 8 / 9,
  });
});

test('the shared recovery chooses a gap or an openable door before a dry cut toward the nearest goal', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const stone = 'minecraft:stone_bricks';
  for (const condition of ['gap', 'clear', 'door', 'infested-support', 'flooded', 'partial', 'blocked']) {
    const obstruction = condition === 'door' ? 'minecraft:oak_door' : stone;
    const cells = [
      { x: 1, y: 21, z: 0, b: condition === 'infested-support' ? 'minecraft:infested_stone_bricks' : stone },
      ...([22, 23].filter(() => condition !== 'gap').map(y => ({ x: 1, y, z: 0, b: obstruction }))),
      { x: 1, y: 24, z: 0, b: stone },
      ...(condition === 'flooded' ? [{ x: 2, y: 22, z: 0, b: 'minecraft:lava' }] : []),
    ];
    const cleared = [];
    const walked = [];
    const interacted = [];
    let position = { x: 0.5, y: 22, z: 0.5 };
    let pos;
    const action = async (name, args) => {
      if (name === 'observe') return { position, health: 20, onGround: true,
        inWorld: true, crosshair: pos && { pos, block: obstruction } };
      if (name === 'get_blocks') return { cells };
      if (name === 'look') { pos = args.at; return {}; }
      if (name === 'get_inventory') {
        const item = 'minecraft:iron_pickaxe';
        const tool = { id: item, maxDamage: 250, damage: 1, slot: 0 };
        return { slots: [tool], mainHand: tool };
      }
      if (name === 'break_block') {
        cleared.push(args.pos);
        const [x, y, z] = args.pos;
        if (condition === 'partial' && y === 22) return { broken: false };
        cells.splice(cells.findIndex(cell => cell.x === x && cell.y === y && cell.z === z), 1);
        return { broken: true };
      }
      if (name === 'interact_block') {
        interacted.push(args.pos);
        return { success: true };
      }
      if (name === 'go_to') {
        walked.push(args.pos);
        if (condition === 'door' && !interacted.length) {
          return { arrived: false, reason: 'blocked by minecraft:oak_door at 1,22,0 (feet)' };
        }
        if (condition === 'blocked') return { arrived: true, ok: true, reason: 'blocked by stone_bricks at 1,22,0 (feet)' };
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      assert.fail(name);
    };
    const rejected = new Set();
    const recovered = await recoverWalkRoute(action, [[-8, 22, 0], [4, 22, 0]], [], rejected, 'stronghold');
    assert.equal(recovered, ['gap', 'clear', 'door', 'infested-support'].includes(condition), condition);
    const expectedCuts = ['gap', 'flooded', 'door'].includes(condition) ? [] : [[1, 23, 0], [1, 22, 0]];
    assert.deepEqual(cleared, expectedCuts, condition);
    assert.deepEqual(interacted, condition === 'door' ? [[1, 22, 0]] : [], condition);
    const attempts = { door: 2, flooded: 0, partial: 0 };
    assert.deepEqual(walked, Array.from({ length: attempts[condition] ?? 1 }, () => [1, 22, 0]), condition);
  }
});

async function tryStrongholdFlank(detour) {
  const { dryStepKey } = await import('./expedition-navigation.mjs');
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const bricks = 'minecraft:stone_bricks';
  const cells = [[0, 21, 0], [-1, 21, 0], [0, 21, -1], [-1, 21, -1],
    [-1, 22, -1], [-1, 23, -1]].map(([x, y, z]) => ({ x, y, z, b: bricks }));
  cells.push(...[22, 23].map(y => ({ x: -1, y, z: 0, b: detour ? bricks : 'minecraft:iron_door' })));
  if (detour) {
    cells.push({ x: -1, y: 24, z: 0, b: 'minecraft:water' });
    cells.push(...[22, 23].map(y => ({ x: 0, y, z: -1, b: bricks })));
    if (detour === 'wide' || detour === 'sealed') {
      for (const z of [-2, -3]) for (const x of [0, -1]) {
        for (const y of [21, 22, 23]) cells.push({ x, y, z, b: bricks });
      }
      for (const z of [-1, -2, ...(detour === 'sealed' ? [-3] : [])]) {
        cells.push({ x: -1, y: 24, z, b: 'minecraft:water' });
      }
    }
    if (detour === 'flooded') cells.push({ x: -1, y: 24, z: -1, b: 'minecraft:water' });
  }
  let position = { x: 0.5, y: 22, z: 0.5 };
  let aimed;
  const cuts = [];
  const walks = [];
  const action = async (name, args) => {
    if (name === 'observe') return { position, health: 20, onGround: true, inWorld: true,
      crosshair: aimed && { pos: aimed, block: bricks } };
    if (name === 'get_blocks') {
      return { cells: cells.filter(({ x, y, z }) => [x, y, z].every((axis, index) =>
        Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
    }
    if (name === 'look') { aimed = args.at; return {}; }
    if (name === 'get_inventory') {
      const tool = { id: 'minecraft:iron_pickaxe', maxDamage: 250, damage: 1, slot: 0 };
      return { slots: [tool], mainHand: tool };
    }
    if (name === 'break_block') {
      cuts.push(args.pos);
      cells.splice(cells.findIndex(({ x, y, z }) => String([x, y, z]) === String(args.pos)), 1);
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
  const rejected = new Set([dryStepKey([0, 22, 0], [0, 22, -1])]);
  const goal = detour === 'wide' || detour === 'sealed' ? [-10, 21, 0] : [-8, 22, 2];
  const advanced = await recoverWalkRoute(action, [goal], [], rejected, 'stronghold');
  return { advanced, rejected, walks, cuts };
}

test('a confirmed flank can reuse a safe step rejected as an aimless revisit', async () => {
  const { advanced, rejected, walks, cuts } = await tryStrongholdFlank();
  assert.equal(advanced, true);
  assert.ok(rejected.has('flank:0,22,0>0,22,-1'));
  assert.deepEqual(walks, [[0, 22, -1], [-1, 22, -1]]);
  assert.deepEqual(cuts, [[-1, 23, -1], [-1, 22, -1]]);
});

test('8F8yO5: cut sideways around water only when the next dry column leads forward', async () => {
  const { advanced, walks, cuts } = await tryStrongholdFlank('dry');
  assert.equal(advanced, true);
  assert.deepEqual(walks, [[0, 22, -1], [-1, 22, -1]]);
  assert.deepEqual(cuts, [[0, 23, -1], [0, 22, -1], [-1, 23, -1], [-1, 22, -1]]);
  const blocked = await tryStrongholdFlank('flooded');
  assert.deepEqual(blocked.cuts, []);
  assert.deepEqual(blocked.walks, []);
});

test('fTvTT0: follow a dry wall as far as the surveyed turn, only with a safe way forward', async () => {
  const { advanced, walks, cuts } = await tryStrongholdFlank('wide');
  assert.equal(advanced, true);
  assert.deepEqual(walks, [[0, 22, -1], [0, 22, -2], [0, 22, -3], [-1, 22, -3]]);
  assert.deepEqual(cuts, walks.flatMap(([x, y, z]) => [[x, y + 1, z], [x, y, z]]));
  const sealed = await tryStrongholdFlank('sealed');
  assert.deepEqual(sealed.walks, []);
  assert.deepEqual(sealed.cuts, []);
});

test('a surveyed stronghold opening stays verified on grounded half-block footing', async () => {
  const { takeWalkOpening, strongholdFeet } = await import('./expedition-home.mjs');
  let position = { x: 0.6, y: 30, z: 0.5 };
  const landing = [1, 31, 0];
  const player = () => ({ position, health: 20, onGround: true, inWorld: true });
  const action = async (name, args) => {
    if (name === 'observe') return player();
    if (name === 'get_blocks') return { cells: [{ x: 1, y: 30, z: 0, b: 'minecraft:stone_brick_slab' }] };
    if (name === 'go_to') {
      assert.deepEqual(args.pos, landing);
      position = { x: 1.5, y: 30.5, z: 0.5 };
      return { arrived: true };
    }
    assert.fail(name);
  };
  assert.equal(await takeWalkOpening(action, landing, 'stronghold'), true);
  assert.deepEqual(strongholdFeet(player()), landing);
});

test('stronghold recovery can walk back up an existing cobblestone staircase', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const landing = [-1, 21, 0];
  let position = { x: 0.85, y: 19.5, z: 0.5 };
  const action = async (name, args) => {
    if (name === 'observe') return { position, health: 20, onGround: true, inWorld: true };
    if (name === 'get_blocks') return { cells: [
      { x: 0, y: 19, z: 0, b: 'minecraft:cobblestone_stairs' },
      { x: -1, y: 20, z: 0, b: 'minecraft:cobblestone_stairs' },
    ] };
    if (name === 'get_inventory') return { slots: [] };
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, landing);
    position = { x: -0.5, y: 20.5, z: 0.5 };
    return { arrived: true, position: [-0.5, 20.5, 0.5] };
  };
  assert.equal(await recoverWalkRoute(action, [[19, 21, -7]], [], new Set(), 'stronghold'), true);
});

test('stronghold recovery gains one supported step when the room is directly above', async () => {
  const { recoverWalkRoute, walkNeedsStair } = await import('./expedition-home.mjs');
  const stone = 'minecraft:stone';
  const goal = [0, 30, 0];
  for (const condition of ['stone', 'missed jump', 'lava', 'lava beside the takeoff ceiling', 'unsupported']) {
    const floor = [1, 22, 0];
    const takeoffClearance = [0, 24, 0];
    const landing = [1, 23, 0];
    const head = [1, 24, 0];
    const cell = ([x, y, z], b = stone) => ({ x, y, z, b });
    const cells = [cell([0, 21, 0]), cell(takeoffClearance), cell(landing), cell(head)];
    if (condition !== 'unsupported') cells.push(cell(floor));
    if (condition === 'lava') cells.push(cell([1, 25, 0], 'minecraft:lava'));
    // pvQOfg: clear the wall ahead, never a ceiling holding back lava behind you.
    if (condition === 'lava beside the takeoff ceiling') cells.push(cell([-1, 24, 0], 'minecraft:lava'));
    let position = { x: 0.5, y: 22, z: 0.5 };
    let aimed;
    const cuts = [], walks = [];
    const action = async (name, args) => {
      if (name === 'observe') return { position, health: 20, onGround: true, inWorld: true,
        crosshair: aimed && { pos: aimed, block: stone } };
      if (name === 'get_blocks') return { cells: cells.filter(({ x, y, z }) =>
        [x, y, z].every((axis, index) => Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
      if (name === 'look') { aimed = args.at; return {}; }
      if (name === 'get_inventory') {
        const tool = { id: 'minecraft:iron_pickaxe', maxDamage: 250, damage: 1, slot: 0 };
        return { slots: [tool], mainHand: tool };
      }
      if (name === 'break_block') {
        cuts.push(args.pos);
        cells.splice(cells.findIndex(({ x, y, z }) => String([x, y, z]) === String(args.pos)), 1);
        return { broken: true };
      }
      if (name === 'go_to') {
        walks.push(args.pos);
        if (condition === 'missed jump') return { arrived: false };
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      assert.fail(name);
    };
    const success = condition === 'stone';
    const attempted = success || condition === 'missed jump';
    const rejected = new Set();
    assert.equal(await recoverWalkRoute(action, [goal], [], rejected, 'stronghold'), success, condition);
    assert.equal(walkNeedsStair(rejected, landing), success, 'continue the climb only from a confirmed landing');
    assert.deepEqual(cuts, attempted ? [takeoffClearance, head, landing] : [], condition);
    assert.deepEqual(walks, attempted ? [landing] : [], condition);
    if (success) assert.ok(cells.some(({ x, y, z }) => String([x, y, z]) === String(floor)));
  }
});

for (const ground of ['stronghold', 'elevation']) {
  test(`${ground} recovery steps down toward a goal directly below on verified footing`, () => checkStairBelow(ground));
}

async function checkStairBelow(ground) {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const rock = ground === 'elevation' ? 'minecraft:copper_ore' : 'minecraft:stone';
  const goal = [0, 17, 0];
  const landing = [1, 21, 0];
  const floor = [1, 20, 0];
  const cell = ([x, y, z], b = rock) => ({ x, y, z, b });
  for (const condition of ['supported', 'lava', 'unsupported', 'only-uphill']) {
    const cells = [cell([0, 21, 0]), ...[21, 22, 23].map(y => cell([1, y, 0]))];
    if (condition === 'supported' || condition === 'lava') cells.push(cell(floor));
    if (condition === 'only-uphill') cells.push(cell([0, 22, 1]));
    if (condition === 'lava') cells.push(cell([2, 21, 0], 'minecraft:lava'));
    let position = { x: 0.5, y: 22, z: 0.5 };
    let aimed;
    const cuts = [], walks = [];
    const action = async (name, args) => {
      if (name === 'observe') return { position, health: 20, onGround: true, inWorld: true,
        crosshair: aimed && { pos: aimed, block: rock } };
      if (name === 'get_blocks') return { cells: cells.filter(({ x, y, z }) =>
        [x, y, z].every((axis, index) => Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
      if (name === 'look') { aimed = args.at; return {}; }
      if (name === 'get_inventory') {
        const tool = { id: 'minecraft:iron_pickaxe', maxDamage: 250, damage: 1, slot: 0 };
        return { slots: [tool], mainHand: tool };
      }
      if (name === 'break_block') {
        cuts.push(args.pos);
        cells.splice(cells.findIndex(({ x, y, z }) => String([x, y, z]) === String(args.pos)), 1);
        return { broken: true };
      }
      if (name === 'go_to') {
        walks.push(args.pos);
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      }
      assert.fail(name);
    };
    const success = condition === 'supported';
    assert.equal(await recoverWalkRoute(action, [goal], [], new Set(), ground), success, condition);
    assert.deepEqual(cuts, success ? [[1, 23, 0], [1, 22, 0], landing] : [], condition);
    assert.deepEqual(walks, success ? [landing] : [], condition);
    if (success) assert.ok(cells.some(({ x, y, z }) => String([x, y, z]) === String(floor)));
  }
}

test('recovery places and verifies missing footing before walking on a surveyed landing', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const stone = 'minecraft:stone', cobble = 'minecraft:cobblestone';
  for (const [change, condition] of [
    [0, 'placed'], [0, 'lip'], [0, 'wall'], [0, 'still-blocked'], [0, 'airborne'], [-1, 'placed'], [-1, 'unattached'], [-1, 'no-block'], [-1, 'refused'], [-1, 'flooded'],
  ]) {
    const landing = [1, 22 + change, 0];
    const floor = [1, landing[1] - 1, 0];
    const goal = change ? [0, 17, 0] : [5, 22, 0];
    const cells = [{ x: 0, y: 21, z: 0, b: stone }];
    if (change && condition !== 'unattached') cells.push({ x: 2, y: floor[1], z: 0, b: stone });
    if (condition === 'flooded') cells.push({ x: 2, y: floor[1], z: 0, b: 'minecraft:lava' });
    let position = { x: 0.5, y: 22, z: 0.5 };
    const places = [], walks = [], moves = [];
    const stack = { id: cobble, count: 8, slot: 2 };
    const action = async (name, args) => {
      if (name === 'observe') return { position, health: 20, onGround: !moves.length || condition !== 'airborne', inWorld: true };
      if (name === 'get_blocks') return { cells: cells.filter(({ x, y, z }) =>
        [x, y, z].every((axis, index) => Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
      if (name === 'get_entities') return { entities: [] };
      if (name === 'get_inventory') return { slots: condition === 'no-block' ? [] : [stack] };
      if (name === 'select_slot') return { mainHand: stack };
      if (name === 'move') {
        assert.equal(args.sneak, true);
        assert.equal(args.yaw, -90);
        moves.push(args);
        if (args.forward) position.x = Math.min(1.2, position.x + args.ticks * 0.06);
        return {};
      }
      if (name === 'place_block') {
        places.push(args.pos);
        if (condition === 'wall') return { reason: 'blocked', blockedAt: [0, 22, 1] };
        // kT6FJ6 could see the top but not the side of the block underfoot.
        if (condition === 'still-blocked' || (['lip', 'airborne'].includes(condition) && position.x <= 1)) {
          return { ok: false, reason: 'blocked', blockedAt: [0, 21, 0] };
        }
        if (condition === 'refused') return { placed: false };
        cells.push({ x: floor[0], y: floor[1], z: floor[2], b: cobble });
        return { placed: true, blockAtPos: cobble };
      }
      if (name === 'go_to') {
        walks.push(args.pos);
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      }
      assert.fail(name);
    };
    const success = ['placed', 'lip'].includes(condition);
    assert.equal(await recoverWalkRoute(action, [goal], [], new Set(), 'stronghold'), success, condition);
    const attempts = ['lip', 'still-blocked'].includes(condition) ? 2
      : ['placed', 'wall', 'refused', 'airborne'].includes(condition) ? 1 : 0;
    assert.deepEqual(places, Array(attempts).fill(floor), condition);
    assert.equal(moves.length > 0, ['lip', 'still-blocked', 'airborne'].includes(condition), condition);
    assert.deepEqual(walks, success ? [landing] : [], condition);
  }
});

test('stronghold recovery cuts a downhill stair where the level tunnel has no floor', async () => {
  const { recoverWalkRoute, walkNeedsStair } = await import('./expedition-home.mjs');
  const stone = 'minecraft:stone_bricks';
  for (const { flooded, unconfirmed, ledge, blocked } of [
    {}, { flooded: true }, { unconfirmed: true }, { ledge: true }, { ledge: true, blocked: true },
  ]) {
    const height = ledge ? 20 : 21;
    const cells = [
      { x: 1, y: height - 1, z: 0, b: stone },
      ...(!ledge || blocked ? [{ x: 1, y: 23, z: 0, b: stone }] : []),
      ...(!unconfirmed ? [{ x: 0, y: 21, z: 1, b: stone }] : []),
      ...(flooded ? [{ x: 2, y: 21, z: 0, b: 'minecraft:lava' }] : []),
    ];
    let position = { x: 0.5, y: 22, z: 0.5 };
    let aimed;
    const cuts = [];
    const walks = [];
    const action = async (name, args) => {
      if (name === 'observe') return { position, health: 20, onGround: true, inWorld: true,
        crosshair: aimed && { pos: aimed, block: stone } };
      if (name === 'get_blocks') {
        return { cells: cells.filter(({ x, y, z }) => [x, y, z].every((axis, index) =>
          Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
      }
      if (name === 'look') { aimed = args.at; return {}; }
      if (name === 'get_inventory') {
        const tool = { id: 'minecraft:iron_pickaxe', maxDamage: 250, damage: 1, slot: 0 };
        return { slots: [tool], mainHand: tool };
      }
      if (name === 'break_block') {
        cuts.push(args.pos);
        cells.splice(cells.findIndex(({ x, y, z }) => String([x, y, z]) === String(args.pos)), 1);
        return { broken: true };
      }
      if (name === 'go_to') {
        walks.push(args.pos);
        const [x, y, z] = args.pos;
        if (z === 1) return { arrived: false, reason: 'drop of more than 3 blocks ahead, stopped' };
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      assert.fail(name);
    };
    const goals = [[2, 20, 1]];
    const rejected = new Set();
    if (!unconfirmed) assert.equal(await recoverWalkRoute(action, goals, [], rejected, 'stronghold'), false);
    const shouldDescend = !flooded && !unconfirmed && !blocked;
    const recovered = await recoverWalkRoute(action, goals, [], rejected, 'stronghold');
    assert.equal(recovered, shouldDescend);
    assert.equal(walkNeedsStair(rejected, [1, height, 0]), shouldDescend);
    assert.deepEqual(cuts, shouldDescend && !ledge ? [[1, 23, 0]] : []);
    assert.deepEqual(walks, [...(!unconfirmed ? [[0, 22, 1]] : []), ...(shouldDescend ? [[1, height, 0]] : [])]);
  }
});

test('an ordinary stronghold step records the ledge where the native walk stopped', async () => {
  const { stepOut, walkNeedsStair } = await import('./expedition-home.mjs');
  const player = { position: { x: 0.5, y: 22, z: 0.5 }, onGround: true, inWorld: true, health: 20 };
  const area = { cells: [0, 1].map(x => ({ x, y: 21, z: 0, b: 'minecraft:stone_bricks' })) };
  const rejected = new Set();
  const action = async (name, args) => {
    if (name === 'get_blocks') return area;
    if (name === 'go_to') {
      assert.deepEqual(args.pos, [1, 22, 0]);
      return { arrived: false, position: [1.01, 22, 0.5], reason: 'drop of more than 3 blocks ahead, stopped' };
    }
    assert.fail(name);
  };
  await stepOut(action, player, [], [2, 20, 0], 'stronghold', rejected, undefined, undefined, 45,
    { exactTargets: [[1, 22, 0]], guardProgress: true });
  assert.ok(walkNeedsStair(rejected, [0, 22, 0]));
  assert.ok(walkNeedsStair(rejected, [1, 22, 0]));
});

test('b9hgJL rejects the fourth wall-hop arrival at the stronghold portal', async () => {
  const { observeWalk } = await import('./walk-progress.mjs');
  const approaches = [
    [-1082, -13, 1289], [-1080, -16, 1291], [-1082, -13, 1288], [-1079, -16, 1291],
    [-1082, -13, 1287], [-1078, -16, 1291], [-1080, -16, 1285], [-1079, -16, 1285],
    [-1076, -16, 1289], [-1078, -16, 1285], [-1076, -16, 1288], [-1076, -16, 1287],
  ];
  // First four walks after the room survey, with native arrivals and times.
  const walks = [
    { from: [-1094.700, -18, 1298.299], to: [-1092.60, -18, 1298.49], at: 592, elapsed: 592 },
    { from: [-1092.386, -18, 1298.513], to: [-1092.46, -18, 1297.70], at: 1037, elapsed: 262 },
    { from: [-1092.485, -18, 1297.498], to: [-1093.31, -18, 1297.51], at: 1490, elapsed: 275 },
    { from: [-1093.517, -18, 1297.515], to: [-1092.73, -18, 1297.52], at: 1940, elapsed: 284 },
  ];
  const route = new Set();
  const results = walks.map(({ from, to, at, elapsed }) =>
    observeWalk(route, from, { arrived: true, position: to }, approaches, at, at - elapsed));
  assert.deepEqual(results.map(result => result.arrived), [true, true, true, false]);
  assert.equal(results.at(-1).trapped, true);
});

test('aligned over a room with no stair footing, recovery drops onto surveyed support up to three blocks down', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const stone = 'minecraft:stone';
  const goal = [0, 16, 0];
  const cell = ([x, y, z], b = stone) => ({ x, y, z, b });
  for (const [depth, expectLanding] of [[2, [1, 20, 0]], [3, [1, 19, 0]], [4, null]]) {
    // Standing at y=22 on stone, a cave opens beside: open air down to a floor `depth` blocks below.
    const cells = [cell([0, 21, 0]), cell([1, 22 - depth - 1, 0])];
    let position = { x: 0.5, y: 22, z: 0.5 };
    const walks = [];
    const action = async (name, args) => {
      if (name === 'observe') return { position, health: 20, onGround: true, inWorld: true };
      if (name === 'get_blocks') return { cells: cells.filter(({ x, y, z }) =>
        [x, y, z].every((axis, index) => Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'go_to') {
        walks.push(args.pos);
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      }
      return {};
    };
    const success = await recoverWalkRoute(action, [goal], [], new Set(), 'stronghold');
    assert.equal(success, Boolean(expectLanding), `depth ${depth}`);
    if (expectLanding) assert.deepEqual(walks.at(-1), expectLanding, `depth ${depth}`);
  }
});

for (const span of [3, 4, 6]) test(`6J1JNg: follow the roof ${span} blocks to a supported step down`, async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const stone = 'minecraft:stone';
  const floor = [0, 20, -span], landing = [0, 21, -span];
  const approach = Array.from({ length: span - 1 }, (_, i) => [0, 22, -1 - i]);
  const terrain = [[0, 21, 0], ...approach.map(([, , z]) => [0, 21, z]), floor, ...[21, 22, 23].map(y => [0, y, -span])];
  for (const condition of ['supported', 'diagonal water', 'no-lower-floor', 'lava', 'obstructed']) {
    const cells = terrain.filter(pos => condition !== 'no-lower-floor' || pos !== floor)
      .map(([x, y, z]) => ({ x, y, z, b: stone }));
    if (condition === 'lava') cells.push({ x: 1, y: 20, z: -span, b: 'minecraft:lava' });
    // Water across a corner from the cut cannot flow in (qfP8YL).
    if (condition === 'diagonal water') cells.push({ x: 1, y: 23, z: -span - 1, b: 'minecraft:water' });
    if (condition === 'obstructed') cells.push({ x: 0, y: 22, z: -2, b: 'minecraft:bedrock' });
    let position = { x: 0.5, y: 22, z: 0.5 };
    let aimed;
    const cuts = [], walks = [];
    const action = async (name, args) => {
      if (name === 'observe') return { position, health: 20, onGround: true, inWorld: true,
        crosshair: aimed && { pos: aimed, block: stone } };
      if (name === 'get_blocks') return { cells: cells.filter(({ x, y, z }) =>
        [x, y, z].every((axis, index) => Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
      if (name === 'look') { aimed = args.at; return {}; }
      if (name === 'get_inventory') {
        const tool = { id: 'minecraft:iron_pickaxe', maxDamage: 250, damage: 1, slot: 0 };
        return { slots: [tool], mainHand: tool };
      }
      if (name === 'break_block') {
        cuts.push(args.pos);
        cells.splice(cells.findIndex(({ x, y, z }) => String([x, y, z]) === String(args.pos)), 1);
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
    const safe = condition === 'supported' || condition === 'diagonal water';
    assert.equal(await recoverWalkRoute(action, [[0, 22 - span, 0]], [], new Set(), 'stronghold'), safe, condition);
    assert.deepEqual(walks, safe ? [...approach, landing] : [], condition);
    assert.deepEqual(cuts, safe ? [[0, 23, -span], [0, 22, -span], landing] : [], condition);
  }
});

test('a short surveyed drop reaches a dry shelf when the next stairs have no floor', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const stone = 'minecraft:stone_bricks';
  const cell = ([x, y, z], b = stone) => ({ x, y, z, b });
  for (const condition of ['dry shelf', 'deep drop', 'lava']) {
    const lowerY = condition === 'deep drop' ? 18 : 19;
    const shelf = [1, lowerY, 0];
    const cells = [cell([0, 21, 0]), cell([1, 22, 0]), cell([1, lowerY - 1, 0])];
    if (condition === 'lava') cells.push(cell([1, lowerY, 1], 'minecraft:lava'));
    let position = { x: 0.5, y: 22, z: 0.5 };
    let aimed;
    const walks = [];
    const action = async (name, args) => {
      if (name === 'observe') return { position, health: 20, onGround: true, inWorld: true,
        crosshair: aimed && { pos: aimed, block: stone } };
      if (name === 'get_blocks') return { cells: cells.filter(({ x, y, z }) =>
        [x, y, z].every((axis, index) => Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
      if (name === 'look') { aimed = args.at; return {}; }
      if (name === 'get_inventory') {
        const tool = { id: 'minecraft:iron_pickaxe', maxDamage: 250, damage: 1, slot: 0 };
        return { slots: [tool], mainHand: tool };
      }
      if (name === 'break_block') {
        assert.deepEqual(args.pos, [1, 22, 0]);
        cells.splice(cells.findIndex(c => c.y === 22), 1);
        return { broken: true };
      }
      if (name === 'go_to') {
        walks.push(args.pos);
        position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
        return { arrived: true };
      }
      assert.fail(name);
    };
    const safe = condition === 'dry shelf';
    assert.equal(await recoverWalkRoute(action, [[0, 19, 0]], [], new Set(), 'stronghold'), safe, condition);
    assert.deepEqual(walks, safe ? [shelf] : [], condition);
  }
});

test('a room several blocks ahead and below gets a diagonal staircase, not a level shuffle', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const stone = 'minecraft:stone_bricks';
  // Standing at y=22 on brick; the level tile ahead has no floor, the tile one step down and ahead does.
  const cells = [{ x: 0, y: 21, z: 0, b: stone }, { x: 1, y: 20, z: 0, b: stone }];
  let position = { x: 0.5, y: 22, z: 0.5 };
  const walks = [];
  const action = async (name, args) => {
    if (name === 'observe') return { position, health: 20, onGround: true, inWorld: true };
    if (name === 'get_blocks') return { cells: cells.filter(({ x, y, z }) =>
      [x, y, z].every((axis, index) => Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'go_to') {
      walks.push(args.pos);
      position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
      return { arrived: true };
    }
    return {};
  };
  assert.equal(await recoverWalkRoute(action, [[10, 17, 0]], [], new Set(), 'stronghold'), true);
  assert.deepEqual(walks.at(-1), [1, 21, 0]);
});

test('#525: a wall with a doorway off to the side is walked around, not dug through', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const stone = 'minecraft:stone_bricks';
  const cells = [];
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) cells.push({ x, y: 21, z, b: stone });
  for (let z = -3; z <= 1; z++) for (const y of [22, 23]) cells.push({ x: 1, y, z, b: stone });
  let position = { x: 0.5, y: 22, z: 0.5 };
  const walks = [];
  const cuts = [];
  const action = async (name, args) => {
    if (name === 'observe') return { position, health: 20, onGround: true, inWorld: true };
    if (name === 'get_blocks') return { cells: cells.filter(({ x, y, z }) =>
      [x, y, z].every((axis, index) => Math.abs(axis - args.center[index]) <= Math.floor(args.size[index] / 2))) };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'break_block') { cuts.push(args.pos); return { broken: false }; }
    if (name === 'go_to') {
      walks.push(args.pos);
      position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
      return { arrived: true };
    }
    return {};
  };
  assert.equal(await recoverWalkRoute(action, [[10, 22, 0]], [], new Set(), 'stronghold'), true);
  assert.deepEqual(cuts, []);
  // Past the wall via the doorway; the native pathfinder walks the detour.
  assert.ok(walks.at(-1)[0] >= 2, String(walks.at(-1)));
});

test('pybZVI: stronghold fallback tries the same slab only once on unchanged terrain', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const { dryStepKey } = await import('./expedition-navigation.mjs');
  const from = [823, 0, 1305];
  const slab = [823, 1, 1306];
  const forward = [823, 0, 1304];
  const rejected = new Set([dryStepKey(from, forward), `flank:${from}>${forward}`]);
  const cells = [];
  const open = new Set(['823,0,1305', '823,1,1305', '823,2,1305', '823,1,1306', '823,2,1306',
    '823,0,1304', '823,1,1304']);
  for (let x = 819; x <= 827; x++) {
    for (let y = -4; y <= 4; y++) {
      for (let z = 1301; z <= 1309; z++) {
        const key = String([x, y, z]);
        const b = key === '823,0,1306' ? 'minecraft:smooth_stone_slab'
          : open.has(key) ? 'minecraft:cave_air' : 'minecraft:stone_bricks';
        cells.push({ x, y, z, b });
      }
    }
  }
  const start = { x: 823.57, y: 0, z: 1305.43 };
  let position = start;
  const moved = [];
  const action = async (name, args) => {
    if (name === 'observe') return { position, inWorld: true, onGround: true, health: 20 };
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'go_to') {
      moved.push(args.pos);
      if (String(args.pos) !== String(slab)) return { arrived: false };
      position = { x: 823.59, y: 0.5, z: 1306.47 };
      return { arrived: true, position: Object.values(position) };
    }
    return {};
  };

  const recover = () => recoverWalkRoute(action, [[823, -1, 1297]], [], rejected, 'stronghold');
  assert.equal(await recover(), true);
  position = start;
  assert.equal(await recover(), false);
  assert.deepEqual(moved.filter(pos => String(pos) === String(slab)), [slab]);
  const { resetWalkProgress } = await import('./walk-progress.mjs');
  resetWalkProgress(rejected, { terrainChanged: true });
  assert.equal(await recover(), true);
});

test('XBJjiX keeps a completed step when the drop warning is for the gap beyond the new bridge', async () => {
  const { takeWalkOpening } = await import('./expedition-home.mjs');
  const landing = [824, 0, 1303];
  for (const result of ['settled', 'drifted', 'wet', 'blocked', 'short']) {
    let samples = 0;
    let warnings = 0;
    let walks = 0;
    const action = async (name, args) => {
      if (name === 'get_blocks') return { cells: [{ x: 824, y: -1, z: 1303, b: 'minecraft:mossy_stone_bricks' }] };
      if (name === 'observe') {
        const before = walks === 0;
        const slipped = !before && ++samples > 1 && result === 'drifted';
        return { inWorld: true, health: 20, onGround: true, inWater: !before && result === 'wet',
          position: { x: 824.5, y: 0, z: before || slipped || result === 'short' ? 1304.3 : 1303.826 } };
      }
      assert.equal(name, 'go_to', 'Do not nudge the player farther into a drop warning');
      assert.deepEqual(args.pos, landing);
      assert.equal(++walks, 1);
      return { arrived: false, position: [824.5, 0, result === 'short' ? 1304.3 : 1303.83],
        reason: result === 'blocked' ? 'blocked by minecraft:stone (feet)' : 'drop of more than 3 blocks ahead, stopped' };
    };
    const crossed = await takeWalkOpening(action, landing, 'stronghold', () => warnings++);
    assert.equal(crossed, result === 'settled', result);
    assert.equal(warnings, Number(['drifted', 'wet', 'short'].includes(result)), result);
    if (crossed) assert.ok(samples >= 2, 'Confirm the player stayed on the supported block');
  }
});

test('as soon as the side face is exposed, place the bridge block without another shove', async () => {
  const { placeBridgeFloor } = await import('./expedition-home.mjs');
  // sgjyFN was already 3 cm past the face. Two more crouched ticks carried
  // the player beyond the last sliver of support when the keys released.
  for (const start of [1301.9675, 1302.04, 1302.18, 1302.71]) {
    let z = start;
    let attempts = 0;
    const place = await placeBridgeFloor(async (name, args) => {
      if (name === 'place_block') {
        attempts++;
        return attempts === 1 ? { reason: 'blocked', blockedAt: [825, -1, 1302] } : { placed: z < 1302 };
      }
      if (name === 'observe') return { position: { x: 825.57, y: 0, z }, health: 20, onGround: true, inWorld: true };
      assert.equal(name, 'move');
      assert.ok(args.forward && args.sneak && Math.abs(args.yaw) === 180);
      assert.ok(z >= 1302, 'the placement face is already visible');
      z -= args.ticks * 0.135;
      assert.ok(z > 1301.7, 'leave enough footing to stop');
      return {};
    }, [825, -1, 1301]);
    assert.equal(place.placed, true);
    assert.equal(attempts, 2);
  }
});

test('zA2tAS: leave the crowded edge to Mushroom and bridge it once he moves back', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const stack = { id: 'minecraft:cobblestone', count: 3, slot: 6 };
  const cells = [{ x: 824, y: -1, z: 1304, b: 'minecraft:stone_bricks' }];
  let position = { x: 824.47, y: 0, z: 1304.55 };
  let dog = [824.79, 0, 1304.03];
  const placements = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, health: 20, onGround: true, position };
      case 'get_blocks': return { cells };
      case 'get_entities': return { entities: [{ id: 19, type: 'mushroom_yorkie:mushroom_yorkie', pos: dog }] };
      case 'get_inventory': return { slots: [stack] };
      case 'select_slot': return { mainHand: stack };
      case 'place_block':
        placements.push(args.pos);
        cells.push({ x: 824, y: -1, z: 1303, b: stack.id });
        return { placed: true, blockAtPos: stack.id };
      case 'go_to':
        position = { x: 824.5, y: 0, z: 1303.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const rejected = new Set();
  const cross = () => recoverWalkRoute(action, [[824, 0, 1297]], [], rejected, 'stronghold');
  assert.equal(await cross(), false);
  assert.deepEqual(placements, []);
  assert.ok(!rejected.has('support:824,-1,1303'));
  dog = [823.79, 0.5, 1306.36];
  assert.ok(await cross());
  assert.deepEqual(placements, [[824, -1, 1303]]);
});

test('YKQXdg checks the wall ahead before walking one block back down a blind tunnel', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const player = { position: { x: -1209.556, y: 38, z: 1419.5 }, onGround: true, inWorld: true, health: 20 };
  const here = [-1210, 38, 1419];
  const goal = [-1224, 38, 1432];
  const cells = [-1211, -1210, -1209, -1208].map(x => ({ x, y: 37, z: 1419, b: 'minecraft:andesite' }));
  for (const y of [38, 39]) cells.push({ x: -1211, y, z: 1419, b: 'minecraft:andesite' });
  const aimed = new Error('aimed at the next cut');
  const action = async (name, args) => {
    if (name === 'observe') return player;
    if (name === 'get_blocks') return { cells };
    if (name === 'look') {
      assert.deepEqual(args.at, [-1211, 39, 1419]);
      throw aimed;
    }
    assert.fail(`${name} ${JSON.stringify(args)}`);
  };
  await assert.rejects(stepOut(action, player, [[-1207, 38, 1419], here], goal, 'stronghold',
    new Set(), undefined, undefined, 45, { volume: { cells }, guardProgress: true, finalGoal: [goal] }), aimed);
});

test('5MLs2g: back away along dry ground once to let Mushroom clear the bridge edge', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const cells = [436, 437, 438].map(z => ({ x: -1496, y: 10, z, b: 'minecraft:stone_bricks' }));
  const dog = { pos: [-1495.37, 11, 436.01], sitting: false, sleeping: false };
  const stack = { id: 'minecraft:cobblestone', count: 3, slot: 6 };
  const start = { x: -1495.58, y: 11, z: 436.62 };
  let position = start;
  const walks = [];
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { inWorld: true, onGround: true, health: 20, position };
      case 'get_blocks': return { cells };
      case 'get_inventory': return { slots: [stack] };
      case 'get_entities': return { entities: [dog] };
      case 'go_to':
        walks.push(args.pos);
        position = { x: -1495.5, y: 11, z: 438.5 };
        return { arrived: true };
      default: assert.fail(name);
    }
  };
  const rejected = new Set();
  const tryEdge = () => recoverWalkRoute(action, [[-1496, 10, 429]], [], rejected, 'stronghold');
  cells.push({ x: -1495, y: 11, z: 438, b: 'minecraft:lava' });
  assert.equal(await tryEdge(), false, 'do not back up against lava');
  cells.pop();
  dog.sitting = true;
  assert.equal(await tryEdge(), false, 'a seated dog will not follow');
  dog.sitting = false;
  assert.equal(await tryEdge(), true);
  position = start;
  assert.equal(await tryEdge(), false, 'do not pace when the dog stays at the edge');
  assert.deepEqual(walks, [[-1496, 11, 438]]);
  assert.ok(!rejected.has('support:-1496,10,435'), 'keep the opening available for the next approach');
});
