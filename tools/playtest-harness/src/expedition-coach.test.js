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

test('advice accepts a goal, reason and only the supplied research ID', async () => {
  const { parseCampaignAdvice } = await import('./expedition-coach.mjs');
  assert.throws(() => parseCampaignAdvice('{"goal":"teleport","reason":"faster"}'), /Invalid campaign advice/);
  assert.throws(() => parseCampaignAdvice('{"goal":"prepare-bed","reason":"missing","command":"give"}'), /Invalid campaign advice/);
  assert.deepEqual(parseCampaignAdvice('{"goal":"search-ruins","reason":"  Lava search   repeated. "}'),
    { goal: 'search-ruins', reason: 'Lava search repeated.' });
  const researched = '{"goal":"gather-food","reason":"Try the nearest dry shore.","researchId":5}';
  assert.throws(() => parseCampaignAdvice(researched, undefined, 4), /Invalid campaign advice/);
  assert.throws(() => parseCampaignAdvice(researched), /Invalid campaign advice/);
  assert.equal(parseCampaignAdvice(researched, undefined, 5).researchId, 5);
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

test('one campaign adviser discards an answer delivered to a different task boundary', async t => {
  const { campaignCoach } = await import('./expedition-coach.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-coach-scope-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const coach = await campaignCoach(report, () => assert.fail('An old task should not be applied'), {
    ask: async () => ({ goal: 'gather-food', reason: 'Food is low.', provider: 'test' }),
  });
  await coach.consider({ scope: 'fleet-jobs', tick: 100, review: 'food is low' });
  await setImmediate();
  assert.equal(await coach.consider({ scope: 'portal-scout', tick: 105 }), undefined);
  const log = (await readFile(join(report, 'campaign-coach-decisions.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(log.map(event => event.event), ['requested', 'outcome']);
  assert.equal(log[1].result, 'expired');
});

test('the Rules opt-out discards pending advice even if the operator resumes before it arrives', async t => {
  const { campaignCoach } = await import('./expedition-coach.mjs');
  const { writeFile, unlink } = require('node:fs/promises');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-coach-rules-only-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const marker = join(report, 'fleet-rules-only');
  let resolve;
  const answer = new Promise(done => { resolve = done; });
  const coach = await campaignCoach(report, () => assert.fail('An answer from before the opt-out must not execute'), {
    ask: () => answer, rulesOnlyMarker: 'fleet-rules-only',
  });
  await coach.consider({ tick: 50, scope: 'portal-scout', review: 'stationary' });
  await writeFile(marker, '');
  assert.equal(await coach.isEnabled(), false);
  await unlink(marker);
  assert.equal(await coach.isEnabled(), true);
  resolve({ goal: 'search-ruins', reason: 'The lava search stalled.' });
  await setImmediate();
  assert.equal(await coach.consider({ tick: 80, scope: 'portal-scout' }), undefined);
  const log = (await readFile(join(report, 'campaign-coach-decisions.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(log.at(-1).result, 'rules-only');
});
