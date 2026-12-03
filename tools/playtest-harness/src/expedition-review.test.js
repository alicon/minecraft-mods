const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

const pose = { inWorld: true, gameTime: 200, dimension: 'minecraft:overworld',
  position: { x: 12.5, y: 68, z: 20.5 }, health: 10, food: 6, saturation: 0 };

test('the independent review sees carried food and a known bed after a setback', async () => {
  const { reviewObservation } = await import('./expedition-review.mjs');
  const rows = [{ action: 'observe', observation: pose }, {
    action: 'get_inventory', observation: { slots: [{ id: 'minecraft:golden_carrot', count: 24, slot: 3 }] },
  }, { action: 'go_to', observation: { arrived: false, reason: 'blocked' } }];
  const home = { bed: [-16, 79, 220] };
  const observation = reviewObservation(rows, false, home);
  assert.equal(observation.review, 'health or hunger is becoming a liability');
  assert.deepEqual(observation.inventory, [{ id: 'minecraft:golden_carrot', count: 24 }]);
  assert.deepEqual(observation.home, home);
  assert.equal(observation.recentMoves[0].reason, 'blocked');
  const nether = { ...rows[0], observation: { ...pose, dimension: 'minecraft:the_nether' } };
  assert.equal(reviewObservation([nether], true).review, 'new death and regrouping');
});

test('drivers ignore expired advice and advice from a previous dimension', async t => {
  const { readExpeditionAdvice } = await import('./expedition-review.mjs');
  const report = await mkdtemp(join(tmpdir(), 'mushroom-review-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const advice = { id: 'first', goal: 'return-home', dimension: 'minecraft:overworld', validUntil: 225 };
  await writeFile(join(report, 'expedition-review.json'), JSON.stringify(advice));
  assert.deepEqual(await readExpeditionAdvice(report, pose), advice);
  assert.equal(await readExpeditionAdvice(report, { ...pose, gameTime: 226 }), null);
  assert.equal(await readExpeditionAdvice(report, { ...pose, dimension: 'minecraft:the_nether' }), null);
  assert.equal(await readExpeditionAdvice(report, pose, 'first'), null);
});

test('progress review catches repeated travel in a small area while allowing recovery', async () => {
  const { reviewProgress } = await import('./expedition-review.mjs');
  const trajectory = Array.from({ length: 9 }, (_, index) => ({
    ...pose, tick: 100 + 80 * index, position: { x: 51 + (index % 3), y: 80, z: 246 + (index % 2) },
  }));
  assert.match(reviewProgress(trajectory, 100), /same small area/);
  assert.equal(reviewProgress(trajectory.map((row, index) => ({ ...row, health: 10 + index })), 100), null);
  assert.equal(reviewProgress(trajectory.map((row, index) => ({ ...row, position: { ...row.position, x: 9 * index } })), 100), null);
  assert.equal(reviewProgress(trajectory, 640), null);
});

test('follow-up measures progress toward home instead of movement activity', async () => {
  const { measureReview } = await import('./expedition-review.mjs');
  const advice = { goal: 'return-home' };
  const start = { tick: 200, dimension: 'minecraft:overworld', position: { x: 0.5, y: 74, z: 0.5 } };
  const home = { bed: [50, 81, 0] };
  const observation = { ...start, tick: 900, position: { x: -12.5, y: 78, z: 5.5 } };
  assert.equal(measureReview(advice, start, { ...observation, tick: 300 }, home), null);
  assert.equal(measureReview(advice, start, observation, home).result, 'no-progress');
  const closer = { ...observation, position: { x: 27.5, y: 78, z: 5.5 } };
  assert.equal(measureReview(advice, start, closer, home).result, 'made-progress');
  const arrived = { ...observation, position: { x: 49.5, y: 81, z: 0.5 },
    bed: { position: home.bed, dimension: start.dimension, usable: true } };
  assert.equal(measureReview(advice, start, arrived, home).result, 'reached-home');
});

test('steady health and a return to bed give no credit for an unresolved food goal', async () => {
  const { measureReview } = await import('./expedition-review.mjs');
  const before = { ...pose, tick: 200, health: 18, food: 4 };
  const after = { ...before, tick: 900 };
  assert.equal(measureReview({ goal: 'stabilize' }, before, after).result, 'no-progress');
  assert.equal(measureReview({ goal: 'gather-food' }, before, after), null);
  assert.equal(measureReview({ goal: 'gather-food' }, before, { ...after, tick: 1_500 }).result, 'no-progress');
  assert.equal(measureReview({ goal: 'gather-food' }, before, { ...after, food: 6 }).result, 'made-progress');
});

test('the watchdog cannot count returning to the bed as alternate scouting', async () => {
  const { measureReview, reviewObservation } = await import('./expedition-review.mjs');
  const home = { bed: [-16, 79, 220] };
  const atBed = { ...pose, gameTime: 1000, position: { x: -15.5, y: 79, z: 220.5 } };
  const before = { tick: 200, dimension: atBed.dimension, position: pose.position };
  const rows = [{ action: 'observe', observation: atBed }];
  const withoutBedEvidence = reviewObservation(rows, false, home);
  assert.equal(withoutBedEvidence.bed, undefined);
  assert.notEqual(measureReview({ goal: 'return-home' }, before, withoutBedEvidence, home).result, 'reached-home');
  assert.equal(measureReview({ goal: 'scout-alternate' }, before, withoutBedEvidence, home).result, 'no-progress');
  rows.push({ action: 'get_blocks', observation: { cells: [{ x: -16, y: 79, z: 220, b: 'minecraft:red_bed' }] } });
  const view = reviewObservation(rows, false, home);
  assert.equal(measureReview({ goal: 'return-home' }, before, view, home).result, 'reached-home');
});
