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

test('the shared recovery requires a dry two-high cut and a verified landing toward the nearest goal', async () => {
  const { recoverWalkRoute } = await import('./expedition-home.mjs');
  const stone = 'minecraft:stone_bricks';
  for (const condition of ['clear', 'door', 'flooded', 'partial', 'blocked']) {
    const obstruction = condition === 'door' ? 'minecraft:oak_door' : stone;
    const cells = [
      { x: 1, y: 21, z: 0, b: stone },
      { x: 1, y: 22, z: 0, b: obstruction },
      { x: 1, y: 23, z: 0, b: obstruction },
      { x: 1, y: 24, z: 0, b: stone },
      ...(condition === 'flooded' ? [{ x: 2, y: 22, z: 0, b: 'minecraft:lava' }] : []),
    ];
    const cleared = [];
    const walked = [];
    let position = { x: 0.5, y: 22, z: 0.5 };
    let pos;
    const action = async (name, args) => {
      if (name === 'observe') return { position, health: 20, onGround: true,
        inWorld: true, crosshair: pos && { pos, block: obstruction } };
      if (name === 'get_blocks') return { cells };
      if (name === 'look') { pos = args.at; return {}; }
      if (name === 'get_inventory') {
        const item = condition === 'door' ? 'minecraft:iron_axe' : 'minecraft:iron_pickaxe';
        const tool = { id: item, maxDamage: 250, damage: 1, slot: 0 };
        return { slots: [tool], mainHand: tool };
      }
      if (name === 'break_block') {
        cleared.push(args.pos);
        const [x, y, z] = args.pos;
        if (condition === 'partial' && y === 22) return { broken: false };
        if (condition === 'door') cells.splice(cells.findIndex(cell => cell.y === 22), 1);
        cells.splice(cells.findIndex(cell => cell.x === x && cell.y === y && cell.z === z), 1);
        return { broken: true };
      }
      if (name === 'go_to') {
        walked.push(args.pos);
        if (condition === 'blocked') return { arrived: true, ok: true, reason: 'blocked by stone_bricks at 1,22,0 (feet)' };
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      assert.fail(name);
    };
    const rejected = new Set();
    const recovered = await recoverWalkRoute(action, [[-8, 22, 0], [4, 22, 0]], [], rejected, 'stronghold');
    assert.equal(recovered, ['clear', 'door'].includes(condition), condition);
    const expectedCuts = { flooded: [], door: [[1, 23, 0]] };
    assert.deepEqual(cleared, expectedCuts[condition] ?? [[1, 23, 0], [1, 22, 0]], condition);
    assert.deepEqual(walked, ['flooded', 'partial'].includes(condition) ? [] : [[1, 22, 0]], condition);
  }
});

test('a trapped retreat can cut dry footing farther from the threat', async () => {
  const { retreatFromNearbyMob } = await import('./expedition-home.mjs');
  for (const hazard of ['far', 'close', 'approaching', 'lava']) {
    let position = { x: 0.5, y: 79, z: 0.5 };
    const threat = { id: 644, type: 'minecraft:creeper', distance: hazard === 'close' ? 4 : 8.4 };
    const cells = [
      { x: 0, y: 78, z: 0, b: 'minecraft:stone' },
      { x: -1, y: 78, z: 0, b: 'minecraft:dirt' },
      { x: -1, y: 79, z: 0, b: 'minecraft:dirt' },
      { x: -1, y: 80, z: 0, b: 'minecraft:dirt' },
      ...(hazard === 'lava' ? [{ x: -2, y: 79, z: 0, b: 'minecraft:lava' }] : []),
    ];
    const cleared = [];
    const walked = [];
    let aim;
    let stopped = false;
    const action = async (name, args) => {
      if (name === 'observe') {
        const cell = aim && cells.find(({ x, y, z }) => String([x, y, z]) === String(aim));
        return { position, onGround: true, inWorld: true, health: 20, threats: [threat],
          crosshair: cell && { pos: aim, block: cell.b } };
      }
      if (name === 'get_entities') return { entities: [{ ...threat, hostile: true,
        pos: hazard === 'close' ? [4, 77, 1] : [7.72, 76, 3.48] }] };
      if (name === 'get_blocks') return { cells };
      if (name === 'look') { aim = args.at; return {}; }
      if (name === 'get_inventory') {
        const food = { id: 'minecraft:baked_potato', slot: 4, count: 1 };
        return { slots: [food], mainHand: food };
      }
      if (name === 'break_block') {
        const index = cells.findIndex(({ x, y, z }) => String([x, y, z]) === String(args.pos));
        assert.ok(index >= 0);
        cells.splice(index, 1);
        cleared.push(args.pos);
        if (hazard === 'approaching') threat.distance = 5;
        return { broken: true };
      }
      if (name === 'go_to') {
        walked.push(args.pos);
        const [x, y, z] = args.pos;
        position = { x: x + 0.5, y, z: z + 0.5 };
        return { arrived: true };
      }
      if (name === 'stop') { stopped = true; return {}; }
      assert.fail(name);
    };
    const player = await action('observe');
    assert.equal(await retreatFromNearbyMob(action, player, [], new Set()), true);
    const expectedCut = hazard === 'far' ? [[-1, 80, 0], [-1, 79, 0]]
      : hazard === 'approaching' ? [[-1, 80, 0]] : [];
    assert.deepEqual(cleared, expectedCut, hazard);
    assert.deepEqual(walked, hazard === 'far' ? [[-1, 79, 0]] : [], hazard);
    assert.equal(stopped, hazard !== 'far', hazard);
  }
});
