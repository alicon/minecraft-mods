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
  assert.equal(await boundary(async (name, args) => {
    assert.equal(name, 'go_to');
    assert.deepEqual(args.pos, [7, 62, -20]);
    return { arrived: true };
  }), true);
  assert.deepEqual(events.at(-1), { handle, name: 'go_to', state: 'succeeded',
    result: { arrived: true, pos: [7, 62, -20] } });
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
