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

test('absolute aiming observes once and emits bounded direct steps without a second bridge turn', async () => {
  const { withSmoothLook } = await import('./smooth-look.mjs');
  const steps = [];
  const actions = [];
  const action = async name => {
    actions.push(name);
    return { yaw: 0, pitch: 12 };
  };
  const direct = async (name, args) => {
    steps.push([name, args]);
    return args;
  };
  const smooth = withSmoothLook(action, { direct, stepMs: 0, immediate: name => name === 'attack_entity' });
  assert.deepEqual(await smooth('look', { yaw: 90 }), { yaw: 90 });
  assert.deepEqual(actions, ['observe']);
  assert.equal(steps.length, 4);
  assert.ok(steps.every(([name]) => name === 'look'));
  const positions = steps.map(([, args]) => args.yaw);
  assert.ok(positions.every((yaw, index) => yaw - (positions[index - 1] ?? 0) <= 35));
  await smooth('attack_entity', { entityId: 12 });
  assert.deepEqual(steps.at(-1), ['attack_entity', { entityId: 12 }]);
  await smooth('look', { entityId: 12 });
  assert.deepEqual(actions, ['observe', 'look']);
});

test('interrupted steps stop immediately and preserve the bridge failure', async () => {
  const { withSmoothLook } = await import('./smooth-look.mjs');
  let attempts = 0;
  const smooth = withSmoothLook(async () => ({ yaw: 0, pitch: 0 }), { direct: async () => {
    attempts++;
    return null;
  }, stepMs: 0 });
  assert.equal(await smooth('look', { yaw: 180 }), null);
  assert.equal(attempts, 1);
});
