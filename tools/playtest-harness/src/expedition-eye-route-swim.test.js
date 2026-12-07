const assert = require('node:assert/strict');
const test = require('node:test');

function world(fluid) {
  // Grass floor at y 63, a strip of `fluid` at x 3..6 (feet level 64 and the floor), player at x 0.5.
  const cells = [];
  for (let x = -5; x <= 5; x++) for (let z = -5; z <= 5; z++) for (let y = 62; y <= 66; y++) {
    const strip = x >= 3 && x <= 6 && (y === 63 || y === 64);
    cells.push({ x, y, z, b: strip ? fluid : y <= 63 ? 'minecraft:grass_block' : 'minecraft:air' });
  }
  return { cells, stats: { unloadedChunks: 0 } };
}

async function attempt(fluid) {
  const { swimAcrossWaterAhead } = await import('./expedition-eye-route.mjs');
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return world(fluid);
    if (name === 'move') { moves.push(args); return {}; }
    if (name === 'observe') return { inWater: false, onGround: true, position: { x: 3.5, y: 64, z: 0.5 } };
    return {};
  };
  const player = { inWater: false, onGround: true, health: 20, air: 300, position: { x: 0.5, y: 64, z: 0.5 } };
  await swimAcrossWaterAhead(action, player, { x: 40, z: 0.5 });
  return moves;
}

test('a river toward the Eye bearing is waded into on that heading', async () => {
  const moves = await attempt('minecraft:water');
  assert.equal(moves.length, 1);
  assert.equal(Math.round(moves[0].yaw), -90);
});

test('lava toward the Eye bearing is never waded into', async () => {
  assert.deepEqual(await attempt('minecraft:lava'), []);
});
