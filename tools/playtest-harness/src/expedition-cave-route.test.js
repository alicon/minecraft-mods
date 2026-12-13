const assert = require('node:assert/strict');
const test = require('node:test');

const block = ([x, y, z], b = 'minecraft:stone') => ({ x, y, z, b });

test('surface scouting follows a supported cave staircase and rejects a large drop or lava', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const stone = [[0, 9, 0], [1, 9, 0], [2, 8, 0], [3, 7, 0], [2, 12, 0],
    [0, 5, 1], [0, 8, -1], [1, 9, -1]].map(pos => block(pos));
  const cave = caveSurvey([...stone, block([-1, 9, -1], 'minecraft:lava')]);
  assert.deepEqual(cave.opening([0, 10, 0]), [[1, 10, 0], [2, 9, 0]]);
  assert.equal(cave.nextSteps([0, 10, 0]).some(([x, , z]) => x === 0 && z !== 0), false);
});

test('wall torches follow the right-hand side around turns', async () => {
  const { rightWallTorch } = await import('./expedition-cave-route.mjs');
  const cells = [[0, 1, 1], [-1, 1, 0], [0, 1, -1]].map(pos => block(pos));
  assert.deepEqual(rightWallTorch(cells, [0, 0, 0], [1, 0]),
    { wall: [0, 1, 1], torch: [0, 1, 0], face: 'north' });
  assert.deepEqual(rightWallTorch(cells, [0, 0, 0], [0, 1]),
    { wall: [-1, 1, 0], torch: [0, 1, 0], face: 'east' });
});

test('an isolated gravel blockage can be cleared from the dry side', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const cells = [block([1, 0, 0], 'minecraft:gravel'), block([1, -1, 0]), block([2, -1, 0])];
  assert.deepEqual(caveSurvey(cells).gravelFace([0, 0, 0]), [1, 0, 0]);
  assert.equal(caveSurvey([...cells, block([1, 2, 0], 'minecraft:gravel')]).gravelFace([0, 0, 0]), undefined);
  assert.equal(caveSurvey(cells.slice(0, -1)).gravelFace([0, 0, 0]), undefined);
});

test('gravel can be cleared when the cave stair drops immediately behind it', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const here = [40, 19, 92];
  const face = [40, 19, 93];
  const landing = [40, 18, 94];
  const stone = [[40, 18, 92], [40, 18, 93], [40, 22, 93], [40, 17, 94], [40, 21, 94]].map(pos => block(pos));
  const gravel = block(face, 'minecraft:gravel');
  assert.deepEqual(caveSurvey([...stone, gravel]).gravelFace(here), face);
  assert.deepEqual(caveSurvey(stone).nextSteps(face).find(([, , z]) => z === landing[2]), landing);
  assert.equal(caveSurvey([...stone, gravel, block(landing, 'minecraft:lava')]).gravelFace(here), undefined);
});

test('a shrieker warning takes priority over the water and lava shown on the HUD', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const hazards = [block([1, 0, 0], 'minecraft:lava'), block([0, 0, 1], 'minecraft:water')];
  assert.equal(caveSurvey(hazards).hazard([0, 0, 0]), 'lava nearby');
  assert.equal(caveSurvey([...hazards, block([0, 1, 2], 'minecraft:sculk_shrieker')])
    .hazard([0, 0, 0]), 'sculk shrieker nearby');
});

test('75mJhy retraces the skipped cave stair only while both climbs are safe', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const here = [100, 61, -64];
  const stair = [99, 62, -64];
  const mark = [98, 63, -64];
  const cells = [[100, 60, -64], [99, 61, -64], [98, 62, -64],
    [100, 64, -64], [99, 65, -64], [98, 66, -64]].map(pos => block(pos));
  assert.deepEqual(caveSurvey(cells).returnSteps(here, mark), [stair, mark]);
  assert.deepEqual(caveSurvey(cells).returnSteps(stair, mark), [mark]);
  assert.equal(caveSurvey([...cells, block(stair, 'minecraft:lava')]).returnSteps(here, mark), undefined);
  assert.equal(caveSurvey([...cells, block([99, 64, -64])]).returnSteps(here, mark), undefined);
});
