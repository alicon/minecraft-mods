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
