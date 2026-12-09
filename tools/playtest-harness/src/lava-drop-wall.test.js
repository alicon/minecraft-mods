const test = require('node:test');
const assert = require('node:assert/strict');

// OlLJvj: the player tunnelled at (1423,13,1209) beside the open portal room; the room's floor two blocks down was lava.
const volume = {
  origin: [1422, 9, 1207], size: [3, 7, 3],
  cells: [
    ...[1207, 1208, 1209].flatMap(z => [11, 12, 13, 14].map(y => ({ x: 1422, y, z, b: 'minecraft:cave_air' }))),
    { x: 1422, y: 10, z: 1208, b: 'minecraft:lava' },
    { x: 1422, y: 10, z: 1209, b: 'minecraft:lava' },
    { x: 1422, y: 10, z: 1207, b: 'minecraft:cracked_stone_bricks' },
    ...[1207, 1208, 1209].flatMap(z => [9, 10, 11, 12].map(y => ({ x: 1423, y, z, b: 'minecraft:stone_bricks' }))),
    ...[1207, 1208, 1209].flatMap(z => [9, 10, 11, 12, 13, 14].map(y => ({ x: 1424, y, z, b: 'minecraft:stone' }))),
  ],
};

test('a tunnel along the lip of a lava pool walls off the open side', async () => {
  const { lavaDropsBeside } = await import('./expedition-home.mjs');
  const gaps = lavaDropsBeside(volume, [1423, 13, 1209], [1423, 13, 1208]);
  assert.deepEqual(gaps.map(String).sort(), ['1422,13,1208', '1422,13,1209']);
});

test('an open side over solid floor is left open', async () => {
  const { lavaDropsBeside } = await import('./expedition-home.mjs');
  assert.deepEqual(lavaDropsBeside(volume, [1423, 13, 1207]), []);
});
