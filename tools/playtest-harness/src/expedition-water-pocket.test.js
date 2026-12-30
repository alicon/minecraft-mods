const assert = require('node:assert/strict');
const test = require('node:test');

// DFvId7: swimming at -125,62,-19 in a one-block pocket, stone walls rose a block above the waterline.
test('a swimmer in a stone-walled pocket digs the wall that exposes a step', async () => {
  const { waterlineStep } = await import('./expedition-navigation.mjs');
  const cells = [];
  const put = (x, y, z, b) => cells.push({ x, y, z, b: `minecraft:${b}` });
  put(-125, 62, -19, 'water');
  put(-125, 62, -18, 'stone');
  put(-125, 63, -18, 'stone');
  put(-124, 62, -19, 'water');
  put(-124, 63, -19, 'stone');
  put(-126, 62, -19, 'water');
  put(-126, 63, -19, 'stone');
  put(-125, 62, -20, 'water');
  put(-125, 63, -20, 'grass_block');
  const step = waterlineStep(cells, [-125, 62, -19], 62, () => false);
  assert.deepEqual([step.x, step.y, step.z], [-125, 63, -18]);
});
