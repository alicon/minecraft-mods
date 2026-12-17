const assert = require('node:assert/strict');
const test = require('node:test');
const { wadeExitCells } = require('./wade-exit-fixture.js');

// bYGnM8: actions 990-1636 walked these few tiles of a river terrace until the scout gave up on wood.
const patch = [[221, 59, -120], [222, 58, -120], [222, 59, -119], [223, 57, -120], [223, 58, -119], [224, 58, -119]];

test('a scout walled onto a terrace wades down through the stream to dry ground (bYGnM8)', async () => {
  const { wadeExit } = await import('./expedition-navigation.mjs');
  const route = wadeExit(wadeExitCells, [221, 59, -120]);
  assert.deepEqual(route.at(-1), [218, 58, -123]);
  const water = new Set(wadeExitCells.filter(c => c.b === 'minecraft:water').map(c => String([c.x, c.y, c.z])));
  assert.ok(route.some(tile => water.has(String(tile))), 'the way off is wet');
  assert.ok(route.every(([x, y, z]) => !water.has(String([x, y + 1, z]))), 'the head stays above water');
});

test('open dry ground and a dry terrace with no water give nothing to wade (bYGnM8)', async () => {
  const { wadeExit } = await import('./expedition-navigation.mjs');
  const dry = wadeExitCells.filter(c => c.b !== 'minecraft:water');
  assert.equal(wadeExit(dry, [221, 59, -120]), undefined);
  assert.equal(wadeExit(wadeExitCells, [218, 58, -123]), undefined);
});

test('a repeated scouting tile on the terrace wades out instead of pacing (bYGnM8)', async () => {
  const { wadeExit } = await import('./expedition-navigation.mjs');
  const { stepOut } = await import('./expedition-home.mjs');
  let position = { x: 221.5, y: 59, z: -119.5 };
  const player = () => ({ inWorld: true, onGround: true, inWater: false, dead: false, health: 20, food: 20, air: 300,
    dimension: 'minecraft:overworld', gameTime: 1000, timeOfDay: 1000, threats: [], position });
  const moves = [];
  const route = wadeExit(wadeExitCells, [221, 59, -120]);
  const action = async (name, args) => {
    if (name === 'observe') return player();
    if (name === 'get_blocks') return { cells: wadeExitCells, stats: { unloadedChunks: 0 } };
    if (name === 'get_entities') return { entities: [] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'move') {
      moves.push(args);
      const [x, y, z] = route[moves.length - 1];
      position = { x: x + 0.5, y, z: z + 0.5 };
      return { completed: true };
    }
    if (name === 'go_to') {
      position = { x: args.pos[0] + 0.5, y: args.pos[1], z: args.pos[2] + 0.5 };
      return { arrived: true, position: [position.x, position.y, position.z], player: player() };
    }
    return {};
  };
  const visited = [...patch, ...patch, ...patch];
  await stepOut(action, player(), visited, undefined, 'timber', new Set(), undefined, undefined, 90,
    { rejectedClimbs: new Set() });
  assert.ok(Math.abs(position.x - 218.5) < 0.5 && Math.abs(position.z + 122.5) < 0.5, JSON.stringify(position));
});

test('GdFJQu, HYJuiB: on a repeated mud flat wade across the channel to a fresh bank', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const { wadeExit } = await import('./expedition-navigation.mjs');
  const cells = [];
  for (let z = 0; z <= 9; z++) {
    for (const x of [0, 4]) cells.push({ x, y: 62, z, b: 'minecraft:mud' });
  }
  for (const x of [1, 2, 3]) {
    cells.push({ x, y: 61, z: 0, b: 'minecraft:mud' }, { x, y: 62, z: 0, b: 'minecraft:water' });
  }
  const start = [0, 63, 0];
  assert.equal(wadeExit(cells, start), undefined, 'keep the long dry route on first arrival');
  const walked = cells.filter(c => c.x === 0).map(c => [c.x, c.y, c.z]);
  const visited = [...walked, ...walked.toReversed(), walked[1], walked[0]];
  const moves = [];
  const player = () => ({ inWorld: true, health: 20, food: 20, air: 300, threats: [],
    onGround: true, inWater: moves.length > 0 && moves.length < 4,
    position: { x: moves.length + 0.5, y: moves.length % 4 === 0 ? 62.875 : 61.875, z: 0.5 } });
  const action = async (name, args) => {
    if (name === 'observe') return player();
    if (name === 'get_blocks') return { cells };
    if (name === 'move') return moves.push(args);
    assert.fail(name);
  };
  assert.ok(await stepOut(action, player(), visited, undefined, 'grass', new Set(), undefined, undefined, 90,
    { preferPasture: true, rejectedClimbs: new Set() }));
  assert.equal(moves.length, 4);
  assert.equal(wadeExit(cells, start, [...visited, [4, 62, 0]]), undefined, 'skip the bank just searched');
});

test('KWWxP5: cross a short channel before walking back along the approach', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const cells = [];
  for (let x = -207; x <= -187; x++) {
    const wet = x > -203 && x < -197;
    cells.push({ x, y: wet ? 61 : x >= -193 ? 63 : 62, z: 252, b: 'minecraft:dirt' });
    if (wet) cells.push({ x, y: 62, z: 252, b: 'minecraft:water' });
  }
  for (let z = 253; z <= 261; z++) cells.push({ x: -203, y: 62, z, b: 'minecraft:dirt' });
  let strokes = 0;
  const player = () => ({ inWorld: true, health: 20, food: 14, air: 300, threats: [],
    onGround: true, inWater: strokes > 0 && strokes < 6,
    position: { x: -196.5 - strokes, y: strokes % 6 ? 62 : 63, z: 252.5 } });
  const action = async name => {
    if (name === 'observe') return player();
    if (name === 'get_blocks') return { cells };
    if (name === 'move') return ++strokes;
    assert.fail(name);
  };
  await stepOut(action, player(), [[-187, 64, 252], [-197, 63, 252]], undefined, 'grass',
    new Set(), undefined, undefined, 90, { preferPasture: true, rejectedClimbs: new Set() });
  assert.equal(strokes, 6);
});

test('AA40uI: cross toward the flock before walking back up the same bank', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const cells = [];
  const block = (x, y, z, b) => cells.push({ x, y, z, b: 'minecraft:' + b });
  block(-103, 63, 106, 'grass_block');
  block(-104, 62, 106, 'grass_block');
  for (let x = -112; x <= -104; x++) {
    for (let z = 107; z <= 115; z++) block(x, 62, z, x === -112 && z === 115 ? 'grass_block' : 'water');
  }
  block(-112, 63, 116, 'grass_block');
  const player = { inWorld: true, onGround: true, inWater: false, health: 20, food: 20, air: 300,
    timeOfDay: 5800, position: { x: -103.74, y: 63, z: 106.52 } };
  const moves = [];
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells, stats: { unloadedChunks: 0 } };
    if (name === 'observe') return player;
    if (name === 'get_entities') return { entities: [] };
    if (name === 'move' || name === 'go_to') {
      moves.push(name);
      player.position = { x: -111.5, y: 63, z: 115.5 };
      return { arrived: true };
    }
    return {};
  };
  await stepOut(action, player, [[-103, 64, 106], [-104, 63, 106]], [-124.82, 105, 141.18],
    'elevation', new Set(), undefined, undefined, 90, { rejectedClimbs: new Set(), maxDrop: 3, checkDropExit: true });
  assert.deepEqual(moves, ['move']);
});

test('eNqjJA: only leave a long dry bank for a crossing with room to walk inland', async () => {
  const { wadeExit } = await import('./expedition-navigation.mjs');
  const cells = [];
  const block = (x, z, b) => cells.push({ x, y: 62, z, b: 'minecraft:' + b });
  // The only eight-block walk from the landing ends at the water again.
  for (let x = 0; x <= 9; x++) block(x, 0, 'stone');
  for (let x = -1; x > -8; x--) {
    block(x, 0, 'water');
    cells.push({ x, y: 61, z: 0, b: 'minecraft:stone' });
  }
  for (let z = 0; z <= 8; z++) block(-8, z, 'stone');
  block(-8, 9, 'water');
  const start = [0, 63, 0];
  const trail = [[8, 63, 0], start];
  assert.equal(wadeExit(cells, start, trail), undefined);
  cells.pop();
  block(-8, 9, 'stone');
  assert.deepEqual(wadeExit(cells, start, trail).at(-1), [-8, 63, 0]);
});
