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

test('mQTUiU: stay on the gentler approach to the last brown sheep', async () => {
  const { gatherWool } = await import('./expedition-home.mjs');
  const player = { inWorld: true, onGround: true, health: 20, food: 20, timeOfDay: 7406, threats: [],
    dimension: 'minecraft:overworld', position: { x: 151.59, y: 71, z: -110.5 } };
  const sheep = [
    { id: 844, color: 'light_gray', pos: [159.21, 70, -111.21], distance: 7.72 },
    { id: 843, color: 'brown', pos: [142.12, 62.59, -114.23], distance: 13.2 },
    { id: 842, color: 'brown', pos: [164.74, 65, -106.28], distance: 15.06 },
  ];
  // Grass heights along the east-west path in survey 2535.
  const cells = [71, 71, 71, 71, 71, 71, 71, 71, 70, 70, 70, 70, 70, 70, 69, 69, 68]
    .map((y, i) => ({ x: 143 + i, y, z: -111, b: 'minecraft:grass_block' }));
  const scout = entities => gatherWool(async (name, args) => {
    if (name === 'get_inventory') return holding(['brown_wool', 2], ['mutton', 4]);
    if (name === 'observe') return player;
    if (name === 'get_entities') return { entities };
    if (name === 'get_blocks') return { cells };
    if (name === 'look') return {};
    assert.equal(name, 'go_to');
    throw Object.assign(new Error('First walk'), { pos: args.pos });
  }, async () => false);
  await assert.rejects(scout(sheep), { pos: [156, 71, -111] });
  // Without the eastern brown sheep, the closer gray one still cannot finish the bed.
  await assert.rejects(scout(sheep.slice(0, 2)), { pos: [150, 72, -111] });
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

test('agXauS: switches to the color that can finish a bed sooner than the carried one', async () => {
  const { pickWoolSheep } = await import('./expedition-home.mjs');
  const seen = [
    { id: 'c037', color: 'black', distance: 8.5 }, { id: '9d90', color: 'black', distance: 15.2 },
    { id: '5e4a', color: 'white', distance: 61 }, { id: '43dc', color: 'black', distance: 62 },
    { id: 'a1c0', color: 'black', distance: 65 }, { id: '7b2f', color: 'black', distance: 67 },
  ];
  assert.equal(pickWoolSheep(holding(['white_wool', 1]), seen).id, 'c037');
  // Two black sheep alone cannot finish a bed, so the carried color still leads.
  assert.equal(pickWoolSheep(holding(['white_wool', 1]), seen.slice(0, 3)).id, '5e4a');
});
