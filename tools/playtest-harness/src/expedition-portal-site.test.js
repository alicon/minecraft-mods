const assert = require('node:assert/strict');
const test = require('node:test');

function basin({ narrow = false, roof = false, moat = false, plants = false, looseFloor = false } = {}) {
  const cells = [];
  for (let x = -14; x <= 14; x++) {
    for (let z = -14; z <= 14; z++) {
      const lava = x >= 6 && x <= (narrow ? 6 : 10) && z >= -3 && z <= (narrow ? -1 : 2);
      if (moat && Math.max(Math.abs(x), Math.abs(z)) === 1) continue;
      cells.push({ x, y: 63, z, b: lava ? 'minecraft:lava' : looseFloor ? 'minecraft:gravel' : 'minecraft:grass_block' });
      if (plants && !lava) cells.push({ x, y: 64, z, b: 'minecraft:short_grass' });
      if (roof) cells.push({ x, y: 67, z, b: 'minecraft:stone' });
    }
  }
  return { cells, origin: [-14, 61, -14], size: [29, 11, 29], stats: { unloadedChunks: 0 } };
}

test('an open lava basin supplies ten reachable cells and space for a dry portal form', async () => {
  const { findPortalCastingSite } = await import('./expedition-portal-site.mjs');
  const player = { position: { x: 0.5, y: 64, z: 0.5 } };
  const view = basin({ plants: true });
  const site = findPortalCastingSite(view, player);
  assert.ok(site, 'No castable site was found beside an open basin');
  const blocks = new Map(view.cells.map(({ x, y, z, b }) => [[x, y, z].join(','), b]));
  assert.ok(site.sources.length >= 10);
  assert.equal(new Set(site.sources.map(({ pos }) => String(pos))).size, site.sources.length);
  for (const route of [site.path, ...site.sources.map(source => source.path)]) {
    assert.ok(route.length);
    for (const [x, y, z] of route) {
      assert.equal(y, 64);
      assert.equal(blocks.get(String([x, y - 1, z])), 'minecraft:grass_block');
    }
    for (let step = 1; step < route.length; step++) {
      assert.equal(Math.hypot(route[step][0] - route[step - 1][0], route[step][2] - route[step - 1][2]), 1);
    }
  }
});

test('isolated, roofed, and unloaded basins do not qualify as dry casting sites', async () => {
  const { findPortalCastingSite } = await import('./expedition-portal-site.mjs');
  const player = { position: { x: 0.5, y: 64, z: 0.5 } };
  for (const view of [basin({ narrow: true }), basin({ roof: true }), basin({ moat: true }),
    basin({ looseFloor: true }), { ...basin(), stats: { unloadedChunks: 1 } }]) {
    assert.equal(findPortalCastingSite(view, player), null);
  }
});
