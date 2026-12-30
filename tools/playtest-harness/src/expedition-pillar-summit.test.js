const assert = require('node:assert/strict');
const test = require('node:test');

// 45LCyh: spawned at 4,82,0 on a gravel pillar (y78-81) over stone/dirt; all neighbours were air.
test('a scout alone on a pillar top digs the block under its feet', async () => {
  const { pillarSummitDig } = await import('./expedition-navigation.mjs');
  const cells = [[75, 'stone'], [76, 'dirt'], [77, 'dirt'], [78, 'gravel'], [79, 'gravel'], [80, 'gravel'], [81, 'gravel']]
    .map(([y, b]) => ({ x: 4, y, z: 0, b: `minecraft:${b}` }));
  assert.deepEqual(pillarSummitDig(cells, [4, 82, 0]), [4, 81, 0]);
  cells.push({ x: 5, y: 80, z: 0, b: 'minecraft:stone' });
  assert.equal(pillarSummitDig(cells, [4, 82, 0]), null);
});
