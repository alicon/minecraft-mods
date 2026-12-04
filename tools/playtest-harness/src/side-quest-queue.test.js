const assert = require('node:assert/strict');
const { test } = require('node:test');

test('workers share a revision budget, then get distinct playable scenarios on demand', async () => {
  const { emptyQueue, claimQuest, finishQuest } = await import('./side-quest-queue.mjs');
  const queue = emptyQueue();
  const options = { revision: 'abc', stages: ['feeding', 'camp-return'], seeds: [14725, 14726] };
  const claims = Array.from({ length: 40 }, () => {
    const quest = claimQuest(queue, options, 0);
    finishQuest(queue, quest.token, 'passed');
    return quest;
  });
  for (const stage of options.stages) {
    assert.equal(claims.filter(quest => quest.stage === stage).length, 5);
  }
  const generated = claims.filter(quest => quest.stage === 'scouted-trail');
  assert.equal(generated.length, 30);
  assert.equal(new Set(generated.map(quest => quest.seed)).size, generated.length);
  assert.equal(new Set(generated.map(quest => JSON.stringify(quest.route))).size, generated.length);
  assert.ok(generated.every(quest => new Set(quest.route.map(segment => segment.kind)).size > 1));
  assert.equal(claimQuest(queue, options, 1).stage, 'scouted-trail');
});

test('failed cases get a bounded reproduction budget and expired claims cannot oversubscribe', async () => {
  const { emptyQueue, claimQuest, finishQuest, CLAIM_MS } = await import('./side-quest-queue.mjs');
  const options = { revision: 'abc', stages: ['quarry-iron'], seeds: [14725] };
  const queue = emptyQueue();
  const first = claimQuest(queue, options, 0);
  for (let index = 0; index < 3; index++) {
    finishQuest(queue, index === 0 ? first.token : claimQuest(queue, options, index).token, 'failed');
  }
  assert.equal(claimQuest(queue, options, 3).stage, 'scouted-trail');

  const abandoned = emptyQueue();
  for (let index = 0; index < 2; index++) {
    finishQuest(abandoned, claimQuest(abandoned, options, 0).token, 'passed');
  }
  const pending = [];
  while (pending.length < 3) {
    const quest = claimQuest(abandoned, options, 0);
    if (quest.stage === options.stages[0]) pending.push(quest);
  }
  const restored = JSON.parse(JSON.stringify(abandoned));
  assert.equal(claimQuest(restored, options, CLAIM_MS + 1).stage, 'scouted-trail');
  assert.equal(finishQuest(restored, pending[0].token, 'passed'), false);
  assert.equal(claimQuest(emptyQueue(), { ...options, revision: 'def' }, 0).stage, 'quarry-iron');
});

test('measured Survival play scales scope across workers without counting failed startup', async () => {
  const { emptyQueue, claimQuest, finishQuest, TARGET_SOLVE_SECONDS } = await import('./side-quest-queue.mjs');
  const queue = emptyQueue();
  const options = { revision: 'hour-scale', stages: [], seeds: [], adaptive: true };
  const attempt = () => claimQuest(queue, options, 0);
  const starter = attempt();
  assert.equal(starter.stage, 'iron');
  assert.equal(starter.target_seconds, TARGET_SOLVE_SECONDS);
  assert.ok(starter.timeout_minutes > 60);
  finishQuest(queue, starter.token, 'failed');
  const nextStarter = attempt();
  assert.equal(nextStarter.stage, 'iron');
  finishQuest(queue, nextStarter.token, 'failed');
  const resolve = (quest, outcome, active_seconds) =>
    finishQuest(queue, quest.token, outcome, { elapsed_seconds: active_seconds + 90, active_seconds });
  let probe = attempt();
  resolve(probe, 'passed', 1900);
  probe = attempt();
  resolve(probe, 'passed', 1800);
  const larger = attempt();
  assert.equal(larger.stage, 'nether');
  assert.equal(larger.avg_solve_seconds, 1850);
  resolve(larger, 'timeout', 4600);
  resolve(attempt(), 'failed', 3100);
  assert.equal(attempt().stage, 'iron');
});

test('round-trip calibration stays at the closer scope when adjacent scopes straddle an hour', async () => {
  const { emptyQueue, claimQuest, finishQuest } = await import('./side-quest-queue.mjs');
  const queue = emptyQueue();
  const options = { revision: 'hour-fit', stages: [], seeds: [], adaptive: true };
  const solve = seconds => {
    const quest = claimQuest(queue, options, 0);
    finishQuest(queue, quest.token, 'passed', { active_seconds: seconds, elapsed_seconds: seconds });
    return quest.stage;
  };
  assert.equal(solve(2300), 'iron');
  assert.equal(solve(2300), 'iron');
  assert.equal(solve(6000), 'nether');
  assert.equal(solve(6100), 'nether');
  assert.equal(solve(2400), 'iron');
  assert.equal(solve(2400), 'iron');
  assert.equal(claimQuest(queue, options, 0).stage, 'iron');
});

test('a pair of available workers keeps one longer probe and varies its natural starting terrain', async () => {
  const { emptyQueue, claimQuest, finishQuest } = await import('./side-quest-queue.mjs');
  const queue = emptyQueue();
  const options = { revision: 'natural-site', stages: [], seeds: [], adaptive: true };
  const claim = () => claimQuest(queue, options, 0);
  let quest = claim();
  finishQuest(queue, quest.token, 'failed', { active_seconds: 90, elapsed_seconds: 90 });
  quest = claim();
  finishQuest(queue, quest.token, 'failed', { active_seconds: 180, elapsed_seconds: 180 });
  const roster = [claim(), claim(), claim()];
  assert.deepEqual(roster.map(q => q.stage), ['stone', 'nether', 'stone']);
  assert.equal(roster[1].origin, 'village');
  assert.deepEqual(new Set(roster.map(q => q.origin)), new Set(['village', 'wilderness']));
});

test('earned native camps seed distinct deeper trips with separate solve timing', async () => {
  const { emptyQueue, claimQuest, finishQuest } = await import('./side-quest-queue.mjs');
  const queue = emptyQueue();
  const camps = [{ id: 'camp-a', seed: '-1234' }, { id: 'camp-b', seed: '5678' }];
  const claim = () => claimQuest(queue, { revision: 'camp-trips', stages: [], seeds: [], adaptive: true, camps }, 0);
  const firstCamp = claim();
  const fresh = claim();
  const secondCamp = claim();
  const otherFresh = claim();
  assert.equal(fresh.stage, 'iron');
  assert.notEqual(otherFresh.origin, 'earned-camp');
  assert.equal(firstCamp.stage, 'nether');
  assert.equal(firstCamp.origin, 'earned-camp');
  assert.equal(firstCamp.source_run, camps[0].id);
  assert.equal(firstCamp.seed, camps[0].seed);
  assert.equal(secondCamp.source_run, camps[1].id);
  assert.equal(secondCamp.seed, camps[1].seed);
  finishQuest(queue, firstCamp.token, 'passed', { active_seconds: 3400, elapsed_seconds: 3900 });
  finishQuest(queue, secondCamp.token, 'passed', { active_seconds: 3500, elapsed_seconds: 4000 });
  assert.equal(claim().avg_solve_seconds, null);
  assert.equal(claim().source_run, undefined);
  assert.equal(queue.campTuning.samples[2].length, 2);
});
