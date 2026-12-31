const test = require('node:test');
const assert = require('node:assert/strict');

// TX9yM4: the bed at 257,63,86 sat behind a snow block at 256,64,87, but the player was mid-hop at every check.
test('a hop in progress does not stop the player from cutting the snow in front of the bed', async () => {
  const { clearBlockSightline } = await import('./expedition-home.mjs');
  let airborne = 2;
  let broken = false;
  const calls = [];
  const action = async (name, args) => {
    calls.push(name);
    if (name === 'can_reach') return broken ? { status: 'ok' } : { status: 'blocked', blockedAt: [256, 64, 87] };
    if (name === 'observe') {
      const onGround = airborne-- <= 0;
      return { inWorld: true, onGround, health: 20, position: { x: 256.7, y: 63, z: 88.3 } };
    }
    if (name === 'get_blocks') return { cells: [{ b: 'minecraft:snow_block' }], stats: {} };
    if (name === 'break_block') { broken = true; return { broken: true }; }
  };
  assert.equal(await clearBlockSightline(action, [257, 63, 86]), true);
  assert.ok(calls.includes('break_block'));
});
