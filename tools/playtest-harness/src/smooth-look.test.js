const assert = require('node:assert/strict');
const test = require('node:test');

test('camera easing uses the shortest arc even after multiple revolutions', async () => {
  const { easeSteps } = await import('./smooth-look.mjs');
  const steps = easeSteps({ yaw: 1070, pitch: -20 }, { yaw: 80, pitch: 10 });
  const deltas = steps.map((step, index) => step.yaw - (steps[index - 1]?.yaw ?? -10));
  assert.deepEqual(steps.at(-1), { yaw: 80, pitch: 10 });
  assert.ok(deltas.every(delta => delta > 0 && delta <= 35));
  assert.ok(deltas[0] < deltas[1] && deltas.at(-1) < deltas.at(-2));
  assert.deepEqual(easeSteps({ yaw: 170, pitch: 0 }, { yaw: -175 }), [{ yaw: -175 }]);
});

test('urgent and position-targeted looks go directly to the bridge', async () => {
  const { withSmoothLook } = await import('./smooth-look.mjs');
  const events = [];
  const raw = async (name, args) => {
    events.push([name, args]);
    return {};
  };
  const target = { at: [1, 2, 3] };
  const angle = { yaw: 90 };
  await withSmoothLook(raw)('look', target);
  await withSmoothLook(raw, { immediate: () => true })('look', angle);
  assert.deepEqual(events, [['look', target], ['look', angle]]);
});
