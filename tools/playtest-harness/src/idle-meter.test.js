const assert = require('node:assert/strict');
const test = require('node:test');

const pose = (t, x = 0, yaw = 0, extra = {}) => ({ gameTime: t, position: { x, y: 64, z: 0 }, yaw, pitch: 0, ...extra });

test('standing still past the grace costs points; moving or looking around does not', async () => {
  const { createIdleMeter } = await import('./idle-meter.mjs');
  const still = createIdleMeter();
  for (let t = 0; t <= 200; t += 20) still.see(pose(t));
  assert.equal(still.idleSeconds, 7); // 10 s still, 3 s free
  assert.equal(still.penalty(), 7);
  const busy = createIdleMeter();
  for (let t = 0; t <= 200; t += 20) busy.see(pose(t, t / 10));
  assert.equal(busy.penalty(), 0);
  const looking = createIdleMeter();
  for (let t = 0; t <= 200; t += 20) looking.see(pose(t, 0, t));
  assert.equal(looking.penalty(), 0);
});

test('sleeping is exempt and the penalty is capped', async () => {
  const { createIdleMeter, sleepingExempt, IDLE_PENALTY_CAP } = await import('./idle-meter.mjs');
  const asleep = createIdleMeter({ exempt: sleepingExempt });
  for (let t = 0; t <= 2000; t += 20) asleep.see(pose(t, 0, 0, { sleeping: true }));
  assert.equal(asleep.penalty(), 0);
  const statue = createIdleMeter();
  for (let t = 0; t <= 4000; t += 20) statue.see(pose(t));
  assert.equal(statue.penalty(), IDLE_PENALTY_CAP);
});
