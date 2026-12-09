const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

test('reattaching the controller cannot refill its Jev request budget', async t => {
  const { expeditionPolicy } = await import('./expedition-policy.mjs');
  const report = await mkdtemp(join(tmpdir(), 'expedition-budget.'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const existingKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'local-test-key';
  t.after(() => {
    if (existingKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = existingKey;
  });
  const request = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({
      answers: { next: { type: 'choice', choice: 'b' } },
      usage: { input_tokens: 50, cost: 0.0000021 },
    }),
  }));
  const budget = { scout_for_wool: 1, prepare_gear: 0, leave_quarry: 0 };
  await writeFile(join(report, 'jev-budget.json'), JSON.stringify(budget));
  const coaching = join(report, 'coach.txt');
  const player = { gameTime: 100, position: { x: 0, y: 3, z: 0 } };
  const routes = [{ pos: [1, 3, 0] }, { pos: [0, 3, 1] }];

  const reports = [];
  const initial = await expeditionPolicy('jev', coaching, (kind, message) => reports.push({ kind, message }));
  assert.equal(await initial.chooseRoute(player, routes), routes[1]);
  assert.deepEqual(reports, [{ kind: 'Decision', message: 'Jev selected the next action. Take route b toward fresh terrain.' }]);
  const reattached = await expeditionPolicy('jev', coaching);
  assert.equal(await reattached.chooseRoute({ ...player, gameTime: 200 }, routes), routes[0]);
  assert.equal(request.mock.callCount(), 1);
});

test('Jev can choose a timber-scout route without increasing the shared scouting budget', async t => {
  const { expeditionPolicy } = await import('./expedition-policy.mjs');
  const report = await mkdtemp(join(tmpdir(), 'expedition-timber-budget.'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const key = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'local-test-key';
  t.after(() => {
    if (key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = key;
  });
  const request = t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const input = JSON.parse(body);
    assert.match(input.state.goal, /wood|timber/i);
    assert.match(input.questions.next.instructions, /downhill|lower ground/i);
    assert.doesNotMatch(input.questions.next.instructions, /sheep|wool/i);
    return { ok: true, json: async () => ({ answers: { next: { type: 'choice', choice: 'b' } } }) };
  });
  await writeFile(join(report, 'jev-budget.json'), JSON.stringify({ scout_for_wool: 1 }));
  const policy = await expeditionPolicy('jev', join(report, 'coach.txt'));
  const player = { gameTime: 100, position: { x: 0, y: 100, z: 0 } };
  const routes = [{ pos: [1, 100, 0] }, { pos: [0, 96, 1] }];
  assert.equal(await policy.chooseTimberRoute(player, routes), routes[1]);
  assert.equal(await policy.chooseRoute({ ...player, gameTime: 200 }, routes), routes[0]);
  assert.equal(request.mock.callCount(), 1);
});

test('Jev can choose an inland portal-scouting route from its portal_scout budget', async t => {
  const { expeditionPolicy } = await import('./expedition-policy.mjs');
  const report = await mkdtemp(join(tmpdir(), 'expedition-portal-budget.'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const key = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'local-test-key';
  t.after(() => {
    if (key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = key;
  });
  const request = t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const input = JSON.parse(body);
    assert.equal(input.state.goal.includes('Nether portal'), true);
    assert.match(input.questions.next.instructions, /dry|inland|water/i);
    return { ok: true, json: async () => ({ answers: { next: { type: 'choice', choice: 'b' } } }) };
  });
  await writeFile(join(report, 'jev-budget.json'), JSON.stringify({ portal_scout: 1 }));
  const policy = await expeditionPolicy('jev', join(report, 'coach.txt'));
  const player = { gameTime: 100, position: { x: 14, y: 76, z: 166 } };
  const routes = [{ pos: [14, 72, 156], revisits: 0, surface: 'minecraft:grass_block' },
    { pos: [14, 78, 176], revisits: 0, surface: 'minecraft:grass_block' }];
  assert.equal(await policy.choosePortalScoutRoute(player, routes), routes[1]);
  assert.equal(await policy.choosePortalScoutRoute({ ...player, gameTime: 200 }, routes), routes[0]);
  assert.equal(request.mock.callCount(), 1);
});

test('Jev stops asking once the shared OpenRouter spend reaches the cap', async t => {
  const { expeditionPolicy, jevSpent } = await import('./expedition-policy.mjs');
  const report = await mkdtemp(join(tmpdir(), 'expedition-spend.'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const saved = { key: process.env.OPENROUTER_API_KEY, file: process.env.MUSHROOM_JEV_SPEND_FILE, cap: process.env.MUSHROOM_JEV_SPEND_CAP_USD };
  process.env.OPENROUTER_API_KEY = 'local-test-key';
  process.env.MUSHROOM_JEV_SPEND_FILE = join(report, 'spend.json');
  process.env.MUSHROOM_JEV_SPEND_CAP_USD = '0.01';
  t.after(() => {
    for (const [name, value] of [['OPENROUTER_API_KEY', saved.key], ['MUSHROOM_JEV_SPEND_FILE', saved.file],
      ['MUSHROOM_JEV_SPEND_CAP_USD', saved.cap]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const request = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ answers: { next: { type: 'choice', choice: 'b' } }, usage: { input_tokens: 50, cost: 0.006 } }),
  }));
  const policy = await expeditionPolicy('jev', join(report, 'coach.txt'));
  const routes = [{ pos: [1, 3, 0] }, { pos: [0, 3, 1] }];
  const player = gameTime => ({ gameTime, position: { x: 0, y: 3, z: 0 } });
  assert.equal(await policy.chooseRoute(player(100), routes), routes[1]);
  assert.equal(await policy.chooseRoute(player(200), routes), routes[1]);
  assert.ok(Math.abs(await jevSpent() - 0.012) < 1e-9);
  assert.equal(await policy.chooseRoute(player(300), routes), routes[0]);
  assert.equal(request.mock.callCount(), 2);
});
