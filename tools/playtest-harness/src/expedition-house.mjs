import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensurePlanks, hold, lightOverworldShelter, safeToLightShelter } from './expedition-home.mjs';
import { askHomeDesigner } from './expedition-home-design.mjs';
import { enterShelter, leaveShelter } from './expedition-shelter.mjs';
import { hasDrySupport, hasPlacedBed } from './expedition-navigation.mjs';

const air = 'minecraft:air';
const plank = /^minecraft:[a-z_]+_planks$/;
const woodenDoor = /^minecraft:(?:oak|birch|spruce|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo)_door$/;
const glass = /^minecraft:(?:[a-z_]+_stained_)?glass$/;
const lamp = /^minecraft:(?:torch|wall_torch|lantern)$/;
const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const coords = pose => [pose.position.x, pose.position.y, pose.position.z];
const key = pos => pos.join(',');
const up = ([x, y, z], steps = 1) => [x, y + steps, z];
const safe = pose => safeToLightShelter(pose) && (pose.food ?? 0) >= 10
  && pose.timeOfDay >= 0 && pose.timeOfDay % 24_000 < 10_300;
const counts = slots => {
  const materials = new Map();
  for (const { id, count } of slots ?? []) materials.set(id, (materials.get(id) ?? 0) + count);
  return materials;
};
const volumeMap = volume => new Map(volume.cells.map(({ x, y, z, b }) => [key([x, y, z]), b]));

function houseGeometry(door, forward) {
  const [dx, dz] = forward;
  const point = (across, depth, height = 0) =>
    [door[0] + depth * dx + across * dz, door[1] + height, door[2] + depth * dz - across * dx];
  const outside = [];
  const inside = [];
  for (let x = -2; x <= 2; x++) {
    for (let z = 0; z <= 3; z++) {
      (x === -2 || x === 2 || z === 0 || z === 3 ? outside : inside).push(point(x, z));
    }
  }
  const walls = outside.filter(tile => key(tile) !== key(door)).flatMap(tile => [tile, up(tile)]);
  return { door, forward, entrance: point(0, -1), doorstep: point(0, 1), inside, outside, walls,
    roof: [...outside, ...inside].map(tile => up(tile, 2)), window: point(1, 3, 1) };
}

/** Offer only flat sites with two original bed halves, a clear porch and an empty shell. */
export function surveyHouseSites(volume, bed) {
  if (!volume?.cells || volume.stats?.unloadedChunks) return [];
  const blocks = volumeMap(volume);
  const get = pos => blocks.get(key(pos)) ?? air;
  const item = get(bed);
  if (!/_bed$/.test(item) || !hasPlacedBed(volume.cells, bed, item)) return [];
  const second = directions.map(([x, z]) => [bed[0] + x, bed[1], bed[2] + z]).find(tile => get(tile) === item);
  const bedTiles = [key(bed), key(second)];
  const sites = [];
  for (const [dx, dz] of directions) {
    for (const across of [-1, 0, 1]) {
      for (const depth of [1, 2]) {
        const door = [bed[0] - depth * dx - across * dz, bed[1], bed[2] - depth * dz + across * dx];
        const site = houseGeometry(door, [dx, dz]);
        const floor = site.inside.filter(tile => !bedTiles.includes(key(tile)));
        if (!bedTiles.every(tile => site.inside.some(pos => key(pos) === tile))
            || !floor.some(tile => key(tile) === key(site.doorstep))) continue;
        const tiles = [...site.inside, ...site.outside, site.entrance];
        if (!tiles.every(tile => hasDrySupport(get(up(tile, -1)))
          && (get(tile) === air || bedTiles.includes(key(tile)))
          && get(up(tile)) === air && get(up(tile, 2)) === air)) continue;
        // Replacing visible floorboards needs solid backing. Leave the original bed supports intact.
        if (!floor.every(tile => hasDrySupport(get(up(tile, -2))))) continue;
        sites.push({ id: key(door) + '/' + key([dx, dz]), door, forward: [dx, dz], entrance: site.entrance,
          floor: floor.map(tile => up(tile, -1)),
          foundation: Object.fromEntries(floor.map(tile => [key(up(tile, -1)), get(up(tile, -1))])),
          bed: [...bed], bedTiles, bedItem: item });
      }
    }
  }
  return sites;
}

const getBlocks = (action, center, size) => action('get_blocks', { center, size, format: 'json' });
const survey = (action, bed) => getBlocks(action, bed, [17, 7, 17]);
const currentTile = pose => coords(pose).map(Math.floor);
const same = (first, second) => Array.isArray(first) && Array.isArray(second) && key(first) === key(second);

// Every orientation leaves the two bed supports intact and spends six planks on doors.
export function starterHousePlanks() {
  const { walls, roof, inside } = houseGeometry([0, 0, 0], [1, 0]);
  return walls.length + roof.length + (inside.length - 2) + 6;
}

export async function designStarterHouse(sites, materials, design = askHomeDesigner) {
  const palettes = [...materials].filter(([item, n]) => plank.test(item) && n > 0)
    .sort((a, b) => b[1] - a[1]).map(([item]) => item);
  if (!sites.length || !palettes.length) return;
  const fallback = { name: 'Mushroom’s first house', siteId: sites[0].id,
    wall: palettes[0], roof: palettes[0], intent: 'A warm room with a clear porch and the original bed.', provider: 'local' };
  let answer;
  try {
    answer = await design({
      task: 'starter-house', sites: sites.map(({ id, door, entrance, floor }) => ({ id, door, entrance, floor })),
      palettes, materials: Object.fromEntries(materials),
    }, 'Design a home around the existing bed. Pick an entrance, wall and roof material from the surveyed choices.');
  } catch {
    return fallback;
  }
  if (!sites.some(site => site.id === answer?.siteId) || !palettes.includes(answer.wall)
      || !palettes.includes(answer.roof) || typeof answer.name !== 'string' || !answer.name.trim()) return fallback;
  return { ...fallback, siteId: answer.siteId, name: answer.name.slice(0, 80),
    wall: answer.wall, roof: answer.roof, intent: String(answer.intent ?? fallback.intent).slice(0, 280),
    provider: answer.provider ?? 'architect' };
}

export async function buildStarterHouse(action, craft, camp, report, { design, narrate, gather = true } = {}) {
  const path = join(report, 'house-build.json');
  const prior = await readFile(path, 'utf8').then(JSON.parse).catch(() => null);
  if (prior?.status === 'verified' && same(prior.site?.bed, camp.bed)) return prior.camp;
  const begin = await action('observe');
  if (!safe(begin) || !camp.bed || Math.hypot(...coords(begin).map((axis, index) => axis - camp.bed[index])) > 9) return;
  const volume = await survey(action, camp.bed);
  const sites = surveyHouseSites(volume, camp.bed);
  const saved = prior?.site && same(prior.site.bed, camp.bed) ? prior : null;
  if ((!sites.length && !saved) || !volume?.cells || volume.stats?.unloadedChunks) return;

  const note = async (status, details) => {
    await writeFile(path + '.next', JSON.stringify({ status, ...details }, null, 2) + '\n');
    await rename(path + '.next', path);
  };
  let stock = counts((await action('get_inventory'))?.slots);
  const carriedWood = () => [...stock].reduce((sum, [item, n]) => sum + (plank.test(item) ? n : 0), 0);
  const target = starterHousePlanks();
  if (!saved && !gather && carriedWood() < target) return;
  await narrate?.('Objective', 'Gather wood and build a small house around Mushroom’s camp bed.');
  for (let round = 0; gather && !saved && carriedWood() < target && round < 16; round++) {
    if (!safe(await action('observe'))) return;
    if (!await ensurePlanks(action, craft, Math.min(target, carriedWood() + 4), undefined, { camp: camp.bed })) break;
    stock = counts((await action('get_inventory'))?.slots);
  }
  if (!saved && carriedWood() < target) {
    await note('gathering', { bed: camp.bed, wood: carriedWood(), needed: target });
    return;
  }

  const plan = saved?.plan ?? await designStarterHouse(sites, stock, design);
  const site = saved?.site ?? sites.find(candidate => candidate.id === plan?.siteId);
  if (!plan || !site) return;
  const { door, entrance, doorstep, walls, roof, window, inside } = houseGeometry(site.door, site.forward);
  const entries = { site, plan };
  await narrate?.('Design', `${plan.name}. ${plan.intent}`);
  const blocks = () => survey(action, site.bed).then(view => view?.cells && !view.stats?.unloadedChunks ? volumeMap(view) : null);
  const read = async pos => {
    const scan = await getBlocks(action, pos, [1, 1, 1]);
    return scan?.cells && !scan.stats?.unloadedChunks ? scan.cells[0]?.b ?? air : undefined;
  };
  const step = async pos => same(currentTile(await action('observe')), pos)
    || (await action('go_to', { pos, stopDistance: 0.4, maxTicks: 45 }))?.arrived;
  const chooseWood = async preferred => {
    const inventory = counts((await action('get_inventory'))?.slots);
    return inventory.get(preferred) ? preferred : [...inventory.keys()].find(item => plank.test(item));
  };
  const place = async (pos, material) => Boolean(material && await hold(action, material)
    && (await action('place_block', { pos })) && await read(pos) === material);

  const current = await blocks();
  if (!site.bedTiles.every(tile => current?.get(tile) === site.bedItem)) return;
  // Refill only the tile we were replacing before a disconnect, before walking across the floor.
  const pending = saved?.pendingFloor;
  if (pending && site.floor.some(pos => same(pos, pending)) && (current.get(key(pending)) ?? air) === air) {
    if (!hasDrySupport(site.foundation?.[key(pending)]) || !hasDrySupport(await read(up(pending, -1)))
        || !safe(await action('observe')) || await read(pending) !== air
        || !await place(pending, await chooseWood(plan.wall))) return;
  }
  if (saved?.status === 'awaiting light') {
    await lightOverworldShelter(action, craft);
    const updated = await blocks();
    const lit = inside.some(tile => [tile, up(tile)].some(pos => lamp.test(updated?.get(key(pos)) ?? '')));
    if (lit) await note('verified', { ...entries, features: { ...saved.features, lit }, camp: saved.camp });
    else await note('awaiting light', saved);
    return saved.camp;
  }
  await note('building', entries);
  let carriedDoor = [...stock.keys()].find(item => woodenDoor.test(item));
  if (!carriedDoor && !woodenDoor.test(current?.get(key(door)) ?? '')) {
    const recipe = [...stock].filter(([item, n]) => plank.test(item) && n >= 6)
      .map(([item]) => item.replace(/_planks$/, '_door')).find(item => woodenDoor.test(item));
    if (!recipe || !camp.table) return;
    const pose = await action('observe');
    if (!safe(pose)) return;
    const tableReach = Math.hypot(...coords(pose).map((axis, index) => axis - camp.table[index] - (index === 1 ? 0 : 0.5)));
    if (tableReach > 3.6 && !(await action('go_to', { pos: camp.table, stopDistance: 1.5, maxTicks: 45 }))?.arrived) return;
    if (!(await action('interact_block', { pos: camp.table }))?.success) return;
    try {
      await craft(recipe, 1);
      carriedDoor = recipe;
    } finally {
      await action('stop', { closeScreen: true });
    }
  }
  if (!safe(await action('observe')) || !await step(doorstep)) return;

  for (const pos of site.floor) {
    const before = await read(pos);
    if (!safe(await action('observe')) || before === undefined) return;
    if (plank.test(before)) continue;
    const surface = up(pos);
    if (same(currentTile(await action('observe')), surface)) {
      const next = inside.find(tile => !same(tile, surface) && !site.bedTiles.includes(key(tile)));
      if (!next || !await step(next)) return;
    }
    if (before !== (site.foundation?.[key(pos)] ?? before) || !hasDrySupport(before)
        || !hasDrySupport(await read(up(pos, -1)))) return;
    const material = await chooseWood(plan.wall);
    if (!material) return;
    await note('building', { ...entries, pendingFloor: pos });
    if (!(await action('break_block', { pos, maxTicks: 80 }))?.broken) return;
    if (!await place(pos, material)) {
      await place(pos, before === 'minecraft:grass_block' ? 'minecraft:dirt' : before);
      return;
    }
    await note('building', entries);
  }
  if (!await step(doorstep)) return;
  const glazing = [...stock.keys()].find(item => glass.test(item));
  for (const [tiles, preferred] of [[walls, plan.wall], [roof, plan.roof]]) {
    for (const pos of tiles) {
      const before = await read(pos);
      if (plank.test(before) || same(pos, window) && glass.test(before)) continue;
      if (before !== air || !safe(await action('observe'))) return;
      const material = glazing && same(pos, window) ? glazing : await chooseWood(preferred);
      if (!await place(pos, material)) return;
    }
  }
  if (await read(door) === air && !await place(door, carriedDoor)) return;
  if (!woodenDoor.test(await read(door) ?? '') || !woodenDoor.test(await read(up(door)) ?? '')) return;

  const house = { ...camp, door, entrance, home: plan.name };
  // Walk through and close the working door using the same native route used on later returns.
  if (!await leaveShelter(action, house) || !await enterShelter(action, { door, inside: doorstep }, { requireClosed: true })) {
    await note('door needs verification', entries);
    return;
  }
  await lightOverworldShelter(action, craft);
  const completed = await blocks();
  if (!completed) return;
  const lit = inside.some(tile => [tile, up(tile)].some(pos => lamp.test(completed.get(key(pos)) ?? '')));
  const features = {
    bed: site.bedTiles.every(tile => completed.get(tile) === site.bedItem),
    floor: site.floor.every(pos => plank.test(completed.get(key(pos)) ?? '')),
    walls: walls.every(pos => plank.test(completed.get(key(pos)) ?? '') || same(pos, window) && glass.test(completed.get(key(pos)) ?? '')),
    roof: roof.every(pos => plank.test(completed.get(key(pos)) ?? '')),
    door: woodenDoor.test(completed.get(key(door)) ?? '') && woodenDoor.test(completed.get(key(up(door))) ?? ''),
    window: glass.test(completed.get(key(window)) ?? ''),
    lit,
  };
  if (!features.bed || !features.floor || !features.walls || !features.roof || !features.door) return;
  await note(lit ? 'verified' : 'awaiting light', { ...entries, features, camp: house });
  await narrate?.('Result', lit ? 'Built a house with a working door, finished floor, roof, light, and our original bed.'
    : 'Built the house around our bed. It still needs a light.');
  return house;
}
