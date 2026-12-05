const assert = require('node:assert/strict');
const test = require('node:test');

test('the transferred walking policy uses the hard Overworld routes that the dojo measured', async () => {
  const { boundedDojoWalk } = await import('./expedition-path-handoff.mjs');
  const player = { inWorld: true, onGround: true, dimension: 'minecraft:overworld', position: { x: 0, y: 64, z: 0 } };
  assert.equal(boundedDojoWalk(player, [14, 64, 0], 80), null);
  assert.equal(boundedDojoWalk({ ...player, onGround: false }, [60, 84, 0], 80), null);
  assert.equal(boundedDojoWalk({ ...player, dimension: 'minecraft:the_end' }, [60, 84, 0], 80), null);
  assert.deepEqual(boundedDojoWalk(player, [60.4, 84, 0.8], 80), { pos: [60, 84, 0], maxTicks: 360 });
  assert.deepEqual(boundedDojoWalk(player, [12, 68, 0], 80), { pos: [12, 68, 0], maxTicks: 104 });
});
