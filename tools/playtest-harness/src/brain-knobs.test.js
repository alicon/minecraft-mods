const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test('brain knobs keep defaults, take valid choices and drop bad ones', async () => {
  const { brainKnobs, jevAsksAt, BRAIN_DEFAULTS } = await import('./brain-knobs.mjs');
  assert.deepEqual(brainKnobs(undefined), BRAIN_DEFAULTS);
  assert.deepEqual(brainKnobs('not json'), BRAIN_DEFAULTS);
  const knobs = brainKnobs(JSON.stringify({ jevQuota: 2, coach: 'yes', jevStages: ['portal_scout'], mystery: 1 }));
  assert.equal(knobs.jevQuota, 2);
  assert.equal(knobs.coach, true);
  assert.equal(knobs.mystery, undefined);
  assert.ok(jevAsksAt(knobs, 'portal_scout'));
  assert.ok(!jevAsksAt(knobs, 'prepare_gear'));
  assert.ok(!jevAsksAt({ jevStages: 'none' }, 'portal_scout'));
});

test('Jev follows the knobs: skipped stages and a scaled quota never reach OpenRouter', async () => {
  const { expeditionPolicy } = await import('./expedition-policy.mjs');
  const { brainKnobs } = await import('./brain-knobs.mjs');
  const folder = await mkdtemp(join(tmpdir(), 'brain-knobs-'));
  const coaching = join(folder, 'coaching.txt');
  await writeFile(coaching, '');
  const saved = { key: process.env.OPENROUTER_API_KEY, spend: process.env.MUSHROOM_JEV_SPEND_FILE, fetch: globalThis.fetch };
  process.env.OPENROUTER_API_KEY = 'test';
  process.env.MUSHROOM_JEV_SPEND_FILE = join(folder, 'spend.json');
  const asked = [];
  globalThis.fetch = async (_url, request) => {
    asked.push(JSON.parse(request.body));
    return { ok: true, json: async () => ({ model: 'm', answers: { next: { type: 'choice', choice: 'quarry' } }, usage: {} }) };
  };
  try {
    const knobs = brainKnobs(JSON.stringify({ jevStages: ['prepare_gear'], jevQuota: 0.125, jevModel: 'typesafe/jev-x' }));
    const policy = await expeditionPolicy('jev', coaching, undefined, knobs);
    const player = { gameTime: 0, timeOfDay: 0, position: { x: 0, y: 64, z: 0 } };
    assert.equal(await policy.chooseEscape(player, {}, { up: 'a', back: 'b' }, 'up'), 'up');
    assert.equal(asked.length, 0);
    assert.equal(await policy.chooseWork(player, { material: 'iron' }, 'scout'), 'quarry');
    player.gameTime = 1000;
    assert.equal(await policy.chooseWork(player, { material: 'iron' }, 'scout'), 'quarry');
    player.gameTime = 2000;
    assert.equal(await policy.chooseWork(player, { material: 'iron' }, 'scout'), 'scout'); // 16 * 0.125 = 2 asks
    assert.equal(asked.length, 2);
    assert.equal(asked[0].model, 'typesafe/jev-x');
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.key === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = saved.key;
    if (saved.spend === undefined) delete process.env.MUSHROOM_JEV_SPEND_FILE; else process.env.MUSHROOM_JEV_SPEND_FILE = saved.spend;
  }
});

test('the chosen knobs are written beside the trial for the watcher', async () => {
  const { recordBrainKnobs, brainKnobs } = await import('./brain-knobs.mjs');
  const folder = await mkdtemp(join(tmpdir(), 'brain-knobs-'));
  await recordBrainKnobs(folder, brainKnobs('{"watcherDrive": false}'));
  assert.equal(JSON.parse(await readFile(join(folder, 'brain-knobs.json'), 'utf8')).watcherDrive, false);
});
