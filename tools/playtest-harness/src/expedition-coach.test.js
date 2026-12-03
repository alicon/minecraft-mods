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

test('the persistent supervisor can request a fourth review while the portal trial stays bounded', async t => {
  const { campaignCoach } = await import('./expedition-coach.mjs');
  const { writeFile } = require('node:fs/promises');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-coach-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const history = ['a', 'b', 'c'].map(id => JSON.stringify({ event: 'requested', id })).join('\n') + '\n';
  await writeFile(join(report, 'campaign-coach-decisions.jsonl'), history);
  let requests = 0;
  const ask = async () => {
    requests++;
    return { goal: 'continue', reason: 'The route is clear.', provider: 'test' };
  };
  const portal = await campaignCoach(report, () => {}, { ask });
  assert.equal(portal.shouldConsider(3000, 'different terrain'), false);
  const persistent = await campaignCoach(report, () => {}, { ask, reviewLimit: Infinity });
  assert.equal(persistent.shouldConsider(3000, 'different terrain'), true);
  await persistent.consider({ tick: 3000, review: 'different terrain' });
  await setImmediate();
  assert.equal(requests, 1);
  await persistent.consider({ tick: 3010, review: '' });
  assert.equal(persistent.shouldConsider(3100, 'another blocked step'), false);
});
