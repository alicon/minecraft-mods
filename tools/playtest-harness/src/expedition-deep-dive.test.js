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
  const dry = { onGround: true, inWater: false };
  const original = { uuid: 'diver', health: 12, distance: 3.29 };
  const other = { uuid: 'other', health: 12, distance: 1, tameable: { ownedByPlayer: true } };
  const check = (...entities) => regroupOnPier(async name => {
    assert.equal(name, 'get_entities');
    return { entities };
  }, dry, original.uuid);
  assert.equal(await check(original), true);
  assert.equal(await check(other), false);
  assert.equal(await check(other, { ...original, health: 0 }), false);
  assert.equal(await check({ ...original, tameable: { ownedByPlayer: false } }), false);
});

test('3BU0js recalls Mushroom from seven blocks away before finishing on dry planks', async () => {
  const { regroupOnPier } = await import('./expedition-deep-dive.mjs');
  const dry = { inWorld: true, onGround: true, inWater: false, health: 20 };
  const cod = { id: 'minecraft:cooked_cod', slot: 7, count: 16 };
  const gaps = [7, 5, 4];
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
  assert.equal(await regroupOnPier(action, dry, 'dog', async () => {}), true);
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
    if (name === 'observe') return player;
    if (!returning) throw new Error('return from an interrupted dive');
    if (name === 'look') return;
    assert.equal(name, 'move');
    assert.ok(args.forward && args.jump, 'swim up and forward to clear the rim');
    throw moved;
  }, report, kind => { if (kind === 'Decision') returning = true; }), moved);
});
