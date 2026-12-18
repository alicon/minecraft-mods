import { companionPrerequisiteError } from './expedition-invariants.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { breakVisible, hold, settleOnDryStep, usablePortalPickaxe } from './expedition-home.mjs';
import { recallNearbySeatedCompanion, showCompanionRecallFood, useEmptyHandOnCompanion } from './expedition-gear.mjs';
import { NETHER, withCompanion } from './expedition-nether.mjs';
import { dryStepKey, dryWaypoint, hasDrySupport } from './expedition-navigation.mjs';
import { CASTING_GROUND_COVER, castingPark, findPortalCastingSite, portalSiteBlock } from './expedition-portal-site.mjs';

const WATER_BUCKET = 'minecraft:water_bucket';
const LAVA_BUCKET = 'minecraft:lava_bucket';
const EMPTY_BUCKET = 'minecraft:bucket';
const OBSIDIAN = 'minecraft:obsidian';
const PORTAL = 'minecraft:nether_portal';
const DOG = 'mushroom_yorkie:mushroom_yorkie';
const FRAME_CELLS = 10;
const FORM_MATERIAL = /^minecraft:(?:dirt|coarse_dirt|cobblestone|cobbled_deepslate|andesite|diorite|granite|tuff|netherrack)$/;
const SOIL = /^minecraft:(?:dirt|coarse_dirt)$/;
const LOOSE_FLOOR = /^minecraft:(?:sand|red_sand|gravel|suspicious_sand|suspicious_gravel)$/;
const AIR = /^minecraft:(?:air|cave_air|void_air)$/;
const FORM_CELLS = 135;
const FRAME_ROWS = [[0, 1], [-1, 2], [-1, 2], [-1, 2], [0, 1]];
const feet = ({ position }) => [position.x, position.y, position.z].map(Math.floor);
const sameCell = (a, b) => String(a) === String(b);
const difference = (to, from) => to.map((value, axis) => value - from[axis]);

async function readBoundary(directory, name) {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      return await readFile(join(directory, name), 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await setTimeout(170);
  }
  throw new Error('The native casting fixture did not reach ' + name);
}

function position(line) {
  const pos = line.trim().split(',').map(Number);
  assert.ok(pos.length === 3 && pos.every(Number.isInteger), 'Invalid casting fixture position');
  return pos;
}

async function observeBlock(action, pos) {
  const view = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
  assert.ok(view?.cells && !view.stats?.unloadedChunks, 'The native mold block was not loaded');
  const block = view.cells[0]?.b;
  return !block || AIR.test(block) ? 'minecraft:air' : block;
}

async function hasItem(action, item) {
  return (await action('get_inventory')).slots.some(stack => stack.id === item);
}

async function walkToMold(action, target) {
  const player = await action('observe');
  assert.ok(player.inWorld && !player.dead && !player.inWater && !player.onFire && player.health === 20,
    'The casting player left safe dry ground');
  const here = [player.position.x, player.position.y, player.position.z].map(Math.floor);
  if (String(here) === String(target)) return;
  const move = await action('go_to', { pos: target, stopDistance: 0.3, maxTicks: 65 });
  assert.ok(move?.arrived && await settleOnDryStep(action, target), 'Could not settle on the dry casting stance');
}

export function hasPortalCastingSupplies({ slots }) {
  const blocks = slots.reduce((sum, stack) => sum + (FORM_MATERIAL.test(stack.id) ? stack.count : 0), 0);
  return blocks >= FORM_CELLS && slots.some(stack => stack.id === WATER_BUCKET)
    && Boolean(usablePortalPickaxe({ slots }));
}

export async function verifyCastingCampStay(action, uuid, [x, y, z]) {
  const view = await action('get_entities', { type: DOG, radius: 32 });
  const dog = view?.entities?.find(entity => entity.uuid === uuid);
  if (dog?.sitting !== true || dog.sleeping !== false
      || Math.abs(dog.pos[1] - y) > 0.25 || !(Math.hypot(dog.pos[0] - x, dog.pos[2] - z) <= 1.5)) {
    throw await companionPrerequisiteError(uuid, 'The original Mushroom left his safe casting stay', ['M1-exists', 'M7-stay']);
  }
  if (!(dog.health >= 9)) {
    throw await companionPrerequisiteError(uuid, 'The original Mushroom needs care before casting can continue', ['M6-care']);
  }
  // nDjnb2: solid ground under the dog does not rule out runoff through his body.
  if (!await dryCastingFootprint(action, dog.pos)) {
    throw await companionPrerequisiteError(uuid, 'Mushroom lost dry footing beside the casting bank', ['M5-stuck']);
  }
  return dog;
}

async function useBucket(action, item, pos) {
  if (item === LAVA_BUCKET) {
    const hit = await castingAimHit(action, pos);
    assert.ok(hit?.pos && sameCell(hit.pos, pos) && hit.face === 'up',
      `Could not aim the lava at the casting cell above ${pos}`);
  } else {
    await action('look', { at: pos });
  }
  await hold(action, item);
  await action('use_item');
}

function support([x, y, z]) {
  return [x, y - 1, z];
}

async function waitForBlock(action, pos, block) {
  for (let poll = 0; poll < 25; poll++) {
    if (await observeBlock(action, pos) === block) return;
    await setTimeout(130);
  }
  assert.equal(await observeBlock(action, pos), block, `The casting cell at ${pos} did not become ${block}`);
}

// The caller verifies the work tiles and supplies ordinary movement between
// them. A carved or walled well can wet the target before the lava arrives.
export async function castPortalCell(action, { target, well, sources, toWell, toLava, toSource, toTarget, openGate,
  triedIntakes = new Set() }) {
  const initialWell = await observeBlock(action, well);
  const initialTarget = await observeBlock(action, target);
  if (initialWell === 'minecraft:air') {
    assert.equal(initialTarget, 'minecraft:air', 'The casting cell was already occupied');
    await toWell();
    await useBucket(action, WATER_BUCKET, support(well));
    assert.ok(await hasItem(action, EMPTY_BUCKET) && await observeBlock(action, well) === 'minecraft:water',
      'The bucket did not fill the water well');
  } else {
    assert.equal(initialWell, 'minecraft:water', 'The water well was already occupied');
    assert.equal(initialTarget, openGate ? 'minecraft:air' : 'minecraft:water',
      'The prepared mold could not be resumed safely');
  }
  if (!openGate) await waitForBlock(action, target, 'minecraft:water');

  if (!await hasItem(action, LAVA_BUCKET)) {
    assert.ok(await hasItem(action, EMPTY_BUCKET), 'The casting player has no empty bucket');
    await toLava();
    // BniDvY: flowing lava still reads as lava. Try unused routes first,
    // retaining old positions as fallbacks if a previous scoop missed.
    const tried = pos => triedIntakes.has(String(pos));
    for (const pos of [...sources.filter(pos => !tried(pos)), ...sources.filter(tried)]) {
      if (await observeBlock(action, pos) !== 'minecraft:lava') continue;
      await toSource?.(pos);
      await useBucket(action, EMPTY_BUCKET, pos);
      triedIntakes.add(String(pos));
      if (await hasItem(action, LAVA_BUCKET)) break;
    }
  }
  assert.ok(await hasItem(action, LAVA_BUCKET), 'Could not scoop a reachable lava source');

  await toTarget();
  const castingWater = await observeBlock(action, well);
  if (castingWater === 'minecraft:ice') {
    // Water left behind during a one-bucket lava trip can freeze in cold weather.
    assert.ok((await breakVisible(action, well, undefined, { requirePickaxe: true }))?.broken,
      'Could not clear ice from the casting well');
    await waitForBlock(action, well, 'minecraft:water');
    if (!openGate) await waitForBlock(action, target, 'minecraft:water');
  } else {
    assert.equal(castingWater, 'minecraft:water', 'The casting water was lost');
  }
  if (!openGate) assert.equal(await observeBlock(action, target), 'minecraft:water', 'The target is no longer wet');
  await useBucket(action, LAVA_BUCKET, support(target));
  assert.ok(await hasItem(action, EMPTY_BUCKET), 'The lava bucket did not empty into the mold');
  if (openGate) {
    assert.equal(await observeBlock(action, target), 'minecraft:lava', 'The gated cell did not fill with lava');
    await openGate();
  }
  await waitForBlock(action, target, OBSIDIAN);

  await toWell();
  await useBucket(action, EMPTY_BUCKET, well);
  assert.ok(await hasItem(action, WATER_BUCKET), 'Could not reclaim the water for the next casting cell');
  return target;
}

async function safeCastingPlayer(action, options, defenseChecks = 0) {
  for (let check = 0; ; check++) {
    const player = await action('observe', undefined, check ? { deferAvatarSkill: true } : options);
    assert.ok(player?.inWorld && !player.dead && !player.inWater && !player.inLava && !player.onFire
      && player.dimension === 'minecraft:overworld' && player.health >= 14, 'The open lava casting site became unsafe');
    if (!player.threats?.some(threat => threat.distance <= 8)) return player;
    // Observe runs companion defense every six ticks. Let an active interception
    // finish before resuming a walk. Never retry a cut or bucket use here.
    assert.ok(check < defenseChecks && action.defendingCompanion?.(), 'The open lava casting site became unsafe');
    await setTimeout(320);
  }
}

class CastingRouteError extends Error {}

export async function walkToCastingTile(action, tile) {
  const checkApproach = options => safeCastingPlayer(action, options, 3);
  const player = await checkApproach();
  if (sameCell(feet(player), tile) && player.onGround) return;
  const walk = () => action('go_to', { pos: tile, stopDistance: 0.3, maxTicks: 50 });
  let result = await walk();
  let reachedLanding = false;
  const inspect = async (name, args) => {
    if (name === 'observe') {
      // A queued look skill can walk away between the grounded samples.
      const current = await checkApproach({ deferAvatarSkill: true });
      reachedLanding ||= current.onGround && sameCell(feet(current), tile);
      return current;
    }
    // The walker can arrive horizontally while the player's hitbox still
    // overlaps the higher stair. Only center within a verified dry column.
    if (name !== 'move' || !result?.arrived || result.reason) return;
    const current = await checkApproach();
    const [x, y, z] = tile;
    if (!current.onGround || !sameCell(feet(current), [x, y + 1, z])) return;
    const terrain = await action('get_blocks', { center: tile, size: [1, 5, 1], format: 'json' });
    if (!terrain?.cells || terrain.stats?.unloadedChunks) return;
    const column = terrain.cells.filter(cell => cell.x === x && cell.z === z);
    if (hasDrySupport(column.find(cell => cell.y === y - 1)?.b)
        && column.every(cell => cell.y < y || cell.y > y + 2 || AIR.test(cell.b))) {
      await action(name, args);
    }
  };
  if (await settleOnDryStep(inspect, tile, setTimeout, true, 14)) return;
  const pausedForMushroom = result?.reason === 'interrupted: regrouped with Mushroom';
  // The player can land after the bridge result and be moved before settling.
  const observedArrival = reachedLanding && result?.reason !== 'lava ahead, stopped';
  if (pausedForMushroom || result?.arrived || observedArrival) {
    const current = await checkApproach();
    // A handoff after arrival can move the player before the dry footing check.
    if (pausedForMushroom || !sameCell(feet(current), tile)) {
      result = await walk();
      if (await settleOnDryStep(inspect, tile, setTimeout, true, 14)) return;
    }
  }
  if (result?.reason === 'lava ahead, stopped') {
    const rejectedSteps = new Set();
    for (let attempt = 0; attempt < 12; attempt++) {
      const center = feet(await checkApproach());
      const volume = await action('get_blocks', { center, size: [29, 13, 29], format: 'json' });
      if (!volume?.cells || volume.stats?.unloadedChunks) break;
      const waypoint = dryWaypoint(volume.cells, center, [], tile, 'surface', rejectedSteps, undefined, [tile]);
      if (!waypoint) break;
      const approach = await action('go_to', { pos: waypoint, stopDistance: 0.3, maxTicks: 50 });
      if (await settleOnDryStep(inspect, waypoint, setTimeout, true, 14)) {
        if (sameCell(waypoint, tile)) return;
      } else {
        rejectedSteps.add(dryStepKey(center, waypoint));
        if (approach?.reason) result = approach;
      }
    }
  }
  const blocked = result?.reason?.match(/blocked by (minecraft:\w+_leaves) at (-?\d+),(-?\d+),(-?\d+) \(head\)/);
  if (blocked) {
    const leaf = blocked.slice(2).map(Number);
    const [x, y, z] = tile;
    const current = await checkApproach();
    if (current.onGround && feet(current)[1] === y + 1 && sameCell(leaf, [x, y + 2, z])
        && await observeBlock(action, leaf) === blocked[1] && (await breakVisible(action, leaf))?.broken) {
      await checkApproach();
      result = await walk();
      if (await settleOnDryStep(inspect, tile, setTimeout, true, 14)) return;
    }
  }
  throw new CastingRouteError(`Could not settle on the dry casting route at ${tile}: ${result?.reason ?? 'unsupported footing'}`);
}

async function clearCastingGroundCover(action, pos, cover) {
  // A reported break can leave cover in place, and thin cover can occupy
  // just one corner. Verify the same block before each attempt on the cell.
  for (const offset of [null, [0.5, 0.5], [0.77, 0.77], [0.23, 0.23], [0.23, 0.77], [0.77, 0.23]]) {
    const observed = await observeBlock(action, pos);
    if (observed === 'minecraft:air') return;
    if (observed !== cover) break;
    const { position } = await safeCastingPlayer(action);
    let aim;
    if (offset) {
      const dx = pos[0] + offset[0] - position.x;
      const dz = pos[2] + offset[1] - position.z;
      const dy = pos[1] + 0.14 - position.y - 1.62;
      aim = { yaw: Math.atan2(-dx, dz) * 180 / Math.PI, pitch: -Math.atan2(dy, Math.hypot(dx, dz)) * 180 / Math.PI };
    }
    if ((await breakVisible(action, pos, aim, { expectedBlock: cover }))?.broken) await setTimeout(130);
  }
  assert.equal(await observeBlock(action, pos), 'minecraft:air', `Could not clear ground cover at ${pos}`);
}

async function castingAimHit(action, target) {
  const inspect = async () => {
    await action('look', { at: target });
    await setTimeout(80);
    return (await safeCastingPlayer(action)).crosshair;
  };
  const hit = await inspect();
  if (hit?.pos && CASTING_GROUND_COVER.test(hit.block)
      && Math.hypot(...hit.pos.map((coordinate, axis) => coordinate - target[axis])) <= 3
      && await observeBlock(action, hit.pos) === hit.block) {
    // Weather can add a thin layer to a form that was clear when we built it.
    await clearCastingGroundCover(action, hit.pos, hit.block);
    return inspect();
  }
  return hit;
}

async function clearCastingFormBlock(action, form, pos) {
  await safeCastingPlayer(action);
  const item = form.get(String(pos));
  assert.ok(item, 'Only temporary casting form blocks may be removed');
  assert.ok(matchesFormBlock(item, await observeBlock(action, pos)), `Casting form changed at ${pos}`);
  const hit = (await castingAimHit(action, pos))?.pos;
  assert.ok(hit && sameCell(hit, pos), `Could not clear the mold at ${pos}`);
  if (!SOIL.test(item)) {
    const stock = await action('get_inventory');
    const pick = stock.slots.find(stack => stack.id.endsWith('_pickaxe'));
    assert.ok(pick, 'Missing the pickaxe for the casting form');
    if (stock.mainHand?.id !== pick.id) await hold(action, pick.id);
  }
  assert.ok((await breakVisible(action, pos))?.broken, `Could not clear the mold at ${pos}`);
  form.delete(String(pos));
}

function matchesFormBlock(placed, observed) {
  return placed === observed || placed === 'minecraft:dirt' && observed === 'minecraft:grass_block';
}

async function loadResumedCastingForm(action, site, at, { layer, column, form }) {
  assert.ok(Number.isInteger(layer) && FRAME_ROWS[layer]?.includes(column), 'Saved casting cell does not belong to the frame');
  const [x, y, z] = site.origin;
  const volume = await action('get_blocks', { center: [x, y + 2, z], size: [19, 13, 19], format: 'json' });
  assert.ok(volume?.cells && !volume.stats?.unloadedChunks, 'Saved casting mold is outside loaded terrain');
  const blocks = new Map(volume.cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
  const tracked = new Map(form);
  const expected = new Set();
  const current = [at(column, layer), at(column, layer, -1)].map(String);
  for (let height = 0; height <= layer; height++) {
    const completed = height < layer ? FRAME_ROWS[height] : FRAME_ROWS[height].slice(0, FRAME_ROWS[height].indexOf(column));
    const obsidian = new Set(completed.map(across => String(at(across, height))));
    for (const target of obsidian) assert.equal(blocks.get(target), OBSIDIAN, `Missing saved obsidian at ${target}`);
    for (let across = -2; across <= 3; across++) {
      for (const depth of [-2, -1, 0]) {
        const key = String(at(across, height, depth));
        if (!obsidian.has(key) && !current.includes(key)) expected.add(key);
      }
    }
    for (let across = -6 + height; across <= 2; across++) expected.add(String(at(across, height, 1)));
  }
  assert.equal(tracked.size, expected.size, 'Saved casting form has missing or unknown blocks');
  for (const key of expected) {
    const item = tracked.get(key);
    assert.ok(FORM_MATERIAL.test(item ?? '') && matchesFormBlock(item, blocks.get(key)), `Saved casting form changed at ${key}`);
  }
  return tracked;
}

export async function openCastPortalForm(action, site, form) {
  const at = (column, height, row = 0) => portalSiteBlock(site, column, height, row);
  const openingColumns = [0, 1].map(column => [
    ...FRAME_ROWS.map((_, height) => at(column, height, 1)),
    ...[1, 2, 3].map(height => at(column, height)),
  ]);
  const removable = new Set(openingColumns.flat().map(String));
  await walkToCastingTile(action, at(-7, 0, 2));
  for (const column of [0, 1]) {
    await walkToCastingTile(action, at(column, 0, 2));
    for (const target of openingColumns[column]) {
      while (removable.has(String(target))) {
        const hit = (await castingAimHit(action, target))?.pos;
        assert.ok(hit && removable.has(String(hit)), `The mold at ${target} is outside the verified break line`);
        // Either end of the column can be occluded from ground level. Remove
        // the actual blocker only when it is part of the recorded opening mold.
        await clearCastingFormBlock(action, form, hit);
        removable.delete(String(hit));
      }
    }
  }
}

export async function waitForCastingPark(action, uuid, [x, y, z], {
  wait = setTimeout, canPark = null,
} = {}) {
  let nearest = Infinity;
  let lastSample = 12;
  for (let sample = 0; sample <= lastSample; sample++) {
    const dog = (await action('get_entities', { type: DOG, radius: 16 }))?.entities
      .find(entity => entity.uuid === uuid && entity.health >= 9 && Math.abs(entity.pos[1] - y) <= 0.25);
    const distance = dog ? Math.hypot(dog.pos[0] - x - 0.5, dog.pos[2] - z - 0.5) : Infinity;
    if (dog && distance <= 1.5 && (!canPark || await canPark(dog.pos))) return dog;
    if (dog && distance <= 3.5 && dog.distance <= 3.5 && canPark && await canPark(dog.pos)) return dog;
    // Give a dog still coming onto the bank time to finish instead of
    // walking away and committing both of us to another casting site.
    if (distance + 0.5 < nearest) {
      nearest = distance;
      lastSample = Math.min(32, sample + 12);
    }
    if (sample < lastSample) await wait(250);
  }
  return undefined;
}

// OvAuyU: a paw shifted across a tile boundary after the sit click. Drop
// only the affected routes, provided the frame can still be completed.
export function clearCastingIntakes(site, [x, y, z], remaining = FRAME_CELLS) {
  if (!site.sources?.length) return site;
  const occupied = new Set();
  for (const dx of [-0.4, 0.4]) {
    for (const dz of [-0.4, 0.4]) {
      occupied.add(String([Math.floor(x + dx), Math.round(y), Math.floor(z + dz)]));
    }
  }
  const sources = site.sources.filter(source => !source.path?.some(tile => occupied.has(String(tile))));
  if (sources.length === site.sources.length) return site;
  return sources.length >= remaining ? { ...site, sources } : null;
}

export async function safeNearbyCastingPark(action, site, parking, pos) {
  const [x, , z] = pos.map(Math.floor);
  const [dx, dz] = site.front;
  // Keep Mushroom at least as far forward of the mold as the planned stay.
  if (Math.abs(pos[1] - parking[1]) > 0.25 || (x - parking[0]) * dx + (z - parking[2]) * dz < 0) return false;
  const intakeTiles = new Set((site.sources ?? []).flatMap(source => (source.path ?? []).map(String)));
  return dryCastingFootprint(action, pos, intakeTiles);
}

async function dryCastingFootprint(action, pos, intakeTiles = new Set()) {
  const [x, y, z] = [Math.floor(pos[0]), Math.round(pos[1]), Math.floor(pos[2])];
  const terrain = await action('get_blocks', { center: [x, y, z], size: [9, 7, 9], format: 'json' });
  if (!terrain?.cells || terrain.stats?.unloadedChunks) return false;
  const blocks = new Map(terrain.cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
  const [px, , pz] = pos;
  // Check all four corners of the dog's footprint so the stay can be
  // completed in place even when Mushroom approaches along a ledge (#773).
  for (const ox of [-0.4, 0.4]) {
    for (const oz of [-0.4, 0.4]) {
      const bx = Math.floor(px + ox);
      const bz = Math.floor(pz + oz);
      if (intakeTiles.has(String([bx, y, bz]))) return false;
      const floor = blocks.get(String([bx, y - 1, bz]));
      if (!hasDrySupport(floor)) return false;
      if (LOOSE_FLOOR.test(floor) && !hasDrySupport(blocks.get(String([bx, y - 2, bz])))) return false;
      const body = blocks.get(String([bx, y, bz]));
      if (body && !AIR.test(body) && !CASTING_GROUND_COVER.test(body)) return false;
      const head = blocks.get(String([bx, y + 1, bz]));
      if (head && !AIR.test(head) && !CASTING_GROUND_COVER.test(head)) return false;
    }
  }
  return !terrain.cells.some(cell => cell.b === 'minecraft:lava'
    && Math.hypot(cell.x + 0.5 - px, cell.z + 0.5 - pz) < 4);
}

// The prepared bank measures casting. A nearby ruin cannot stand in for the mold.
export function verifyCastAtBank(view, site) {
  assert.ok(view?.cells && !view.stats?.unloadedChunks, 'The cast frame survey was incomplete');
  const cells = new Map(view.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const at = (column, layer) => portalSiteBlock(site, column, layer, 0);
  for (const [layer, columns] of FRAME_ROWS.entries()) {
    for (const column of columns) {
      const pos = at(column, layer);
      assert.equal(cells.get(String(pos)), OBSIDIAN, `Missing cast obsidian at ${pos}`);
    }
  }
  for (const column of [0, 1]) {
    for (const layer of [1, 2, 3]) {
      const pos = at(column, layer);
      const block = cells.get(String(pos));
      assert.ok(!block || AIR.test(block), `The unlit frame opening is obstructed at ${pos}`);
    }
  }
  return { position: at(0, 1), axis: site.front[0] ? 'z' : 'x' };
}

export async function castPreparedBank(action, companionUuid) {
  assert.ok(companionUuid, 'Missing the original casting companion');
  const player = await safeCastingPlayer(action);
  assert.ok(hasPortalCastingSupplies(await action('get_inventory')), 'Missing supplies for the prepared mold');
  const dogs = await action('get_entities', { type: DOG, radius: 32 });
  const dog = dogs.entities.find(entity => entity.uuid === companionUuid);
  const [x, y, z] = feet(player);
  const terrain = await action('get_blocks', { center: [x, y + 2, z], size: [29, 13, 29], format: 'json' });
  const site = findPortalCastingSite(terrain, player, dog?.health >= 9 && !dog.sitting ? dog.pos : undefined);
  assert.ok(site, 'No safe casting site at the prepared lava bank');
  const report = (action, evidence) => console.log(JSON.stringify({ at: new Date().toISOString(), action, evidence }));
  report('portal_pool_site', { origin: site.origin, front: site.front, sources: site.sources.length });
  const opening = await castPortalOnDryBank(action, site, { companionUuid, report });
  assert.ok(opening, `Could not park Mushroom at the selected casting bank ${site.origin}`);
  return finishPreparedCast(action, site, opening);
}

export async function finishPreparedCast(action, site, opening) {
  const view = await action('get_blocks', { center: opening, size: [9, 9, 9], format: 'json' });
  const goal = verifyCastAtBank(view, site);
  // The native finish screenshot otherwise points down at the recalled dog.
  await action('look', { at: portalSiteBlock(site, 0, 2, 0) });
  return goal;
}

export async function castPortalOnDryBank(action, site, { companionUuid, report = () => {}, resume, onPrepared } = {}) {
  const at = (column, height, row = 0) => portalSiteBlock(site, column, height, row);
  const departure = at(-7, 0, 1);
  const parking = [at(-7, 0, 2), at(-7, 0, 3), at(-7, 0, 4)];
  let stayAt;
  const triedIntakes = new Set();
  const verifyCampStay = () => companionUuid && verifyCastingCampStay(action, companionUuid, stayAt);
  const form = resume ? await loadResumedCastingForm(action, site, at, resume) : new Map();
  let placed = 0;

  const safePlayer = () => safeCastingPlayer(action);
  const walk = tile => walkToCastingTile(action, tile);

  async function attemptPlacement(pos) {
    await safePlayer();
    const present = await observeBlock(action, pos);
    if (CASTING_GROUND_COVER.test(present)) {
      await clearCastingGroundCover(action, pos, present);
    } else {
      assert.equal(present, 'minecraft:air', `The new casting form block is already occupied at ${pos}`);
    }
    const stock = await action('get_inventory');
    const item = stock.slots.find(stack => stack.id === stock.mainHand?.id && FORM_MATERIAL.test(stack.id))
      ?? stock.slots.find(stack => FORM_MATERIAL.test(stack.id));
    assert.ok(item, 'The construction blocks ran out while forming the casting mold');
    if (stock.mainHand?.id !== item.id) await hold(action, item.id);
    return { item, result: await action('place_block', { pos }) };
  }

  async function place(pos, stance) {
    let { item, result } = await attemptPlacement(pos);
    if (result?.reason === 'out_of_range' && !sameCell(feet(await safePlayer()), stance)) {
      // The watcher can hand back after the walk and before the placement.
      await walk(stance);
      ({ item, result } = await attemptPlacement(pos));
    }
    assert.equal(result?.blockAtPos, item.id, `Could not form a solid mold block at ${pos}: ${result?.reason ?? ''}`);
    form.set(String(pos), item.id);
    placed++;
  }

  const clear = pos => clearCastingFormBlock(action, form, pos);

  async function route(tiles) {
    if (!tiles.length) return;
    await walk(tiles[0]);
    for (let step = 1; step < tiles.length; step++) {
      const direction = difference(tiles[step], tiles[step - 1]);
      const flat = direction[1] === 0 && Math.abs(direction[0]) + Math.abs(direction[2]) === 1;
      let end = step;
      while (flat && end < step + 4 && tiles[end + 1]
          && sameCell(difference(tiles[end + 1], tiles[end]), direction)) end++;
      await walk(tiles[end]);
      step = end;
    }
  }

  function climb(layer) {
    return Array.from({ length: layer + 1 }, (_, step) => at(-6 + step, step + 1, 1));
  }

  if (companionUuid && !resume?.stayAt) await showCompanionRecallFood(action);
  await route(site.path);
  if (companionUuid && resume?.stayAt) {
    const seated = await verifyCastingCampStay(action, companionUuid, resume.stayAt);
    site = clearCastingIntakes(site, seated.pos, resume.remaining);
    assert.ok(site, 'Too few routes clear of Mushroom to resume casting');
    stayAt = seated.pos;
  } else if (companionUuid) {
    await route(parking);
    const park = castingPark(site);
    const [x, y, z] = park;
    const waitForDog = () => waitForCastingPark(action, companionUuid, park,
      { canPark: pos => safeNearbyCastingPark(action, site, park, pos) });
    let dog = await waitForDog();
    if (!dog && sameCell(feet(await safePlayer()), parking.at(-1))) {
      // twMIlm: following can stop one tile shy of the safe stay. Draw
      // Mushroom forward once without relaxing his clearance or losing our route.
      const step = at(-7, 0, 5);
      const center = [step[0] + 0.5, step[1], step[2] + 0.5];
      if (await safeNearbyCastingPark(action, site, park, center)) {
        await walk(step);
        parking.push(step);
        dog = await waitForDog();
      }
    }
    if (!dog || typeof dog.sitting !== 'boolean' || dog.sleeping) {
      return null;
    }
    let parked = dog.sitting;
    if (!parked) {
      parked = await useEmptyHandOnCompanion(action, companionUuid, { inPlace: true });
      if (!parked) {
        // DeCkzr: if Mushroom drifted slightly beyond arm's reach during the click, take one checked step and retry (#773).
        const latest = (await action('get_entities', { type: DOG, radius: 16 }))?.entities?.find(e => e.uuid === companionUuid);
        if (latest && !latest.sitting && await safeNearbyCastingPark(action, site, park, latest.pos)) {
          await action('go_to', { entityId: latest.id, stopDistance: 2.2, maxTicks: 30 }).catch(() => null);
          parked = await useEmptyHandOnCompanion(action, companionUuid, { inPlace: true });
        }
      }
    }
    if (!parked) return null;
    await setTimeout(250);
    // Record the real seated pose after verifying that the actual bank footprint is safe (#773).
    const alternate = Math.hypot(dog.pos[0] - x - 0.5, dog.pos[2] - z - 0.5) > 1.5;
    const seated = await verifyCastingCampStay(action, companionUuid,
      alternate ? dog.pos : [x + 0.5, y, z + 0.5]);
    site = clearCastingIntakes(site, seated.pos);
    if (!site || !await safeNearbyCastingPark(action, site, park, seated.pos)) {
      throw await companionPrerequisiteError(companionUuid, 'Mushroom could not settle clear of the casting work', ['M7-stay']);
    }
    stayAt = seated.pos;
    await route([...parking].reverse().concat([departure]));
  }
  for (const [layer, columns] of FRAME_ROWS.entries()) {
    if (resume && layer < resume.layer) continue;
    const resumedLayer = layer === resume?.layer;
    // The previous level supports the new layer. Fill the far wall before
    // the sockets and leave the front clear until their floors are in place.
    if (!resumedLayer) {
      // Both ends share a stance with their neighbor. Build each outer column
      // first so the inner wall cannot hide thin snow on the far corner.
      for (const column of [-2, -1, 0, 1, 3, 2]) {
        const stance = at(Math.max(-1, Math.min(2, column)), layer, 1);
        await walk(stance);
        for (const row of [-2, -1, 0]) await place(at(column, layer, row), stance);
      }
      for (let column = -6 + layer; column <= 2; column++) {
        const current = at(column, layer, 1);
        const landing = at(column, layer + 1, 1);
        let support = await observeBlock(action, current);
        if (!FORM_MATERIAL.test(support)) {
          try {
            await walk(current);
          } catch (error) {
            if (!(error instanceof CastingRouteError)) throw error;
            support = await observeBlock(action, current);
            if (!FORM_MATERIAL.test(support)) throw error;
          }
        }
        if (FORM_MATERIAL.test(support)) {
          // A handoff can fill a planned stair before or during the walk.
          await walk(landing);
          assert.equal(await observeBlock(action, current), support, `The casting step changed at ${current}`);
          form.set(String(current), support);
          continue;
        }
        await place(current, current);
        const checkLanding = (name, args) => action(name, args, { deferAvatarSkill: true });
        if (!await settleOnDryStep(checkLanding, landing, setTimeout, true, 14)) {
          // A watcher can hand back away from the scaffold just after placement.
          assert.equal(await observeBlock(action, current), form.get(String(current)),
            `The new casting step changed at ${current}`);
          await walk(landing);
        }
      }
    }
    for (const column of columns.slice(resumedLayer ? columns.indexOf(resume.column) : 0)) {
      const stance = at(column, layer + 1, 1);
      const target = at(column, layer);
      const well = at(column, layer, -1);
      if (resumedLayer && column === resume.column) {
        const player = await safePlayer();
        if (!sameCell(feet(player), stance) || !player.onGround) await route([departure, ...climb(layer), stance]);
      } else {
        await walk(stance);
        // nDjnb2: Mushroom moved between the two cuts. Retain a fresh
        // footprint survey before each cut, including the first one.
        await verifyCampStay();
        await clear(well);
        await verifyCampStay();
        await clear(target);
      }
      if (onPrepared) {
        const completed = FRAME_ROWS.slice(0, layer).reduce((sum, row) => sum + row.length, 0) + columns.indexOf(column);
        const checkpoint = { layer, column, form: [...form], remaining: FRAME_CELLS - completed };
        if (stayAt) checkpoint.stayAt = stayAt;
        await onPrepared(checkpoint, async operation => {
          const stairs = climb(layer);
          await route([...stairs].reverse().concat([departure]));
          await operation();
          await route([...stairs, stance]);
        });
      }
      const sources = new Map(site.sources.map(source => [String(source.pos), source]));
      let intake;
      const guardedAction = async (name, args) => {
        if (name === 'use_item') {
          await safePlayer();
          await verifyCampStay();
        }
        return action(name, args);
      };
      await castPortalCell(guardedAction, {
        target, well, triedIntakes, sources: site.sources.map(source => source.pos),
        toWell: () => walk(stance),
        toLava: () => route([...climb(layer).reverse(), departure]),
        toSource: async pos => {
          if (intake) await route([...intake.path].reverse());
          intake = sources.get(String(pos));
          await route(intake.path);
        },
        toTarget: async () => {
          if (intake) {
            await route([...intake.path].reverse());
            await route([...climb(layer), stance]);
          } else {
            await walk(stance);
          }
        },
      });
      await waitForBlock(action, well, 'minecraft:air');
      await place(well, stance);
      await verifyCampStay();
      await report('portal_pool_cast_block', { target, layer, column });
    }
  }

  await route([...climb(FRAME_ROWS.length - 1).reverse(), departure]);
  await openCastPortalForm(action, site, form);
  if (companionUuid) {
    await route(parking);
    if (!await recallNearbySeatedCompanion(action, companionUuid)) {
      throw await companionPrerequisiteError(companionUuid, 'Could not recall Mushroom on the dry bank',
        ['M1-exists', 'M2-identity', 'M7-stay']);
    }
  }
  await report('portal_pool_form_complete', { opening: at(0, 1), placed });
  return at(0, 1);
}

async function castCell(action, origin) {
  const at = (x, y = 0, z = 0) => [origin[0] + x, origin[1] + y, origin[2] + z];
  const stance = x => walkToMold(action, at(x, 1, -1));
  return castPortalCell(action, {
    target: at(2), well: at(0), sources: [at(4)],
    toWell: () => stance(0), toLava: () => stance(4), toTarget: () => stance(2),
    openGate: async () => {
      await stance(1);
      await hold(action, 'minecraft:iron_pickaxe');
      assert.ok((await breakVisible(action, at(1)))?.broken, 'The fluid gate did not open');
    },
  });
}

export async function castFixturePortal(action, directory, status, report) {
  for (let index = 0; index < FRAME_CELLS; index++) {
    const mold = position(await readBoundary(directory, 'casting-cell-' + index));
    const cast = await castCell(action, mold);
    await report('cast_portal_cell', { index, pos: cast });
    await status('cast-confirmed-' + index);
  }

  const opening = position(await readBoundary(directory, 'casting-final-opening'));
  const dog = (await readBoundary(directory, 'casting-companion')).trim();
  assert.match(dog, /^[0-9a-f-]{36}$/i, 'Missing the original dog for the crossing');
  await hold(action, 'minecraft:flint_and_steel');
  await action('interact_block', { pos: [opening[0], opening[1] - 1, opening[2]], face: 'up' });
  for (let poll = 0; poll < 20 && await observeBlock(action, opening) !== PORTAL; poll++) {
    await setTimeout(150);
  }
  assert.equal(await observeBlock(action, opening), PORTAL, 'The cast frame did not light');
  await status('cast-frame-lit');
  assert.equal(await readBoundary(directory, 'cast-approved-crossing'), 'true');

  await action('set_reflexes', { autoDefend: false, chargeRanged: false });
  await action('go_to', { pos: opening, stopDistance: 0.3, maxTicks: 45 });
  const entered = await withCompanion(action, NETHER, dog);
  assert.ok(await hasItem(action, WATER_BUCKET), 'The bucket did not arrive in the Nether');
  await report('cast_portal_crossed', { dog, dimension: entered.dimension, tick: entered.gameTime });
}
