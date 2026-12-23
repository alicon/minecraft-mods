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

test('D4hnVa: take the last wool locally when the flowers in reach can match the bed', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 3552, dimension: 'minecraft:overworld',
    position: { x: 172.5, y: 120, z: -32.63 } };
  const sheep = [
    { id: 105, type: 'minecraft:sheep', color: 'light_gray', pos: [167.35, 120, -31.51], distance: 5.24 },
    { id: 468, type: 'minecraft:sheep', color: 'white', pos: [187, 69, 41], distance: 90.64 },
  ];
  const flowers = [[171, 120, -34], [172, 121, -32], [170, 120, -32]]
    .map(([x, y, z]) => ({ x, y, z, b: 'minecraft:dandelion' }));
  const scout = (cells, ...supplies) => gatherWool(async (name, args) => {
    switch (name) {
      case 'get_inventory': return holding(['white_wool', 2], ...supplies);
      case 'observe': return player;
      case 'scan_blocks': return { matches: [] };
      case 'get_entities': return { entities: args.type === 'sheep' ? sheep : [sheep[0]] };
      case 'get_blocks':
        assert.ok(cells, 'Skip the flower survey when carried dye suffices');
        return { cells };
      case 'go_to': throw new Error(`Hunting ${args.entityId}`);
      default: assert.fail(name);
    }
  }, async () => false, undefined, async () => assert.fail('Still missing wool'), message => { throw new Error(message); });
  await assert.rejects(scout(flowers), /Hunting 105/);
  await assert.rejects(scout(flowers.slice(0, 2)), /Saw a sheep about 91 blocks away/);
  await assert.rejects(scout(null, ['light_gray_dye', 2]), /Hunting 105/);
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
