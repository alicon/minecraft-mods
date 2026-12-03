const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { setImmediate } = require('node:timers/promises');

test('a live campaign keeps playing while the adviser considers a new objective', async t => {
  const { campaignCoach, parseCampaignAdvice } = await import('./expedition-coach.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-coach-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  let answer;
  const pending = new Promise(resolve => { answer = resolve; });
  const messages = [];
  const adviser = await campaignCoach(report, (kind, text) => messages.push({ kind, text }), {
    ask: (_, __, observed) => {
      assert.equal(observed.review, 'portal scout departure');
      return pending;
    },
  });
  assert.ok(adviser.shouldConsider(100, 'portal scout departure'));
  assert.equal(await adviser.consider({ tick: 100, review: 'portal scout departure' }), undefined);
  assert.equal(adviser.shouldConsider(140, 'repeated scouting detours'), false);
  answer({ ...parseCampaignAdvice('{"goal":"prepare-bed","reason":"The scout has no bed."}'), provider: 'test' });
  await setImmediate();
  assert.ok(adviser.ready);
  const selected = await adviser.consider({ tick: 160, review: '' });
  assert.equal(selected.goal, 'prepare-bed');
  assert.equal(adviser.ready, false);
  await adviser.outcome(selected, 'bed-packed', { from: [1, 64, 2] });
  assert.equal(messages.length, 1);
  const events = (await readFile(join(report, 'campaign-coach-decisions.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.map(entry => entry.event), ['requested', 'selected', 'outcome']);
  assert.ok(events.every(entry => entry.id === selected.id));
});

test('advice accepts a goal and reason only', async () => {
  const { parseCampaignAdvice } = await import('./expedition-coach.mjs');
  assert.throws(() => parseCampaignAdvice('{"goal":"teleport","reason":"faster"}'), /Invalid campaign advice/);
  assert.throws(() => parseCampaignAdvice('{"goal":"prepare-bed","reason":"missing","command":"give"}'), /Invalid campaign advice/);
  assert.deepEqual(parseCampaignAdvice('{"goal":"search-ruins","reason":"  Lava search   repeated. "}'),
    { goal: 'search-ruins', reason: 'Lava search repeated.' });
});
