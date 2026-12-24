const assert = require('node:assert/strict');
const test = require('node:test');

test('vWELjC swims up over a submerged step while advancing toward the doorway', async () => {
  const { swimPulse } = await import('./expedition-deep-dive.mjs');
  const player = { inWater: true, position: { x: -1.34503, y: 28.0384, z: -0.300000012 } };
  const moves = [];
  const action = (name, args) => { if (name === 'move') moves.push(args); };
  await swimPulse(action, [-2, 29, 0], player);
  await swimPulse(action, [-2, 28, 0], player);
  await swimPulse(action, [-2, 29, 0], player, true);
  assert.deepEqual(moves.map(({ forward, jump }) => [forward, jump]),
    [[true, true], [true, false], [true, false]]);
});

async function strokes(position, { inWater = true, horizontalOnly = false } = {}) {
  const { swimPulse } = await import('./expedition-deep-dive.mjs');
  const moves = [];
  await swimPulse(async (action, args) => {
    if (action === 'move') moves.push(args);
  }, [-2, 29, 0], { position, inWater }, horizontalOnly);
  return moves;
}

test('B1idO5: keep rising while feet are still below the lip', async () => {
  for (const y of [28.67, 28.92]) {
    const [move] = await strokes({ x: -1.51, y, z: -0.30 });
    assert.ok(move.forward && move.jump);
  }
});

test('HH0WTT: keep swimming until inside the target block when entering an air pocket', async () => {
  const { atSwimTarget } = await import('./expedition-deep-dive.mjs');
  const target = [-2, 29, 0];
  const player = { position: { x: -1.60, y: 29, z: -0.12 } };
  assert.ok(atSwimTarget(target, player));
  assert.ok(!atSwimTarget(target, player, { enter: true }));
  player.position.z = -0.01;
  assert.ok(!atSwimTarget(target, player, { enter: true }));
  assert.ok((await strokes(player.position))[0]?.forward);
  player.position.z = 0.38;
  assert.ok(atSwimTarget(target, player, { enter: true }));
  player.position.y = 28;
  assert.ok(!atSwimTarget(target, player, { enter: true }));
});

test('level, descending, horizontal-only and dry approaches keep their height control', async () => {
  const here = { x: -1.21, y: 28, z: -0.60 };
  assert.equal((await strokes({ ...here, y: 29 }))[0].jump, false);
  assert.equal((await strokes({ ...here, y: 30 }))[0].jump, false);
  assert.equal((await strokes(here, { horizontalOnly: true }))[0].jump, false);
  assert.equal((await strokes(here, { inWater: false }))[0].jump, false);
});

test('1xA4Ed: check the original dog at the pier even when the bridge omits the owner flag', async () => {
  const { regroupOnPier } = await import('./expedition-deep-dive.mjs');
  const dry = { position: { x: 0.5, y: 64, z: 0.5 }, onGround: true, inWater: false };
  const original = { uuid: 'diver', health: 12, distance: 3.29 };
  const other = { uuid: 'other', health: 12, distance: 1, tameable: { ownedByPlayer: true } };
  const check = (...entities) => regroupOnPier(async name => {
    if (name === 'observe') return dry;
    assert.equal(name, 'get_entities');
    return { entities };
  }, dry, original.uuid, [0, 64, 0], async () => {});
  assert.equal(await check(original), true);
  assert.equal(await check(other), false);
  assert.equal(await check(other, { ...original, health: 0 }), false);
  assert.equal(await check({ ...original, tameable: { ownedByPlayer: false } }), false);
});

test('sw2aAK: watch Mushroom stay close at the pier instead of ending on a passing stroke', async () => {
  const { regroupOnPier } = await import('./expedition-deep-dive.mjs');
  const dry = { position: { x: 0.5, y: 64, z: 0.5 }, onGround: true, inWater: false };
  const gaps = [3.75, 3.9, 4.3, 3.8, 2.1];
  const watched = [];
  const action = (name, args) => {
    if (name === 'look') return watched.push(args.entityId);
    if (name === 'observe') return dry;
    assert.equal(name, 'get_entities');
    return { entities: [
      { uuid: 'other', id: 8, health: 12, distance: 1 },
      { uuid: 'dog', id: 9, health: 12, distance: gaps.shift() },
    ] };
  };
  const pauses = [];
  assert.ok(await regroupOnPier(action, dry, 'dog', [0, 64, 0], async ms => pauses.push(ms)));
  assert.deepEqual(gaps, []);
  assert.deepEqual(watched, [9, 9, 9, 9]);
  assert.deepEqual(pauses, [1000, 1000, 1000]);
});

test('cIKLSG: meet a stalled Mushroom on the dry part of the pier', async () => {
  const { regroupOnPier } = await import('./expedition-deep-dive.mjs');
  const deck = [-166, 64, -208];
  for (const scenario of ['pier', 'corner', 'water gap', 'threat']) {
    const corner = scenario === 'corner'; // Lu9kF2: he stopped on the bank just beyond the corner.
    const walk = scenario === 'pier' || corner;
    const dog = { uuid: 'original', health: 12, pos: corner ? [-168.49, 64, -213.86] : [-168.51, 64, -212.09] };
    const cells = [];
    for (let x = -169; x <= -166; x++) {
      for (let z = -210; z <= -206; z++) {
        if (scenario === 'water gap' && (z < -208 || x < -166)) continue;
        cells.push({ x, y: 63, z, b: 'minecraft:oak_planks' });
      }
    }
    if (corner) cells.push({ x: -169, y: 63, z: -211, b: 'minecraft:stone' });
    let here = { inWorld: true, onGround: true, health: 20, position: { x: -165.2, y: 64, z: -207.5 },
      threats: scenario === 'threat' ? [{ type: 'minecraft:creeper', distance: 3, lineOfSight: true }] : [] };
    let walks = 0;
    const action = (name, args) => {
      if (name === 'observe') return here;
      if (name === 'get_blocks') return { cells };
      if (name === 'get_inventory') return { slots: [] };
      if (name === 'get_entities') return { entities: [{ ...dog,
        distance: Math.hypot(here.position.x - dog.pos[0], here.position.z - dog.pos[2]) }] };
      assert.equal(name, 'go_to');
      assert.ok(walk);
      const [x, y, z] = args.pos;
      assert.ok(cells.some(b => b.x === x && b.z === z && b.y === y - 1));
      assert.ok(args.stopDistance >= 0.3, "0s35e3: native go_to refuses tighter stops");
      assert.ok(Math.hypot(x - deck[0], z - deck[2]) <= 4.5);
      assert.ok(++walks <= 3);
      here = { ...here, position: { x: x + 0.5, y, z: z + 0.5 } };
      return { arrived: true };
    };
    assert.equal(await regroupOnPier(action, here, dog.uuid, deck, async () => {}), walk);
    assert.equal(walks > 0, walk);
  }
});

test('3BU0js recalls Mushroom from seven blocks away before finishing on dry planks', async () => {
  const { regroupOnPier } = await import('./expedition-deep-dive.mjs');
  const dry = { position: { x: 0.5, y: 64, z: 0.5 }, inWorld: true, onGround: true, inWater: false, health: 20 };
  const cod = { id: 'minecraft:cooked_cod', slot: 7, count: 16 };
  const gaps = [7, 5, 4, 3];
  const selected = [];
  const action = (name, args) => {
    if (name === 'observe') return dry;
    if (name === 'get_inventory') return { slots: [cod] };
    if (name === 'select_slot') {
      selected.push(args.slot);
      return { mainHand: cod };
    }
    if (name === 'get_entities') return { entities: [
      { uuid: 'dog', health: 12, tameable: { ownedByPlayer: true }, distance: gaps.shift() },
    ] };
    assert.fail(name);
  };
  assert.equal(await regroupOnPier(action, dry, 'dog', [0, 64, 0], async () => {}), true);
  assert.deepEqual(selected, [7]);
  assert.deepEqual(gaps, []);
});

test('tP3Cid: swim out of a descending current after passing the intended depth', async () => {
  const { atSwimTarget } = await import('./expedition-deep-dive.mjs');
  const swimmer = (y, x = -3.55) => ({ inWater: true, position: { x, y, z: 2.65 } });
  const exit = [-4, 32, 2];
  const descending = { descending: true };
  assert.ok(atSwimTarget([-4, 62, 2], swimmer(60.05), descending));
  assert.ok(atSwimTarget(exit, swimmer(29.91), descending));
  assert.equal(atSwimTarget(exit, swimmer(34.4), descending), false);
  assert.equal(atSwimTarget(exit, swimmer(29.91, -5), descending), false);
  assert.equal(atSwimTarget(exit, swimmer(29.91)), false, 'work still requires the actual height');
});

async function currentReport(t) {
  const { mkdtemp, writeFile, rm } = require('node:fs/promises');
  const { join } = require('node:path');
  const report = await mkdtemp(join(require('node:os').tmpdir(), 'dive-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  await writeFile(join(report, 'deep-dive-fixture.json'), JSON.stringify({
    profile: 'currents', floor_y: 28, surface_y: 63, up: [16, 28, -2], down: [12, 28, 2],
    chest: [13, 29, -1], probes: [],
  }));
  return report;
}

test('xNJLSN: swim level out of the pull before the next stroke can reach magma', async t => {
  const { runDeepDive } = await import('./expedition-deep-dive.mjs');
  const report = await currentReport(t);
  const player = { inWorld: true, inWater: true, air: 300, position: { x: 12.54, y: 37.57, z: 2.54 } };
  const strokes = [];
  const returning = new Error('turning back');
  await assert.rejects(runDeepDive(async (name, args) => {
    if (name === 'observe') return player;
    strokes.push([name, args]);
    if (name === 'move') throw new Error('first stroke observed');
  }, report, kind => { if (kind === 'Decision') throw returning; }), returning);
  assert.deepEqual(strokes.shift(), ['set_reflexes', { chargeRanged: false }],
    'AzIU2V: keep swimming toward the wreck when an archer comes into view');
  assert.deepEqual(strokes.map(([name]) => name), ['look', 'move']);
  assert.equal(strokes[0][1].pitch, 0);
  const move = strokes[1][1];
  assert.ok(move.forward && move.sprint && !move.jump && !move.sneak);
  assert.ok(move.yaw > -180 && move.yaw < -90, 'head across the column toward the wreck');
});

test('qPi2Mf: rise over the glass around the kelp when swimming to the up column', async t => {
  const { runDeepDive } = await import('./expedition-deep-dive.mjs');
  const report = await currentReport(t);
  const player = { inWorld: true, inWater: true, air: 300, position: { x: 16.58, y: 29.29, z: 1.55 } };
  let returning = false;
  const moved = new Error('observed the first return stroke');
  await assert.rejects(runDeepDive(async (name, args) => {
    if (name === 'set_reflexes') return;
    if (name === 'observe') return player;
    if (!returning) throw new Error('return from an interrupted dive');
    if (name === 'look') return;
    assert.equal(name, 'move');
    assert.ok(args.forward && args.jump, 'swim up and forward to clear the rim');
    throw moved;
  }, report, kind => { if (kind === 'Decision') returning = true; }), moved);
});

test('l8sX4z and YDMIr5 keep swimming from outside the door until the native monitor sees air', async () => {
  const { breatheAtDoor } = await import('./expedition-deep-dive.mjs');
  for (const gap of [0.716, 0.618]) {
    const samples = [gap, 0.28, 0.12];
    const moves = [];
    let waits = 0;
    const observe = () => {
      const dz = samples.shift();
      return { inWater: dz !== 0.12, air: 220, position: { x: 0.5, y: 29, z: 0.5 - dz }, doorPocket: dz === 0.12 };
    };
    assert.ok(await breatheAtDoor((name, args) => {
      if (name === 'move') moves.push(args);
    }, observe, [0, 29, 0], [0, 29, -1], () => waits++));
    assert.equal(moves.length, 1);
    assert.ok(moves[0].forward);
    assert.equal(waits, 1);
    assert.equal(samples.length, 0);
  }
});

test('7WFAnR rises alongside the support and keeps enough air for the return', async () => {
  const { breatheAtDoor } = await import('./expedition-deep-dive.mjs');
  const moves = [];
  const observe = () => ({ inWater: true, air: moves.length ? 50 : 217,
    position: { x: -241.43, y: 26.188, z: -47.85 } });
  assert.equal(await breatheAtDoor((name, args) => {
    if (name === 'move') moves.push(args);
  }, observe, [-242, 29, -48], [-242, 29, -49]), false);
  assert.equal(moves.length, 1);
  assert.ok(moves[0].forward && moves[0].jump && Math.abs(moves[0].yaw) > 135);
});

test('a full air bar in the doorway still needs a real breathable pocket', async () => {
  const { breatheAtDoor } = await import('./expedition-deep-dive.mjs');
  const player = { position: { x: 0.5, y: 29, z: 0.5 }, air: 300, waterBreathing: true };
  const success = () => breatheAtDoor(assert.fail, () => player, [0, 29, 0], [0, 29, -1], () => {});
  assert.equal(await success(), false);
  player.doorPocket = true;
  assert.equal(await success(), true);
});

test('Jrwi8G: finish an interrupted dive block once while healthy and breathing safely', async () => {
  const { mineUnderwater } = await import('./expedition-deep-dive.mjs');
  const pos = [-3, 29, 1];
  const block = 'minecraft:prismarine';
  for (const [change, attempts, mined] of [
    [{}, 2, true], [{ twice: true }, 2, false], [{ waterBreathing: false }, 1, false],
    [{ health: 12 }, 1, false], [{ onGround: false }, 1, false],
    [{ threats: [{ distance: 3 }] }, 1, false], [{ changed: true }, 1, false],
    [{ reason: 'out of reach' }, 1, false],
  ]) {
    let swings = 0;
    const action = async (name, args) => {
      if (name === 'look') return assert.deepEqual(args.at, pos);
      if (name === 'observe') return { crosshair: { pos, block: swings && change.changed ? 'minecraft:stone' : block } };
      assert.equal(name, 'break_block');
      assert.deepEqual(args.pos, pos);
      if (++swings === 1 || change.twice) return { broken: false, block,
        reason: change.reason ?? 'interrupted: took damage from unknown (fall, projectile or effect) (health 19.1)' };
      return { broken: true, block };
    };
    const observe = () => ({ waterBreathing: true, onGround: true, health: 19.06, threats: [{ distance: 8.1 }], ...change });
    assert.equal(await mineUnderwater(action, observe, pos, block), mined);
    assert.equal(swings, attempts);
  }
});

test('99D0g7: re-aim after the swimmer settles on the floor without mining the wrong block', async () => {
  const { mineUnderwater } = await import('./expedition-deep-dive.mjs');
  const pos = [-3, 29, 1];
  for (const block of ['minecraft:prismarine', 'minecraft:sand']) {
    let aims = 0;
    const action = async (name, args) => {
      if (name === 'look') {
        assert.deepEqual(args.at, pos);
        return { pitch: ++aims === 1 ? -4.73 : 45 };
      }
      if (name === 'observe') return { crosshair: aims === 1 ? { type: 'miss' } : { pos, block } };
      assert.equal(name, 'break_block');
      assert.equal(block, 'minecraft:prismarine');
      return { broken: true };
    };
    const observe = () => ({ health: 20, onGround: true, waterBreathing: true, threats: [{ distance: 7.9 }] });
    assert.equal(await mineUnderwater(action, observe, pos, 'minecraft:prismarine'), block === 'minecraft:prismarine');
    assert.equal(aims, 2);
  }
});

test('ZU1le6: return to the pier after evading a creeper instead of waiting across the pool', async () => {
  const { regroupOnPier } = await import('./expedition-deep-dive.mjs');
  const deck = [-6, 64, 0];
  const dry = { inWorld: true, health: 20, onGround: true, position: { x: -5.2, y: 64, z: 1.4 } };
  for (const outcome of ['returned', 'blocked', 'danger']) {
    let player = dry;
    let moves = 0;
    let samples = 0;
    const action = (name, args) => {
      if (name === 'observe') return player;
      if (name === 'get_entities') {
        if (++samples === 2) player = { ...dry, position: { ...dry.position, z: -6.2 },
          threats: outcome === 'danger' ? [{ type: 'minecraft:creeper', distance: 3, lineOfSight: true }] : [] };
        return { entities: [{ uuid: 'dog', health: 12, distance: player === dry ? 3 : 13.69 }] };
      }
      assert.equal(name, 'go_to');
      assert.deepEqual(args.pos, deck);
      assert.equal(++moves, 1);
      if (outcome === 'returned') player = dry;
      return { arrived: true };
    };
    assert.equal(await regroupOnPier(action, dry, 'dog', deck, async () => {}), outcome === 'returned');
    assert.equal(moves, outcome === 'danger' ? 0 : 1);
  }
});

function oppositeBankSwim() {
  const deck = [-6, 64, 0];
  const cells = [];
  for (let x = -9; x <= 2; x++) {
    for (let z = -2; z <= 8; z++) {
      const b = z >= 7 ? 'stone' : x <= -6 && z <= 2 ? 'oak_planks' : 'water';
      cells.push({ x, y: 63, z, b: 'minecraft:' + b });
    }
  }
  const start = { inWorld: true, health: 20, air: 300, inWater: true, position: { x: -3.5, y: 63.5, z: 4.5 } };
  const shore = { ...start, inWater: false, onGround: true, position: { x: -5.5, y: 64, z: 2.5 } };
  return { deck, cells, start, shore };
}

test('vKpCnb: make the final short swim to the pier instead of getting out across the pool', async () => {
  const { swimToPier } = await import('./expedition-deep-dive.mjs');
  const { deck, cells, start, shore } = oppositeBankSwim();
  const moves = [];
  const action = (name, args) => {
    if (name === 'get_blocks') return { cells };
    if (name === 'observe') return shore;
    assert.equal(name, 'move');
    moves.push(args);
  };
  assert.equal(await swimToPier(action, start, deck), true);
  assert.equal(moves.length, 1);
  assert.ok(moves[0].yaw >= 90 && moves[0].yaw <= 180, JSON.stringify(moves));
});

test('wkuw7n: if a hit cuts the walk to the pier short in the water, finish the swim before calling', async () => {
  const { regroupOnPier } = await import('./expedition-deep-dive.mjs');
  const { deck, cells, start, shore } = oppositeBankSwim();
  const dry = { ...shore, position: { x: -3.34, y: 64, z: 7.22 } };
  for (const danger of [false, true]) {
    const swimmer = { ...start, health: 18, threats: danger ? [{ type: 'minecraft:creeper', distance: 2, lineOfSight: true }] : [] };
    let walks = 0;
    let strokes = 0;
    let checks = 0;
    const action = (name, args) => {
      if (name === 'go_to') {
        assert.deepEqual(args.pos, deck);
        walks++;
        return { arrived: false, reason: 'damage' };
      }
      if (name === 'observe') return strokes ? shore : swimmer;
      if (name === 'get_blocks') return { cells };
      if (name === 'move') { strokes++; return; }
      assert.equal(name, 'get_entities');
      assert.equal(strokes, 1);
      checks++;
      return { entities: [{ uuid: 'dog', health: 12, distance: 2 }] };
    };
    assert.equal(await regroupOnPier(action, dry, 'dog', deck, async () => {}), !danger);
    assert.equal(walks, 1);
    assert.equal(strokes, danger ? 0 : 1);
    assert.ok(danger ? checks === 0 : checks >= 2);
  }
});

test('vKpCnb: after an emergency exit, return to the pier before calling the dog over', async () => {
  const { regroupOnPier } = await import('./expedition-deep-dive.mjs');
  const deck = [-6, 64, 0];
  const dry = { inWorld: true, onGround: true, health: 20, position: { x: -3.34, y: 64, z: 7.22 } };
  let back = false;
  const action = (name, args) => {
    if (name === 'go_to') {
      assert.deepEqual(args.pos, deck);
      back = true;
      return { arrived: true };
    }
    assert.ok(back);
    if (name === 'observe') return { ...dry, position: { x: -5.5, y: 64, z: 0.5 } };
    assert.equal(name, 'get_entities');
    return { entities: [{ uuid: 'dog', distance: 2, health: 12 }] };
  };
  assert.equal(await regroupOnPier(action, dry, 'dog', deck, async () => {}), true);
});

test('qzPTPt: skip optional kelp planting when hurt with skeletons and zombies close', async () => {
  const { safeForOptionalDive } = await import('./expedition-deep-dive.mjs');
  assert.equal(safeForOptionalDive({ health: 4.69, threats: [{ distance: 4.8 }] }), false);
  assert.equal(safeForOptionalDive({ health: 20, threats: [{ distance: 7.3 }] }), false);
  assert.equal(safeForOptionalDive({ health: 4.69, threats: [] }), false);
  assert.equal(safeForOptionalDive({ health: 20, threats: [{ distance: 14.9 }] }), true);
});
