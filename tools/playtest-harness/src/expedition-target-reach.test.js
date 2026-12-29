const assert = require('node:assert/strict');
const { test } = require('node:test');

for (const clears of [false, true]) {
  test(`a reposition must clear the live trace before retrying an action: ${clears}`, async () => {
    const { retryTargetedAction } = await import('./expedition-target-reach.mjs');
    const blocked = { status: 'blocked', blockedAt: [2, 4, 5], reposition: [3, 4, 8] };
    const first = { status: 'blocked', blockedAt: [2, 4, 5] };
    const hits = [];
    const result = await retryTargetedAction(async (name, args) => {
      hits.push(name);
      if (name === 'observe') return { onGround: true, health: 20 };
      if (name === 'can_reach') {
        assert.equal(args.operation, 'melee');
        assert.equal(args.entityId, 100);
        return args.suggest ? blocked : clears ? { ok: true } : blocked;
      }
      if (name === 'go_to') {
        assert.deepEqual(args.pos, blocked.reposition);
        return { arrived: true };
      }
      if (name === 'attack_entity') return { targetHealth: 10 };
      assert.fail(name);
    }, 'attack_entity', { entityId: 100 }, first);
    assert.equal(hits.includes('attack_entity'), clears);
    assert.deepEqual(result, clears ? { targetHealth: 10 } : first);
  });
}

test('a bed support click keeps its face and ignores a pillar suggestion', async () => {
  const { retryTargetedAction } = await import('./expedition-target-reach.mjs');
  const support = { pos: [14, 70, -141], face: 'up' };
  const blocked = { status: 'blocked', blockedAt: [15, 71, -142] };
  const result = await retryTargetedAction(async (name, args) => {
    if (name === 'can_reach') {
      assert.deepEqual(args, { ...support, operation: 'block', suggest: true });
      return { ...blocked, reposition: [16, 71, -143], pillar: true };
    }
    if (name === 'observe') return { onGround: true, health: 20 };
    assert.fail(name);
  }, 'interact_block', support, blocked, { allowPillar: false });
  assert.deepEqual(result, blocked);
});

test('reachability is available to skills with the same entity and projectile arguments', async () => {
  const { expeditionSkills } = await import('./expedition-skills.mjs');
  const result = await expeditionSkills.can_reach(async (name, args) => {
    assert.equal(name, 'can_reach');
    assert.equal(args.entityId, 2);
    assert.equal(args.item, 'minecraft:bow');
    assert.equal(args.chargeTicks, 9);
    return { status: 'blocked', blockedAt: [0, 4, 4] };
  }, { entity_id: 2, item: 'minecraft:bow', charge_ticks: 9 });
  assert.deepEqual(result.blockedAt, [0, 4, 4]);
});

test('a bridge without can_reach still lets the archer aim and shoot (QhUtzo)', async () => {
  const { bridgeActionObservation, fireAtTarget } = await import('./expedition-target-reach.mjs');
  const { surveyedCrystalShot } = await import('./expedition-end-crystals.mjs');
  // QhUtzo: standing at 16,61,32 with the crystal on the -41.5,104,-0.5 spike; every can_reach was "unknown tool".
  const player = { inWorld: true, onGround: true, health: 20, position: { x: 16.5, y: 61, z: 32.4 } };
  const crystal = { uuid: '4dc365bd', pos: [-41.5, 104, -0.5] };
  const calls = [];
  const action = async (name, args) => {
    calls.push([name, args]);
    if (name === 'can_reach') return bridgeActionObservation(name, { isError: true }, { error: 'unknown tool: can_reach' });
    if (name === 'get_inventory') return { mainHand: { id: 'minecraft:bow' }, slots: [{ id: 'minecraft:bow', slot: 0 }] };
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:bow' } };
    if (name === 'observe') return player;
    if (name === 'look') return args;
    if (name === 'use_item') return { completed: true, health: 20 };
    assert.fail(name);
  };
  const shot = await surveyedCrystalShot(action, player, crystal, [1], new Set());
  assert.ok(shot, 'an unknown reach tool must not veto the shot');
  const fired = await fireAtTarget(action, { entityId: 84 }, 'minecraft:bow', { fallbackPoint: shot.target });
  assert.equal(fired.completed, true);
  const look = calls.find(([name]) => name === 'look')[1];
  assert.ok(Number.isFinite(look.pitch) && look.pitch < 0, 'aims up at the spike');
  assert.deepEqual(calls.find(([name]) => name === 'use_item')[1], { ticks: 24 });
  assert.equal(calls.filter(([name]) => name === 'can_reach').length, 1);
  assert.equal(bridgeActionObservation('can_reach', { isError: true }, { error: 'rate limit exceeded' }), null);
});

test('ATeZlC: a closed world ends play before a missing inventory reaches the quarry', async () => {
  const { bridgeActionObservation } = await import('./expedition-target-reach.mjs');
  const error = { error: 'not in a world' };
  for (const name of ['get_inventory', 'break_block', 'go_to']) {
    assert.throws(() => bridgeActionObservation(name, { isError: true }, error),
      { message: 'Native bridge world unavailable: not in a world' });
  }
  const lobby = { inWorld: false };
  assert.equal(bridgeActionObservation('observe', { isError: false }, lobby), lobby);
  assert.equal(bridgeActionObservation('get_inventory', { isError: true }, { error: 'slot locked' }), null);
});

test('a walk without a terminal native reply retains the bridge timeout', async () => {
  const { bridgeActionObservation } = await import('./expedition-target-reach.mjs');
  const error = 'action still running after 11250 ms (is the game paused or frozen?)';
  assert.deepEqual(bridgeActionObservation('go_to', { isError: true }, { error }), {
    arrived: false, bridgeTimeout: true, reason: `Native bridge movement unavailable: ${error}`,
  });
  const blocked = { arrived: false, reason: 'no route' };
  assert.equal(bridgeActionObservation('go_to', { isError: false }, blocked), blocked);
  assert.equal(bridgeActionObservation('break_block', { isError: true }, { error }), null);
});

test('N1tiiE: let the original walk finish and verify its waypoint after the bridge stops waiting', async t => {
  const { bridgeActionObservation, finishPendingWalk } = await import('./expedition-target-reach.mjs');
  const waypoint = { pos: [-12, 82, 41], stopDistance: 1, maxTicks: 400 };
  const timeout = bridgeActionObservation('go_to', { isError: true },
    { error: 'action still running after 25000 ms (is the game paused or frozen?)' });
  const crossing = { inWorld: true, agent: { goTo: true, moveTicksLeft: 0 }, onGround: false,
    position: { x: -13.143, y: 81.468, z: 45.988 } };
  // Same-build control igR4Wk, translated to this meadow's origin.
  const landed = { inWorld: true, agent: { moveTicksLeft: 0 }, onGround: true,
    position: { x: -11.82, y: 82, z: 42.36 } };
  const replay = (...poses) => finishPendingWalk(waypoint, timeout, async () => poses.shift(), async () => {});
  const result = await replay(crossing, landed);
  assert.equal(result.arrived, true);
  assert.deepEqual(result.position, [-11.82, 82, 42.36]);
  for (const change of [{ position: { ...landed.position, z: 42.51 } }, { position: { ...landed.position, y: 81 } },
    { agent: crossing.agent }, { agent: undefined }, { onGround: false }, { agent: { moveTicksLeft: 4 } }]) {
    await assert.rejects(replay({ ...landed, ...change }), { message: timeout.reason });
  }
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  await assert.rejects(finishPendingWalk(waypoint, timeout, async () => crossing,
    async ms => { elapsed += ms; assert.ok(elapsed <= 20_000); }), { message: timeout.reason });
});

test('PFRrUT: a late walk can release over the step before the player touches down', async () => {
  const { bridgeActionObservation, finishPendingWalk } = await import('./expedition-target-reach.mjs');
  const { stepOut } = await import('./expedition-home.mjs');
  const timeout = bridgeActionObservation('go_to', { isError: true }, { error: 'action still running after 6300 ms' });
  const pose = (x, y, onGround, goTo = false) => ({ inWorld: true, health: 20, onGround,
    position: { x, y, z: 0.5 }, agent: { moveTicksLeft: 0, goTo } });
  const landing = [2, 60, 0];
  const volume = { cells: [2, 3, 4, 5, 6, 7].map(x => ({
    x, y: x === 2 || x === 7 ? 59 : 60, z: 0, b: x <= 3 ? 'minecraft:bedrock' : 'minecraft:end_stone',
  })) };
  const late = [pose(2.8744, 61, true, true), pose(2.3569, 60.7664, false)];
  const arrivals = [];
  const calls = [];
  const action = async (name, args) => {
    calls.push(name);
    if (name === 'observe') return pose(2.06, 60, true);
    assert.equal(name, 'go_to');
    assert.deepEqual(args, { pos: landing, stopDistance: 0.3, maxTicks: 26 });
    const result = await finishPendingWalk(args, timeout, async () => late.shift(), async () => {});
    assert.equal(result.arrived, false, 'airborne is not a confirmed arrival');
    return result;
  };
  assert.ok(await stepOut(action, pose(7.5, 60, true), [], landing, 'elevation', new Set(), undefined, undefined, 26,
    { volume, exactTargets: [landing], onDryArrival: at => arrivals.push(at) }));
  assert.deepEqual(calls, ['go_to', 'observe']);
  assert.deepEqual(arrivals, [[2.06, 60, 0.5]]);
});

test('a placement click never repositions the player into the cell it fills (d088fC)', async () => {
  const { retryTargetedAction } = await import('./expedition-target-reach.mjs');
  const support = { pos: [254, 63, 201], face: 'up' };
  const blocked = { status: 'blocked', blockedAt: [254, 64, 200] };
  const moves = [];
  const result = await retryTargetedAction(async (name) => {
    if (name === 'can_reach') return { ...blocked, reposition: [254, 64, 201] };
    if (name === 'observe') return { onGround: true, health: 20 };
    if (name === 'go_to') moves.push(name);
    assert.fail(name);
  }, 'interact_block', support, blocked, { allowPillar: false });
  assert.deepEqual(moves, []);
  assert.deepEqual(result, blocked);
});

test('rjBkP9: reaching the quarry stair clears earlier high landings', async () => {
  const { checkStepArrival } = await import('./expedition-target-reach.mjs');
  const misses = new Map();
  const args = { pos: [-75, 64, -57], stopDistance: 0.3 };
  const step = position => checkStepArrival(misses, args, { arrived: true, position });
  for (const position of [[-74.7, 65, -56.5], [-74.52, 64, -56.35], [-74.76, 65, -56.46], [-74.45, 65, -56.5]]) {
    assert.equal(step(position).arrived, true, String(position));
  }
  assert.equal(step([-74.45, 65, -56.5]).arrived, false);
});

test('slZWjL: a closed door blocking the step to a clear spot is opened before walking on', async () => {
  const { retryTargetedAction } = await import('./expedition-target-reach.mjs');
  const blocked = { status: 'blocked', blockedAt: [-139, 86, 9], reposition: [-139, 85, 10] };
  let open = false;
  let walks = 0;
  const result = await retryTargetedAction(async (name, args) => {
    if (name === 'can_reach') return args.suggest || !open ? blocked : { ok: true };
    if (name === 'observe') return { onGround: true, health: 20, position: { x: -138.5, y: 85, z: 8.7 }, crosshair: { pos: [-139, 85, 9] } };
    if (name === 'go_to') {
      walks++;
      return open ? { arrived: true } : { arrived: false, reason: 'blocked by minecraft:spruce_door at -139,85,9 (feet); break it or go around' };
    }
    if (name === 'interact_block' && args.pos?.[2] === 9) { open = true; return { success: true }; }
    if (name === 'interact_block') return { success: true, clicked: args.pos };
    assert.fail(name);
  }, 'interact_block', { pos: [-140, 85, 10] }, { status: 'blocked', blockedAt: [-139, 86, 9] });
  assert.equal(walks, 2);
  assert.equal(result.success, true);
});

test('oxOArG: an arrival still resting on the higher block walks on until the feet are down', async () => {
  const { stepOffLip } = await import('./expedition-target-reach.mjs');
  const args = { pos: [8, 93, -57], stopDistance: 0.3 };
  const lip = { arrived: true, position: [8.47, 94, -56.24] };
  const moves = [];
  const send = floor => async (name, input) => {
    if (name === 'get_blocks') return { cells: floor ? [{ b: floor }] : [] };
    if (name === 'move') { moves.push(input); return {}; }
    return { onGround: true, position: { x: 8.49, y: 93, z: -56.55 } };
  };
  const wait = async () => {};
  const down = await stepOffLip(send('minecraft:grass_block'), args, lip, wait);
  assert.deepEqual(down.position, [8.49, 93, -56.55]);
  assert.equal(moves.length, 1);
  assert.equal(Math.round(Math.abs(moves[0].yaw)), 173); // north, toward the cell's center
  // No floor under the planned cell, or already at its height: stay where the walk ended.
  assert.equal(await stepOffLip(send(), args, lip, wait), lip);
  const level = { arrived: true, position: [8.47, 93, -56.24] };
  assert.equal(await stepOffLip(send('minecraft:grass_block'), args, level, wait), level);
  assert.equal(moves.length, 1);
  // TdNDLz: a ledge 3 above the target is not nudged; momentum carried the bot into a 22-block chasm.
  const ledge = { arrived: true, position: [-178.51, 22, -137.74] };
  const deep = { pos: [-179, 19, -138], stopDistance: 0.3 };
  assert.equal(await stepOffLip(send('minecraft:stone'), deep, ledge, wait), ledge);
  assert.equal(moves.length, 1);
  // PigJQR: the target is the last block before a cliff (x=34 is void), so no nudge east.
  const rim = { arrived: true, position: [33.27, 107, 5.49] };
  const edge = { pos: [33, 106, 5], stopDistance: 0.3 };
  const cliff = async (name, input) => name === 'get_blocks'
    ? { cells: input.center[0] === 33 ? [{ b: 'minecraft:grass_block' }] : [] } : send('x')(name, input);
  assert.equal(await stepOffLip(cliff, edge, rim, wait), rim);
  assert.equal(moves.length, 1);
});
