const assert = require('node:assert/strict');
const test = require('node:test');

const block = ([x, y, z], b = 'minecraft:stone') => ({ x, y, z, b });

test('EGZSTB: walk around a chest to the supported opening in the same survey', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const floor = [[0, 123, 0], [0, 123, 1], [1, 123, 1], [2, 123, 1], [2, 123, 0],
    [3, 123, 0], [4, 123, 0], [5, 123, 0], [6, 122, 0], [7, 121, 0]].map(pos => block(pos));
  const cells = [...floor, block([1, 123, 0]), block([1, 124, 0], 'minecraft:chest')];
  const start = [0, 124, 0];
  assert.deepEqual(caveSurvey(cells).opening(start), [
    [0, 124, 1], [1, 124, 1], [2, 124, 1], [2, 124, 0], [3, 124, 0],
    [4, 124, 0], [5, 124, 0], [6, 123, 0],
  ]);
  assert.equal(caveSurvey([...cells, block([1, 124, 2], 'minecraft:lava')]).opening(start), undefined);
  assert.equal(caveSurvey(cells.filter(cell => cell.x !== 7)).opening(start), undefined);
});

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

test('igSue8, fyMvUm: sculk beyond solid stone is out of sight, but keep sensor and shrieker warnings', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const here = [4, -34, 34];
  const wall = [-35, -34, -33].map(y => block([4, y, 32], 'minecraft:deepslate'));
  const hazard = (id, cover = wall) =>
    caveSurvey([...cover, block([4, -35, 29], 'minecraft:' + id)]).hazard(here);
  assert.equal(hazard('sculk'), '');
  assert.equal(hazard('sculk', []), 'deep dark nearby');
  assert.equal(hazard('sculk_sensor'), 'deep dark nearby');
  assert.equal(hazard('sculk_catalyst'), 'deep dark nearby');
  assert.equal(hazard('sculk_shrieker'), 'sculk shrieker nearby');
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

test('i8WBac: step back onto the landing and climb twice to the marked cave stair', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const here = [-28, -16, -157];
  const route = [[-28, -16, -158], [-27, -15, -158], [-26, -14, -158]];
  const mark = route.at(-1);
  const steps = [...route, [-25, -13, -158], [-24, -12, -158], [-23, -11, -158]];
  const cells = [here, ...steps].map(([x, y, z]) => block([x, y - 1, z], 'minecraft:deepslate'));
  cells.push(block([-26, -13, -158], 'minecraft:wall_torch'));
  const cave = caveSurvey(cells);
  assert.deepEqual(cave.returnSteps(here, mark), route);
  assert.deepEqual(cave.returnSteps(here, steps[4]), steps.slice(0, 5));
  assert.equal(cave.returnSteps(here, steps[5]), undefined);
  assert.equal(caveSurvey([...cells, block([-28, -14, -158])]).returnSteps(here, mark), undefined);
  assert.equal(caveSurvey([...cells, block(route[0], 'minecraft:lava')]).returnSteps(here, mark), undefined);
});

test('ggbCZF: block a single side spring above a supported stair, never the passage or a flood', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const from = [4, -13, 31];
  const spring = [5, -13, 32];
  const water = pos => block(pos, 'minecraft:water');
  const cells = [block([4, -14, 31]), block([5, -14, 32]), block([4, -15, 32]),
    water([4, -13, 32]), water([4, -14, 32]), water(spring)];
  assert.deepEqual(caveSurvey(cells).sideSpring(from), spring);
  for (const extra of [water([3, -13, 32]), water([4, -12, 32]), block([4, -14, 33], 'minecraft:lava')]) {
    assert.equal(caveSurvey([...cells, extra]).sideSpring(from), undefined);
  }
  assert.equal(caveSurvey(cells.filter(cell => cell.y !== -15)).sideSpring(from), undefined);
  assert.equal(caveSurvey([...cells.slice(0, -1), water([4, -13, 33])]).sideSpring(from), undefined);
});

test('hMaOy8: take the longer visible descent over a nearer sheltered hollow', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const cells = [
    [-48, 64, -16], [-47, 64, -16], [-46, 64, -16], [-45, 64, -16], [-44, 64, -16], [-43, 64, -16],
    [-46, 64, -15], [-46, 64, -14], [-46, 63, -13], [-47, 62, -13], [-46, 67, -13],
    [-42, 63, -16], [-41, 62, -16], [-40, 61, -16], [-42, 67, -16],
  ].map(pos => block(pos));
  assert.deepEqual(caveSurvey(cells).opening([-48, 65, -16]).at(-1), [-42, 64, -16]);
});

test('3XDYGl: take the walled descent into a ravine over a deeper slope out in the open', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const ground = [[0, 9, 0], [-1, 8, 0], [-2, 7, 0], [-3, 6, 0], [-4, 5, 0],
    [1, 9, 0], [2, 8, 0], [3, 7, 0], [4, 6, 0]].map(pos => block(pos));
  const walls = [[2, 9, 1], [2, 10, 1], [2, 9, -1], [2, 10, -1]].map(pos => block(pos));
  const here = [0, 10, 0];
  assert.deepEqual(caveSurvey([...ground, ...walls]).opening(here), [[1, 10, 0], [2, 9, 0]]);
  assert.deepEqual(caveSurvey(ground).opening(here), [[-1, 9, 0]]);
  const lava = block([3, 8, 0], 'minecraft:lava');
  assert.deepEqual(caveSurvey([...ground, ...walls, lava]).opening(here), [[-1, 9, 0]]);
});

test('5fylEL: isolate water on a supported step with clear headroom before trying a temporary plug', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const from = [4, -12, 19];
  const step = [4, -13, 20];
  const water = pos => block(pos, 'minecraft:water');
  const cells = [water(step), water([4, -13, 21]), water([4, -14, 21]), block([4, -14, 20])];
  assert.deepEqual(caveSurvey(cells).wetStep(from), step);
  assert.equal(caveSurvey(cells.slice(0, -1)).wetStep(from), undefined);
  for (const extra of [water([4, -12, 20]), water([3, -13, 20]), block([4, -11, 20])]) {
    assert.equal(caveSurvey([...cells, extra]).wetStep(from), undefined);
  }
});

test('lHK3pJ: resurvey the whole stair after fleeing four steps from the return mark', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const steps = Array.from({length: 5}, (_, i) => [-49 + i, 44 + i, -42]);
  const cells = steps.flatMap(([x, y, z]) => [block([x, y - 1, z]), block([x, y + 3, z])]);
  const plan = volume => caveSurvey(volume).returnSteps(steps[0], steps.at(-1));
  assert.deepEqual(plan(cells), steps.slice(1));
  assert.equal(plan(cells.slice(0, 4).concat(cells.slice(6))), undefined);
  assert.equal(plan([...cells, block([-47, 46, -42], 'minecraft:lava')]), undefined);
  assert.equal(plan([...cells, block([-47, 48, -42])]), undefined);
});

test('xtZtEn: the cave route walks around the tile a sitting dog occupies', async () => {
  const { caveSurvey } = await import('./expedition-cave-route.mjs');
  const floor = [[0, 9, 0], [1, 9, 0], [1, 9, 1], [0, 9, 1], [2, 9, 1], [2, 9, 0], [3, 8, 0], [4, 7, 0]].map(pos => block(pos));
  const cave = caveSurvey(floor);
  assert.deepEqual(cave.opening([0, 10, 0])[0], [1, 10, 0]);
  const around = cave.opening([0, 10, 0], [[1, 10, 0]]);
  assert.ok(around && !around.some(tile => String(tile) === '1,10,0'));
});
