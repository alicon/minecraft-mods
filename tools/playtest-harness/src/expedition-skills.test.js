const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

test('avatar queues a skill, observes its handle and cancels between body actions', async t => {
  const { openSkillMailbox } = await import('./expedition-skills.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-skills-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const events = [];
  const boundary = await openSkillMailbox(report, (action, row) => { if (action === 'avatar_skill') events.push(row); }, {
    async walk(action) {
      await action('observe');
      return action('go_to');
    },
  });
  const root = join(report, 'skill-api');
  const handle = '1234'.repeat(8);
  const status = async () => JSON.parse(await readFile(join(root, 'statuses', handle), 'utf8'));
  await writeFile(join(root, 'requests', handle), JSON.stringify({ at: Date.now(), name: 'walk', args: {} }));
  assert.deepEqual(events, []);
  await boundary(async name => {
    assert.equal(name, 'observe');
    assert.equal((await status()).state, 'running');
    assert.equal(await boundary(() => assert.fail('second driver')), false);
    await writeFile(join(root, 'cancels', handle), 'true');
  });
  assert.equal((await status()).state, 'cancelled');
  assert.deepEqual(events.map(({ state }) => state), ['running', 'cancelled']);
  assert.equal(await boundary(() => assert.fail('duplicate skill')), false);
});

test('the avatar waits for the reserved dugout action to finish (ptqbo4)', async t => {
  const { openSkillMailbox } = await import('./expedition-skills.mjs');
  const { withControllerWheel } = await import('./expedition-wheel.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-skills-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const events = [];
  const boundary = await openSkillMailbox(report, (_, row) => events.push(row));
  const handle = '8f1535d4cd224a53a12addfe72bd6455';
  const column = { x: 37.569267136591606, y: 118, z: -6.50002575274762 };
  const destination = { x: 42, y: 114, z: -10 };
  const steps = [[37, 118, -7], [38, 118, -7], [39, 117, -7], [40, 116, -7], [41, 115, -7],
    [42, 114, -7], [42, 114, -8], [42, 114, -9], [42, 114, -10]];
  const cells = steps.map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:grass_block' }));
  let position = column;
  const action = async (name, args) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 19, position };
    if (name === 'get_blocks') return { cells };
    assert.equal(name, 'go_to');
    const [x, y, z] = args.pos;
    position = { x: x + 0.5, y, z: z + 0.5 };
    return { arrived: true };
  };
  await writeFile(join(report, 'skill-api', 'requests', handle),
    JSON.stringify({ at: Date.now(), name: 'go_to', args: destination }));
  await withControllerWheel('finishing the dugout', async () => {
    const started = await boundary(action);
    assert.deepEqual(position, column, 'Stay on the surveyed shaft for the first cut');
    assert.equal(started, false);
    assert.deepEqual(events, []);
  });
  assert.equal(await boundary(action), true);
  assert.deepEqual(events.at(-1), { handle, name: 'go_to', state: 'succeeded',
    result: { arrived: true, pos: [42, 114, -10] } });
});

test('a successful skill reports its actual result through the controller', async t => {
  const { openSkillMailbox } = await import('./expedition-skills.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-skills-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const events = [];
  const boundary = await openSkillMailbox(report, (_, row) => events.push(row));
  const handle = '4321'.repeat(8);
  await writeFile(join(report, 'skill-api', 'requests', handle),
    JSON.stringify({ at: Date.now(), name: 'go_to', args: { x: 7, y: 62, z: -20 } }));
  const steps = [[5, 62, -20], [5, 62, -19], [7, 62, -19], [7, 62, -20]];
  const cells = [[5, 62, -20], [5, 62, -19], [6, 62, -19], [7, 62, -19], [7, 62, -20]]
    .map(([x, y, z]) => ({ x, y: y - 1, z, b: 'minecraft:stone' }));
  let [x, y, z] = steps.shift();
  assert.equal(await boundary(async (name, args, options) => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, position: { x: x + 0.5, y, z: z + 0.5 } };
    if (name === 'get_blocks') return { cells };
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, steps.shift());
    assert.equal(options.nativeWalkOnly, true);
    [x, y, z] = args.pos;
    return { arrived: true };
  }), true);
  assert.deepEqual(events.at(-1), { handle, name: 'go_to', state: 'succeeded',
    result: { arrived: true, pos: [7, 62, -20] } });
});

test('a mining skill reports the material only when the bridge broke it', async () => {
  const { expeditionSkills } = await import('./expedition-skills.mjs');
  const block = 'minecraft:oak_log';
  const target = { x: 1, y: 64, z: 2 };
  const pos = Object.values(target);
  const bridge = already => async name => {
    if (name === 'can_reach') return { ok: true };
    if (name === 'look') return {};
    if (name === 'observe') return { crosshair: { pos, block } };
    if (name === 'get_inventory') return { slots: [] };
    assert.equal(name, 'break_block');
    return { broken: true, block, already };
  };
  assert.deepEqual(await expeditionSkills.mine_block(bridge(false), target), { broken: true, pos, block });
  assert.deepEqual(await expeditionSkills.mine_block(bridge(true), target), { broken: true, pos });
});

test('the avatar will not walk straight into the ravine toward an old sheep sighting', async () => {
  const { expeditionSkills } = await import('./expedition-skills.mjs');
  // ELVrp2: the supported starting hillside and target had a flooded ravine between them.
  const position = { x: 82.64586876492753, y: 71, z: -112.49989839010767 };
  const cells = [
    { x: 82, y: 70, z: -113, b: 'minecraft:grass_block' },
    { x: 82, y: 70, z: -112, b: 'minecraft:grass_block' },
    { x: 82, y: 70, z: -111, b: 'minecraft:grass_block' },
    { x: 76, y: 45, z: -92, b: 'minecraft:water' },
    { x: 74, y: 71, z: -78, b: 'minecraft:grass_block' },
  ];
  const action = async name => {
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, position };
    if (name === 'get_blocks') return { cells };
    assert.fail(`Issued ${name} without a surveyed route across the ravine`);
  };
  await assert.rejects(expeditionSkills.go_to(action, { x: 74, y: 72, z: -78 }), /No surveyed dry route/);
});

test('the avatar saves its pillar blocks when the top has no dry step off', async () => {
  const { expeditionSkills } = await import('./expedition-skills.mjs');
  // aFLruZ: a three-block rise reached Y91, two blocks above the nearest side ledge.
  const x = -117;
  const z = -19;
  let y = 88;
  const cells = [
    { x: x - 1, y: 88, z, b: 'minecraft:podzol' },
  ];
  const placed = [];
  const action = async (name, args) => {
    if (name === 'observe') {
      return { inWorld: true, onGround: true, health: 20, position: { x: -116.46, y, z: -18.5 } };
    }
    if (name === 'get_blocks') {
      assert.deepEqual(args, { center: [x, 91, z], size: [3, 7, 3], format: 'json' });
      return { origin: [x - 1, 88, z - 1], size: args.size, cells };
    }
    const dirt = { id: 'minecraft:dirt', count: 3, slot: 0 };
    if (name === 'get_inventory') return { slots: [dirt] };
    if (name === 'select_slot') return { selectedSlot: 0, mainHand: dirt };
    assert.equal(name, 'place_block');
    placed.push(args.pos);
    y++;
    return { placed: true };
  };
  await assert.rejects(expeditionSkills.pillar_up(action, { height: 3 }), /No dry step off the pillar/);
  assert.deepEqual(placed, []);

  // Raising the neighboring ledge by one block makes the step down walkable.
  cells.push({ x: x - 1, y: 89, z, b: 'minecraft:dirt' });
  assert.deepEqual(await expeditionSkills.pillar_up(action, { height: 3 }), { top: 91 });
  assert.deepEqual(placed, [[x, 88, z], [x, 89, z], [x, 90, z]]);
});

test('the explicit retreat skill succeeds when the native bridge reaches cover', async () => {
  const { expeditionSkills } = await import('./expedition-skills.mjs');
  const calls = [];
  const states = ['armed', 'retreating', 'arrived', 'idle'];
  const result = await expeditionSkills.flee_to_cover(async (name, args) => {
    calls.push([name, args]);
    return { state: states.shift() };
  }, { x: 1, y: 64, z: 3 });
  assert.equal(result.state, 'arrived');
  assert.deepEqual(calls.at(0), ['cover_retreat', { pos: [1, 64, 3], exposureTicks: 1 }]);
  assert.deepEqual(calls.at(-1), ['cover_retreat', { disarm: true }]);
});

test('o8oEDS discards queued walking directions after reaching a new viewpoint', async t => {
  const { openSkillMailbox } = await import('./expedition-skills.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-skills-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const calls = [];
  const run = await openSkillMailbox(report, () => {}, {
    go_to: async (_, args) => calls.push(args.x),
    eat: async () => calls.push('eat'),
  });
  const arrival = Date.now() - 1000;
  const send = async (name, at, x, observedAt) => {
    const handle = x.toString(16).padStart(32, '0');
    const root = join(report, 'skill-api');
    await writeFile(join(root, 'requests', handle), JSON.stringify({ name, at, observedAt, args: { x, y: 63, z: 34 } }));
    await run(() => assert.fail('unexpected bridge request'), arrival);
    return JSON.parse(await readFile(join(root, 'statuses', handle), 'utf8'));
  };
  const stale = await send('go_to', arrival - 1_888, 151);
  assert.equal(stale.state, 'cancelled');
  assert.match(stale.error, /new position/);
  // 3kjq8I: a 700 ms decision arrived 383 ms after the descent finished.
  assert.equal((await send('go_to', arrival + 383, 15, arrival - 317)).state, 'cancelled');
  assert.equal((await send('eat', arrival - 500, 0)).state, 'succeeded');
  assert.equal((await send('go_to', arrival + 500, 187)).state, 'succeeded');
  assert.deepEqual(calls, ['eat', 187]);
});

test('every registered skill predicts an outcome and a refused walk counts exactly once', async t => {
  const { openSkillMailbox, expeditionSkills, predictions } = await import('./expedition-skills.mjs');
  assert.deepEqual(Object.keys(predictions).sort(), Object.keys(expeditionSkills).sort());
  const report = await mkdtemp(join(tmpdir(), 'mushroom-predict-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const rows = [];
  const run = await openSkillMailbox(report, (action, row) => rows.push({ action, ...row }));
  for (const x of [0, 99]) {
    await writeFile(join(report, 'skill-api', 'requests', String(x).padStart(32, '0')),
      JSON.stringify({ at: Date.now(), name: 'go_to', args: { x, y: 64, z: 0 } }));
    await run(async () => ({ inWorld: true, position: { x: 0, y: 64, z: 0 }, onGround: true, health: 20 }));
  }
  assert.deepEqual(rows.filter(r => r.action === 'prediction_error').map(r => r.mismatch), [false, true]);
  assert.equal(rows.at(-1).state, 'failed');
  assert.equal(predictions.shoot_at[1]({ released: true }), undefined);
  assert.equal(predictions.shoot_at[1]({ hit: false }), false);
});

test('one gate ranks concurrent plans, interrupts at danger and leaves the reflex in charge', async t => {
  const { openSkillMailbox } = await import('./expedition-skills.mjs');
  const report = await mkdtemp(join(tmpdir(), 'skill-gate-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const events = [], calls = [];
  let danger = false;
  const run = await openSkillMailbox(report, (name, row) => events.push([name, row]), {
    async go_to(action) { await action('observe'); await action('move'); },
  });
  const propose = (key, source, urgency, rate) =>
    writeFile(join(report, 'skill-api/requests', key.repeat(32)), JSON.stringify({
      at: Date.now(), name: 'go_to', source, urgency, history: { [source]: rate }, args: {},
    }));
  await propose('a', 'fast', 0.6, 0.1);
  await propose('b', 'slow', 0.6, 0.9);
  const cycle = () => run(async name => { calls.push(name); danger = true; }, 0, () => ({ danger }));
  await cycle();
  assert.deepEqual(calls, ['observe']);
  const decisions = () => events.filter(([name]) => name === 'skill_gate').map(([, row]) => row.winner);
  assert.deepEqual(decisions(), ['slow', 'reflex']);
  assert.equal(events.at(-1)[1].state, 'cancelled');
  await propose('c', 'fast', 1, 1);
  await cycle();
  assert.equal(decisions().at(-1), 'reflex');
  danger = false;
  await propose('d', 'slow', 0.1, 1);
  await cycle();
  assert.equal(decisions().at(-1), 'rules');
  assert.deepEqual(calls, ['observe']);
});
