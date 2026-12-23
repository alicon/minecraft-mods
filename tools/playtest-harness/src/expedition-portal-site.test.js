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

test('a partially built frame keeps its bank route after nearby lava is consumed', async () => {
  const { castingPark, findPortalCastingSite, portalSiteBlock, refreshCastingIntakes } = await import('./expedition-portal-site.mjs');
  const original = basin();
  const site = findPortalCastingSite(original, { position: { x: 0.5, y: 64, z: 0.5 } });
  assert.ok(site);
  const remaining = new Set(site.sources.slice(-8).map(source => String(source.pos)));
  const [x, y, z] = portalSiteBlock(site, 0, 0, 0);
  const partial = { ...original, cells: original.cells
    .filter(cell => cell.b !== 'minecraft:lava' || remaining.has(String([cell.x, cell.y, cell.z])))
    .concat({ x, y, z, b: 'minecraft:obsidian' }) };
  const refreshed = refreshCastingIntakes(partial, site, 6);
  assert.deepEqual(refreshed.origin, site.origin);
  assert.deepEqual(refreshed.front, site.front);
  assert.ok(refreshed.sources.length >= 6);
  assert.ok(refreshed.sources.every(source => remaining.has(String(source.pos))));
  assert.ok(refreshed.sources.every(source => String(source.path[0]) === String(portalSiteBlock(site, -7, 0, 1))));
  assert.ok(refreshed.sources.every(source => source.path.every(tile => String(tile) !== String(castingPark(site)))));
  assert.equal(refreshCastingIntakes(partial, site, 9), null);
});

test('a sunken stepped lava lake with 1.21.11 dry grass and leaf litter still yields a valid casting site', async () => {
  const { findPortalCastingSite } = await import('./expedition-portal-site.mjs');
  const cells = [];
  for (let x = -14; x <= 14; x++) {
    for (let z = -14; z <= 14; z++) {
      if (x >= 7 && x <= 11 && z >= -2 && z <= 2) {
        cells.push({ x, y: 61, z, b: 'minecraft:lava' });
      } else if (x === 5) {
        cells.push({ x, y: 62, z, b: 'minecraft:stone' });
      } else if (x >= 6) {
        cells.push({ x, y: 61, z, b: 'minecraft:stone' });
      } else {
        cells.push({ x, y: 63, z, b: 'minecraft:grass_block' });
        if ((x + z) % 3 === 0) cells.push({ x, y: 64, z, b: 'minecraft:short_dry_grass' });
        else if ((x + z) % 5 === 0) cells.push({ x, y: 64, z, b: 'minecraft:leaf_litter' });
        else if (x === -2 && z === 0) {
          cells.push({ x, y: 64, z, b: 'minecraft:tall_grass' });
          cells.push({ x, y: 65, z, b: 'minecraft:tall_grass' });
        }
      }
    }
  }
  const view = { cells, origin: [-14, 59, -14], size: [29, 13, 29], stats: { unloadedChunks: 0 } };
  const site = findPortalCastingSite(view, { position: { x: 0.5, y: 64, z: 0.5 } });
  assert.ok(site, 'Expected stepped lava basin below bank elevation with 1.21.11 ground cover to qualify');
  assert.ok(site.sources.length >= 10);
});

test('choose a casting site that brings Mushroom to an equally safe parking spot by a shorter route', async () => {
  const { castingPark, findPortalCastingSite } = await import('./expedition-portal-site.mjs');
  const view = basin();
  const player = { position: { x: 0.5, y: 64, z: 0.5 } };
  const dogPosition = [4.5, 64, -5.5];
  const initial = findPortalCastingSite(view, player);
  const chosen = findPortalCastingSite(view, player, dogPosition);
  const dogGap = ([x, , z]) => Math.hypot(x + 0.5 - dogPosition[0], z + 0.5 - dogPosition[2]);
  const lavaGap = ([x, , z]) => Math.min(...view.cells.filter(cell => cell.b === 'minecraft:lava')
    .map(cell => Math.hypot(x - cell.x, z - cell.z)));
  assert.ok(dogGap(castingPark(chosen)) < dogGap(castingPark(initial)));
  assert.ok(lavaGap(castingPark(chosen)) >= lavaGap(castingPark(initial)));
  assert.ok(chosen.path.length <= initial.path.length);
  assert.ok(chosen.sources.length >= 10);
});

for (const [trial, approaching, settled] of [
  ['JOITRb', [6.25, 64, 7.41], [3.54, 64, 7.56]],
  ['RYGH0r', [10.52, 64, 3.71], [0.59, 64, 2.93]],
]) test(`${trial}: lava intake routes leave the companion's casting stay free`, async () => {
  const { castingPark, findPortalCastingSite } = await import('./expedition-portal-site.mjs');
  const { clearCastingIntakes, safeNearbyCastingPark } = await import('./expedition-portal-cast.mjs');
  const view = basin();
  const player = { position: { x: 0.5, y: 64, z: 0.5 } };
  const site = findPortalCastingSite(view, player, approaching);
  assert.ok(site);
  assert.ok(site.sources.length >= 10);
  const park = castingPark(site);
  assert.ok(site.sources.every(source => source.path.every(tile => String(tile) !== String(park))));
  assert.ok(clearCastingIntakes(site, settled)?.sources.length >= 10);
  const action = async (name, { center: [x, y, z] }) => {
    assert.equal(name, 'get_blocks');
    return { ...view, cells: view.cells.filter(cell =>
      Math.abs(cell.x - x) <= 4 && Math.abs(cell.y - y) <= 3 && Math.abs(cell.z - z) <= 4) };
  };
  assert.equal(await safeNearbyCastingPark(action, site, park, settled), true);
});
