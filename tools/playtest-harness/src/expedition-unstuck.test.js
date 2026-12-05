const assert = require('node:assert/strict');
const test = require('node:test');

test('hops only on ordinary solid-block stops and timeouts', async () => {
  const { canHopToward } = await import('./expedition-unstuck.mjs');
  for (const reason of ['blocked by minecraft:stone at 1,64,2', 'blocked by minecraft:grass_block at -3,70,9 (feet)', 'timed out 4.2 blocks away', 'stuck 3.1 blocks away: blocked by minecraft:dirt at 4,70,2']) {
    assert.equal(canHopToward({ arrived: false, reason }), true, reason);
  }
  for (const reason of ['drop of more than 3 blocks', 'blocked by minecraft:lava at 1,60,2', 'blocked by minecraft:water at 1,60,2',
    'blocked by minecraft:oak_leaves at 1,65,2 (head)', 'blocked by minecraft:oak_fence at 1,64,2', 'took damage',
    'interrupted: defending against minecraft:zombie', 'stuck 2.0 blocks away: no block directly ahead (a gap, a slab edge or an entity?); try a waypoint to the side', 'target entity is gone', 'blocked by minecraft:magma_block at 1,63,2', '']) {
    assert.equal(canHopToward({ arrived: false, reason }), false, reason);
  }
  assert.equal(canHopToward({ arrived: true, reason: 'timed out' }), false);
});
