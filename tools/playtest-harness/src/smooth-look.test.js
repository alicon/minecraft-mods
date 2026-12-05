const assert = require('node:assert/strict');
const test = require('node:test');

test('big turns ease in small steps the short way round; small ones are one step', async () => {
  const { easeSteps } = await import('./smooth-look.mjs');
  const steps = easeSteps({ yaw: 170, pitch: 0 }, { yaw: -170, pitch: 30 }, 10);
  assert.ok(steps.length >= 2);
  assert.ok(Math.abs(steps.at(-1).yaw - -170) < 1e-9 && Math.abs(steps.at(-1).pitch - 30) < 1e-9);
  for (const step of steps) assert.ok(Math.abs(((step.yaw + 540) % 360) - 180) >= 170 - 1e-9, 'went the long way');
  assert.equal(easeSteps({ yaw: 0, pitch: 0 }, { yaw: 10 }).length, 1);
});

test('withSmoothLook sends several looks for a big turn and passes other actions through', async () => {
  const { withSmoothLook } = await import('./smooth-look.mjs');
  const calls = [];
  const action = async (name, args) => { calls.push([name, args]); return name === 'observe' ? { yaw: 0, pitch: 0 } : {}; };
  const smooth = withSmoothLook(action, { stepMs: 0 });
  await smooth('look', { yaw: 90, pitch: 4 });
  assert.ok(calls.filter(c => c[0] === 'look').length >= 3, 'a 90° flick still passes through the angles between');
  calls.length = 0;
  await smooth('go_to', { pos: [1, 2, 3] });
  await smooth('look', { at: [1, 2, 3] });
  assert.deepEqual(calls.map(c => c[0]), ['go_to', 'look']);
});
