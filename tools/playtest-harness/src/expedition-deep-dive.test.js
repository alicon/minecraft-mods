const assert = require('node:assert/strict');
const test = require('node:test');

test('vWELjC swims up over a submerged step while advancing toward the doorway', async () => {
  const { swimPulse } = await import('./expedition-deep-dive.mjs');
  const player = { inWater: true, position: { x: -1.34503, y: 28.0384, z: -0.300000012 } };
  const moves = [];
  const action = (name, args) => { if (name === 'move') moves.push(args); };
  await swimPulse(action, [-2, 29, 0], player);
  await swimPulse(action, [-2, 28, 0], player);
  await swimPulse(action, [-2, 29, 0], player, true);
  assert.deepEqual(moves.map(({ forward, jump }) => [forward, jump]),
    [[true, true], [true, false], [true, false]]);
});
