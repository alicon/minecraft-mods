const test = require('node:test');
const assert = require('node:assert/strict');

// xntPl7: the sheep list at 20:08:54. The colors are illustrative: the old bridge did not report them.
const flock = [
  { id: 2645, distance: 23.04, color: 'gray' },
  { id: 2647, distance: 24.91, color: 'white' },
  { id: 2805, distance: 60.34, color: 'white' },
];
const holding = (...stacks) => ({ slots: stacks.map(([id, count]) => ({ id: `minecraft:${id}`, count })) });

test('hunts the color already carried before a nearer sheep of another color', async () => {
  const { pickWoolSheep } = await import('./expedition-home.mjs');
  assert.equal(pickWoolSheep(holding(['white_wool', 2]), flock).id, 2647);
});

test('follows the larger wool stack', async () => {
  const { pickWoolSheep } = await import('./expedition-home.mjs');
  assert.equal(pickWoolSheep(holding(['white_wool', 1], ['gray_wool', 2]), flock).id, 2645);
});

test('takes the nearest sheep with no wool, no match or an older bridge', async () => {
  const { pickWoolSheep } = await import('./expedition-home.mjs');
  assert.equal(pickWoolSheep(holding(), flock).id, 2645);
  assert.equal(pickWoolSheep(holding(['black_wool', 2]), flock).id, 2645);
  assert.equal(pickWoolSheep(holding(['white_wool', 2]), flock.map(({ color, ...sheep }) => sheep)).id, 2645);
});

test('passes over a sheared sheep, which has no wool to give', async () => {
  const { pickWoolSheep } = await import('./expedition-home.mjs');
  assert.equal(pickWoolSheep(holding(), [{ ...flock[0], sheared: true }, flock[1]]).id, 2647);
});

test('a matching lamb cannot contribute to a bed', async () => {
  const { pickWoolSheep } = await import('./expedition-home.mjs');
  const lamb = { ...flock[1], baby: true };
  const wool = holding(['white_wool', 2]);
  assert.equal(pickWoolSheep(wool, [lamb]), undefined);
  assert.equal(pickWoolSheep(wool, [lamb, flock[0], flock[2]]), flock[2]);
});
