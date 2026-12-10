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
  const boundary = await openSkillMailbox(report, (_, row) => events.push(row), {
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
