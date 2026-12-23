import { mobRoute, mobPathEnabled } from './mob-path.mjs';
import { withScentTargets } from './expedition-scent-follow.mjs';
import { ExpeditionStall } from './expedition-checkpoint.mjs';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import {
  breakVisible, descendQuarry, dogMealCount, feedAdoptedDog, hold, lootRouteChest, needsVerticalStair, onPlacedFooting, recordStrongholdDrop, recoverWalkRoute,
  regroupExpeditionCompanion, retreatFromNearbyMob, settleOnDryStep, stepOut, strongholdFeet, takeWalkOpening, tunnelTowardCompanion, walkNeedsStair,
} from './expedition-home.mjs';
import { canOpenPassage, useShelterDoor } from './expedition-shelter.mjs';
import { DOORWAY_OBSTRUCTION, dryStepKey, dryWaypoint, gap, hasDrySupport, hasStrongholdSupport, isQuarryHazard, planStrongholdScout, STRONGHOLD_MASONRY } from './expedition-navigation.mjs';
import { OVERWORLD, withCompanion } from './expedition-nether.mjs';
import { watchThrownEye } from './expedition-eye-route.mjs';
import { creditScentTravel, observeWalk, resetWalkProgress, setWalkHandoffGoal, takeStalledHandoff, walkTowardGoal, withWalkHandoff } from './walk-progress.mjs';

const FRAME = 'minecraft:end_portal_frame';
const PORTAL = 'minecraft:end_portal';
const END = 'minecraft:the_end';
const EYE = 'minecraft:ender_eye';
const POWDER = 'minecraft:blaze_powder';
const PEARL = 'minecraft:ender_pearl';
const ROD = 'minecraft:blaze_rod';
const SIDES = [[-1, 0], [0, -1], [1, 0], [0, 1]];
const RING = SIDES.flatMap(([dx, dz]) => [-1, 0, 1].map(offset => [2 * dx + offset * dz, 2 * dz + offset * dx]));
const INTERIOR = [-1, 0, 1].flatMap(x => [-1, 0, 1].map(z => [x, z]));
const AIR = /^minecraft:(?:air|cave_air|void_air)$/;
const THIN_BARRIER = /^minecraft:(?:iron_bars|\w+_fence)$/;
const DOG = 'mushroom_yorkie:mushroom_yorkie';
const TRAPPED_PORTAL_RESURVEY_MS = 1_000;
const feet = ({ position: { x, y, z } }) => [x, y, z].map(Math.floor);
const count = (stock, item) => stock.slots.reduce((total, stack) => total + (stack.id === item ? stack.count : 0), 0);
const distance = (pos, player) => Math.hypot(pos[0] + 0.5 - player.x, pos[1] - player.y, pos[2] + 0.5 - player.z);
const free = id => id === undefined || AIR.test(id);
const passageBlock = id => STRONGHOLD_MASONRY.test(id ?? '') || DOORWAY_OBSTRUCTION.test(id ?? '')
  || canOpenPassage(id);
const canCutPassage = id => STRONGHOLD_MASONRY.test(id ?? '') || id === 'minecraft:iron_bars';

export function enderEyeCount(inventory) {
  return count(inventory, EYE);
}

export function findEndRing(cells, player) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const at = (x, y, z) => blocks.get(String([x, y, z]));
  const seen = new Set();
  const found = [];
  for (const cell of cells.filter(({ b }) => b === FRAME)) {
    const { x, y, z } = cell;
    for (const [dx, dz] of RING) {
      const [cx, cz] = [x - dx, z - dz];
      const center = [cx, y, cz];
      const key = String(center);
      if (seen.has(key)) continue;
      seen.add(key);
      const frame = RING.map(([ox, oz]) => [cx + ox, y, cz + oz]);
      if (!frame.every(pos => at(...pos) === FRAME)) continue;
      const interior = INTERIOR.map(([ox, oz]) => at(cx + ox, y, cz + oz));
      const lit = interior.every(id => id === PORTAL);
      if (!lit && !interior.every(free)) continue;
      const approaches = SIDES.flatMap(([ox, oz]) => [0, -1, 1].flatMap(offset => {
        const x = cx + 3 * ox + offset * oz;
        const z = cz + 3 * oz + offset * ox;
        if (!free(at(x - ox, y + 1, z - oz)) || !free(at(x - ox, y + 2, z - oz))) return [];
        // OJTbyM: a torch on the landing leaves the same headroom as on the walk up.
        return [y, y + 1, y - 1, y - 2].filter(height =>
          hasDrySupport(at(x, height - 1, z)) && gap(at(x, height, z)) && gap(at(x, height + 1, z))
          && gap(at(x, height + 2, z))).map(height => [x, height, z]);
      })).sort((a, b) => distance(a, player) - distance(b, player));
      if (approaches.length) found.push({ center, frame, approaches, lit });
    }
  }
  return found.sort((a, b) => distance(a.approaches[0], player) - distance(b.approaches[0], player))[0];
}

export async function craftEyes(action, craft, total = 12) {
  let inventory = await action('get_inventory');
  const wanted = Math.min(total - enderEyeCount(inventory), count(inventory, PEARL));
  if (wanted > count(inventory, POWDER) && count(inventory, ROD)) {
    await craft(POWDER, Math.min(wanted - count(inventory, POWDER), 2 * count(inventory, ROD)));
    inventory = await action('get_inventory');
  }
  const eyes = Math.min(wanted, count(inventory, POWDER));
  if (eyes > 0) await craft(EYE, eyes);
}

async function approach(action, pos) {
  const visited = [];
  const rejected = new Set();
  for (let attempt = 0; attempt < 12; attempt++) {
    const player = await action('observe');
    if (distance(pos, player.position) <= 0.65) return true;
    visited.push(feet(player));
    if (!await stepOut(action, player, visited, pos, 'stronghold', rejected)) break;
  }
  return false;
}

async function litPortal(action, center) {
  const blocks = await action('get_blocks', { center, size: [3, 1, 3], format: 'json' });
  return blocks?.cells.filter(({ b }) => b === PORTAL).length === 9;
}

async function fillEndRing(action, ring) {
  const inspected = new Set();
  let eyes = count(await action('get_inventory'), EYE);
  for (const stance of ring.approaches) {
    if (!await approach(action, stance)) continue;
    for (const pos of ring.frame) {
      if (eyes === 0) return;
      if (inspected.has(pos)) continue;
      if (!await action('look', { at: pos })) continue;
      const view = await action('observe');
      if (view?.crosshair?.block !== FRAME || String(view.crosshair.pos) !== String(pos)) continue;
      await hold(action, EYE);
      const result = await action('interact_block', { pos, face: view.crosshair.face });
      if (!result) continue;
      await setTimeout(130);
      const remaining = count(await action('get_inventory'), EYE);
      assert.ok(remaining === eyes || remaining === eyes - 1, 'Unexpected eye consumption at the portal');
      if (remaining < eyes) {
        if (await litPortal(action, ring.center)) return;
        inspected.add(pos);
      } else if (result.result === 'Pass') {
        inspected.add(pos);
      }
      eyes = remaining;
    }
  }
}

export function strongholdEntrance(cells, here) {
  const volume = new Map(cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const block = pos => volume.get(String(pos));
  const masonry = pos => STRONGHOLD_MASONRY.test(block(pos) ?? '');
  const standing = ([x, y, z]) => masonry([x, y - 1, z])
    && free(block([x, y, z])) && free(block([x, y + 1, z]))
    && [y + 2, y + 3].some(above => masonry([x, above, z]));
  if (standing(here)) return { landing: here, entry: here };

  const stances = cells.filter(({ b }) => STRONGHOLD_MASONRY.test(b))
    .map(({ x, y, z }) => [x, y + 1, z])
    .filter(pos => standing(pos) && Math.abs(pos[1] - here[1]) <= 3)
    .sort((a, b) => Math.hypot(a[0] - here[0], a[1] - here[1], a[2] - here[2])
      - Math.hypot(b[0] - here[0], b[1] - here[1], b[2] - here[2]));
  for (const entry of stances) {
    const landing = dryWaypoint(cells, here, [], entry, 'stronghold');
    if (landing && String(landing) === String(entry)) return { entry, landing };
  }

  const [x, y, z] = here;
  for (const [dx, dz] of SIDES) {
    const entry = [x + 2 * dx, y, z + 2 * dz];
    if (!standing(entry)) continue;
    const landing = [x + dx, y, z + dz];
    if (!hasDrySupport(block([landing[0], y - 1, landing[2]]))
        || SIDES.some(([sx, sz]) => [y, y + 1].some(height =>
          /^minecraft:(?:lava|water)$/.test(block([landing[0] + sx, height, landing[2] + sz]) ?? '')))) continue;
    const wall = [[landing[0], y + 1, landing[2]], landing];
    if (wall.every(pos => free(block(pos)) || STRONGHOLD_MASONRY.test(block(pos) ?? ''))) {
      const clear = wall.filter(pos => !free(block(pos)));
      if (clear.length) return { landing, entry, clear };
    }
  }
  return null;
}

export async function descendToStronghold(action, uuid, toward, report = async () => {}) {
  const stairs = [];
  const protectedGround = new Set();
  const route = { toward, rejected: new Set(), masonry: true };
  const visited = [];
  const rejectedSteps = new Set();
  let lastDog;
  let sinceCare = 4;
  let blocked = 0;
  for (let attempt = 0; attempt < 144 && stairs.length < 72; attempt++) {
    const player = await action('observe');
    assert.ok(player?.inWorld && player.dimension === OVERWORLD && player.health >= 10 && !player.dead,
      'The stronghold descent became unsafe');
    if (!player.onGround) {
      await setTimeout(150);
      continue;
    }
    if (await retreatFromNearbyMob(action, player, visited, rejectedSteps)) continue;
    const here = feet(player);
    if (++sinceCare >= 4) {
      const nearby = await action('get_entities', { type: DOG, radius: 24 });
      const dog = nearby?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
      if (!dog || dog.distance > 9) {
        lastDog = (await regroupExpeditionCompanion(action, uuid, dog?.pos ?? lastDog)).pos;
        sinceCare = 0;
        continue;
      }
      lastDog = dog.pos;
      if (dog.health <= 8) {
        assert.ok(await feedAdoptedDog(action, uuid, here, 18), 'Mushroom needs a meal before the next stair');
        sinceCare = 0;
        continue;
      }
      sinceCare = 0;
    }
    const view = await action('get_blocks', { center: here, size: [9, 9, 9], format: 'json' });
    const access = view && strongholdEntrance(view.cells, here);
    if (access) {
      if (String(access.entry) === String(here)) {
        await withCompanion(action, OVERWORLD, uuid);
        await report('descent', { position: here, stairs: stairs.length });
        return;
      }
      let clear = true;
      for (const pos of access.clear ?? []) {
        if (!(await breakVisible(action, pos))?.broken) {
          clear = false;
          break;
        }
      }
      if (clear && await stepOut(action, player, [], access.landing, 'stronghold', rejectedSteps,
        undefined, undefined, 28)) continue;
    }
    const result = await descendQuarry(action, player, undefined, stairs, protectedGround, route);
    if (Array.isArray(result)) {
      blocked = 0;
      await report('descent_step', { position: result });
      continue;
    }
    if (result === 'blocked' && ++blocked < 4) continue;
    visited.push(here);
    const alternative = await stepOut(action, player, visited.slice(-12), toward, 'cave', rejectedSteps,
      undefined, undefined, 28);
    if (!alternative || ++blocked >= 7) break;
  }
  throw new Error('Could not find a dry descent into masonry below the Eye bearings');
}

export function strongholdPassage(cells, here, targets, rejectedSteps, rejectedWalls, opened, visited = [], descent) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const block = (x, y, z) => blocks.get(String([x, y, z]));
  const supported = (x, y, z) => hasStrongholdSupport(block(x, y - 1, z));
  const dry = (x, y, z) => supported(x, y, z) && free(block(x, y, z)) && free(block(x, y + 1, z));
  const closeTo = point => point[0] === here[0] && point[1] === here[1] && point[2] === here[2];
  const route = (start, ends) => dryWaypoint(cells, start, visited, undefined, 'stronghold', rejectedSteps,
    undefined, ends, opened ? { searchSteps: 24 } : undefined);
  const candidates = [];
  const columns = opened ?? cells;
  for (const { x, y, z, b } of columns) {
    const wall = [x, y, z];
    if (rejectedWalls.has(String(wall)) || Math.abs(y - here[1]) > 3
        || Math.hypot(x - here[0], z - here[2]) > 14 || !supported(x, y, z)) continue;
    const upper = block(x, y + 1, z);
    if (opened && !dry(x, y, z)) continue;
    const operable = canOpenPassage(b) && (free(upper) || upper === b);
    if (!opened && !operable && (!canCutPassage(b) || (!free(upper) && !canCutPassage(upper)))) continue;
    if (SIDES.some(([dx, dz]) => [y, y + 1].some(height =>
      /^minecraft:(?:water|lava)$/.test(block(x + dx, height, z + dz) ?? '')))) continue;
    for (const [dx, dz] of SIDES) {
      const near = [x - dx, y, z - dz];
      const far = [x + dx, y, z + dz];
      if (!dry(...near) || !dry(...far)) continue;
      const range = point => Math.min(...targets.map(target =>
        Math.hypot(...point.map((axis, index) => axis - target[index]))));
      if (!opened && !operable && range(wall) >= range(near)) continue;
      candidates.push({ near, far, wall, ...(operable ? { open: wall } : {}),
        clear: opened || operable ? [] : free(upper) ? [wall] : [[x, y + 1, z], wall] });
    }
  }
  candidates.sort((a, b) => Number(Boolean(b.open)) - Number(Boolean(a.open))
    || Math.hypot(...a.near.map((n, index) => n - here[index]))
      - Math.hypot(...b.near.map((n, index) => n - here[index])));
  for (const candidate of candidates) {
    const near = closeTo(candidate.near);
    const segment = near ? null : route(here, [candidate.near]);
    if (!near && !segment) continue;
    if (targets.some(target => String(target) === String(candidate.far)) || route(candidate.far, targets)) {
      return { ...candidate, segment };
    }
  }
  // V5NHoB: cut a stair beside us only if it opens a complete dry route with drops Mushroom can follow.
  if (descent && !opened) for (const [dx, dz] of SIDES) {
    const [x, y, z] = [here[0] + dx, here[1] - 1, here[2] + dz];
    const wall = [x, y, z];
    if (rejectedWalls.has(String(wall)) || !supported(x, y, z)
        || !STRONGHOLD_MASONRY.test(block(x, y, z)) || isQuarryHazard(block(x, y + 3, z))) continue;
    const column = [y + 2, y + 1, y];
    if (column.some(h => !(free(block(x, h, z)) || STRONGHOLD_MASONRY.test(block(x, h, z)))
        || SIDES.some(([sx, sz]) => isQuarryHazard(block(x + sx, h, z + sz))))) continue;
    const cut = cells.filter(c => c.x !== x || c.z !== z || !column.includes(c.y));
    const first = dryWaypoint(cut, here, visited, undefined, 'stronghold', rejectedSteps, undefined, targets, descent);
    if (String(first) === String(wall)) return { wall, far: targets[0],
      clear: column.filter(h => !free(block(x, h, z))).map(h => [x, h, z]) };
  }
  // oItQfp: lower the last brick underfoot to enter a low passage without opening the ceiling into water.
  if (descent && !opened) {
    const [x, y, z] = here;
    const wall = [x, y - 1, z];
    if (!rejectedWalls.has(String(wall)) && STRONGHOLD_MASONRY.test(block(...wall)) && supported(...wall)
        && !SIDES.some(([dx, dz]) => isQuarryHazard(block(x + dx, y - 1, z + dz)))) {
      for (const [dx, dz] of SIDES) {
        const far = [x + dx, y - 2, z + dz];
        if (!dry(...far) || !free(block(x + dx, y, z + dz)) || free(block(x + dx, y + 1, z + dz))
            || !dry(x + dx * 2, y - 2, z + dz * 2)) continue;
        if (targets.some(([tx, , tz]) => (tx - x) * dx + (tz - z) * dz > 1)) return { wall, far, clear: [wall], lower: true };
      }
    }
  }
  return null;
}

export async function surveyPortalRoom(action, here, player) {
  // The bridge scans only loaded blocks and limits the radius to one pair
  // of chunks. Shift the center one chunk when the local cube misses the ring.
  for (const [dx, dz] of [[0, 0], ...SIDES]) {
    const center = [here[0] + dx * 16, here[1], here[2] + dz * 16];
    const scan = await action('scan_blocks', { blocks: [FRAME], center, radius: 32, max: 12 });
    const frame = scan?.matches?.find(match => match.name === FRAME)?.positions?.[0];
    if (!frame) continue;
    const view = await action('get_blocks', { center: frame, size: [11, 13, 11], format: 'json' });
    if (!view?.cells || view.stats?.unloadedChunks) continue;
    const ring = findEndRing(view.cells, player);
    if (ring) return ring;
  }
}

export async function stepOffStrongholdBarrier(action, player, here, room, tried) {
  const [x, y, z] = here;
  if (player.inWater || room.stats?.unloadedChunks || !room.cells.some(cell =>
    cell.x === x && cell.y === y && cell.z === z && THIN_BARRIER.test(cell.b))) return false;
  // The collision lookahead can reject every walk when our feet overlap thin bars.
  // Step outward to the nearest supported open tile, then survey again.
  const blocks = new Map(room.cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
  const exits = SIDES.map(([dx, dz]) => [x + dx, y, z + dz]).filter(([tx, ty, tz]) =>
    hasDrySupport(blocks.get(String([tx, ty - 1, tz]))) && free(blocks.get(String([tx, ty, tz])))
    && free(blocks.get(String([tx, ty + 1, tz]))) && !tried.has(dryStepKey(here, [tx, ty, tz])));
  const target = exits.sort((first, second) => distance(first, player.position) - distance(second, player.position))[0];
  if (!target) return false;
  tried.add(dryStepKey(here, target));
  const dx = target[0] + 0.5 - player.position.x;
  const dz = target[2] + 0.5 - player.position.z;
  await action('move', { yaw: Math.atan2(-dx, dz) * 180 / Math.PI, forward: true, ticks: 5 });
  return settleOnDryStep(action, target, setTimeout, true, 8, strongholdFeet);
}

export function findStrongholdPortalRoom(action, uuid, report = async () => {}, { surfaceFix } = {}) {
  const rejected = new Set();
  return withScentTargets(['structure.mushroom_yorkie.stronghold_portal_room'], () =>
    withWalkHandoff(rejected, () => followPortalRoomRoute(action, uuid, report, rejected, surfaceFix)));
}

async function followPortalRoomRoute(action, uuid, report, rejected, surfaceFix) {
  const vanilla = mobPathEnabled() && mobRoute();
  let insideThrows = 0;
  let sameTile = 0;
  let sinceBest = 0;
  let lastTile;
  const visited = [];
  const rejectedWalls = new Set();
  const barrierExits = new Set();
  const retriedTiles = new Set();
  let passageStep;
  const dugFrom = new Map();
  const droppedFrom = new Set();
  const opened = new Map();
  const checkedChests = new Set();
  let previousRoom;
  let knownRing;
  let lastSurvey;
  let recovering = false;
  let scoutTarget;
  let scoutFrame;
  const tried = new Set();
  let lastDog;
  let nextCare = 0;
  let creditedScent = action.scentProgress?.() ?? 0;
  let closest = Infinity;
  let lastGap = Infinity;
  let lastDogDistance = Infinity;
  let lastRegroupSpot = null;
  let repeatedRegroups = 0;
  for (let spent = 0; spent < 150; spent++) {
    const player = await action('observe');
    if (!player?.position) continue;
    assert.ok(player.inWorld && !player.dead && player.dimension === OVERWORLD && player.health >= 8,
      'The stronghold route became unsafe');
    if (!player.onGround) {
      await setTimeout(150);
      continue;
    }
    if (player.gameTime >= nextCare) {
      nextCare = player.gameTime + 240;
      const dogs = await action('get_entities', { type: DOG, radius: 48 });
      const dog = dogs?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
      // Within 12 blocks of the portal stance a player finishes the last steps and lets the dog catch up, instead of
      // walking 20 blocks back for him (3S3NLc got to 7.5 blocks, turned back for Mushroom at 25, and never returned).
      // A healthy dog that is closing in is following: a player waits for him instead of walking back (4MA8Wd
      // yo-yoed between the portal stairs and Mushroom 18 blocks down the corridor for three minutes).
      const closing = dog && dog.health > 8 && dog.distance < lastDogDistance - 2;
      lastDogDistance = dog?.distance ?? Infinity;
      const herePos = strongholdFeet(player);
      if (lastRegroupSpot && Math.hypot(...herePos.map((v, i) => v - lastRegroupSpot[i])) > 12) {
        repeatedRegroups = 0;
        lastRegroupSpot = null;
      }
      // After two regroups from the same corridor where healthy Mushroom stays behind a barrier, stop shuttling back
      // and keep advancing toward the portal room (#594).
      const shuttleCapped = dog && dog.health > 8 && dog.distance <= 48 && repeatedRegroups >= 2;
      if (!dog || (!closing && !shuttleCapped && dog.distance > (lastGap <= 12 ? 40 : 16))) {
        lastRegroupSpot = herePos;
        repeatedRegroups++;
        try {
          lastDog = (await regroupExpeditionCompanion(action, uuid, dog?.pos ?? lastDog)).pos;
        } catch (error) {
          // A dog that is alive and close by but cut off by stone (SSZwPn: 15-19 blocks back through a dug tunnel) is
          // not lost: a player keeps heading for the portal room and lets him catch up along the lit route.
          if (!dog || !(error instanceof ExpeditionStall)) throw error;
          lastDog = dog.pos;
        }
        continue;
      }
      lastDog = dog.pos;
      if (dog.health <= 8) {
        assert.ok(dogMealCount(await action('get_inventory')) > 0 && await feedAdoptedDog(action, uuid, feet(player), 22),
          'Mushroom needs food before continuing through the stronghold');
        continue;
      }
    }
    const here = strongholdFeet(player);
    // Twenty passes on one tile is stuck, whatever each recovery reports (EuTUl8 stood 3.5 minutes on one tile while
    // recoveries kept claiming success): skip them and go to the last resorts below.
    sameTile = String(here) === String(lastTile) ? sameTile + 1 : 0;
    lastTile = here;
    // Pacing a few rooms without ever getting closer is stuck too (hwP2QW walked one 20x20 stretch for 11 minutes,
    // never nearer than 13 blocks to the portal): forty passes without a new best distance count the same.
    sinceBest++;
    const stuckHere = sameTile >= 20 || sinceBest >= 40;
    const room = await action('get_blocks', { center: here, size: [39, 13, 39], format: 'json' });
    if (!room) continue;
    if (await stepOffStrongholdBarrier(action, player, here, room, barrierExits)) continue;
    const loot = await lootRouteChest(action, player, room.cells, checkedChests, 'stronghold');
    if (loot?.chest) console.log(JSON.stringify({ at: new Date().toISOString(), action: 'loot_chest',
      chest: loot.chest, items: loot.items }));
    if (loot?.moved) continue;
    let ring = findEndRing(room.cells, player.position);
    if (!ring && !knownRing && room.origin
        && (!lastSurvey || Math.max(...here.map((axis, index) => Math.abs(axis - lastSurvey[index]))) >= 16)) {
      lastSurvey = here;
      ring = await surveyPortalRoom(action, here, player.position);
      if (ring) {
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_room_surveyed',
          center: ring.center, from: here }));
        await report('portal_survey', { center: ring.center, from: here });
      }
    }
    // A new support can obstruct a frame without changing the center. Keep the last
    // complete survey only while the ring is out of view.
    if (ring) knownRing = ring;
    // An opening may have been mined while another driver held the wheel.
    if (knownRing && previousRoom && !room.stats?.unloadedChunks) {
      const blocks = new Map(room.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
      for (const cell of previousRoom) {
        const { x, y, z, b } = cell;
        if (!passageBlock(b) || Math.abs(y - here[1]) > 3 || Math.hypot(x - here[0], z - here[2]) > 14) continue;
        const key = String([x, y, z]);
        if (key !== String(here) && hasDrySupport(blocks.get(String([x, y - 1, z]))) && free(blocks.get(key))) {
          opened.set(key, cell);
        }
      }
    }
    previousRoom = room.stats?.unloadedChunks ? undefined : room.cells;
    const landing = ring?.approaches.find(stance => String(stance) === String(here));
    if (landing) {
      setWalkHandoffGoal(undefined);
      const spawner = room.cells.find(cell => cell.b === 'minecraft:spawner'
        && distance([cell.x, cell.y, cell.z], player.position) < 4);
      if (spawner && (await breakVisible(action, [spawner.x, spawner.y, spawner.z]))?.broken) {
        await report('disabled_spawner', { position: [spawner.x, spawner.y, spawner.z] });
      }
      await withCompanion(action, OVERWORLD, uuid, { maxDistance: 16 });
      if (!await settleOnDryStep(action, landing, setTimeout, true, 8, strongholdFeet)) continue;
      await report('portal_room', { center: ring.center, from: landing });
      return ring;
    }
    visited.push(here);
    const goals = knownRing?.approaches;
    // A player keeps going while each try gets them closer: only tries that set no new best distance spend budget.
    if (goals?.length) {
      const gap = Math.min(...goals.map(goal => Math.hypot(...goal.map((axis, index) => axis - here[index]))));
      lastGap = gap;
      if (gap < closest - 1) {
        closest = gap;
        sinceBest = 0;
        spent = Math.min(spent, 75);
      }
    }
    const frame = goals ? undefined : room.cells.find(cell => cell.b === FRAME);
    if (frame && !scoutFrame) {
      scoutFrame = [frame.x, frame.y, frame.z];
      scoutTarget = undefined;
    }
    // Lost in the corridors with no portal room in sight (dGCCfg wandered 12 minutes holding 12 Eyes): a player
    // throws an Eye, which flies toward the portal room, and heads that way. At most twice per stronghold.
    if (!goals && ((spent > 0 && spent % 40 === 0) || sameTile === 20) && insideThrows < 2) {
      insideThrows++;
      const eye = await watchThrownEye(action).catch(() => null);
      if (eye?.bearing ?? eye) {
        const bearing = eye.bearing ?? eye;
        if (Number.isFinite(bearing.x) && Number.isFinite(bearing.z)) {
          surfaceFix = [here[0] + bearing.x * 48, here[1], here[2] + bearing.z * 48];
          tried.clear();
          scoutTarget = undefined;
        }
      }
    }
    const scout = goals || room.stats?.unloadedChunks ? undefined
      : planStrongholdScout(room.cells, here, visited, rejected, tried, scoutTarget, { frame: scoutFrame, surfaceFix });
    scoutTarget = scout?.target;
    if (scoutTarget) tried.add(String(scoutTarget));
    const movementGoals = goals ?? (scoutTarget && [scoutTarget]);
    setWalkHandoffGoal(movementGoals, { known: Boolean(goals) });
    const clock = performance.now() - (action.scentTravelMs?.() ?? 0);
    const scentProgress = action.scentProgress?.() ?? 0;
    if (scentProgress >= creditedScent + 0.5) {
      creditedScent = scentProgress;
      if (creditScentTravel(rejected, clock, here)) spent = 0;
    }
    const measured = goals && observeWalk(rejected, player.position, { position: player.position }, goals, clock);
    if (measured?.goalProgress?.gained) {
      spent = 0;
      recovering = false;
    }
    let needsRecovery = Boolean(movementGoals && (takeStalledHandoff() || measured?.trapped));
    if (needsRecovery && !goals && await recoverWalkRoute(action, movementGoals, visited, rejected, 'stronghold')) continue;
    const onProgress = () => { spent = 0; };
    const advance = async (pos, openedDoor = false) => {
      const walk = await walkTowardGoal(action, { pos, stopDistance: 0.3, maxTicks: 45 },
        rejected, player.position, movementGoals);
      recordStrongholdDrop(rejected, here, walk);
      if (goals && walk?.goalProgress?.gained) onProgress();
      if (openedDoor) console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_recovery',
        method: 'open', from: here, toward: pos, traversed: Boolean(walk?.arrived) }));
      if (walk?.arrived) return true;
      // v8T26e: an interruption can move us across lava. Replan from there before trying any fallback.
      if (walk?.reason?.startsWith('interrupted:') && Array.isArray(walk.position)
          && String(walk.position.map(Math.floor)) !== String(here)) return true;
      rejected.add(dryStepKey(here, pos));
      const stalled = takeStalledHandoff() || walk?.trapped;
      if (goals) {
        needsRecovery ||= Boolean(stalled);
        return false;
      }
      return stalled && await recoverWalkRoute(action, movementGoals, visited, rejected, 'stronghold');
    };
    // dSeDrU: finish approaching a surveyed passage before a partial path or old stair turns us back.
    const followingPassage = passageStep && String(passageStep) === String(here);
    passageStep = undefined;
    if (vanilla && !followingPassage && !needsRecovery && !room.stats?.unloadedChunks && player.onGround) {
      const step = await vanilla(action, here, movementGoals, pos => rejected.has(dryStepKey(here, pos)));
      if (step?.open && await useShelterDoor(action, step.open)) continue;
      if (step?.pos) {
        await advance(step.pos);
        continue; // A refused step can include a regroup. Survey again before moving.
      }
    }
    if (scout?.step) {
      await advance(scout.step);
      continue;
    }
    if (scoutTarget) {
      if (!needsRecovery && await recoverWalkRoute(action, movementGoals, visited, rejected, 'stronghold')) continue;
      // Keep the failed endpoint in the tried set when the next survey replans.
      scoutTarget = undefined;
      setWalkHandoffGoal(undefined);
    }
    // Keep building from a safe new landing before taking the open path back
    // to the bank. Recovery checks each next step for hazards, support and stock.
    const continuingRoute = goals && !followingPassage
      && (walkNeedsStair(rejected, here) || onPlacedFooting(rejected, here));
    if (continuingRoute && await recoverWalkRoute(action, goals, visited, rejected, 'stronghold')) continue;
    // FrNCuq: a newly opened wall doesn't make a failed walk back to it useful again.
    const fresh = goals && opened.size
      && strongholdPassage(room.cells, here, goals, rejected, new Set(), opened.values(), visited);
    if (fresh?.segment) {
      if (await advance(fresh.segment)) continue;
    } else if (fresh) {
      opened.delete(String(fresh.wall));
      if (await takeWalkOpening(action, fresh.wall, 'stronghold')) {
        resetWalkProgress(rejected, { terrainChanged: true });
        await report('took_open_passage', { wall: fresh.wall, toward: fresh.far });
        continue;
      }
    }
    // SkLlIx: a level portal can be across a lower aisle. Prefer a level route, then check the way back up.
    const descent = player.health >= 16 && !room.stats?.unloadedChunks
      && { survey: room, maxDrop: 3, checkDropExit: true };
    const segment = goals && (dryWaypoint(room.cells, here, visited, undefined, 'stronghold', rejected, undefined, goals)
      || (descent && dryWaypoint(room.cells, here, visited, undefined, 'stronghold', rejected, undefined, goals, descent)));
    if (segment) {
      if (await advance(segment)) continue;
    }
    const alignedStair = !segment && goals?.some(goal => needsVerticalStair(here, goal));
    if (alignedStair && !continuingRoute
        && await recoverWalkRoute(action, goals, visited, rejected, 'stronghold')) continue;
    const passage = goals && strongholdPassage(room.cells, here, goals, rejected, rejectedWalls, undefined, visited, descent);
    if (passage?.segment) {
      if (await advance(passage.segment)) {
        passageStep = passage.segment;
        continue;
      }
    } else if (passage) {
      rejectedWalls.add(String(passage.wall));
      if (passage.open) {
        if (await advance(passage.far)) continue;
        if (await useShelterDoor(action, passage.open)) await advance(passage.far, true);
        continue;
      }
      let opened = true;
      for (const pos of passage.clear) {
        const live = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
        if (!live || (passage.lower && !STRONGHOLD_MASONRY.test(live.cells[0]?.b))
            || (!free(live.cells[0]?.b) && !(await breakVisible(action, pos))?.broken)) {
          opened = false;
          break;
        }
      }
      if (opened) {
        const traversed = passage.lower
          ? await settleOnDryStep(action, passage.wall, setTimeout, true, 8, strongholdFeet)
            && await takeWalkOpening(action, passage.far, 'stronghold')
          : await takeWalkOpening(action, passage.wall, 'stronghold');
        resetWalkProgress(rejected, { terrainChanged: traversed });
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_recovery',
          method: 'tunnel', from: here, toward: passage.far, traversed }));
        await report('opened_passage', { wall: passage.wall, toward: passage.far, traversed });
      }
      continue;
    }
    // Without a supported stair, wait for the walker, but once trapped dig as a player would instead of letting
    // the clock run out (fbh04M stood 3 minutes in the dark, 8 blocks below the stance, pickaxe in the hotbar).
    if (alignedStair && !(measured?.trapped || stuckHere)) {
      await setTimeout(400);
      continue;
    }
    // 7qU0oq: at a dead end, check for a safe cut now instead of waiting for the walk clock.
    const deadEnd = !segment && !passage && !alignedStair && !continuingRoute;
    if (goals && (needsRecovery || recovering || deadEnd)) {
      // Continue a verified recovery while each cut or passage still advances it.
      recovering = await recoverWalkRoute(action, goals, visited, rejected, 'stronghold');
      if (recovering && !stuckHere) continue;
    }
    if (goals) {
      const moved = await stepOut(action, player, visited, goals[0], 'stronghold', rejected, undefined, undefined, 45,
        { guardProgress: true, finalGoal: goals, onProgress });
      if (moved && !stuckHere) continue;
      // Steps rejected earlier (often while Mushroom pulled us back) can be fine now: once per spot, forget ordinary
      // step rejections while preserving failed recovery/support/flank cuts (#594).
      if (!retriedTiles.has(String(here)) && rejected.size) {
        retriedTiles.add(String(here));
        for (const key of [...rejected]) {
          if (!/^(?:flank|tunnel|support|stair-detour|walk_stair):/.test(key)) rejected.delete(key);
        }
        continue;
      }
    }
    // Trapped with nothing left to try (XQ9yzS stood 50 s re-surveying one tile): dig to the portal stance,
    // as a player with a pickaxe would. Once per tile, so a dig that gets nowhere falls through to the clock.
    // Up to three digs per tile, each toward the next-nearest approach (0wfDCh spent its one dig on a stance it could
    // not reach and then stood 3 minutes beside Mushroom with every other approach untried).
    const digs = dugFrom.get(String(here)) ?? 0;
    // Scouting counts too: with the stance not yet in view the scout target is the goal (eElXT4 stood 100 s trapped on
    // one tile while scouting, pickaxe in hand, because only a known stance unlocked the dig).
    if (movementGoals?.length && (measured?.trapped || stuckHere) && digs < 3) {
      dugFrom.set(String(here), digs + 1);
      const goal = [...movementGoals].sort((a, b) => Math.hypot(...a.map((v, i) => v - here[i]))
        - Math.hypot(...b.map((v, i) => v - here[i])))[digs % movementGoals.length];
      const toward = async () => {
        const at = (await action('observe'))?.position;
        return at && { pos: goal, distance: Math.hypot(goal[0] - at.x, goal[1] - at.y, goal[2] - at.z) };
      };
      if (await tunnelTowardCompanion(action, toward, 48).catch(() => null)) continue;
    }
    // Still trapped above the portal (6M9Qoj: the room lay past a 4+ block ledge, the one dig hit infested bricks,
    // and the player stood 3 minutes in the dark): at good health a player hops down onto solid ground toward the goal,
    // once per tile. Never more than 3 blocks, the most Mushroom follows (8XVjyE hopped 5 into the portal room and
    // lost the run when he couldn't come down).
    if (goals?.length && (measured?.trapped || stuckHere) && player.health >= 16 && !droppedFrom.has(String(here))) {
      droppedFrom.add(String(here));
      const goal = [...goals].sort((a, b) => Math.hypot(...a.map((v, i) => v - here[i]))
        - Math.hypot(...b.map((v, i) => v - here[i])))[0];
      const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]].sort((a, b) =>
        Math.hypot(here[0] + a[0] - goal[0], here[2] + a[1] - goal[2])
        - Math.hypot(here[0] + b[0] - goal[0], here[2] + b[1] - goal[2]));
      let hopped = false;
      for (const [sx, sz] of goal[1] < here[1] - 1 ? sides : []) {
        const [x, z] = [here[0] + sx, here[2] + sz];
        const column = await action('get_blocks', { center: [x, here[1] - 3, z], size: [1, 9, 1], format: 'json' });
        const at = y => column?.cells?.find(cell => cell.y === y)?.b ?? 'minecraft:air';
        const open = y => /air$/.test(at(y));
        if (!open(here[1]) || !open(here[1] + 1)) continue;
        let floor = here[1] - 1;
        while (floor >= here[1] - 4 && open(floor)) floor--;
        const land = at(floor);
        // Only a lower landing takes us down toward the portal.
        if (floor === here[1] - 1 || floor < here[1] - 4 || /lava|water|magma|fire|cactus|powder_snow/.test(land)) continue;
        await action('move', { yaw: Math.atan2(-sx, sz) * 180 / Math.PI, forward: true, ticks: 8 });
        await setTimeout(800);
        resetWalkProgress(rejected, { terrainChanged: true });
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_recovery', method: 'hop_down',
          from: here, to: [x, floor + 1, z] }));
        hopped = true;
        break;
      }
      if (hopped) continue;
    }
    // Failed recovery leaves the same room view. Successful moves and cuts
    // continue immediately so the next stair can use the new footing.
    await setTimeout(measured?.trapped ? TRAPPED_PORTAL_RESURVEY_MS : 400);
  }
  throw new Error('Could not reach a dry stance beside the generated stronghold portal before exhausting the stall budget');
}

// At the End portal nothing else is worth a detour: follow no structure scent (cnZRR2: Mushroom smelled a mineshaft
// 11 blocks off, the player trailed him 22 blocks downhill, then surveyed there and never saw the portal at the start).
export function openEndPortal(action, craft, uuid, observedRing) {
  return withScentTargets([], () => openEndPortalHere(action, craft, uuid, observedRing));
}

async function openEndPortalHere(action, craft, uuid, observedRing) {
  const player = await withCompanion(action, OVERWORLD, uuid);
  const area = observedRing ? null : await action('get_blocks', { center: feet(player), size: [19, 11, 19], format: 'json' });
  const ring = observedRing ?? (area && findEndRing(area.cells, player.position));
  assert.ok(ring, 'No observed End portal frame with a dry approach');
  if (!ring.lit) {
    await craftEyes(action, craft);
    await fillEndRing(action, ring);
  }
  assert.ok(await litPortal(action, ring.center), 'Native Use did not open the complete End portal');
  return ring;
}

export function crossEndPortal(action, craft, uuid, observedRing) {
  return withScentTargets([], () => crossEndPortalHere(action, craft, uuid, observedRing));
}

async function crossEndPortalHere(action, craft, uuid, observedRing) {
  const ring = await openEndPortalHere(action, craft, uuid, observedRing);
  for (const stance of ring.approaches.filter(stance => stance[1] >= ring.center[1])) {
    if (!await approach(action, stance)) continue;
    const { position } = await action('observe');
    const dx = ring.center[0] + 0.5 - position.x;
    const dz = ring.center[2] + 0.5 - position.z;
    const yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
    await action('move', { yaw, forward: true, jump: true, ticks: 13 });
    // Movement is released before waiting for the dimension to load.
    for (let tick = 0; tick < 10; tick++) {
      const current = await action('observe');
      if (!current?.inWorld || current.dimension === END) return withCompanion(action, END, uuid);
      await setTimeout(150);
    }
  }
  throw new Error('The player could not jump from dry ground into the active End portal');
}
