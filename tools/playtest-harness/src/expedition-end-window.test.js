const assert = require('node:assert/strict');
const test = require('node:test');

async function returnBesideOtherFace(state) {
  const { openCrystalCage } = await import('./expedition-end-cage.mjs');
  const player = { position: { x: 5.5, y: 60, z: 0.5 }, health: 20, onGround: true };
  const crystal = { pos: [0.5, 80, 0.5] };
  const cells = [];
  for (const i of [4, 5, 30]) {
    cells.push({ x: i, y: 59, z: i === 30 ? 0 : 1, b: 'minecraft:end_stone' }, { x: 0, y: 59, z: i, b: 'minecraft:end_stone' });
  }
  for (let y = 79; y <= 81; y++) {
    for (let offset = -1; offset <= 1; offset++) {
      cells.push({ x: 2, y, z: offset, b: 'minecraft:iron_bars' });
      if (state === 'intact' || offset !== 0) cells.push({ x: offset, y, z: 2, b: 'minecraft:iron_bars' });
    }
  }
  const surveys = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') {
      surveys.push('climb kit');
      return { slots: [] };
    }
    assert.equal(name, 'get_blocks');
    if (args.size[2] === 49) {
      surveys.push('earlier face');
      if (state === 'unloaded') return { cells: [], stats: { unloadedChunks: 1 } };
      if (state === 'blocked') return { cells: [...cells, ...[79, 80, 81].map(y =>
        ({ x: 0, y, z: 2, b: 'minecraft:obsidian' }))] };
    }
    if (args.size[0] === 49) surveys.push('nearest face');
    return { cells };
  };
  const route = await openCrystalCage(action, player, crystal, () => state === 'danger');
  return { surveys, route };
}

test('a retreat around the spike keeps a clear firing line through the earlier opening', async () => {
  const { route, surveys } = await returnBesideOtherFace('open');
  assert.deepEqual(surveys, ['earlier face']);
  assert.deepEqual(route.line, [0, 60, 30]);
  assert.ok(route.heights.length);
});

test('a missing bar alone never authorizes a shot or a climb on the other face', async () => {
  for (const state of ['blocked', 'unloaded']) {
    const { route, surveys } = await returnBesideOtherFace(state);
    assert.equal(route, null);
    assert.deepEqual(surveys, ['earlier face', 'nearest face', 'climb kit']);
  }
});

test('an intact cage needs only the closest survey and fresh danger interrupts the retry', async () => {
  assert.deepEqual((await returnBesideOtherFace('intact')).surveys, ['nearest face', 'climb kit']);
  assert.deepEqual(await returnBesideOtherFace('danger'), { surveys: ['earlier face'], route: null });
});
