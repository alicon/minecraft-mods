const assert = require('node:assert/strict');
const test = require('node:test');

function owner(gameTime, x, y, z, extra = {}) {
  return { inWorld: true, onGround: true, dimension: 'minecraft:overworld',
    position: { x, y, z }, health: 20, gameTime, ...extra };
}

function dog(distance, pos, extra = {}) {
  return { uuid: 'mushroom', distance, pos, health: 12, sitting: false, sleeping: false, ...extra };
}

async function rig(afterBackStep, cells = [], knownGoals, { dogAt, observedPlayer, ...options } = {}) {
  const { createCompanionTether } = await import('./expedition-companion-tether.mjs');
  let time = 0;
  let player;
  let pet;
  const calls = [];
  const states = [];
  const { beforeTravel, pausePath } = createCompanionTether(async (name, args) => {
    if (name === 'get_entities') {
      const observed = dogAt?.(time, pet) ?? pet;
      return { entities: observed && observed.distance <= args.radius ? [observed] : [] };
    }
    if (name === 'observe') return observedPlayer?.(player) ?? player;
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    calls.push({ name, args, time });
    if (name === 'go_to' && afterBackStep) {
      const [x, y, z] = args.pos;
      player = { ...player, position: { x: x + 0.5, y, z: z + 0.5 } };
      pet = afterBackStep;
    }
  }, async (uuid, at, trail) => {
    calls.push({ name: 'regroup', uuid, at, trail, time });
    return dog(5, at);
  }, (event, { state }) => {
    assert.equal(event, 'companion_tether');
    states.push(state);
  }, { now: () => time, wait: async ms => { time += ms; }, knownGoals, ...options });
  return {
    calls, states,
    async pollPath(nextPlayer, nextDog) {
      player = nextPlayer;
      pet = nextDog;
      return pausePath(player, 'mushroom');
    },
    async sample(nextPlayer, nextDog, destination) {
      player = nextPlayer;
      pet = nextDog;
      return beforeTravel(player, 'mushroom', destination);
    },
  };
}

test('the recorded stronghold drop stops the next outbound walk and retraces the previous step', async () => {
  const lowerDip = [-1801.1, 78, -526.38];
  const trail = [[-1801, 85, -536], [-1800, 85, -536], [-1799, 86, -536]];
  const footing = trail.map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:dirt' }));
  const { sample, calls, states } = await rig(dog(2.5, [-1800.5, 85, -535.5]), footing);
  await sample(owner(275, -1797.47, 86, -535.45), dog(11.85, [-1804.5, 81.33, -527.13]));
  await sample(owner(282, -1798.30, 86, -535.51), dog(11.02, [-1803.26, 81.69, -526.66]));
  const result = await sample(owner(313, -1798.50, 87, -540.31), dog(16.79, lowerDip));

  assert.deepEqual(result, { arrived: false, reason: 'interrupted: regrouped with Mushroom',
    position: [-1798.5, 86, -535.5] });
  assert.deepEqual(calls, [
    { name: 'stop', args: undefined, time: 0 },
    { name: 'go_to', args: { pos: [-1799, 86, -536], stopDistance: 0.4, maxTicks: 30 }, time: 0 },
  ]);
  assert.deepEqual(states, ['hold', 'regrouped']);
});

test('a three-block rim above a close Mushroom still requires a return', async () => {
  const hollow = [0.5, 76, 0.5];
  const footing = [{ x: 0, y: 75, z: 0, b: 'minecraft:stone' },
    { x: 1, y: 78, z: 0, b: 'minecraft:stone' }];
  const { sample, calls, states } = await rig(dog(3.2, hollow), footing);
  await sample(owner(200, 1.5, 79, 0.5), dog(9, hollow));
  await sample(owner(238, 1.5, 79, 0.5), dog(15, hollow));
  assert.deepEqual(calls.map(call => call.name), ['stop', 'go_to', 'regroup']);
  assert.deepEqual(states, ['hold', 'return', 'regrouped']);
});

test('after ten seconds apart on flat ground, call the existing regroup route', async () => {
  const { sample, calls, states } = await rig();
  await sample(owner(200, 0.5, 64, 0.5), dog(9, [-8.5, 64, 0.5]));
  await sample(owner(238, 5.5, 64, 0.5), dog(14, [-8.5, 64, 0.5], { health: 9.9 }));

  assert.deepEqual(calls.map(call => [call.name, call.time]), [['stop', 0], ['go_to', 0], ['regroup', 10_000]]);
  assert.deepEqual(calls.at(-1).at, [-8.5, 64, 0.5]);
  assert.deepEqual(calls.at(-1).trail, [[0, 64, 0], [5, 64, 0]]);
  assert.deepEqual(states, ['hold', 'return', 'regrouped']);
});

test('a stalled dog on the snowy route gets moving-target regroup after two seconds', async () => {
  const { sample, calls, states } = await rig(undefined, [], undefined, { movingFollow: true });
  const around = tick => owner(tick, -1305.5, 74, -1711.5);
  await sample(around(124), dog(7.26, [-1309.91, 72, -1706.09]));
  await sample(around(151), dog(15.41, [-1314.4, 70, -1699.57]));

  assert.deepEqual(calls.map(({ name, time }) => [name, time]), [['stop', 0], ['regroup', 2_000]]);
  assert.deepEqual(states, ['hold', 'return', 'regrouped']);
});

test('ltaf0H holds its heading while Mushroom catches up across level grass', async () => {
  const stance = owner(126, -715.2843, 89, 243.9598);
  const footing = [];
  for (let x = -720; x <= -705; x++) {
    for (let z = 236; z <= 249; z++) footing.push({ x, y: 88, z, b: 'minecraft:grass_block' });
  }
  const waitingDog = dog(11.11, [-704.64, 89, 240.57]);
  const catchUp = [-708.72, 89, 240.5];
  const gap = Math.hypot(catchUp[0] - stance.position.x, catchUp[2] - stance.position.z);
  const { sample, calls, states } = await rig(undefined, footing, undefined, {
    movingFollow: true,
    dogAt: (time, pet) => time < 3_500 ? pet : dog(gap, catchUp),
  });
  await sample(owner(103, -714.36, 89, 240.5), dog(7.26, [-706.93, 89, 239.5]));
  const result = await sample(stance, waitingDog, [-720, 89, 246]);

  assert.deepEqual(calls, [{ name: 'stop', args: undefined, time: 0 }]);
  assert.deepEqual(states, ['hold', 'regrouped']);
  assert.equal(result, undefined);
});

test('a dog that is still closing the gap keeps the ordinary wait budget', async () => {
  const { sample, calls } = await rig(undefined, [], undefined, {
    movingFollow: true,
    dogAt: (time, pet) => dog(pet.distance - time / 2_000, [-(pet.distance - time / 2_000), 64, 0.5]),
  });
  const still = tick => owner(tick, 0, 64, 0.5);
  await sample(still(200), dog(9, [-9, 64, 0.5]));
  await sample(still(238), dog(15, [-15, 64, 0.5]));

  assert.deepEqual(calls.map(({ name, time }) => [name, time]), [['stop', 0], ['regroup', 10_000]]);
});

test('repeated regrouping on the snowy slope prompts one shorter departure from that spot', async () => {
  const { sample, calls } = await rig();
  const dogPosition = [-1314.4, 70, -1699.57];
  await sample(owner(120, -1305.5, 74, -1711.5), dog(9, dogPosition));
  await sample(owner(151, -1301.75, 69, -1699.51), dog(12.69, dogPosition));
  assert.equal(calls.at(-1).name, 'regroup');

  const near = dog(2.8, dogPosition);
  const longWaypoint = [-1302, 69, -1700];
  assert.equal(await sample(owner(180, -1311.6, 70, -1699.5), near, longWaypoint), undefined);
  await sample(owner(217, -1301.75, 69, -1699.51), dog(12.69, dogPosition));
  const together = owner(280, -1311.6, 70, -1699.5);
  assert.equal(await sample(together, near, [-1310, 70, -1697]), undefined);
  // A second route request can arrive before the ordinary sighting timer fires.
  const separated = await sample({ ...together, gameTime: 281 }, near, longWaypoint);
  assert.deepEqual(separated, { arrived: false, reason: 'interrupted: waypoint would leave Mushroom behind',
    position: [-1311.6, 70, -1699.5] });
  assert.equal(await sample({ ...together, gameTime: 289 }, near, [-1303, 69, -1698]), undefined);
  await sample(owner(330, -1301.75, 69, -1699.51), dog(12.69, dogPosition));
  assert.equal(await sample({ ...together, gameTime: 350 }, near, longWaypoint), undefined);
  assert.equal(await sample({ ...together, gameTime: 359 }, dog(0.7, [-1311, 70, -1699.5]),
    [-1308, 70, -1699]), undefined);
  assert.equal(calls.filter(call => call.name === 'regroup').length, 3);
});

test('repeated returns to a dog pacing near the same spot allow a bounded approach', async () => {
  const { sample, states } = await rig(undefined, [], () => [[19, 64, 0]]);
  const here = (tick, x) => owner(tick, x, 64, 0.5);
  const fixedDog = gap => dog(gap, [0.5, 64, 0.5]);
  await sample(here(200, 9.5), fixedDog(9));
  await sample(here(240, 14.5), fixedDog(14));
  await sample(here(260, 9.5), fixedDog(9));
  await sample(here(300, 14.5), fixedDog(14));
  assert.equal(states.filter(state => state === 'hold').length, 2);

  await sample(here(320, 12.5), dog(13, [0.5, 64, -1.5]));
  await sample(here(340, 14.5), fixedDog(14), [19, 64, 0]);
  assert.equal(states.filter(state => state === 'hold').length, 2);

  await sample(here(380, 23.5), fixedDog(23), [26, 64, 0]);
  assert.equal(states.filter(state => state === 'hold').length, 3);

  await sample(here(420, 16.5), dog(12, [4.5, 64, 0.5]), [19, 64, 0]);
  assert.equal(states.filter(state => state === 'hold').length, 4);
});

test('a narrowing gap, explicit stay, and an unsafe place to stop leave travel alone', async () => {
  for (const next of [
    { gap: 12.9 },
    { gap: 17, pet: { sitting: true } },
    { gap: 17, pet: { sleeping: true } },
    { gap: 17, player: { threats: [{ distance: 3 }] } },
    { gap: 17, player: { dimension: 'minecraft:the_nether' } },
  ]) {
    const { sample, calls } = await rig();
    await sample(owner(200, 5.5, 64, 0.5), dog(14, [-8.5, 64, 0.5]));
    await sample(owner(220, 6.5, 64, 0.5, next.player), dog(next.gap, [-8.5, 64, 0.5], next.pet));
    assert.deepEqual(calls, []);
  }
});


test('hold before a long next waypoint would widen an already near-limit gap', async () => {
  const { sample, calls } = await rig();
  const stable = dog(11.02, [-1803.26, 81.69, -526.66]);
  const player = owner(282, -1798.30, 86, -535.51);
  await sample(player, stable, [-1798, 86, -535]);
  assert.deepEqual(calls, []);

  await sample({ ...player, gameTime: 288 }, stable, [-1799, 87, -541]);
  assert.deepEqual(calls.map(call => call.name), ['stop', 'regroup']);
});

test('OV9DJ9 keeps swimming when the last dry observation predates pond entry', async () => {
  const dry = owner(314, 15.9329, 85, 0.4999);
  const wet = owner(346, 21.0172, 84.0455, 0.4999, { onGround: false, inWater: true });
  const mushroom = dog(11.72, [9.57, 85, 3.5]);
  const { sample, calls, states } = await rig(undefined, [], undefined, { observedPlayer: () => wet });

  assert.equal(await sample(dry, mushroom, [28, 85, 0]), undefined);
  assert.deepEqual(calls, []);
  assert.deepEqual(states, []);
});


test('path polling flags separation and recovery waits until the mover releases control', async () => {
  const { sample, pollPath, calls } = await rig();
  const position = [-8.5, 64, 0.5];
  assert.equal(await pollPath(owner(200, 0.5, 64, 0.5), dog(9, position)), false);
  const stopped = owner(238, 5.5, 64, 0.5);
  assert.equal(await pollPath(stopped, dog(14, position)), true);
  assert.deepEqual(calls, []);

  await sample(stopped, dog(14, position));
  assert.deepEqual(calls.map(call => call.name), ['stop', 'go_to', 'regroup']);
});

test('LAP25S: walk back from the bank supporting Mushroom’s paws, even when his center is over air', async () => {
  const { hasCompanionWalkRoute } = await import('./expedition-companion-tether.mjs');
  const player = { onGround: true, position: { x: 228.5, y: 65, z: 245.5 } };
  const cells = [228, 229, 230, 231].map(x => ({ x, y: 64, z: 245, b: 'minecraft:grass_block' }));
  const route = (z, y = 65) => hasCompanionWalkRoute(
    async () => ({ cells, stats: { unloadedChunks: 0 } }), player, { pos: [231.13, y, z] });
  assert.equal(await route(244.8), true);
  assert.equal(await route(244.78), false, 'the paws miss the edge');
  assert.equal(await route(244.8, 64.8), false, 'still jumping beside the edge');
  cells.splice(1, 1);
  assert.equal(await route(244.8), false, 'the path across the bank must still connect');
});

test('Mushroom standing on a slab still has a walk route to the owner one step down', async () => {
  const { hasCompanionWalkRoute, standingTile } = await import('./expedition-companion-tether.mjs');
  assert.deepEqual(standingTile([3.5, 16.5, 0.5]), [3, 17, 0]);
  assert.deepEqual(standingTile([3.5, 17, 0.5]), [3, 17, 0]);
  // A stone floor at y 15 with a bottom slab at 3,16,0; Mushroom stands on the slab, the owner on the floor.
  const cells = [];
  for (let x = -2; x <= 8; x++) for (let z = -3; z <= 3; z++) for (let y = 13; y <= 20; y++) {
    const b = y <= 15 ? 'minecraft:stone_bricks' : x === 3 && z === 0 && y === 16 ? 'minecraft:smooth_stone_slab' : 'minecraft:cave_air';
    cells.push({ x, y, z, b });
  }
  const survey = { cells, stats: { unloadedChunks: 0 } };
  const player = { onGround: true, inWater: false, position: { x: 0.5, y: 16, z: 0.5 } };
  assert.equal(await hasCompanionWalkRoute(async () => survey, player, { pos: [3.5, 16.5, 0.5] }), true);
});

test('with mobs close, a step away from a far Mushroom turns into going back to him', async () => {
  const { sample, calls, states } = await rig();
  const mobs = { threats: [{ distance: 5 }] };
  await sample(owner(200, 0.5, 64, 18.5, mobs), dog(18, [0.5, 64, 0.5]), [7, 64, 18]);
  assert.deepEqual(calls.map(call => call.name), ['stop', 'regroup']);
  assert.deepEqual(states, ['hold', 'return', 'regrouped']);

  const toward = await rig();
  await toward.sample(owner(200, 0.5, 64, 18.5, mobs), dog(18, [0.5, 64, 0.5]), [0, 64, 12]);
  assert.deepEqual(toward.calls, []);
});

test('GFHB1M: keep sight of the original dog beyond the local terrain scan', async () => {
  const pet = dog(36.99, [-70.54, 64, -209.59]);
  const outward = [-105, 65, -187];
  for (const distance of [8.4, 2.4]) {
    const player = owner(32980, -99.37, 66, -186.5, { threats: [{ distance, type: 'minecraft:spider' }] });
    const away = await rig();
    await away.sample(player, pet, outward);
    assert.deepEqual(away.calls.map(c => c.name), ['stop', 'regroup']);
    assert.equal(away.calls[1].time, 0);
    assert.deepEqual(away.calls[1].at, pet.pos);
    const back = await rig();
    await back.sample(player, pet, [-92, 66, -190]);
    assert.deepEqual(back.calls, []);
  }
});

test('a distant reunion takes real route steps and cancels the stale outbound waypoint', async () => {
  const { createCompanionTether } = await import('./expedition-companion-tether.mjs');
  const { regroupExpeditionCompanion } = await import('./expedition-home.mjs');
  let x = 37.5;
  const start = () => owner(32980, x, 64, 0.5, { timeOfDay: 18000, food: 20, threats: [] });
  const walk = [];
  const action = async (name, args) => {
    if (name === 'observe') return start();
    if (name === 'stop') return;
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_entities') {
      const pet = dog(x - .5, [.5, 64, .5]);
      return { entities: args.type === 'mushroom_yorkie:mushroom_yorkie' && args.radius >= pet.distance ? [pet] : [] };
    }
    if (name === 'get_blocks') {
      const cells = Array.from({ length: 39 }, (_, x) => ({ x, y: 63, z: 0, b: 'minecraft:stone' }))
        .filter(cell => Math.abs(cell.x - args.center[0]) <= Math.floor(args.size[0] / 2));
      return { cells, stats: { unloadedChunks: 0 } };
    }
    if (name === 'go_to') {
      assert.ok(args.pos[0] + .5 < x);
      x = args.pos[0] + .5;
      walk.push(x);
      return { arrived: true, position: [x, 64, .5] };
    }
    assert.fail(name);
  };
  const tether = createCompanionTether(action,
    (uuid, at, trail) => regroupExpeditionCompanion(action, uuid, at, trail, { confirmWalkable: true }),
    () => {});
  const result = await tether.beforeTravel(start(), 'mushroom', [44, 64, 0]);
  assert.ok(walk.length > 1 && x - .5 <= 6);
  assert.equal(result.reason, 'interrupted: regrouped with Mushroom');
});
